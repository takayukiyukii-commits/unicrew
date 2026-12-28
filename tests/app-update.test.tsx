// 新しい版の知らせは設定を開かなくても見えるか。入れ替え・終了の前に、途切れる作業を知らせるか。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const off = vi.hoisted(() => () => null);
vi.mock("@/components/ExplorerPanel", () => ({ ExplorerPanel: off, useExplorerOverlay: () => false }));
vi.mock("@/lib/worktree-window", () => ({ registerWindow: (ready: () => void) => { ready(); return () => {}; } }));
vi.mock("@/components/useStarPrompt", () => ({ useStarPrompt: () => {} }));
vi.mock("@/components/CommandPalette", () => ({
  CommandPalette: ({ commands }: { commands: import("@/lib/commands").Command[] }) => {
    const item = commands.find((c) => c.id === "app.update");
    return <button type="button" data-testid="palette-update" onClick={() => void item?.run()}>{item?.label}</button>;
  },
}));
vi.mock("@/components/AddonsSection", () => ({ AddonsSection: off }));
vi.mock("@/components/SettingsModal", () => ({
  SettingsModal: ({ open, showUpdate, appUpdate }: { open: boolean; showUpdate?: boolean; appUpdate: { info: { version: string } | null } }) =>
    open ? <div data-testid="settings" data-update={showUpdate}>{appUpdate.info?.version}</div> : null,
}));
vi.mock("@/components/FreeModeWizard", () => ({ FreeModeWizard: off }));
vi.mock("@/components/Walkthrough", () => ({ Walkthrough: off }));
vi.mock("@/components/WhatsNewModal", () => ({ WhatsNewModal: off }));
vi.mock("@/components/LanguagePickerModal", () => ({ LanguagePickerModal: off }));
vi.mock("@/components/TrustPromptModal", () => ({ TrustPromptModal: off }));
vi.mock("@/components/UniMcpModal", () => ({ UniMcpModal: off }));
vi.mock("@/components/RoutinesModal", () => ({ RoutinesModal: off }));
vi.mock("@/components/RemoteControlModal", () => ({ RemoteControlModal: off }));
vi.mock("@/components/FeedbackCard", () => ({ FeedbackCard: off }));
vi.mock("@/components/PushToTalk", () => ({ PushToTalk: off }));
vi.mock("@/components/AiGuardModal", () => ({ AiGuardModal: off }));
vi.mock("@/components/TerminalPanes", () => ({ TerminalPanes: off }));
vi.mock("@/components/RunnerView", () => ({ default: off }));
// 会話が開いている画面：一覧を広げたとき（tools）と、たたんだとき（menu だけ）を切り替える。
const list = vi.hoisted(() => ({ open: true }));
vi.mock("@/components/office/OfficeView", () => ({
  default: function Office({ navigation, onConversationChange }: { navigation?: { menu: React.ReactNode; tools: React.ReactNode }; onConversationChange: (id: string) => void }) {
    React.useEffect(() => onConversationChange("c1"), [onConversationChange]);
    return <div data-testid="office">{navigation?.menu}{list.open && navigation?.tools}</div>;
  },
}));
vi.mock("@/lib/provider-probe", async (original) => ({ ...await original<object>(), anyProviderSetUp: async () => true }));
vi.mock("@/lib/telemetry", () => ({ sendLaunchPing: vi.fn() }));
vi.mock("@/lib/app-version", () => ({ useAppVersion: () => "0.10.0" }));
vi.mock("@/lib/walkthrough", () => ({ isWalkthroughDone: () => true, resetWalkthrough: vi.fn() }));

const native = vi.hoisted(() => ({
  risks: [] as string[] | Error,
  invoke: vi.fn(),
  confirm: vi.fn(),
  relaunch: vi.fn(),
  editor: null as object | null,
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  update: { available: true, version: "9.9.9", body: "", download: vi.fn(), install: vi.fn(), downloadAndInstall: vi.fn() },
  check: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...await original<object>(), invoke: native.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async (name: string, run: (event: { payload: unknown }) => void) => {
  native.listeners.set(name, run);
  return () => { native.listeners.delete(name); };
} }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ WebviewWindow: { getByLabel: async () => native.editor } }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: native.confirm }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: native.relaunch }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: native.check }));

