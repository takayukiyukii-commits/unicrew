import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ModelPicker } from "@/components/office/ModelPicker";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { modelRows } from "@/lib/office/model-options";

const ask = vi.hoisted(() => ({ answer: (_: boolean) => {}, user: vi.fn() }));
vi.mock("@/lib/ask-user", () => ({ askUser: ask.user }));

it("「この会話に保存」は、確かめてから1回だけ、開いている会話に保存する", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("confirm", () => Promise.reject(new Error("使わない")));
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
  Element.prototype.scrollIntoView = () => {};
  ask.user.mockImplementation(() => new Promise<boolean>((done) => { ask.answer = done; }));
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/sample", now: 1 });
  const staff = { ...office.staff[0], provider: "claude" as const };
  const rows = modelRows("claude");
  const keep = vi.fn(async () => true);
  const show = (id: string) => act(async () => root.render(<ModelPicker office={{ ...office, id }} staff={staff} normal={null} value={{ model: rows[0].id }}
    catalog={{ rows, allRows: rows, loading: false, ready: true, catalog: null, prefs: null, refresh: () => {}, open: () => {} } as never}
    once={{ picked: null, setPicked: () => {}, onKeepModel: keep }} />));
  const save = () => act(async () => box.querySelector<HTMLButtonElement>("[data-save-model]")!.click());
  try {
    await show("a");
    await act(async () => box.querySelector<HTMLButtonElement>("[data-model-trigger]")!.click());
    await act(async () => [...box.querySelectorAll<HTMLButtonElement>("[data-model-id]")].at(-1)!.click());
    await save();
    await save();
    expect(ask.user).toHaveBeenCalledTimes(1);
    expect(keep).not.toHaveBeenCalled();
    await act(async () => ask.answer(false));
    expect(keep).not.toHaveBeenCalled();
    await save();
    await show("b");
    await act(async () => ask.answer(true));
    expect(keep).not.toHaveBeenCalled();
    expect(box.querySelector("[data-save-model]")).toBeNull();
    await act(async () => box.querySelector<HTMLButtonElement>("[data-model-trigger]")!.click());
    await act(async () => [...box.querySelectorAll<HTMLButtonElement>("[data-model-id]")].at(-1)!.click());
    await save();
    await act(async () => ask.answer(true));
    expect(keep).toHaveBeenCalledTimes(1);
  } finally { await act(async () => root.unmount()); box.remove(); vi.unstubAllGlobals(); }
});
