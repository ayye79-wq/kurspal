// Turns the markdown posts in blog/ into pages for kurspal.com, and adds them to the sitemap.
// Used by prerender.mjs and by `npm run seo` (see seo/README.md).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const POSTS_DIR = join(ROOT, "blog");
const SITE = "https://kurspal.com";

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const escapeJson = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

/** Splits the `key: value` lines between the two `---` markers from the text below them. */
export function readFrontMatter(source) {
  const match = source.replace(/^﻿/, "").replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw new Error("The file must start with a --- block holding title, description and so on.");
  const meta = {};
  for (const line of match[1].split("\n")) {
    const at = line.indexOf(":");
    if (at > 0) meta[line.slice(0, at).trim()] = line.slice(at + 1).trim().replace(/^"(.*)"$/, "$1");
  }
  return { meta, body: match[2].trim() };
}

/** Links, bold and italics inside one line. Only https, mailto and same-site links become links. */
const inline = (text) =>
  escapeHtml(text)
    .replace(/\[([^\]]+)\]\(((?:https:\/\/|mailto:|\/(?!\/)|#)[^)\s]*)\)/g, (_, label, href) =>
      `<a href="${href}">${label}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");

const headingId = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const cells = (row) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));

/** The small part of markdown the posts use: headings, paragraphs, lists and tables. Any HTML is shown as text. */
export function renderMarkdown(markdown) {
  return markdown.replace(/\r\n/g, "\n").replace(/^(#{1,4} .*)$/gm, "\n$1\n").split(/\n{2,}/).map((b) => b.trim()).filter(Boolean).map((block) => {
    const heading = block.match(/^(#{1,4}) (.*)$/);
    if (heading) {
      const level = heading[1].length;
      return `<h${level} id="${headingId(heading[2])}">${inline(heading[2])}</h${level}>`;
    }
    const lines = block.split("\n");
    if (lines.length > 2 && /^\|[\s:|-]+\|$/.test(lines[1].trim())) {
      const [head, , ...rows] = lines;
      return `<div class="table" tabindex="0" role="region" aria-label="Table"><table><thead><tr>${cells(head).map((c) => `<th scope="col">${c}</th>`).join("")}</tr></thead><tbody>${rows
        .map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    }
    if (lines.every((l) => l.startsWith(">"))) return `<blockquote>${inline(lines.map((l) => l.replace(/^> ?/, "")).join(" "))}</blockquote>`;
    // A list may follow straight after the sentence that introduces it.
    const start = lines.findIndex((l) => /^(- |\d+\. )/.test(l));
    if (start >= 0) {
      const tag = lines[start].startsWith("- ") ? "ul" : "ol";
      const intro = start ? `<p>${inline(lines.slice(0, start).join(" "))}</p>` : "";
      return `${intro}<${tag}>${lines.slice(start).map((l) => `<li>${inline(l.replace(/^(- |\d+\. )/, ""))}</li>`).join("")}</${tag}>`;
    }
    return `<p>${inline(lines.join(" "))}</p>`;
  }).join("\n");
}

const isDate = (s) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

export function parsePost(slug, source) {
  const { meta, body } = readFrontMatter(source);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw new Error(`"${slug}" is not a valid address: use lowercase words joined by hyphens.`);
  if (!meta.title || !meta.description) throw new Error(`${slug}: title and description are required.`);
  if (!isDate(meta.published)) throw new Error(`${slug}: published must be a date like 2026-12-31.`);
  return { slug, title: meta.title, description: meta.description, published: meta.published, updated: isDate(meta.updated) ? meta.updated : meta.published, body };
}

/** Every post, newest first. A broken post stops the build, so the live site keeps its last good version. */
export function loadPosts(dirs = [POSTS_DIR]) {
  return dirs.filter((d) => existsSync(d))
    .flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => parsePost(f.slice(0, -3), readFileSync(join(dir, f), "utf8"))))
    .sort((a, b) => b.published.localeCompare(a.published) || a.slug.localeCompare(b.slug));
}

const longDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
const crumbs = (...items) => ({
  "@type": "BreadcrumbList",
  itemListElement: items.map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: SITE + path })),
});

