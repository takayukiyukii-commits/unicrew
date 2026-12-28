// @vitest-environment node
import { expect, it } from "vitest";
import type { AppSettings } from "./types";
import { makeClock, timeFormat } from "./time-format";
import { applyResets, plannedResets } from "./settings-registry";
import { diffSettings, syncLiveSettings } from "./settings-store";
import { placement } from "./office/organize";

it("画面の言語と時刻の設定は独立。深夜と正午の12時を区別し、24時ではなく0時から始める", () => {
  const instant = new Date(2026, 11, 14, 16, 7, 45);
  const stamp = instant.getTime();
  for (const locale of ["en", "ja"] as const) {
    const am = locale === "en" ? "12:07 AM" : "午前12:07";
    const pm = locale === "en" ? "12:07 PM" : "午後12:07";
    const time = locale === "en" ? "4:07 PM" : "午後4:07";
    const auto12 = makeClock(locale, undefined, "12-hour");
    const auto24 = makeClock(locale, "locale", "24-hour");
    const twelve = makeClock(locale, "12-hour", "24-hour");
    const full = makeClock(locale, "24-hour", "12-hour");
    expect(twelve.scheduled(0, 7)).toBe(am);
    expect(twelve.scheduled(12, 7)).toBe(pm);
    expect(twelve.time(stamp)).toBe(time);
    expect(auto12.time(instant)).toBe(time);
    expect(auto24.time(instant)).toBe("16:07");
    expect(full.scheduled(0, 7)).toBe("00:07");
    expect(full.scheduled(9, 7)).toBe("09:07");
    expect(full.time(instant)).toBe("16:07");
    expect(full.time(instant.toISOString())).toBe("16:07");
    for (const style of ["normal", "next", "short", "full", "check"] as const) {
      expect(full.date(instant, style)).toContain("16:07");
      expect(twelve.date(stamp, style)).toContain(locale === "en" ? "PM" : "午後");
    }
    expect(full.date(stamp)).toContain("2026");
    expect(full.date(stamp)).toContain("16:07:45");
    expect(full.date(stamp, "short")).not.toContain(":45");
  }
  expect(instant.getTime()).toBe(stamp);
});

it("予定日時は変えない。現地の時差を日時ごとに使い、異常な値は空欄にする", () => {
  const date = new Date(Date.UTC(2026, 0, 1, 12, 30));
  const clock = makeClock("en", "24-hour");
  date.getTimezoneOffset = () => -345;
  expect(clock.time(date)).toBe("18:15");
  date.getTimezoneOffset = () => 480;
  expect(clock.time(date)).toBe("04:30");
  expect(clock.scheduled(12, 30)).toBe("12:30");
  for (const [h, m] of [[24, 0], [10, 60], [-1, 0], [1, -1], [0, 1.5], [NaN, 1]]) {
    expect(clock.scheduled(h, m)).toBe("—");
  }
  for (const bad of [Infinity, 1e21, NaN, "bad-date", new Date(NaN)]) expect(clock.date(bad)).toBe("—");
  expect(timeFormat("12h")).toBe("locale");
  const start = new Date(2026, 11, 14, 17, 10).getTime();
  const reminder = { evening: "18:13" };
  const later = placement("evening", start, reminder);
  expect(makeClock("ja", "12-hour").time(later.until!)).toBe("午後6:13");
  expect(placement("evening", start, reminder)).toEqual(later);
  expect(later.until).toBe(start + 63 * 60_000);
});

it("保存、別窓への反映、一般を戻した時に予約・権限や他の設定を変更しない", () => {
  const before: AppSettings = { authMode: "subscription", showActivity: false, chatReminders: { tomorrow: "09:15" } };
  const after = { ...before, timeFormat: "12-hour" as const };
  expect(diffSettings(before, after).patch).toEqual({ timeFormat: "12-hour" });
  expect(syncLiveSettings(before, { ...after, authMode: "apikey" })).toEqual(after);
  expect(syncLiveSettings(after, before)).toEqual(before);
  const rows = plannedResets(after, "general").filter((r) => r.id === "timeFormat");
  expect(rows).toHaveLength(1);
  expect(applyResets(after, rows)).toEqual(before);
});
it("発言時刻は当日だけ時刻、別の日は月日、年が変われば年も示す", () => {
  const today = new Date(2026, 11, 17, 0, 1).getTime();
  const before = new Date(2026, 11, 16, 23, 59);
  const previous = new Date(2025, 11, 17, 0, 1);
  for (const locale of ["ja", "en"] as const) {
    const clock = makeClock(locale, "24-hour");
    expect(clock.message(today, today)).toBe("00:01");
    expect(clock.message(before, today)).toBe(clock.date(before, "check"));
    expect(clock.message(before, today)).toContain("23:59");
    expect(clock.message(previous, today)).toBe(clock.date(previous, "short"));
    expect(clock.message("invalid", today)).toBe("—");
  }
});
