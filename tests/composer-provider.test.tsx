import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { agentStamp } from "@/lib/office/agents";
import { providerQuote } from "@/lib/office/provider-quote";
import { ComposerProvider } from "@/components/office/ComposerProvider";
import { ModelPicker, useTurnModel } from "@/components/office/ModelPicker";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { emptyRun } from "@/lib/office/engine";
import { probeForChat } from "@/lib/provider-probe";

vi.mock("@/lib/provider-probe", () => ({
  probeForChat: vi.fn(async (id: string) => id === "codex" ? "ready" : id === "goose" ? "installed" : "needs_login"),
}));
vi.mock("@/lib/tauri", async (original) => ({
  ...await original<typeof import("@/lib/tauri")>(),
  isTauri: () => true,
  agentModelCatalog: vi.fn(async () => ({ version: "1.2.3", models: [
    { id: "gpt-5.5", efforts: ["low", "xhigh"] }, { id: "sonnet", efforts: [] },
  ] })),
}));

it("導入済みと接続済みだけを表示し、Claude の認証方式にかかわらず Codex のモデルを選べる", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
  Element.prototype.scrollIntoView = () => {};
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const change = vi.fn(async () => {});
  const pick = vi.fn();
  const office = buildOffice({ name: "相談", workspace: "D:/work", template: OFFICE_TEMPLATES[0], now: 1, provider: "codex" });
  const staff = office.staff.find((s) => s.lead)!;
  const run = emptyRun(office);
  function Picker() {
    const control = useTurnModel(office, run, { authMode: "apikey", showActivity: true }, staff, null);
    return <><ComposerProvider value={staff.provider} change={change} quote="引用したい返答" />
      {control.enabled && control.choice && <ModelPicker office={office} staff={staff} normal={control.normal}
        value={control.value} catalog={control.catalog} once={{ picked: null, setPicked: pick }} />}</>;
  }
  const click = (selector: string) => act(async () => box.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    await act(async () => root.render(<Picker />));
    expect(probeForChat).not.toHaveBeenCalled();
    await click("[data-provider-trigger]");
    expect([...box.querySelectorAll<HTMLElement>("[data-provider-id]")].map((e) => e.dataset.providerId).sort()).toEqual(["codex", "goose"]);
    await click("[data-provider-id=goose]");
    expect(change).toHaveBeenCalledWith("goose");
    await click("[data-provider-trigger]");
    await click("[data-provider-quote]");
    await click("[data-provider-id=goose]");
    expect(change).toHaveBeenLastCalledWith("goose", "引用したい返答");
    await click("[data-provider-trigger]");
    expect(box.querySelector<HTMLInputElement>("[data-provider-quote]")!.checked).toBe(false);
    await click("[data-provider-id=goose]");
    expect(change).toHaveBeenLastCalledWith("goose");
    await click("[data-model-trigger]");
    expect(box.querySelector("[data-model-id=sonnet]")).toBeNull();
    await click('[data-model-id="gpt-5.5"]');
    await click("[data-pick-model]");
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({ model: "gpt-5.5" }));
  } finally {
    await act(async () => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});

it("主会話と個別で最後の返答だけを引用でき、取り込み・停止・別のAI・途中報告を除く", () => {
  const office = buildOffice({ name: "相談", workspace: "D:/work", template: OFFICE_TEMPLATES[0], now: 1 });
  const lead = office.staff.find(s => s.lead)!;
  const member = office.staff.find(s => !s.lead)!;
  const run = emptyRun(office);
  const reply = { id: "a", at: 2, agent: agentStamp(office, lead), text: "本文", staffId: lead.id, kind: "lead" as const };
  run.log = [reply];
  run.threads = { [member.id]: [{ role: "out", id: "b", at: 2, agent: agentStamp(office, member), text: "個別の返事" }] };
  expect(providerQuote(office, run, lead)).toBe("本文");
  expect(providerQuote(office, run, member)).toBe("個別の返事");
  expect(providerQuote(office, { ...run, busy: true }, member)).toBeUndefined();
  expect(providerQuote(office, { ...run, importedChat: {} as never }, lead)).toBeUndefined();
  for (const altered of [{ stopped: true as const }, { workOnly: true }, { agent: undefined },
    { staffId: member.id }, { publication: { form: "progress" as const } }, { text: "途中…" },
    { text: "隠れた\u202e文字" }, { text: "長".repeat(4001) }, { text: "行\n".repeat(1500) }]) {
    expect(providerQuote(office, { ...run, log: [reply, { ...reply, ...altered }] }, lead)).toBeUndefined();
  }
});