import Page from "@/app/page";
import { QuitShortcut } from "@/components/QuitShortcut";
import { setLocale } from "@/lib/i18n";
import { resetNoticesForTest } from "@/lib/notices";
import { askUser } from "@/lib/ask-user";
import { dropEdit, editKey, putEdit } from "@/lib/office/file-edits";
import { recording } from "@/lib/page-recording";
import { __resetThreadStoreForTest } from "@/lib/storage";
import { useUnicrewUpdate } from "@/lib/use-unicrew-update";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
window.matchMedia ??= (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
const realTimeout = setTimeout;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  localStorage.clear();
  __resetThreadStoreForTest(null);
  setLocale("ja");
  resetNoticesForTest();
  list.open = true;
  native.risks = [];
  native.editor = null;
  native.listeners.clear();
  native.check.mockReset().mockResolvedValue(native.update);
  native.invoke.mockImplementation(async (name: string) => {
    if (name === "desktop_access") return { mode: "existing" };
    if (name === "threads_load_all") return { threads: [], broken: [] };
    if (name !== "quit_risks") return null;
    if (native.risks instanceof Error) throw native.risks;
    return native.risks;
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  __resetThreadStoreForTest(null);
  vi.useRealTimers();
  vi.clearAllMocks();
});
const desktop = () => { (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ =
  { metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } }; };
const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** 読み込み（import）を待つ分は、時計を止めたままでは進まない。 */
const settle = async (done: () => boolean) => {
  for (let n = 0; n < 250 && !done(); n++) {
    await act(async () => { await new Promise<void>((next) => { realTimeout(next, 5); }); await vi.advanceTimersByTimeAsync(0); });
  }
  expect(done(), document.body.textContent!.slice(-300)).toBe(true);
};
const visible = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)].find((el) => !el.closest(".hidden"));
const button = (name: string) => {
  const found = [...document.querySelectorAll("button")].find((el) => !el.closest(".hidden") &&
    (el.textContent === name || el.getAttribute("aria-label") === name));
  expect(found, name).toBeDefined();
  return found!;
};
const key = (name: string) => act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: name, ctrlKey: true, bubbles: true })); });

