import { act, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CliEntry } from "@/lib/tauri";
import type { Provider } from "@/lib/types";

const fake = vi.hoisted(() => ({ usage: vi.fn(), profiles: vi.fn(), probe: vi.fn(), logout: vi.fn(), key: false, wsl: undefined as string | undefined, tauri: true,
  /** CLI の入れ終わりを待っている先 */
  installs: { claude: [] as ((ok: boolean) => void)[], codex: [] as ((ok: boolean) => void)[] } }));
vi.mock("@/lib/tauri", async (original) => ({ ...(await original<typeof import("@/lib/tauri")>()),
  accountUsage: fake.usage, cliProfiles: fake.profiles, isTauri: () => fake.tauri, providerLogout: fake.logout, providerKeyPresent: async () => false,
  listenInstallProgress: async ({ onDone }: { onDone: (ok: boolean) => void }) => { fake.installs.claude.push(onDone); return () => {}; },
  listenCodexInstallProgress: async ({ onDone }: { onDone: (ok: boolean) => void }) => { fake.installs.codex.push(onDone); return () => {}; } }));
vi.mock("@/lib/ask-user", () => ({ askUser: async () => true }));
vi.mock("@/lib/provider-probe", () => ({ probeForChat: fake.probe }));
vi.mock("@/lib/storage", async (original) => ({ ...(await original<typeof import("@/lib/storage")>()),
  loadSettings: () => ({ authMode: fake.key ? "apikey" : "subscription", codexWsl: fake.wsl }) }));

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
  const usage = useUsage(staff, !!fake.wsl, on);
  useEffect(() => { shown = usage; });
  return null;
}
const draw = (node: ReactNode) => act(async () => root.render(node));
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const show = (now: boolean) => act(async () => { hidden = !now; document.dispatchEvent(new Event("visibilitychange")); });
const asked = (provider?: Provider) => fake.usage.mock.calls.filter(([id]) => !provider || id === provider).length;
const left = (key: string) => shown.checked[key]?.report?.rows.map((row) => row.remaining);
const method = (provider: Provider, targets = shown.targets) => targets.find((target) => target.key === provider + "/default")?.method;
const installed = (provider: "claude" | "codex", ok: boolean) => act(async () => fake.installs[provider].forEach((done) => done(ok)));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: start });
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  Object.assign(fake, { key: false, wsl: undefined, tauri: true });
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
  await wait(MINUTE);
  await draw(<View on={false} />);
  fake.usage.mockImplementation(async () => five(61));
  await draw(<View />);
  expect(left("claude/default")).toEqual([61]);
  expect(shown.checked["claude/default"].problem).toBeUndefined();
});

it("画面を行き来するたびには、調べ直しも聞き直しもしない。1分たっていれば、戻ったときに調べる", async () => {
  fake.profiles.mockResolvedValue([profile]);
  fake.usage.mockImplementation(async (provider: Provider, id?: string) => {
    if (provider === "claude") throw "QUOTA_NONE";
    if (id) throw "QUOTA_LOGIN";
    throw "QUOTA_UNAVAILABLE";
  });
  await draw(<View />);
  const counts = () => [fake.probe.mock.calls.length, fake.profiles.mock.calls.length, asked()];
  const first = counts();
  expect(first).toEqual([3, 1, 3]);
  for (let i = 0; i < 4; i++) {
    await wait(1_500);
    await draw(<View on={false} />);
    await wait(1_500);
    await draw(<View />);
  }
  expect(counts()).toEqual(first);
  await draw(<View on={false} />);
  await wait(MINUTE);
  await draw(<View />);
  expect(counts()).toEqual([6, 2, 6]);
});

it("Claude を契約から API キーに切り替えたあとは、画面を開き直せばすぐ変わる", async () => {
  await draw(<View />);
  expect(shown.targets.find((target) => target.provider === "claude")!.method).toBe("ask");
  await draw(<View on={false} />);
  fake.key = true;
  await draw(<View />);
  expect(shown.targets.find((target) => target.provider === "claude")!.method).toBe("none");
});

