import { agentAddress } from "./agents";
import { shareable } from "./shareable";
import { copyModelChoice, oneTurnChoice, type ModelChoice } from "./model-options";
import type { Office, Staff } from "./types";

// T3 Code の composerDraftStore.ts と同様に会話別に保つ。UNICREW では窓をまたがず、添付を記録しない。
export const DRAFTS_KEY = "unicrew.composerDrafts.v1";
type Drafts = {
  texts: Record<string, string>;
  choices: Record<string, ModelChoice | null>;
};
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** 本文は相手の固定 ID、モデル指定は AI の再割り当ても含めた宛先に結び付ける。 */
export function draftKey(office: Office, staff?: Staff | null) {
  return JSON.stringify([office.id, !staff || staff.lead ? null : staff.id]);
}
export function modelKey(office: Office, staff: Staff | null | undefined = office.staff.find((s) => s.lead)) {
  return JSON.stringify([office.id, office.workspace, staff && agentAddress(staff)]);
}

function belongsTo(key: string, length: number): string | null {
  try {
    const parts: unknown = JSON.parse(key);
    if (!Array.isArray(parts) || parts.length !== length || typeof parts[0] !== "string" || !parts[0] ||
        parts.some((value) => typeof value !== "string" && value !== null)) return null;
    return parts[0];
  } catch { return null; }
}

export function withoutOffice<T>(source: Record<string, T>, id: string) {
  return Object.fromEntries(Object.entries(source).filter(([key]) =>
    belongsTo(key, 2) !== id && belongsTo(key, 3) !== id));
}

export function loadWindowDrafts(storage?: StorageLike): Drafts & { problem?: boolean } {
  const drafts: Drafts = { texts: {}, choices: {} };
  if (!storage && typeof window === "undefined") return drafts;
  try {
    const raw = (storage ?? window.sessionStorage).getItem(DRAFTS_KEY);
    if (raw === null) return drafts;
    const data = JSON.parse(raw);
    if (!data || typeof data.texts !== "object" || typeof data.choices !== "object") throw Error("DRAFT_FORMAT");
    for (const [key, text] of Object.entries(data.texts)) {
      if (belongsTo(key, 2) && typeof text === "string" && text) drafts.texts[key] = text;
    }
    for (const [key, value] of Object.entries(data.choices)) {
      if (belongsTo(key, 3) && oneTurnChoice(value)) {
        drafts.choices[key] = copyModelChoice(value);
      }
    }
    return drafts;
  } catch (error) {
    console.warn("この窓の下書きを読み取れませんでした", error instanceof Error ? error.name : "storage");
    return { ...drafts, problem: true };
  }
}

export function saveWindowDrafts(drafts: Drafts, storage?: StorageLike) {
  try {
    const target = storage ?? window.sessionStorage;
    // 秘密が含まれる文は入力欄だけに保ち、窓の再読み込み用にも書き出さない。
    const texts = Object.fromEntries(Object.entries(drafts.texts).filter(([key, value]) =>
      belongsTo(key, 2) && shareable(value, Number.MAX_SAFE_INTEGER)));
    const choices: Drafts["choices"] = {};
    for (const [key, value] of Object.entries(drafts.choices)) {
      if (belongsTo(key, 3) && oneTurnChoice(value)) {
        choices[key] = copyModelChoice(value);
      }
    }
    if (Object.keys(texts).length || Object.keys(choices).length) target.setItem(DRAFTS_KEY, JSON.stringify({ texts, choices }));
    else target.removeItem(DRAFTS_KEY);
    return true;
  } catch (error) {
    console.warn("この窓の下書きを保存できませんでした", error instanceof Error ? error.name : "storage");
    return false;
  }
}
