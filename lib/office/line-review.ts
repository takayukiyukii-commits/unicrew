import { shareable } from "./shareable";
import { officeT } from "./i18n";
import type { AppSettings } from "../types";
import type { Locale } from "../i18n";

export interface ReviewLine { number: number; text: string; ending: "" | "\n" | "\r\n" }
export type ReviewRow = { before?: ReviewLine; after?: ReviewLine; same: boolean };
export type DisplayRow = ReviewRow | { folded: number };
export type ReviewOptions = {
  layout?: "split";
  ignoreSpaces?: boolean;
  expand?: boolean;
  colors?: "blueOrange" | "purpleGreen" | "mono";
  autoOpen?: boolean;
};
export type ReviewRequest = {
  workspace: string; file: string; label: string; related?: import("../project-repositories").RelatedRepository;
} & ({ comparison: "document" } |
  { comparison: "commit"; branch: string; head: string; commit: string } |
  { comparison: "staged" | "unstaged" | "head"; branch: string; head: string | null });

export function reviewOptions(value: AppSettings): ReviewOptions {
  const colors = value.reviewColors;
  return {
    layout: value.reviewLayout === "split" ? "split" : undefined,
    ignoreSpaces: value.reviewIgnore === true,
    expand: value.reviewExpand === true,
    colors: colors === "blueOrange" || colors === "purpleGreen" || colors === "mono" ? colors : undefined,
    autoOpen: value.reviewAuto === true,
  };
}

// 改行が最後にあるか、どの種類の改行かも比べる。極端に細かい行や長い行は別窓で読む。
export function reviewLines(value: string): ReviewLine[] {
  const lines: ReviewLine[] = [];
  for (let i = 0; i < value.length;) {
    const end = value.indexOf("\n", i);
    const ending = end < 0 ? "" : end > i && value[end - 1] === "\r" ? "\r\n" : "\n";
    const stop = end < 0 ? value.length : end + 1;
    if (stop - i > 16384 || lines.length >= 20000) throw new Error("REVIEW_LINES");
    lines.push({ number: lines.length + 1, text: value.slice(i, stop - ending.length), ending });
    i = stop;
  }
  return lines;
}

// Myers 法。行番号の対応を復元するために距離ごとの到達点を残す。
// 全面書き換えでは探索に上限を設け、確実に一致する先頭と末尾の間を一つの範囲として示す。
function matches(a: number[], b: number[]): [number, number][] | null {
  if (!a.length || !b.length) return [];
  const max = Math.min(a.length + b.length, 720);
  if (Math.abs(a.length - b.length) > max) return null;
  const offset = max + 1;
  const path: Int32Array[] = [];
  let work = 0;
  const down = (v: Int32Array, k: number, d: number) =>
    k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]);
  const v = new Int32Array(2 * max + 3);
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = down(v, k, d) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < a.length && y < b.length && a[x] === b[y]) {
        if (++work > 1500000) return null;
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x < a.length || y < b.length) continue;
      const pairs: [number, number][] = [];
      for (let p = d; p > 0; p--) {
        const prev = path[p - 1];
        const diag = x - y;
        const prevK = down(prev, diag, p) ? diag + 1 : diag - 1;
        const prevX = prev[offset + prevK];
        const prevY = prevX - prevK;
        while (x > prevX && y > prevY) pairs.push([--x, --y]);
        x = prevX;
        y = prevY;
      }
      while (x && y) pairs.push([--x, --y]);
      return pairs.reverse();
    }
    path.push(v.slice());
  }
  return null;
}

export function compareLines(original: string, modified: string, ignoreSpaces = false, ignoreEndings = false) {
  const left = reviewLines(original);
  const right = reviewLines(modified);
  const keys = new Map<string, number>();
  function id(line: ReviewLine) {
    const text = ignoreSpaces ? line.text.replace(/[ \t　]/g, "") : line.text;
    const key = (ignoreEndings && line.ending ? 1 : line.ending.length) + text;
    if (!keys.has(key)) keys.set(key, keys.size);
    return keys.get(key)!;
  }
  const a = left.map(id), b = right.map(id);
  const rows: ReviewRow[] = [];
  let i = 0, j = 0, added = 0, deleted = 0;
  const same = () => rows.push({ before: left[i++], after: right[j++], same: true });
  while (i < a.length && j < b.length && a[i] === b[j]) same();
  let endA = a.length, endB = b.length;
  while (endA > i && endB > j && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const start = i;
  const pairs = matches(a.slice(i, endA), b.slice(j, endB));
  const changes = (toA: number, toB: number) => {
    added += toB - j;
    deleted += toA - i;
    while (i < toA || j < toB) {
      rows.push({ before: i < toA ? left[i++] : undefined, after: j < toB ? right[j++] : undefined, same: false });
    }
  };
  for (const [x, y] of pairs ?? []) {
    changes(x + start, y + start);
    same();
  }
  changes(endA, endB);
  while (i < a.length) same();
  return { rows, added, deleted, approximate: pairs === null };
}

export function displayRows(rows: ReviewRow[], expand: boolean): DisplayRow[] {
  if (expand) return rows;
  const visible: DisplayRow[] = [];
  for (let i = 0; i < rows.length;) {
    if (!rows[i].same) { visible.push(rows[i++]); continue; }
    let j = i;
    while (j < rows.length && rows[j].same) j++;
    const left = i === 0 ? i : i + 3;
    const right = j === rows.length ? j : j - 3;
    if (right - left > 1) {
      visible.push(...rows.slice(i, left), { folded: right - left }, ...rows.slice(right, j));
    } else visible.push(...rows.slice(i, j));
    i = j;
  }
  return visible;
}

// 画面に出ている同じ側の連続行だけを引用する。折り畳みやページの裏にある文は足さない。
export function reviewRange(rows:DisplayRow[],side:"before"|"after",anchor:number,end:number,split:boolean) {
  const low=Math.min(anchor,end),high=Math.max(anchor,end);
  if(low<1||high-low>=30)return null;
  const lines=rows.flatMap(row=>{
    if("folded" in row||side==="before"&&!split&&row.same)return [];
    const item=row[side];
    return item&&item.number>=low&&item.number<=high?[item]:[];
  });
  return lines.length===high-low+1&&lines.every((line,i)=>line.number===low+i) ? lines:null;
}

// 行番号は読み込んだ時点のもの。選んだ行だけを引用し、依頼欄に入れる前に確認できるようにする。
export function lineDraft(req: ReviewRequest, side: "before" | "after", line: ReviewLine, note: string, locale: Locale, lines: ReviewLine[]=[line]) {
  if(!lines.length||lines.length>30||!lines.some(x=>x.number===line.number&&x.text===line.text)||
     !lines.every((x,i)=>x.number===lines[0].number+i&&!/[\r\n]/.test(x.text)))return null;
  const label = req.comparison === "document" ? officeT("review.file", locale) :
    officeT(side === "before" ? "review.before" : "review.after", locale);
  const reference = officeT(lines.length===1?"review.reference":"review.range", locale, {
    file: req.file, source: req.label, side: label, n: lines[0].number, last:lines.at(-1)!.number,
  });
  const draft = [reference, ...lines.map(x=>"> "+x.text), note.trim()].join("\n").trim();
  return shareable(draft,4000) ? draft : null;
}
