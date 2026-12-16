import React, { act, createRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CodexPlaceSettings } from "@/components/CodexPlaceSettings";
import { CodexSpeedSettings } from "@/components/CodexSpeedSettings";
import { ModelListSettings } from "@/components/ModelListSettings";
import { NewChatSettings } from "@/components/NewChatSettings";
import { ChatComposer } from "@/components/office/ChatComposer";
import { ModelPicker, useTurnModel } from "@/components/office/ModelPicker";
import { useComposerReferences } from "@/components/office/useComposerReferences";
import { useModelCatalog } from "@/components/office/useModelCatalog";
import { setLocale } from "@/lib/i18n";
import { emptyRun } from "@/lib/office/engine";
import type { ModelChoice } from "@/lib/office/model-options";
import { sharedStartKey } from "@/lib/office/new-chat";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { forgetWslCatalogs, keepCatalog, catalogRound, keptCatalog } from "@/lib/office/wsl-catalog";
import { updateSettings } from "@/lib/settings-store";
import { loadSettings } from "@/lib/storage";
import type { AppSettings } from "@/lib/types";

const tauri = vi.hoisted(() => ({ wslDistros: vi.fn(), codexWslStatus: vi.fn(), agentModelCatalog: vi.fn(), referenceNames: vi.fn() }));
const env = vi.hoisted(() => ({ desktop: false, ask: vi.fn(), invoke: vi.fn() }));
vi.mock("@/lib/tauri", async (original) => ({ ...await original<typeof import("@/lib/tauri")>(), ...tauri, isTauri: () => env.desktop }));
vi.mock("@/lib/ask-user", () => ({ askUser: env.ask }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: env.invoke }));
const models = { version: "0.177.3", models: [{ id: "gpt-6.3-astra", efforts: ["low"], fast: true }] };
const astra: ModelChoice = { model: "gpt-6.3-astra" };

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const draw = (element: React.ReactNode) => act(async () => root.render(element));
const pick = () => host.querySelector<HTMLSelectElement>('[data-testid="setting-codexWsl"]');
const choose = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(pick(), value);
  pick()!.dispatchEvent(new Event("change", { bubbles: true }));
});
const button = (text: string) => [...host.querySelectorAll("button")].find((el) => el.textContent === text);
function Place({ start }: { start?: unknown }) {
  const [settings, setSettings] = useState({ codexWsl: start } as AppSettings);
  return <><CodexPlaceSettings settings={settings} onChange={setSettings} /><output>{JSON.stringify(settings)}</output></>;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
  localStorage.clear();
  forgetWslCatalogs();
  env.desktop = false;
  env.ask.mockResolvedValue(true);
  setLocale("ja");
  tauri.wslDistros.mockResolvedValue(["Ubuntu", "Debian"]);
  tauri.codexWslStatus.mockResolvedValue({ found: true, version: "codex-cli 0.177.3", login: "ok" });
  tauri.agentModelCatalog.mockResolvedValue(null);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("WSL が無い PC では出さず、開いただけでは WSL の中を見にいかない", async () => {
  tauri.wslDistros.mockRejectedValueOnce(new Error("none"));
  await draw(<Place />);
  expect(pick()).toBeNull();
  await draw(<Place key="2" start="Ubuntu" />);
  expect(pick()!.value).toBe("Ubuntu");
  expect(tauri.codexWslStatus).not.toHaveBeenCalled();
  await act(async () => button("使えるか確かめる")!.click());
  expect(tauri.codexWslStatus).toHaveBeenCalledWith("Ubuntu");
  expect(host.textContent).toContain("使えます（codex-cli 0.177.3）");
});

it("選ぶと確かめ、入っていない・ログインしていないときは打つ1行を出す。前に選んだ場所の返事は出さない", async () => {
  let late!: (value: unknown) => void;
  tauri.codexWslStatus.mockReturnValueOnce(new Promise((done) => { late = done; }));
  await draw(<Place />);
  await choose("Ubuntu");
  expect(host.textContent).toContain("確かめています");
  tauri.codexWslStatus.mockResolvedValueOnce({ found: false, version: null, login: "unknown" });
  await choose("Debian");
  expect(host.querySelector("output")!.textContent).toContain('"codexWsl":"Debian"');
  expect(host.querySelector("code")!.textContent).toContain("chatgpt.com/codex/install.sh");
  await act(async () => late({ found: true, version: "old", login: "ok" }));
  expect(host.textContent).not.toContain("使えます");
  tauri.codexWslStatus.mockResolvedValueOnce({ found: true, version: "1", login: "no" });
  await act(async () => button("もう一度確認")!.click());
  expect(host.querySelector("code")!.textContent).toBe("codex login");
  await choose("");
  expect(host.querySelector("output")!.textContent).toBe("{}");
});

it("消えた名前は残して知らせ、読めない値は選び直しを頼む", async () => {
  await draw(<Place start="Gone" />);
  expect(pick()!.value).toBe("Gone");
  expect(host.textContent).toContain("「Gone」が WSL に見つかりません");
  await draw(<Place key="2" start="--exec" />);
  expect(pick()!.getAttribute("aria-invalid")).toBe("true");
  expect(host.textContent).not.toContain("--exec ");
  expect(button("使えるか確かめる")).toBeUndefined();
});

it("WSL の一覧を待つ間も保存済みの名前を選んだ表示にし、返事が無いだけなら消えたとは言わない", async () => {
  let answer!: (names: string[]) => void;
  tauri.wslDistros.mockReturnValueOnce(new Promise((done) => { answer = done; }));
  await draw(<Place start="Ubuntu" />);
  expect(pick()!.value).toBe("Ubuntu");
  expect(pick()!.selectedOptions[0].textContent).toBe("WSL（Ubuntu）");
  await act(async () => answer(["Ubuntu", "Debian"]));
  expect(pick()!.value).toBe("Ubuntu");
  expect(pick()!.options).toHaveLength(3);
  tauri.wslDistros.mockRejectedValueOnce(new Error("no answer"));
  await draw(<Place key="2" start="Ubuntu" />);
  expect(pick()!.value).toBe("Ubuntu");
  expect(host.textContent).toContain("WSL が返事をしません");
  expect(host.textContent).not.toContain("見つかりません");
  await act(async () => button("使えるか確かめる")!.click());
  expect(pick()!.options).toHaveLength(3);
});

it("入力欄のそばに、WSL で動くことと、送れない理由を出す。戻しても書いた文は残る", async () => {
  updateSettings({ codexWsl: "Ubuntu" });
  const noop = () => {};
  const composer = (place: React.ComponentProps<typeof ChatComposer>["place"]) => <ChatComposer input={createRef()} place={place}
    voice={{ identity: "x", name: "相手", setDraft: noop }} files={null} model={null} sendBlocked={!!place?.block} send={noop}><textarea defaultValue="書きかけ" /></ChatComposer>;
  await draw(composer({ name: "Ubuntu", block: null }));
  expect(host.querySelector("[data-room-outside]")!.textContent).toContain("WSL（Ubuntu）");
  expect(host.querySelector("[data-place-block]")).toBeNull();
  await draw(composer({ name: "Ubuntu", block: "worktree" }));
  expect(host.querySelector("[data-place-block]")!.textContent).toContain("専用の作業フォルダ");
  // すべての会話に効くことと、新しい会話になることを、押した後に1回確かめる
  env.ask.mockResolvedValueOnce(false);
  await act(async () => button("この PC に戻す")!.click());
  expect(env.ask.mock.calls[0][0]).toMatch(/すべての会話に効きます。.*次の依頼から新しい会話/);
  expect(loadSettings().codexWsl).toBe("Ubuntu");
  // 答えを待つ間に設定で選び直していたら、そちらを残す
  env.ask.mockImplementationOnce(async () => { updateSettings({ codexWsl: "Debian" }); return true; });
  await act(async () => button("この PC に戻す")!.click());
  expect(loadSettings().codexWsl).toBe("Debian");
  await act(async () => button("この PC に戻す")!.click());
  expect(loadSettings().codexWsl).toBeUndefined();
  expect(host.querySelector("textarea")!.value).toBe("書きかけ");
  await draw(composer({ block: null }));
  expect(host.querySelector("[data-room-outside]")).toBeNull();
});

it("モデルの一覧は動かす場所ごとに読み、題名などは今までどおりこの PC の物を読む", async () => {
  const List = ({ provider = "codex", onPc = false }) => { useModelCatalog(provider, astra, false, onPc); return null; };
  await draw(<List />);
  expect(tauri.agentModelCatalog).toHaveBeenLastCalledWith("codex", undefined, undefined);
  await act(async () => { updateSettings({ codexWsl: "Ubuntu" }); });
  expect(tauri.agentModelCatalog).toHaveBeenLastCalledWith("codex", undefined, "Ubuntu");
  await draw(<List key="pc" onPc />);
  expect(tauri.agentModelCatalog).toHaveBeenLastCalledWith("codex", undefined, undefined);
  await draw(<List key="claude" provider="claude" />);
  expect(tauri.agentModelCatalog).toHaveBeenLastCalledWith("claude", undefined, undefined);
});

const reads = (place?: string) => tauri.agentModelCatalog.mock.calls.filter((call) => call[0] === "codex" && call[2] === place).length;
function Desk({ choice = astra }: { choice?: ModelChoice }) {
  const [office] = useState(() => {
    const made = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
    made.staff[0].provider = "codex";
    return made;
  });
  const control = useTurnModel(office, emptyRun(office), { ...loadSettings(), authMode: "subscription" }, office.staff[0], choice);
  return <ChatComposer input={createRef()} place={control.place} voice={{ identity: "x", name: "相手", setDraft: () => {} }} files={null}
    model={<ModelPicker office={office} staff={office.staff[0]} normal={null} value={choice} catalog={control.catalog} once={{ picked: choice, setPicked: () => {} }} />}
    sendBlocked={control.catalog.loading || !control.catalog.ready || !!control.place.block} send={() => {}}><textarea /></ChatComposer>;
}

it("WSL の一覧は会話を開き直しても使い回し、待つ間は理由を出す。読み直すのは頼まれたときだけ", async () => {
  updateSettings({ codexWsl: "Ubuntu" });
  let answer!: (value: unknown) => void;
  tauri.agentModelCatalog.mockReturnValueOnce(new Promise((done) => { answer = done; }));
  await draw(<Desk />);
  expect(host.textContent).toContain("WSL を起こして、使えるモデルを確かめています。1分ほど");
  await act(async () => answer(models));
  expect(host.textContent).not.toContain("1分ほど");
  for (const key of ["b", "c"]) {
    await draw(<Desk key={key} />);
    expect(host.textContent).not.toContain("1分ほど");
  }
  // 選ぶ窓を開いただけでは読み直さない
  await act(async () => host.querySelector<HTMLButtonElement>("[data-model-trigger]")!.click());
  expect(host.querySelector('[data-model-id="gpt-6.3-astra"]')).not.toBeNull();
  expect(reads("Ubuntu")).toBe(1);
  tauri.agentModelCatalog.mockResolvedValueOnce({ ...models, models: [] });
  await act(async () => button("再確認")!.click());
  expect(reads("Ubuntu")).toBe(2);
  // 消えたモデルは、使い回した一覧でも選べないまま
  expect(host.querySelector('[data-model-id="gpt-6.3-astra"]')).toBeNull();
  await draw(<Desk key="d" />);
  expect(reads("Ubuntu")).toBe(2);
  expect(host.textContent).toContain("選び直してください");
});

it("この PC の一覧は使い回さず、今までどおり開くたびに読む", async () => {
  tauri.agentModelCatalog.mockResolvedValue(models);
  await draw(<Desk />);
  await draw(<Desk key="2" />);
  expect(reads()).toBe(2);
  await act(async () => host.querySelector<HTMLButtonElement>("[data-model-trigger]")!.click());
  expect(reads()).toBe(3);
  // 読めない保存値は、一覧を読む前から選び直しを頼む（今までどおり）
  const Broken = () => <ModelPicker provider="codex" normal={null} value={null} catalog={useModelCatalog("codex", null)} />;
  await draw(<Broken />);
  expect(host.querySelector('[role="status"]')!.textContent).toContain("選び直してください");
});

it("WSL から一覧を読めないときは、WSL が原因と分かる文と次の手順を出し、モデルの選び直しは頼まない", async () => {
  updateSettings({ codexWsl: "Ubuntu" });
  tauri.agentModelCatalog.mockRejectedValueOnce(new Error("CODEX_WSL_MISSING"));
  await draw(<Desk />);
  expect(host.querySelector("[data-place-block]")!.textContent).toContain("WSL の Codex を確かめられませんでした。設定の「Codex を動かす場所」");
  expect(host.textContent).not.toContain("選び直してください");
  expect(button("この PC に戻す")).toBeDefined();
  // 読めなかった結果は使い回さない
  tauri.agentModelCatalog.mockResolvedValueOnce(models);
  await act(async () => button("再確認")!.click());
  expect(host.querySelector("[data-place-block]")).toBeNull();
  expect(reads("Ubuntu")).toBe(2);
});

it("設定の画面は、開いただけでは WSL の一覧を読まない。押すと読み、この PC なら今までどおり開いたときに読む", async () => {
  tauri.agentModelCatalog.mockResolvedValue(models);
  localStorage.setItem(sharedStartKey, JSON.stringify({ agent: { provider: "codex", choice: astra } }));
  const noop = () => {};
  const open = async () => {
    for (const part of host.querySelectorAll("details")) await act(async () => { part.open = true; part.dispatchEvent(new Event("toggle")); });
    await act(async () => host.querySelector<HTMLButtonElement>('[data-list-agent="codex"]')!.click());
  };
  const screen = (key: string) => <React.Fragment key={key}><NewChatSettings part="agent" projectRef={createRef()} /><ModelListSettings />
    <CodexSpeedSettings settings={loadSettings()} onChange={noop} /></React.Fragment>;
  updateSettings({ codexWsl: "Ubuntu" });
  await draw(screen("wsl"));
  await open();
  expect(host.querySelector("[data-model-trigger]")).not.toBeNull();
  expect(reads("Ubuntu")).toBe(0);
  expect(host.querySelectorAll("[data-wsl-catalog]")).toHaveLength(2);
  expect(host.textContent).not.toContain("選び直してください");
  await act(async () => button("使えるか確かめる")!.click());
  expect(reads("Ubuntu")).toBe(1);
  expect(host.textContent).toContain("速くできるモデル：gpt-6.3-astra");
  expect(host.querySelector('[data-list-model="gpt-6.3-astra"]')).not.toBeNull();
  await act(async () => { updateSettings({ codexWsl: undefined }); });
  tauri.agentModelCatalog.mockClear();
  await draw(screen("pc"));
  await open();
  expect(reads()).toBeGreaterThan(0);
});

it("「もう一度確認」の後は、使い回していた WSL の一覧を捨てる。この PC の Codex の更新・導入・ログアウトでは捨てない", async () => {
  const keep = () => keepCatalog("Ubuntu", { version: "1.0.0", models: [] }, catalogRound());
  keep();
  await draw(<Place start="Ubuntu" />);
  expect(keptCatalog("Ubuntu")).toBeDefined();
  await act(async () => button("使えるか確かめる")!.click());
  expect(keptCatalog("Ubuntu")).toBeUndefined();
  // 読み直しを頼む前に読み始めた結果は、後から届いても残さない
  const before = catalogRound();
  forgetWslCatalogs();
  keepCatalog("Ubuntu", { version: "1.0.0", models: [] }, before);
  expect(keptCatalog("Ubuntu")).toBeUndefined();
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  const real = await vi.importActual<typeof import("@/lib/tauri")>("@/lib/tauri");
  for (const run of [() => real.updateCli("codex"), () => real.installCodex(), () => real.providerLogout("codex")]) {
    keep();
    await run();
    expect(keptCatalog("Ubuntu")).toBeDefined();
  }
});

it("WSL のときの $ の候補は、作業フォルダの中のスキルだけにする", async () => {
  env.desktop = true;
  tauri.referenceNames.mockResolvedValue({ entries: [{ name: "in-folder", kind: "project" }, { name: "on-pc", kind: "user" }], truncated: false });
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
  office.staff[0].provider = "codex";
  function Box() {
    const [box] = useState(() => createRef<HTMLTextAreaElement>());
    const [value, setValue] = useState("");
    const refs = useComposerReferences({ box, office, staff: office.staff[0], value, setValue });
    return <div>{refs.menu}<textarea ref={box} value={value} {...refs.props} onKeyDown={refs.keyDown} /></div>;
  }
  const names = async () => {
    const field = host.querySelector("textarea")!;
    await act(async () => {
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "$");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await new Promise((done) => setTimeout(done, 160)); });
    return [...host.querySelectorAll('[role="option"] bdi')].map((el) => el.textContent);
  };
  await draw(<Box />);
  expect(await names()).toEqual(["in-folder", "on-pc"]);
  await act(async () => { updateSettings({ codexWsl: "Ubuntu" }); });
  await draw(<Box key="wsl" />);
  expect(await names()).toEqual(["in-folder"]);
});
