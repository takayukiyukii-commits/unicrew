import type { Locale } from "./i18n";

// T3 Code 64fe9a63 apps/web/src/timestampFormat.ts の時刻指定、現地時刻の変換と書式の再利用を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export const timeFormats = ["locale", "12-hour", "24-hour"] as const;
export type TimeFormat = typeof timeFormats[number];

export function timeFormat(value: unknown): TimeFormat {
  return value === "12-hour" || value === "24-hour" ? value : "locale";
}

export function systemClock() {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 ? "12-hour" : "24-hour";
}

type Instant = number | string | Date;
type Style = "time" | "short" | "normal" | "full" | "next" | "check";

function getTimestampFormatOptions(twelve: boolean, style: Style): Intl.DateTimeFormatOptions {
  const base: Intl.DateTimeFormatOptions = { timeZone: "UTC", hourCycle: twelve ? "h12" : "h23" };
  if (style === "short" || style === "full") {
    return { ...base, dateStyle: style === "full" ? "medium" : "short", timeStyle: style === "short" ? "short" : "medium" };
  }
  return {
    ...base,
    hour: twelve ? "numeric" : "2-digit",
    minute: "2-digit",
    ...(style === "time" ? {} : { month: "numeric", day: "numeric" }),
    ...(style === "next" ? { weekday: "short" } : {}),
    ...(style === "normal" ? { year: "numeric", second: "2-digit" } : {}),
  };
}

// 表示対象日の時差を使う。別の季節の時差で予約日時をずらさない。
function wallClockAsUtc(date: Date) {
  return date.getTime() - date.getTimezoneOffset() * 60_000;
}

export function makeClock(locale: Locale, value?: TimeFormat, system = systemClock()) {
  const mode = timeFormat(value);
  const twelve = (mode === "locale" ? system : mode) === "12-hour";
  const cache = new Map<Style, Intl.DateTimeFormat>();
  function format(at: number, style: Style) {
    if (!Number.isFinite(at) || Math.abs(at) > 8.64e15) return "—";
    let stored = cache.get(style);
    if (!stored) {
      stored = new Intl.DateTimeFormat(locale === "ja" ? "ja-JP" : "en-US", getTimestampFormatOptions(twelve, style));
      cache.set(style, stored);
    }
    return stored.format(at);
  }
  function date(at: Instant, style: Style = "normal") {
    return format(wallClockAsUtc(at instanceof Date ? at : new Date(at)), style);
  }
  function scheduled(hour: number, minute: number) {
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return "—";
    // 「毎日18時」は実行予定日を確定せず表示する。時差や夏時間を二度適用しない。
    return format(Date.UTC(2000, 0, 1, hour, minute), "time");
  }
  function message(at: Instant, now = Date.now()) {
    const instant = at instanceof Date ? at : new Date(at);
    const day = new Date(now);
    const year = instant.getFullYear() === day.getFullYear();
    const today = year && instant.getMonth() === day.getMonth() && instant.getDate() === day.getDate();
    return date(instant, today ? "time" : year ? "check" : "short");
  }
  return { system, date, scheduled, message, time: (at: Instant) => date(at, "time") };
}
