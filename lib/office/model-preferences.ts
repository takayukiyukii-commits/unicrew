import { preservePreference } from "./preference-repair";
import type { Provider } from "../types";
import { isExtraModel, isModelChoice, type ExtraModel, type ChatModel, type ModelProvider, type ModelRow } from "./model-options";

export const modelPrefsKey = "unicrew.model-list.v1.";
const changed = "unicrew:model-list";
export type ModelPrefs = { extra?: ExtraModel; hidden: ChatModel[]; favorites: ChatModel[]; order: ChatModel[] };
export const initialList = (): ModelPrefs => ({ hidden: [], favorites: [], order: [] });

export function readModelList(provider: Provider | null) {
  if (!provider) return null;
  try { return localStorage.getItem(modelPrefsKey + provider); }
  catch { return undefined; }
}

export function parseModelList(provider: Provider, raw: string | null | undefined): ModelPrefs | null {
  if (raw === null) return initialList();
  if (!raw || raw.length > 96_000) return null;
  try {
    const prefs = JSON.parse(raw);
    if (!prefs || typeof prefs !== "object" || Object.keys(prefs).some((k) => !["hidden", "favorites", "order", "extra"].includes(k))) return null;
    if (prefs.extra !== undefined && (provider !== "claude" || !isExtraModel(prefs.extra))) return null;
    for (const list of [prefs.hidden, prefs.favorites, prefs.order]) {
      if (!Array.isArray(list) || list.length > 256 || new Set(list).size !== list.length ||
          !list.every((model) => isModelChoice({ model }, provider) && (!isExtraModel(model) || model === prefs.extra))) return null;
    }
    return prefs;
  } catch { return null; }
}

// T3 Code 64fe9a63 apps/web/src/modelOrdering.ts と modelSelection.ts から移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
function rankByValue(values: readonly ChatModel[]) {
  return new Map(values.map((value, i) => [value, i]));
}

export function orderedModels(rows: readonly ModelRow[], prefs: ModelPrefs) {
  const favorites = new Set(prefs.favorites);
  const rank = rankByValue(prefs.order);
  const original = rankByValue(rows.map((v) => v.id));
  return [...rows].sort((a, b) => {
    if (favorites.has(a.id) !== favorites.has(b.id)) return favorites.has(a.id) ? -1 : 1;
    return (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size) ||
      original.get(a.id)! - original.get(b.id)!;
  });
}

export function pickerModels(rows: readonly ModelRow[], prefs: ModelPrefs, current?: ChatModel) {
  const hidden = new Set(prefs.hidden);
  return orderedModels(rows.filter((row) => !hidden.has(row.id) || row.id === current), prefs);
}

export type ModelListAction = "favorite" | "hide" | "up" | "down";

function toggle(values: ChatModel[], id: ChatModel) {
  return values.includes(id) ? values.filter((v) => v !== id) : [...values, id];
}

export function editModelList(rows: readonly ModelRow[], prefs: ModelPrefs, id: ChatModel, action: ModelListAction) {
  if (!rows.some((v) => v.id === id)) return null;
  if (action === "favorite") return { ...prefs, favorites: toggle(prefs.favorites, id) };
  if (action === "hide") {
    const hidden = toggle(prefs.hidden, id);
    // 追加モデルを外した後も組み込みの候補を一つは残す。
    return hidden.includes(id) && rows.every((r) => isExtraModel(r.id) || hidden.includes(r.id)) ? null : { ...prefs, hidden };
  }
  const sorted = orderedModels(rows, prefs);
  const at = sorted.findIndex((row) => row.id === id);
  const other = sorted[at + (action === "up" ? -1 : 1)]?.id;
  if (!other || prefs.favorites.includes(other) !== prefs.favorites.includes(id)) return null;
  // 調べ直したときに一時的に使えないモデルの順位も保つ。
  const order = [...new Set([...prefs.order, ...rows.map((m) => m.id)])];
  const a = order.indexOf(id);
  const b = order.indexOf(other);
  [order[a], order[b]] = [order[b], order[a]];
  return { ...prefs, order };
}

// 登録を外すときは追加の候補だけを一覧から外す。会話ごとの選択は変更しない。
export function withoutExtra(prefs: ModelPrefs): ModelPrefs {
  const keep = (id: ChatModel) => id !== prefs.extra;
  return { hidden: prefs.hidden.filter(keep), favorites: prefs.favorites.filter(keep), order: prefs.order.filter(keep) };
}

export function saveModelList(provider: Provider, previous: string | null | undefined, next: ModelPrefs) {
  const raw = JSON.stringify(next);
  if (!parseModelList(provider, previous) || !parseModelList(provider, raw)) return "invalid";
  const key = modelPrefsKey + provider;
  try {
    if (localStorage.getItem(key) !== previous) return "conflict";
    if (next.extra || next.hidden.length || next.favorites.length || next.order.length) localStorage.setItem(key, raw);
    else localStorage.removeItem(key);
  } catch { return "failed"; }
  window.dispatchEvent(new Event(changed));
  return "saved";
}

export function repairModelList(provider: ModelProvider, raw: string) {
  if (parseModelList(provider, raw)) return "invalid";
  const key = modelPrefsKey + provider;
  if (readModelList(provider) !== raw) return "conflict";
  if (!preservePreference(key, raw)) return "repairFailed";
  try {
    if (localStorage.getItem(key) !== raw) return "conflict";
    localStorage.removeItem(key);
  } catch { return "failed"; }
  window.dispatchEvent(new Event(changed));
  return "saved";
}

export function watchModelLists(refresh: () => void) {
  const storage = (e: StorageEvent) => { if (!e.key || e.key.startsWith(modelPrefsKey)) refresh(); };
  window.addEventListener("storage", storage);
  window.addEventListener(changed, refresh);
  return () => {
    window.removeEventListener("storage", storage);
    window.removeEventListener(changed, refresh);
  };
}
