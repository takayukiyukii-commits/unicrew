import { expect, it } from "vitest";
import { groupMatches, matchParts, normalizeRanges, projectMatchPath, selectionAfterKey, splitPath, type ProjectMatch } from "./project-search";
import { editorLocation } from "./editor-window";
import { checkBindings, defaultBindings, matchShortcut, shortcutFor } from "./shortcuts";

const item: ProjectMatch = { path: "a/abc.md", lineNumber: 1, column: 2, lineContent: "a猫🎨bcd", matchRanges: [
  { start: 4, end: 5 }, { start: 1, end: 4 }, { start: 2, end: 3 }, { start: 3, end: 1 },
  { start: 6, end: 80 }, { start: Number.NaN, end: 8 },
] };

it("UTF-16の位置で重なりを統合し、文字列と元の番号を変えない", () => {
  expect(normalizeRanges(item)).toEqual([{ start: 1, end: 5 }, { start: 6, end: 7 }]);
  expect(item.matchRanges[0].start).toBe(4);
  const parts = matchParts(item);
  expect(parts.map((p) => p.value).join("")).toBe(item.lineContent);
  expect(parts.filter((p) => p.found).map((p) => p.value)).toEqual(["猫🎨b", "d"]);
  expect(matchParts({ ...item, matchRanges: [] })).toEqual([{ found: false, value: item.lineContent }]);
});

it("同名の別ファイルを区別して移動先を保ち、上下の端で折り返す", () => {
  const groups = groupMatches([item, { ...item, path: "b/abc.md" }, { ...item, lineNumber: 3 }]);
  expect(groups.map((g) => [g.path, g.matches.map((m) => m.resultIndex)])).toEqual([["a/abc.md", [0,2]], ["b/abc.md", [1]]]);
  expect(splitPath("旅 1/資料/行.md")).toEqual({ name: "行.md", directory: "旅 1/資料" });
  expect(splitPath("行.md")).toEqual({ name: "行.md", directory: "" });
  expect(selectionAfterKey(0, 2, -1)).toBe(1);
  expect(selectionAfterKey(1, 2, 1)).toBe(0);
  expect(selectionAfterKey(1, 0, -1)).toBe(0);
});

it("絶対パスや移動を含む名前は受け付けず、空白やパーセントのあるファイルは保つ", () => {
  for (const name of ["", "..", "x/../a", "a//b", "C:/tmp/elsewhere", "x/.git/config", "/root", "a/./b", "x\\a", "a\0b","a. /x", "x:stream"]) {
    expect(projectMatchPath("D:/doc", name)).toBeNull();
  }
  expect(projectMatchPath("D:\\travel\\", "旅 1/map%20.md")).toBe("D:\\travel\\旅 1\\map%20.md");
  expect(projectMatchPath("/tmp/a/", "b/a.c")).toBe("/tmp/a/b/a.c");
  expect(editorLocation(7, 4)).toEqual({ lineNumber: 7, column: 4 });
  for (const n of [0, -1, Infinity, 1.5, 2 ** 47]) {
    expect(editorLocation(n, 4)).toBeUndefined();
    expect(editorLocation(9, n)).toBeUndefined();
  }
});

it("端末・会話内検索・全画面に割り込まず、キー変更も会話に限る", () => {
  const pc = defaultBindings("pc");
  expect(checkBindings(pc, "pc")).toBeNull();
  expect(shortcutFor(defaultBindings("mac"), "projectFind", "office")).toBe("Cmd+Shift+F");
  const e = new KeyboardEvent("keydown", { key:"F", ctrlKey:true, shiftKey:true });
  expect(matchShortcut(pc, e, "terminal", "pc")).toBeUndefined();
  expect(matchShortcut(pc, e, "office", "pc")).toBe("projectFind");
  for (const row of [{ action: "projectFind", when: "all", key:"Ctrl+Shift+F" },
    { action: "threadFind", when: "office", key:"Ctrl+Shift+F" }, { action: "projectFind", when: "office", key:"Ctrl+F" }]) {
    expect(checkBindings([row], "pc")?.reason).toBe("reserved");
  }
});
