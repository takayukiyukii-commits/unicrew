import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { ProviderModelPicker } from "@/components/office/ProviderModelPicker";
import { useTurnModel } from "@/components/office/ModelPicker";
import { askUser } from "@/lib/ask-user";
import { setLocale } from "@/lib/i18n";
import { probeForChat } from "@/lib/provider-probe";
import { updateSettings } from "@/lib/settings-store";
import { forgetWslCatalogs } from "@/lib/office/wsl-catalog";
import { forgetOpenCodeListings } from "@/components/office/usePickerCatalogs";
import { agentConnectedModels, agentModelCatalog, agentNamedModels, cliProfiles, namedModelLevels, ollamaLocalModels, opencodeModelIsSet, type CliEntry } from "@/lib/tauri";
import { handleComposerKey } from "@/lib/office/composer-shortcut";
import { modelKey } from "@/lib/office/composer-drafts";
import { agentTitle } from "@/lib/office/agents";
import { emptyRun } from "@/lib/office/engine";
import { modelPrefsKey } from "@/lib/office/model-preferences";
import { cliSelection, setStaffChoice, staffChoice, type ModelChoice } from "@/lib/office/model-options";
import { previousModel, providerChangeText, switchProvider, type ProviderSelection } from "@/lib/office/provider-switch";
import { officeT } from "@/lib/office/i18n";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import type { Limit } from "@/lib/office/usage";
import { SELECTABLE_PROVIDERS, type AppSettings, type Provider } from "@/lib/types";

