// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { findChatFile, insideFolder, linkedFile, writtenFile } from "./chat-file";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
beforeEach(() => invoke.mockReset());

describe("返事の文字からファイルの場所を読む", () => {
  it("囲まれた1語がまるごと場所のときだけ。行番号は外す", () => {
    expect(writtenFile("src/app.ts:42")).toBe("src/app.ts");
    expect(writtenFile("src/app.ts:42:7")).toBe("src/app.ts");
    expect(writtenFile("docs/見積.md")).toBe("docs/見積.md");
    expect(writtenFile("D:\\仕事\\見積 最終.xlsx")).toBe("D:\\仕事\\見積 最終.xlsx");
    for (const text of ["npm run build", "4.7", "1.2.3", "https://example.test/a.md", "cat src/app.ts", "a.ts b.ts", "src/app.ts\n", "", "*.ts"])
      expect(writtenFile(text), text).toBeNull();
  });

  it("リンクの行き先。行番号の書き方と %XX を戻し、空なら表示の文字から読む", () => {
    expect(linkedFile("out/a.csv", "表")).toBe("out/a.csv");
    expect(linkedFile("docs/%E8%A6%8B%E7%A9%8D.md", "見積")).toBe("docs/見積.md");
    expect(linkedFile("src/app.ts:42", "x")).toBe("src/app.ts");
    expect(linkedFile("src/app.ts#L42", "x")).toBe("src/app.ts");
    expect(linkedFile("D:/work/a.ts:42", "x")).toBe("D:/work/a.ts");
    expect(linkedFile("D:%5Cwork%5Ca.ts", "x")).toBe("D:\\work\\a.ts");
    expect(linkedFile("/D:/work/a.ts#L42", "x")).toBe("D:/work/a.ts");
    expect(linkedFile("/home/me/a.ts:42", "x")).toBe("/home/me/a.ts");
    expect(linkedFile("", "D:/work/a.md")).toBe("D:/work/a.md");
    expect(linkedFile("", "見積の表")).toBeNull();
    for (const href of ["https://me@example.test/a.md", "mailto:a@b.test?subject=x", "//example.test/a.md", "#a.md", "?a.md", "src/", "%E0%A4%A"])
      expect(linkedFile(href, "x"), href).toBeNull();
  });
});

describe("作業フォルダの中だけ", () => {
  it.each([
    ["src/app.ts", "D:\\work", "src/app.ts"],
    [".\\docs\\見積.md", "D:\\work", "docs/見積.md"],
    ["d:/WORK/docs/a.md", "D:\\work\\", "docs/a.md"],
    ["/mnt/d/work/a.md", "D:/work", "a.md"],
    ["/home/me/work/a.md", "/home/me/work", "a.md"],
    ["\\\\server\\share\\work\\a.md", "\\\\server\\share\\work", "a.md"],
  ])("中：%s（%s）", (path, workspace, result) => expect(insideFolder(path, workspace)).toBe(result));

  it.each([
    ["../secret.md", "D:/work"], ["docs/../../secret.md", "D:/work"], ["docs/..\\..\\secret.md", "D:/work"], [".. /secret.md", "D:/work"],
    ["D:/work/../secret.md", "D:/work"], ["E:/work/a.md", "D:/work"], ["E:a.md", "D:/work"], ["docs/a.md:hidden", "D:/work"],
    ["D:/work2/a.md", "D:/work"], ["/home/me/work2/a.md", "/home/me/work"], ["/HOME/me/work/a.md", "/home/me/work"],
    ["/etc/hosts", "/home/me/work"], ["~/a.md", "/home/me/work"], ["D:/work", "D:/work"], ["", "D:/work"],
  ])("外：%s（%s）は探しもしない", async (path, workspace) => {
    expect(insideFolder(path, workspace)).toBeNull();
    expect(await findChatFile(path, workspace)).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("見つけた場所も確かめる。外の物・書いてある場所と違う同じ名前の物は開かない", async () => {
    const find = async (found: string | null, path = "docs/a.md") => {
      invoke.mockResolvedValueOnce(found);
      return findChatFile(path, "D:\\仕事%20");
    };
    expect(await find("D:\\仕事%20\\docs/a.md")).toBe("D:\\仕事%20\\docs/a.md");
    expect(invoke).toHaveBeenCalledWith("resolve_file_candidate", { workspace: "D:\\仕事%2520", rel: "docs/a.md" });
    expect(await find("D:\\仕事%20\\web\\docs\\a.md")).toBe("D:\\仕事%20\\web\\docs\\a.md");
    expect(await find("D:\\仕事%20\\old\\a.md")).toBeNull();
    expect(await find("D:\\仕事%202\\docs\\a.md")).toBeNull();
    expect(await find(null)).toBeNull();
    // 全部書いてある場所は、ほかのフォルダの同じ並びで代わりにしない
    expect(await find("D:\\仕事%20\\old\\docs\\a.md", "D:/仕事%20/docs/a.md")).toBeNull();
    expect(await find("D:\\仕事%20\\docs/a.md", "D:/仕事%20/docs/a.md")).toBe("D:\\仕事%20\\docs/a.md");
  });
});

it("道具やコードの名前は、ファイル名と同じ形でも押せる物にしない。場所が付いていれば開ける", () => {
  for (const word of ["Node.js", "next.js", "process.env", "import.meta.env", "console.log", "Math.log", "Alpine.js",
    "Array.map", "items.map", "a.list.map"]) expect(writtenFile(word), word).toBeNull();
  for (const path of ["app.js", "src/node.js", "server.log", "app.js.map", "out/style.css.map", "docs/site.map"]) expect(writtenFile(path)).toBe(path);
});
