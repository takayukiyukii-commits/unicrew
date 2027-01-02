import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/components/DocumentLicenses", () => ({ DocumentLicenses: () => null }));
vi.mock("@/components/MicrophoneTest", () => ({ MicrophoneTest: () => null }));
vi.mock("@/components/VoiceSettings", () => ({ VoiceSettings: () => null }));
vi.mock("@/components/PaletteSettings", () => ({ PaletteSettings: () => null }));
vi.mock("@/components/SurfaceSettingsPanel", () => ({ SurfaceSettingsPanel: () => null }));
vi.mock("@/components/ReadingSettings", () => ({ ReadingSettings: () => null }));
vi.mock("@/components/GitWritingSettings", () => ({ GitWritingSettings: () => null }));
vi.mock("@/components/ShortWriterSettings", () => ({ ShortWriterSettings: () => null }));
vi.mock("@/components/ModelListSettings", () => ({ ModelListSettings: () => null }));
vi.mock("@/components/NewChatSettings", () => ({ NewChatSettings: () => null }));
vi.mock("@/components/RecentWorkspaces", () => ({ RecentWorkspaces: () => null }));
vi.mock("@/components/ConversationToolSettings", () => ({ ConversationToolSettings: () => null }));
vi.mock("@/components/McpSettings", () => ({ McpSettings: () => null }));
vi.mock("@/components/SkillSettings", () => ({ SkillSettings: () => null }));
vi.mock("@/components/ProjectSettings", () => ({ ProjectSettings: () => null }));
vi.mock("@/components/ConversationSettings", () => ({ ConversationSettings: () => null }));
vi.mock("@/components/SideTabsSettings", () => ({ SideTabsSettings: () => null }));
vi.mock("@/components/BrowserSettings", () => ({ BrowserSettings: () => null }));
vi.mock("@/components/PreviewWidth", () => ({ PreviewWidthSetting: () => null }));
vi.mock("@/components/PreferredEditorSetting", () => ({ PreferredEditorSetting: () => null }));
vi.mock("@/components/ReviewSettings", () => ({ ReviewSettings: () => null }));
vi.mock("@/components/DeviceUsage", () => ({ DeviceUsage: () => null }));
vi.mock("@/components/PriceSettings", () => ({ PriceSettings: () => null }));
vi.mock("@/components/CompactSettings", () => ({ CompactSettings: () => null }));
vi.mock("@/components/CodexSpeedSettings", () => ({ CodexSpeedSettings: () => null }));
vi.mock("@/components/ClaudeConnectionSettings", () => ({ ClaudeConnectionSettings: () => null }));
vi.mock("@/components/ShortcutSettings", () => ({ ShortcutSettings: () => null }));
vi.mock("@/components/ConversationAutomation", () => ({ ConversationAutomation: () => null }));
vi.mock("@/components/DisplayNameSettings", () => ({ DisplayNameSettings: () => null }));
vi.mock("@/components/ProviderOverview", () => ({ ProviderSummary: () => null }));
vi.mock("@/components/BackgroundSettings", () => ({ BackgroundSettings: () => null }));
vi.mock("@/components/WorktreeSettings", () => ({ WorktreeSettings: () => null }));
vi.mock("@/components/Diagnostics", () => ({ Diagnostics: () => null }));
vi.mock("@/components/AndroidPreview", () => ({ androidAvailable: () => false, AndroidSettings: () => null }));
const keys = vi.hoisted(() => ({ getApiKeyState: vi.fn(), getOpenAiApiKeyState: vi.fn(), setApiKey: vi.fn(), setOpenAiApiKey: vi.fn() }));
const ask = vi.hoisted(() => vi.fn(async (_body: string) => true));
vi.mock("@/lib/ask-user", () => ({ askUser: ask }));
vi.mock("@/lib/tauri", async (original) => ({ ...(await original<typeof import("@/lib/tauri")>()), isTauri: () => false, ...keys }));

import { SettingsModal } from "@/components/SettingsModal";
import { draftPrefix } from "@/lib/draft-storage";
import { setLocale } from "@/lib/i18n";
import { saveChanges, updateSettings } from "@/lib/settings-store";
import { loadSettings } from "@/lib/storage";
import type { AppSettings } from "@/lib/types";
import type { UnicrewUpdate } from "@/lib/use-unicrew-update";

