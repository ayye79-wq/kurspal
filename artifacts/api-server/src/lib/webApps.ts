import fs from "node:fs";
import path from "node:path";
import express, { type Express, type Response } from "express";

/** Public pages, saved as HTML by classmate-ai/scripts/prerender.mjs so search engines can read them. */
const PUBLIC_PAGES: Record<string, string> = {
  "/": "home.html",
  "/privacy": "privacy.html",
  "/terms": "terms.html",
  "/support": "support.html",
  "/delete-account": "delete-account.html",
};

/** Screens of the website app. Keep in step with the routes in classmate-ai/src/App.tsx (a test checks this). */
const APP_SCREEN =
  /^\/(?:workspace|tone-profile|(?:courses|assignments)(?:\/[^/]+)?|checkout\/(?:success|cancel)|sign-(?:in|up)(?:\/.*)?)$/;

// Clerk sets __client_uat to a non-zero time while someone is signed in.
const SIGNED_IN = /(?:^|;\s*)__client_uat(?:_\w+)?=[1-9]/;

/**
 * Serves the built web apps from this server (there is no separate static host). `repoRoot` is where the build output
 * is looked up; an app that hasn't been built is skipped.
 */
export function serveWebApps(app: Express, repoRoot = process.cwd()): void {
  const phoneApp = path.resolve(repoRoot, "artifacts/kurspal-app/dist/public");
  const site = path.resolve(repoRoot, "artifacts/classmate-ai/dist/public");
  const pages = path.resolve(repoRoot, "artifacts/classmate-ai/dist/pages");
  const sendApp = (res: Response, dir: string) => {
    res.set("X-Robots-Tag", "noindex").sendFile(path.join(dir, "index.html"));
  };

  if (fs.existsSync(path.join(phoneApp, "index.html"))) {
    app.use("/kurspal-app", express.static(phoneApp, { index: false, maxAge: "1h" }));
    // A second copy of the website's content, so it stays out of search results.
    app.get(["/kurspal-app", "/kurspal-app/{*splat}"], (_req, res) => sendApp(res, phoneApp));
  }

  if (!fs.existsSync(path.join(site, "index.html"))) return;
  // Otherwise the file itself would be a second copy of the homepage in search results.
  app.get("/index.html", (_req, res) => res.redirect(301, "/"));
  app.use(express.static(site, { index: false, maxAge: "1h" }));
  app.get("/{*splat}", (req, res, next) => {
    if (/^\/api(?:\/|$)/.test(req.path)) return next();
    const url = req.path.replace(/(?!^)\/+$/, "");
    // Blog posts are found by their file; the pattern keeps other paths out.
    const blogPage = /^\/blog(?:\/[a-z0-9-]+)?$/.test(url) ? path.join(pages, `${url}.html`) : null;
    if (blogPage && fs.existsSync(blogPage)) return res.sendFile(blogPage);

    const page = Object.hasOwn(PUBLIC_PAGES, url) ? path.join(pages, PUBLIC_PAGES[url]) : null;
    if (page) {
      res.vary("Cookie");
      // Signed-in students go straight to their courses, so they get the app instead of the homepage.
      const toCourses = url === "/" && SIGNED_IN.test(req.headers.cookie ?? "");
      return toCourses || !fs.existsSync(page) ? res.sendFile(path.join(site, "index.html")) : res.sendFile(page);
    }
    if (APP_SCREEN.test(url)) return sendApp(res, site);

    const notFound = path.join(pages, "404.html");
    res.status(404);
    // A missing script or image gets plain text, not a web page.
    return path.extname(url) || !fs.existsSync(notFound) ? res.type("text").send("Not found") : res.sendFile(notFound);
  });
}
