import { afterEach, beforeEach, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PREVIEW_SESSION_KEY } from "@/lib/preview-window";
import { PreviewWindow } from "@/components/PreviewWindow";
import { setLocale } from "@/lib/i18n";

const mock = vi.hoisted(() => ({
  navigate: null as ((event: { payload: unknown }) => void) | null,
  answers: [] as ((yes: boolean) => void)[],
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => ({ get: () => null }) }));
vi.mock("@/lib/tauri", () => ({ isTauri: () => true }));
const open = vi.hoisted(() => vi.fn(async () => { throw new Error("ブラウザが無い"); }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: open }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_: string, fn: typeof mock.navigate) => { mock.navigate = fn; return () => {}; },
}));
// 画像への書き込みが残っている状態。答えは後から届く。
const mayLeave = () => new Promise<boolean>((resolve) => { mock.answers.push(resolve); });
vi.mock("@/components/documents/FileDocument", () => ({
  FileDocument: () => null,
  useDocumentEdits: () => ({ noteEdits: () => {}, mayLeave }),
}));

let container: HTMLElement;
let root: Root;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.answers.length = 0;
  localStorage.setItem(PREVIEW_SESSION_KEY, JSON.stringify({
    title: "まとめ", workspace: null, selected: "about:blank#一覧", at: 1,
    items: [{ target: "about:blank#一覧", kind: "web", name: "一覧", dir: "" }],
  }));
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => root.render(<PreviewWindow />));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.removeItem(PREVIEW_SESSION_KEY);
  vi.unstubAllGlobals();
});
const go = (payload: unknown) => act(async () => mock.navigate!({ payload }));
const shown = () => container.querySelector("iframe")?.getAttribute("src") ?? null;

it("確かめている間に何度頼まれても窓は1つで、答えた後に最後の移動だけを行う", async () => {
  await go({ url: "about:blank#1" });
  await go({ session: true });
  await go({ url: "about:blank#3" });
  expect(mock.answers).toHaveLength(1);
  expect(shown()).toBeNull();
  await act(async () => mock.answers[0](true));
  expect(shown()).toBe("about:blank#3");
  expect(container.textContent).not.toContain("まとめ");
});

it("取り消したら、待たせていた移動もまとめてやめる。次の移動はまた確かめる", async () => {
  await go({ url: "about:blank#1" });
  await go({ url: "about:blank#2" });
  await act(async () => mock.answers[0](false));
  expect(shown()).toBeNull();
  await go({ url: "about:blank#3" });
  expect(mock.answers).toHaveLength(2);
  await act(async () => mock.answers[1](true));
  expect(shown()).toBe("about:blank#3");
});
it("外のブラウザで開けなかったら、この窓の中で知らせる", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  setLocale("ja");
  await go({ url: "https://example.com/" });
  await act(async () => mock.answers[0](true));
  await act(async () => container.querySelector(".lucide-external-link")!.closest("button")!.click());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(open).toHaveBeenCalledWith("open_web_page", { url: "https://example.com/" });
  expect(container.querySelector("[role=alert]")!.textContent).toContain("ページを開けませんでした。");
});