const settings: AppSettings = { authMode: "subscription", showActivity: true, advancedMode: false, beginnerMode: false };
const appUpdate: UnicrewUpdate = { info: null, checking: false, installing: false, onCheck: async () => null, onInstall: async () => {}, errorMsg: null, checkFailed: null, progress: "" };
let host: HTMLDivElement;
let root: Root;
const save = vi.fn((_next: AppSettings) => true);
const guard = vi.fn();
const open = async (value = settings) => {
  await act(async () => root.render(<SettingsModal open appUpdate={appUpdate} settings={value} onClose={() => {}} onSave={save} onOpenAiGuard={guard} />));
};
const find = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="setting-${id}"]`)!;
const type = async (value: string) => act(async () => {
  const field = find<HTMLInputElement>("voiceKey");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const blur = async () => act(async () => { find("voiceKey").dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setLocale("ja");
  keys.getApiKeyState.mockResolvedValue(null);
  keys.getOpenAiApiKeyState.mockResolvedValue("device");
  keys.setOpenAiApiKey.mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("押して話すの鍵は、打ち直したときだけ保存し、もう一方の鍵には触らない", async () => {
  await open();
  expect(find<HTMLInputElement>("voiceKey").value).toBe("");
  expect(find<HTMLInputElement>("voiceKey").dataset.registration).toBe("device");
  await blur();
  expect(keys.setOpenAiApiKey).not.toHaveBeenCalled();
  await type("after");
  await blur();
  expect(keys.setOpenAiApiKey.mock.calls).toEqual([["after"]]);
  expect(keys.setApiKey).not.toHaveBeenCalled();
});

it("鍵を読めなかったとき、空の欄で上書きしない", async () => {
  keys.getOpenAiApiKeyState.mockRejectedValue(new Error("locked"));
  await open();
  await type("x");
  await type("");
  await blur();
  expect(keys.setOpenAiApiKey).not.toHaveBeenCalled();
});

it("設定から以前の点検履歴を開ける。節を変えた後に一覧や削除の確認は残さない", async () => {
  const previous = { jobId: "previous-job", profileId: "public", site: "https://example.org", expiresAt: 20,
    ok: false, url: "https://example.org/old", reason: "timeout", attemptedAt: 10 };
  const key = "unicrew.site-inspection.v1";
  localStorage.setItem(key, JSON.stringify([previous]));
  await open();
  const go = (page: string) => act(async () =>
    host.querySelector<HTMLButtonElement>('[data-settings-page="' + page + '"]')!.click());
  await go("preview");
  expect(host.textContent).not.toContain(previous.url);
  await act(async () => find("inspectionHistory").click());
  expect(host.textContent).toContain(previous.url);
  const remove = [...host.querySelectorAll<HTMLButtonElement>(".uci-archive button")]
    .find(button => button.textContent === "すべて消す")!;
  await act(async () => remove.click());
  expect(host.textContent).toContain("確認して消す");
  await go("general");
  await go("preview");
  expect(host.textContent).not.toContain(previous.url);
  expect(host.textContent).not.toContain("確認して消す");
  expect(localStorage.getItem(key)).toEqual(JSON.stringify([previous]));
});

it("設定をまとめて戻しても、保存してある書きかけは消えず、次に開いたときにも残る", async () => {
  updateSettings({ notifyOnDone: true, rememberDrafts: true });
  const saved = loadSettings();
  const drafts = ["one", "two"].map((id) => draftPrefix + JSON.stringify([id, "lead"]));
  for (const key of drafts) localStorage.setItem(key, key + "の書きかけ");
  save.mockImplementationOnce((next) => saveChanges(saved, next).ok);
  await open(saved);
  const all = [...host.querySelectorAll("button")].find((button) => button.textContent === "表示中の項目をすべて戻す")!;
  const hint = all.parentElement!.textContent;
  await act(async () => all.click());
  expect(drafts.map((key) => localStorage.getItem(key))).toEqual(drafts.map((key) => key + "の書きかけ"));
  expect(loadSettings().rememberDrafts).toBe(true);
  expect(loadSettings().notifyOnDone).toBeUndefined();
  expect(ask.mock.calls).toEqual([["次の設定を既定に戻しますか？\n終わったら知らせる"]]);
  expect(hint).toContain("「書きかけの文を次回も開く」、保存した鍵、会話は変わりません");
});

it("前のチャットの設定は画面に出さず、オン・オフはトグルとして読み上げる", async () => {
  await open();
  expect(document.querySelector('[data-testid="setting-beginnerMode"]')).toBeNull();
  const boxes = [...document.querySelectorAll<HTMLInputElement>('.settings-body input[type="checkbox"]')];
  expect(boxes.length).toBeGreaterThan(5);
  expect(boxes.filter((box) => box.getAttribute("role") !== "switch").map((box) => box.outerHTML.slice(0, 80))).toEqual([]);
});

it("右Alt の短押しは Windows で出し、オフだけを保存する。声を外へ出さない人には出さない", async () => {
  const agent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0)");
  await open();
  const box = find<HTMLInputElement>("pttTap");
  expect(box.checked).toBe(true);
  await act(async () => box.click());
  expect(save.mock.calls[0][0]).toEqual({ ...settings, pttTap: false });
  await act(async () => root.render(<SettingsModal open appUpdate={appUpdate} settings={{ ...settings, voiceInput: "local" }} onClose={() => {}} onSave={save} />));
  expect(find("pttTap")).toBeNull();
  agent.mockReturnValue("Mozilla/5.0 (Macintosh)");
  await open();
  expect(find("pttTap")).toBeNull();
  agent.mockRestore();
});

it("AI の守りを開くときは、打ち直した鍵を書いてから移る", async () => {
  await open();
  await type("after");
  await act(async () => find("aiGuard").click());
  expect(keys.setOpenAiApiKey).toHaveBeenCalledWith("after");
  expect(guard).toHaveBeenCalledTimes(1);
});

it("新しい版の知らせから開くと、更新の欄へ移って入れるボタンが出る", async () => {
  Element.prototype.scrollIntoView ??= () => {};
  const found: UnicrewUpdate = { ...appUpdate, info: { available: true, version: "9.9.9", body: "", __token: 1 } };
  await act(async () => root.render(<SettingsModal open showUpdate appUpdate={found} settings={settings} onClose={() => {}} onSave={save} />));
  expect(document.activeElement).toBe(find("selfUpdate"));
  expect(find("selfUpdate").closest("section")!.textContent).toContain("9.9.9");
});


it("各ページだけを表示し、ページ移動で書きかけの設定や入力先を失わない", async () => {
  await open();
  const sections = Array.from(host.querySelectorAll<HTMLElement>("[data-settings-sec]"));
  const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>(".settings-page-links button"));
  expect(sections.length).toBe(buttons.length);
  expect(sections.length).toBeGreaterThan(15);
  const key = find<HTMLInputElement>("voiceKey");
  await type("draft");
  // 一覧の並び（まとまりごと）と本文の並びは同じでなくてよい。ボタンの名前の節だけが見える
  expect(new Set(buttons.map((b) => b.dataset.settingsPage))).toEqual(new Set(sections.map((s) => s.dataset.settingsSec)));
  for (const button of buttons) {
    await act(async () => button.click());
    expect(sections.filter((s) => !s.hidden).map((s) => s.dataset.settingsSec)).toEqual([button.dataset.settingsPage]);
    expect(button.getAttribute("aria-current")).toBe("true");
  }
  expect(find("voiceKey")).toBe(key);
  expect(key.value).toBe("draft");
  // 窓の大きさは CSS の .settings-panel で決める（幅と高さは scripts/verify_settings_frame.py が実画面で測る）。
  expect(host.querySelector(".settings-body")!.closest(".settings-main")!.parentElement!.parentElement!.className).toContain("settings-panel");
});

it("閉じたあと、開く前にフォーカスがあった所へ戻る（開いた直後の検索の欄の自動フォーカスを、開いた所と取り違えない）", async () => {
  const outside = document.createElement("button");
  document.body.append(outside);
  const render = (open: boolean) => act(async () => root.render(<SettingsModal open={open} appUpdate={appUpdate} settings={settings} onClose={() => {}} onSave={save} />));
  await render(false);
  outside.focus();
  await render(true);
  expect(document.activeElement).not.toBe(outside);
  await render(false);
  await act(async () => { await new Promise((done) => requestAnimationFrame(() => done(null))); });
  expect(document.activeElement).toBe(outside);
  outside.remove();
});
