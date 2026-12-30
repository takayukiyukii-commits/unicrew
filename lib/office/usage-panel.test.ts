// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { CliEntry } from "../tauri";
import { translateMessage, type Locale } from "../i18n";
import type { OfficeKey } from "./i18n";
import { connectionName, panelRows, resetIn, targetName, usageTargets, windowName, type Checked, type Connections, type Problem } from "./usage-panel";

const now = 1_800_000_000_000;
const entries: CliEntry[] = [
  { id: "a".repeat(64), name: "Work", provider: "codex", custom: false },
  { id: "b".repeat(64), name: "Work", provider: "codex", custom: false },
  { id: "c".repeat(64), name: "Other", provider: "antigravity", custom: false, billing: "platform" },
];
const ready: Connections = { claude: "ready", codex: "ready", antigravity: "ready" };
const show = (...args: Parameters<typeof usageTargets>) => usageTargets(...args).map((t) => [t.key.replace(/(.)\1{63}/, "$1"), t.method].join(" "));

describe("使用量に出す接続", () => {
  it("つながっている AI と登録した接続を、混ぜずに1つずつ出す。従量の Google 接続には聞かない", () => {
    expect(show(entries, [], false, ready)).toEqual([
      "claude/default ask", "codex/default ask", "codex/a ask", "codex/b ask", "antigravity/default ask", "antigravity/c unsupported"]);
  });
  it("入っていない AI は出さない。聞く方法が無い AI は、この会話で使っているときだけ理由を出す", () => {
    expect(show([], [], false, { claude: "ready", codex: "not_installed" })).toEqual(["claude/default ask"]);
    expect(show([], ["grok", "claude", "grok"], false, { claude: "ready" })).toEqual(["claude/default ask", "grok/default unsupported"]);
  });
  it("調べ終わるまでは、この会話で使っている AI だけを出して待つ。調べられなかった AI には聞いてみる", () => {
    expect(show([], ["codex"], false, {})).toEqual(["codex/default wait"]);
    expect(show([], ["codex"], false, { claude: "unknown", codex: "unknown" })).toEqual(["codex/default ask"]);
  });
  it("この会話で使っている AI が入っていないと分かったら、聞かずに理由を出す", () => {
    expect(show([], ["codex"], false, { codex: "not_installed" })).toEqual(["codex/default missing"]);
  });
  it("ログインしていない・API キーで使っている・WSL の中では、聞かずに理由を出す", () => {
    expect(show([], [], false, { claude: "key", codex: "needs_login" })).toEqual(["claude/default none", "codex/default login"]);
    expect(show(entries.slice(0, 1), [], true, ready)).toEqual(["claude/default ask", "codex/default wsl", "codex/a wsl", "antigravity/default ask"]);
  });
  it("同じ名前の接続には番号を付ける", () => {
    const all = usageTargets(entries, [], false, ready);
    expect(all.map((t) => connectionName(t, all))).toEqual([undefined, undefined, "Work (1)", "Work (2)", undefined, "Other"]);
    expect(targetName(all[3], all)).toBe("Codex · Work (2)");
  });
});

