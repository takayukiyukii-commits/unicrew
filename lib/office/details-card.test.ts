import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const KEY = "unicrew.detailsCard.v1";
let card: typeof import("./details-card");

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  // 起動し直したときと同じに、覚えている物を保存した分だけにする。
  vi.resetModules();
  card = await import("./details-card");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("初めは開いている。閉じたことだけを残し、起動し直しても閉じたままにする", async () => {
  expect(card.detailsCardClosed()).toBe(false);
  expect(localStorage.length).toBe(0);
  card.keepDetailsCard(false);
  expect(localStorage.getItem(KEY)).toBe("closed");
  vi.resetModules();
  const next = await import("./details-card");
  expect(next.detailsCardClosed()).toBe(true);
  next.keepDetailsCard(true);
  expect(localStorage.getItem(KEY)).toBeNull();
  expect(next.detailsCardClosed()).toBe(false);
});

it("知らない値が入っていても、開いた状態から始める", () => {
  for (const value of ["", "open", "true", "{}"]) {
    localStorage.setItem(KEY, value);
    expect(card.detailsCardClosed()).toBe(false);
  }
});

it("保存できない端末でも、起動している間は選んだとおりにする", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("full"); });
  card.keepDetailsCard(false);
  expect(card.detailsCardClosed()).toBe(true);
  card.keepDetailsCard(true);
  expect(card.detailsCardClosed()).toBe(false);
});

it("2つ並べた会話や別の窓で閉じたら、ほかの画面もそろう", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const View = () => createElement("p", null, String(card.useDetailsCardClosed()));
  await act(async () => root.render(createElement("div", null, createElement(View), createElement(View))));
  expect(host.textContent).toBe("falsefalse");
  await act(async () => card.keepDetailsCard(false));
  expect(host.textContent).toBe("truetrue");
  await act(async () => {
    localStorage.removeItem(KEY);
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
  });
  expect(host.textContent).toBe("falsefalse");
  await act(async () => root.unmount());
  host.remove();
});
