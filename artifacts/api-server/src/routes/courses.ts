import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { eq, desc, and, count, gt, isNotNull } from "drizzle-orm";
import multer from "multer";
import { db, coursesTable, courseMaterialsTable, assignmentsTable } from "@workspace/db";
import {
  CreateCourseBody,
  UpdateCourseBody,
  AddCourseMaterialBody,
} from "@workspace/api-zod";
import { openai } from "@workspace/integrations-openai-ai-server";
import { AI_TEXT } from "../lib/aiModels";
import { recordAiUsage } from "../lib/aiUsage";
import { logger } from "../lib/logger";
import { cleanText, readPdf, readWord, UnreadableDocument } from "../lib/readDocument";
import { z } from "zod";
import { requireAuth } from "../middlewares/clerkAuthMiddleware";

const router: IRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const WORD_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

// Answers a refused file as JSON, which the apps show to the student.
function receiveFile(req: Request, res: Response, next: NextFunction): void {
  upload.single("file")(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({ error: "This file is too big. The limit is 10 MB." });
      return;
    }
    next(err);
  });
}

// The phone app (up to 1.0.3) uploads a file and then saves the returned text as well.
// This finds the copy the upload already saved, so the document isn't listed twice.
async function findJustUploaded(courseId: number, title: string, content: string) {
  const [material] = await db
    .select()
    .from(courseMaterialsTable)
    .where(and(
      eq(courseMaterialsTable.courseId, courseId),
      eq(courseMaterialsTable.title, title),
      eq(courseMaterialsTable.content, content),
      isNotNull(courseMaterialsTable.fileName),
      gt(courseMaterialsTable.createdAt, new Date(Date.now() - 10 * 60 * 1000)),
    ))
    .limit(1);
  return material;
}

async function autoSummarizeMaterial(userId: string, title: string, content: string): Promise<string | null> {
  try {
    const excerpt = content.slice(0, 3000);
    const response = await openai.chat.completions.create({
      ...AI_TEXT,
      messages: [
        {
          role: "system",
          content: "You are a concise academic assistant. Given a course material title and an excerpt of its content, write a single sentence (max 20 words) summarizing what this material covers. Be specific. Do not start with 'This' or 'The'. Just state what it covers directly.",
        },
        {
          role: "user",
          content: `Title: ${title}\n\nContent:\n${excerpt}`,
        },
      ],
      max_completion_tokens: 100,
    });
    recordAiUsage({ userId, feature: "material-summary", model: AI_TEXT.model, usage: response.usage });
    return response.choices[0]?.message?.content?.trim() ?? null;
  } catch (err) {
    logger.warn({ err }, "Material summary failed");
    return null;
  }
}

const IdParam = z.object({ id: z.coerce.number().int().positive() });
const MaterialIdParam = z.object({ courseId: z.coerce.number().int().positive(), materialId: z.coerce.number().int().positive() });

const COURSE_COLORS = [
  "#6B8F71", "#8B7355", "#7B8FA1", "#9B7B8F", "#8B9B7B",
  "#A17B6B", "#7B9B8B", "#8F8B7B", "#7B7B9B", "#9B8B7B",
];

router.get("/courses", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.clerkUserId!;
  const courses = await db
    .select()
    .from(coursesTable)
    .where(eq(coursesTable.userId, userId))
    .orderBy(desc(coursesTable.createdAt));
  const [materials, assignments] = await Promise.all([
    db
      .select({ courseId: courseMaterialsTable.courseId, total: count() })
      .from(courseMaterialsTable)
      .innerJoin(coursesTable, eq(courseMaterialsTable.courseId, coursesTable.id))
      .where(eq(coursesTable.userId, userId))
      .groupBy(courseMaterialsTable.courseId),
    db
      .select({ courseId: assignmentsTable.courseId, total: count() })
      .from(assignmentsTable)
      .where(eq(assignmentsTable.userId, userId))
      .groupBy(assignmentsTable.courseId),
  ]);
  const materialCounts = new Map(materials.map((m) => [m.courseId, m.total]));
  const assignmentCounts = new Map(assignments.map((a) => [a.courseId, a.total]));
  res.json(courses.map((course) => ({
    ...course,
    materialCount: materialCounts.get(course.id) ?? 0,
    assignmentCount: assignmentCounts.get(course.id) ?? 0,
  })));
});

router.post("/courses", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.clerkUserId!;
  const parsed = CreateCourseBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const randomColor = parsed.data.color ?? COURSE_COLORS[Math.floor(Math.random() * COURSE_COLORS.length)]!;
  const { color: _color, ...rest } = parsed.data;
  const [course] = await db
    .insert(coursesTable)
    .values({ color: randomColor, userId, ...rest })
    .returning();
  res.status(201).json(course);
});

router.get("/courses/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.clerkUserId!;
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const [course] = await db
    .select()
    .from(coursesTable)
    .where(and(eq(coursesTable.id, params.data.id), eq(coursesTable.userId, userId)));
  if (!course) {
    res.status(404).json({ error: "Course not found" });
    return;
  }
  const materials = await db
    .select()
    .from(courseMaterialsTable)
    .where(eq(courseMaterialsTable.courseId, params.data.id))
    .orderBy(desc(courseMaterialsTable.createdAt));
  const assignments = await db
    .select()
    .from(assignmentsTable)
    .where(and(eq(assignmentsTable.courseId, params.data.id), eq(assignmentsTable.userId, userId)))
    .orderBy(desc(assignmentsTable.createdAt));
  res.json({ ...course, materials, assignments });
});

