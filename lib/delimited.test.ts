// @vitest-environment node
import { it, expect } from "vitest";
import { readTable } from "./delimited";

it("引用中の区切り・改行・二重引用符、空の末尾、数式を文字として扱う", () => {
  expect(readTable('\uFEFF"a,b","c""d",\r\n"x\ny",=1+2,', ",").rows)
    .toEqual([["a,b", 'c"d', ""], ["x\ny", "=1+2", ""]]);
  expect(readTable('a\tb\n"oops', "\t").invalid).toBe(true);
});
it("行列の上限で切り、ファイルを途中で切った最後の行は出さない", () => {
  expect(readTable("a\n".repeat(500), ",").truncated).toBe(false);
  const table = readTable(("x,".repeat(50) + "b\n").repeat(501), ",");
  expect(table.rows).toHaveLength(500);
  expect(table.rows[0]).toHaveLength(50);
  expect(table.truncated).toBe(true);
  expect(readTable('a\tb\n"half', "\t", true).rows).toEqual([["a", "b"]]);
});
