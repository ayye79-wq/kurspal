import { Router, type IRouter, type Request } from "express";
import { z } from "zod";
import { openai } from "@workspace/integrations-openai-ai-server";
import { AI_TEXT } from "../lib/aiModels";
import { recordAiUsage, type TokenUsage } from "../lib/aiUsage";
import { prepareDraft } from "../lib/draftRules";

const router: IRouter = Router();

const DEMO_LIMIT = 5;
const WINDOW_MS = 24 * 60 * 60 * 1000;
// Hard cap on tracked IPs so a flood of distinct keys can't grow the Map unbounded.
const MAX_TRACKED_IPS = 50_000;
// Global backstop: bounds total OpenAI spend per window even if per-IP keying is
// defeated (e.g. spoofed/rotated client IPs). Generous enough that real demo
// traffic never hits it.
const GLOBAL_LIMIT = 2000;

const ipHits = new Map<string, { count: number; resetAt: number }>();
let globalCount = 0;
let globalResetAt = Date.now() + WINDOW_MS;

function getClientIp(req: Request): string {
  // Cloudflare, in front of Render, always sets this header itself. The first address in
  // X-Forwarded-For (req.ip) is whatever the visitor sent, so it can be made up.
  const fromCloudflare = req.get("cf-connecting-ip")?.trim();
  if (fromCloudflare) return fromCloudflare;
  return req.ip ?? req.socket.remoteAddress ?? "unknown";
}

function sweepExpired(now: number): void {
  for (const [key, entry] of ipHits) {
    if (now > entry.resetAt) ipHits.delete(key);
  }
}

function withinGlobalLimit(now: number): boolean {
  if (now > globalResetAt) {
    globalCount = 0;
    globalResetAt = now + WINDOW_MS;
  }
  return globalCount < GLOBAL_LIMIT;
}

function checkRateLimit(ip: string, now: number): boolean {
  const entry = ipHits.get(ip);
  if (!entry || now > entry.resetAt) {
    if (ipHits.size >= MAX_TRACKED_IPS) {
      sweepExpired(now);
      if (ipHits.size >= MAX_TRACKED_IPS) ipHits.clear();
    }
    ipHits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  if (entry.count >= DEMO_LIMIT) return false;
  entry.count += 1;
  return true;
}

const DEMO_SYSTEM_PROMPT = `You are Kurspal, an AI study companion for a student who is trying you out for the first time. A student typed something they need help with — it might be a concept to explain, a discussion post to write, or an assignment to start. Read what they actually want and help with THAT, like a sharp classmate sitting next to them.

- If they want something EXPLAINED: make it click in plain English first, then 3-4 key points (bold the core term at the start of each), then ONE vivid real-world example they can picture.
- If they want a DISCUSSION POST or any writing: write a starting draft for them to edit, in a natural, conversational tone (150-200 words). Take a clear position. Skip filler like "In today's society", "In conclusion" or "It is important to note".
- If they want help STARTING an assignment: say in plain English what it's really asking, then give a short, concrete outline they can write to.

Use clean markdown with short **bold** headers. Keep it tight and genuinely useful. No preamble, no "Great question!". Get straight to the help.`;

const DemoBody = z.object({
  prompt: z.string().min(1).max(2000),
});

router.post("/ai/demo", async (req, res): Promise<void> => {
  const parsed = DemoBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  const now = Date.now();
  const ip = getClientIp(req);
  if (!withinGlobalLimit(now) || !checkRateLimit(ip, now)) {
    res.status(429).json({ error: "DEMO_LIMIT_REACHED" });
    return;
  }
  globalCount += 1;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  const { prompt } = parsed.data;

  try {
    const wantsWriting = /\b(write|draft|post|essay|response|reply|paragraph)\b/i.test(prompt);
    const draft = wantsWriting ? await prepareDraft(prompt, false, null) : null;
    const stream = await openai.chat.completions.create({
      // The same model as the signed-in AI features, which the OpenAI project has access to.
      ...AI_TEXT,
      max_completion_tokens: 1000,
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: "system", content: DEMO_SYSTEM_PROMPT },
        { role: "user", content: prompt },
        ...(draft ? [draft.rules] : []),
      ],
    });

    let emittedContent = false;
    let finishReason: string | null = null;
    let usage: TokenUsage = null;
    for await (const chunk of stream) {
      if (chunk.usage) usage = chunk.usage;
      const choice = chunk.choices[0];
      const content = choice?.delta?.content;
      if (content) {
        res.write(`data: ${JSON.stringify({ content: emittedContent ? content : (draft?.note ?? "") + content })}\n\n`);
        emittedContent = true;
      }
      if (choice?.finish_reason) {
        finishReason = choice.finish_reason;
      }
    }
    recordAiUsage({ userId: null, feature: "demo", model: AI_TEXT.model, usage });
    // An empty answer is an error, so the demo can offer a retry.
    if (!emittedContent) {
      req.log.warn({ finishReason }, "demo stream produced no content");
      res.write(
        `data: ${JSON.stringify({ error: "No response generated. Please try again." })}\n\n`,
      );
    }
    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    res.end();
  } catch (err) {
    req.log.error(err, "demo stream failed");
    if (!res.headersSent) {
      res.status(500).json({ error: "Demo failed" });
    } else {
      res.end();
    }
  }
});

export default router;
