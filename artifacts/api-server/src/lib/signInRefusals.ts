import type { IncomingMessage } from "node:http";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { logger } from "./logger";

const MAX_BYTES = 64 * 1024;
const MAX_UNPACKED = { maxOutputLength: 512 * 1024 };
const SAFE = /^[a-z0-9_]{1,60}$/i;

const unpack = (body: Buffer, encoding: string | undefined): Buffer => {
  if (encoding === "gzip") return gunzipSync(body, MAX_UNPACKED);
  if (encoding === "br") return brotliDecompressSync(body, MAX_UNPACKED);
  if (encoding === "deflate") return inflateSync(body, MAX_UNPACKED);
  return body;
};

// Only Clerk's fixed codes ("form_password_incorrect") and field names ("password").
// Its messages can repeat what the student typed, so they are never logged.
function reasonsIn(body: Buffer, encoding: string | undefined): string[] {
  try {
    const { errors } = JSON.parse(unpack(body, encoding).toString("utf8"));
    const reasons = (errors as { code?: unknown; meta?: { param_name?: unknown } }[]).map(({ code, meta }) => {
      const safe = (v: unknown) => (typeof v === "string" && SAFE.test(v) ? v : undefined);
      const field = safe(meta?.param_name);
      return (safe(code) ?? "unknown") + (field ? ` (${field})` : "");
    });
    return reasons.length ? reasons.slice(0, 5) : ["unknown"];
  } catch {
    return ["unreadable"];
  }
}

/** Logs why Clerk refused a sign-in or sign-up. Only reads the answer; the student still gets it unchanged. */
export function logSignInRefusal(proxyRes: IncomingMessage, url: string | undefined): void {
  const status = proxyRes.statusCode ?? 0;
  const [path, query = ""] = (url ?? "").split("?");
  const kind = /\/client\/(sign_ins|sign_ups)(?:\/|$)/.exec(path)?.[1];
  if (status < 400 || !kind) return;

  const chunks: Buffer[] = [];
  let size = 0;
  proxyRes.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size <= MAX_BYTES) chunks.push(chunk);
  });
  proxyRes.on("end", () => {
    const step = /\/(prepare|attempt|reset)_[a-z_]+$/.exec(path)?.[0].slice(1);
    logger.warn(
      {
        kind: kind === "sign_ins" ? "sign-in" : "sign-up",
        step,
        from: new URLSearchParams(query).has("_is_native") ? "phone app" : "website",
        status,
        reasons: size > MAX_BYTES ? ["unreadable"] : reasonsIn(Buffer.concat(chunks), proxyRes.headers["content-encoding"]),
      },
      "Clerk refused a sign-in or sign-up",
    );
  });
}
