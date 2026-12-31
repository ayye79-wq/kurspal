import { readRtf } from "./readRtf";

// A problem the student can act on; the message is shown to them as is.
export class UnreadableDocument extends Error {}

/** Text of an uploaded PDF. */
export async function readPdf(data: Buffer): Promise<string> {
  // Loaded on first use, so a problem with it can't stop the whole server from starting.
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data });
  let text: string;
  try {
    // Without an empty joiner every page adds a "-- 1 of 3 --" line, which would also
    // make a scanned PDF with no text look like it had some.
    text = (await parser.getText({ pageJoiner: "" })).text;
  } catch (err) {
    if (err instanceof Error && err.name === "PasswordException") {
      throw new UnreadableDocument("This PDF is locked with a password. Remove the password and try again.");
    }
    throw err;
  } finally {
    await parser.destroy();
  }
  return cleanText(text);
}

// Text is small; far more than this means a file made to use up the server's memory.
const MAX_XML = 60 * 1024 * 1024;

/** Text of an uploaded Word file (.docx). Table rows stay on one line and lists keep their bullets. */
export async function readWord(data: Buffer): Promise<string> {
  checkZip(data, "Word file");
  const { default: mammoth } = await import("mammoth");
  const { value: html } = await mammoth.convertToHtml(
    { buffer: data },
    { convertImage: mammoth.images.imgElement(async () => ({ src: "" })) },
  );
  return cleanText(htmlToText(html));
}

// Word, PowerPoint and OpenDocument files are zip files with XML inside.
function checkZip(data: Buffer, name: string): void {
  // Password-protected Office files are wrapped in the old Office container instead of a zip.
  if (data.subarray(0, 4).toString("hex") === "d0cf11e0") throw locked(name);
  if (unzippedXmlSize(data) > MAX_XML) {
    throw new UnreadableDocument(`This ${name} is too big to read. Save it as a PDF and try again.`);
  }
}

function locked(name: string): UnreadableDocument {
  return new UnreadableDocument(`This ${name} is locked with a password. Remove the password and try again.`);
}

/** Text of a PowerPoint file (.pptx), slide by slide, with the speaker notes. */
async function readPowerPoint(data: Buffer): Promise<string> {
  checkZip(data, "PowerPoint file");
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(data);
  const xml = async (name: string) => (await zip.file(name)?.async("string")) ?? "";
  const links = async (name: string) =>
    [...(await xml(name)).matchAll(/<Relationship\s[^<>]*>/g)].map(([tag]) => ({
      id: attribute(tag, "Id"),
      // Written relative to the folder of the file they belong to, or from the top.
      file: "ppt/" + attribute(tag, "Target").replace(/^(?:\.\.|\/ppt)\//, ""),
    }));

  // The presentation lists the slides in the order they are shown; the file numbers don't.
  const files = new Map((await links("ppt/_rels/presentation.xml.rels")).map((l) => [l.id, l.file]));
  const presentation = await xml("ppt/presentation.xml");
  if (!presentation) throw new Error("Not a PowerPoint file");
  const slides: string[] = [];
  for (const [tag] of presentation.matchAll(/<p:sldId\s[^<>]*>/g)) {
    const file = files.get(attribute(tag, "r:id")) ?? "";
    const rels = await links(file.replace(/([^/]+)$/, "_rels/$1.rels"));
    const notes = rels.find((l) => l.file.includes("/notesSlides/"))?.file;
    slides.push(slideText(await xml(file), notes ? await xml(notes) : ""));
  }
  return numberSlides(slides);
}

/** Text of an OpenDocument text (.odt) or presentation (.odp), as saved by LibreOffice and Google Docs. */
async function readOpenDocument(data: Buffer): Promise<string> {
  checkZip(data, "file");
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(data);
  const manifest = await zip.file("META-INF/manifest.xml")?.async("string");
  if (manifest?.includes("encryption-data")) throw locked("file");
  const xml = await zip.file("content.xml")?.async("string");
  if (!xml) throw new Error("Not an OpenDocument file");
  const [, ...pages] = xml.split(/<draw:page(?=[\s>])/);
  if (!pages.length) return cleanText(xmlToText(xml));
  return numberSlides(pages.map((page) => {
    const [slide, notes = ""] = page.split("<presentation:notes");
    return slideText(slide, notes);
  }));
}

function slideText(slide: string, notes: string): string {
  const spoken = xmlToText(notes).trim();
  return [xmlToText(slide).trim(), spoken && `Notes: ${spoken}`].filter(Boolean).join("\n");
}

// Numbered so students can ask about "slide 5". Slides with only pictures are left out.
function numberSlides(slides: string[]): string {
  return cleanText(slides.map((text, i) => text && `Slide ${i + 1}\n${text}`).filter(Boolean).join("\n\n"));
}

function attribute(tag: string, name: string): string {
  return tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1] ?? "";
}

