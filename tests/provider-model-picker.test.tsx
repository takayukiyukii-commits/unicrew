import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProviderModelPicker } from "@/components/office/ProviderModelPicker";
import { useTurnModel } from "@/components/office/ModelPicker";
import { askUser } from "@/lib/ask-user";
import { setLocale } from "@/lib/i18n";
import { probeForChat } from "@/lib/provider-probe";
import { updateSettings } from "@/lib/settings-store";
import { forgetWslCatalogs } from "@/lib/office/wsl-catalog";
import { agentConnectedModels, agentModelCatalog, agentNamedModels, cliProfiles, namedModelLevels, type CliEntry } from "@/lib/tauri";
import { handleComposerKey } from "@/lib/office/composer-shortcut";
import { modelKey } from "@/lib/office/composer-drafts";
import { emptyRun } from "@/lib/office/engine";
import { modelPrefsKey } from "@/lib/office/model-preferences";
import { staffChoice, type ModelChoice } from "@/lib/office/model-options";
import { switchProvider, type ProviderSelection } from "@/lib/office/provider-switch";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import type { AppSettings, Provider } from "@/lib/types";

vi.mock("@/lib/ask-user", () => ({ askUser: vi.fn(async () => true) }));
vi.mock("@/lib/provider-probe", () => ({
  probeForChat: vi.fn(async (id: string) => ["claude", "codex"].includes(id) ? "ready" : id === "pi" ? "installed" : "needs_login"),
}));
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
}));

const settings: AppSettings = { authMode: "subscription", showActivity: true, effortDisplay: "bars" };
const initial = buildOffice({ name: "相談", workspace: "D:/work", template: OFFICE_TEMPLATES[0], now: 1 });
const pick = vi.fn();
const keep = vi.fn(async (_model: ModelChoice) => true);
const change = vi.fn(async (_provider: Provider, _quote?: string, _history?: string, _entry?: CliEntry, _selection?: ProviderSelection) => true);
const history = vi.fn(() => "引き継ぎの下書き");
let root: Root;
let box: HTMLDivElement;
const find = (selector: string) => box.querySelector<HTMLButtonElement>(selector)!;
const click = (selector: string) => act(async () => find(selector).click());
const open = () => click("[data-model-trigger]");
const key = (key: string, init?: KeyboardEventInit) => act(async () => {
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
});
const input = (value: string, selector = "[role=combobox]") => act(async () => {
  const el = box.querySelector<HTMLInputElement>(selector)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});

function Composer({ disabled = false, personal = false, authMode = "subscription" }: {
  disabled?: boolean; personal?: boolean; authMode?: AppSettings["authMode"];
}) {
  const [office, setOffice] = useState(initial);
  const [picked, setPicked] = useState<ModelChoice | null>(null);
  const staff = office.staff.find(s => !!s.lead !== personal)!;
  const config = { ...settings, authMode };
  const control = useTurnModel(office, emptyRun(office), config, staff, picked);
  return <div data-chat-composer="">
    <ProviderModelPicker office={office} staff={staff} settings={config} control={control} disabled={disabled}
      once={{ picked, setPicked: value => { pick(value); setPicked(value); }, onKeepModel: keep }}
      quote="前の回答" history={history}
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
  expect(document.activeElement).toBe(find("[role=combobox]"));
  await click("[data-provider-id=codex]");
  expect(change).not.toHaveBeenCalled();
  expect(find("[data-model-id=opus]")).toBeNull();
  await click('[data-model-id="gpt-5.5"]');
  expect(change).toHaveBeenCalledWith("codex", undefined, undefined, undefined, { choice: { model: "gpt-5.5" }, keep: false });
  expect(JSON.parse(find("output").textContent!)).toEqual({ provider: "codex", normal: { model: "codex-default" }, picked: { model: "gpt-5.5" } });
  expect(document.activeElement).toBe(find("[data-effort=default]"));
  await click("[data-effort=high]");
  expect(change).toHaveBeenCalledTimes(1);
  expect(pick).toHaveBeenCalledWith({ model: "gpt-5.5", effort: "high" });
  expect(find("[data-effort-bars]")).toBeTruthy();
});

