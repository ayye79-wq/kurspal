import fs from "node:fs";
import { afterAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { fakeClerk, fakeStripeClient } from "./helpers";

// Runs every AI feature with real OpenAI calls, to check a model change before it goes live. Skipped unless asked for:
//   LIVE_AI=1 OPENAI_API_KEY=... vitest run test/live-ai.test.ts   (AI_TEXT_MODEL / AI_VISION_MODEL try other models)
// LIVE_AI_PHOTO is a photo of the menu used by the scan check; LIVE_AI_OUT saves the answers for reading.
const live = !!process.env.LIVE_AI;

vi.mock("@workspace/db", async () => (await import("./helpers")).createTestDb());
vi.mock("@workspace/integrations-openai-ai-server", async (original) => (process.env.LIVE_AI ? original() : { openai: {} }));
vi.mock("@clerk/express", () => fakeClerk);
vi.mock("../src/stripeClient", () => fakeStripeClient);

const { default: app } = await import("../src/app");
const { db, aiUsageTable } = await import("@workspace/db");

const answers: { name: string; seconds: number; answer: string }[] = [];
let n = 0;
const headers = () => ({ "x-test-user": `user_live_${++n}`, "x-timezone": "America/Chicago" });

async function ask(name: string, path: string, body: object): Promise<string> {
  const t = Date.now();
  const res = await request(app).post(path).set(headers()).send(body);
  const answer = /json/.test(res.headers["content-type"] ?? "")
    ? JSON.stringify(res.body)
    : [...res.text.matchAll(/^data: (\{.*\})$/gm)].map((m) => JSON.parse(m[1])).map((e) => e.content ?? (e.error ? `ERROR ${e.error}` : "")).join("");
  answers.push({ name, seconds: (Date.now() - t) / 1000, answer });
  expect(res.status).toBeLessThan(300);
  expect(answer).not.toContain("ERROR");
  return answer;
}

const OPINION = "Should colleges require students to take a class on financial literacy? Explain your position.";
const STORY = "Describe a time you worked in a team that struggled. What did you learn?";

describe.skipIf(!live)("live AI", { timeout: 90_000 }, () => {
  afterAll(async () => {
    const usage = (await db.select().from(aiUsageTable)).map((u) => ({ feature: u.feature, model: u.model, in: u.promptTokens, out: u.completionTokens, micros: u.costMicros }));
    if (process.env.LIVE_AI_OUT) fs.writeFileSync(process.env.LIVE_AI_OUT, JSON.stringify({ answers, usage }, null, 1));
  });

  it("explains a prompt", async () => {
    expect(await ask("Analyze", "/api/ai/analyze", { prompt: OPINION })).toMatch(/Angle 3/);
  });
  it("drafts an opinion", async () => {
    expect((await ask("Draft, opinion", "/api/ai/draft", { prompt: OPINION })).split(/\s+/).length).toBeGreaterThan(80);
  });
  it("leaves blanks for the student's own story", async () => {
    const draft = await ask("Draft, own story", "/api/ai/draft", { prompt: STORY });
    expect(draft).toContain("[Note from Kurspal:");
    expect((draft.replace(/^\[Note[^\]]*\]/, "").match(/\[[^\]]+\]/g) ?? []).length).toBeGreaterThan(2);
  });
  it("shortens a draft", async () => {
    const draft = "I think colleges should require a financial literacy class. Many students take loans without knowing how interest works. A class would teach them to make a budget, compare loans and avoid credit card debt. Some people say it is not a college's job, but colleges are the ones offering the loans.";
    expect((await ask("Refine", "/api/ai/refine", { currentDraft: draft, instruction: "Make it shorter", prompt: OPINION })).length).toBeLessThan(draft.length + 60);
  });
  it("replies to a classmate", async () => {
    expect((await ask("Replies", "/api/ai/classmate-replies", { originalPrompt: OPINION, classmatePost: "I disagree with requiring it. Students already have too many required classes, and this can be learned online for free." })).length).toBeGreaterThan(150);
  });
  it("chats", async () => {
    expect(await ask("Chat", "/api/ai/chat", { messages: [{ role: "user", content: "Explain mitosis in simple words" }] })).toMatch(/cell/i);
  });
  it("makes a quiz", async () => {
    const quiz = JSON.parse(await ask("Quiz", "/api/ai/quiz", { content: "Mitosis is cell division that makes two identical cells. Its phases are prophase, metaphase, anaphase and telophase. In metaphase the chromosomes line up in the middle. Cytokinesis then splits the cell." }));
    expect(quiz.questions).toHaveLength(7);
    for (const q of quiz.questions.filter((x: { type: string }) => x.type === "mcq")) {
      expect(q.options).toHaveLength(4);
      expect(q.answer).toBeGreaterThanOrEqual(0);
      expect(q.answer).toBeLessThan(4);
    }
  });
  it("reads text from a photo", async () => {
    const imageBase64 = fs.readFileSync(process.env.LIVE_AI_PHOTO!).toString("base64");
    expect(await ask("Scan", "/api/ai/scan", { imageBase64 })).toMatch(/Scallopini[\s\S]*Marsala/i);
  });
  it("answers the website demo", async () => {
    expect((await ask("Website demo", "/api/ai/demo", { prompt: "Write a discussion post about whether social media helps or hurts friendships" })).split(/\s+/).length).toBeGreaterThan(80);
  });
  it("sums up a writing style", async () => {
    expect(await ask("Writing style", "/api/tone-profile", { writingSample: "Okay so honestly I think group projects are fine? Like, they're annoying, but you learn who shows up. I once... never mind. Point is, they work if everybody texts back." })).not.toMatch(/"toneSummary":null/);
  });
});
