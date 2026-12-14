/**
 * The blog pipeline in one command. See README.md. Run from the repository folder:
 *
 *   npm run seo                     check every draft and post, update the log, show what's next
 *   npm run seo -- new [keyword]    start a draft for the next keyword (or the one you name)
 *   npm run seo -- preview          see the website with drafts included, on this PC only
 *   npm run seo -- approve <slug>   put a draft you've read on its own branch, ready to publish
 *
 * It never pushes or merges, and it calls no paid service.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { POSTS_DIR, ROOT, loadPosts, readFrontMatter, writeBlog } from "../scripts/blog.mjs";
import { checkPost } from "./check.mjs";
import { parseCsv, slugify, toCsv } from "./csv.mjs";

process.chdir(ROOT);
const DRAFTS = "seo/drafts", POSTS = "blog", KEYWORDS = "seo/keywords.csv", LOG = "seo/log.csv";
const COLUMNS = ["keyword", "priority", "post", "status", "drafted", "approved", "live_since"];

const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local time
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const slugs = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3)) : []);
const read = (dir, slug) => readFileSync(`${dir}/${slug}.md`, "utf8");
const keywordOf = (source) => { try { return readFrontMatter(source).meta.keyword ?? ""; } catch { return ""; } };
const keywords = () => parseCsv(readFileSync(KEYWORDS, "utf8"));

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

/** Is the post on the live site? null when the site can't be reached, so the log keeps what it knew. */
async function isLive(slug) {
  try {
    const res = await fetch(`https://kurspal.com/blog/${slug}`, { method: "HEAD", signal: AbortSignal.timeout(10_000) });
    return res.ok ? true : res.status === 404 ? false : null;
  } catch {
    return null;
  }
}

/** Rebuilds the log from the keyword list and the files, keeping the dates already recorded. */
async function updateLog(checkSite) {
  const old = new Map((existsSync(LOG) ? parseCsv(readFileSync(LOG, "utf8")) : []).map((r) => [r.keyword, r]));
  const drafts = new Map(slugs(DRAFTS).map((s) => [keywordOf(read(DRAFTS, s)), s]));
  const posts = new Map(slugs(POSTS).map((s) => [keywordOf(read(POSTS, s)), s]));
  const priority = new Map(keywords().map((k) => [k.keyword, k.priority_estimate]));
  const rows = [];
  for (const keyword of new Set([...priority.keys(), ...drafts.keys(), ...posts.keys()])) {
    const was = old.get(keyword);
    const row = { keyword, priority: priority.get(keyword) ?? "", post: "", status: "no post", drafted: was?.drafted ?? "", approved: was?.approved ?? "", live_since: was?.live_since ?? "" };
    const post = posts.get(keyword), draft = drafts.get(keyword);
    if (post) {
      row.post = post;
      row.approved ||= today();
      const live = checkSite ? await isLive(post) : null;
      if (live) row.live_since ||= today();
      if (live === false) row.live_since = "";
      row.status = row.live_since ? "live" : "approved, not live yet";
    } else if (draft) {
      row.post = draft;
      row.drafted ||= today();
      row.status = "draft";
    }
    rows.push(row);
  }
  writeFileSync(LOG, toCsv(COLUMNS, rows));
  return rows;
}

/** The first keyword that calls for its own new post and has none. keywords.csv is sorted by priority. */
const nextKeyword = (rows) => {
  const used = new Set(rows.filter((r) => r.status !== "no post").map((r) => r.keyword));
  return keywords().find((k) => k.plan === "New post" && !used.has(k.keyword));
};

async function status() {
  const rows = await updateLog(true);
  for (const [label, dir] of [["Drafts", DRAFTS], ["Posts", POSTS]]) {
    console.log(`\n${label}`);
    const found = slugs(dir);
    if (!found.length) console.log("  none");
    for (const slug of found) {
      const problems = checkPost(read(dir, slug));
      if (problems.length) process.exitCode = 1;
      const state = rows.find((r) => r.post === slug)?.status;
      console.log(`  ${problems.length ? "FIX" : "OK "} ${slug}${dir === POSTS ? ` (${state})` : ""}`);
      problems.forEach((p) => console.log(`      - ${p}`));
    }
  }
  const next = nextKeyword(rows);
  console.log(`\nNext keyword: ${next ? `${next.keyword} (${next.priority_estimate})` : "none left"}`);
  console.log(`Log updated: artifacts/classmate-ai/${LOG}\n`);
}

