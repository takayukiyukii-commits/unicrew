// 右の欄で開いた画像への書き込み。会話を移っても、ほかの資料を開いても、保存するか自分で捨てるまで残す。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ ask: vi.fn(), invoke: vi.fn(), read: vi.fn() }));
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
vi.mock("@/lib/tauri", async (load) => ({ ...await load<object>(), isTauri: () => true, readDocumentPreview: mock.read }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));
vi.mock("@/lib/ask-user", () => ({ askUser: mock.ask }));
vi.mock("@/lib/documents/annotation", async (load) => ({ ...await load<object>(), paintImage: async () => new Uint8Array([1]) }));

import { UnsavedEdits } from "@/components/office/OfficePanels";
import { ReviewPane } from "@/components/office/ReviewPane";
import { setLocale } from "@/lib/i18n";
import type { ReviewRequest } from "@/lib/office/line-review";
import { localReview } from "@/lib/quit-review";
import { loadSettings } from "@/lib/storage";

const picture = (workspace: string, file = "図.png"): ReviewRequest => ({ workspace, file, label: file, comparison: "document" });
let host: HTMLElement;
let root: Root;
const back = vi.fn();
const open = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
  localStorage.clear();
  setLocale("ja");
  mock.ask.mockReset().mockResolvedValue(true);
  mock.invoke.mockReset().mockResolvedValue(true);
  mock.read.mockReset().mockImplementation(async () => PNG.buffer.slice(0));
  back.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** 会話を移ると右の欄は作り直される（OfficeSide の key は会話の番号）。request が無ければ、資料を開いていない会話。 */
async function side(chat: string, request?: ReviewRequest, readable = true) {
  await act(async () => root.render(<div key={chat}>
    {request && <ReviewPane key={JSON.stringify(request)} request={request} settings={loadSettings()} onBack={back} onMemo={() => {}} onDraft={() => true} />}
    <UnsavedEdits onOpen={open} />
  </div>));
  if (request && readable) await loaded();
}
async function loaded() {
  const image = await vi.waitFor(() => { const found = host.querySelector("img"); if (!found) throw new Error("画像がまだ出ていない"); return found; });
  Object.defineProperties(image, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } });
  await act(async () => image.dispatchEvent(new Event("load")));
}
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);
const press = (text: string) => act(async () => button(text)!.click());
const lines = () => host.querySelectorAll("[data-image-marks] path").length;
const list = () => host.querySelector("[data-unsaved-edits]")?.textContent ?? "";
async function draw() {
  for (const key of ["Enter", "ArrowRight", "ArrowDown", "Enter"]) await act(async () =>
    host.querySelector("[data-image-marks]")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
}

it("書き込んだまま会話を移っても消えず、一覧から戻って続きから保存できる", async () => {
  await side("A", picture("D:/a"));
  await press("画像への書き込み");
  await draw();
  expect(lines()).toBe(1);
  await side("B");
  expect(lines()).toBe(0);
  expect(list()).toContain("図.png");
  expect(localReview().risks).toContain("edits");
  await act(async () => host.querySelector<HTMLButtonElement>("[data-unsaved-edits] button")!.click());
  expect(open.mock.calls.at(-1)![0]).toMatchObject({ workspace: "D:/a", file: "図.png" });
  // 同じ名前でも、別の場所の画像には出さない
  await side("B", picture("D:/b"));
  expect(lines()).toBe(0);
  await side("A", picture("D:/a"));
  expect(lines()).toBe(1);
  await draw();
  await press("PNGで保存");
  await vi.waitFor(() => expect(mock.invoke).toHaveBeenCalledWith("save_annotated_image", expect.anything(), expect.anything()));
  await act(async () => {});
  expect(list()).toBe("");
  expect(mock.ask).not.toHaveBeenCalled();
  await side("B");
  expect(localReview().risks).toEqual([]);
});

it("別の資料を開いても残り、「一覧に戻る」では聞いて、捨てたときだけ消す", async () => {
  await side("A", picture("D:/a"));
  await press("画像への書き込み");
  await draw();
  await side("A", picture("D:/a", "別の図.png"));
  expect(lines()).toBe(0);
  await side("A", picture("D:/a"));
  expect(lines()).toBe(1);
  mock.ask.mockResolvedValueOnce(false);
  await press("一覧に戻る");
  expect([mock.ask.mock.calls.length, back.mock.calls.length, lines()]).toEqual([1, 0, 1]);
  await press("一覧に戻る");
  expect([mock.ask.mock.calls.length, back.mock.calls.length]).toEqual([2, 1]);
  await side("A");
  expect(list()).toBe("");
  await side("A", picture("D:/a"));
  expect(lines()).toBe(0);
});

it("画像を読めない間も、残した書き込みを黙って消さない。読み直すだけなら聞かずに残し、戻るときは聞く", async () => {
  await side("A", picture("D:/a"));
  await press("画像への書き込み");
  await draw();
  await side("B");
  mock.read.mockRejectedValueOnce("REVIEW_GONE").mockRejectedValueOnce("REVIEW_GONE");
  await side("A", picture("D:/a"), false);
  const failed = () => !!host.querySelector("[role=alert]");
  expect([failed(), lines()]).toEqual([true, 0]);
  await press("読み直す");
  expect([failed(), mock.ask.mock.calls.length, list().includes("図.png")]).toEqual([true, 0, true]);
  mock.ask.mockResolvedValueOnce(false);
  await press("一覧に戻る");
  expect([mock.ask.mock.calls.length, back.mock.calls.length, list().includes("図.png")]).toEqual([1, 0, true]);
  // 読めるようになったら、続きから書ける
  await press("読み直す");
  await loaded();
  expect([failed(), lines(), mock.ask.mock.calls.length]).toEqual([false, 1, 1]);
  // 読んでいる途中も同じ
  await side("B");
  mock.read.mockImplementationOnce(() => new Promise(() => {}));
  await side("A", picture("D:/a"), false);
  await press("一覧に戻る");
  expect([mock.ask.mock.calls.length, back.mock.calls.length]).toEqual([2, 1]);
  await side("B");
  expect([list(), localReview().risks]).toEqual(["", []]);
});