it("個別の会話でも引き継ぎを確認してからモデルを渡す。断った場合はどちらも変えない", async () => {
  await act(async () => root.render(<Composer personal />));
  await open();
  await click("[data-history-select]");
  await click("[data-provider-id=codex]");
  await click('[data-model-id="gpt-5.4"]');
  expect(change).not.toHaveBeenCalled();
  expect(find("[data-history-review]").textContent).toContain("引き継ぎの下書き");
  change.mockResolvedValueOnce(false);
  await click("[data-history-add]");
  expect(change).toHaveBeenCalledWith("codex", undefined, "引き継ぎの下書き", undefined, { choice: { model: "gpt-5.4" }, keep: false });
  expect(JSON.parse(find("output").textContent!)).toMatchObject({ provider: "claude", picked: null });
  await click("[data-history-add]");
  expect(JSON.parse(find("output").textContent!)).toMatchObject({ provider: "codex", picked: { model: "gpt-5.4" } });
});

it("同じ AI では切り替えず、今回だけの指定、戻す、確認して保存ができる", async () => {
  await open();
  await click("[data-model-id=haiku]");
  await click("[data-pick-model]");
  expect(pick).toHaveBeenCalledTimes(1);
  expect(pick).toHaveBeenCalledWith({ model: "haiku" });
  await open();
  await click("[data-reset-model]");
  expect(pick).toHaveBeenLastCalledWith(null);
  await open();
  await click("[data-model-id=opus]");
  vi.mocked(askUser).mockResolvedValueOnce(false);
  await click("[data-save-model]");
  expect(keep).not.toHaveBeenCalled();
  await click("[data-save-model]");
  expect(askUser).toHaveBeenCalledTimes(2);
  expect(keep).toHaveBeenCalledTimes(1);
  expect(keep).toHaveBeenCalledWith({ model: "opus" });
  expect(change).not.toHaveBeenCalled();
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
  expect(pick).toHaveBeenLastCalledWith({ model: "claude-opus-5-5", contextWindow: "1m", ultrathink: true });
  expect(find("[data-save-model]").disabled).toBe(true);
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
  expect(change).toHaveBeenCalledWith("pi", undefined, undefined, undefined, { choice: { model: "pi:team/one", effort: "high" }, keep: true });
  expect(JSON.parse(find("output").textContent!)).toMatchObject({ provider: "pi", normal: { model: "pi:team/one", effort: "high" }, picked: null });
});

it("登録名と料金、引用と登録の排他、指定した登録先からの候補取得", async () => {
  const profile = { id: "a".repeat(64), provider: "codex" as const, name: "仕事用", custom: true };
  const billed = { id: "b".repeat(64), provider: "antigravity" as const, name: "確認用", custom: false, billing: "platform" as const };
  vi.mocked(cliProfiles).mockResolvedValue([profile, billed]);
  await open();
  expect(find("[data-cli-entry=antigravity]").getAttribute("aria-label")).toContain("料金がかかります");
  await click("[data-provider-quote]");
  expect(find("[data-cli-entry=codex]").disabled).toBe(true);
  await click("[data-provider-id=codex]");
  await click('[data-model-id="gpt-5.4"]');
  expect(change).toHaveBeenCalledWith("codex", "前の回答", undefined, undefined, expect.anything());
  await click("[data-cli-entry=codex]");
  expect(agentModelCatalog).toHaveBeenCalledWith("codex", undefined, undefined, profile.id);
  await click('[data-model-id="gpt-5.5"]');
  expect(change).toHaveBeenLastCalledWith("codex", undefined, undefined, profile, expect.anything());
  expect(find("[data-model-trigger]").textContent).toContain(profile.name);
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
  expect(find("dialog").textContent).toContain("今の接続方法では");
  await click("[data-provider-id=codex]");
  await click('[data-model-id="gpt-5.4"]');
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
  expect(switchProvider(initial, lead, "pi", undefined, settings, { choice: { model: "pi:team/one" }, keep: false })).toBeNull();
  expect(switchProvider(initial, lead, "claude", "c".repeat(64), settings,
    { choice: { model: "claude-opus-5-5", ultrathink: true }, keep: true })).toBeNull();
});