describe("1つの接続の枠", () => {
  const [claude, codex, work, second, , cloud] = usageTargets(entries, [], false, ready);
  const week = { source: "codex", window: "seven_day", at: now - 1000, utilization: 0.32, resetsAt: now + 60_000 };
  const asked = [{ remaining: 50, minutes: 10_080, name: "Opus" }, { remaining: 90, minutes: 10_080 }, { remaining: 70, extra: true as const },
    { remaining: 88, minutes: 300, resetsAt: now + 9000 }];

  const got = (at: number, rows: NonNullable<Checked["report"]>["rows"] = asked): Checked => ({ report: { at, rows } });

  it("短い枠から順に、一部のモデルの枠・追加で払う分の順で並べる", () => {
    expect(panelRows(codex, [], got(now), now).map((row) => row.remaining)).toEqual([88, 90, 50, 70]);
  });
  it("会話の返答で届いた残りの方が新しければ、その枠だけを替える", () => {
    expect(panelRows(codex, [week], got(now - 5000), now).map((row) => [Math.round(row.remaining), row.at])).toEqual(
      [[88, now - 5000], [68, now - 1000], [50, now - 5000], [70, now - 5000]]);
    expect(panelRows(codex, [{ ...week, at: now - 9000 }], got(now - 5000), now)[1].remaining).toBe(90);
  });
  it("聞いた答えに無い枠を、それより前に会話で届いた値で足さない。別の契約の物かもしれない", () => {
    const five = { ...week, window: "five_hour", utilization: 0.8 }, only = [{ remaining: 87, minutes: 10_080 }];
    expect(panelRows(codex, [five], got(now, only), now).map((row) => row.remaining)).toEqual([87]);
    expect(panelRows(codex, [five], got(now - 5000, only), now).map((row) => Math.round(row.remaining))).toEqual([20, 87]);
  });
  it("ログインが替わる前に会話で届いた残りは出さない", () => {
    expect(panelRows(codex, [week], undefined, now, now - 1000)).toEqual([]);
    expect(panelRows(codex, [week], undefined, now, now - 1001)).toHaveLength(1);
  });
  it("契約の枠が無い・ログインしていないと分かったら、前の残りを出さない。一時的に聞けないだけなら残す", () => {
    const rows = (problem: Problem) => panelRows(codex, [week], { ...got(now - 5000), problem }, now).length;
    expect([rows("none"), rows("login"), rows("failed")]).toEqual([0, 0, 4]);
  });
  it("聞く前でも、会話で届いた残りは出す。別の接続・別の AI・おかしい値は混ぜない", () => {
    const input = [week, { ...week, source: "claude", utilization: 0.24 }, { ...week, cliProfile: work.profile, utilization: 0.91 }, { ...week, utilization: 2 }];
    expect([codex, claude, work, second].map((target) => panelRows(target, input, undefined, now).map((row) => Math.round(row.remaining))))
      .toEqual([[68], [76], [9], []]);
    expect(panelRows(cloud, input, got(now), now)).toEqual([]);
    // つながっているかを調べている間も同じ
    expect(panelRows({ ...codex, method: "wait" }, input, undefined, now)).toHaveLength(1);
  });
  it("次の期間に移った枠と、時計が合わない値は出さない", () => {
    expect(panelRows(codex, [week], got(now), now + 60_000).map((row) => row.remaining)).toEqual([90, 50, 70]);
    expect(panelRows(codex, [{ ...week, at: now + 50 }], undefined, now)).toEqual([]);
    expect(panelRows(codex, [], got(now + 1), now)).toEqual([]);
  });
});

it("枠の名前を、期間の長さから付ける", () => {
  const name = (locale: Locale, ...rows: Parameters<typeof windowName>[0][]) => rows.map((row) =>
    windowName(row, (key: OfficeKey, vars) => translateMessage("chat", key, locale, vars)));
  const rows = [300, 10_080, 43_200, 1440 * 3, 90].map((minutes) => ({ remaining: 1, minutes }));
  const special = [{ remaining: 1, minutes: 10_080, name: "Opus" }, { remaining: 1 }, { remaining: 1, extra: true as const }];
  expect(name("ja", ...rows, ...special)).toEqual(["5時間の枠", "週間の枠", "月の枠", "3日の枠", "90分の枠", "週間の枠 · Opus", "利用枠", "追加の利用（月の上限）"]);
  expect(name("en", ...rows, ...special)).toEqual(["5-hour limit", "Weekly limit", "Monthly limit", "3-day limit", "90-minute limit",
    "Weekly limit · Opus", "Limit", "Extra usage (monthly cap)"]);
});

it("回復までの時間は、大きい単位から2つまで出す", () => {
  expect(resetIn(145 * 3_600_000, true)).toBe("6日1時間");
  expect(resetIn(65 * 60_000, false)).toBe("1h 5m");
  expect(resetIn(30_000, true)).toBe("1分未満");
  expect(resetIn(-1, true)).toBe("");
  expect(resetIn(0, false)).toBe("");
});
