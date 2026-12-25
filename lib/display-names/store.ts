"use client";

import { useSyncExternalStore } from "react";
import { findHiddenChars } from "../hidden-chars";
import { agentTitle } from "../office/agents";
import { PROVIDER_LABELS, SELECTABLE_PROVIDERS } from "../types";
import { nameCatalog, type DisplayNames, type NameId, type NameLocale } from "./catalog";

// アプリの設定・会話と別に保存する。名称を戻しても、言語や操作の設定は変えない。
export const DISPLAY_NAMES_KEY = "unicrew.displayNames.v1";
export const NAME_LIMIT = 24;
export type NameError = "empty" | "long" | "invalid" | "reserved" | "duplicate" | "changed" | "failed" | "corrupt";
type Snapshot = Readonly<Record<NameLocale, DisplayNames>> & { readonly issue?: "failed" | "corrupt" };
const empty: Snapshot = { ja: {}, en: {} };
const unreadable: Snapshot = { ...empty, issue: "failed" };

export function nameSearchKey(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, "")
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

const agents = new Set([...SELECTABLE_PROVIDERS.flatMap((id) => [id, PROVIDER_LABELS[id], agentTitle(id)]),
  "Claude Code", "Codex CLI", "Gemini CLI", "AI", "AI 未設定", "AI not set", "UNICREW", "RUNner",
].map(nameSearchKey));
const fixed = new Set([
  "画面の名称", "Display names", "元の名前", "表示名", "Original name", "Display name",
  "削除", "削除する", "消去", "許可", "許可する", "拒否", "承認", "確認待ち", "停止", "止める", "送信", "送る",
  "毎回聞く", "ほぼ全自動", "完全自動", "全自動", "許可しない", "キャンセル", "中止", "消す",
  "Ask every time", "Almost automatic", "Fully automatic", "Don't allow", "Decline", "Reject", "Confirm", "Discard",
  "購入", "支払う", "料金", "実行", "実行する", "公開", "更新を適用", "保存", "保存する", "既定に戻す", "取り消す", "閉じる",
  "Delete", "Remove", "Allow", "Deny", "Approve", "Needs you", "Stop", "Send", "Buy", "Pay", "Run", "Publish", "Apply update",
  "Save", "Reset", "Cancel", "Close", "OK",
].map(nameSearchKey));
const originals = new Map<string, NameId>();
for (const [id, entry] of nameCatalog) {
  for (const name of [entry.ja, entry.en]) originals.set(nameSearchKey(name), id);
}

/** stored＝保存済みの値を読むとき。保存したときに有効だった名前は、あとの版で増えた元の名前と重なっても読み込みを止めない。 */
export function nameError(id: NameId, value: string, locale: NameLocale, names: DisplayNames, stored = false): NameError | undefined {
  const original = nameCatalog.get(id);
  if (!original) return "invalid";
  const text = value.trim();
  if (!text) return "empty";
  if (/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u2800]/u.test(value) || findHiddenChars(value).length ||
    !/[^\p{M}\p{Z}\p{Cf}]/u.test(text)) return "invalid";
  if (text === original[locale]) return;
  if (Array.from(text).length > NAME_LIMIT) return "long";
  const key = nameSearchKey(text);
  if (fixed.has(key) || agents.has(key.replace(/[0-9]+$/, ""))) return "reserved";
  const owner = originals.get(key);
  if (owner && owner !== id && !stored) return "duplicate";
  if (Object.entries(names).some(([other, label]) => other !== id && nameSearchKey(label) === key)) return "duplicate";
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** 壊れた設定を、勝手に初期化したり、知らないキーの値を画面に出したりしない。 */
function parse(raw: string | null): Snapshot {
  if (raw === null) return empty;
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return { ...empty, issue: "corrupt" }; }
  if (!record(data)) return { ...empty, issue: "corrupt" };
  const result: Record<NameLocale, Partial<Record<NameId, string>>> = { ja: {}, en: {} };
  let invalid = false;
  for (const lang of ["ja", "en"] as const) {
    const saved = data[lang];
    if (saved === undefined) continue;
    if (!record(saved)) { invalid = true; continue; }
    for (const [id, term] of nameCatalog) {
      if (!Object.hasOwn(saved, id)) continue;
      const value = saved[id];
      if (typeof value !== "string" || nameError(id, value, lang, result[lang], true)) {
        invalid = true;
        continue;
      }
      if (value.trim() !== term[lang]) result[lang][id] = value.trim();
    }
  }
  return invalid ? { ...result, issue: "corrupt" } : result;
}

const listeners = new Set<() => void>();
let snapshot = empty;
let lastRaw: string | null | undefined;
function read() {
  const raw = window.localStorage.getItem(DISPLAY_NAMES_KEY);
  if (lastRaw !== raw) {
    snapshot = parse(raw);
    lastRaw = raw;
  }
  return snapshot;
}
function refresh() {
  const old = snapshot;
  try { read(); } catch (error) {
    console.warn("画面の名称を読み取れませんでした", error);
    lastRaw = undefined;
    snapshot = unreadable;
  }
  if (snapshot !== old) listeners.forEach((listener) => listener());
}
function changed(event: StorageEvent) {
  if (event.key === null || event.key === DISPLAY_NAMES_KEY) refresh();
}
function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    window.addEventListener("storage", changed);
    refresh();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", changed);
  };
}

// 画面の翻訳関数の参照が変わると定期実行などの Effect まで再開する。表示時にだけ最新版を読む。
export function currentNames(locale: NameLocale): DisplayNames {
  return snapshot[locale];
}

export function useDisplayNames() {
  return useSyncExternalStore(subscribe, () => snapshot, () => empty);
}

type Change =
  | { id: NameId; value: string; original?: string }
  | { reset: true; original: DisplayNames }
  | { repair: true };

/** 別の窓で同じ行が変わっていたら止める。他の行の変更は最新の一覧に合流する。 */
export async function updateNames(locale: NameLocale, change: Change): Promise<NameError | undefined> {
  const commit = (): NameError | undefined => {
    refresh();
    if (snapshot.issue === "failed") return "failed";
    if ("repair" in change) {
      if (snapshot.issue !== "corrupt") return "changed";
    } else if (snapshot.issue) return snapshot.issue;
    const current = snapshot[locale];
    const data: Record<string, unknown> = lastRaw && !snapshot.issue ? JSON.parse(lastRaw) : { ja: snapshot.ja, en: snapshot.en };
    if ("id" in change) {
      if (current[change.id] !== change.original) return "changed";
      const error = nameError(change.id, change.value, locale, current);
      if (error) return error;
      const value = change.value.trim();
      const entries = { ...(data[locale] as Record<string, unknown>) };
      if (value === nameCatalog.get(change.id)![locale]) delete entries[change.id];
      else entries[change.id] = value;
      data[locale] = entries;
    } else if ("reset" in change) {
      if (JSON.stringify(change.original) !== JSON.stringify(current)) return "changed";
      delete data[locale];
    }
    const raw = JSON.stringify(data);
    window.localStorage.setItem(DISPLAY_NAMES_KEY, raw);
    refresh();
    if (lastRaw !== raw) return "changed";
  };
  try {
    if (!navigator.locks) return commit();
    return await navigator.locks.request(DISPLAY_NAMES_KEY, commit);
  } catch (error) {
    console.warn("画面の名称を保存できませんでした", error);
    return "failed";
  }
}
