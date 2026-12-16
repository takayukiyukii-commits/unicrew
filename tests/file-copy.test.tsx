import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import FileCopyButton from "@/components/FileCopyButton";
import { PreviewWindow } from "@/components/PreviewWindow";
import { ReviewPane } from "@/components/office/ReviewPane";
import { loadSettings } from "@/lib/storage";
import type { ReviewRequest } from "@/lib/office/line-review";
import { setLocale, t } from "@/lib/i18n";

const mock = vi.hoisted(() => ({
  desktop: true, invoke: vi.fn(), toast: vi.fn(),
  navigate: null as ((event: { payload: unknown }) => void) | null,
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => ({ get: () => null }) }));
vi.mock("@/lib/tauri", async (load) => ({
  ...await load<object>(), isTauri: () => mock.desktop, readDocumentPreview: async () => new ArrayBuffer(8),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_: string, fn: typeof mock.navigate) => { mock.navigate = fn; return () => {}; },
}));
vi.mock("@/lib/toast", () => ({ showToast: mock.toast }));
vi.mock("@/components/documents/ImagePreview", () => ({
  ImagePreview: ({ onDirty }: { onDirty: (value: boolean) => void }) =>
    <>{[true, false].map((on) => <button key={String(on)} data-mark={on} onClick={() => onDirty(on)} />)}</>,
}));

let container: HTMLElement;
let root: Root;
let answer: (args: unknown) => unknown;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  mock.desktop = true;
  mock.toast.mockReset();
  answer = () => true;
  mock.invoke.mockReset().mockImplementation(async (name: string, args: unknown) => {
    if (name === "save_file_copy") return answer(args);
    if (name === "review_content") return { original: "", modified: "一行\n", binary: false, too_large: false };
    if (name === "read_preview_text") return { text: "一行", clipped: false };
    throw Error("REVIEW_FILE");
  });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const button = () => container.querySelector<HTMLButtonElement>("[data-file-copy]");
const press = () => act(async () => { button()!.click(); });
const copies = () => mock.invoke.mock.calls.filter(([name]) => name === "save_file_copy").map(([, args]) => args);

it("続けて押しても保存の窓は1つで、編集中の文があればその時点の文を渡す", async () => {
  let done!: (ok: boolean) => void;
  answer = () => new Promise<boolean>((resolve) => { done = resolve; });
  let text = "前";
  await act(async () => root.render(<FileCopyButton file="a.md" workspace="D:/w" content={() => text} />));
  text = "後";
  await act(async () => { button()!.click(); button()!.click(); });
  expect(copies()).toEqual([{ file: "a.md", workspace: "D:/w", content: "後", english: false }]);
  await act(async () => done(false));
  expect(mock.toast).not.toHaveBeenCalled();
  answer = () => true;
  await press();
  expect(mock.toast).toHaveBeenLastCalledWith(t("fileCopy.saved"), "info");
});

it("同じ名前・大きさ・種類の違いを、それぞれの文で知らせる", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await act(async () => root.render(<FileCopyButton file="D:/w/.conf/表.csv" workspace="D:/w" />));
  for (const [code, text] of [["COPY_EXISTS", t("export.exists")], ["REVIEW_SIZE", t("fileCopy.limit")],
    ["COPY_NAME", t("fileCopy.name", { ext: ".csv" })], ["REVIEW_FILE", t("export.error")]]) {
    answer = () => Promise.reject(code);
    await press();
    expect(mock.toast).toHaveBeenLastCalledWith(text, "error");
  }
  expect(copies()[0]).toMatchObject({ content: null });
  // 拡張子の無い名前では、種類を選ぶ案内を出さない
  await act(async () => root.render(<FileCopyButton file="D:/w/.env" workspace="D:/w" />));
  answer = () => Promise.reject("COPY_NAME");
  await press();
  expect(mock.toast).toHaveBeenLastCalledWith(t("export.error"), "error");
  mock.desktop = false;
  await act(async () => root.render(<FileCopyButton file="a" workspace={null} />));
  expect(button()).toBeNull();
});

