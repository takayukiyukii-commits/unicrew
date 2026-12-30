import { act, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CliEntry } from "@/lib/tauri";
import type { Provider } from "@/lib/types";

const fake = vi.hoisted(() => ({ usage: vi.fn(), profiles: vi.fn(), probe: vi.fn(), logout: vi.fn(), key: false, tauri: true }));
vi.mock("@/lib/tauri", async (original) => ({ ...(await original<typeof import("@/lib/tauri")>()),
  accountUsage: fake.usage, cliProfiles: fake.profiles, isTauri: () => fake.tauri, providerLogout: fake.logout, providerKeyPresent: async () => false }));
vi.mock("@/lib/ask-user", () => ({ askUser: async () => true }));
vi.mock("@/lib/provider-probe", () => ({ probeForChat: fake.probe }));
vi.mock("@/lib/storage", async (original) => ({ ...(await original<typeof import("@/lib/storage")>()),
  loadSettings: () => ({ authMode: fake.key ? "apikey" : "subscription" }) }));

import { CliProfiles } from "@/components/CliProfiles";
import { ProviderLogout } from "@/components/ProviderLogout";
import { useProviderLogin } from "@/components/useProviderLogin";
import { setLocale } from "@/lib/i18n";
import { forgetUsage, usageNow, useUsage } from "@/lib/office/usage-watch";

const MINUTE = 60_000;
const start = Date.UTC(2026, 11, 30, 9);
const five = (remaining: number, minutes = 240) => [{ remaining, minutes: 300, resetsAt: Date.now() + minutes * MINUTE }];
const profile: CliEntry = { id: "a".repeat(64), name: "仕事用", provider: "codex", custom: false };
let shown: ReturnType<typeof useUsage>;
let hidden = false;
let host: HTMLElement;
let root: Root;

