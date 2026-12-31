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

// Word text is small; far more than this means a file made to use up the server's memory.
const MAX_WORD_XML = 60 * 1024 * 1024;

/** Text of an uploaded Word file (.docx). Table rows stay on one line and lists keep their bullets. */
export async function readWord(data: Buffer): Promise<string> {
  // Password-protected .docx files are wrapped in the old Office container instead of a zip.
  if (data.subarray(0, 4).toString("hex") === "d0cf11e0") {
    throw new UnreadableDocument("This Word file is locked with a password. Remove the password and try again.");
  }
  if (unzippedXmlSize(data) > MAX_WORD_XML) {
    throw new UnreadableDocument("This Word file is too big to read. Save it as a PDF and try again.");
  }
  const { default: mammoth } = await import("mammoth");
  const { value: html } = await mammoth.convertToHtml(
    { buffer: data },
    { convertImage: mammoth.images.imgElement(async () => ({ src: "" })) },
  );
  return cleanText(htmlToText(html));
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
