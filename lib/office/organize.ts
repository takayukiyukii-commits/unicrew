import type { OfficeRun } from "./types";

export const ORGANIZE = ["normal", "pinned", "archived", "hour", "three", "evening", "tomorrow", "monday", "forever"] as const;
export type Choice = typeof ORGANIZE[number];
export type Placement = { mode: "pinned" | "archived" | "normal" | "later"; until?: number };
const HOUR = 3600000;
export type Reminders = { evening?: string; tomorrow?: string; monday?: string };
export const reminderChoices = ["evening", "tomorrow", "monday"] as const;
export const validTime = (raw: unknown): raw is string => typeof raw === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw);
export function reminderTime(key: keyof Reminders, reminders?: Reminders) {
  const time = reminders?.[key];
  return validTime(time) ? time : key === "evening" ? "18:00" : "09:00";
}
export const idleDays = [0, 1, 3, 7, 14, 30, 90] as const;
export function idlePeriod(value?: number) {
  return (idleDays.some((n) => n === value) ? value! : 7) * 24 * HOUR;
}

// T3 Code 64fe9a63 packages/client-runtime/src/state/threadSettled.ts の曜日と現地時刻の算出。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function placement(choice: Choice, now: number, reminders?: Reminders): Placement {
  if (choice === "normal" || choice === "pinned" || choice === "archived") return { mode: choice };
  if (choice === "forever") return { mode: "later" };
  if (choice === "hour" || choice === "three") return { mode: "later", until: now + (choice === "hour" ? 1 : 3) * HOUR };
  const date = new Date(now);
  const ahead = choice === "evening" ? 0 : choice === "tomorrow" ? 1 : (8 - date.getDay()) % 7 || 7;
  const [hour, minute] = reminderTime(choice, reminders).split(":").map(Number);
  date.setDate(date.getDate() + ahead);
  date.setHours(hour, minute, 0, 0);
  // 既存の「次の時刻」は今日を過ぎていたら翌日。日付を進めて夏時間の境界も保つ。
  if (date.getTime() <= now) date.setDate(date.getDate() + 1);
  return { mode: "later", until: date.getTime() };
}

export function mayOrganize(run: OfficeRun, id: string) {
  const rt = run.staff[id];
  return !!rt && (rt.status === "idle" || rt.status === "done") && !run.awaiting.includes(id)
    && run.approval?.staffId !== id && !run.permissions.some((p) => p.staffId === id)
    && !run.log.some((m) => m.staffId === id && m.kind === "question" && !m.answered);
}

export function sectionFor(run: OfficeRun, id: string, now: number, days?: number) {
  if (!mayOrganize(run, id)) return null;
  const entry = run.staff[id].placement;
  if (entry?.mode === "later" && (entry.until === undefined || entry.until > now)) return "later";
  if (entry?.mode === "archived" || entry?.mode === "pinned") return entry.mode;
  const last = run.threads?.[id]?.at(-1);
  const period = idlePeriod(days);
  if (entry?.mode === "later" && entry.until && now - entry.until < 24 * HOUR) return null;
  return entry?.mode !== "normal" && last && period > 0 && now - last.at >= period ? "archived" : null;
}
