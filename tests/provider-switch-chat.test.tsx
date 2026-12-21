import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import OfficeView from "@/components/office/OfficeView";
import { setLocale } from "@/lib/i18n";
import { loadSettings } from "@/lib/storage";
import { initialAgent, soloOffice } from "@/lib/office/new-chat";
import { cliSelection } from "@/lib/office/model-options";
import { previousModel } from "@/lib/office/provider-switch";
import { __resetStoreForTest, loadOffices, saveActiveOfficeId, saveOffices } from "@/lib/office/store";

const sent = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri", async original => ({
  ...await original<typeof import("@/lib/tauri")>(),
  agentModelCatalog: async (provider: string) => provider === "claude" ? {
    version: "2.1.400", claude_details: { one_million: true },
    models: [{ id: "claude-opus-5-5", efforts: ["low", "high"] }],
  } : null,
}));
vi.mock("@/lib/office/demo", async original => {
  const real = await original<typeof import("@/lib/office/demo")>();
  return { createDemoDriver: (emit: Parameters<typeof real.createDemoDriver>[0]) => {
    const driver = real.createDemoDriver(emit, 100);
    return { ...driver, send: (...args: Parameters<typeof driver.send>) => {
      sent(args[1].provider, args[2], cliSelection(args[1]));
      driver.send(...args);
    } };
  } };
});

async function openChat() {
  sent.mockClear();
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
  const opened = [office.id];
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    query: async () => ({ held: opened.map(id => ({ name: "unicrew.open-conversation." + id })) }),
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
  const send = async (text: string) => {
    const box = host.querySelector<HTMLTextAreaElement>("[data-chat-composer] textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click('button[aria-label="送る"]');
    await wait(150);
  };
  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
    delete (navigator as unknown as { locks?: unknown }).locks;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  };
  await act(async () => root.render(<OfficeView active settings={loadSettings()} />));
  await wait(450);
  return { host, button, click, confirm, lead, send, close, openAnother: () => opened.push(office.id) };
}

it.each(["押す前", "確認中"])("同じ会話を別の窓で開いたら、切り替えを止めて理由を示す（%s）", async when => {
  const { button, click, confirm, lead, close, openAnother } = await openChat();
  try {
    await click("[data-model-trigger]");
    await click("[data-provider-id=codex]");
    if (when === "押す前") openAnother();
    else confirm.mockImplementationOnce(() => { openAnother(); return true; });
    await click("[data-switch-provider]");
    expect(confirm).toHaveBeenCalledTimes(when === "押す前" ? 0 : 1);
    expect(button("[data-model-menu] [role=alert]").textContent).toContain("この会話を開いている窓が一つか確認できませんでした");
    expect(lead().provider).toBe("claude");
  } finally {
    await close();
  }
});

it.each(["Sonnet", "Opus 5.5"])("会話画面で Codex に替えて1回送り、Claude %s に戻して同じ設定で送れる", async name => {
  const { host, button, click, confirm, lead, send, close } = await openChat();
  try {
    expect(loadOffices()[0].previousModels).toBeUndefined();
    const expected = name === "Sonnet" ? { model: "sonnet" } :
      { model: "claude-opus-5-5", effort: "high", contextWindow: "1m" };
    if (name !== "Sonnet") {
      await click("[data-model-trigger]");
      await click('[data-model-id="claude-opus-5-5"]');
      await click("[data-effort=high]");
      await act(async () => {
        const select = host.querySelector<HTMLSelectElement>("[data-model-context]")!;
        select.value = "1m";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await click("[data-pick-model]");
      expect(button("[data-model-trigger]").textContent).toContain("この1回だけ使う");
      expect(cliSelection(lead())).toEqual({ model: "sonnet" });
      await click("[data-model-trigger]");
      await click("[data-save-model]");
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(confirm.mock.calls[0][0]).not.toMatch(/予約|上限/);
      confirm.mockClear();
    }
    const trigger = button("[data-model-trigger]").textContent;
    expect(trigger).toContain("Claude " + name);
    expect(cliSelection(lead())).toEqual(expected);
    await click("[data-model-trigger]");
    await act(async () => {
      button("[role=combobox]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(button("[data-model-trigger]").textContent).toBe(trigger);
    expect(trigger).not.toContain("この1回だけ使う");
    expect(cliSelection(lead())).toEqual(expected);
    await click("[data-model-trigger]");
    await click("[data-provider-id=codex]");
    expect(button("[data-pick-model]")).toBeNull();
    expect(lead().provider).toBe("claude");
    await click("[data-switch-provider]");
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("この会話の AI を Codex に替えます。元の Claude に戻すときは、もう一度ここで Claude を選びます"));
    expect(confirm.mock.calls[0][0]).not.toContain("予約");
    expect(lead().provider).toBe("codex");
    expect(previousModel(loadOffices()[0], lead(), "claude")).toEqual(expected);

    await send("こんにちは");
    expect(sent).toHaveBeenCalledWith("codex", expect.stringContaining("こんにちは"), { model: "" });
    expect(host.textContent).toContain("このまま進めます。");
    expect(lead().provider).toBe("codex");

    await click("[data-model-trigger]");
    expect(button("[data-provider-id=claude]").textContent).toBe("Claude");
    await click("[data-provider-id=claude]");
    expect(button("[data-switch-provider]").textContent).toBe(`Claude（Claude ${name}）に替える（この会話でずっと）`);
    expect(button("[data-highlighted] [role=option]").dataset.modelId).toBe(expected.model);
    await click("[data-switch-provider]");
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("この会話の AI を Claude に替えます。あとで Codex に替えることもできます。"));
    expect(confirm.mock.calls[1][0]).not.toMatch(/元の Codex|予約/);
    expect(confirm.mock.calls[1][0]).toContain("この会話のモデルを Claude " + name);
    if (name !== "Sonnet") expect(confirm.mock.calls[1][0]).toContain("強め · 100万トークン");
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(lead().provider).toBe("claude");
    expect(button("[data-model-trigger]").textContent).toBe(trigger);
    expect(cliSelection(lead())).toEqual(expected);
    await send("戻りましたか？");
    expect(sent).toHaveBeenLastCalledWith("claude", expect.stringContaining("戻りましたか？"), expected);
  } finally {
    await close();
  }
});
