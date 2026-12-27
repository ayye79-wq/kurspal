// The OpenAI models the server uses, in one place. OpenAI retires models a few times a year
// (developers.openai.com/api/docs/deprecations); a new one can be set on the server without a code change.
type Effort = "none" | "low";

// These answers don't need long thinking. Sol and Astra models refuse "none".
const effortFor = (model: string): Effort => (/sol|astra/.test(model) ? "low" : "none");

const settings = (fromServer: string | undefined, standard: string) => {
  const model = fromServer?.trim() || standard;
  return { model, reasoning_effort: effortFor(model) };
};

/** Drafts, chat, quizzes, summaries and the website demo. */
export const AI_TEXT = settings(process.env.AI_TEXT_MODEL, "gpt-6-luna");
/** Reading text from a photo. */
export const AI_VISION = settings(process.env.AI_VISION_MODEL, "gpt-6.1-terra");