describe("新しい版の知らせ", () => {
  const mount = () => act(async () => root.render(<Page />));
  const locked = async () => {
    desktop();
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    native.invoke.mockImplementation(async (name: string) => {
      if (name === "desktop_access") return {mode:"required"};
      if (name === "owner_link") return {available:true,signed:false};
      if (name === "quit_risks") return native.risks;
      if (name === "threads_flush") return;
      throw new Error("DESKTOP_SIGN_IN_REQUIRED");
    });
    await mount();
    await settle(() => !!visible("[data-desktop-login]"));
    expect(visible("[data-login-update]")).toBeDefined();
  };
  it("初回のサインイン前に自動で新版を知らせ、本人の操作だけで既存の保存確認と更新を行う", async () => {
    await locked();
    await wait(3100);
    await settle(() => !!visible("[data-login-install]"));
    expect(visible("[data-login-update]")!.textContent).toContain("9.9.9");
    expect(native.update.download).not.toHaveBeenCalled();
    await act(async () => visible("[data-login-install]")!.click());
    await settle(() => native.relaunch.mock.calls.length === 1);
    expect(native.check).toHaveBeenCalledTimes(1);
    expect(native.invoke.mock.calls.some(([name])=>name==="threads_flush")).toBe(true);
    expect(native.invoke.mock.calls.some(([name])=>name==="threads_load_all")).toBe(false);
    expect(native.update.install).toHaveBeenCalledTimes(1);
  });
  it("サインイン前の取得失敗を最新版と扱わない。やり直して最新版なら入れ替えを出さない", async () => {
    native.check.mockRejectedValueOnce(new Error("OFFLINE")).mockResolvedValueOnce(null);
    await locked();
    await act(async () => visible("[data-login-check]")!.click());
    await settle(() => !!visible("[data-login-update] [role=alert]"));
    expect(visible("[data-login-install]")).toBeUndefined();
    await act(async () => visible("[data-login-check]")!.click());
    await settle(() => !!visible("[data-login-update] [role=status]")?.textContent);
    expect(visible("[data-login-update] [role=alert]")).toBeUndefined();
    expect(visible("[data-login-install]")).toBeUndefined();
    expect(native.update.install).not.toHaveBeenCalled();
  });
  const openBand = async () => {
    desktop();
    await mount();
    await wait(3_100);
    await settle(() => !!visible("[data-update-band]"));
  };

  it("会話の画面で設定を開かなくても見え、押すと更新の欄が開く。確認は1回だけ", async () => {
    await openBand();
    expect(visible("[data-update-band]")!.textContent).toContain("9.9.9");
    expect(visible("[data-testid=settings]")).toBeUndefined();
    expect(native.check).toHaveBeenCalledTimes(1);
    await act(async () => visible("[data-update-band]")!.querySelector("button")!.click());
    expect(visible("[data-testid=settings]")!.dataset.update).toBe("true");
    expect(visible("[data-testid=settings]")!.textContent).toBe("9.9.9");
    expect(native.check).toHaveBeenCalledTimes(1);
  });

  it("閉じた帯は同じ版では出さず、印は一覧をたたんでも、どの画面でも残る", async () => {
    await openBand();
    await act(async () => [...visible("[data-update-band]")!.querySelectorAll("button")].at(-1)!.click());
    expect(visible("[data-update-band]")).toBeUndefined();
    expect(host.querySelectorAll('[data-testid="office"] [data-update-dot]')).toHaveLength(2);
    for (const name of ["ターミナル", "RUNner"]) {
      const target = visible(`button[aria-label^="${name}"]`);
      expect(target, name).toBeDefined();
      await act(async () => target!.click());
      expect(visible("[data-update-button]"), name).toBeDefined();
      expect(visible("[data-update-band]"), name).toBeUndefined();
    }
    await act(async () => visible("[data-update-button]")!.click());
    expect(visible("[data-testid=settings]")!.dataset.update).toBe("true");
    // 起動し直しても、同じ版の帯は出さない
    await act(async () => root.unmount());
    root = createRoot(host);
    list.open = false;
    await mount();
    await wait(3_100);
    await settle(() => native.check.mock.calls.length === 2 && !!host.querySelector("[data-update-dot]"));
    expect(host.querySelectorAll('[data-testid="office"] [data-update-dot]')).toHaveLength(1);
    expect(visible("[data-update-band]")).toBeUndefined();
    // 次の版が出たら、また出す
    native.check.mockResolvedValue({ ...native.update, version: "9.9.10" });
    await act(async () => root.unmount());
    root = createRoot(host);
    await openBand();
    expect(visible("[data-update-band]")!.textContent).toContain("9.9.10");
  });

  it("パレットから確認でき、最新・失敗・新しい版が画面で分かる", async () => {
    desktop();
    native.check.mockResolvedValue(null);
    await mount();
    const press = () => act(async () => visible("[data-testid=palette-update]")!.click());
    expect(visible("[data-testid=palette-update]")!.textContent).toBe("アップデートを確認");
    await press();
    await settle(() => document.body.textContent!.includes("最新版です（v0.10.0）"));
    native.check.mockRejectedValue(new Error("offline"));
    await press();
    await settle(() => document.body.textContent!.includes("更新の確認に失敗"));
    native.check.mockResolvedValue(native.update);
    await press();
    await settle(() => !!visible("[data-update-band]"));
    expect(visible("[data-testid=palette-update]")!.textContent).toContain("9.9.9");
    await press();
    expect(visible("[data-testid=settings]")!.dataset.update).toBe("true");
  });

  it("ヘルプのメニューにも確認がある", async () => {
    await mount();
    await act(async () => visible('button[aria-label^="ターミナル"]')!.click());
    await act(async () => button("ヘルプ").click());
    expect([...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent)).toContain("アップデートを確認");
    await key("Escape");
  });
});

