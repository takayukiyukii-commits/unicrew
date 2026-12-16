import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeFolders, folderSuggestions, savedFolders, savedFoldersKey, savedFoldersRaw, watchFolders } from "./recent-workspaces";
import { searchSettings } from "./settings-search";

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());
const path = "D:/work/チーム";
const entry = { path, claude: true, codex: false };
const list = (...folders: unknown[]) => folderSuggestions({ folders, partial: false }).folders;

describe("前に作業したフォルダの取り込み", () => {
  it("戻り値からファイル名・記録・本文などを除き、同じ場所は一つにする", () => {
    expect(list({ ...entry, title: "title", text: "old", sessionId: "id" },
      { path: "d:\\WORK\\チーム\\", codex: true, claude: false })).toEqual([{ ...entry, codex: true }]);
    expect(list({ ...entry, path: "/test/Doc" }, { ...entry, path: "/test/doc" })).toHaveLength(2);
    expect(list(...["a", "a:", "C:/", "C:/../a", "C:/aa\u202eBB", "C:/a\u0000b", "\\\\host\\share", "x".repeat(4100)]
      .map((bad) => ({ ...entry, path: bad })), { ...entry, claude: false }, null)).toEqual([]);
    expect(() => list(...Array(51).fill(entry))).toThrow();
    expect(() => folderSuggestions({ folders: [] })).toThrow();
  });

  it("保存するのは選んだパスだけ。外す操作もほかの記録には触れない", () => {
    const refresh = vi.fn();
    const stop = watchFolders(refresh);
    try {
      localStorage.setItem("unicrew.projects.v1", "keep");
      expect(changeFolders(null, path, true)).toBe("added");
      expect(savedFoldersRaw()).toBe(JSON.stringify([path]));
      expect(changeFolders(savedFoldersRaw(), "D:/else", true)).toBe("added");
      expect(changeFolders(savedFoldersRaw(), "d:/work/チーム", false)).toBe("removed");
      expect(savedFolders(savedFoldersRaw())).toEqual(["D:/else"]);
      expect(changeFolders(savedFoldersRaw(), "D:/else", false)).toBe("removed");
      expect(savedFoldersRaw()).toBeNull();
      expect(refresh).toHaveBeenCalledTimes(4);
      expect(localStorage.getItem("unicrew.projects.v1")).toBe("keep");
    } finally { stop(); }
  });

  it("別窓での変更、容量不足、読めない設定と件数上限を区別して上書きしない", () => {
    const data = JSON.stringify(Array.from({ length: 50 }, (_, n) => "D:/place/" + n));
    localStorage.setItem(savedFoldersKey, data);
    expect(changeFolders(null, path, true)).toBe("conflict");
    expect(changeFolders(data, path, true)).toBe("limit");
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("full"); });
    expect(changeFolders(data, "D:/place/1", false)).toBe("failed");
    expect(savedFoldersRaw()).toEqual(data);
    for (const raw of ["{", "{}", "null", '["D:/one","d:/ONE"]', '["../"]']) {
      localStorage.setItem(savedFoldersKey, raw);
      expect(changeFolders(raw, path, true)).toBe("invalid");
      expect(savedFoldersRaw()).toBe(raw);
    }
  });

  it("設定から日英とも探せる", () => {
    for (const q of ["前に作業", "取り込み フォルダ", "import workspaces", "history project"])
      expect(searchSettings(q, () => []).map(({ def }) => def.id)).toContain("recentWorkspaces");
  });
});
