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

/** Postgres text columns can't hold NUL characters, which some files contain. */
export function cleanText(text: string): string {
  return text.replaceAll("\u0000", "").trim();
}