it("CLI を入れ終わったら、開いている画面は、次の5分を待たずに変わる。入れるのに失敗したときは調べ直さない", async () => {
  const states: Partial<Record<Provider, string>> = { claude: "ready", codex: "not_installed" };
  fake.probe.mockImplementation(async (provider: Provider) => states[provider] ?? "not_installed");
  await draw(<View staff={["claude", "codex"]} />);
  expect(method("codex")).toBe("missing");
  const before = fake.probe.mock.calls.length;
  await installed("codex", false);
  await wait(2_000);
  expect(fake.probe.mock.calls.length).toBe(before);
  states.codex = "needs_login";
  await installed("codex", true);
  await wait(2_000);
  expect(method("codex")).toBe("login");
  // ほかの AI の残りは、消えも、聞き直しもしない
  expect([left("claude/default"), asked("claude")]).toEqual([[70], 1]);
  states.codex = "ready";
  await installed("codex", true);
  await wait(2_000);
  expect([method("codex"), left("codex/default")]).toEqual(["ask", [40]]);
});

it("画面を閉じている間に CLI を入れ終わっても、次に開いたときに、すぐ変わる", async () => {
  let claude = "not_installed";
  fake.probe.mockImplementation(async (provider: Provider) => provider === "claude" ? claude : "not_installed");
  await draw(<View staff={["claude"]} />);
  expect(method("claude")).toBe("missing");
  await draw(<View staff={["claude"]} on={false} />);
  claude = "ready";
  const before = fake.probe.mock.calls.length;
  await installed("claude", true);
  await wait(2_000);
  expect(fake.probe.mock.calls.length).toBe(before);
  await draw(<View staff={["claude"]} />);
  expect([method("claude"), left("claude/default")]).toEqual(["ask", [70]]);
});

it("Codex を WSL から、この PC に戻したら、入っているかを調べ直す。入っていなければ聞かない", async () => {
  fake.wsl = "Ubuntu";
  fake.probe.mockImplementation(async (provider: Provider) => provider !== "codex" || fake.wsl ? "ready" : "not_installed");
  await draw(<View staff={["codex"]} />);
  expect(method("codex")).toBe("wsl");
  fake.wsl = undefined;
  await draw(<View staff={["codex"]} />);
  await wait(2_000);
  expect([method("codex"), asked("codex")]).toEqual(["missing", 0]);
});

it("設定を替える前に始まっていた調べの答えは、後から届いても使わない", async () => {
  fake.wsl = "Ubuntu";
  let late = (_state: string) => {};
  fake.probe.mockImplementation((provider: Provider) => provider !== "codex" ? Promise.resolve("ready") :
    fake.wsl ? new Promise((done) => { late = done; }) : Promise.resolve("not_installed"));
  await draw(<View staff={["codex"]} />);
  fake.wsl = undefined;
  await draw(<View staff={["codex"]} />);
  expect(method("codex")).toBe("missing");
  await act(async () => late("ready"));
  await wait(MINUTE);
  expect([method("codex"), asked("codex")]).toEqual(["missing", 0]);
});