describe("更新の入れ替え", () => {
  let app: ReturnType<typeof useUnicrewUpdate>;
  beforeEach(() => { app = undefined!; });
  function Update() { app = useUnicrewUpdate(); return <p>{app.progress}</p>; }
  const ready = async () => {
    desktop();
    await act(async () => root.render(<><Update /><div id="work" /></>));
    await wait(3_100);
    await settle(() => !!app?.info?.available);
  };
  const install = async () => {
    let done = false;
    await act(async () => { void app.onInstall().then(() => { done = true; }); });
    await settle(() => done);
  };
  const calls = () => [native.update.download, native.update.install, native.relaunch].map((f) => f.mock.calls.length);

  it("動いている作業が無ければ、聞かずに入れ替える", async () => {
    await ready();
    await install();
    expect(native.confirm).not.toHaveBeenCalled();
    expect(calls()).toEqual([1, 1, 1]);
  });

  it("空き容量が戻った後の更新で失敗した会話だけを書き直す。再失敗なら更新しない", async () => {
    await ready();
    const store = await import("@/lib/storage");
    let writable = false;
    const writes:string[]=[];
    store.__resetThreadStoreForTest(async <T,>(name:string,args?:Record<string,unknown>) => {
      if (name === "threads_load_all") return { threads:[],broken:[],exit_errors:[] } as T;
      if (name === "thread_write") {
        writes.push(String(args?.id));
        if (args?.id === "retry" && !writable) throw new Error("保存先に空きがありません");
      }
      return undefined as T;
    },async () => () => {});
    await store.loadThreadsAsync(true);
    store.saveThreads(["saved","retry"].map(id=>({...store.createThread({}),id})));
    await wait(1);
    await install();
    expect(app.errorMsg).toContain("保存を確認できない");
    expect(calls()).toEqual([1,0,0]);
    expect(writes).toEqual(["saved","retry","retry"]);
    writable=true;
    await install();
    expect(writes).toEqual(["saved","retry","retry","retry"]);
    expect(calls()).toEqual([1,1,1]);
  });

  it("過去の会話の保存失敗や確認中の新しい書き込みで更新を止め、次回は保存を再確認する", async () => {
    await ready();
    const store = await import("@/lib/storage");
    const previous = native.invoke.getMockImplementation()!;
    for (const reason of ["failed","changed"]) {
      native.invoke.mockImplementation(async (name: string) => {
        if (name === "threads_flush") {
          if (reason === "failed") throw new Error("THREAD_SAVE_FAILED");
          store.saveThreads([store.createThread({})]);
        }
        return previous(name);
      });
      await install();
      expect(app.errorMsg).toContain("保存を確認できない");
      expect(calls()).toEqual([1, 0, 0]);
    }
    native.invoke.mockImplementation(previous);
    await install();
    expect(calls()).toEqual([1, 1, 1]);
  });

  it("動いている AI と書きかけを知らせ、取り消したら入れ替えない。もう一度押しても取り直さない", async () => {
    await ready();
    native.risks = ["agent", "terminal"];
    host.querySelector("#work")!.setAttribute("data-quit-draft", "true");
    native.confirm.mockResolvedValue(false);
    await install();
    for (const word of ["作業中の AI", "ターミナル", "書きかけ"]) expect(native.confirm.mock.calls[0][0]).toContain(word);
    expect(calls()).toEqual([1, 0, 0]);
    expect(native.invoke.mock.calls.map(([name]) => name)).not.toContain("threads_flush");
    native.confirm.mockResolvedValue(true);
    await install();
    expect(calls()).toEqual([1, 1, 1]);
  });

  it.each(["保存中", "切り替え中", "確認の間に増えた"])("%s なら入れ替えない", async (when) => {
    await ready();
    native.confirm.mockResolvedValue(true);
    if (when === "保存中") host.querySelector("#work")!.setAttribute("data-quit-saving", "true");
    else if (when === "切り替え中") native.risks = new Error("QUIT_WRITING");
    else {
      native.risks = ["terminal"];
      native.confirm.mockImplementation(async () => { native.risks = ["agent", "terminal"]; return true; });
    }
    await install();
    expect(calls()).toEqual([1, 0, 0]);
    expect(app.progress).not.toBe("");
  });

  it("調べられないとき・エディターの窓が開いているときも、黙って入れ替えない", async () => {
    await ready();
    native.confirm.mockResolvedValue(false);
    native.risks = new Error("lost");
    await install();
    native.risks = [];
    native.editor = {};
    await install();
    expect(native.confirm).toHaveBeenCalledTimes(2);
    expect(calls()).toEqual([1, 0, 0]);
  });
});