const TEXT_TAGS = new Set(["a:t", "text:p", "text:h"]);
const PARAGRAPHS = new Set(["a:p", "text:p", "text:h"]);
const CELLS = new Set(["a:tc", "table:table-cell"]);
const ROWS = new Set(["a:tr", "table:table-row"]);
// Page numbers and dates filled in automatically, comments and deleted text.
const SKIPPED = new Set(["a:fld", "text:page-number", "office:annotation", "text:tracked-changes", "svg:title", "svg:desc"]);

// Text of PowerPoint or OpenDocument XML. Table rows stay on one line, like in readWord.
function xmlToText(xml: string): string {
  let out = "";
  let inText = 0;
  let skipping = 0;
  let cellDepth = 0;
  let cellsInRow = 0;
  for (const [, close, tag, rest, text] of xml.matchAll(/<(\/?)([\w:-]+)([^<>]*)>|([^<]+)/g)) {
    if (text) {
      if (inText && !skipping) out += decodeXml(text);
      continue;
    }
    if (!tag) continue;
    const empty = rest.endsWith("/");
    if (SKIPPED.has(tag)) {
      if (!empty) skipping += close ? -1 : 1;
      continue;
    }
    if (TEXT_TAGS.has(tag) && !empty) inText += close ? -1 : 1;
    if (skipping) continue;
    if (tag === "a:br" || tag === "text:line-break") out += cellDepth ? " " : "\n";
    else if (tag === "text:tab") out += "\t";
    else if (tag === "text:s") out += " ";
    else if (tag === "text:list-item" && !close && !cellDepth) out += "- ";
    else if (PARAGRAPHS.has(tag) && (close || empty)) out += cellDepth ? " " : "\n";
    else if (CELLS.has(tag)) {
      if (!close && !cellDepth && cellsInRow++ > 0) out += " | ";
      if (!empty) cellDepth += close ? -1 : 1;
    } else if (ROWS.has(tag) && !cellDepth) {
      if (close) out += "\n";
      cellsInRow = 0;
    }
  }
  return out.replace(/ {2,}/g, " ").replace(/ \n/g, "\n");
}

