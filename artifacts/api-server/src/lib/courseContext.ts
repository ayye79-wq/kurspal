import { and, asc, eq } from "drizzle-orm";
import { db, coursesTable, courseMaterialsTable } from "@workspace/db";

// How much course material goes to the AI with each request: about 15,000 tokens, which
// costs a fraction of a cent on the small text model. Most courses fit completely.
export const MAX_MATERIAL_CHARS = 60_000;
const PIECE_CHARS = 1_500;

const NOTES_HEADING = "\n\nReadings and notes the student added:";
const GAP = "[… part left out …]";

export type Material = { title: string; materialType: string; content: string; fileName?: string | null };

/** A course name or syllabus alone doesn't tell the AI what a reading said. */
export const hasNotes = (courseContext: string) => courseContext.includes(NOTES_HEADING);

// The phone app can't mark a file as the syllabus, so its name or first lines decide.
const looksLikeSyllabus = (m: Material) =>
  /syllabus|course outline/i.test(`${m.title} ${m.fileName ?? ""} ${m.content.slice(0, 120)}`);

const findSyllabus = (materials: Material[]) =>
  materials.find((m) => m.materialType === "syllabus") ?? materials.find((m) => m.materialType === "pdf" && looksLikeSyllabus(m));

function splitIntoPieces(text: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + PIECE_CHARS, text.length);
    if (end < text.length) {
      // Cut at the end of a line or word instead of in the middle of one.
      const window = text.slice(start + PIECE_CHARS / 2, end);
      const cut = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "));
      if (cut >= 0) end = start + PIECE_CHARS / 2 + cut + 1;
    }
    pieces.push(text.slice(start, end));
    start = end;
  }
  return pieces;
}

const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);

/**
 * The text of each material to send, in the same order. Everything when it fits; otherwise the start of
 * each file, then the parts that share the most (and rarest) words with the question.
 */
export function chooseText(materials: Material[], question: string, budget = MAX_MATERIAL_CHARS): string[] {
  if (materials.reduce((sum, m) => sum + m.content.length, 0) <= budget) return materials.map((m) => m.content);

  const pieces = materials.flatMap((m, file) =>
    splitIntoPieces(m.content).map((text, index) => ({ file, index, text, words: wordsOf(text), score: 0 })),
  );
  // A few hundred words say enough about the topic, and keep this quick for very long questions.
  for (const word of [...wordsOf(question)].slice(-300)) {
    const matching = pieces.filter((p) => p.words.has(word));
    for (const p of matching) p.score += Math.log(1 + pieces.length / matching.length);
  }
  const ranked = [...pieces].sort(
    (a, b) => Number(b.index === 0) - Number(a.index === 0) || b.score - a.score || a.index - b.index || a.file - b.file,
  );
  const chosen = new Set<(typeof pieces)[number]>();
  let left = budget;
  for (const piece of ranked) {
    if (piece.text.length > left) continue;
    chosen.add(piece);
    left -= piece.text.length;
  }

  return materials.map((_, file) => {
    let text = "";
    let skipped = false;
    for (const piece of pieces) {
      if (piece.file !== file) continue;
      if (!chosen.has(piece)) {
        skipped = true;
        continue;
      }
      text += (skipped ? `\n${GAP}\n` : "") + piece.text;
      skipped = false;
    }
    return skipped ? `${text}\n${GAP}` : text;
  });
}

/** What the AI is told about the student's course. `question` decides which parts of long materials are sent. */
export async function buildCourseContext(userId: string, courseId: number | null | undefined, question: string): Promise<string> {
  if (!courseId) return "";
  const [course] = await db
    .select()
    .from(coursesTable)
    .where(and(eq(coursesTable.id, courseId), eq(coursesTable.userId, userId)));
  if (!course) return "";

  const materials: Material[] = await db
    .select()
    .from(courseMaterialsTable)
    .where(eq(courseMaterialsTable.courseId, courseId))
    .orderBy(asc(courseMaterialsTable.createdAt), asc(courseMaterialsTable.id));

  let context = `\n\n--- COURSE CONTEXT ---\nCourse: ${course.name}`;
  if (course.instructor) context += `\nInstructor: ${course.instructor}`;
  if (course.term) context += `\nTerm: ${course.term}`;
  if (course.description) context += `\nDescription: ${course.description}`;

  const syllabus = findSyllabus(materials);
  const ordered = syllabus ? [syllabus, ...materials.filter((m) => m !== syllabus)] : materials;
  const texts = chooseText(ordered, question);
  if (texts.some((t) => t.includes(GAP))) {
    context += `\n\n"${GAP}" marks text that was too long to include. If the student asks about something you can't find below, say so instead of guessing.`;
  }
  ordered.forEach((m, i) => {
    if (m === syllabus) {
      context += `\n\nSyllabus:\n${texts[i]}`;
      return;
    }
    if (i === (syllabus ? 1 : 0)) context += NOTES_HEADING;
    context += `\n\n${m.title} (${m.materialType}):\n${texts[i]}`;
  });

  context += "\n--- END COURSE CONTEXT ---";
  return context;
}
