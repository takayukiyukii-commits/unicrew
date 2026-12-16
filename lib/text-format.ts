/**
 * 編集欄に渡す文と、ファイルの元の形（先頭の BOM・改行の種類）を行き来する。
 * 編集欄は BOM を落とし改行を LF に揃えるので、そのまま書くと変えていない行まで変わってしまう。
 */
const lf = (text: string) => text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;

export function forEdit(raw: string): string {
  return lf(raw.replace(/^\uFEFF/, ""));
}

/** 元の BOM と改行に戻す。restoreText(raw, forEdit(raw)) は必ず raw と同じになる。 */
export function restoreText(raw: string, edited: string): string {
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = lf(edited);
  const body = raw.slice(bom.length);
  const endings = body.match(/\r\n?|\n/g) ?? [];
  const kinds = [...new Set(endings)];
  if (kinds.length < 2) return bom + (kinds[0] && kinds[0] !== "\n" ? text.replace(/\n/g, kinds[0]) : text);

  // 混ざっているときは、先頭側と末尾側で同じ行の改行を残し、変えた範囲だけ多い方に揃える。
  const count = (kind: string) => endings.filter((x) => x === kind).length;
  const common = kinds.reduce((a, b) => count(b) > count(a) ? b : a);
  const before = lf(body).split("\n"), after = text.split("\n");
  const most = Math.min(before.length, after.length);
  let head = 0, tail = 0;
  while (head < most && before[head] === after[head]) head++;
  while (tail < most - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return bom + after.map((line, i) => {
    if (i === after.length - 1) return line;
    const old = i < head ? i : i >= after.length - tail ? i - after.length + before.length : -1;
    return line + (endings[old] ?? common);
  }).join("");
}
