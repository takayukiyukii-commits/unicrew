// T3 Code 64fe9a63 apps/web/src/components/files/officeArchive.ts の表の範囲、ふりがなと文字数の処理を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { TABLE_COLUMNS, TABLE_ROWS } from "../table-copy";
import { attr, invalid, relationId, relationPath, relationships, tooLarge, xml } from "./package-xml";
import type { Archive } from "./zip";
import type { ReaderGrid } from "./reader";

const PAGE_SIZE = 50;
type DateStyle = "date" | "time" | "both";
type Formats = Map<number, DateStyle>;
type Sheet = { columns: string[]; rows: string[][]; clipped: boolean; total: number; missing: boolean };
type Cell = { column: number; kind: string; raw: string; style: number; formula: boolean };

function columnNumber(id: string) {
  let n = 0;
  for (const c of id) n = n * 26 + c.charCodeAt(0) - 64;
  return n;
}
function columnLabel(i: number) {
  return (i >= 26 ? "A" : "") + String.fromCharCode(65 + i % 26);
}

function sheetFormats(files: Archive, path: string) {
  const styles: Formats = new Map();
  if (!path) return styles;
  const codes: Formats = new Map();
  for (const n of [14, 15, 16, 17, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]) codes.set(n, "date");
  for (const n of [18, 19, 20, 21, 32, 33, 45, 47]) codes.set(n, "time");
  codes.set(22, "both");
  let inside = false;
  let index = 0;
  xml(files, path, {
    open(tag) {
      if (tag.local === "numFmt") {
        const format = attr(tag, "formatCode").toLowerCase().replace(/"[^"]*"|\\./g, "");
        if (/\[[hms]+\]/.test(format)) return;
        const clean = format.replace(/\[[^\]]*]/g, "");
        const date = /[yd]/.test(clean);
        const time = /[hs]/.test(clean);
        if (date || time) codes.set(Number(attr(tag, "numFmtId")), date ? time ? "both" : "date" : "time");
      }
      if (tag.local === "cellXfs") inside = true;
      if (inside && tag.local === "xf") {
        const style = codes.get(Number(attr(tag, "numFmtId")));
        if (style) styles.set(index, style);
        index++;
      }
    },
    close(tag) { if (tag.local === "cellXfs") inside = false; },
  });
  return styles;
}

function serialDate(raw: string, style: DateStyle, from1904: boolean) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n >= 2958466) return raw;
  const days = Math.floor(n);
  const seconds = Math.round((n - days) * 86400);
  const start = from1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
  // 1900年方式で60と記録された架空の2月29日も、元の表と同じ日付で示す。
  const iso = new Date(start + (days - (!from1904 && days > 59 ? 1 : 0)) * 86400000 + seconds * 1000).toISOString();
  const date = !from1904 && days === 60 ? "1900-02-29" : iso.slice(0, 10);
  const time = iso.slice(11, 19);
  return style === "date" ? date : style === "time" ? time : date + " " + time;
}

function sharedStrings(files: Archive, path: string) {
  const values: string[] = [];
  if (!path) return values;
  let text = "";
  let phonetic = 0;
  let capture = false;
  xml(files, path, {
    open(tag) {
      if (tag.local === "rPh") phonetic++;
      if (tag.local === "si") text = "";
      if (tag.local === "t" && !phonetic) capture = true;
    },
    text(value) { if (capture) text += value; },
    close(tag) {
      if (tag.local === "rPh") phonetic--;
      if (tag.local === "t") capture = false;
      if (tag.local === "si") values.push(text);
    },
  });
  return values;
}