function View({ staff = [], on = true }: { staff?: Provider[]; on?: boolean }) {
  const usage = useUsage(staff, false, on);
  useEffect(() => { shown = usage; });
  return null;
}
const draw = (node: ReactNode) => act(async () => root.render(node));
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const show = (now: boolean) => act(async () => { hidden = !now; document.dispatchEvent(new Event("visibilitychange")); });
const asked = (provider?: Provider) => fake.usage.mock.calls.filter(([id]) => !provider || id === provider).length;
const left = (key: string) => shown.checked[key]?.report?.rows.map((row) => row.remaining);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: start });
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  Object.assign(fake, { key: false, tauri: true });
  hidden = false;
  fake.usage.mockReset().mockImplementation(async (provider: Provider) => five(provider === "claude" ? 70 : 40));
  fake.profiles.mockReset().mockResolvedValue([]);
  fake.probe.mockReset().mockImplementation(async (provider: Provider) => provider === "antigravity" ? "not_installed" : "ready");
  fake.logout.mockReset().mockResolvedValue(undefined);
  setLocale("ja");
  forgetUsage();
  root = createRoot(host = document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("開くと、押さなくても、つながっている AI の残りを1回ずつ聞いて出す", async () => {
  fake.profiles.mockResolvedValue([profile]);
  await draw(<View />);
  expect(fake.usage.mock.calls).toEqual(expect.arrayContaining([["claude", undefined], ["codex", undefined], ["codex", profile.id]]));
  expect(asked()).toBe(3);
  expect(shown.targets.map((target) => target.key)).toEqual(["claude/default", "codex/default", "codex/" + profile.id]);
  expect([left("claude/default"), left("codex/default")]).toEqual([[70], [40]]);
  expect(shown.ready).toBe(true);
});

it("開いている間は5分ごとに聞き直し、閉じたら聞かない", async () => {
  await draw(<View />);
  await wait(4 * MINUTE + 30_000);
  expect(asked("claude")).toBe(1);
  fake.usage.mockImplementation(async () => five(33));
  await wait(MINUTE);
  expect(asked("claude")).toBe(2);
  expect(left("claude/default")).toEqual([33]);
  await draw(<View on={false} />);
  await wait(60 * MINUTE);
  expect(asked("claude")).toBe(2);
});

it("枠が回復する時刻を過ぎたら、5分を待たずに聞く。1分より短い間隔では聞かない", async () => {
  fake.usage.mockImplementation(async () => five(5, 2));
  await draw(<View />);
  await wait(MINUTE + 45_000);
  expect(asked("claude")).toBe(1);
  fake.usage.mockImplementation(async () => five(100, 0.2));
  await wait(30_000);
  expect(asked("claude")).toBe(2);
  await wait(45_000);
  expect(asked("claude")).toBe(2);
  await wait(15_000);
  expect(asked("claude")).toBe(3);
});

it("窓が隠れている間は聞かず、戻ったときに、時間が過ぎていれば聞く", async () => {
  await draw(<View />);
  await show(false);
  await wait(20 * MINUTE);
  expect(asked("claude")).toBe(1);
  await show(true);
  await wait(0);
  expect(asked("claude")).toBe(2);
  await show(false);
  await show(true);
  await wait(0);
  expect(asked("claude")).toBe(2);
});

it("聞けなかったら前の値を残し、間を空けながら聞き直す。開き直したときは待たずに聞く", async () => {
  await draw(<View />);
  fake.usage.mockRejectedValue("QUOTA_UNAVAILABLE");
  await wait(5 * MINUTE);
  expect(shown.checked["claude/default"]).toMatchObject({ problem: "failed", report: { rows: [{ remaining: 70 }] } });
  const times = [];
  for (let minute = 0; minute < 12; minute++) { const before = asked("claude"); await wait(MINUTE); times.push(asked("claude") - before); }
  // 1分後・2分後・4分後・5分後
  expect(times.reduce((sum, n) => sum + n)).toBe(4);
  await draw(<View on={false} />);
  fake.usage.mockImplementation(async () => five(61));
  await draw(<View />);
  expect(left("claude/default")).toEqual([61]);
  expect(shown.checked["claude/default"].problem).toBeUndefined();
});

it("契約の枠が無いと分かったら、理由を出して、5分は聞かない", async () => {
  fake.usage.mockImplementation(async (provider: Provider) => { if (provider === "claude") throw "QUOTA_NONE"; return five(40); });
  await draw(<View />);
  expect(shown.checked["claude/default"]).toEqual({ problem: "none" });
  await wait(4 * MINUTE);
  expect(asked("claude")).toBe(1);
});

it("API キーで使っている Claude と、ログインしていない AI には聞かない", async () => {
  fake.key = true;
  fake.probe.mockResolvedValue("needs_login");
  await draw(<View />);
  await wait(10 * MINUTE);
  expect(shown.targets.map((target) => target.method)).toEqual(["none", "login", "login"]);
  expect(asked()).toBe(0);
});

it("ログインが替わったら、前のログインの残りは消して聞き直す。遅れて届いた前の答えも使わない", async () => {
  await draw(<View />);
  let answer = (_rows: unknown) => {};
  fake.usage.mockImplementation((provider: Provider) => provider === "claude" ? new Promise((done) => { answer = done; }) : Promise.resolve(five(40)));
  await wait(5 * MINUTE);
  const late = answer;
  fake.usage.mockImplementation(async () => five(12));
  await act(async () => forgetUsage());
  expect(left("claude/default")).toEqual([12]);
  await act(async () => late(five(99)));
  expect(left("claude/default")).toEqual([12]);
});

it("このアプリでログアウト・ログイン・接続の確認をした後は、待たずに聞き直す", async () => {
  const press = (name: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!.click());
  await draw(<><View /><ProviderLogout provider="claude" refresh={async () => {}} /></>);
  expect(asked("claude")).toBe(1);
  // 時間切れでも、ログアウトは済んでいることがある
  fake.logout.mockRejectedValueOnce("TIMEOUT");
  await press("ログアウト");
  expect(asked("claude")).toBe(2);

  let tell = (_ok: boolean, _id: string) => {};
  let mine = "";
  function Login() {
    const login = useProviderLogin({ provider: "claude", open: true, status, refresh, listen, launch });
    return <button type="button" onClick={() => void login.start(true)}>ログイン</button>;
  }
  const status = async () => ({ logged_in: true }), refresh = async () => {}, launch = async (id: string) => { mine = id; };
  const listen = async (handlers: { onDone?: (ok: boolean, id: string) => void }) => { tell = (ok, id) => handlers.onDone?.(ok, id); return () => {}; };
  await draw(<><View /><Login /></>);
  await press("ログイン");
  expect(asked("claude")).toBe(2);
  await act(async () => tell(true, mine));
  expect(asked("claude")).toBe(3);

  fake.profiles.mockResolvedValue([profile]);
  await draw(<><View /><CliProfiles /></>);
  const list = host.querySelector("details")!;
  await act(async () => { list.open = true; list.dispatchEvent(new Event("toggle")); });
  expect(asked("claude")).toBe(3);
  await press("接続を確認");
  expect(asked("claude")).toBe(4);
});

it("2つの画面で同時に開いても、同じ接続には重ねて聞かない", async () => {
  let answer = (_rows: unknown) => {};
  fake.usage.mockImplementation((provider: Provider) => provider === "claude" ? new Promise((done) => { answer = done; }) : Promise.resolve(five(40)));
  await draw(<><View key="a" staff={["claude"]} /><View key="b" /></>);
  expect(asked("claude")).toBe(1);
  expect(shown.checked["claude/default"]).toEqual({ busy: true });
  await act(async () => answer(five(70)));
  expect(left("claude/default")).toEqual([70]);
  await draw(<View key="b" />);
  await wait(5 * MINUTE);
  expect(asked("claude")).toBe(2);
});

it("つながりを調べられなかったときは、前に分かった結果を残す", async () => {
  await draw(<View />);
  fake.probe.mockResolvedValue("unknown");
  fake.profiles.mockRejectedValue(new Error("読めない"));
  await wait(6 * MINUTE);
  expect(shown.states).toMatchObject({ claude: "ready", codex: "ready" });
  expect(shown.missing).toBe(true);
  expect(shown.targets).toHaveLength(2);
});

it("スマホから聞かれたら、PC の画面を開いていなくても聞いて返す。新しい値があれば聞き直さない", async () => {
  const answer = await usageNow(["grok"], false);
  expect(answer.targets.map((target) => target.key)).toEqual(["claude/default", "codex/default", "grok/default"]);
  expect(answer.checked["codex/default"].report?.rows[0].remaining).toBe(40);
  expect(answer.more).toBe(false);
  await wait(MINUTE);
  await usageNow([], false);
  expect(asked()).toBe(2);
  await wait(5 * MINUTE);
  expect(asked()).toBe(2);
  await usageNow([], false);
  expect(asked()).toBe(4);
});

it("答えない AI があっても、待つのは決めた時間まで。届いた分を返す", async () => {
  fake.usage.mockImplementation((provider: Provider) => provider === "claude" ? new Promise(() => {}) : Promise.resolve(five(40)));
  const answer = usageNow([], false, 5000);
  await wait(5000);
  const { checked, more } = await answer;
  expect(checked["codex/default"].report).toBeDefined();
  expect(checked["claude/default"]).toEqual({ busy: true });
  expect(more).toBe(true);
});

it("ブラウザー版では、何も聞かない", async () => {
  fake.tauri = false;
  await draw(<View staff={["claude"]} />);
  await wait(10 * MINUTE);
  expect(asked() + fake.probe.mock.calls.length + fake.profiles.mock.calls.length).toBe(0);
  expect(shown.now).toBe(start);
});
