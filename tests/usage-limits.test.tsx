import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CliEntry } from "@/lib/tauri";

const fake = vi.hoisted(() => ({ usage: vi.fn(), profiles: vi.fn(), probe: vi.fn(), tauri: true }));
vi.mock("@/lib/tauri", async (original) => ({ ...(await original<typeof import("@/lib/tauri")>()),
  accountUsage: fake.usage, cliProfiles: fake.profiles, isTauri: () => fake.tauri,
  workspaceStatus: async () => null, resourceSnapshot: async () => null }));
vi.mock("@/lib/provider-probe", async (original) => ({ ...(await original<typeof import("@/lib/provider-probe")>()), probeForChat: fake.probe }));

import { AccountUsage } from "@/components/AccountUsage";
import { CrewList } from "@/components/office/CrewChat";
import { ThreadDetails } from "@/components/office/ThreadDetails";
import { UsageLimits } from "@/components/office/UsageLimits";
import { UsagePopup } from "@/components/office/UsagePopup";
import { setLocale } from "@/lib/i18n";
import { emptyRun } from "@/lib/office/engine";
import { emptyTrail } from "@/lib/office/navigation";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { usageTargets, type Checked, type Connections } from "@/lib/office/usage-panel";
import { forgetUsage } from "@/lib/office/usage-watch";
import type { AppSettings } from "@/lib/types";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const now = new Date(2026, 11, 30, 9).getTime();
const week = { remaining: 57, minutes: 10_080, resetsAt: now + 2 * DAY + 5 * HOUR };
const work: CliEntry = { id: "a".repeat(64), name: "仕事用", provider: "codex", custom: false };
const ready: Connections = { claude: "ready", codex: "ready", antigravity: "not_installed" };
let host: HTMLDivElement;
let root: Root;

const draw = (node: ReactNode) => act(async () => root.render(node));
const texts = (selector: string, at: ParentNode = document) => [...at.querySelectorAll(selector)].map((node) => node.textContent);
const section = (provider: string) => document.querySelector<HTMLElement>(`[data-quota-provider="${provider}"]`)!;
const usage = (checked: Record<string, Checked>, states = ready, profiles: CliEntry[] = []) =>
  ({ states, checked, now, targets: usageTargets(profiles, [], false, states) });
const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/test", provider: "claude", now }), run = emptyRun(office);
const asked = (provider: string) => fake.usage.mock.calls.filter(([id]) => id === provider).length;
const later = (ms = HOUR / 4) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now, toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  setLocale("ja");
  fake.tauri = true;
  fake.usage.mockReset().mockImplementation(async (provider) => [{ ...week, remaining: provider === "claude" ? 57 : 80 }]);
  fake.profiles.mockReset().mockResolvedValue([]);
  fake.probe.mockReset().mockImplementation(async (provider: keyof Connections) => ready[provider]);
  forgetUsage();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("AI ごとに、枠を1つずつ、残りと回復までの時間つきで出す", async () => {
  await draw(<UsageLimits usage={usage({ "claude/default": { report: { at: now, rows: [
    { remaining: 100, minutes: 10_080, name: "Opus" }, week, { remaining: 8.24, minutes: 300, resetsAt: now + 150 * 60_000 }, { remaining: 40, extra: true },
  ] } } })} />);
  const claude = section("claude");
  expect(claude.querySelector("h3")?.textContent).toBe("Claude");
  expect(texts(".usage-label", claude)).toEqual(["5時間の枠残り 8.2%", "週間の枠残り 57%", "週間の枠 · Opus残り 100%", "追加の利用（月の上限）残り 40%"]);
  expect(texts(".usage-reset", claude)).toEqual(["あと2時間30分で回復", "あと2日5時間で回復", "", ""]);
  const meters = [...claude.querySelectorAll('[role="meter"]')];
  expect(meters.map((meter) => [meter.getAttribute("aria-label"), meter.getAttribute("aria-valuenow"), meter.getAttribute("data-low")])).toEqual([
    ["Claude 5時間の枠", "8.2", "true"], ["Claude 週間の枠", "57", "false"],
    ["Claude 週間の枠 · Opus", "100", "false"], ["Claude 追加の利用（月の上限）", "40", "false"]]);
  // 同じ速さで使ったときの、いまの位置（期間の半分が残っていれば、まん中）
  expect(meters.map((meter) => meter.querySelector("i")?.style.left)).toEqual(["50%", expect.stringMatching(/^31\.5/), undefined, undefined]);
  expect(meters[0].getAttribute("title")).toBe("取得時点で、使用率が期間の経過率を42ポイント上回っています。");
  expect(document.querySelectorAll("button")).toHaveLength(0);
});

