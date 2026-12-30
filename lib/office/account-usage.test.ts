// @vitest-environment node
import { expect, it } from "vitest";
import { quotaProgress, quotaProvider, readQuota } from "./account-usage";

const now = 1_800_000_000_000;
const five = { remaining: 25, minutes: 300, resetsAt: now + 2 * 3_600_000 };

it("残りを聞けるのは、公式 CLI に聞く方法がある AI だけ", () => {
  expect(["claude", "codex", "antigravity"].every(quotaProvider)).toBe(true);
  expect(["grok", "cursor", "codex-acp", "", undefined].some(quotaProvider)).toBe(false);
});

it("枠の長さ・回復の時刻・名前を読み、付いてきたほかの情報は残さない", () => {
  const rows = [five, { remaining: 100, minutes: 10_080, name: "Opus" }, { remaining: 76.56 }, { remaining: 40, extra: true }];
  expect(readQuota([{ ...five, account: "非公開" }, ...rows.slice(1)], now)).toEqual(rows);
});

it("聞いている間に次の期間へ移った枠は出さず、ほかの枠は残す", () => {
  const week = { remaining: 90, minutes: 10_080, resetsAt: now + 60_000 };
  expect(readQuota([{ ...five, resetsAt: now }, week], now)).toEqual([week]);
  expect(() => readQuota([{ ...five, resetsAt: now - 1 }], now)).toThrow("QUOTA_UNAVAILABLE");
});

it("おかしい値が1つでもあれば、どの枠も出さない", () => {
  for (const wrong of [null, "0", { remaining: "0" }, { remaining: -10 }, { remaining: 101 }, { remaining: NaN }, { ...five, minutes: 0 },
    { ...five, minutes: 1.5 }, { ...five, minutes: 600_000 }, { ...five, minutes: 1 }, { ...five, resetsAt: "明日" }, { ...five, name: "" },
    { ...five, name: "あ".repeat(81) }, { ...five, extra: false }]) {
    expect(() => readQuota([five, wrong], now), JSON.stringify(wrong)).toThrow("QUOTA_UNAVAILABLE");
  }
  for (const wrong of [undefined, {}, [], Array(49).fill(five)]) expect(() => readQuota(wrong, now)).toThrow("QUOTA_UNAVAILABLE");
});

it("使い方が、期間の進み方より何ポイント速いかを出す", () => {
  expect(quotaProgress(five, now)).toBe(15);
  expect(quotaProgress({ ...five, remaining: 60 }, now)).toBe(-20);
  expect(quotaProgress(five, five.resetsAt)).toBeUndefined();
  expect(quotaProgress({ remaining: 50 }, now)).toBeUndefined();
});
