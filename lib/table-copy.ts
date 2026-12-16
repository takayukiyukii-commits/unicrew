// T3 Code 64fe9a63 apps/web/src/markdown-clipboard.ts の csvCell、tableGrid、serializeTableElementToCsv。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { TABLE_BYTES } from "./delimited";

export type TableRows = readonly (readonly string[])[];
export const TABLE_ROWS = 500;
export const TABLE_COLUMNS = 50;

// 貼り付け先で式になる値は文字として渡す。負数や指数表記は数のまま。
// 内容を変えるのはクリップボード用の写しだけで、変更した場合は画面で知らせる。
function mayRunAsFormula(value: string) {
  const prefix = value.replace(/^[\s\p{C}]+/u, "");
  return /^[=+\-@＝＋－＠]/u.test(prefix) &&
    !/^[+\-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+\-]?\d+)?\s*$/i.test(prefix);
}

export function tableCsv(rows: TableRows) {
  if (!rows.length || rows.length > TABLE_ROWS) return null;
  let escaped = false;
  let length = 0;
  const lines: string[] = [];
  for (const row of rows) {
    if (row.length > TABLE_COLUMNS) return null;
    const fields = [];
    for (const cell of row) {
      if (cell.length + length > TABLE_BYTES) return null;
      let value = cell;
      if (mayRunAsFormula(value)) {
        escaped = true;
        value = "'" + value;
      }
      const field = /[",\r\n\t]|^\s|\s$/.test(value) || value === "" ? `"${value.replaceAll('"', '""')}"` : value;
      fields.push(field);
      length += field.length;
    }
    lines.push(fields.join(","));
  }
  const text = lines.join("\r\n");
  return new TextEncoder().encode(text).length > TABLE_BYTES ? null : { text, escaped };
}

function cellText(cell: HTMLTableCellElement) {
  const copy = cell.cloneNode(true) as Element;
  // 数式の見た目やボタンの文字が混ざらないよう、元の記述を一度だけ拾う。
  for (const formula of copy.querySelectorAll("[data-formula]")) {
    formula.replaceWith(formula.querySelector("code")?.textContent ?? "");
  }
  for (const img of copy.querySelectorAll("img")) img.replaceWith(img.alt);
  for (const br of copy.querySelectorAll("br")) br.replaceWith("\n");
  return copy.textContent ?? "";
}

export function tableCells(table: HTMLTableElement) {
  if (table.rows.length > TABLE_ROWS) return null;
  const rows: string[][] = [];
  for (const row of Array.from(table.rows)) {
    if (row.cells.length > TABLE_COLUMNS) return null;
    const values = rows[row.rowIndex] ??= [];
    let column = 0;
    for (const cell of Array.from(row.cells)) {
      while (values[column] !== undefined) column++;
      if (column + cell.colSpan > TABLE_COLUMNS) return null;
      const remaining = (row.parentElement as HTMLTableSectionElement).rows.length - row.sectionRowIndex;
      const height = Math.min(cell.rowSpan || remaining, remaining);
      for (let i = 0; i < height; i++) {
        const slots = rows[row.rowIndex + i] ??= [];
        for (let j = 0; j < cell.colSpan; j++) slots[column + j] = "";
      }
      values[column] = cellText(cell);
      column += cell.colSpan;
    }
  }
  return rows.map((row) => Array.from(row, (cell) => cell ?? ""));
}