it("「残り」を外した人には、使った分を出す", async () => {
  await draw(<UsageLimits spent heading="h4" usage={usage({ "claude/default": { report: { at: now, rows: [week, { remaining: 5, minutes: 300, resetsAt: now + HOUR }] } } })} />);
  expect(texts(".usage-label", section("claude"))).toEqual(["5時間の枠使用済み 95%", "週間の枠使用済み 43%"]);
  const [first] = section("claude").querySelectorAll<HTMLElement>('[role="meter"]');
  expect([first.dataset.low, first.querySelector("span")!.style.width, first.querySelector("i")!.style.left]).toEqual(["true", "95%", "80%"]);
  expect(section("claude").querySelector("h4")).not.toBeNull();
});

it("出せないときは、理由を1つだけ書く。待つだけのときと、困ったときを分ける", async () => {
  const why = async (checked: Checked | undefined, states: Connections = { claude: "ready" }) => {
    await draw(<UsageLimits usage={usage(checked ? { "claude/default": checked } : {}, states)} />);
    const [note, ...rest] = section("claude").querySelectorAll("p");
    expect(rest).toEqual([]);
    return note && [note.textContent!.split("。")[0], note.getAttribute("role")];
  };
  const key = "この使い方には、契約の利用枠がありません（APIキーで使っているときなど）";
  expect(await why(undefined)).toEqual(["確認中…", null]);
  expect(await why({ busy: true })).toEqual(["確認中…", null]);
  expect(await why({ problem: "failed" })).toEqual(["残りを確認できませんでした", "status"]);
  expect(await why({ problem: "none" })).toEqual([key, "status"]);
  expect(await why({ problem: "login" })).toEqual(["ログインすると、ここに残りが出ます", "status"]);
  expect(await why(undefined, { claude: "key" })).toEqual([key, null]);
  expect(await why(undefined, { claude: "needs_login" })).toEqual(["ログインすると、ここに残りが出ます", null]);
  expect(await why({ busy: true, report: { at: now, rows: [week] } })).toBeUndefined();
  // 聞けなかったときは、前の値を時刻つきで残す
  expect(await why({ problem: "failed", report: { at: now - HOUR, rows: [week] } })).toEqual(["いまは確認できないので、前回の記録を出しています", "status"]);
  expect(texts(".usage-name small")).toEqual([expect.stringMatching(/^取得 .*8:00/)]);
  expect(texts(".usage-label")).toEqual(["週間の枠残り 57%"]);
  fake.tauri = false;
  expect((await why(undefined))?.[0]).toBe("デスクトップ版で利用枠を確認できます");
});

it("登録した接続には、その名前を付けて分ける", async () => {
  await draw(<UsageLimits usage={usage({ ["codex/" + work.id]: { report: { at: now, rows: [week] } } }, { codex: "ready" }, [work])} />);
  expect(texts(".usage-name bdi")).toEqual(["仕事用"]);
  expect(texts("[data-quota-provider]").map((text) => text!.includes("57%"))).toEqual([false, true]);
});

