/**
 * Saves the public pages as HTML in dist/pages, after `vite build`. The API server sends these files; React then takes
 * over in the browser. Pages are listed in src/prerender.tsx.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { addToSitemap, loadPosts, writeBlog } from "./blog.mjs";

const SITE = "https://kurspal.com";
const root = path.resolve(import.meta.dirname, "..");
const ssrDir = path.join(root, "dist/ssr");
const pagesDir = path.join(root, "dist/pages");

await build({
  configFile: false,
  root,
  base: process.env.BASE_PATH ?? "/",
  logLevel: "warn",
  publicDir: false,
  plugins: [react()],
  resolve: { alias: { "@": path.join(root, "src") } },
  build: { ssr: "src/prerender.tsx", outDir: ssrDir, emptyOutDir: true, rollupOptions: { output: { entryFileNames: "prerender.mjs" } } },
});
const { pages } = await import(pathToFileURL(path.join(ssrDir, "prerender.mjs")).href);

const escape = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
/** Swaps one piece of index.html, and stops the build if it isn't there. */
function swap(html, pattern, value) {
  if (!pattern.test(html)) throw new Error(`prerender: index.html has no match for ${pattern}`);
  return html.replace(pattern, () => value);
}

const shell = readFileSync(path.join(root, "dist/public/index.html"), "utf8");
rmSync(pagesDir, { recursive: true, force: true });
mkdirSync(pagesDir, { recursive: true });

for (const page of pages) {
  const title = escape(page.title);
  const description = escape(page.description);
  const url = `${SITE}${page.path}`;
  const head = page.path === null
    ? [`<meta name="robots" content="noindex" />`]
    : [
        `<link rel="canonical" href="${url}" />`,
        `<meta property="og:type" content="website" />`,
        `<meta property="og:site_name" content="Kurspal" />`,
        `<meta property="og:title" content="${title}" />`,
        `<meta property="og:description" content="${description}" />`,
        `<meta property="og:url" content="${url}" />`,
        `<meta property="og:image" content="${SITE}/opengraph.jpg" />`,
        `<meta name="twitter:card" content="summary_large_image" />`,
      ];
  if (page.jsonLd) head.push(`<script type="application/ld+json">${JSON.stringify(page.jsonLd).replace(/</g, "\\u003c")}</script>`);

  let html = swap(shell, /<title>[^<]*<\/title>/, `<title>${title}</title>`);
  html = swap(html, /<meta name="description"[^>]*>/, `<meta name="description" content="${description}" />`);
  html = swap(html, /<\/head>/, `  ${head.join("\n    ")}\n  </head>`);
  html = swap(html, /<div id="root"><\/div>/, `<div id="root">${page.html}</div>`);
  // The 404 page stays plain HTML: the app would cover it with its own screens.
  if (page.path === null) html = html.replace(/<script\b[^>]*\bsrc=[^>]*><\/script>/g, "");
  writeFileSync(path.join(pagesDir, page.file), html);
}
rmSync(ssrDir, { recursive: true, force: true });

const posts = loadPosts();
writeBlog(pagesDir, posts);
const sitemap = path.join(root, "dist/public/sitemap.xml");
writeFileSync(sitemap, addToSitemap(readFileSync(path.join(root, "public/sitemap.xml"), "utf8"), posts));
console.log(`Saved ${pages.length} pages and ${posts.length} blog posts in dist/pages`);
