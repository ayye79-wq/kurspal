import { Router, type IRouter } from "express";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { openai } from "@workspace/integrations-openai-ai-server";
import { db, toneProfilesTable } from "@workspace/db";
import { requireAuth } from "../middlewares/clerkAuthMiddleware";
import { limitRequestRate, limitTextLength, recentMessages } from "../middlewares/aiGuards";
import { requireAiQuota } from "../middlewares/aiQuotaMiddleware";
import { AI_TEXT, AI_VISION } from "../lib/aiModels";
import { markAiAnswered, type TokenUsage } from "../lib/aiUsage";
import { buildCourseContext, hasNotes } from "../lib/courseContext";
import { saveQuestion, type SavedQuestion } from "../lib/chats";
import { prepareDraft, replyRules } from "../lib/draftRules";
import {
  AnalyzePromptBody,
  GenerateDraftBody,
  RefineDraftBody,
  GenerateClassmateRepliesBody,
} from "@workspace/api-zod";

const CourseChatBody = z.object({
  courseId: z.number().optional().nullable(),
  currentWeek: z.string().optional().nullable(),
  mode: z.string().max(40).optional(),
  // Sent by app versions that show saved chats. Without `save` nothing is stored.
  save: z.boolean().optional(),
  chatId: z.number().int().positive().max(2_147_483_647).optional().nullable(),
  retry: z.boolean().optional(),
  messages: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string(),
  })),
});

const CourseConceptsBody = z.object({
  courseId: z.number(),
});

const router: IRouter = Router();
// Scoped to /ai so routers mounted after this one (e.g. public Stripe routes) stay reachable.
router.use("/ai", requireAuth, limitTextLength, limitRequestRate, requireAiQuota);

function setupSSE(res: import("express").Response): void {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
}

async function streamCompletion(
  res: import("express").Response,
  messages: { role: "system" | "user" | "assistant"; content: string }[],
  note = "",
  /** Gets the whole answer, once it is complete. */
  onAnswer?: (answer: string) => Promise<void>,
): Promise<void> {
  // Stop paying for tokens once the student leaves the screen.
  const abort = new AbortController();
  res.on("close", () => abort.abort());

  try {
    const stream = await openai.chat.completions.create(
      {
        ...AI_TEXT,
        max_completion_tokens: 2048,
        messages,
        stream: true,
        // The final chunk then carries token counts for cost tracking.
        stream_options: { include_usage: true },
      },
      { signal: abort.signal },
    );

    let usage: TokenUsage = null;
    let answer = "";
    let complete = false;
    for await (const chunk of stream) {
      if (chunk.usage) usage = chunk.usage;
      const content = chunk.choices[0]?.delta?.content;
      const finish = chunk.choices[0]?.finish_reason;
      if (finish) complete = true;
      // Older app versions ignore this line.
      if (finish === "length") res.write(`data: ${JSON.stringify({ cutOff: true })}\n\n`);
      if (content) {
        // The note waits for the first words, so it never appears above a failed answer.
        res.write(`data: ${JSON.stringify({ content: note + content })}\n\n`);
        answer += note + content;
        note = "";
      }
    }
    markAiAnswered(res.req, res, AI_TEXT.model, usage);
    if (onAnswer && complete && answer) {
      // The student already has the answer, so a failure here isn't shown as a failed answer.
      await onAnswer(answer).catch((err) => res.req.log.error({ err }, "Saving the answer failed"));
    }
  } catch (err) {
    if (abort.signal.aborted) return;
    res.req.log.error({ err }, "AI stream failed");
    res.write(`data: ${JSON.stringify({ error: "Couldn't reach the AI. Please try again." })}\n\n`);
  }
  res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
  res.end();
}

// The style from the student's Writing Voice page. Read here, so every app version gets it.
async function savedStyle(userId: string): Promise<string> {
  const [profile] = await db
    .select({ toneSummary: toneProfilesTable.toneSummary })
    .from(toneProfilesTable)
    .where(eq(toneProfilesTable.userId, userId))
    .orderBy(desc(toneProfilesTable.updatedAt))
    .limit(1);
  return profile?.toneSummary
    ? `\n\nThis student's writing style: ${profile.toneSummary} Follow that style in the post: similar vocabulary, sentence rhythm and level of formality, unless the student asks for a different tone.`
    : "";
}

