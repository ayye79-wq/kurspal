// Same rules as the phone app (artifacts/kurspal-mobile/lib/markdown.ts), so an answer looks alike in both.
// The AI answers in light markdown (## headings, - bullets, **bold**).
export type Span = { text: string; bold?: boolean; italic?: boolean };
export type Block =
  | { type: "heading" | "paragraph" | "bullet"; spans: Span[] }
  | { type: "gap" };

const INLINE = /\*\*(.+?)\*\*|`([^`]+)`|(?<![\w*])\*(?=\S)([^*]*\S)\*(?![\w*])/g;

export function parseInline(text: string): Span[] {
  const spans: Span[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) spans.push({ text: text.slice(last, m.index) });
    if (m[1] !== undefined) spans.push({ text: m[1], bold: true });
    else if (m[2] !== undefined) spans.push({ text: m[2] });
    else spans.push({ text: m[3]!, italic: true });
    last = m.index + m[0].length;
  }
  // While an answer is still streaming in, a bold phrase may not be closed yet.
  const rest = text.slice(last);
  const open = rest.indexOf("**");
  if (open >= 0) {
    if (open > 0) spans.push({ text: rest.slice(0, open) });
    if (rest.length > open + 2) spans.push({ text: rest.slice(open + 2), bold: true });
  } else if (rest) {
    spans.push({ text: rest });
  }
  return spans;
}

export function parseMarkdown(text: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || /^(-{3,}|\*{3,})$/.test(line)) {
      if (blocks.length && blocks[blocks.length - 1]!.type !== "gap") blocks.push({ type: "gap" });
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    const bullet = line.match(/^[•\-*]\s+(.*)$/);
    if (heading) blocks.push({ type: "heading", spans: parseInline(heading[1]!.replace(/\*\*/g, "")) });
    else if (bullet) blocks.push({ type: "bullet", spans: parseInline(bullet[1]!) });
    else blocks.push({ type: "paragraph", spans: parseInline(line) });
  }
  if (blocks[blocks.length - 1]?.type === "gap") blocks.pop();
  return blocks;
}

/** The same answer without markdown symbols, for copying into another app. */
export function plainText(text: string): string {
  return parseMarkdown(text)
    .map((b) => (b.type === "gap" ? "" : (b.type === "bullet" ? "• " : "") + b.spans.map((s) => s.text).join("")))
    .join("\n");
}
