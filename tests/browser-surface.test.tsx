import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserSurface, type Page } from "@/components/BrowserSurface";
import { pageDisplay } from "@/lib/preview-display";
import { onPageUpdate, operate, type WebEvent, type WebState } from "@/lib/web-view";

vi.mock("@/lib/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/lib/web-view", () => ({ onPageUpdate: vi.fn(), operate: vi.fn() }));

const state = { url: "https://example.org/one", back: false, forward: false };
const page: Page = { profile: "work", url: state.url, key: "first" };
const update = vi.fn();
const keys = [{ action: "previewFind" as const, key: "Ctrl+F" }];
const onShortcut = vi.fn();
const status = vi.fn();
const display = pageDisplay({});
const unlisten = vi.fn();
let receive: (message: WebEvent) => void;
let root: ReturnType<typeof createRoot>;
const actions = () => vi.mocked(operate).mock.calls.map(([, op]) => op.action);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const box = new DOMRect(10, 52, 400, 400);
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue(Object.assign([box], {
    item: (index: number) => index === 0 ? box : null,
  }));
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(box);
  for (const key of ["clientWidth", "clientHeight"] as const)
    vi.spyOn(Element.prototype, key, "get").mockReturnValue(400);
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => document.querySelector("[data-web-area]") });
  const node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
  vi.mocked(onPageUpdate).mockImplementation(async (cb) => { receive = cb; return unlisten; });
  vi.mocked(operate).mockResolvedValue(state);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  Reflect.deleteProperty(document, "elementFromPoint");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function render(target: Page, active: boolean) {
  return act(async () => root.render(createElement(BrowserSurface, {
    key: target.key, page: target, active, status, keys, onShortcut, controls: null, update, display, hostScale: 1,
  })));
}

it("折りたたむ間とダイアログの背後だけを隠し、当該ページの履歴を追う", async () => {
  await render(page, true);
  expect(actions()).toEqual(["open", "shortcuts", "place"]);
  const id = vi.mocked(operate).mock.calls[0][0];
  await render(page, false);
  expect(actions().at(-1)).toBe("hide");
  const modal = document.createElement("dialog");
  modal.setAttribute("open", "");
  document.body.append(modal);
  await render(page, true);
  expect(actions().at(-1)).toBe("hide");
  await act(async () => { modal.remove(); await new Promise((r) => setTimeout(r, 45)); });
  expect(actions().at(-1)).toBe("place");
  expect(actions().filter((a) => a === "open")).toHaveLength(1);
  const next = { ...state, url: state.url + "#more", back: true };
  vi.mocked(operate).mockResolvedValue(next);
  await act(async () => receive({ id: "another", state: "blocked" }));
  expect(update).not.toHaveBeenCalled();
  await act(async () => receive({ id, state: "history" }));
  expect(status).toHaveBeenLastCalledWith(next);
  expect(actions().at(-1)).toBe("state");
  expect(update).not.toHaveBeenCalled();
  await act(async () => receive({ id, state: "blocked" }));
  expect(update).toHaveBeenCalledWith("blocked");
});

it("切り替え後に届いた古いページの応答で、現在の画面を置き換えない", async () => {
  let resolve!: (value: WebState) => void;
  vi.mocked(operate).mockImplementationOnce(() => new Promise<WebState>((r) => { resolve = r; }));
  await render(page, true);
  const old = vi.mocked(operate).mock.calls[0][0];
  const later = receive;
  const fresh = { ...state, url: "https://example.org/two" };
  vi.mocked(operate).mockResolvedValue(fresh);
  await render({ profile: "private", url: fresh.url, key: "second" }, true);
  expect(actions()).toEqual(["open", "close", "open", "shortcuts", "place"]);
  expect(vi.mocked(operate).mock.calls[1][0]).toBe(old);
  expect(vi.mocked(operate).mock.calls[2][0]).not.toBe(old);
  expect(unlisten).toHaveBeenCalledTimes(1);
  await act(async () => { later({ id: old, state: "ready" }); resolve(state); });
  expect(status).toHaveBeenCalledTimes(1);
  expect(status).toHaveBeenCalledWith(fresh);
  expect(update).not.toHaveBeenCalled();
});

it("表示しているページの操作だけを受け取り、閉じた後の通知や別窓の操作を渡さない", async () => {
  await render(page, true);
  const id = vi.mocked(operate).mock.calls[0][0];
  expect(operate).toHaveBeenCalledWith(id, { action: "shortcuts", bindings: keys });
  await act(async () => receive({ id: "wrong", state: "previewFind" }));
  expect(onShortcut).not.toHaveBeenCalled();
  await act(async () => receive({ id, state: "previewFind" }));
  expect(onShortcut).toHaveBeenCalledTimes(1);
  expect(onShortcut).toHaveBeenCalledWith("previewFind");
  await act(async () => receive({ id, state: "findFailed" }));
  expect(update).toHaveBeenCalledWith("findFailed");
  await render(page, false);
  await act(async () => receive({ id, state: "previewFind" }));
  await render({ ...page, key: "later" }, true);
  await act(async () => receive({ id, state: "previewFind" }));
  expect(onShortcut).toHaveBeenCalledTimes(1);
});