router.put("/courses/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.clerkUserId!;
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const parsed = UpdateCourseBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const updateData: Record<string, unknown> = {};
  if (parsed.data.name !== undefined) updateData.name = parsed.data.name;
  if (parsed.data.instructor !== undefined) updateData.instructor = parsed.data.instructor ?? undefined;
  if (parsed.data.term !== undefined) updateData.term = parsed.data.term ?? undefined;
  if (parsed.data.description !== undefined) updateData.description = parsed.data.description ?? undefined;
  if (parsed.data.color !== undefined && parsed.data.color !== null) updateData.color = parsed.data.color;
  const [updated] = await db
    .update(coursesTable)
    .set(updateData)
    .where(and(eq(coursesTable.id, params.data.id), eq(coursesTable.userId, userId)))
    .returning();
  if (!updated) {
    res.status(404).json({ error: "Course not found" });
    return;
  }
  res.json(updated);
});

router.delete("/courses/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.clerkUserId!;
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const [deleted] = await db
    .delete(coursesTable)
    .where(and(eq(coursesTable.id, params.data.id), eq(coursesTable.userId, userId)))
    .returning();
  if (!deleted) {
    res.status(404).json({ error: "Course not found" });
    return;
  }
  res.sendStatus(204);
});

router.get("/courses/:id/materials", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.clerkUserId!;
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const [course] = await db
    .select()
    .from(coursesTable)
    .where(and(eq(coursesTable.id, params.data.id), eq(coursesTable.userId, userId)));
  if (!course) {
    res.status(404).json({ error: "Course not found" });
    return;
  }
  const materials = await db
    .select()
    .from(courseMaterialsTable)
    .where(eq(courseMaterialsTable.courseId, params.data.id))
    .orderBy(desc(courseMaterialsTable.createdAt));
  res.json(materials);
});

router.post("/courses/:id/materials", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.clerkUserId!;
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const parsed = AddCourseMaterialBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [course] = await db
    .select()
    .from(coursesTable)
    .where(and(eq(coursesTable.id, params.data.id), eq(coursesTable.userId, userId)));
  if (!course) {
    res.status(404).json({ error: "Course not found" });
    return;
  }
  const uploaded = await findJustUploaded(params.data.id, parsed.data.title, parsed.data.content);
  if (uploaded) {
    res.status(201).json(uploaded);
    return;
  }
  const summary = await autoSummarizeMaterial(userId, parsed.data.title, parsed.data.content);
  const [material] = await db
    .insert(courseMaterialsTable)
    .values({ courseId: params.data.id, ...parsed.data, summary })
    .returning();
  res.status(201).json(material);
});

router.post("/courses/:id/materials/upload", requireAuth, receiveFile, async (req: Request, res: Response): Promise<void> => {
  const userId = req.clerkUserId!;
  const params = IdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: "No file provided" });
    return;
  }

  const { title, materialType } = req.body as { title?: string; materialType?: string };
  if (!title) {
    res.status(400).json({ error: "title is required" });
    return;
  }

  const [course] = await db
    .select()
    .from(coursesTable)
    .where(and(eq(coursesTable.id, params.data.id), eq(coursesTable.userId, userId)));
  if (!course) {
    res.status(404).json({ error: "Course not found" });
    return;
  }

  let content = "";
  const fileName = req.file.originalname;
  const mimeType = req.file.mimetype;

  const isPdf = mimeType === "application/pdf" || /\.pdf$/i.test(fileName);
  const isWord = mimeType === WORD_MIME || /\.docx$/i.test(fileName);
  if (isPdf || isWord) {
    try {
      content = await (isPdf ? readPdf : readWord)(req.file.buffer);
    } catch (err) {
      req.log.warn({ err }, "Document parse failed");
      const kind = isPdf ? "PDF" : "Word file";
      res.status(422).json({ error: err instanceof UnreadableDocument ? err.message : `Could not extract text from ${kind}` });
      return;
    }
  } else if (mimeType === "application/msword" || /\.doc$/i.test(fileName)) {
    res.status(415).json({ error: "This is an older Word file (.doc). Save it as .docx or PDF and try again." });
    return;
  } else if (/\.(txt|md|markdown)$/i.test(fileName) || mimeType.startsWith("text/")) {
    content = cleanText(req.file.buffer.toString("utf-8"));
  } else {
    res.status(415).json({ error: "Only PDF, Word (.docx), .txt and .md files are supported" });
    return;
  }

  if (!content) {
    res.status(422).json({
      error: isPdf
        ? "This PDF has no text in it, only pictures of pages. Take a photo of the pages with Scan instead."
        : "No text content could be extracted from the file",
    });
    return;
  }

  const summary = await autoSummarizeMaterial(userId, title, content);
  const [material] = await db
    .insert(courseMaterialsTable)
    .values({
      courseId: params.data.id,
      title,
      materialType: materialType ?? "other",
      content,
      fileName,
      summary,
    })
    .returning();
  res.status(201).json(material);
});

router.delete("/courses/:courseId/materials/:materialId", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = req.clerkUserId!;
  const params = MaterialIdParam.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "Invalid params" });
    return;
  }
  const [course] = await db
    .select()
    .from(coursesTable)
    .where(and(eq(coursesTable.id, params.data.courseId), eq(coursesTable.userId, userId)));
  if (!course) {
    res.status(404).json({ error: "Material not found" });
    return;
  }
  const [deleted] = await db
    .delete(courseMaterialsTable)
    .where(and(eq(courseMaterialsTable.id, params.data.materialId), eq(courseMaterialsTable.courseId, params.data.courseId)))
    .returning();
  if (!deleted) {
    res.status(404).json({ error: "Material not found" });
    return;
  }
  res.sendStatus(204);
});

export default router;
