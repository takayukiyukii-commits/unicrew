import { beforeEach, expect, it, vi } from "vitest";
import { applyResets, plannedResets } from "./settings-registry";
import { searchSettings } from "./settings-search";
import { syncLiveSettings, updateSettings } from "./settings-store";
import { loadSettings } from "./storage";
import { editorIds, editorName, installedEditors, isEditorId, openPreferredEditor,
  fileDestination, fileOpenMode, openChosenFile, openDefaultDocument, openListedFile } from "./document-open";
import { findPathMatches } from "./file-link";
import { openFileSmart } from "./open-file";
import { readPreviewText } from "./tauri";

const fake = vi.hoisted(() => ({ preview: vi.fn(), editor: vi.fn(), invoke: vi.fn(), toast: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fake.invoke }));
vi.mock("./preview-window", () => ({ openPreviewWindow: fake.preview }));
vi.mock("./editor-window", () => ({ openFileInEditorWindow: fake.editor }));
vi.mock("./toast", () => ({ showToast: fake.toast }));

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
});

it("既定と旧データを維持し、リンクや確認の資料は常にプレビューにする", async () => {
  expect(fileOpenMode("other")).toBeUndefined();
  expect(fileDestination("D:/doc.md", undefined, "chat")).toBe("preview");
  expect(fileDestination("D:/doc.md", "other", "terminal")).toBe("editor");
  expect(fileDestination("D:/pic.jpg", undefined, "terminal")).toBe("system");
  for (const mode of [undefined, "editor", "system", "preview", "unknown"]) {
    await openChosenFile("D:/doc.md", mode, "review");
    await openChosenFile("https://example.org/image.png", mode, "chat");
  }
  expect(fake.preview).toHaveBeenCalledTimes(10);
  expect(fake.editor).not.toHaveBeenCalled();
  expect(fake.invoke).not.toHaveBeenCalled();
});

it("ファイルの一覧からは、文章をエディタで、読めない形式をプレビューで開く", async () => {
  for (const name of ["memo.md", "index.html", "a.ts", "logo.svg", "Makefile"]) await openListedFile("D:/w/" + name);
  expect(fake.editor).toHaveBeenCalledTimes(5);
  expect(fake.preview).not.toHaveBeenCalled();
  for (const name of ["hyou.xlsx", "matome.ZIP", "zu.png", "a.pdf", "b.docx", "c.pptx", "d.sqlite", "e.woff2", "f.epub", "g.mp4", "kaigi.m4a", "douga.MOV"]) await openListedFile("D:/w/" + name);
  expect(fake.editor).toHaveBeenCalledTimes(5);
  expect(fake.preview).toHaveBeenCalledTimes(12);
  expect(fake.preview).toHaveBeenCalledWith({ file: "D:/w/hyou.xlsx" });
});

it("文章・画像・プログラムで開き先を分け、実行に関わる形式は既定のアプリへ渡さない", async () => {
  for (const ext of ["md", "txt", "py", "tsx", "css", "mdx", "html", "json"]) {
    expect(fileDestination("guide." + ext, "editor", "chat")).toBe("editor");
  }
  for (const ext of ["docx", "xlsx", "pptx", "pdf", "png", "jpg", "epub", "csv"]) {
    expect(fileDestination("guide." + ext, "system", "chat")).toBe("system");
  }
  for (const ext of ["sh", "ps1", "lnk", "html", "svg", "exe", "bat", "pdf.cmd", "url"]) {
    expect(fileDestination("report." + ext, "system", "terminal")).toBe("preview");
    await expect(openDefaultDocument("report." + ext)).rejects.toThrow("DOCUMENT_OPEN");
  }
  for (const ext of ["epub", "sqlite", "db", "woff2", "OTF", "pdf", "xlsx", "pptx", "avif"]) {
    expect(fileDestination("guide." + ext, "editor", "chat")).toBe("preview");
    expect(findPathMatches("D:/saved/guide." + ext)).toHaveLength(1);
  }
  expect(fake.invoke).not.toHaveBeenCalled();
});

it("元のパスを変換せず、指定した1か所だけに渡し、失敗時に他を勝手に開かない", async () => {
  const file = "D:/会社/春%20冬 & 1.MD";
  await openChosenFile(file, "editor", "chat");
  await openChosenFile(file, "preview", "chat");
  await openChosenFile(file, "system", "chat");
  expect(fake.editor).toHaveBeenCalledWith(file);
  expect(fake.preview).toHaveBeenCalledWith({ file });
  expect(fake.invoke).toHaveBeenCalledWith("open_saved_document", { file });
  fake.invoke.mockRejectedValueOnce(Error("not available"));
  await expect(openChosenFile(file, "system", "chat")).rejects.toThrow("not available");
  expect(fake.editor).toHaveBeenCalledTimes(1);
  expect(fake.preview).toHaveBeenCalledTimes(1);
});

it("端末は存在を確認して、保存された指定と照らす", async () => {
  const file = "D:/work/doc.md";
  fake.invoke.mockResolvedValueOnce(file);
  await openFileSmart("doc.md", "D:/work");
  expect(fake.editor).toHaveBeenCalledWith(file);
  updateSettings({ fileOpenMode: "preview" });
  fake.invoke.mockResolvedValueOnce(true);
  await openFileSmart(file, "D:/work");
  expect(fake.preview).toHaveBeenCalledWith({ file });
  updateSettings({ fileOpenMode: "system" });
  fake.invoke.mockResolvedValueOnce(false);
  await openFileSmart(file, "D:/work");
  expect(fake.toast).toHaveBeenCalledTimes(1);
  expect(fake.invoke).not.toHaveBeenCalledWith("open_saved_document", expect.anything());
  fake.invoke.mockResolvedValueOnce(true);
  await openFileSmart(file, "D:/work");
  expect(fake.invoke).toHaveBeenLastCalledWith("open_saved_document", { file });
});

