/** 先頭1 MiBまで。引用符内の改行と二重引用符を扱い、数式は実行しない。 */
export const TABLE_BYTES = 1_048_576;
export function readTable(source: string, sep: "," | "\t", clipped = false) {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let truncated = clipped;
  let started = false;
  const finishCell = () => {
    if (row.length < 50) row.push(field);
    else truncated = true;
    field = "";
  };
  const finishRow = () => {
    finishCell();
    rows.push(row);
    row = [];
    started = false;
  };
  const s = source.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    if (rows.length === 500) { truncated = true; break; }
    const c = s[i];
    started = true;
    if (quoted) {
      if (c !== '"') field += c;
      else if (s[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !field) quoted = true;
    else if (c === sep) finishCell();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      finishRow();
    } else field += c;
  }
  if (started && !clipped) finishRow();
  return { rows, truncated, invalid: quoted && !clipped };
}
