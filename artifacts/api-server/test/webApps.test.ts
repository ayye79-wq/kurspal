import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { serveWebApps } from "../src/lib/webApps";

const root = mkdtempSync(path.join(tmpdir(), "kurspal-web-"));
const put = (file: string, text: string) => {
  const full = path.join(root, "artifacts", file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text);
};
put("classmate-ai/dist/public/index.html", "app shell");
put("classmate-ai/dist/public/robots.txt", "User-agent: *");
put("kurspal-app/dist/public/index.html", "phone app");
for (const page of ["home", "privacy", "terms", "support", "delete-account", "404"]) put(`classmate-ai/dist/pages/${page}.html`, `page ${page}`);

put("classmate-ai/dist/pages/blog.html", "blog list");
put("classmate-ai/dist/pages/blog/my-post.html", "my post");

const app = express();
serveWebApps(app, root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("website", () => {
  it("sends each public page's own HTML, open to search engines", async () => {
    for (const [url, page] of [["/", "home"], ["/privacy", "privacy"], ["/terms", "terms"], ["/support/", "support"], ["/delete-account", "delete-account"]]) {
      const res = await request(app).get(url);
      expect([url, res.status, res.text]).toEqual([url, 200, `page ${page}`]);
      expect(res.headers["x-robots-tag"]).toBeUndefined();
    }
    expect((await request(app).get("/robots.txt")).text).toContain("User-agent");
  });

  it("sends /index.html to the homepage instead of serving a copy", async () => {
    const res = await request(app).get("/index.html");
    expect([res.status, res.headers.location]).toEqual([301, "/"]);
  });

  it("sends signed-in students the app instead of the homepage", async () => {
    const home = (cookie: string) => request(app).get("/").set("Cookie", cookie).then((r) => r.text);
    expect(await home("a=1; __client_uat=1765000000")).toBe("app shell");
    expect(await home("__client_uat_AbC1=1765000000")).toBe("app shell");
    expect(await home("__client_uat=0")).toBe("page home");
  });

  it("serves every app route in App.tsx, kept out of search", async () => {
    const source = readFileSync(path.resolve(import.meta.dirname, "../../classmate-ai/src/App.tsx"), "utf8");
    const routes = [...source.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1].replace(":id", "42").replace("/*?", "/sso-callback"));
    expect(routes.length).toBeGreaterThan(10);
    for (const url of routes) expect([url, (await request(app).get(url)).status]).toEqual([url, 200]);
    const course = await request(app).get("/courses/42");
    expect([course.text, course.headers["x-robots-tag"]]).toEqual(["app shell", "noindex"]);
    const phone = await request(app).get("/kurspal-app/courses");
    expect([phone.text, phone.headers["x-robots-tag"]]).toEqual(["phone app", "noindex"]);
  });

  it("serves the blog", async () => {
    expect((await request(app).get("/blog")).text).toBe("blog list");
    expect((await request(app).get("/blog/")).text).toBe("blog list");
    expect((await request(app).get("/blog/my-post")).text).toBe("my post");
  });

  it("answers 404 for addresses that don't exist", async () => {
    for (const url of ["/nope", "/courses/1/extra", "/constructor", "/blog/nope", "/blog/my-post/x"]) {
      const res = await request(app).get(url);
      expect([url, res.status, res.text]).toEqual([url, 404, "page 404"]);
    }
    expect((await request(app).get("/blog/..%2fhome")).status).toBe(404);
    const script = await request(app).get("/assets/old.js");
    expect([script.status, script.text]).toEqual([404, "Not found"]);
    expect((await request(app).get("/api/nope")).text).not.toContain("page");
  });
});
