import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import licenses from "../THIRD_PARTY_LICENSES/document-viewers/licenses.json";

const loader = vi.hoisted(() => ({ config: vi.fn(), init: vi.fn() }));
vi.mock("@monaco-editor/react", () => ({ loader, default: "plain", DiffEditor: "diff" }));

describe("別窓のエディタ", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    loader.config.mockClear();
  });

  it("通常と差分が同時に開いても、同梱したものを1回だけ読み込む", async () => {
    const monaco = { editor: {} };
    const modules = Object.assign(vi.fn((_deps: string[], done: (mod: unknown) => void) => done(monaco)), { config: vi.fn() });
    vi.stubGlobal("require", modules);
    const append = vi.spyOn(document.head, "appendChild").mockImplementation((node) => {
      node.dispatchEvent(new Event("load"));
      return node;
    });
    const { localEditor } = await import("@/lib/local-editor");
    const [file, diff] = await Promise.all([localEditor(), localEditor()]);
    const paths = { vs: window.location.origin + "/unicrew-readers/monaco/vs" };
    expect(append).toHaveBeenCalledTimes(1);
    expect((append.mock.calls[0][0] as HTMLScriptElement).src).toBe(paths.vs + "/loader.js");
    expect(modules.config).toHaveBeenCalledWith({ paths });
    expect(modules.config.mock.invocationCallOrder[0]).toBeLessThan(modules.mock.invocationCallOrder[0]);
    expect(modules.mock.calls[0][0]).toEqual(["vs/editor/editor.main"]);
    expect(loader.config).toHaveBeenCalledWith({ monaco, paths });
    expect(file.default).toBe("plain");
    expect(diff.DiffEditor).toBe("diff");
  });

  it("読み込めないときに配信元を変えず、画面に知らせる", async () => {
    const append = vi.spyOn(document.head, "appendChild").mockImplementation((node) => {
      node.dispatchEvent(new Event("error"));
      return node;
    });
    const { localEditor } = await import("@/lib/local-editor");
    await expect(localEditor()).rejects.toThrow("読み込みファイル");
    expect(append).toHaveBeenCalledTimes(1);
    expect(loader.config).not.toHaveBeenCalled();
  });

  it.each(["monaco-editor", "@monaco-editor/react", "@monaco-editor/loader", "state-local"])("%s の版と許諾文を同梱する", (name) => {
    const read = (file: string) => readFileSync(join(process.cwd(), "node_modules", name, file), "utf8").replaceAll("\r\n", "\n");
    const item = licenses.items.find((entry) => entry.name === name);
    const texts = item?.texts.map((n) => licenses.texts[n]);
    expect(item?.version).toBe(JSON.parse(read("package.json")).version);
    expect(texts).toContain(read("LICENSE").trim());
    if (name === "monaco-editor") expect(texts).toContain(read("ThirdPartyNotices.txt").trim());
  });
});