function sheetData(files: Archive, path: string, strings: string[], styles: Formats, from1904: boolean): Sheet {
  const rows: string[][] = [];
  const hidden = new Set<number>();
  let sheet = false;
  let inRows = false;
  let row = 0;
  let total = 0;
  let width = 0;
  let invisible = false;
  let column = 0;
  let cell: Cell | undefined;
  let phonetic = 0;
  let capture = false;
  let clipped = false;
  let missing = false;
  let remaining = 1024 * 1024;
  const store = (entry: Cell) => {
    if (row > TABLE_ROWS || entry.column > TABLE_COLUMNS || invisible || hidden.has(entry.column)) {
      clipped = true;
      return;
    }
    width = Math.max(width, entry.column);
    let shown = entry.raw;
    if (!shown && entry.formula) { shown = "…"; missing = true; }
    else if (entry.kind === "s") {
      if (!/^\d+$/.test(shown) || strings[Number(shown)] === undefined) invalid();
      shown = strings[Number(shown)];
    } else if (entry.kind === "b") shown = shown === "1" ? "TRUE" : "FALSE";
    else if (shown && entry.kind === "n") {
      const style = styles.get(entry.style);
      if (style) shown = serialDate(shown, style, from1904);
    }
    const max = Math.min(4096, remaining);
    if (shown.length > max) {
      const end = max > 0 && /[\ud800-\udbff]/.test(shown[max - 1]) ? max - 1 : max;
      shown = shown.slice(0, end) + "…";
      clipped = true;
    }
    remaining = Math.max(0, remaining - shown.length);
    const target = rows[row - 1] ??= [];
    target[entry.column - 1] = shown;
  };
  xml(files, path, {
    open(tag) {
      const name = tag.local;
      if (name === "sheetData") { if (sheet) invalid(); sheet = inRows = true; }
      if (name === "col" && /^(?:1|true)$/.test(attr(tag, "hidden"))) {
        const min = Number(attr(tag, "min"));
        const max = Number(attr(tag, "max"));
        if (!Number.isInteger(min) || min < 1 || !Number.isInteger(max) || max < min) invalid();
        for (let i = min; i <= Math.min(TABLE_COLUMNS, max); i++) hidden.add(i);
      }
      if (!inRows) return;
      if (name === "row") {
        if (row) invalid();
        row = Number(attr(tag, "r") || total + 1);
        if (!Number.isSafeInteger(row) || row <= total || row > 1048576) invalid();
        if (row > TABLE_ROWS) clipped = true;
        total = row;
        column = 0;
        invisible = /^(?:1|true)$/.test(attr(tag, "hidden"));
      }
      if (name === "c") {
        if (cell || !row) invalid();
        const coordinate = attr(tag, "r");
        const ref = /^([A-Z]{1,3})([1-9]\d*)$/.exec(coordinate);
        if (coordinate && (!ref || Number(ref[2]) !== row)) invalid();
        const next = ref ? columnNumber(ref[1]) : column + 1;
        if (next <= column || next > 16384) invalid();
        column = next;
        cell = { column, kind: attr(tag, "t") || "n", style: Number(attr(tag, "s")), raw: "", formula: false };
      }
      if (!cell) return;
      if (name === "f") cell.formula = true;
      if (name === "rPh") phonetic++;
      if (name === "v" || (name === "t" && cell.kind === "inlineStr" && !phonetic)) capture = true;
    },
    text(value) { if (capture && cell) cell.raw += value; },
    close(tag) {
      const name = tag.local;
      if (name === "sheetData") inRows = false;
      if (!inRows) return;
      if (name === "rPh" && cell) phonetic--;
      if (name === "v" || name === "t") capture = false;
      if (name === "c" && cell) { store(cell); cell = undefined; }
      if (name === "row") row = 0;
    },
  });
  if (!sheet) invalid();
  const columns = Array.from({ length: width }, (_, i) => columnLabel(i));
  return { columns, rows, total, clipped, missing };
}

export function workbookReader(files: Archive, path: string) {
  const links = relationships(files, path);
  const part = (type: string) => Array.from(links.values()).find((item) => item.type === type)?.path ?? "";
  const strings = sharedStrings(files, part("sharedStrings"));
  const styles = sheetFormats(files, part("styles"));
  const sheets: { name: string; path: string }[] = [];
  let from1904 = false;
  xml(files, path, { open(tag) {
    if (tag.local === "workbookPr") from1904 = /^(?:1|true)$/.test(attr(tag, "date1904"));
    if (tag.local !== "sheet" || /^(?:hidden|veryHidden)$/.test(attr(tag, "state"))) return;
    const target = relationPath(links, relationId(tag), "worksheet");
    const name = attr(tag, "name");
    if (!target) return;
    if (!name || name.length > 255) invalid();
    if (sheets.length >= 100) tooLarge();
    sheets.push({ name, path: target });
  } });
  if (!sheets.length) invalid();
  // 一度に保持するのは選んでいるシートだけ。値の再計算や外部データの取得はしない。
  let current: { index: number; sheet: Sheet } | undefined;
  return {
    index: { items: sheets.map(({ name }) => ({ name })), first: 0 },
    read(i: number, page: number): ReaderGrid {
      if (!Number.isSafeInteger(i) || !sheets[i] || !Number.isInteger(page) || page < 0) invalid();
      if (i !== current?.index) current = { index: i, sheet: sheetData(files, sheets[i].path, strings, styles, from1904) };
      const { columns, rows, total, clipped, missing } = current.sheet;
      const offset = page * PAGE_SIZE;
      if (offset >= Math.max(1, Math.min(TABLE_ROWS, total))) invalid();
      const length = Math.max(0, Math.min(PAGE_SIZE, total - offset));
      const values = Array.from({ length }, (_, n) => columns.map((_, j) => rows[n + offset]?.[j] ?? ""));
      return { type: "grid", columns, rows: values, total, pageSize: PAGE_SIZE, clipped, missing };
    },
  };
}
