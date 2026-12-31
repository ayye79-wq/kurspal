import { Router, type IRouter } from "express";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, chatsTable, chatMessagesTable } from "@workspace/db";
import { requireAuth } from "../middlewares/clerkAuthMiddleware";
import { titleFrom } from "../lib/chats";

// A student's saved chats. Questions and answers are saved while chatting, in /ai/chat.
const router: IRouter = Router();

const Id = z.coerce.number().int().positive().max(2_147_483_647);
const RenameBody = z.object({ title: z.string().trim().min(1).max(200) });

const own = (chatId: number, userId: string) => and(eq(chatsTable.id, chatId), eq(chatsTable.userId, userId));

router.get("/courses/:courseId/chats", requireAuth, async (req, res): Promise<void> => {
  const courseId = Id.safeParse(req.params.courseId);
  if (!courseId.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  res.json(
    await db
      .select({ id: chatsTable.id, title: chatsTable.title, updatedAt: chatsTable.updatedAt })
      .from(chatsTable)
      .where(and(eq(chatsTable.courseId, courseId.data), eq(chatsTable.userId, req.clerkUserId!)))
      .orderBy(desc(chatsTable.updatedAt), desc(chatsTable.id)),
  );
});

router.get("/chats/:id", requireAuth, async (req, res): Promise<void> => {
  const id = Id.safeParse(req.params.id);
  const [chat] = id.success ? await db.select().from(chatsTable).where(own(id.data, req.clerkUserId!)) : [];
  if (!chat) {
    res.status(404).json({ error: "Chat not found" });
    return;
  }
  const messages = await db
    .select({ role: chatMessagesTable.role, content: chatMessagesTable.content, mode: chatMessagesTable.mode })
    .from(chatMessagesTable)
    .where(eq(chatMessagesTable.chatId, chat.id))
    .orderBy(asc(chatMessagesTable.id));
  res.json({ id: chat.id, courseId: chat.courseId, title: chat.title, messages });
});

router.patch("/chats/:id", requireAuth, async (req, res): Promise<void> => {
  const id = Id.safeParse(req.params.id);
  const body = RenameBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Please enter a name of up to 200 characters." });
    return;
  }
  const [chat] = id.success
    ? await db
        .update(chatsTable)
        .set({ title: titleFrom(body.data.title) })
        .where(own(id.data, req.clerkUserId!))
        .returning({ id: chatsTable.id, title: chatsTable.title })
    : [];
  if (!chat) {
    res.status(404).json({ error: "Chat not found" });
    return;
  }
  res.json(chat);
});

router.delete("/chats/:id", requireAuth, async (req, res): Promise<void> => {
  const id = Id.safeParse(req.params.id);
  const deleted = id.success ? await db.delete(chatsTable).where(own(id.data, req.clerkUserId!)).returning({ id: chatsTable.id }) : [];
  if (!deleted.length) {
    res.status(404).json({ error: "Chat not found" });
    return;
  }
  res.sendStatus(204);
});

export default router;