vi.mock("@/lib/ask-user", () => ({ askUser: vi.fn(async () => true) }));
vi.mock("@/lib/provider-probe", () => ({
  probeForChat: vi.fn(async (id: string) => ["claude", "codex"].includes(id) ? "ready" : id === "pi" ? "installed" : "needs_login"),
}));
const tauriClipboard = vi.hoisted(() => ({ writeText: vi.fn(async (_text: string) => undefined) }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => tauriClipboard);
vi.mock("@/lib/tauri", async original => ({
  ...await original<typeof import("@/lib/tauri")>(), isTauri: () => true,
  cliProfiles: vi.fn(async () => []),
  agentModelCatalog: vi.fn(async (provider: string) => ({
    version: "2.1.400", claude_details: { one_million: true, ultrathink: true },
    models: provider === "codex" ? [{ id: "gpt-5.5", efforts: ["low", "high"] }, { id: "gpt-5.4", efforts: ["medium"] }] :
      [{ id: "claude-opus-5-5", efforts: ["low", "medium", "high"] }],
  })),
  agentConnectedModels: vi.fn(async () => ({ version: "2.1.400", models: [{ id: "live:fable", efforts: ["high"] }] })),
  agentNamedModels: vi.fn(async () => ["team/one", "team/two"]),
  namedModelLevels: vi.fn(async () => ["low", "high"]),
  ollamaLocalModels: vi.fn(async () => null),
  opencodeModelIsSet: vi.fn(async () => false),
}));

const settings: AppSettings = { authMode: "subscription", showActivity: true, effortDisplay: "bars" };
const initial = buildOffice({ name: "相談", workspace: "D:/work", template: OFFICE_TEMPLATES[0], now: 1 });
const pick = vi.fn();
const keep = vi.fn(async (_model: ModelChoice) => true);
const change = vi.fn(async (_provider: Provider, _quote?: string, _history?: string, _entry?: CliEntry, _selection?: ProviderSelection, _previousName?: string) => true);
const history = vi.fn(() => "引き継ぎの下書き");
const prepareAi = vi.fn();
let root: Root;
let box: HTMLDivElement;
const find = (selector: string) => box.querySelector<HTMLButtonElement>(selector)!;
const click = (selector: string) => act(async () => find(selector).click());
const open = async () => { await click("[data-model-trigger]"); };
const confirmSwitch = () => click("[data-switch-provider]");
const key = (key: string, init?: KeyboardEventInit) => act(async () => {
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
});
const input = (value: string, selector = "[role=combobox]") => act(async () => {
  const el = box.querySelector<HTMLInputElement>(selector)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});

function Composer({ disabled = false, personal = false, authMode = "subscription", start = initial, limit }: {
  disabled?: boolean; personal?: boolean; authMode?: AppSettings["authMode"]; start?: typeof initial; limit?: Limit;
}) {
  const [office, setOffice] = useState(start);
  const [picked, setPicked] = useState<ModelChoice | null>(null);
  const staff = office.staff.find(s => !!s.lead !== personal)!;
  const config: AppSettings = { ...settings, authMode, limitFallbackModel: limit ? "haiku" : undefined };
  const run = emptyRun(office);
  if (limit) run.limits = [limit];
  const control = useTurnModel(office, run, config, staff, picked);
  return <div data-chat-composer="">
    <ProviderModelPicker office={office} staff={staff} settings={config} control={control} disabled={disabled}
      once={{ picked, setPicked: value => { pick(value); setPicked(value); }, onKeepModel: keep }}
      quote="前の回答" history={history} onPrepareAi={prepareAi}
      change={async (...args) => {
        if (!await change(...args)) return false;
        const [provider, , , entry, selection] = args;
        const result = switchProvider(office, staff, provider, entry?.id, config, selection)!;
        const next = result.next.staff.find(s => s.id === staff.id)!;
        expect(result.key).toBe(modelKey(result.next, next));
        setOffice(result.next);
        setPicked(result.picked);
        return true;
      }} />
    <output>{JSON.stringify({ provider: staff.provider, normal: staffChoice(staff), picked })}</output>
  </div>;
}

beforeEach(async () => {
  vi.clearAllMocks();
  setLocale("ja");
  vi.mocked(cliProfiles).mockResolvedValue([]);
  vi.mocked(ollamaLocalModels).mockReset().mockResolvedValue(null);
  vi.mocked(opencodeModelIsSet).mockReset().mockResolvedValue(false);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
  Element.prototype.scrollIntoView = () => {};
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  await act(async () => root.render(<Composer />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  localStorage.removeItem(modelPrefsKey + "claude");
  localStorage.removeItem(modelPrefsKey + "pi");
  localStorage.removeItem("unicrew.settings.v2");
  forgetWslCatalogs();
  forgetOpenCodeListings();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("入口は1つ。開くと左にお気に入りと AI、右にモデルが並び、未準備の AI は選べない", async () => {
  expect(box.querySelectorAll("[aria-haspopup=dialog]")).toHaveLength(1);
  expect(probeForChat).not.toHaveBeenCalled();
  await open();
  expect(find("[role=toolbar] button").getAttribute("aria-label")).toBe("お気に入り");
  expect(find("[data-provider-id=claude]").getAttribute("aria-pressed")).toBe("true");
  expect(find("[data-provider-id=gemini]").disabled).toBe(true);
  expect(find("[data-provider-id=pi]").disabled).toBe(false);
  expect(find("[role=listbox] [data-model-id=opus]")).toBeTruthy();
  expect(find("[data-history-select]")).toBeNull();
  expect(find("[data-provider-quote]")).toBeNull();
  expect(find("[data-model-id=sonnet]").getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(find("[role=combobox]"));
  await click("[data-provider-id=codex]");
  expect(change).not.toHaveBeenCalled();
  expect(find("[data-model-id=opus]")).toBeNull();
  expect(find('[role=option][aria-selected="true"]')).toBeNull();
  expect(find("[data-model-picker-effort] h3").textContent).toContain("Codex");
  expect(find("[data-history-select]").parentElement!.textContent).toBe("Codex に、これまでの会話の要点を渡す（渡す前に中身を見せます）");
  expect(find("[data-pick-model], [data-save-model], [data-reset-model]")).toBeNull();
  expect(find("[data-switch-provider]").textContent).toBe("Codex に替える（この会話でずっと）");
  await click('[data-model-id="gpt-5.5"]');
  expect(document.activeElement).toBe(find("[data-effort=default]"));
  await click("[data-effort=high]");
  expect(change).not.toHaveBeenCalled();
  expect(find('[role=option][aria-selected="true"]')).toBeNull();
  await confirmSwitch();
  expect(change).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenCalledWith("codex", undefined, undefined, undefined, { choice: { model: "gpt-5.5", effort: "high" }, keep: true });
  expect(JSON.parse(find("output").textContent!)).toEqual({ provider: "codex", normal: { model: "gpt-5.5", effort: "high" }, picked: null });
  expect(find("[data-effort-bars]")).toBeTruthy();
});

it("個別の会話でも引き継ぎを確認してからモデルを渡す。断った場合はどちらも変えない", async () => {
  await act(async () => root.render(<Composer personal />));
  await open();
  await click("[data-provider-id=codex]");
  await click("[data-history-select]");
  await click('[data-model-id="gpt-5.4"]');
  expect(find("[data-history-review]")).toBeNull();
  await confirmSwitch();
  expect(change).not.toHaveBeenCalled();
  expect(find("[data-history-review]").textContent).toContain("引き継ぎの下書き");
  change.mockResolvedValueOnce(false);
  await click("[data-history-add]");
  expect(change).toHaveBeenCalledWith("codex", undefined, "引き継ぎの下書き", undefined, { choice: { model: "gpt-5.4" }, keep: true });
  expect(JSON.parse(find("output").textContent!)).toMatchObject({ provider: "claude", picked: null });
  await click("[data-history-add]");
  expect(JSON.parse(find("output").textContent!)).toMatchObject({ provider: "codex", normal: { model: "gpt-5.4" }, picked: null });
});

it("同じ AI では切り替えず、今回だけの指定、戻す、確認して保存ができる", async () => {
  await open();
  await click("[data-model-id=haiku]");
  expect(pick).not.toHaveBeenCalled();
  await click("[data-pick-model]");
  expect(pick).toHaveBeenCalledTimes(1);
  expect(pick).toHaveBeenCalledWith({ model: "haiku" });
  expect(find("[data-model-trigger]").textContent).toContain("この1回だけ使う");
  await open();
  expect(find("[data-reset-model]").textContent).toBe("「この1回だけ使う」をやめる");
  await click("[data-reset-model]");
  expect(pick).toHaveBeenLastCalledWith(null);
  await open();
  await click("[data-model-id=opus]");
  vi.mocked(askUser).mockResolvedValueOnce(false);
  await click("[data-save-model]");
  expect(keep).not.toHaveBeenCalled();
  expect(JSON.parse(find("output").textContent!).picked).toBeNull();
  await click("[data-save-model]");
  expect(askUser).toHaveBeenCalledTimes(2);
  expect(keep).toHaveBeenCalledTimes(1);
  expect(keep).toHaveBeenCalledWith({ model: "opus" });
  expect(change).not.toHaveBeenCalled();
});

it.each(["×", "Esc", "外側"])("%s で閉じたら、指定なしでも指定済みでも次の送信は開く前のまま", async method => {
  for (const previous of [null, { model: "haiku" }]) {
    if (previous) {
      await open();
      await click("[data-model-id=haiku]");
      await click("[data-pick-model]");
    }
    pick.mockClear();
    const before = find("[data-model-trigger]").textContent;
    await open();
    await click('[data-model-id="claude-opus-5-5"]');
    await click("[data-effort=high]");
    expect(find('[role=option][aria-selected="true"]').dataset.modelId).toBe(previous?.model ?? "sonnet");
    expect(find("[data-model-trigger]").textContent).toBe(before);
    expect(find("[data-model-cancel]").getAttribute("aria-label")).toBe("取り消す");
    if (method === "×") await click("[data-model-cancel]");
    else if (method === "Esc") await key("Escape");
    else await act(async () => {
      const dialog = find("dialog");
      vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 20, 554, 400));
      dialog.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 5, clientY: 5 }));
    });
    expect(find("dialog").hasAttribute("open")).toBe(false);
    expect(document.activeElement).toBe(find("[data-model-trigger]"));
    expect(find("[data-model-trigger]").textContent).toBe(before);
    expect(JSON.parse(find("output").textContent!)).toEqual({ provider: "claude", normal: { model: "sonnet" }, picked: previous });
    expect(pick).not.toHaveBeenCalled();
    expect(keep).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  }
});

it.each(["needs_login", "unknown", "確認中", "失敗"] as const)("接続の確認が %s でも、いまの Codex でモデルと強さを選べる", async status => { // plainwords-ok
  await open();
  await click("[data-provider-id=codex]");
  await confirmSwitch();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await vi.mocked(probeForChat).withImplementation(async id => {
    if (id !== "codex") return "needs_login";
    if (status === "確認中") return new Promise<never>(() => {});
    if (status === "失敗") throw Error("offline"); // plainwords-ok
    return status;
  }, open);
  expect(find("[data-provider-id=codex]").disabled).toBe(false);
  expect(find("[data-provider-id=claude]").disabled).toBe(true);
  await click('[data-model-id="gpt-5.5"]');
  await click("[data-effort=high]");
  expect(pick).not.toHaveBeenCalled();
  await click("[data-pick-model]");
  expect(pick).toHaveBeenCalledWith({ model: "gpt-5.5", effort: "high" });
});

it("すべての AI の一覧、見出し、変更ボタンをほかの画面と同じ名前にする", async () => {
  await vi.mocked(probeForChat).withImplementation(async () => "ready" as const, open);
  for (const id of SELECTABLE_PROVIDERS) {
    const button = find(`[data-provider-id="${id}"]`);
    expect(button.getAttribute("aria-label")).toBe(agentTitle(id));
    expect(button.textContent).toBe(agentTitle(id));
    expect(button.querySelector("[data-agent-icon],svg")).toBeTruthy();
    await act(async () => button.click());
    expect(find("[data-picker-heading]").textContent).toBe(agentTitle(id));
    expect(find("[data-model-picker-effort] h3").textContent).toContain(agentTitle(id));
    if (id !== "claude") {
      expect(find("[data-switch-provider]").textContent).toContain(agentTitle(id));
      expect(find("[data-pick-model]")).toBeNull();
      if (id !== "codex") expect(find("[role=option] .truncate").textContent).toContain(agentTitle(id));
    }
  }
});

it("別の AI への変更を断ったら、前の一時指定を保ち、変更を確定したときだけ外す", async () => {
  await open();
  await click("[data-model-id=haiku]");
  await click("[data-pick-model]");
  await open();
  await click("[data-provider-id=codex]");
  expect(find("[data-reset-model], [data-pick-model], [data-save-model]")).toBeNull();
  change.mockResolvedValueOnce(false);
  await confirmSwitch();
  expect(JSON.parse(find("output").textContent!)).toMatchObject({ provider: "claude", picked: { model: "haiku" } });
  await confirmSwitch();
  expect(JSON.parse(find("output").textContent!)).toMatchObject({ provider: "codex", picked: null });
});

it("AI を選び直したら引き継ぎの指定を外し、別の相手に送らない", async () => {
  await open();
  await click("[data-provider-id=codex]");
  await click("[data-history-select]");
  await click("[data-provider-id=claude]");
  expect(find("[data-history-select]")).toBeNull();
  await click("[data-provider-id=pi]");
  expect(box.querySelector<HTMLInputElement>("[data-history-select]")!.checked).toBe(false);
  await confirmSwitch();
  expect(history).not.toHaveBeenCalled();
  expect(change).toHaveBeenCalledWith("pi", undefined, undefined, undefined, expect.anything());
});

it("普段は説明を省き、番号つきの検索で見つからないときだけ知らせ、設定を開ける", async () => {
  vi.mocked(agentModelCatalog).mockResolvedValueOnce(null);
  await open();
  expect(find("[data-fetch-models]").textContent).toBe("モデルの一覧を新しくする（質問は送りません）");
  expect(find("dialog").textContent).not.toMatch(/端末内の候補|番号つき|版を指定|もう一度読む|ほかの AI は設定/);
  expect(find("[data-model-picker-effort] > div:last-child").textContent).toBe("このモデルでは、どれだけ考えるかは AI が決めます。");
  await input("missing");
  expect(find("dialog").textContent).not.toContain("番号つき");
  await input("opus 99");
  expect(find("dialog").textContent).toContain("番号つきのモデルは見つかりませんでした");
  expect(find("[data-picker-settings]").textContent).toBe("使いたい AI が無いときは設定を開く");
  await click("[data-picker-settings]");
  expect(prepareAi).toHaveBeenCalledOnce();
  expect(find("dialog").hasAttribute("open")).toBe(false);
});

it("開いた直後は使用中の行を強調し、Enter で今回だけの指定を増やさない", async () => {
  localStorage.setItem(modelPrefsKey + "claude", JSON.stringify({ hidden: [], favorites: ["opus"], order: [] }));
  for (const previous of [null, { model: "haiku" }]) {
    if (previous) {
      await open();
      await click("[data-model-id=haiku]");
      await click("[data-pick-model]");
    }
    const before = find("[data-model-trigger]").textContent;
    pick.mockClear();
    await open();
    const checked = find('[role=option][aria-selected="true"]');
    expect(checked.dataset.modelId).toBe(previous?.model ?? "sonnet");
    expect(find("[role=combobox]").getAttribute("aria-activedescendant")).toBe(checked.id);
    await key("Enter");
    expect(find("dialog").hasAttribute("open")).toBe(false);
    expect(find("[data-model-trigger]").textContent).toBe(before);
    expect(JSON.parse(find("output").textContent!)).toEqual({ provider: "claude", normal: { model: "sonnet" }, picked: previous });
    expect(pick).not.toHaveBeenCalled();
    expect(keep).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
  }
});

it.each(["ボタン", "Enter"])("上限時の Haiku を%sで今回だけ選ぶと、上限が解けても指定が残る", async route => {
  const at = Date.now();
  const now = vi.spyOn(Date, "now").mockReturnValue(at);
  const limit: Limit = { source: "claude", window: "five_hour", utilization: 1, at, resetsAt: at + 60_000 };
  const render = () => act(async () => root.render(<Composer limit={limit} />));
  await render();
  expect(find("[data-model-trigger]").textContent).toContain("上限時の代替");
  await open();
  expect(find("[data-highlighted] [role=option]").dataset.modelId).toBe("haiku");
  if (route === "Enter") await key("Enter");
  else await click("[data-pick-model]");
  expect(find("dialog").hasAttribute("open")).toBe(false);
  now.mockReturnValue(limit.resetsAt);
  await render();
  expect(JSON.parse(find("output").textContent!)).toEqual({ provider: "claude", normal: { model: "sonnet" }, picked: { model: "haiku" } });
  expect(find("[data-model-trigger]").textContent).toContain("Claude Haiku");
  expect(find("[data-model-trigger]").textContent).toContain("この1回だけ使う");
  await open();
  await key("Enter");
  expect(find("dialog").hasAttribute("open")).toBe(false);
  expect(pick.mock.calls).toEqual([[{ model: "haiku" }]]);
  expect(keep).not.toHaveBeenCalled();
});

it.each(["ボタン", "Enter"])("上限時に元の Sonnet を%sで今回だけ選ぶと、代わりの Haiku ではなく Sonnet を記録する", async route => {
  const at = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(at);
  const limit: Limit = { source: "claude", window: "five_hour", utilization: 1, at, resetsAt: at + 60_000 };
  await act(async () => root.render(<Composer limit={limit} />));
  await open();
  if (route === "Enter") {
    await input("sonnet");
    expect(find("[data-highlighted] [role=option]").dataset.modelId).toBe("sonnet");
    await key("Enter");
  } else {
    await click("[data-model-id=sonnet]");
    await click("[data-pick-model]");
  }
  expect(find("dialog").hasAttribute("open")).toBe(false);
  expect(pick.mock.calls).toEqual([[{ model: "sonnet" }]]);
  expect(JSON.parse(find("output").textContent!)).toEqual({ provider: "claude", normal: { model: "sonnet" }, picked: { model: "sonnet" } });
  expect(keep).not.toHaveBeenCalled();
});

it("上限が解けたあとの Sonnet で Enter を押しても一時指定は作らない", async () => {
  const resetsAt = Date.now();
  const limit: Limit = { window: "five_hour", utilization: 1, at: resetsAt - 60_000, resetsAt };
  await act(async () => root.render(<Composer limit={limit} />));
  await open();
  expect(find("[data-highlighted] [role=option]").dataset.modelId).toBe("sonnet");
  await key("Enter");
  expect(find("dialog").hasAttribute("open")).toBe(false);
  expect(pick).not.toHaveBeenCalled();
  expect(keep).not.toHaveBeenCalled();
});

it("右矢印は開いた直後も検索後も強さの欄に移るだけ。行を選んでから強さを Enter で確定する", async () => {
  await open();
  await key("ArrowRight");
  expect(document.activeElement).toBe(find("[data-model-picker-effort]"));
  expect(find("[data-model-picker-effort] p").textContent).toContain("Claude Sonnet");
  expect(find("[data-save-model]").disabled).toBe(true);
  await key("ArrowLeft");
  await input("opus 5.5");
  await key("ArrowRight");
  expect(find("[data-model-picker-effort] p").textContent).toContain("Claude Sonnet");
  expect(find("[data-save-model]").disabled).toBe(true);
  await key("ArrowLeft");
  await click('[data-model-id="claude-opus-5-5"]');
  expect(document.activeElement).toBe(find("[data-effort=default]"));
  await key("ArrowDown");
  expect(document.activeElement).toBe(find("[data-effort=low]"));
  expect(pick).not.toHaveBeenCalled();
  await key("Enter");
  expect(pick).toHaveBeenCalledWith({ model: "claude-opus-5-5", effort: "low" });
  expect(find("dialog").hasAttribute("open")).toBe(false);
});

const opus = { model: "claude-opus-5-5", effort: "high", contextWindow: "1m" } as const;
function withLeadChoice(choice: ModelChoice) {
  return { ...initial, staff: initial.staff.map(s => s.lead ? setStaffChoice(s, choice) : s) };
}

it.each(["Enter", "行を押してから Enter"])("別の AI から使用中の行を探して%sでも、使えない詳細を外した一時指定を作らない", async route => {
  await vi.mocked(agentModelCatalog).withImplementation(async () => ({
    version: "2.1.400", claude_details: { one_million: false }, models: [{ id: opus.model, efforts: ["high"] }],
  }), async () => {
    await act(async () => root.render(<Composer key="unavailable" start={withLeadChoice(opus)} />));
    await open();
    await click("[data-provider-id=codex]");
    await input("opus 5.5");
    const checked = '[role=option][aria-selected="true"]';
    expect(find(checked).dataset.modelId).toBe(opus.model);
    if (route !== "Enter") {
      await click(checked);
      expect(find("[data-pick-model]").disabled).toBe(true);
      find("[role=combobox]").focus();
    }
    await key("Enter");
    expect(find("dialog").hasAttribute("open")).toBe(false);
    expect(JSON.parse(find("output").textContent!)).toEqual({ provider: "claude", normal: opus, picked: null });
    expect(pick).not.toHaveBeenCalled();
    expect(keep).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
    expect(askUser).not.toHaveBeenCalled();
  });
});

it.each(["Enter", "ボタン"])("強さを変えて検索し直したら使用中の行より下書きを優先し、%sでその強さを次の1回に使う", async route => {
  await open();
  await input("opus 5.5");
  await click('[data-model-id="claude-opus-5-5"]');
  await click("[data-effort=low]");
  await key("ArrowLeft");
  await input("claude");
  expect(find('[aria-selected="true"]').dataset.modelId).toBe("sonnet");
  expect(find("[data-highlighted] [role=option]").dataset.modelId).toBe(opus.model);
  if (route === "Enter") await key("Enter");
  else await click("[data-pick-model]");
  expect(pick.mock.calls).toEqual([[{ model: opus.model, effort: "low" }]]);
  expect(keep).not.toHaveBeenCalled();
  expect(askUser).not.toHaveBeenCalled();
  expect(find("dialog").hasAttribute("open")).toBe(false);
});

it.each(["Enter", "ボタン"])("下書きに変更がなければ%sで閉じるだけで、一時指定を作らない", async route => {
  await act(async () => root.render(<Composer key="same" start={withLeadChoice(opus)} />));
  await open();
  if (route === "Enter") await key("Enter");
  else await click("[data-pick-model]");
  expect(find("dialog").hasAttribute("open")).toBe(false);
  expect(pick).not.toHaveBeenCalled();
  expect(keep).not.toHaveBeenCalled();
  expect(change).not.toHaveBeenCalled();
});

it("強さを変えずに検索欄で Enter なら閉じ、変えてから戻って Enter ならその強さを使う", async () => {
  await act(async () => root.render(<Composer key="opus" start={withLeadChoice(opus)} />));
  await open();
  await key("Enter");
  expect(find("dialog").hasAttribute("open")).toBe(false);
  expect(pick).not.toHaveBeenCalled();
  expect(JSON.parse(find("output").textContent!)).toMatchObject({ normal: opus, picked: null });

  await open();
  await click("[data-effort=low]");
  await key("ArrowLeft");
  expect(document.activeElement).toBe(find("[role=combobox]"));
  await key("Enter");
  expect(find("dialog").hasAttribute("open")).toBe(false);
  expect(pick.mock.calls).toEqual([[{ ...opus, effort: "low" }]]);
  expect(keep).not.toHaveBeenCalled();
});

it("一覧が読めず使用中の行がなければ Enter では決めず、下キーで先頭から選べる", async () => {
  await vi.mocked(agentModelCatalog).withImplementation(async () => null, async () => {
    await act(async () => root.render(<Composer key="missing" start={withLeadChoice(opus)} />));
    await open();
    expect(find("[data-highlighted]")).toBeNull();
    expect(find("[role=combobox]").hasAttribute("aria-activedescendant")).toBe(false);
    await key("Enter");
    expect(find("dialog").hasAttribute("open")).toBe(true);
    expect(pick).not.toHaveBeenCalled();
    expect(JSON.parse(find("output").textContent!)).toMatchObject({ normal: opus, picked: null });
    await key("ArrowDown");
    expect(find("[data-highlighted] [role=option]")).toBe(find("[role=option]"));
    await key("Enter");
    expect(pick.mock.calls).toEqual([[{ model: "opus" }]]);
  });
});

it("使用中の行がないときは上キーで末尾に移り、検索すると先頭の結果を Enter で選べる", async () => {
  await vi.mocked(agentModelCatalog).withImplementation(async () => null, async () => {
    await act(async () => root.render(<Composer key="missing" start={withLeadChoice(opus)} />));
    await open();
    await key("ArrowUp");
    expect(find("[data-highlighted] [role=option]")).toBe(find("[data-model-id=haiku]"));
    await input("sonnet");
    await key("Enter");
    expect(pick.mock.calls).toEqual([[{ model: "sonnet" }]]);
  });
});

it.each(["検索", "お気に入り"])("Codex から%sで Claude Opus に戻すと強さと文脈の長さも戻る", async route => {
  await act(async () => root.render(<Composer key="opus" start={withLeadChoice(opus)} />));
  await open();
  if (route === "お気に入り") await click('[data-model-star="claude-opus-5-5"]');
  await click("[data-provider-id=codex]");
  await confirmSwitch();
  expect(JSON.parse(find("output").textContent!).provider).toBe("codex");
  await open();
  if (route === "検索") {
    await input("opus 5.5");
    await key("Enter");
  } else {
    await click("[role=toolbar] button");
    await click('[data-model-id="claude-opus-5-5"]');
    expect(find("[data-effort=high]").getAttribute("aria-checked")).toBe("true");
    expect(box.querySelector<HTMLSelectElement>("[data-model-context]")!.value).toBe("1m");
    expect(change).toHaveBeenCalledTimes(1);
    await confirmSwitch();
  }
  expect(JSON.parse(find("output").textContent!)).toEqual({ provider: "claude", normal: opus, picked: null });
});

it("検索で前と違うモデルを選んだら前の強さや文脈の長さを引き継がない", async () => {
  await act(async () => root.render(<Composer key="opus" start={withLeadChoice(opus)} />));
  await open();
  await click("[data-provider-id=codex]");
  await confirmSwitch();
  await open();
  await input("haiku");
  await key("Enter");
  expect(JSON.parse(find("output").textContent!)).toEqual({ provider: "claude", normal: { model: "haiku" }, picked: null });
});

it("検索で追加モデルの Thinking オフも復元し、Thinking だけ変えた場合も Enter で決める", async () => {
  const choice = { model: "custom:claude-opus-5", contextWindow: "200k", thinking: false } as const;
  localStorage.setItem(modelPrefsKey + "claude", JSON.stringify({ extra: choice.model, hidden: [], favorites: [], order: [] }));
  const start = withLeadChoice(choice);
  const changed = switchProvider(start, start.staff.find(s => s.lead)!, "codex", undefined, settings)!.next;
  await vi.mocked(agentModelCatalog).withImplementation(async () => ({
    version: "2.1.400", claude_details: { one_million: true, thinking: true }, models: [{ id: "claude-opus-5", efforts: [] }],
  }), async () => {
    await act(async () => root.render(<Composer key="thinking" start={changed} />));
    await open();
    await input("claude-opus-5");
    await key("Enter");
    expect(JSON.parse(find("output").textContent!).normal).toEqual(choice);
    await open();
    await act(async () => {
      const select = box.querySelector<HTMLSelectElement>("[data-model-thinking]")!;
      select.value = "true";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    find("[role=combobox]").focus();
    await key("Enter");
    expect(pick).toHaveBeenCalledWith({ ...choice, thinking: true });
  });
});

it("強さを別に読み込む AI も、お気に入りから戻したら前の指定を使う", async () => {
  const choice = { model: "pi:team/one", effort: "high" } as const;
  localStorage.setItem(modelPrefsKey + "pi", JSON.stringify({ hidden: [], favorites: [choice.model], order: [] }));
  const first = switchProvider(initial, initial.staff.find(s => s.lead)!, "pi", undefined, settings, { choice, keep: true })!.next;
  const changed = switchProvider(first, first.staff.find(s => s.lead)!, "codex", undefined, settings)!.next;
  await act(async () => root.render(<Composer key="named" start={changed} />));
  await open();
  await click("[role=toolbar] button");
  await key("ArrowDown");
  await key("Enter");
  expect(JSON.parse(find("output").textContent!)).toEqual({ provider: "pi", normal: choice, picked: null });
  expect(namedModelLevels).not.toHaveBeenCalled();
});

it("強さを指定済みなら右矢印でその段に移り、下書きも送信の指定も変えない", async () => {
  await act(async () => root.render(<Composer key="opus" start={withLeadChoice(opus)} />));
  await open();
  await key("ArrowRight");
  expect(document.activeElement).toBe(find("[data-effort=high]"));
  expect(box.querySelector<HTMLSelectElement>("[data-model-context]")!.value).toBe("1m");
  expect(find("[data-save-model]").disabled).toBe(true);
  await key("Escape");
  expect(JSON.parse(find("output").textContent!)).toMatchObject({ normal: opus, picked: null });
});

it("文脈の長さが使えないときは、無効な確定ボタンと同じく強さの Enter でも確定しない", async () => {
  await vi.mocked(agentModelCatalog).withImplementation(async () => ({
    version: "2.1.330", claude_details: null, models: [{ id: opus.model, efforts: ["low", "high"] }],
  }), async () => {
    await act(async () => root.render(<Composer key="old" start={withLeadChoice(opus)} />));
    await open();
    expect(find("[data-save-model]").disabled).toBe(true);
    expect(find("[data-pick-model]").disabled).toBe(true);
    find("[data-effort=low]").focus();
    await key("Enter");
    expect(find("dialog").hasAttribute("open")).toBe(true);
    expect(find("[data-effort=high]").getAttribute("aria-checked")).toBe("true");
    expect(pick).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
    expect(keep).not.toHaveBeenCalled();
    expect(askUser).not.toHaveBeenCalled();
  });
});

it("別の AI の一覧を読み直して下書きの強さが無効になったときも、Enter で切り替えない", async () => {
  await open();
  await click("[data-provider-id=codex]");
  await click('[data-model-id="gpt-5.5"]');
  await click("[data-effort=high]");
  vi.mocked(agentConnectedModels).mockResolvedValueOnce({ version: "1.0.0", models: [{ id: "gpt-5.5", efforts: ["low"] }] });
  await click("[data-fetch-models]");
  expect(find("[data-switch-provider]").disabled).toBe(true);
  find("[data-effort=low]").focus();
  await key("Enter");
  // 1回目の Enter は使える強さを下書きに入れるだけで、切り替えない。
  expect(change).not.toHaveBeenCalled();
  expect(find("[data-effort=low]").getAttribute("aria-checked")).toBe("true");
  expect(find("[data-switch-provider]").disabled).toBe(false);
  await confirmSwitch();
  expect(change).toHaveBeenCalledOnce();
  expect(change.mock.calls[0][4]).toEqual({ choice: { model: "gpt-5.5", effort: "low" }, keep: true });
});

it.each([
  { reason: "一覧にない", models: [] },
  { reason: "強さが使えない", models: [{ id: opus.model, efforts: ["low"] }] },
  { reason: "文脈の長さが使えない", models: [{ id: opus.model, efforts: ["high"] }] },
])("前のモデルが $reason 場合は、戻す前に既定の Sonnet を表示して確定する", async ({ models }) => {
  await act(async () => root.render(<Composer key="opus" start={withLeadChoice(opus)} />));
  await open();
  await click("[data-provider-id=codex]");
  expect(find("[data-highlighted] [role=option]").dataset.modelId).toBe("codex-default");
  await confirmSwitch();
  await open();
  vi.mocked(agentModelCatalog).mockResolvedValueOnce({ version: "2.1.400", claude_details: { one_million: false }, models });
  await click("[data-provider-id=claude]");
  expect(find("[data-highlighted] [role=option]").dataset.modelId).toBe("sonnet");
  expect(find('[aria-selected="true"]')).toBeNull();
  expect(find("[data-switch-provider]").textContent).toBe("Claude（Claude Sonnet）に替える（この会話でずっと）");
  await confirmSwitch();
  expect(JSON.parse(find("output").textContent!)).toMatchObject({ normal: { model: "sonnet" }, picked: null });
});

it("一覧を待つ間は前のモデルを確定せず、自分で別の行を選ぶと後から届いた結果で戻さない", async () => {
  await act(async () => root.render(<Composer key="opus" start={withLeadChoice(opus)} />));
  await open();
  await click("[data-provider-id=codex]");
  await confirmSwitch();
  await open();
  let finish!: (value: unknown) => void;
  vi.mocked(agentModelCatalog).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await click("[data-provider-id=claude]");
  expect(find("[data-switch-provider]").disabled).toBe(true);
  await key("Enter");
  expect(change).toHaveBeenCalledTimes(1);
  await click("[data-model-id=haiku]");
  await act(async () => finish({ version: "2.1.400", models: [] }));
  expect(find("[data-switch-provider]").textContent).toContain("Claude Haiku");
  await confirmSwitch();
  expect(JSON.parse(find("output").textContent!).normal).toEqual({ model: "haiku" });
});

it("ショートカット、左右で AI と行き来、検索、上下、変換中の Enter、決定、Esc で元のボタンへ", async () => {
  const trigger = find("[data-model-trigger]");
  vi.spyOn(trigger, "getClientRects").mockReturnValue(Object.assign([new DOMRect()], { item: () => null }));
  await act(async () => { handleComposerKey(document, new KeyboardEvent("keydown"), "modelPicker", {}); });
  await key("ArrowLeft");
  expect(document.activeElement).toBe(find("[data-provider-id=claude]"));
  await key("ArrowDown");
  expect(document.activeElement).toBe(find("[data-provider-id=codex]"));
  await key("ArrowRight");
  expect(document.activeElement).toBe(find("[role=combobox]"));
  await input("gpt");
  expect(box.querySelectorAll("[role=option]")).toHaveLength(2);
  await key("ArrowDown");
  const focusId = () => find("[role=combobox]").getAttribute("aria-activedescendant");
  expect(focusId()).toBe(find('[data-model-id="gpt-5.4"]').id);
  await key("ArrowUp");
  expect(focusId()).toBe(find('[data-model-id="gpt-5.5"]').id);
  await key("Enter", { isComposing: true });
  expect(change).not.toHaveBeenCalled();
  await key("Enter");
  expect(change).toHaveBeenCalledTimes(1);
  expect(JSON.parse(find("output").textContent!)).toMatchObject({ provider: "codex", normal: { model: "gpt-5.5" }, picked: null });
  expect(document.activeElement).toBe(trigger);
  await open();
  await key("Escape");
  expect(find("dialog").hasAttribute("open")).toBe(false);
  expect(document.activeElement).toBe(trigger);
});

it("星の追加と解除、隠したモデルの除外、AI から読み直した候補の選択", async () => {
  localStorage.setItem(modelPrefsKey + "claude", JSON.stringify({ hidden: ["haiku"], favorites: [], order: [] }));
  await open();
  expect(find("[data-model-id=haiku]")).toBeNull();
  await click("[data-model-star=opus]");
  await click("[role=toolbar] button");
  expect(box.querySelectorAll("[role=option]")).toHaveLength(1);
  await click("[data-model-star=opus]");
  expect(box.querySelectorAll("[role=option]")).toHaveLength(0);
  await click("[data-provider-id=claude]");
  expect(agentConnectedModels).not.toHaveBeenCalled();
  await click("[data-fetch-models]");
  await click('[data-model-id="live:fable"]');
  await click("[data-pick-model]");
  expect(pick).toHaveBeenCalledWith({ model: "live:fable" });
});

it("Claude の文脈と特別な強さは今回だけ使う", async () => {
  await open();
  await click('[data-model-id="claude-opus-5-5"]');
  await act(async () => {
    const select = box.querySelector<HTMLSelectElement>("[data-model-context]")!;
    select.value = "1m";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click("[data-ultrathink]");
  expect(pick).not.toHaveBeenCalled();
  expect(find("[data-save-model]").disabled).toBe(true);
  await click("[data-pick-model]");
  expect(pick).toHaveBeenLastCalledWith({ model: "claude-opus-5-5", contextWindow: "1m", ultrathink: true });
});

const glimmer = "opencode:ollama/muse-glimmer-1.5";
const glimmerRow = `[data-model-id="${glimmer}"]`;

async function openLocalPicker() {
  const start = switchProvider(initial, initial.staff.find(s => s.lead)!, "opencode", undefined, settings)!.next;
  await act(async () => root.render(<Composer key="local" start={start} />));
  await open();
}

it("Ollama の命令は空の一覧を保ち、ブラウザーや命令を呼べないときは分からないと返す", async () => {
  const bridge = await vi.importActual<typeof import("@/lib/tauri")>("@/lib/tauri");
  expect(await bridge.ollamaLocalModels()).toBeNull();
  const invoke = vi.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("unavailable"));
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  expect(await bridge.ollamaLocalModels()).toEqual([]);
  expect(invoke.mock.calls[0][0]).toBe("ollama_local_models");
  expect(await bridge.ollamaLocalModels()).toBeNull();
});

it("OpenCode の候補を Muse Code と区別し、一覧にタグありとなしが届いても同じ1行から選べる", async () => {
  await vi.mocked(probeForChat).withImplementation(async () => "ready" as const, open);
  await click("[data-provider-id=muse]");
  expect(find(glimmerRow)).toBeNull();
  await click("[data-provider-id=opencode]");
  expect(find(glimmerRow).textContent).toContain("Muse Glimmer 1.5");
  expect(find(glimmerRow).textContent).toContain("ollama/muse-glimmer-1.5");
  vi.mocked(agentNamedModels).mockResolvedValueOnce(["ollama/muse-glimmer-1.5:latest", "ollama/muse-glimmer-1.5", "ollama/qwen2.5-coder:7b"]);
  await click("[data-fetch-models]");
  expect(box.querySelectorAll('[data-model-id*="glimmer"]')).toHaveLength(1);
  expect(find('[data-model-id="opencode:ollama/qwen2.5-coder:7b"]')).toBeTruthy();
  await click("[data-provider-id=muse]");
  await input("muse");
  expect(find('[data-model-id="muse:"]').textContent).toContain("Muse Code");
  expect(find(glimmerRow).textContent).toContain("OpenCode");
  await input("glimmer");
  expect(find("[data-highlighted] [role=option]").dataset.modelId).toBe(glimmer);
  expect(ollamaLocalModels).not.toHaveBeenCalled();
  vi.mocked(ollamaLocalModels).mockResolvedValueOnce(["muse-glimmer-1.5"]);
  await key("Enter");
  expect(change).toHaveBeenCalledWith("opencode", undefined, undefined, undefined, { choice: { model: glimmer }, keep: true });
  expect(JSON.parse(find("output").textContent!)).toEqual({ provider: "opencode", normal: { model: glimmer }, picked: null });
});

it.each([{ names: [] }, { names: ["muse-glimmer:latest", "qwen2.5-coder:7b"] }])(
  "Glimmer 1.5 がないときは入れ方を出し、ボタンでも Enter でも保存しない ($names)", async ({ names }) => {
    vi.mocked(ollamaLocalModels).mockResolvedValueOnce(names);
    await openLocalPicker();
    await click(glimmerRow);
    expect(find("[data-model-picker-effort] [role=alert]").textContent).toBe(
      "このモデルはまだ入っていません。ターミナル（Windows なら PowerShell）に次の1行を貼って実行すると入ります。入れ終わったら「もう一度確かめる」を押してください。");
    expect(find("[data-glimmer-command]").textContent).toBe("ollama pull muse-glimmer-1.5");
    expect(find("[data-save-model]").disabled).toBe(true);
    await click("[data-save-model]");
    expect(document.activeElement).toBe(find("[role=combobox]"));
    await key("Enter");
    expect(askUser).not.toHaveBeenCalled();
    expect(keep).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
    expect(find("dialog").hasAttribute("open")).toBe(true);
  });

it.each(["ボタン", "Enter"])("Ollama に Glimmer 1.5 の既定タグがあれば%sで確認し、OpenCode の指定として保存する", async route => {
  vi.mocked(ollamaLocalModels).mockResolvedValueOnce(["qwen2.5-coder:7b", "muse-glimmer-1.5:latest"]);
  await openLocalPicker();
  await click(glimmerRow);
  expect(find("[data-model-picker-effort] :is([role=alert],[role=status])")).toBeNull();
  expect(find("[data-pick-model]")).toBeNull();
  expect(find("[data-save-model]").disabled).toBe(false);
  if (route === "Enter") await key("Enter");
  else await click("[data-save-model]");
  expect(askUser).toHaveBeenCalledWith(expect.stringContaining("OpenCode に、次から Muse Glimmer 1.5"));
  expect(keep).toHaveBeenCalledOnce();
  expect(keep).toHaveBeenCalledWith({ model: glimmer });
  const staff = { ...initial.staff[0], provider: "opencode" } as const;
  expect(cliSelection(setStaffChoice(staff, keep.mock.calls[0][0]))).toEqual({ model: "uc-acp:ollama/muse-glimmer-1.5" });
  expect(pick).not.toHaveBeenCalled();
});

it("OpenCode の一覧に Glimmer がなければ、手元に入っていても保存しない（タグ付きの行だけは選べる）", async () => {
  vi.mocked(ollamaLocalModels).mockResolvedValueOnce(["muse-glimmer-1.5:latest"]).mockResolvedValueOnce(["muse-glimmer-1.5:latest"]);
  await openLocalPicker();
  await click(glimmerRow);
  expect(find("[data-save-model]").disabled).toBe(false);
  vi.mocked(agentNamedModels).mockResolvedValueOnce(["ollama/muse-glimmer-1.5:latest", "ollama/qwen2.5-coder:7b"]);
  await click("[data-fetch-models]");
  expect(find("[data-model-picker-effort] [role=alert]").textContent).toContain("OpenCode が使えるモデルの一覧に、このモデルがまだありません");
  expect(find("[data-save-model]").disabled).toBe(true);
  await key("Enter");
  expect(keep).not.toHaveBeenCalled();
  expect(find(`[data-model-id="${glimmer}:latest"]`)).toBeTruthy();
});

it("OpenCode の設定でモデルが決めてあれば、一覧で確かめるまで Glimmer を保存しない", async () => {
  vi.mocked(opencodeModelIsSet).mockResolvedValueOnce(true);
  vi.mocked(ollamaLocalModels).mockResolvedValueOnce(["muse-glimmer-1.5"]).mockResolvedValueOnce(["muse-glimmer-1.5"]);
  await openLocalPicker();
  await click(glimmerRow);
  expect(find("[data-model-picker-effort] [role=alert]").textContent).toBe(
    "OpenCode の設定によっては、このモデルを使えないことがあります。使えるかは、「モデルの一覧を新しくする（質問は送りません）」を押して確かめてください。");
  expect(find("[data-save-model]").disabled).toBe(true);
  expect(opencodeModelIsSet).toHaveBeenCalledWith("D:/work");
  vi.mocked(agentNamedModels).mockResolvedValueOnce(["ollama/muse-glimmer-1.5", "ollama/qwen2.5-coder:7b"]);
  await click("[data-fetch-models]");
  expect(find("[data-model-picker-effort] [role=alert]")).toBeNull();
  expect(find("[data-save-model]").disabled).toBe(false);
  await click("[data-save-model]");
  expect(keep).toHaveBeenCalledWith({ model: glimmer });
});

it("OpenCode の一覧を読んだ後に ollama pull しても、もう一度確かめるだけで選べる（R7-4）", async () => {
  vi.mocked(ollamaLocalModels).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue(["qwen2.5-coder:7b", "muse-glimmer-1.5:latest"]);
  await openLocalPicker();
  vi.mocked(agentNamedModels).mockResolvedValueOnce(["ollama/qwen2.5-coder:7b"]);
  await click("[data-fetch-models]");
  await click(glimmerRow);
  expect(find("[data-glimmer-command]").textContent).toBe("ollama pull muse-glimmer-1.5");
  expect(find("[data-save-model]").disabled).toBe(true);
  // （ここで ollama pull をした。UNICREW が渡す一覧にも入る）
  vi.mocked(agentNamedModels).mockResolvedValueOnce(["ollama/muse-glimmer-1.5:latest", "ollama/muse-glimmer-1.5", "ollama/qwen2.5-coder:7b"]);
  await click("[data-glimmer-retry]");
  expect(find("[data-model-picker-effort] [role=alert]")).toBeNull();
  expect(find("[data-save-model]").disabled).toBe(false);
  await click("[data-save-model]");
  expect(keep).toHaveBeenCalledWith({ model: glimmer });
});

it("一覧に無いと確かめた結果は、読み直しの失敗や別の AI との行き来で消えない（R7-3）", async () => {
  vi.mocked(ollamaLocalModels).mockResolvedValue(["qwen2.5-coder:7b", "muse-glimmer-1.5:latest"]);
  await vi.mocked(probeForChat).withImplementation(async () => "ready" as const, open);
  await click("[data-provider-id=opencode]");
  vi.mocked(agentNamedModels).mockResolvedValueOnce(["ollama/qwen2.5-coder:7b"]);
  await click("[data-fetch-models]");
  await click(glimmerRow);
  const blocked = () => find("[data-model-picker-effort] [role=alert]")?.textContent ?? "";
  expect(blocked()).toContain("OpenCode が使えるモデルの一覧に、このモデルがまだありません");
  expect(find("[data-switch-provider]").disabled).toBe(true);
  vi.mocked(agentNamedModels).mockRejectedValueOnce(new Error("unavailable"));
  await click("[data-fetch-models]");
  await click(glimmerRow);
  expect(blocked()).toContain("一覧に、このモデルがまだありません");
  expect(find("[data-switch-provider]").disabled).toBe(true);
  await click("[data-provider-id=muse]");
  await click("[data-provider-id=opencode]");
  await click(glimmerRow);
  expect(blocked()).toContain("一覧に、このモデルがまだありません");
  expect(find("[data-switch-provider]").disabled).toBe(true);
  await key("Enter");
  expect(change).not.toHaveBeenCalled();
});

it("OpenCode の設定を確かめられなかったときは、一覧で確かめるまで Glimmer を保存しない（R7-7）", async () => {
  vi.mocked(opencodeModelIsSet).mockResolvedValueOnce(null);
  vi.mocked(ollamaLocalModels).mockResolvedValueOnce(["muse-glimmer-1.5:latest"]);
  await openLocalPicker();
  await click(glimmerRow);
  expect(find("[data-model-picker-effort] [role=alert]").textContent).toContain("OpenCode の設定によっては");
  expect(find("[data-save-model]").disabled).toBe(true);
});

it("Ollama を確かめられないときは案内だけ出し、会話に保存できる", async () => {
  vi.mocked(ollamaLocalModels).mockResolvedValueOnce(null);
  await openLocalPicker();
  await click(glimmerRow);
  expect(find("[data-model-picker-effort] [role=status]").textContent).toContain("確かめられませんでした。Ollama を起動");
  expect(find("[data-save-model]").disabled).toBe(false);
  await click("[data-save-model]");
  expect(askUser).toHaveBeenCalledOnce();
  expect(keep).toHaveBeenCalledWith({ model: glimmer });
});

it("英語の窓でも、手入力した Glimmer をその場で確かめ直してから保存できる", async () => {
  await act(async () => { setLocale("en"); });
  vi.mocked(ollamaLocalModels).mockResolvedValueOnce(null).mockResolvedValueOnce([]).mockResolvedValueOnce(["muse-glimmer-1.5:latest"]);
  await openLocalPicker();
  await input("ollama/muse-glimmer-1.5", "[data-model-name]");
  const retry = "[data-glimmer-retry]";
  expect(find("[data-model-picker-effort] [role=status]").textContent).toContain("Start Ollama to check again.");
  expect(find(retry).textContent).toBe("Check again");
  await click(retry);
  expect(find("[data-model-picker-effort] [role=alert]").textContent).toContain("Paste the line below into a terminal");
  expect(find("[data-glimmer-command]").textContent).toBe("ollama pull muse-glimmer-1.5");
  expect(find("[data-copy-glimmer]").textContent).toBe("Copy");
  expect(find("[data-save-model]").disabled).toBe(true);
  await click(retry);
  expect(find(retry)).toBeNull();
  expect(find("[data-save-model]").disabled).toBe(false);
  await click("[data-save-model]");
  expect(keep).toHaveBeenCalledWith({ model: glimmer });
});

it("横断検索から直接 Enter でも、確認中や未導入の Glimmer には切り替えない", async () => {
  await vi.mocked(probeForChat).withImplementation(async () => "ready" as const, open);
  let finish!: (names: string[]) => void;
  vi.mocked(ollamaLocalModels).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await input("glimmer");
  await key("Enter");
  expect(find("[data-switch-provider]").disabled).toBe(true);
  await key("Enter");
  expect(change).not.toHaveBeenCalled();
  await act(async () => finish([]));
  expect(find("[data-glimmer-command]").textContent).toBe("ollama pull muse-glimmer-1.5");
  expect(find("[data-switch-provider]").disabled).toBe(true);
  await key("Enter");
  expect(change).not.toHaveBeenCalled();
  expect(ollamaLocalModels).toHaveBeenCalledOnce();
});

it("別の AI から Glimmer を選ぶと、確定のボタンにモデルの名前を先に出す（R7-15）", async () => {
  vi.mocked(ollamaLocalModels).mockResolvedValueOnce(["muse-glimmer-1.5"]);
  await vi.mocked(probeForChat).withImplementation(async () => "ready" as const, open);
  await input("glimmer");
  await click(glimmerRow);
  expect(find("[data-switch-provider]").textContent).toBe("Muse Glimmer 1.5 に替える（OpenCode・この会話でずっと）");
  await act(async () => { setLocale("en"); });
  expect(find("[data-switch-provider]").textContent).toBe("Switch to Muse Glimmer 1.5 (OpenCode) for this chat");
});

it("入れ方の1行はボタンで写せて、写せなかったときは自分で写すよう案内する（R7-11）", async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  onTestFinished(() => { Reflect.deleteProperty(navigator, "clipboard"); });
  vi.mocked(ollamaLocalModels).mockResolvedValueOnce([]);
  await openLocalPicker();
  await click(glimmerRow);
  expect(find("[data-copy-glimmer]").textContent).toBe("写す");
  await click("[data-copy-glimmer]");
  expect(writeText).toHaveBeenCalledWith("ollama pull muse-glimmer-1.5");
  expect(find("[data-copy-glimmer]").textContent).toBe("写しました");
  await click("[data-copy-glimmer]");
  expect([...document.querySelectorAll("[data-model-picker-effort] [role=alert]")].at(-1)!.textContent)
    .toBe("写せませんでした。上の1行を選んで、自分で写してください。");
  expect(find("[data-save-model]").disabled).toBe(true);
});

it("アプリの中では、ブラウザーのコピーが拒まれても、アプリのコピー機能で入れ方の1行を写せる（第8回 アストラ 低）", async () => {
  const browser = vi.fn().mockRejectedValue(new Error("denied"));
  Object.defineProperty(navigator, "clipboard", { value: { writeText: browser }, configurable: true });
  onTestFinished(() => { Reflect.deleteProperty(navigator, "clipboard"); });
  tauriClipboard.writeText.mockClear();
  vi.mocked(ollamaLocalModels).mockResolvedValueOnce([]);
  await openLocalPicker();
  await click(glimmerRow);
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  await click("[data-copy-glimmer]");
  expect(tauriClipboard.writeText).toHaveBeenCalledWith("ollama pull muse-glimmer-1.5");
  expect(browser).not.toHaveBeenCalled();
  expect(find("[data-copy-glimmer]").textContent).toBe("写しました");
});

it("確認中に別のモデルを選んだら、遅れて届いた Glimmer の結果で確定しない", async () => {
  let finish!: (names: string[]) => void;
  vi.mocked(ollamaLocalModels).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await openLocalPicker();
  await input("glimmer");
  await key("Enter");
  await input("");
  await click('[data-model-id="opencode:"]');
  await act(async () => finish(["muse-glimmer-1.5:latest"]));
  expect(find("[data-model-picker-effort] :is([role=alert],[role=status])")).toBeNull();
  expect(askUser).not.toHaveBeenCalled();
  expect(keep).not.toHaveBeenCalled();
});

it("名前で指定し、AI から強さを読んで会話に保存。今回だけにできない AI には出さない", async () => {
  await open();
  await click("[data-provider-id=pi]");
  expect(agentNamedModels).not.toHaveBeenCalled();
  await click("[data-fetch-models]");
  expect(find('[data-model-id="pi:team/two"]')).toBeTruthy();
  await click('[data-model-star="pi:team/two"]');
  await click("[role=toolbar] button");
  expect(find('[data-model-id="pi:team/two"]')).toBeTruthy();
  await click("[data-provider-id=pi]");
  await input("team/one", "[data-model-name]");
  await click("[data-named-levels]");
  expect(namedModelLevels).toHaveBeenCalledWith("pi", "D:/work", "team/one");
  expect(find("[data-pick-model]")).toBeNull();
  await click("[data-effort=high]");
  await confirmSwitch();
  expect(change).toHaveBeenCalledWith("pi", undefined, undefined, undefined, { choice: { model: "pi:team/one", effort: "high" }, keep: true });
  expect(JSON.parse(find("output").textContent!)).toMatchObject({ provider: "pi", normal: { model: "pi:team/one", effort: "high" }, picked: null });
});

it.each(["モデル", "強さ"])("名前で指定した AI に戻すとき、再取得した一覧に前の%sがなければ既定にする", async missing => {
  await open();
  await click("[data-provider-id=pi]");
  await input("team/one", "[data-model-name]");
  await click("[data-named-levels]");
  await click("[data-effort=high]");
  await confirmSwitch();
  await open();
  await click("[data-provider-id=claude]");
  await confirmSwitch();
  await open();
  await click("[data-provider-id=pi]");
  expect(find("[data-switch-provider]").textContent).toContain("team/one");
  if (missing === "モデル") {
    vi.mocked(agentNamedModels).mockResolvedValueOnce(["team/two"]);
    await click("[data-fetch-models]");
    expect(find('[data-model-id="pi:team/one"]')).toBeNull();
  } else {
    vi.mocked(namedModelLevels).mockResolvedValueOnce(["low"]);
    await click("[data-named-levels]");
  }
  expect(find("[data-switch-provider]").textContent).toContain("おまかせ");
  await confirmSwitch();
  expect(JSON.parse(find("output").textContent!).normal).toEqual({ model: "pi:" });
});

const piHigh = { model: "pi:team/one", effort: "high" } as const;
function withPi() {
  return switchProvider(initial, initial.staff.find(s => s.lead)!, "pi", undefined, settings, { choice: piHigh, keep: true })!.next;
}

it.each(["Enter", "ボタン"])("Pi で使えないと分かった強さは、同じモデルを検索して%sで決め直せない", async route => {
  const pi = withPi();
  const start = switchProvider(pi, pi.staff.find(s => s.lead)!, "claude", undefined, settings)!.next;
  await act(async () => root.render(<Composer key="return" start={start} />));
  await open();
  await click("[data-provider-id=pi]");
  vi.mocked(namedModelLevels).mockResolvedValueOnce(["low"]);
  await click("[data-named-levels]");
  expect(find("[data-switch-provider]").textContent).toContain("おまかせ");
  await input("team/one");
  expect(find("[data-highlighted] [role=option]").dataset.modelId).toBe(piHigh.model);
  if (route === "Enter") await key("Enter");
  else {
    await click('[data-model-id="pi:team/one"]');
    expect(find("[data-switch-provider]").disabled).toBe(true);
    await confirmSwitch();
  }
  expect(change).not.toHaveBeenCalled();
  expect(keep).not.toHaveBeenCalled();
  expect(askUser).not.toHaveBeenCalled();
  expect(JSON.parse(find("output").textContent!)).toEqual({ provider: "claude", normal: { model: "sonnet" }, picked: null });
  expect(find("dialog").hasAttribute("open")).toBe(true);
  await click('[data-model-id="pi:team/one"]');
  await click("[data-effort=low]");
  if (route === "Enter") {
    await key("ArrowLeft");
    await key("Enter");
  } else await confirmSwitch();
  expect(change).toHaveBeenCalledTimes(1);
  expect(change.mock.calls[0][4]).toEqual({ choice: { ...piHigh, effort: "low" }, keep: true });
});

it("Pi の強さを確かめて別の AI を見た後も、拒否された強さを検索やボタンから保存できない", async () => {
  const pi = withPi();
  const start = switchProvider(pi, pi.staff.find(s => s.lead)!, "claude", undefined, settings)!.next;
  localStorage.setItem(modelPrefsKey + "pi", JSON.stringify({ hidden: [], favorites: [piHigh.model], order: [] }));
  await act(async () => root.render(<Composer key="return" start={start} />));
  await open();
  await click("[data-provider-id=pi]");
  vi.mocked(namedModelLevels).mockResolvedValueOnce(["low"]);
  await click("[data-named-levels]");
  await click("[data-provider-id=claude]");
  await input("team/one");
  await key("Enter");
  expect(change).not.toHaveBeenCalled();
  await click('[data-model-id="pi:team/one"]');
  expect(find("[data-switch-provider]").disabled).toBe(true);
  expect(find("[data-effort=low]")).toBeTruthy();
  await click("[data-named-levels]");
  expect(find("[data-switch-provider]").disabled).toBe(false);
  await confirmSwitch();
  expect(change.mock.calls[0][4]).toEqual({ choice: piHigh, keep: true });
});

it.each(["Enter", "ボタン"])("Pi の強さの再確認が失敗したら、成功するまで前の候補を%sで保存できない", async route => {
  await act(async () => root.render(<Composer key="pi" start={withPi()} />));
  await open();
  await click("[data-named-levels]");
  await click("[data-effort=low]");
  expect(find("[data-save-model]").disabled).toBe(false);
  vi.mocked(namedModelLevels).mockRejectedValueOnce("FAILED");
  await click("[data-named-levels]");
  expect(find("[data-model-picker-effort] [role=alert]").textContent).toContain("強さを確認できませんでした");
  expect(find("[data-effort=low]")).toBeNull();
  expect(find("[data-save-model]").disabled).toBe(true);
  const confirm = async () => {
    if (route === "ボタン") return click("[data-save-model]");
    find("[role=combobox]").focus();
    expect(find("[data-highlighted] [role=option]").dataset.modelId).toBe(piHigh.model);
    await key("Enter");
  };
  await confirm();
  expect(find("dialog").hasAttribute("open")).toBe(true);
  expect(askUser).not.toHaveBeenCalled();
  expect(keep).not.toHaveBeenCalled();
  expect(change).not.toHaveBeenCalled();
  await click("[data-named-levels]");
  expect(find("[data-model-picker-effort] [role=alert]")).toBeNull();
  expect(find("[data-effort=low]").getAttribute("aria-checked")).toBe("true");
  await confirm();
  expect(askUser).toHaveBeenCalledOnce();
  expect(keep.mock.calls).toEqual([[{ ...piHigh, effort: "low" }]]);
});

it("Pi の強さの確認に失敗したモデルだけ、別の AI から検索し直しても古い強さを使えない", async () => {
  const pi = withPi();
  const start = switchProvider(pi, pi.staff.find(s => s.lead)!, "claude", undefined, settings)!.next;
  localStorage.setItem(modelPrefsKey + "pi", JSON.stringify({ hidden: [], favorites: [piHigh.model], order: [] }));
  await act(async () => root.render(<Composer key="return" start={start} />));
  await open();
  await click("[data-provider-id=pi]");
  await click("[data-named-levels]");
  expect(find("[data-effort=low]")).toBeTruthy();
  vi.mocked(namedModelLevels).mockRejectedValueOnce("FAILED");
  await click("[data-named-levels]");
  expect(find("[data-effort=low]")).toBeNull();
  await input("team/two", "[data-model-name]");
  await click("[data-named-levels]");
  await click("[data-effort=low]");
  expect(find("[data-switch-provider]").disabled).toBe(false);
  await click("[data-provider-id=claude]");
  await input("team/one");
  await key("Enter");
  expect(change).not.toHaveBeenCalled();
  expect(find("[data-model-picker-effort] [role=alert]").textContent).toContain("強さを確認できませんでした");
  expect(find("[data-switch-provider]").disabled).toBe(true);
  await click("[data-named-levels]");
  await click("[data-effort=low]");
  await confirmSwitch();
  expect(change.mock.calls[0][4]).toEqual({ choice: { ...piHigh, effort: "low" }, keep: true });
});

it("同じモデル名でも、強さの再確認に失敗した登録先と成功した登録先を分ける", async () => {
  const profile = { provider: "antigravity", billing: "platform", custom: false } as const;
  vi.mocked(cliProfiles).mockResolvedValue([
    { ...profile, name: "登録先1", id: "a".repeat(64) },
    { ...profile, name: "登録先2", id: "b".repeat(64) },
  ]);
  await open();
  const browse = async (name: string) => {
    await click(`[data-cli-entry=antigravity][aria-label*="${name}"]`);
    await input("team/one", "[data-model-name]");
  };
  await browse("登録先1");
  await click("[data-named-levels]");
  await browse("登録先2");
  await click("[data-named-levels]");
  vi.mocked(namedModelLevels).mockRejectedValueOnce("FAILED");
  await click("[data-named-levels]");
  await browse("登録先1");
  expect(find("[data-model-picker-effort] [role=alert]")).toBeNull();
  await click("[data-effort=low]");
  expect(find("[data-switch-provider]").disabled).toBe(false);
  await browse("登録先2");
  expect(find("[data-effort=low]")).toBeNull();
  expect(find("[data-model-picker-effort] [role=alert]")).toBeTruthy();
});

it.each(["キー", "ボタン"])("検索した行の強さが使えないときは Enter で理由と詳細を表示し、%sで選び直して決められる", async route => {
  const pi = withPi();
  const start = switchProvider(pi, pi.staff.find(s => s.lead)!, "claude", undefined, settings)!.next;
  localStorage.setItem(modelPrefsKey + "pi", JSON.stringify({ hidden: [], favorites: [piHigh.model], order: [] }));
  await act(async () => root.render(<Composer key="return" start={start} />));
  await open();
  await click("[data-provider-id=pi]");
  vi.mocked(namedModelLevels).mockResolvedValueOnce(["low"]);
  await click("[data-named-levels]");
  await click("[data-provider-id=claude]");
  await input("team/one");
  await key("Enter");
  expect(change).not.toHaveBeenCalled();
  expect(askUser).not.toHaveBeenCalled();
  expect(find("[data-model-picker-effort]").textContent).toContain("team/one");
  expect(find("[data-model-picker-effort] [role=alert]").textContent).toContain("この強さは使えない");
  expect(find("[data-switch-provider]").disabled).toBe(true);
  expect(find("[data-effort=high]")).toBeNull();
  if (route === "キー") {
    expect(document.activeElement).toBe(find("[data-effort=default]"));
    await key("ArrowDown");
    expect(document.activeElement).toBe(find("[data-effort=low]"));
    await key("Enter");
  } else await click("[data-effort=low]");
  expect(find("[data-model-picker-effort] [role=alert]")).toBeNull();
  expect(find("[data-effort=low]").getAttribute("aria-checked")).toBe("true");
  expect(change).not.toHaveBeenCalled();
  if (route === "キー") await key("Enter");
  else await confirmSwitch();
  expect(change).toHaveBeenCalledOnce();
  expect(change.mock.calls[0][4]).toEqual({ choice: { ...piHigh, effort: "low" }, keep: true });
});

it("使用中の行の強さが使えないと分かったら、検索欄の Enter で閉じずに強さの欄へ移り、選び直して保存する", async () => {
  await act(async () => root.render(<Composer key="pi" start={withPi()} />));
  await open();
  vi.mocked(namedModelLevels).mockResolvedValueOnce(["low"]);
  await click("[data-named-levels]");
  expect(find("[data-model-picker-effort] [role=alert]").textContent).toContain("この強さは使えない");
  find("[role=combobox]").focus();
  expect(find("[data-highlighted] [role=option]").dataset.modelId).toBe(piHigh.model);
  await key("Enter");
  expect(find("dialog").hasAttribute("open")).toBe(true);
  expect(document.activeElement).toBe(find("[data-effort=default]"));
  expect(askUser).not.toHaveBeenCalled();
  expect(keep).not.toHaveBeenCalled();
  expect(pick).not.toHaveBeenCalled();
  await key("ArrowDown");
  expect(document.activeElement).toBe(find("[data-effort=low]"));
  await key("Enter");
  await key("Enter");
  expect(askUser).toHaveBeenCalledOnce();
  expect(keep.mock.calls).toEqual([[{ ...piHigh, effort: "low" }]]);
});

it.each([
  { ai: "Claude", choice: { model: "claude-opus-5-5", effort: "high" } as const },
  { ai: "Codex", choice: { model: "gpt-5.5", effort: "high" } as const },
  { ai: "Pi", choice: piHigh },
])("$ai: 使用中の行の強さが使えないとき、キーボードだけで強さの欄に移り、使える強さを選び直して決められる", async ({ ai, choice }) => {
  const provider = ai === "Claude" ? "claude" : ai === "Codex" ? "codex" : "pi";
  const start = provider === "claude" ? withLeadChoice(choice) :
    switchProvider(initial, initial.staff.find(s => s.lead)!, provider, undefined, settings, { choice, keep: true })!.next;
  await vi.mocked(agentModelCatalog).withImplementation(async () => ({
    version: "2.1.400", claude_details: { one_million: true, ultrathink: true },
    models: [{ id: choice.model, efforts: ["low"] }],
  }), async () => {
    await act(async () => root.render(<Composer key={ai} start={start} />));
    await open();
    if (provider === "pi") {
      vi.mocked(namedModelLevels).mockResolvedValueOnce(["low"]);
      await click("[data-named-levels]");
    }
    expect(find("[data-model-picker-effort] [role=alert]").textContent).toContain("この強さは使えない");
    find("[role=combobox]").focus();
    expect(find("[data-highlighted] [role=option]").dataset.modelId).toBe(choice.model);
    await key("Enter");
    expect(find("dialog").hasAttribute("open")).toBe(true);
    expect(document.activeElement).toBe(find("[data-effort=default]"));
    await key("ArrowDown");
    expect(document.activeElement).toBe(find("[data-effort=low]"));
    await key("Enter");
    expect(find("[data-effort=low]").getAttribute("aria-checked")).toBe("true");
    await key("Enter");
    const chosen = { ...choice, effort: "low" };
    if (provider === "pi") {
      expect(askUser).toHaveBeenCalledOnce();
      expect(keep.mock.calls).toEqual([[chosen]]);
      expect(pick).not.toHaveBeenCalled();
    } else {
      expect(pick.mock.calls).toEqual([[chosen]]);
      expect(keep).not.toHaveBeenCalled();
      expect(find("dialog").hasAttribute("open")).toBe(false);
    }
    expect(change).not.toHaveBeenCalled();
  });
});

it.each(["Enter", "ボタン"])("Pi の下書きの強さを%sで確定すると、会話に保存する確認を通る", async route => {
  await act(async () => root.render(<Composer key="pi" start={withPi()} />));
  await open();
  await click("[data-named-levels]");
  await click("[data-effort=low]");
  await key("ArrowLeft");
  expect(find("[data-pick-model]")).toBeNull();
  if (route === "Enter") await key("Enter");
  else await click("[data-save-model]");
  expect(askUser).toHaveBeenCalledTimes(1);
  expect(keep.mock.calls).toEqual([[{ ...piHigh, effort: "low" }]]);
  expect(pick).not.toHaveBeenCalled();
  expect(change).not.toHaveBeenCalled();
});

it("一覧にない Pi のモデル名を手入力したとき、使用中の行の Enter で下書きを捨てない", async () => {
  await act(async () => root.render(<Composer key="pi" start={withPi()} />));
  await open();
  await input("team/two", "[data-model-name]");
  await click("[data-named-levels]");
  await click("[data-effort=low]");
  await key("ArrowLeft");
  expect(find("[data-highlighted]")).toBeNull();
  await key("Enter");
  expect(find("dialog").hasAttribute("open")).toBe(true);
  expect(find("[data-effort=low]").getAttribute("aria-checked")).toBe("true");
  expect(askUser).not.toHaveBeenCalled();
  await click("[data-save-model]");
  expect(keep).toHaveBeenCalledWith({ model: "pi:team/two", effort: "low" });
});

it("手入力した Gemini のモデルに強調行がないときは、検索欄の Enter では決まらず下のボタンで決まる", async () => {
  const gemini = switchProvider(initial, initial.staff.find(s => s.lead)!, "gemini", undefined, settings)!.next;
  await act(async () => root.render(<Composer key="gemini" start={{ ...gemini, autoLevel: "tools" }} />));
  await open();
  await input("next", "[data-model-name]");
  expect(find("[data-highlighted]")).toBeNull();
  find("[role=combobox]").focus();
  await key("Enter");
  expect(pick).not.toHaveBeenCalled();
  await click("[data-pick-model]");
  expect(pick).toHaveBeenCalledWith({ model: "gemini:next" });
});

it.each(["gemini", "cursor"] as const)("%s の「毎回聞く」では、元と次の両方にモデル名があれば今回だけ使える", async provider => {
  const lead = initial.staff.find(s => s.lead)!;
  const unnamed = switchProvider(initial, lead, provider, undefined, settings)!.next;
  for (const autoLevel of ["ask", "tools"] as const) {
    await act(async () => root.render(<Composer key={autoLevel} start={{ ...unnamed, autoLevel }} />));
    await open();
    await input("next", "[data-model-name]");
    expect(!!find("[data-pick-model]")).toBe(autoLevel !== "ask");
  }
  const choice: ModelChoice = { model: `${provider}:previous` };
  const named = switchProvider(initial, lead, provider, undefined, settings, { choice, keep: true })!.next;
  await act(async () => root.render(<Composer key="named" start={{ ...named, autoLevel: "ask" }} />));
  await open();
  await input("", "[data-model-name]");
  expect(find("[data-pick-model]")).toBeNull();
  await input("next", "[data-model-name]");
  await click("[data-pick-model]");
  expect(pick).toHaveBeenCalledWith({ model: `${provider}:next` });
});

it("登録名と料金、引用と登録の排他、指定した登録先からの候補取得", async () => {
  const profile = { id: "a".repeat(64), provider: "codex" as const, name: "仕事用", custom: true };
  const billed = { id: "b".repeat(64), provider: "antigravity" as const, name: "確認用", custom: false, billing: "platform" as const };
  vi.mocked(cliProfiles).mockResolvedValue([profile, billed]);
  await open();
  expect(find("[data-cli-entry=antigravity]").getAttribute("aria-label")).toContain("料金がかかります");
  await click("[data-provider-id=codex]");
  await click("[data-provider-quote]");
  expect(find("[data-cli-entry=codex]").disabled).toBe(true);
  await click('[data-model-id="gpt-5.4"]');
  await confirmSwitch();
  expect(change).toHaveBeenCalledWith("codex", "前の回答", undefined, undefined, expect.anything());
  await open();
  await click("[data-cli-entry=codex]");
  expect(agentModelCatalog).toHaveBeenCalledWith("codex", undefined, undefined, profile.id);
  await click('[data-model-id="gpt-5.5"]');
  await confirmSwitch();
  expect(change).toHaveBeenLastCalledWith("codex", undefined, undefined, profile, expect.anything());
  expect(find("[data-model-trigger]").textContent).toContain(profile.name);
});

it("通常の Claude と仕事用は別に覚え、今回だけのモデルは覚えない。戻し方も左欄と同じ登録名にする", async () => {
  const profile = { id: "a".repeat(64), provider: "claude" as const, name: "仕事用", custom: true };
  vi.mocked(cliProfiles).mockResolvedValue([profile]);
  const start = withLeadChoice(opus);
  const lead = start.staff.find(s => s.lead)!;
  await act(async () => root.render(<Composer key="profiles" start={start} />));
  await open();
  await click("[data-model-id=haiku]");
  await click("[data-pick-model]");
  await open();
  const label = find("[data-cli-entry=claude]").getAttribute("aria-label");
  expect(label).toBe("Claude · 仕事用");
  await click("[data-cli-entry=claude]");
  expect(find("[data-highlighted] [role=option]").dataset.modelId).toBe("sonnet");
  await click("[data-model-id=opus]");
  await confirmSwitch();
  const work = switchProvider(start, lead, "claude", profile.id, settings, change.mock.calls[0][4])!.next;
  const member = work.staff.find(s => s.lead)!;
  expect(previousModel(work, member, "claude")).toEqual(opus);
  expect(previousModel(work, work.staff.find(s => !s.lead)!, "claude")).toBeUndefined();
  expect(previousModel(initial, lead, "claude")).toBeUndefined();
  await open();
  await click("[data-provider-id=codex]");
  await confirmSwitch();
  const [provider, , , entry, , previousName] = change.mock.calls[1];
  const prompt = providerChangeText(work, member, provider, entry, (key, vars) => officeT(key, "ja", vars), previousName);
  expect(prompt).toContain(`元の ${label} に戻すときは、もう一度ここで ${label} を選びます`);
  expect(providerChangeText(work, member, provider, entry, (key, vars) => officeT(key, "ja", vars))).not.toContain("元の Claude");
  await open();
  await click("[data-provider-id=claude]");
  expect(find("[data-effort=high]").getAttribute("aria-checked")).toBe("true");
  expect(box.querySelector<HTMLSelectElement>("[data-model-context]")!.value).toBe("1m");
  await confirmSwitch();
  expect(JSON.parse(find("output").textContent!)).toMatchObject({ normal: opus, picked: null });
  await open();
  await click("[data-cli-entry=claude]");
  expect(find("[data-switch-provider]").textContent).toContain("Claude · 仕事用（Claude Opus）");
  await confirmSwitch();
  expect(JSON.parse(find("output").textContent!).normal).toEqual({ model: "opus" });
});

it("追加したモデルの Thinking オフも、登録先に対応する一覧を読んで復元する", async () => {
  const choice = { model: "custom:claude-opus-5", contextWindow: "200k", thinking: false } as const;
  const start = withLeadChoice(choice);
  const changed = switchProvider(start, start.staff.find(s => s.lead)!, "codex", undefined, settings)!.next;
  const saved = JSON.parse(JSON.stringify(changed)) as typeof initial;
  await act(async () => root.render(<Composer key="custom" start={saved} />));
  await open();
  vi.mocked(agentModelCatalog).mockResolvedValueOnce({
    version: "2.1.400", claude_details: { one_million: true, thinking: true }, models: [{ id: "claude-opus-5", efforts: [] }],
  });
  await click("[data-provider-id=claude]");
  expect(box.querySelector<HTMLSelectElement>("[data-model-thinking]")!.value).toBe("false");
  await confirmSwitch();
  const result = switchProvider(saved, saved.staff.find(s => s.lead)!, "claude", undefined, settings, change.mock.calls[0][4])!;
  expect(cliSelection(result.next.staff.find(s => s.lead)!)).toEqual({ ...choice, model: "claude-opus-5" });
});

it("無効中は理由を示し、作業が始まれば閉じる", async () => {
  await open();
  await act(async () => root.render(<Composer disabled />));
  expect(find("[data-model-trigger]").disabled).toBe(true);
  expect(find("[data-model-trigger]").getAttribute("aria-label")).toContain("作業");
  expect(find("dialog").hasAttribute("open")).toBe(false);
});

it("390px 幅で左右に8px残し、十分な幅では押す所の右端に揃えて4px上に置く", async () => {
  const trigger = find("[data-model-trigger]");
  const menu = find("dialog");
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 844);
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(215, 740, 160, 28));
  vi.spyOn(menu, "offsetHeight", "get").mockReturnValue(560);
  vi.spyOn(menu, "offsetWidth", "get").mockReturnValue(374);
  await open();
  expect(menu.style.left).toBe("8px");
  expect(menu.style.top).toBe("176px");
  vi.stubGlobal("innerWidth", 1024);
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(740, 740, 160, 28));
  vi.spyOn(menu, "offsetWidth", "get").mockReturnValue(554);
  vi.spyOn(menu, "offsetHeight", "get").mockReturnValue(400);
  window.dispatchEvent(new Event("resize"));
  expect(menu.style.left).toBe("346px");
  expect(menu.style.top).toBe("336px");
});

