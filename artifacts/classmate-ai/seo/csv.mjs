/** Reads a CSV with a header row, including quoted cells with commas, quotes or line breaks. */
export function parseCsv(text) {
  const rows = [[]];
  let cell = "", quoted = false;
  const src = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const endCell = () => { rows.at(-1).push(cell); cell = ""; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") endCell();
    else if (c === "\n") { endCell(); rows.push([]); } else cell += c;
  }
  if (cell || rows.at(-1).length) endCell();
  const [header, ...body] = rows.filter((r) => r.some(Boolean));
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

/** Writes a CSV that Excel opens with the right characters. */
export function toCsv(columns, rows) {
  const quote = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return "\uFEFF" + [columns.join(","), ...rows.map((r) => columns.map((c) => quote(r[c] ?? "")).join(","))].join("\r\n") + "\r\n";
}

export const slugify = (s) => s.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