it("右の欄では資料と画像に出し、変更前後の比較には出さない", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const show = async (file: string, rest: object) => {
    const request = { workspace: "D:/w", file, label: file, ...rest } as ReviewRequest;
    await act(async () => root.render(<ReviewPane key={file + JSON.stringify(rest)} request={request} settings={loadSettings()}
      onBack={() => {}} onMemo={() => {}} onDraft={() => true} />));
  };
  await show("案.md", { comparison: "document" });
  await press();
  await show("図.png", { comparison: "document" });
  await press();
  expect(copies()).toEqual(["案.md", "図.png"].map((file) => ({ file, workspace: "D:/w", content: null, english: false })));
  await show("案.md", { comparison: "head", branch: "main", head: null });
  expect(container.textContent).toContain("一行");
  expect(button()).toBeNull();
});

it("文字コードや大きさで読めなかった資料も写せる。開けなかった資料には出さない", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const read = mock.invoke.getMockImplementation()!;
  for (const [code, shown] of [["REVIEW_BINARY", true], ["REVIEW_SIZE", true], ["REVIEW_FILE", false]] as const) {
    mock.invoke.mockImplementation(async (name: string, args: unknown) => {
      if (name === "review_content") throw code;
      return read(name, args);
    });
    await act(async () => root.render(<ReviewPane key={code} settings={loadSettings()} onBack={() => {}} onMemo={() => {}}
      request={{ workspace: "D:/w", file: "表.csv", label: "表.csv", comparison: "document" }} onDraft={() => true} />));
    expect(container.querySelector('[role="alert"]'), code).not.toBeNull();
    expect(!!button(), code).toBe(shown);
    if (shown) await press();
  }
  expect(copies()).toHaveLength(2);
  expect(copies()[0]).toEqual({ file: "表.csv", workspace: "D:/w", content: null, english: false });
});

it.each(["右の欄", "別窓"])("%s：画像に書き込みがある間は、写したものに入っていないことを知らせる", async (place) => {
  if (place === "別窓") {
    await act(async () => root.render(<PreviewWindow />));
    await act(async () => mock.navigate!({ payload: { file: "D:/w/図.png" } }));
  } else await act(async () => root.render(<ReviewPane settings={loadSettings()} onBack={() => {}} onMemo={() => {}}
    request={{ workspace: "D:/w", file: "図.png", label: "図.png", comparison: "document" }} onDraft={() => true} />));
  const mark = (on: boolean) => act(async () => container.querySelector<HTMLButtonElement>(`[data-mark="${on}"]`)!.click());
  const told = () => place === "別窓" ? container.querySelector('p[role="status"]')?.textContent : mock.toast.mock.lastCall?.[0];
  await vi.waitFor(async () => { await act(async () => {}); expect(container.querySelector("[data-mark]")).not.toBeNull(); });
  await mark(true);
  await press();
  expect(told()).toBe(t("fileCopy.unmarked"));
  expect(told()).toContain(t("image.save"));
  await mark(false);
  await press();
  expect(told()).toBe(t("fileCopy.saved"));
  expect(copies()).toHaveLength(2);
});

it("別窓では知らせの置き場が無いので、その窓の中に文を出す。Web ページには出さない", async () => {
  await act(async () => root.render(<PreviewWindow />));
  await act(async () => mock.navigate!({ payload: { file: "D:/w/案.txt" } }));
  await press();
  expect(copies()).toEqual([{ file: "D:/w/案.txt", workspace: null, content: null, english: false }]);
  expect(container.querySelector('[role="status"]')?.textContent).toBe(t("fileCopy.saved"));
  expect(mock.toast).not.toHaveBeenCalled();
  await act(async () => mock.navigate!({ payload: { url: "about:blank" } }));
  expect(button()).toBeNull();
});
