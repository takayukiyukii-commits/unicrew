// 端末（RUNner）に見せる使用量。
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Reads } from "../../remote/desk/contract";
import { emptyRun } from "../engine";
import { saveOffices } from "../store";
import { forgetUsage } from "../usage-watch";
import { deskFixture, makeOffice } from "./desk.fixture";

const fake = vi.hoisted(() => ({ usage: vi.fn(), profiles: vi.fn(), probe: vi.fn() }));
vi.mock("../../tauri", async (original) => ({ ...(await original<typeof import("../../tauri")>()), accountUsage: fake.usage, cliProfiles: fake.profiles }));
vi.mock("../../provider-probe", () => ({ probeForChat: fake.probe }));

const now = Date.UTC(2026, 11, 30, 9), HOUR = 3_600_000, DAY = 24 * HOUR;
const work = { id: "a".repeat(64), name: "仕事用", provider: "codex", custom: false };
type Usage = Reads["usage.read"]["data"];
const read = async (desk: ReturnType<typeof deskFixture>["desk"]) => {
  const answer = await desk.read("usage.read", {}, () => true);
  return "data" in answer ? answer.data as Usage : answer.why;
};

beforeEach(() => {
  vi.useFakeTimers({ now });
  forgetUsage();
  fake.profiles.mockReset().mockResolvedValue([work]);
  fake.probe.mockReset().mockImplementation(async (provider) => ({ claude: "ready", codex: "needs_login" })[provider as string] ?? "not_installed");
  fake.usage.mockReset().mockImplementation(async (provider) => provider === "claude"
    ? [{ remaining: 40, minutes: 10_080, resetsAt: now + 3 * DAY }, { remaining: 91, minutes: 300, resetsAt: now + HOUR }, { remaining: 66, minutes: 10_080, name: "Opus" }]
    : [{ remaining: 12.5, minutes: 10_080 }]);
});
afterEach(() => { vi.useRealTimers(); localStorage.clear(); });

it("つながっている AI の残りを、枠ごとに1つずつ返す。出せない接続は理由を返す", async () => {
  const { desk } = deskFixture();
  const { limits, notes, at } = await read(desk) as Usage;
  expect(limits).toEqual([
    { provider: "claude", name: "Claude", period: "5時間の枠", left: .91, resets: now + HOUR },
    { provider: "claude", name: "Claude", period: "週間の枠", left: .4, resets: now + 3 * DAY },
    { provider: "claude", name: "Claude", period: "週間の枠 · Opus", left: .66 },
    { provider: "codex", name: "Codex · 仕事用", period: "週間の枠", left: .125 },
  ]);
  expect(notes).toEqual([{ provider: "codex", name: "Codex", text: "PCのUNICREWで、まだログインしていません。" }]);
  expect(at).toBe(now);
});

it("聞けなかったときは、前の値と、そのことを返す。会話で届いた新しい値があれば、そちらを出す", async () => {
  const { desk, run } = deskFixture();
  await read(desk);
  fake.usage.mockRejectedValue("QUOTA_UNAVAILABLE");
  await vi.advanceTimersByTimeAsync(6 * 60_000);
  run.limits = [{ window: "five_hour", utilization: .3, resetsAt: now + HOUR, at: Date.now() - 1000 }];
  const { limits, notes, at } = await read(desk) as Usage;
  expect(limits.filter((row) => row.provider === "claude").map((row) => row.left)).toEqual([.7, .4, .66]);
  expect(notes?.find((note) => note.provider === "claude")?.text).toContain("前回の記録を出しています");
  // スマホには「◯時に確かめました」と出る。出している残りのうち、いちばん古い時刻を返す
  expect(at).toBe(now);
});

it("ログインを替えたら、会話に残っている前の契約の残りは返さない", async () => {
  const { desk, run } = deskFixture();
  run.limits = [{ window: "five_hour", utilization: .8, resetsAt: now + HOUR, at: now + 1000 }];
  await vi.advanceTimersByTimeAsync(60_000);
  forgetUsage();
  fake.usage.mockImplementation(async (provider) => { if (provider === "claude") throw "QUOTA_UNAVAILABLE"; return [{ remaining: 12.5, minutes: 10_080 }]; });
  expect((await read(desk) as Usage).limits.map((row) => row.name)).toEqual(["Codex · 仕事用"]);
  // 新しい契約に5時間の枠が無ければ、前の契約の分を足さない
  fake.usage.mockImplementation(async () => [{ remaining: 87, minutes: 10_080 }]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect((await read(desk) as Usage).limits.filter((row) => row.provider === "claude").map((row) => row.period)).toEqual(["週間の枠"]);
});

it("答えが遅い AI は2秒で切り上げて、届いた分と理由を返す。続きは、次に読んだときに返す", async () => {
  let claude = (_rows: unknown) => {};
  fake.usage.mockImplementation((provider) => provider === "claude" ? new Promise((done) => { claude = done; }) : Promise.resolve([{ remaining: 12.5, minutes: 10_080 }]));
  const { desk } = deskFixture(), first = read(desk);
  await vi.advanceTimersByTimeAsync(2_000);
  const { limits, notes, more } = await first as Usage;
  expect(limits.map((row) => row.name)).toEqual(["Codex · 仕事用"]);
  expect(notes?.map((note) => note.text)).toEqual(["まだ確認できていません。少し待つと、ここに出ます。", "PCのUNICREWで、まだログインしていません。"]);
  expect(more).toBe(true);
  // 次の読み取りは、同じ問い合わせの答えを待つ。聞き直さない
  const next = read(desk);
  claude([{ remaining: 40, minutes: 10_080 }]);
  const rest = await next as Usage;
  expect(rest.limits.map((row) => row.left)).toEqual([.4, .125]);
  expect(rest).not.toHaveProperty("more");
  expect(fake.usage).toHaveBeenCalledTimes(2);
});

it("トークンは直近7日間を、AI とモデルごとに多い順で返す。割合は、すべての費用が分かるときだけ付け、金額は返さない", async () => {
  const other = makeOffice("other");
  const { desk, run, office, offices, save } = deskFixture([other]);
  expect(saveOffices(offices)).toBe(true);
  const row = { at: now - HOUR, output: 10, usd: 3, provider: "claude" as const, model: "opus" as const };
  save(office, { ...run, history: [{ ...row, input: 100 }, { ...row, input: 900, at: now - 8 * DAY }] });
  save(other, { ...emptyRun(other), history: [{ ...row, input: 50, model: "sonnet", usd: 1 }, { ...row, input: 60, usd: 0 }] });
  const first = await read(desk) as Usage;
  expect(first.tokens).toEqual([{ provider: "claude", model: "opus", input: 160, output: 20, share: .75 }, { provider: "claude", model: "sonnet", input: 50, output: 10, share: .25 }]);
  expect(JSON.stringify(first)).not.toContain("usd");

  save(other, { ...emptyRun(other), history: [{ at: now, input: 0, output: 0, unsplit: 700, usd: null, provider: "grok" }] });
  const { tokens, notes } = await read(desk) as Usage;
  expect(tokens).toEqual([{ provider: "grok", input: 0, output: 0, unsplit: 700 }, { provider: "claude", model: "opus", input: 100, output: 10 }]);
  expect(notes?.at(-1)).toEqual({ provider: "grok", name: "Grok CLI", text: "この接続の利用枠は取得に対応していません。" });
});
