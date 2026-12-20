import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import OfficeView from "@/components/office/OfficeView";
import { setLocale } from "@/lib/i18n";
import { loadSettings } from "@/lib/storage";
import { initialAgent, soloOffice } from "@/lib/office/new-chat";
import { __resetStoreForTest, loadOffices, saveActiveOfficeId, saveOffices } from "@/lib/office/store";

const sent = vi.hoisted(() => vi.fn());
vi.mock("@/lib/office/demo", async original => {
  const real = await original<typeof import("@/lib/office/demo")>();
  return { createDemoDriver: (emit: Parameters<typeof real.createDemoDriver>[0]) => {
    const driver = real.createDemoDriver(emit, 100);
    return { ...driver, send: (...args: Parameters<typeof driver.send>) => {
      sent(args[1].provider, args[2]);
      driver.send(...args);
    } };
  } };
});

it("会話画面で Codex に替えて1回送り、案内どおり Claude に戻せる", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  Element.prototype.scrollTo ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
  localStorage.clear();
  __resetStoreForTest();
  setLocale("ja");
  const office = soloOffice("相談", "D:/work", initialAgent("claude"), "ask");
  expect(saveOffices([office])).toBe(true);
  saveActiveOfficeId(office.id);
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    query: async () => ({ held: [{ name: "unicrew.open-conversation." + office.id }] }),
    request: async (_name: string, options: unknown, run?: () => unknown) => ((run ?? options) as () => unknown)(),
  } });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const button = (selector: string) => host.querySelector<HTMLButtonElement>(`[data-chat-composer] ${selector}`)!;
  const click = (selector: string) => act(async () => {
    expect(button(selector).disabled).toBe(false);
    button(selector).click();
  });
  const lead = () => loadOffices()[0].staff.find(s => s.lead)!;
  const wait = (ms: number) => act(async () => { await new Promise(done => setTimeout(done, ms)); });
  try {
    await act(async () => root.render(<OfficeView active settings={loadSettings()} />));
    await wait(450);
    await click("[data-model-trigger]");
    await click("[data-provider-id=codex]");
    expect(button("[data-pick-model]")).toBeNull();
    expect(lead().provider).toBe("claude");
    await click("[data-switch-provider]");
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("この会話の AI を Codex に替えます。元の Claude に戻すときは、もう一度ここで Claude を選びます"));
    expect(lead().provider).toBe("codex");

    const box = host.querySelector<HTMLTextAreaElement>("[data-chat-composer] textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "こんにちは");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click('button[aria-label="送る"]');
    await wait(150);
    expect(sent).toHaveBeenCalledWith("codex", expect.stringContaining("こんにちは"));
    expect(host.textContent).toContain("このまま進めます。");
    expect(lead().provider).toBe("codex");

    await click("[data-model-trigger]");
    expect(button("[data-provider-id=claude]").textContent).toBe("Claude");
    await click("[data-provider-id=claude]");
    expect(button("[data-switch-provider]").textContent).toBe("Claude に替える（この会話でずっと）");
    await click("[data-switch-provider]");
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("この会話の AI を Claude に替えます。元の Codex に戻すときは、もう一度ここで Codex を選びます"));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(lead().provider).toBe("claude");
    expect(button("[data-model-trigger]").textContent).toContain("Claude Sonnet");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    delete (navigator as unknown as { locks?: unknown }).locks;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