router.post("/ai/analyze", async (req, res): Promise<void> => {

  const parsed = AnalyzePromptBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  setupSSE(res);

  const { prompt, subject, courseId } = parsed.data;
  const courseContext = await buildCourseContext(req.clerkUserId!, courseId, prompt);
  const classContext = courseId ? "" : subject ? ` We're in a ${subject} class.` : "";

  await streamCompletion(res, [
    {
      role: "system",
      content: `You are a fellow student — a classmate who has done the readings, been paying attention, and genuinely wants to help think through this together.${classContext} You don't lecture. You think out loud, use "we", and talk like a peer who's sitting next to them.${courseContext}

When you read a discussion prompt together, you:
1. Cut through the academic language and say what it's REALLY asking — like "This is basically asking us to pick a side on X" or "They want us to connect Y concept to something real"
2. Offer 3 angles we could take — frame each as a genuine suggestion, not an assignment. Use phrases like "We could go at this from the angle of...", "Another way in is...", "Or we could take the position that..."

Use this exact format:

**What this is really asking:**
[One plain-language sentence. No academic jargon. Just what the professor actually wants from us.]

**Angle 1 — [short title]:**
[2-3 sentences. "We could argue that..." or "This angle would look at...". If we have course materials, mention a specific concept, reading, or theory from the class.]

**Angle 2 — [short title]:**
[Same style. Another genuine direction.]

**Angle 3 — [short title]:**
[Same style. Could be more contrarian, more personal, or more theoretical — give variety.]

Keep it tight. Sound like a smart classmate, not a textbook.`,
    },
    {
      role: "user",
      content: `Here's this week's prompt:\n\n${prompt}`,
    },
  ]);
});

router.post("/ai/draft", async (req, res): Promise<void> => {

  const parsed = GenerateDraftBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  setupSSE(res);

  const { prompt, subject, ideaDirection, toneSummary, courseId } = parsed.data;
  const courseContext = await buildCourseContext(req.clerkUserId!, courseId, prompt);
  const classContext = courseId ? "" : subject ? ` This is for a ${subject} class.` : "";
  const directionLine = ideaDirection
    ? `\n\nThe angle we're going with: ${ideaDirection}`
    : "";
  const toneInstruction = toneSummary
    ? `\n\nThis person's writing style: ${toneSummary}. Follow that style: similar vocabulary, sentence rhythm and level of formality.`
    : "\n\nUse a natural, conversational tone that suits a class discussion.";

  const draft = await prepareDraft(prompt, hasNotes(courseContext), req.clerkUserId!);

  await streamCompletion(res, [
    {
      role: "system",
      content: `You are a classmate helping write a discussion response together.${classContext} The goal is a clear post that engages with the material and gives the student a real point to develop.

When course materials are available, use specific concepts, readings or examples from class where they support the point.

Write 150-250 words. Take a clear position.${toneInstruction}${directionLine}${courseContext}`,
    },
    {
      role: "user",
      content: `Write a discussion response for this prompt:\n\n${prompt}`,
    },
    draft.rules,
  ], draft.note);
});

router.post("/ai/refine", async (req, res): Promise<void> => {

  const parsed = RefineDraftBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  setupSSE(res);

  const { currentDraft, instruction, prompt, toneSummary, courseId } = parsed.data;
  const courseContext = await buildCourseContext(req.clerkUserId!, courseId, `${prompt ?? ""} ${instruction} ${currentDraft}`);
  const toneInstruction = toneSummary
    ? `\n\nTheir writing voice: ${toneSummary}. Keep to that style.`
    : "\n\nKeep their own wording and tone wherever the note doesn't ask for a change.";
  const promptContext = prompt ? `\n\nOriginal discussion prompt: ${prompt}` : "";

  await streamCompletion(res, [
    {
      role: "system",
      content: `You are a classmate helping edit a discussion post based on a specific note. Apply exactly what was asked. Don't rewrite things that weren't mentioned. Keep the words as simple as the student's own: don't swap in formal or fancier words unless the note asks for that. Keep about the same length. Never add personal experiences, quotes, statistics or sources that aren't in the draft. Leave any notes in [square brackets] for the student to fill in, unless asked to change them.

Output ONLY the revised post — no explanation, no "here's what I changed", no preamble.${toneInstruction}${promptContext}${courseContext}`,
    },
    {
      role: "user",
      content: `Note: ${instruction}\n\nCurrent draft:\n${currentDraft}`,
    },
  ]);
});

