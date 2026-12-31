import { and, desc, eq, gt, lte } from "drizzle-orm";
import { db, chatsTable, chatMessagesTable, coursesTable } from "@workspace/db";

export const MAX_TITLE_CHARS = 80;

// Postgres refuses this character, and text copied from some PDFs contains it.
const clean = (text: string) => text.replaceAll("\u0000", "");

export function titleFrom(question: string): string {
  const line = clean(question).replace(/\s+/g, " ").trim();
  if (!line) return "New chat";
  const letters = [...line];
  return letters.length > MAX_TITLE_CHARS ? `${letters.slice(0, MAX_TITLE_CHARS - 1).join("").trimEnd()}…` : line;
}

type Question = {
  userId: string;
  courseId: number;
  chatId?: number | null;
  text: string;
  mode?: string;
  /** The student pressed "Try again", so the last question is answered anew instead of asked twice. */
  retry?: boolean;
};

export type SavedQuestion = { chatId: number; saveAnswer: (answer: string) => Promise<void> };

/**
 * Saves a question before the AI answers it. Starts a new chat when there is none, or when it was deleted in another
 * tab. Returns null if the course isn't the student's.
 */
export async function saveQuestion({ userId, courseId, chatId, text, mode, retry }: Question): Promise<SavedQuestion | null> {
  const content = clean(text);
  return db.transaction(async (tx) => {
    const [course] = await tx
      .select({ id: coursesTable.id })
      .from(coursesTable)
      .where(and(eq(coursesTable.id, courseId), eq(coursesTable.userId, userId)));
    if (!course) return null;

    const [open] = chatId
      ? await tx
          .update(chatsTable)
          .set({ updatedAt: new Date() })
          .where(and(eq(chatsTable.id, chatId), eq(chatsTable.userId, userId), eq(chatsTable.courseId, courseId)))
          .returning({ id: chatsTable.id })
      : [];
    const chat = open ?? (await tx
      .insert(chatsTable)
      .values({ userId, courseId, title: titleFrom(content) })
      .returning({ id: chatsTable.id }))[0];

    // What an answer to a retried question replaces. The old answer stays until the new one is complete.
    let replaced: { after: number; upTo: number } | null = null;
    if (open && retry) {
      const [newest] = await tx
        .select()
        .from(chatMessagesTable)
        .where(eq(chatMessagesTable.chatId, chat.id))
        .orderBy(desc(chatMessagesTable.id))
        .limit(1);
      const [asked] = await tx
        .select()
        .from(chatMessagesTable)
        .where(and(eq(chatMessagesTable.chatId, chat.id), eq(chatMessagesTable.role, "user")))
        .orderBy(desc(chatMessagesTable.id))
        .limit(1);
      // Something else was asked last if the chat went on in another tab; then this is simply a new question.
      if (asked && asked.content === content) replaced = { after: asked.id, upTo: newest.id };
    }
    if (!replaced) await tx.insert(chatMessagesTable).values({ chatId: chat.id, role: "user", content, mode });

    return {
      chatId: chat.id,
      saveAnswer: (answer) =>
        db.transaction(async (later) => {
          // Fails, and saves nothing, if the chat was deleted meanwhile.
          await later.insert(chatMessagesTable).values({ chatId: chat.id, role: "assistant", content: clean(answer) });
          if (replaced) {
            await later.delete(chatMessagesTable).where(and(
              eq(chatMessagesTable.chatId, chat.id),
              gt(chatMessagesTable.id, replaced.after),
              lte(chatMessagesTable.id, replaced.upTo),
            ));
          }
          await later.update(chatsTable).set({ updatedAt: new Date() }).where(eq(chatsTable.id, chat.id));
        }),
    };
  });
}
