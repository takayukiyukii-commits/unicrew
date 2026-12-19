// 「プロジェクトを始める」の窓：最初の AI を使える物から選び、使えないときはその場で準備へ行けるか。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OfficeSetup } from "@/components/office/OfficeDialogs";
import { setLocale } from "@/lib/i18n";
import { sharedStartKey } from "@/lib/office/new-chat";
import { updateSettings } from "@/lib/settings-store";

type State = "ready" | "login" | "none" | "error";
const pc = vi.hoisted(() => ({ is: {} as Record<string, string>, asked: [] as string[], key: null as string | null, hold: undefined as Promise<void> | undefined }));
vi.mock("@/lib/tauri", async (original) => {
  const status = async (id: string) => {
    pc.asked.push(id);
    await pc.hold;
    const state = pc.is[id] ?? "none";
    if (state === "error") throw new Error("調べられない");
    return { installed: state !== "none", logged_in: state === "ready", version: "9.9.9", hint: "", has_api_key_env: false };
  };
  return { ...await original<object>(), isTauri: () => true, agentModelCatalog: async () => null, getApiKeyState: async () => pc.key,
    claudeStatus: () => status("claude"), codexStatus: () => status("codex"), geminiStatus: () => status("gemini"),
    antigravityStatus: () => status("antigravity"), acpCliStatus: (id: string) => status(id) };
});

let host: HTMLDivElement;
let root: Root;
const prepare = vi.fn();
const free = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  setLocale("ja");
  pc.is = {}; pc.asked = []; pc.key = null; pc.hold = undefined;
  prepare.mockReset(); free.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const draw = (covered = false) => act(async () => {
  root.render(<OfficeSetup canCancel onCreate={() => {}} onCancel={() => {}} covered={covered} folder="D:/work" onPrepareAi={prepare} onFreeAi={free} />);
  await new Promise((resolve) => setTimeout(resolve, 20));
});
const open = (is: Record<string, State>) => { pc.is = is; return draw(); };
const chosen = () => host.querySelector("select")!.value;
const trouble = () => host.querySelector("[data-agent-trouble]");
const first = () => host.querySelector("[data-prepare-first]");

it("既定の AI が使えるなら、ほかの AI は調べず何も足さない", async () => {
  await open({ claude: "ready", codex: "ready" });
  expect(chosen()).toBe("claude");
  expect(pc.asked).toEqual(["claude"]);
  expect([trouble(), first()]).toEqual([null, null]);
});

it("Claude が使えなければ、使えると確かめられた AI を先に選ぶ", async () => {
  await open({ claude: "none", gemini: "login", codex: "ready", goose: "ready" });
  expect(chosen()).toBe("codex");
  expect([trouble(), first()]).toEqual([null, null]);
});

it("選んだ AI が使えないときは、理由と「準備する」を出す。始めるのは止めない", async () => {
  await open({ claude: "login", codex: "ready" });
  const select = host.querySelector("select")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "claude");
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(chosen()).toBe("claude");
  expect(trouble()!.textContent).toContain("ログインが要ります");
  expect(first()).toBeNull();
  await act(async () => trouble()!.querySelector("button")!.click());
  expect(prepare).toHaveBeenCalledWith("claude");
  expect([...host.querySelectorAll("button")].find((b) => b.textContent === "会話を始める")!.disabled).toBe(false);
});

it("使える AI が1つも無ければ、先に準備する案内を窓の上に出し、準備を済ませて戻ると消える", async () => {
  await open({});
  expect(first()!.textContent).toContain("先に AI を準備しましょう");
  const [set, freeAi] = first()!.querySelectorAll("button");
  await act(async () => { set.click(); freeAi.click(); });
  expect([prepare.mock.calls, free.mock.calls.length]).toEqual([[[]], 1]);
  await draw(true);
  pc.is = { claude: "ready" };
  await draw(false);
  expect([first(), trouble()]).toEqual([null, null]);
  expect(chosen()).toBe("claude");
});

it("調べている間と、調べられないときは、今までどおり Claude で始められる", async () => {
  let release = () => {};
  pc.hold = new Promise((resolve) => { release = resolve; });
  await open({ claude: "error", codex: "ready" });
  expect([chosen(), trouble(), first()]).toEqual(["claude", null, null]);
  release();
  await draw();
  expect([chosen(), trouble(), first()]).toEqual(["claude", null, null]);
  expect(pc.asked).toEqual(["claude"]);
});

it("設定で決めた AI は、使えなくても勝手に替えない", async () => {
  localStorage.setItem(sharedStartKey, JSON.stringify({ agent: { provider: "gemini" } }));
  await open({ claude: "ready", gemini: "none" });
  expect(chosen()).toBe("gemini");
  expect(trouble()!.textContent).toContain("まだ入っていません");
});

it("API キーで使う Claude と、WSL で動かす Codex は、この PC でログインしていなくても使えると見る", async () => {
  updateSettings({ authMode: "apikey", codexWsl: "Ubuntu" });
  pc.key = "あり";
  await open({ claude: "login" });
  expect([chosen(), trouble()]).toEqual(["claude", null]);
  await act(async () => root.unmount());
  root = createRoot(host);
  await open({ claude: "none" });
  expect([chosen(), trouble()]).toEqual(["codex", null]);
});
it("使えると確かめられた AI が無ければ、入っているだけの AI には替えず、Claude の理由と「準備する」を出す", async () => {
  await open({ claude: "login", gemini: "ready", goose: "ready" });
  expect(chosen()).toBe("claude");
  expect(trouble()!.textContent).toContain("ログインが要ります");
  expect(trouble()!.querySelector("button")!.textContent).toBe("準備する");
  // 入っているだけの AI があっても、あとで使えるようになった Codex は見つける
  await draw(true);
  pc.is = { ...pc.is, codex: "ready" };
  await draw(false);
  expect([chosen(), trouble()]).toEqual(["codex", null]);
});

it.each(["focus", "visibilitychange"])("ほかのアプリでログインを済ませて戻ったとき（%s）は、使えなかった AI だけを調べ直す", async (event) => {
  const back = () => act(async () => {
    (event === "focus" ? window : document).dispatchEvent(new Event(event));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await open({ claude: "login", goose: "ready" });
  expect(trouble()).not.toBeNull();
  pc.asked = [];
  await back();
  expect(trouble()).not.toBeNull();
  expect([pc.asked.includes("claude"), pc.asked.includes("goose")]).toEqual([true, false]);
  pc.asked = [];
  pc.is = { claude: "ready", goose: "ready" };
  await back();
  expect([chosen(), trouble(), first()]).toEqual(["claude", null, null]);
  expect(pc.asked).toEqual(["claude"]);
});

it("使える AI が選ばれている人には、戻るたびの確認を足さない", async () => {
  await open({ claude: "login", codex: "ready" });
  expect(chosen()).toBe("codex");
  pc.asked = [];
  await act(async () => { window.dispatchEvent(new Event("focus")); await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(pc.asked).toEqual([]);
});
