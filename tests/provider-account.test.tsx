import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ ask: vi.fn(), logout: vi.fn(), toast: vi.fn(), keyed: vi.fn() }));
vi.mock("@/lib/ask-user", () => ({ askUser: fake.ask }));
vi.mock("@/lib/toast", () => ({ showToast: fake.toast }));
vi.mock("@/lib/tauri", async (original) => ({ ...(await original<typeof import("@/lib/tauri")>()), providerLogout: fake.logout, providerKeyPresent: fake.keyed }));

import { AntigravityCard } from "@/components/AntigravityCard";
import { ProviderLogout } from "@/components/ProviderLogout";
import { setLocale } from "@/lib/i18n";
import en from "@/lib/messages/en/common.json";
import ja from "@/lib/messages/ja/common.json";
import { shareWorkingClis } from "@/lib/pane-work-state";
import { onSignOut } from "@/lib/sign-out";
import type { AntigravityStatus } from "@/lib/tauri";

let host: HTMLDivElement;
let root: Root;
const refresh = vi.fn(async () => {});
const start = vi.fn(async () => {});
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name);
const draw = (node: React.ReactNode) => act(async () => root.render(node));
const card = (logged_in: boolean | null, over: Partial<AntigravityStatus> = {}, login = {}) => draw(<AntigravityCard refreshing={false} refresh={refresh}
  status={{ installed: true, version: "1.5.30", logged_in, ...over }} login={{ stage: "idle", url: null, start, pending: false, ...login } as never} />);
