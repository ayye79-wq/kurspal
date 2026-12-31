import { index, integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { coursesTable } from "./courses";

/** A student's saved chat in one course. Goes when the course goes. */
export const chatsTable = pgTable("chats", {
  id: serial("id").primaryKey(),
  userId: text("user_id").notNull(),
  courseId: integer("course_id").notNull().references(() => coursesTable.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // When something was last asked or answered. Renaming doesn't move a chat up the list.
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("chats_course_id_idx").on(table.courseId), index("chats_user_id_idx").on(table.userId)]);

export const chatMessagesTable = pgTable("chat_messages", {
  id: serial("id").primaryKey(),
  chatId: integer("chat_id").notNull().references(() => chatsTable.id, { onDelete: "cascade" }),
  role: text("role").$type<"user" | "assistant">().notNull(),
  content: text("content").notNull(),
  // The button the question was sent with (explain, discussion, assignment), which decides how its answer is shown.
  mode: text("mode"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("chat_messages_chat_id_idx").on(table.chatId)]);

export type Chat = typeof chatsTable.$inferSelect;
export type ChatMessage = typeof chatMessagesTable.$inferSelect;
