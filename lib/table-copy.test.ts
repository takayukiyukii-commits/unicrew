import { expect, it } from "vitest";
import { tableCells, tableCsv } from "./table-copy";
import { readTable, TABLE_BYTES } from "./delimited";

it("カンマ、二重引用符、改行と空白を含む表をCSVで戻しても同じセルになる", () => {
  const source = [["一列目", "複数\n行", "a,b", "名前", "空白", "空"], ["-12", "+1.3e-3", '"引用"', "A\tB", "  x  ", ""]];
  const result = tableCsv(source)!;
  expect(result.escaped).toBe(false);
  expect(readTable(result.text, ",").rows).toEqual(source);
});

it("式に見える値だけを文字としてコピーし、元の表は変えない", () => {
  const row = ["=1+1", " ＋2+2", "-A2", "@名", "\t=1", "\u200b@値", "＝1+1"];
  const result = tableCsv([row])!;
  expect(result.escaped).toBe(true);
  expect(readTable(result.text, ",").rows).toEqual([row.map((s) => "'" + s)]);
  expect(row[0]).toBe("=1+1");
});

it("行、列、UTF-8バイト数を超える場合は不完全なCSVを渡さない", () => {
  expect(tableCsv(Array.from({ length: 500 }, () => Array<string>(50).fill("a")))).toBeTruthy();
  expect(tableCsv(Array(501).fill(["a"]))).toBeNull();
  expect(tableCsv([Array(51).fill("b")])).toBeNull();
  expect(tableCsv([["文".repeat(Math.ceil(TABLE_BYTES / 3))]])).toBeNull();
  expect(tableCsv([])).toBeNull();
});

it("結合セルと数式の表示を考慮し、原文の数式だけを1回ずつ拾う", () => {
  const table = document.createElement("table");
  table.innerHTML = '<thead><tr><th colspan="2">列</th><th>式</th></tr></thead>' +
    '<tbody><tr><td rowspan="0">A</td><td>1</td><td><span data-formula><span>z</span><button>原文</button>' +
    '<code hidden>$z$</code></span></td></tr><tr><td>2</td><td>a<br>b</td></tr></tbody>';
  expect(tableCells(table)).toEqual([["列", "", "式"], ["A", "1", "$z$"], ["", "2", "a\nb"]]);
  table.querySelector("td")!.colSpan = 51;
  expect(tableCells(table)).toBeNull();
});
