/**
 * 下書きの退避（T3 Code の「Park」にあたる）。入力欄の書きかけを脇に置き、あとで戻す。
 * 会社ごとに localStorage（`unicrew.office.stash.v1.<会社ID>`）へ。新しいものが先・上限 MAX_STASH 件・1件 4000字。
 * 画面・保存先には直接触れない純粋な関数と、読み書きの薄い入口だけ。
 */

import type { ModelId } from "../types";
import { copyModelChoice, isModelChoice, sameModel, type ModelChoice } from "./model-options";
import { shareable } from "./shareable";

export const MAX_STASH = 5;
export const MAX_STASH_TEXT = 4000;
export const stashKey = (officeId: string) => `unicrew.office.stash.v1.${officeId}`;

export type StashItem = { id: string; text: string; at: number } & Partial<ModelChoice>;

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** 書きかけを脇に置く（空なら置かない・同じ文とモデルの組み合わせは先頭へ寄せるだけ） */
export function pushStash(list: StashItem[], text: string, at: number, model?: ModelId | ModelChoice | null): StashItem[] {
  const body = text.trim();
  if (!body || !shareable(body, MAX_STASH_TEXT)) return list;
  const value = typeof model === "string" ? { model } : model;
  const rest = list.filter((x) => x.text !== body || !sameModel(stashChoice(x), value));
  if (rest.length >= MAX_STASH) return list;
  return [{ id: `s${at.toString(36)}${Math.random().toString(36).slice(2, 6)}`, text: body, at, ...(value ? copyModelChoice(value) : {}) }, ...rest];
}

export function stashChoice(item: StashItem): ModelChoice | null {
  return isModelChoice(item) ? copyModelChoice(item) : null;
}

export function removeStash(list: StashItem[], id: string): StashItem[] {
  return list.filter((x) => x.id !== id);
}

/** 保存から読む（形の合わないものは捨てる） */
export function parseStash(raw: string | null): StashItem[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v
      .filter((x): x is StashItem => !!x && typeof x === "object" && typeof x.id === "string" && typeof x.text === "string" && typeof x.at === "number")
      .map((x) => ({ id: x.id, text: x.text.slice(0, MAX_STASH_TEXT), at: x.at, ...stashChoice(x) }))
      .slice(0, MAX_STASH);
  } catch {
    return [];
  }
}

export function loadStash(officeId: string, store: KV | null = typeof window === "undefined" ? null : window.localStorage): StashItem[] {
  try {
    return parseStash(store?.getItem(stashKey(officeId)) ?? null);
  } catch {
    return [];
  }
}

/** 保存する。書けなかったら false を返し、画面は元の下書きを保つ */
export function saveStash(officeId: string, list: StashItem[], store: KV | null = typeof window === "undefined" ? null : window.localStorage, expected?: StashItem[]): boolean {
  if (!store || list.length>MAX_STASH) return false;
  try {
    if (expected) {
      const raw=store.getItem(stashKey(officeId));
      const items:unknown=raw===null?[]:JSON.parse(raw);
      if(!Array.isArray(items)||items.length!==expected.length||JSON.stringify(parseStash(raw))!==JSON.stringify(expected))return false;
    }
    if (list.length === 0) store.removeItem(stashKey(officeId));
    else store.setItem(stashKey(officeId), JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/** 会社を消したときに一緒に消す */
export function deleteStash(officeId: string, store: KV | null = typeof window === "undefined" ? null : window.localStorage): void {
  try {
    store?.removeItem(stashKey(officeId));
  } catch {
    /* 消せなくても続ける */
  }
}

/**
 * 同じ依頼を続けて送ろうとしているか（T3 の「前の依頼がまだ動いているかもしれません」）。
 * 取りまとめ役が動いている間に、直前に送ったのと同じ文を 2分以内にもう一度送るときだけ確かめる
 */
export const RESEND_WINDOW_MS = 120_000;
export function looksLikeResend(text: string, last: { text: string; at: number } | null, busy: boolean, now: number): boolean {
  if (!busy || !last) return false;
  return last.text.trim() === text.trim() && now - last.at <= RESEND_WINDOW_MS;
}
