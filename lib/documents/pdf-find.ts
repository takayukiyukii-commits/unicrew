// T3 Code 64fe9a63 apps/web/src/components/files/pdfLayout.ts のページ検索を利用。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function pdfPageText(
  items: readonly ({ str: string; hasEOL: boolean } | { type: string })[],
) {
  return items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join("");
}

// 引用符の違いと、ギリシャ語で語末だけ形が変わる文字を同じように探す。
function foldPdfFindCharacters(text: string) {
  return text
    .toLowerCase()
    .replace(/ς/g, "σ")
    .replace(/[\u2018-\u201b]/g, "'")
    .replace(/[\u201c-\u201f]/g, '"');
}

// 空白をまとめ、行末の単語をつなぐ。各文字から元の文字列の位置を引けるようにする。
function pdfFindText(runs: readonly string[]) {
  const chars = runs.flatMap((run, index) =>
    Array.from(foldPdfFindCharacters(run), (char) => ({ char, run: index })),
  );
  let text = "";
  let last = "";
  const owner: number[] = [];
  for (let index = 0; index < chars.length; index++) {
    const { char, run } = chars[index]!;
    if (/\s/.test(char)) {
      if (!text.endsWith(" ")) {
        text += " ";
        last = " ";
        owner.push(run);
      }
    } else if (
      char === "-" &&
      chars[index + 1]?.char === "\n" &&
      /\p{L}/u.test(last) &&
      /\p{L}/u.test(chars[index + 2]?.char ?? "")
    ) {
      index++;
    } else {
      text += char;
      last = char;
      for (let unit = 0; unit < char.length; unit++) owner.push(run);
    }
  }
  return { text, owner };
}

// 全ページの検索では位置の対応表を作らない。
export function pdfFindIncludes(text: string, query: string) {
  const needle = foldPdfFindCharacters(query).replace(/\s+/g, " ");
  if (!needle.trim()) return false;
  return foldPdfFindCharacters(text)
    .replace(/(\p{L})-\n(?=\p{L})/gu, "$1")
    .replace(/\s+/g, " ")
    .includes(needle);
}

// 今のページだけ、複数の文字列にまたがる一致を表示に戻す。
export function pdfFindMatchRuns(runs: readonly string[], query: string) {
  const needle = foldPdfFindCharacters(query).replace(/\s+/g, " ");
  const hits = runs.map(() => false);
  if (!needle.trim()) return hits;
  const { text, owner } = pdfFindText(runs);
  for (
    let match = text.indexOf(needle);
    match !== -1;
    match = text.indexOf(needle, match + needle.length)
  )
    for (let index = match; index < match + needle.length; index++) hits[owner[index]!] = true;
  return hits;
}