async function start(wanted) {
  const entry = wanted ? keywords().find((k) => k.keyword.toLowerCase() === wanted.toLowerCase()) : nextKeyword(await updateLog(false));
  if (!entry) fail(wanted ? `"${wanted}" isn't in ${KEYWORDS}.` : "Every planned keyword already has a post.");
  const slug = slugify(entry.keyword);
  if (existsSync(`${DRAFTS}/${slug}.md`) || existsSync(`${POSTS}/${slug}.md`)) fail(`There is already a post called ${slug}.`);
  mkdirSync(DRAFTS, { recursive: true });
  writeFileSync(`${DRAFTS}/${slug}.md`, `---
title: "TODO: up to 65 characters"
description: "TODO: 70 to 160 characters"
keyword: ${entry.keyword}
published: ${today()}
---

# TODO: main heading

TODO: answer the question in the first two sentences.

TODO notes from the research (delete before approving):
- Searcher wants: ${entry.intent}
- Competitors: ${entry.competitors_in_test_search || "not checked yet"}
- Note: ${entry.note || "none"}

## FAQ

## Sources

`);
  await updateLog(false);
  console.log(`\nDraft started: artifacts/classmate-ai/${DRAFTS}/${slug}.md\nAsk Claude to write it, or write it yourself.\n`);
}

/** Shows the blog and drafts as they will look on kurspal.com (/blog/x is blog/x.html). Other pages need a full build. */
function preview() {
  const build = () => {
    const out = mkdtempSync(join(tmpdir(), "kurspal-preview-"));
    cpSync("public", out, { recursive: true });
    writeBlog(out, loadPosts([POSTS_DIR, join(ROOT, DRAFTS)]));
    return out;
  };
  const out = build();
  const types = { ".html": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".css": "text/css", ".pdf": "application/pdf", ".xml": "application/xml", ".txt": "text/plain" };
  const isFile = (p) => existsSync(p) && statSync(p).isFile();
  createServer((req, res) => {
    const path = join(out, decodeURIComponent(new URL(req.url, "http://localhost").pathname));
    const file = path.startsWith(out) && [path, `${path.replace(/[\\/]$/, "")}.html`].find(isFile);
    res.writeHead(file ? 200 : 404, { "Content-Type": types[extname(file || ".html")] ?? "application/octet-stream", "Cache-Control": "no-store" });
    res.end(file ? readFileSync(file) : "Not in this preview. Try /blog");
  }).listen(5071, "127.0.0.1", () => console.log("\nPreview with drafts: http://localhost:5071/blog  (Ctrl+C to stop)\n"));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { rmSync(out, { recursive: true, force: true }); process.exit(0); });
}

async function approve(slug) {
  if (!slug || !slugs(DRAFTS).includes(slug)) fail(`Name a draft: ${slugs(DRAFTS).join(", ") || "there are none yet"}.`);
  const source = read(DRAFTS, slug);
  const problems = checkPost(source);
  if (problems.length) fail(`Not approved. Fix these first:\n- ${problems.join("\n- ")}`);
  if (git("branch", "--show-current").startsWith("blog/")) fail("You are on another post's branch. Run: git switch main");
  // The draft and the log may have changed; anything else would end up on the post's branch.
  if (git("status", "--porcelain", "--untracked-files=no", "--", ":/", `:!${LOG}`, `:!${DRAFTS}`)) fail("Commit your other changes first, so the post's branch holds only the post.");

  const branch = `blog/${slug}`;
  const draftWasTracked = !!git("ls-files", `${DRAFTS}/${slug}.md`);
  git("switch", "-c", branch);
  mkdirSync(POSTS, { recursive: true });
  // The day you approve it is the date readers see.
  writeFileSync(`${POSTS}/${slug}.md`, source.replace(/^published:.*$/m, `published: ${today()}`));
  rmSync(`${DRAFTS}/${slug}.md`);
  await updateLog(false);
  git("add", "--", `${POSTS}/${slug}.md`, LOG, ...(draftWasTracked ? [`${DRAFTS}/${slug}.md`] : []));
  git("commit", "-m", `Blog: ${readFrontMatter(source).meta.title}`);
  console.log(`\nReady on branch ${branch}. Nothing is online yet.\nTo publish: merge it into main and push. Render puts main online by itself.\n`);
}

const [command = "", ...rest] = process.argv.slice(2);
const argument = rest.join(" ").trim();
const commands = { "": status, new: start, preview, approve };
if (!commands[command]) fail("Use: npm run seo, or add -- new [keyword], -- preview, or -- approve <slug>");
await commands[command](argument);