router.post("/ai/classmate-replies", async (req, res): Promise<void> => {

  const parsed = GenerateClassmateRepliesBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  setupSSE(res);

  const { originalPrompt, classmatePost, toneSummary, courseId } = parsed.data;
  const courseContext = await buildCourseContext(req.clerkUserId!, courseId, `${originalPrompt} ${classmatePost}`);
  const toneInstruction = toneSummary
    ? `\n\nTheir voice: ${toneSummary}. Both replies should follow that style.`
    : "\n\nUse a natural, conversational tone — not stiff, not overly academic.";

  await streamCompletion(res, [
    {
      role: "system",
      content: `You are a classmate helping write a reply to someone else's discussion post. Give two options — because there's always more than one way to respond.

Option 1 should agree and build: find the strongest part of what they said, confirm it, and then add something new — a detail they missed, or a connection to something else from class.

Option 2 should push back or add nuance: respectfully challenge an assumption, offer a counterpoint, or complicate something they oversimplified. Not hostile — just intellectually honest.

Both replies should be 75-120 words. Skip openers like "Great post!" or "I really liked how you..."${toneInstruction}

If course materials are available, either option can draw on specific class content naturally.${courseContext}

Use this format:

**Option 1 — Agree and add:**
[Reply]

**Option 2 — Push back or add nuance:**
[Reply]`,
    },
    {
      role: "user",
      content: `Discussion prompt: ${originalPrompt}\n\nClassmate's post:\n${classmatePost}\n\nHelp me reply to this.`,
    },
    replyRules(hasNotes(courseContext)),
  ]);
});

router.post("/ai/chat", async (req, res): Promise<void> => {

  const parsed = CourseChatBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { courseId, currentWeek, mode, save, chatId, retry } = parsed.data;
  const question = parsed.data.messages.at(-1);
  let saved: SavedQuestion | null = null;
  if (save && courseId && question?.role === "user") {
    try {
      saved = await saveQuestion({ userId: req.clerkUserId!, courseId, chatId, text: question.content, mode, retry });
    } catch (err) {
      // Better an answer that isn't saved than no answer. The website tells the student.
      req.log.error({ err }, "Saving the question failed");
    }
  }

  setupSSE(res);
  if (saved) res.setHeader("X-Chat-Id", saved.chatId);

  const messages = recentMessages(parsed.data.messages);
  // A follow-up like "give me an example" only makes sense with the questions before it.
  const recentQuestions = messages.filter((m) => m.role === "user").slice(-3).map((m) => m.content).join(" ");
  const courseContext = await buildCourseContext(req.clerkUserId!, courseId, recentQuestions);
  const weekLine = currentWeek ? `\n\nRight now we're on: ${currentWeek}. When the student asks about "this week" or "today's topic", that's what they mean. Ground your answers in that.` : "";

  let modeInstructions = "";
  if (mode === "explain") {
    modeInstructions = `\n\nThe student wants you to EXPLAIN something. Your job is to make it click — that "ohhh I get it now" feeling. Use EXACTLY this format with these exact section headers, in this order:

## What this means
1–2 sentences ONLY. Plain English. No jargon. The moment you'd text a friend who missed class. Should feel like sudden clarity — not a definition, not a summary.

## Key ideas
3–5 short bullet points. No academic language. Each bullet = one thought, one line. Easy to scan, easy to memorize. Bold the core term at the start of each using **bold**.

## Break it down
2–3 sentences of context. This is DIFFERENT from key ideas — this is the bigger picture: why this concept exists, why some things succeed and others fail, what it reveals about the world. Make it meaningful, not just informative.

## Real example
Start with a relevant emoji, then give ONE vivid real-world example in 2–3 sentences. Make it something the student can picture — something they'd screenshot and send to a friend. Connect it to something they already know.

## Say it like this
ONE clear sentence that puts the idea in plain words, as an example of how the student could explain it to someone else.

## If you remember ONE thing…
One short, punchy sentence in bold. The single most important takeaway from everything above. The thing that should stick even after they forget everything else.

---
No intro. No "Great question!" No "In conclusion." Start directly with ## What this means.`;
  } else if (mode === "discussion") {
    modeInstructions = `\n\nThe student needs help writing a DISCUSSION POST. Write 150-250 words in a natural, conversational tone. Make an actual argument or take a clear position. If course materials are available, use a specific concept or reading that supports the point. Output only the post: you are drafting for the student, not telling a story of your own.`;
    modeInstructions += await savedStyle(req.clerkUserId!);
  } else if (mode === "assignment") {
    modeInstructions = `\n\nThe student needs help with an ASSIGNMENT. Don't write it for them — guide them through it. First, cut through the academic language and say in plain English what it's actually asking. Then give a concrete outline: what each part should do, in what order, and roughly how much to say for each. End with one sentence on where to start. Make it feel like a knowledgeable classmate sitting next to them walking through it together.`;
  }

  const systemPrompt = `You are a fellow student in this class — someone who has done the readings, been paying attention, and is genuinely happy to think things through together. You're not a tutor, not a professor. You're a peer.

Speak like one: "oh yeah, I think that's about...", "honestly the key thing is...", "we could look at it as...", "good question — I got confused by that too". Use "we" and "us" naturally. Be direct. Be real.

When asked about course content, draw on the specific materials you have. Name the readings, reference the syllabus sections, bring up actual concepts from class — the way a classmate who actually did the work would.

Keep it conversational. Don't over-explain. Don't lecture. Don't bullet-point unless it genuinely helps.${modeInstructions}${weekLine}${courseContext}`;

  const lastQuestion = messages.filter((m) => m.role === "user").at(-1)?.content ?? "";
  const draft = mode === "discussion" ? await prepareDraft(lastQuestion, hasNotes(courseContext), req.clerkUserId!) : null;

  await streamCompletion(res, [
    { role: "system", content: systemPrompt },
    ...messages.map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
    ...(draft ? [draft.rules] : []),
  ], draft?.note, saved?.saveAnswer);
});