it("設定を検索、保存、別窓へ反映し、初期化で他の設定に触れない", () => {
  for (const term of ["開く道具", "既定のアプリ", "open with", "default app"]) {
    expect(searchSettings(term, (d) => [d.id]).some((hit) => hit.def.id === "fileOpenMode")).toBe(true);
  }
  const before = loadSettings();
  updateSettings({ fileOpenMode: "system", autoPreview: false });
  const saved = loadSettings();
  expect(saved.fileOpenMode).toBe("system");
  expect(syncLiveSettings(before, saved).fileOpenMode).toBe("system");
  const reset = applyResets(saved, plannedResets(saved, "preview"));
  expect(reset.fileOpenMode).toBeUndefined();
  expect(reset.autoPreview).toBe(false);
  expect(syncLiveSettings(saved, reset).fileOpenMode).toBeUndefined();
});
it("端末にある候補だけを順に並べ、名前の差し替えや外から渡されたパスを受け付けない", async () => {
  expect(editorIds.length).toBe(21);
  for (const id of editorIds) expect(isEditorId(id)).toBe(true);
  fake.invoke.mockResolvedValueOnce(["other", "zed", "zed", "vscode", "toString", "../editor", ""]);
  expect(await installedEditors()).toEqual(["vscode", "zed"]);
  expect(fake.invoke).toHaveBeenCalledWith("external_editors");
  expect(editorName("vscode")).toBe("VS Code");
  expect(editorName(undefined)).toBe("UNICREW");
  for (const bad of ["toString", "__proto__", "constructor", "D:/exe", "Cursor", [], null]) {
    expect(isEditorId(bad)).toBe(false);
    await expect(openPreferredEditor("D:/saved/doc.md", bad)).rejects.toThrow("EXTERNAL_EDITOR");
  }
  for (const file of ["D:/saved/photo.png", "https://example.org/doc.md", "D:/saved/demo.xlsx", "D:/saved/a.exe"]) {
    await expect(openPreferredEditor(file, "cursor")).rejects.toThrow("EXTERNAL_EDITOR");
  }
  expect(fake.invoke).toHaveBeenCalledTimes(1);
  expect(fake.editor).not.toHaveBeenCalled();
});

it("選んだ場合だけ文章をいつものアプリに渡す。確認と既定の動作に影響させない", async () => {
  const file = "D:/会社/春%20冬 & 1.MD";
  await openChosenFile(file, "editor", "review", "vscode");
  await openChosenFile(file, "preview", "chat", "vscode");
  await openChosenFile(file, undefined, "terminal", "vscode");
  await openChosenFile("D:/saved/doc.pdf", "editor", "chat", "cursor");
  expect(fake.preview).toHaveBeenCalledTimes(3);
  expect(fake.editor).toHaveBeenCalledTimes(1);
  expect(fake.invoke).not.toHaveBeenCalled();
  for (const id of editorIds) {
    await openChosenFile(file, "editor", "chat", id);
    expect(fake.invoke).toHaveBeenLastCalledWith("open_in_external_editor", { editor: id, file });
  }
  fake.invoke.mockRejectedValueOnce(Error("EXTERNAL_EDITOR"));
  await expect(openChosenFile(file, "editor", "chat", "cursor")).rejects.toThrow("EXTERNAL_EDITOR");
  expect(fake.preview).toHaveBeenCalledTimes(3);
  expect(fake.editor).toHaveBeenCalledTimes(1);
});

it("いつものエディタをアプリ名で探し、別窓・端末からも同じ指定を使う", async () => {
  for (const query of ["メモ帳", "外のエディタ", "jetbrains", "VS Code", "cursor", "Zed", "Ctrl+Shift+O"]) {
    expect(searchSettings(query, (d) => [d.id]).some((hit) => hit.def.id === "preferredEditor")).toBe(true);
  }
  const before = loadSettings();
  updateSettings({ preferredEditor: "zed", fileOpenMode: "editor", autoPreview: false });
  const saved = loadSettings();
  expect(syncLiveSettings(before, saved).preferredEditor).toBe("zed");
  fake.invoke.mockResolvedValueOnce(true);
  await openFileSmart("D:/work/doc.md", "D:/work");
  expect(fake.invoke).toHaveBeenLastCalledWith("open_in_external_editor", { editor: "zed", file: "D:/work/doc.md" });
  const reset = applyResets(saved, plannedResets(saved, "preview"));
  expect(reset.preferredEditor).toBeUndefined();
  expect(reset.fileOpenMode).toBeUndefined();
  expect(reset.autoPreview).toBe(false);
});

it("別窓が不完全な本文を受け取ったら表示へ渡す前に知らせる", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  try {
    for (const result of [undefined, null, {}, { clipped: true }, { text: "案", clipped: "true" }]) {
      fake.invoke.mockResolvedValueOnce(result);
      await expect(readPreviewText("D:/example.md")).rejects.toThrow("REVIEW_FILE");
    }
    fake.invoke.mockResolvedValueOnce({ text: "", clipped: false });
    await expect(readPreviewText("D:/example.md")).resolves.toEqual({ text: "", clipped: false });
  } finally {
    vi.unstubAllGlobals();
  }
});
