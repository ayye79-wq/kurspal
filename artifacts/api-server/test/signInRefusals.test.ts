import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../src/lib/logger";
import { CLERK_PROXY_PATH, clerkProxyMiddleware } from "../src/middlewares/clerkProxyMiddleware";

const EMAIL = "student@example.com";
const refusal = JSON.stringify({
  errors: [{ code: "form_identifier_exists", message: `${EMAIL} is taken`, long_message: `${EMAIL} is taken`, meta: { param_name: "email_address" } }],
});
const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
let clerk: Server;
const app = express();

beforeAll(async () => {
  clerk = createServer((req, res) => {
    const url = req.url ?? "";
    if (url.includes("/environment")) return void res.writeHead(422).end(refusal);
    if (url.includes("ok=1")) return void res.writeHead(200).end("{}");
    if (url.includes("odd=1")) return void res.writeHead(422).end(JSON.stringify({ errors: [{ code: `bad ${EMAIL}` }] }));
    if (url.includes("html=1")) return void res.writeHead(502).end("<html>");
    if (url.includes("gzip=1")) return void res.writeHead(422, { "content-encoding": "gzip" }).end(gzipSync(refusal));
    res.writeHead(422, { "content-type": "application/json" }).end(refusal);
  });
  await new Promise<void>((done) => clerk.listen(0, "127.0.0.1", done));
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("CLERK_SECRET_KEY", "test-only");
  app.use(CLERK_PROXY_PATH, clerkProxyMiddleware(`http://127.0.0.1:${(clerk.address() as AddressInfo).port}`));
});
beforeEach(() => warn.mockClear());
afterAll(() => {
  vi.unstubAllEnvs();
  clerk.close();
});

const post = (path: string) => request(app).post(`${CLERK_PROXY_PATH}/v1/${path}`).send(`identifier=${EMAIL}&password=hunter2`);

describe("refused sign-ins", () => {
  it("logs the reason and passes the answer on unchanged", async () => {
    const res = await post("client/sign_ups?_is_native=1");
    expect([res.status, res.text]).toEqual([422, refusal]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toEqual({
      kind: "sign-up", step: undefined, from: "phone app", status: 422, reasons: ["form_identifier_exists (email_address)"],
    });
  });

  it("reads compressed answers and names the step without the attempt's id", async () => {
    const res = await post("client/sign_ins/sia_123/attempt_first_factor?gzip=1");
    expect(res.text).toBe(refusal);
    expect(warn.mock.calls[0][0]).toMatchObject({ kind: "sign-in", step: "attempt_first_factor", from: "website", reasons: ["form_identifier_exists (email_address)"] });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("sia_123");
  });

  it("never logs an email, a password or free text", async () => {
    await post("client/sign_ins?odd=1");
    await post("client/sign_ins?html=1");
    expect(warn.mock.calls.map(([o]) => (o as unknown as { reasons: string[] }).reasons)).toEqual([["unknown"], ["unreadable"]]);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/example\.com|hunter2/);
  });

  it("stays quiet when sign-in works and for other requests", async () => {
    expect((await post("client/sign_ins?ok=1")).status).toBe(200);
    expect((await post("environment")).status).toBe(422);
    expect(warn).not.toHaveBeenCalled();
  });
});
