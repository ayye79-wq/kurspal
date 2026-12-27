import { openai } from "@workspace/integrations-openai-ai-server";
import { AI_TEXT } from "./aiModels";
import { recordAiUsage } from "./aiUsage";
import { logger } from "./logger";

// Every draft is a starting point the student edits. The AI writes plainly and in the
// student's style, makes nothing up, and is never asked to hide that it helped (see Terms,
// Academic Integrity). The small model can't reliably decide which rules apply while it
// writes, so that is decided first and it only gets the rules for this prompt.

type Message = { role: "system"; content: string };

const PLAIN = `- Never make up quotes, statistics or sources.
- Use everyday words and short sentences: "makes worse" not "exacerbates", "important" not "crucial", "different views" not "diverse perspectives".`;

const NO_STORY = `- Use "I" only for opinions, like "I think". Don't describe anything you did, saw or noticed, and don't mention friends or your own feed.`;

const BLANKS = `- The prompt asks for the student's own story. You don't know it, so you must not tell one. Put a [blank] in place of every event, person, place, feeling and result. Every sentence about what "I" or "we" did must have a blank in it. You may explain the class concept in full, because that isn't their story.
Example for "Describe a time you had to learn something difficult and relate it to growth mindset":
"The hardest thing I've had to learn was [what it was]. At first I [how you reacted when it went badly]. Growth mindset means believing you can get better at something with practice. Someone with a fixed mindset sees a mistake as proof they can't do it. For me, the moment that changed was when [what happened]. After that, I [what you did differently]. I think the practice mattered more than talent, because [your reason]."`;

const rules = (parts: string[]): Message => ({ role: "system", content: `Follow these rules for the draft:\n${parts.join("\n")}` });

const reading = (hasMaterials: boolean) =>
  hasMaterials
    ? "- Mention a reading or the class only for points that appear in the course context."
    : `- You have not seen any class reading, so don't mention one, even if the prompt asks for it. The student adds that part. Explain ideas as general knowledge. Never write "the reading", "this week" or "in class".`;

/** Does the prompt ask for something that happened to the student? On failure, assumes not. */
async function asksForOwnStory(prompt: string, userId: string | null): Promise<boolean> {
  try {
    const res = await openai.chat.completions.create({
      ...AI_TEXT,
      // Room for one word, plus the few hidden tokens some models add.
      max_completion_tokens: 200,
      messages: [
        {
          role: "system",
          content: `Does this class prompt ask the student to tell about something from their own life, such as a personal experience, memory, job, family or team? Asking for an opinion, or about people in general, is NO. Answer only YES or NO.`,
        },
        { role: "user", content: prompt.slice(0, 3000) },
      ],
    });
    recordAiUsage({ userId, feature: "draft-check", model: AI_TEXT.model, usage: res.usage });
    return /^\W*yes/i.test(res.choices[0]?.message?.content ?? "");
  } catch (err) {
    logger.warn({ err }, "Draft check failed");
    return false;
  }
}

/** `note` goes above the draft for the student; `rules` goes last in the messages, where the model follows it best. */
export async function prepareDraft(prompt: string, hasMaterials: boolean, userId: string | null): Promise<{ note: string; rules: Message }> {
  const ownStory = await asksForOwnStory(prompt, userId);
  const notes = [
    ownStory && "This prompt asks for your own story, so fill in the [blanks] and change anything that isn't how it happened.",
    !hasMaterials && /\b(readings?|textbook|chapters?|articles?|lectures?)\b/i.test(prompt) && "I haven't seen your reading, so add its title and a point from it.",
  ].filter(Boolean);
  return {
    // Plain text in square brackets, like the blanks: the website shows drafts without formatting.
    note: notes.length ? `[Note from Kurspal: ${notes.join(" ")} Delete this note when you're done.]\n\n` : "",
    rules: rules([ownStory ? BLANKS : NO_STORY, reading(hasMaterials), PLAIN]),
  };
}

export const replyRules = (hasMaterials: boolean): Message => rules([NO_STORY, reading(hasMaterials), PLAIN]);