it("Claude を API キーに切り替えたら、開いている画面も、スマホへの次の返事も、5分を待たずに変わる", async () => {
  await draw(<View />);
  fake.key = true;
  await wait(20_000);
  expect(method("claude")).toBe("none");
  await draw(<View on={false} />);
  fake.key = false;
  expect(method("claude", (await usageNow([], false)).targets)).toBe("ask");
  fake.key = true;
  expect(method("claude", (await usageNow([], false)).targets)).toBe("none");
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

it("担当の AI でも、つながっていると分かるまで聞かない。入っていない AI には、その後も聞かない", async () => {
  let found = (_state: string) => {};
  fake.probe.mockImplementation((provider: Provider) => provider === "claude" ? new Promise((done) => { found = done; }) : Promise.resolve("not_installed"));
  await draw(<View staff={["claude", "codex"]} />);
  expect(shown.targets.map((target) => target.method)).toEqual(["wait", "missing"]);
  await wait(MINUTE);
  expect(asked()).toBe(0);
  await act(async () => found("ready"));
  expect([asked("claude"), left("claude/default")]).toEqual([1, [70]]);
  await wait(12 * MINUTE);
  expect(asked("codex")).toBe(0);
});

it("CLI が入っていない PC では、登録した接続にも聞かず、入っていないと出す。実行ファイルを自分で選んだ接続には聞く", async () => {
  const own: CliEntry = { ...profile, id: "b".repeat(64), name: "別の版", custom: true };
  fake.profiles.mockResolvedValue([profile, own]);
  let found = (_state: string) => {};
  fake.probe.mockImplementation((provider: Provider) => provider === "codex" ? new Promise((done) => { found = done; }) : Promise.resolve("not_installed"));
  await draw(<View />);
  expect(shown.targets.map((target) => [target.name, target.method])).toEqual([["仕事用", "wait"], ["別の版", "ask"]]);
  await act(async () => found("not_installed"));
  await wait(12 * MINUTE);
  expect(shown.targets.map((target) => [target.name, target.method])).toEqual([["仕事用", "missing"], ["別の版", "ask"]]);
  expect(new Set(fake.usage.mock.calls.map(([, id]) => id))).toEqual(new Set([own.id]));
  expect(left("codex/" + own.id)).toEqual([40]);
});

it("登録した接続がまだログインしていなければ、理由を出し、早めの聞き直しはしない。ログインが終わったら、すぐ聞く", async () => {
  fake.profiles.mockResolvedValue([profile]);
  fake.probe.mockImplementation(async (provider: Provider) => provider === "codex" ? "needs_login" : "not_installed");
  fake.usage.mockRejectedValue("QUOTA_LOGIN");
  let tell = (_ok: boolean, _id: string) => {};
  const listen = async (handlers: { onDone?: (ok: boolean, id: string) => void }) => { tell = (ok, id) => handlers.onDone?.(ok, id); return () => {}; };
  const none = async () => ({ logged_in: null }), quiet = async () => {};
  function Settings() { useProviderLogin({ provider: "codex-acp", open: false, status: none, refresh: quiet, listen, launch: quiet }); return null; }
  await draw(<><View /><Settings /></>);
  const key = "codex/" + profile.id;
  expect(shown.checked[key]).toEqual({ problem: "login" });
  await wait(12 * MINUTE);
  // 開いたとき・5分後・10分後
  expect(asked("codex")).toBe(3);
  // 設定の窓を閉じた後にブラウザーで終わっても、届く
  fake.usage.mockImplementation(async () => five(64));
  await act(async () => tell(true, "profile-" + profile.id));
  expect([asked("codex"), left(key)]).toEqual([4, [64]]);
  expect(shown.since).toBe(Date.now());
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

it("ログインが替わった時刻は、アプリを開き直しても覚えている。時計が戻っていたら使わない", async () => {
  await wait(MINUTE);
  forgetUsage();
  vi.resetModules();
  const { usageNow: again } = await import("@/lib/office/usage-watch");
  await wait(MINUTE);
  expect((await again([], false)).since).toBe(start + MINUTE);
  vi.setSystemTime(start);
  expect((await again([], false)).since).toBe(0);
});

it("スマホへの最初の返事には、1つの AI の調べ物が長引いても、ほかの AI の残りが入る。PC の窓が隠れていても同じ", async () => {
  hidden = true;
  let found = (_state: string) => {};
  fake.probe.mockImplementation((provider: Provider) => provider === "claude" ? new Promise((done) => { found = done; }) : Promise.resolve(provider === "codex" ? "ready" : "not_installed"));
  const first = usageNow([], false);
  await wait(2_000);
  const { checked, more } = await first;
  expect([checked["codex/default"].report?.rows[0].remaining, asked("claude"), more]).toEqual([40, 0, true]);
  // 返事を切り上げた後に分かった AI にも、聞いておく
  await act(async () => found("ready"));
  expect(asked("claude")).toBe(1);
  await wait(20 * MINUTE);
  expect(asked()).toBe(2);
  fake.probe.mockResolvedValue("ready");
  expect((await usageNow([], false)).more).toBe(false);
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