const page = ({ title, description, path, type, data, main }) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <link rel="canonical" href="${SITE}${path}">
  <meta property="og:type" content="${type}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:url" content="${SITE}${path}">
  <meta property="og:image" content="${SITE}/opengraph.jpg">
  <link rel="icon" type="image/png" href="/pwa-192.png">
  <meta name="theme-color" content="#0a0812">
  <script type="application/ld+json">${escapeJson(data)}</script>
  <style>
    :root{--bg:#0a0812;--card:#15131f;--text:#e4e7f0;--text-2:#a0a4b8;--tint:#a78bfa;--button:#6b4ef0;--sep:#2a2340;--head:#1e1b2e;color-scheme:dark}
    *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:18px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,system-ui,sans-serif;overflow-wrap:break-word}
    a{color:var(--tint)}.wrap{max-width:760px;margin:0 auto;padding:24px 16px 48px}header a{display:inline-flex;align-items:center;gap:12px;color:inherit;text-decoration:none;font-weight:700;font-size:19px}header img{border-radius:12px}
    main{padding:28px 0 12px}h1{font-size:clamp(30px,6vw,42px);line-height:1.15;letter-spacing:-.02em;margin:8px 0 12px}h2{font-size:26px;line-height:1.25;margin:42px 0 12px}h3{font-size:20px;line-height:1.35;margin:28px 0 8px}p,ul,ol{margin:0 0 18px}li{margin-bottom:8px}
    .meta{font-size:15px;color:var(--text-2)}.button{display:inline-flex;align-items:center;min-height:48px;padding:10px 20px;border-radius:12px;background:var(--button);color:#fff;font-weight:600;text-decoration:none}
    .table{overflow-x:auto;margin:0 0 22px;border:1px solid var(--sep);border-radius:14px;background:var(--card)}table{border-collapse:collapse;width:100%;font-size:16px;line-height:1.45}th,td{text-align:left;padding:11px 14px;border-bottom:1px solid var(--sep);vertical-align:top}th{background:var(--head);font-size:14px}tr:last-child td{border-bottom:0}
    blockquote{margin:0 0 18px;padding:14px 18px;border-left:4px solid var(--tint);border-radius:0 12px 12px 0;background:var(--card)}
    .cta{margin-top:44px;padding:22px;border-radius:18px;background:var(--card)}.cta h2{margin:0 0 8px;font-size:22px}
    .posts{list-style:none;padding:0}.posts li{padding:20px 0;border-bottom:1px solid var(--sep)}.posts h2{margin:0 0 6px;font-size:22px}.posts p{margin:0}
    footer{margin-top:24px;padding-top:16px;border-top:1px solid var(--sep);font-size:15px;color:var(--text-2)}footer a{margin-right:16px}
    @media (max-width:600px){table{font-size:14px}th,td{padding:9px 8px}th{font-size:13px}}
  </style>
</head>
<body>
<div class="wrap">
<header><a href="/"><img src="/pwa-192.png" alt="" width="40" height="40">Kurspal</a></header>
<main>
${main}
</main>
<footer><a href="/">Home</a><a href="/blog">Blog</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/support">Support</a></footer>
</div>
</body>
</html>
`;

export function renderBlogPost(post) {
  const path = `/blog/${post.slug}`;
  const publisher = { "@type": "Organization", name: "Kurspal", url: `${SITE}/` };
  const dates = `By Kurspal · ${longDate(post.published)}${post.updated !== post.published ? ` · Updated ${longDate(post.updated)}` : ""}`;
  return page({
    title: post.title, description: post.description, path, type: "article",
    data: { "@context": "https://schema.org", "@graph": [
      { "@type": "BlogPosting", headline: post.title, description: post.description, datePublished: post.published, dateModified: post.updated,
        mainEntityOfPage: SITE + path, image: `${SITE}/opengraph.jpg`, author: publisher, publisher },
      crumbs(["Home", "/"], ["Blog", "/blog"], [post.title, path]),
    ] },
    main: `<p class="meta"><a href="/blog">← All posts</a></p>
<article>
${renderMarkdown(post.body).replace("</h1>", `</h1>\n<p class="meta">${dates}</p>`)}
</article>
<aside class="cta"><h2>Study with your own course materials</h2><p>Kurspal explains topics and quizzes you using the notes and syllabus you add. The free plan includes 10 AI requests a day, no card needed.</p><a class="button" href="/">Try Kurspal free</a></aside>`,
  });
}

export const renderBlogIndex = (posts) => page({
  title: "Kurspal Blog: Study Guides for College Courses",
  description: "Plain study guides for college students: practice questions, assignment prompts, discussion posts and study plans, with a link to every source.",
  path: "/blog", type: "website",
  data: { "@context": "https://schema.org", "@graph": [crumbs(["Home", "/"], ["Blog", "/blog"])] },
  main: `<h1>Kurspal blog</h1>
<p>Plain study guides for college courses. Every source is linked.</p>
<ul class="posts">${posts.map((p) => `<li><h2><a href="/blog/${p.slug}">${escapeHtml(p.title)}</a></h2><p>${escapeHtml(p.description)}</p><p class="meta">${longDate(p.published)}</p></li>`).join("")}</ul>`,
});

/** Adds the posts to the sitemap of the fixed pages (public/sitemap.xml). */
export function addToSitemap(sitemap, posts) {
  if (!posts.length) return sitemap;
  const entry = (path, lastmod) => `  <url><loc>${SITE}${path}</loc><lastmod>${lastmod}</lastmod></url>\n`;
  if (!sitemap.includes("</urlset>")) throw new Error("sitemap.xml has no </urlset>");
  return sitemap.replace("</urlset>", `${entry("/blog", posts.map((p) => p.updated).sort().at(-1))}${posts.map((p) => entry(`/blog/${p.slug}`, p.updated)).join("")}</urlset>`);
}

/** Saves the blog pages in `pagesDir`. With no posts there is no blog page. The API server sends them (webApps.ts). */
export function writeBlog(pagesDir, posts = loadPosts()) {
  if (!posts.length) return;
  mkdirSync(join(pagesDir, "blog"), { recursive: true });
  writeFileSync(join(pagesDir, "blog.html"), renderBlogIndex(posts));
  for (const post of posts) writeFileSync(join(pagesDir, "blog", `${post.slug}.html`), renderBlogPost(post));
}