function decodeXml(text: string): string {
  const named: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
  return text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(lt|gt|quot|apos|amp));/gi, (all, hex, dec, name) => {
    if (name) return named[name.toLowerCase()];
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

// Plain text. Excel and older Windows programs don't always save it as UTF-8.
function readText(data: Buffer): string {
  const mark = data.subarray(0, 2).toString("hex");
  if (mark === "fffe" || mark === "feff") {
    return cleanText(new TextDecoder(mark === "fffe" ? "utf-16le" : "utf-16be").decode(data));
  }
  try {
    return cleanText(new TextDecoder("utf-8", { fatal: true }).decode(data));
  } catch {
    return cleanText(new TextDecoder("windows-1252").decode(data));
  }
}

type Format = { name: string; extensions: string[]; mimes: string[]; read: (data: Buffer) => Promise<string> | string };

const FORMATS: Format[] = [
  { name: "PDF", extensions: ["pdf"], mimes: ["application/pdf"], read: readPdf },
  {
    name: "Word file",
    extensions: ["docx"],
    mimes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    read: readWord,
  },
  {
    name: "PowerPoint file",
    extensions: ["pptx"],
    mimes: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    read: readPowerPoint,
  },
  {
    name: "file",
    extensions: ["odt", "odp"],
    mimes: ["application/vnd.oasis.opendocument.text", "application/vnd.oasis.opendocument.presentation"],
    read: readOpenDocument,
  },
  { name: "file", extensions: ["rtf"], mimes: ["application/rtf", "text/rtf"], read: (data) => cleanText(readRtf(data)) },
  { name: "file", extensions: ["txt", "md", "markdown", "csv"], mimes: [], read: readText },
];

const NOT_SUPPORTED: Record<string, string> = {
  doc: "This is an older Word file (.doc). Save it as .docx or PDF and try again.",
  ppt: "This is an older PowerPoint file (.ppt). Save it as .pptx or PDF and try again.",
  xls: "Excel files can't be read yet. Save it as CSV or PDF and try again.",
  xlsx: "Excel files can't be read yet. Save it as CSV or PDF and try again.",
  pages: "Pages files can't be read. Export it as PDF or Word and try again.",
  key: "Keynote files can't be read. Export it as PDF or PowerPoint and try again.",
};
const OLD_MIMES: Record<string, string> = { "application/msword": "doc", "application/vnd.ms-powerpoint": "ppt" };

/** How to read an uploaded file, or why it can't be read. */
export function findFormat(fileName: string, mimeType: string): Format | string {
  // The name comes first: phones and Windows don't always know the right type.
  const extension = fileName.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() ?? "";
  const format =
    FORMATS.find((f) => f.extensions.includes(extension)) ??
    (NOT_SUPPORTED[extension] ? undefined : FORMATS.find((f) => f.mimes.includes(mimeType)));
  if (format) return format;
  const reason = NOT_SUPPORTED[extension] ?? NOT_SUPPORTED[OLD_MIMES[mimeType]];
  if (reason) return reason;
  if (mimeType.startsWith("text/")) return FORMATS[FORMATS.length - 1];
  return "This kind of file can't be read. Use PDF, Word, PowerPoint, RTF, OpenDocument, CSV or a text file.";
}

// Reads the sizes a zip file lists for its XML parts, without unpacking them.
function unzippedXmlSize(zip: Buffer): number {
  let total = 0;
  let at = zip.indexOf("PK\x01\x02", 0, "latin1");
  while (at !== -1 && at + 46 <= zip.length) {
    const nameEnd = at + 46 + zip.readUInt16LE(at + 28);
    if (/\.(xml|rels)$/i.test(zip.toString("utf8", at + 46, nameEnd))) total += zip.readUInt32LE(at + 24);
    at = zip.indexOf("PK\x01\x02", nameEnd, "latin1");
  }
  return total;
}

// Only for the simple HTML mammoth writes, which escapes just these four characters.
export function htmlToText(html: string): string {
  const entities: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&amp;": "&" };
  return html
    // A cell with several lines still belongs to one row.
    .replace(/<t[dh][ >].*?<\/t[dh]>/gs, (cell) =>
      cell.replace(/<li>/g, "").replace(/<br \/>|<\/(?:p|li|h[1-6])>/g, " ").replace(/<\/?[uo]l>/g, "").replace(/\s+(?=<\/t[dh]>)/g, ""))
    .replace(/<\/t[dh]>(?=<t[dh])/g, " | ")
    .replace(/<li>/g, "- ")
    .replace(/<br \/>|<\/(?:tr|li|table)>|<\/?[uo]l>/g, "\n")
    .replace(/<\/(?:p|h[1-6])>/g, "\n\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:lt|gt|quot|amp);/g, (e) => entities[e])
    .replace(/\n{3,}/g, "\n\n");
}

/** Postgres text columns can't hold NUL characters, which some files contain. */
export function cleanText(text: string): string {
  return text.replaceAll("\u0000", "").trim();
}