it("使用量の窓は、開くだけで残りが出る。更新のボタンは無い。閉じたら聞かない", async () => {
  await draw(<UsagePopup office={office} run={run} />);
  expect(fake.usage).not.toHaveBeenCalled();
  await act(async () => document.querySelector<HTMLButtonElement>("[data-usage-open]")!.click());
  const dialog = document.querySelector<HTMLElement>("[data-usage-panel]")!;
  expect(texts(".usage-label", dialog)).toEqual(["週間の枠残り 57%", "週間の枠残り 80%"]);
  expect([...dialog.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"))).toEqual(["閉じる"]);
  expect(dialog.querySelector("footer")!.textContent).toContain("約5分ごとに自動で確認します");

  const [, provider] = dialog.querySelectorAll("select");
  await act(async () => { provider.value = "codex"; provider.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(texts(".usage-label", dialog)).toEqual(["週間の枠残り 80%"]);
  await act(async () => dialog.querySelector("button")!.click());
  expect(document.querySelector("[data-usage-panel]")).toBeNull();
  const before = fake.usage.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(HOUR); });
  expect(fake.usage.mock.calls.length).toBe(before);
});

it("設定のページは、開いている間だけ聞く。つながっている AI が無ければ、つなぐ場所を案内する", async () => {
  await draw(<AccountUsage on={false} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(HOUR); });
  expect(fake.usage.mock.calls.length + fake.probe.mock.calls.length).toBe(0);
  await draw(<AccountUsage on />);
  expect(texts(".usage-label")).toEqual(["週間の枠残り 57%", "週間の枠残り 80%"]);
  expect(document.querySelectorAll("button")).toHaveLength(0);

  fake.probe.mockResolvedValue("not_installed");
  await act(async () => forgetUsage());
  expect(document.querySelectorAll("[data-quota-provider]")).toHaveLength(0);
  expect(host.textContent).toContain("使える AI が、まだありません。設定の「AI の接続とモデル」でつなぐと、ここに残りが出ます。");
});

const noop = () => {};
const list = (props: Partial<Parameters<typeof CrewList>[0]> = {}) => draw(<CrewList visible inactive={false} onCollapse={noop} office={office} offices={[office]} run={run}
  selected={null} runGoals={0} activities={[]} onSelect={noop} onSwitchOffice={noop} trail={emptyTrail} onEditCompany={noop} onEditStaff={noop} onAddStaff={noop} onOpenRun={noop} {...props} />);
const line = () => host.querySelector<HTMLDetailsElement>("[data-chat-usage]");
const unfold = () => act(async () => { line()!.open = true; line()!.dispatchEvent(new Event("toggle")); });

it("左の一覧の使用量は、広げていて、一覧が画面に見えている間だけ聞く", async () => {
  await list();
  await later();
  expect(asked("claude")).toBe(0);
  await unfold();
  expect(texts(".usage-label")).toEqual(["週間の枠残り 57%"]);
  await later();
  const seen = asked("claude");
  expect(seen).toBeGreaterThan(2);
  // 一覧をしまう・ターミナルなど別の画面に替える
  for (const away of [{ visible: false }, { onScreen: false }]) {
    await list(away);
    const before = asked("claude");
    await later();
    expect(asked("claude")).toBe(before);
    await list();
    expect(asked("claude")).toBe(before + 1);
  }
});

it("設定で使用量を隠したら聞くのをやめ、戻したときは閉じた状態から始める", async () => {
  await list();
  await unfold();
  await list({ listSettings: { chatHideUsage: true } });
  expect(line()).toBeNull();
  const before = asked("claude");
  await later();
  await list();
  expect(line()!.open).toBe(false);
  await later();
  expect(asked("claude")).toBe(before);
});

it("Codex を WSL で動かす設定なら、Claude だけの会話から開いても、この PC の Codex には聞かない", async () => {
  await list({ listSettings: { codexWsl: "Ubuntu" } });
  await unfold();
  await later();
  expect([asked("codex"), asked("claude") > 0]).toEqual([0, true]);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  await draw(<div className="crew-main"><ThreadDetails office={office} offices={[office]} run={run}
    settings={{ codexWsl: "Ubuntu" } as AppSettings} openGit={noop} openTab={noop} /></div>);
  await act(async () => host.querySelector<HTMLButtonElement>("[data-toggle-details]")!.click());
  await act(async () => document.querySelector<HTMLButtonElement>("[data-usage-open]")!.click());
  await later();
  expect(asked("codex")).toBe(0);
  expect(section("codex").textContent).toContain("WSL で動かしている間は表示できません");
});
