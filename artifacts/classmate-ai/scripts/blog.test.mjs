import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { POSTS_DIR, ROOT, addToSitemap, loadPosts, parsePost, renderBlogIndex, renderBlogPost, renderMarkdown, writeBlog } from "./blog.mjs";
import { checkPost } from "../seo/check.mjs";
import { parseCsv, toCsv } from "../seo/csv.mjs";

const post = (body, title = "A title") => `---\ntitle: "${title}"\ndescription: "A description"\npublished: 2026-12-13\n---\n\n${body}\n`;

test("published posts pass every check", () => {
  for (const p of loadPosts()) assert.deepEqual(checkPost(readFileSync(join(POSTS_DIR, `${p.slug}.md`), "utf8")), [], p.slug);
});

test("the check stops AI-hiding angles, missing sources, broken links and no mention of school rules", () => {
  const problems = checkPost(post("# One\n\nUndetectable AI help from Kurspal. See [a](/nope) and [b](http://example.com).")).join("\n");
  for (const expected of [/Undetectable/, /two different sources/, /school's rules/, /\/nope doesn't lead/, /isn't in the form/]) assert.match(problems, expected);
});

test("markdown never lets HTML or unsafe links through", () => {
  const html = renderMarkdown("# Title\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n1. first\n2. second\n\n<script>x</script> [bad](javascript:alert) [out](//evil.com) [ok](/blog) [PDF](/x.pdf)");
  assert.match(html, /<h1 id="title">Title<\/h1>/);
  assert.match(html, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
  assert.match(html, /<td>1<\/td><td>2<\/td>/);
  assert.match(html, /<a href="\/blog">ok<\/a> <a href="\/x.pdf">PDF<\/a>/);
  assert.doesNotMatch(html, /<script|href="javascript|href="\/\/evil/);
});

test("quoted lines become one safe quote block", () => {
  assert.equal(renderMarkdown("> a <b>\n> c"), "<blockquote>a &lt;b&gt; c</blockquote>");
});

test("pages have one main heading, a canonical address, valid data and no outside scripts", () => {
  const p = parsePost("my-post", post("# Hello\n\nText </script> here.", 'Notes & "more"'));
  for (const [html, path] of [[renderBlogPost(p), "/blog/my-post"], [renderBlogIndex([p]), "/blog"]]) {
    assert.equal(html.match(/<h1/g).length, 1);
    assert.ok(html.includes(`<link rel="canonical" href="https://kurspal.com${path}">`));
    assert.doesNotMatch(html, /<script[^>]+src=/);
    JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  }
});

test("the blog pages and sitemap entries appear only with posts", () => {
  const sitemap = readFileSync(join(ROOT, "public/sitemap.xml"), "utf8");
  const out = mkdtempSync(join(tmpdir(), "kurspal-blog-"));
  try {
    writeBlog(out, []);
    assert.equal(existsSync(join(out, "blog.html")), false);
    assert.equal(addToSitemap(sitemap, []), sitemap);
    const posts = [parsePost("my-post", post("# Hello"))];
    writeBlog(out, posts);
    assert.ok(existsSync(join(out, "blog.html")) && existsSync(join(out, "blog/my-post.html")));
    const full = addToSitemap(sitemap, posts);
    for (const path of ["/", "/support", "/blog", "/blog/my-post"]) assert.ok(full.includes(`<loc>https://kurspal.com${path}</loc>`), path);
  } finally {
    rmSync(out, { recursive: true });
  }
});

test("CSV survives commas, quotes and line breaks", () => {
  const rows = [{ a: 'say "hi", ok', b: "two\nlines" }, { a: "", b: "x" }];
  assert.deepEqual(parseCsv(toCsv(["a", "b"], rows)), rows);
});