const press = (name: string) => act(async () => button(name)!.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("ja");
  fake.ask.mockResolvedValue(true);
  fake.logout.mockResolvedValue(undefined);
  fake.keyed.mockResolvedValue(false);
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

it("入っていなければ公式の手順だけ、入っていれば状態に合う操作だけを出す", async () => {
  await card(null, { installed: false, version: null });
  expect(host.querySelector("a")?.href).toBe("https://antigravity.google/docs/getting-started");
  expect(host.querySelectorAll("button")).toHaveLength(0);
  expect(host.textContent).not.toContain("確認できませんでした");

  await card(false);
  expect(button("Google でログイン")).toBeDefined();
  expect(button("ログアウト")).toBeUndefined();
  await press("Google でログイン");
  expect(start).toHaveBeenCalledOnce();

  await card(true);
  expect(host.textContent).toContain("ログイン済み");
  expect(button("Google でログイン")).toBeUndefined();
  expect(button("ログアウト")).toBeDefined();

  // 確かめられないときは、未ログインとも、ログイン済みとも言わない。
  await card(null);
  expect(host.textContent).toContain("ログインの状態を確認できませんでした。");
  expect(host.textContent).not.toContain("ログイン済み");
  expect(button("Google でログイン")).toBeDefined();
});

it("ログインの途中と失敗を、その場で知らせる", async () => {
  await card(false, {}, { pending: true, stage: "starting" });
  expect(host.querySelector('[role="status"]')?.textContent).toContain("ブラウザーでログインしてください");
  expect(host.querySelectorAll("button")).toHaveLength(0);
  await card(false, {}, { stage: "failed" });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("もう一度お試しください");
  expect(button("Google でログイン")).toBeDefined();
});

it("ログアウトは、確認で「ログアウトする」を選ぶまで動かさない", async () => {
  let answer!: (yes: boolean) => void;
  fake.ask.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  await draw(<ProviderLogout provider="grok" refresh={refresh} />);
  await press("ログアウト");
  expect(fake.ask.mock.calls[0][0]).toMatch(/Grok.*からログアウトしますか？[\s\S]*ターミナルで使っている .*Grok.* も、同時に/);
  expect(fake.ask.mock.calls[0][1]).toEqual({ ok: "ログアウトする", cancel: "キャンセル" });
  expect(fake.logout).not.toHaveBeenCalled();
  expect(button("ログアウト")!.disabled).toBe(true);
  await act(async () => answer(false));
  expect(fake.logout).not.toHaveBeenCalled();
  expect(button("ログアウト")!.disabled).toBe(false);
  await press("ログアウト");
  expect(fake.logout.mock.calls).toEqual([["grok"]]);
  expect(fake.toast.mock.calls).toEqual([["ログアウトしました。\nまた使うときは、ターミナルで「grok login」を実行してログインします。"]]);
  expect(refresh).toHaveBeenCalledOnce();
});

it("Codex と同じログインを使う AI では Codex も外れると伝え、作業中と失敗を分けて知らせる", async () => {
  await draw(<ProviderLogout provider="codex-acp" refresh={refresh} />);
  fake.logout.mockRejectedValueOnce("BUSY").mockRejectedValueOnce("TIMEOUT");
  await press("ログアウト");
  expect(fake.ask.mock.calls[0][0]).toContain("Codex も同時にログアウトします。");
  expect(fake.toast).toHaveBeenLastCalledWith("作業中の AI があります。終わってからログアウトしてください。", "error");
  await press("ログアウト");
  expect(fake.toast).toHaveBeenLastCalledWith("ログアウトできませんでした。", "error");
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("ログアウトできたときだけ、同じログインの手の空いた接続を止め、残った物があれば知らせる", async () => {
  const close = vi.fn(async () => true);
  const off = onSignOut(close);
  await draw(<ProviderLogout provider="codex-acp" refresh={refresh} />);
  fake.logout.mockRejectedValueOnce("FAILED");
  await press("ログアウト");
  expect(close).not.toHaveBeenCalled();
  await press("ログアウト");
  expect(close.mock.calls).toEqual([[["codex-acp", "codex"]]]);
  expect(fake.toast).toHaveBeenLastCalledWith(expect.stringContaining("「codex login」"));
  for (const result of [async () => false, async () => { throw new Error("stop"); }]) {
    close.mockImplementationOnce(result);
    await press("ログアウト");
    expect(fake.toast).toHaveBeenLastCalledWith(expect.stringMatching(/^ログアウトしました。.*開き直してください。$/), "error");
  }
  off();
  await draw(<ProviderLogout provider="grok" refresh={refresh} />);
  await press("ログアウト");
  expect(close).toHaveBeenCalledTimes(3);
});

it("API キーがあるときだけ、ログアウトの後は料金がかかると確認の窓で伝える", async () => {
  await draw(<ProviderLogout provider="grok" refresh={refresh} />);
  fake.keyed.mockResolvedValueOnce(true);
  await press("ログアウト");
  expect(fake.keyed).toHaveBeenCalledWith("grok");
  expect(fake.ask.mock.calls[0][0]).toMatch(/Grok.* の API キーが設定されています。ログアウトした後は API キーで動き、使った分の料金がかかります。$/);
  await press("ログアウト");
  expect(fake.ask.mock.calls[1][0]).not.toContain("API キー");
});

it("アプリの中のターミナルで同じログインの CLI が作業中なら、ログアウトせずに断る", async () => {
  let working = ["codex"];
  const off = shareWorkingClis(() => working);
  await draw(<ProviderLogout provider="codex-acp" refresh={refresh} />);
  await press("ログアウト");
  expect(fake.logout).not.toHaveBeenCalled();
  expect(fake.toast).toHaveBeenLastCalledWith("作業中の AI があります。終わってからログアウトしてください。", "error");
  // 関係のない CLI の作業では断らない。
  working = ["claude", "grok"];
  await press("ログアウト");
  expect(fake.logout).toHaveBeenCalledTimes(1);
  off();
  working = ["codex"];
  await press("ログアウト");
  expect(fake.logout).toHaveBeenCalledTimes(2);
});

it("Codex-ACP の説明は、どこでも Codex と同じログインと書き、ターミナルの作業にも触れる", () => {
  for (const [words, terminal] of [[ja, "ターミナル"], [en, "terminal"]] as const) {
    for (const key of ["settings.acp.codexAcp.desc", "settings.acp.footnote", "settings.logout.codexShared"] as const) {
      expect(words[key], key).not.toContain("OPENAI_API_KEY");
      expect(words[key], key).toMatch(/Codex-ACP.*Codex|Codex と同じログイン|sign-in with Codex/);
    }
    for (const key of ["settings.logout.codexShared", "settings.logout.shared"] as const) {
      expect(words[key].split(terminal).length, key).toBeGreaterThan(1);
      expect(words[key], key).toMatch(/作業も止まる|work running there may stop/);
    }
  }
});