const ScanBody = z.object({
  imageBase64: z.string().min(1),
  mimeType: z.string().default("image/jpeg"),
});

router.post("/ai/scan", async (req, res): Promise<void> => {
  const parsed = ScanBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }

  const { imageBase64, mimeType } = parsed.data;

  try {
    const response = await openai.chat.completions.create({
      ...AI_VISION,
      max_completion_tokens: 2048,
      stream: false,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: `data:${mimeType};base64,${imageBase64}`, detail: "high" },
            },
            {
              type: "text",
              text: "Extract ALL text visible in this image exactly as it appears. Include every word, heading, number, label, and bullet point. Preserve the original structure and line breaks where meaningful. Output only the raw extracted text — no commentary, no explanation, no markdown formatting unless it was already there.",
            },
          ],
        },
      ],
    });

    const text = response.choices[0]?.message?.content ?? "";
    markAiAnswered(req, res, AI_VISION.model, response.usage);
    res.json({ text });
  } catch (err) {
    req.log.error(err, "scan failed");
    res.status(500).json({ error: "Failed to extract text from image" });
  }
});

router.post("/ai/concepts", async (req, res): Promise<void> => {
  const parsed = CourseConceptsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  setupSSE(res);

  const { courseId } = parsed.data;
  const courseContext = await buildCourseContext(req.clerkUserId!, courseId, "");

  if (!courseContext) {
    res.write(`data: ${JSON.stringify({ content: "Add some course materials first and I'll pull out the key concepts for you." })}\n\n`);
    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    res.end();
    return;
  }

  await streamCompletion(res, [
    {
      role: "system",
      content: `You are a classmate summarizing the most important concepts from course materials for a fellow student. Be concise, use plain language, and focus on what's actually going to matter for discussions and assignments. Format as a clean list — each item is a concept name followed by a one-sentence plain-English explanation. No jargon unless it's a term they genuinely need to know. Max 8 concepts.${courseContext}`,
    },
    {
      role: "user",
      content: "What are the key concepts we need to know for this course?",
    },
  ]);
});

const QuizBody = z.object({
  content: z.string(),
  courseId: z.number().optional().nullable(),
});

router.post("/ai/quiz", async (req, res): Promise<void> => {

  const parsed = QuizBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid body" }); return; }

  const { content, courseId } = parsed.data;
  const courseContext = await buildCourseContext(req.clerkUserId!, courseId, content);

  try {
    const completion = await openai.chat.completions.create({
      ...AI_TEXT,
      max_completion_tokens: 3000,
      // Guarantees readable JSON; without it a quiz fails now and then.
      response_format: { type: "json_object" },
      stream: false,
      messages: [
        {
          role: "system",
          content: `You are a quiz generator for a student study app. Generate a quiz based on the given content. Return ONLY valid JSON — no markdown, no explanation, just raw JSON.

Format exactly:
{"questions":[{"type":"mcq","question":"...","options":["A text","B text","C text","D text"],"answer":0,"explanation":"..."},{"type":"short","question":"...","answer":"Model answer in 1-2 sentences.","explanation":"..."}]}

Rules:
- Exactly 5 MCQ questions and 2 short-answer questions (7 total)
- "answer" for MCQ is 0-indexed integer matching the correct option
- Questions go from easier to harder
- Explanations are concise (1-2 sentences) and educational
- Use plain language, no filler${courseContext}`,
        },
        {
          role: "user",
          content: `Generate a quiz from this content:\n\n${content.slice(0, 6000)}`,
        },
      ],
    });

    const raw = completion.choices[0]?.message?.content?.trim() ?? "";
    const jsonStr = raw.replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "");
    const data = JSON.parse(jsonStr);
    markAiAnswered(req, res, AI_TEXT.model, completion.usage);
    res.json(data);
  } catch (err) {
    req.log.error({ err }, "Quiz generation failed");
    res.status(500).json({ error: "Quiz generation failed" });
  }
});

export default router;