describe("通知領域の終了", () => {
  const ask = async () => {
    desktop();
    await act(async () => root.render(<><QuitShortcut enabled={false} system="pc" /><div id="work" /></>));
    await settle(() => native.listeners.has("tray://quit-requested"));
  };
  const reply = async (id: number, event: string) => {
    await settle(() => native.listeners.has(event));
    await act(async () => native.listeners.get(event)!({ payload: id }));
    await settle(() => native.invoke.mock.calls.some(([name, args]) => name === "answer_tray_quit" && args.id === id));
    return native.invoke.mock.calls.find(([name, args]) => name === "answer_tray_quit" && args.id === id)![1];
  };
  const answer = async (id: number) => (await reply(id, "tray://quit-requested")).ask;
  const close = (id: number) => reply(id, "window://close-requested");

  it("何も動いていなければそのまま終わり、動いていれば書きかけも含めて知らせる", async () => {
    await ask();
    expect(await answer(1)).toBeNull();
    native.risks = ["agent"];
    host.querySelector("#work")!.setAttribute("data-quit-draft", "true");
    const { body } = await answer(2);
    for (const word of ["作業中の AI", "書きかけ", "終了しますか"]) expect(body).toContain(word);
    // 保存の途中でも「終われない」にはせず、知らせて本人が選ぶ
    native.risks = new Error("QUIT_WRITING");
    expect(await answer(3)).not.toBeNull();
  });

  it("常駐を切った人の×も、欄を閉じた後の書きかけまで確かめる。途切れるものが無ければ聞かない", async () => {
    await ask();
    native.risks = ["preview"];
    expect(await close(1)).toMatchObject({ ask: null, stay: false });
    const request = { workspace: "D:/w", file: "案.txt", label: "案.txt", comparison: "document" } as const;
    putEdit(request, "前", "後");
    const { body } = (await close(2)).ask;
    // 「終了する」で全部終えるので、資料の窓が閉じることも伝える
    for (const word of ["まだ保存していない変更", "資料の別窓", "終了しますか"]) expect(body).toContain(word);
    dropEdit(editKey(request));
    expect((await close(3)).ask).toBeNull();
    // 録画の側が×を止めている間は、もう1つの確認を出さずに残る
    const holding = vi.spyOn(recording, "holdsClose").mockReturnValue(true);
    native.risks = ["agent"];
    expect(await close(4)).toMatchObject({ ask: null, stay: true });
    holding.mockRestore();
    expect((await close(5)).ask.body).toContain("作業中の AI");
  });
});

it("デスクトップ版の window.confirm は答えを待たないので、確認には使わない", async () => {
  desktop();
  const replaced = vi.fn(async () => true);
  vi.stubGlobal("confirm", replaced);
  native.confirm.mockResolvedValue(false);
  expect(await askUser("止めますか", { ok: "a", cancel: "b" })).toBe(false);
  expect(replaced).not.toHaveBeenCalled();
});
