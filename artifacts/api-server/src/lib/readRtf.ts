// Windows character sets a font can use, as TextDecoder names. 2 is Symbol, used for bullets.
const CHARSETS: Record<number, string> = {
  128: "shift_jis", 129: "euc-kr", 134: "gbk", 136: "big5", 161: "windows-1253", 162: "windows-1254",
  163: "windows-1258", 177: "windows-1255", 178: "windows-1256", 186: "windows-1257", 204: "windows-1251",
  222: "windows-874", 238: "windows-1250",
};
const SYMBOL = 2;

// Parts of the file that hold settings, pictures or page furniture rather than the text.
const HIDDEN = new Set([
  "colortbl", "stylesheet", "info", "pict", "object", "header", "headerl", "headerr", "headerf",
  "footer", "footerl", "footerr", "footerf", "fldinst", "nonshppict", "bkmkstart", "bkmkend",
]);

const PLAIN: Record<string, string> = {
  par: "\n", line: "\n", sect: "\n", page: "\n", tab: "\t", cell: " | ", emdash: "—", endash: "–",
  bullet: "•", lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”", emspace: " ", enspace: " ",
};

/** Text of a Rich Text file. */
export function readRtf(data: Buffer): string {
  const rtf = data.toString("latin1");
  if (!rtf.startsWith("{\\rtf")) throw new Error("Not an RTF file");

  const fonts = new Map<number, number>();
  let state = { hidden: false, fontTable: false, inTable: false, listLabel: false, font: 0, skipAfterUnicode: 1 };
  const stack: (typeof state)[] = [];
  let out = "";
  let bytes: number[] = [];
  let toSkip = 0;

  // Characters written as bytes are decoded together: some alphabets use two bytes for one.
  const flush = () => {
    if (!bytes.length) return;
    const charset = fonts.get(state.font) ?? 0;
    out += charset === SYMBOL ? "-" : new TextDecoder(CHARSETS[charset] ?? "windows-1252").decode(Uint8Array.from(bytes));
    bytes = [];
  };
  const visible = () => !state.hidden && !state.fontTable;

  const token = /\\([a-z]+)(-?\d+)? ?|\\'([0-9a-f]{2})|\\([^a-z])|([{}])|[\r\n]+|([^\\{}\r\n]+)/gi;
  for (let m = token.exec(rtf); m; m = token.exec(rtf)) {
    const [, word, number, hex, symbol, brace, text] = m;
    if (hex) {
      if (toSkip > 0) toSkip--;
      else if (visible()) bytes.push(parseInt(hex, 16));
      continue;
    }
    flush();
    if (brace === "{") {
      stack.push({ ...state });
    } else if (brace === "}") {
      state = stack.pop() ?? state;
      toSkip = 0;
    } else if (text) {
      const kept = text.slice(toSkip);
      toSkip = Math.max(0, toSkip - text.length);
      if (visible()) out += kept;
    } else if (symbol) {
      if (symbol === "*") state.hidden = true;
      else if (visible()) out += symbol === "~" ? " " : symbol === "_" ? "-" : "{}\\".includes(symbol) ? symbol : "";
    } else if (word) {
      const n = Number(number ?? 0);
      if (word === "bin") token.lastIndex += Math.max(0, n);
      else if (word === "fonttbl") state.fontTable = true;
      else if (word === "f") state.font = n;
      else if (word === "fcharset") fonts.set(state.font, n);
      else if (word === "uc") state.skipAfterUnicode = n;
      else if (word === "u") {
        if (visible()) out += String.fromCharCode(n & 0xffff);
        toSkip = state.skipAfterUnicode;
      } else if (HIDDEN.has(word)) state.hidden = true;
      else if (word === "listtext" || word === "pntext") state.listLabel = true;
      else if (word === "pard") state.inTable = false;
      else if (word === "intbl") state.inTable = true;
      else if (!visible()) continue;
      else if (word === "row") out += "\n";
      else if (word === "tab" && state.listLabel) out += " ";
      // A cell with several lines still belongs to one row.
      else if (word === "par" && state.inTable) out += " ";
      else out += PLAIN[word] ?? "";
    }
  }
  flush();
  return out.replace(/ \| \n/g, "\n");
}