it("Claude のモデルが固定の接続でも別の AI は選べる", async () => {
  await act(async () => root.render(<Composer authMode="apikey" />));
  await open();
  expect(find("[data-model-id=opus]")).toBeNull();
  expect(find("[data-pick-model], [data-save-model]")).toBeNull();
  expect(find("dialog").textContent).toContain("今の接続方法では");
  await click("[data-provider-id=codex]");
  await click('[data-model-id="gpt-5.4"]');
  await confirmSwitch();
  expect(change).toHaveBeenCalledTimes(1);
});

it("WSL の一覧が読めないときは案内から読み直すまで別の場所の候補を使わない", async () => {
  await act(async () => { updateSettings({ codexWsl: "Ubuntu" }); });
  await open();
  vi.mocked(agentModelCatalog).mockResolvedValueOnce(null);
  await click("[data-provider-id=codex]");
  expect(agentModelCatalog).toHaveBeenLastCalledWith("codex", undefined, "Ubuntu");
  expect(find("dialog").textContent).toContain("Codex を動かす場所");
  expect(find('[data-model-id="gpt-5.5"]')).toBeNull();
  const retry = [...box.querySelectorAll("button")].find(button => button.textContent === "もう一度読む")!;
  await act(async () => retry.click());
  expect(find('[data-model-id="gpt-5.5"]')).toBeTruthy();
});

it("別の AI の指定、今回だけに戻せない指定、特別な強さの保存は拒否する", () => {
  const lead = initial.staff.find(s => s.lead)!;
  expect(switchProvider(initial, lead, "codex", undefined, settings, { choice: { model: "opus" }, keep: true })).toBeNull();
  expect(switchProvider(initial, lead, "codex", undefined, settings, { choice: { model: "gpt-5.5" }, keep: false })).toBeNull();
  expect(switchProvider(initial, lead, "pi", undefined, settings, { choice: { model: "pi:team/one" }, keep: false })).toBeNull();
  expect(switchProvider(initial, lead, "claude", "c".repeat(64), settings,
    { choice: { model: "claude-opus-5-5", ultrathink: true }, keep: true })).toBeNull();
});
