"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { initialList, parseModelList, pickerModels, readModelList, watchModelLists } from "@/lib/office/model-preferences";
import { savedCodexPlace, watchCodexPlace } from "@/lib/office/codex-place";
import { catalogRound, forgetWslCatalogs, keepCatalog, keptCatalog, watchWslCatalogs } from "@/lib/office/wsl-catalog";
import { agentConnectedModels, agentModelCatalog } from "@/lib/tauri";
import {
  connectedClaude, fixedModel, hasRemoteLevels, namedProvider, isModelChoice, isExtraModel, isModelProvider, modelRows, modelTitle, type ExtraModel, readCatalog, selectable, type ModelChoice, type ModelCatalog, type ModelProvider,
} from "@/lib/office/model-options";

// 開いたときに調べる。同時に同じ一覧を開いた場合は CLI の問い合わせをまとめる。
const reading = new Map<string, Promise<ModelCatalog | null>>();
export function loadModelCatalog(provider: ModelProvider, requested?: ExtraModel, place?: string, profile?:string) {
  const round = place === undefined ? 0 : catalogRound();
  const key = JSON.stringify([provider, requested, place, round, profile]);
  const pending = reading.get(key);
  if (pending) return pending;
  const model = requested ? modelTitle(requested) : undefined;
  const next = (profile === undefined ? agentModelCatalog(provider,model,place) : agentModelCatalog(provider,model,place,profile))
    .then((raw) => {
      const catalog = readCatalog(provider, raw, requested);
      if (place !== undefined && catalog) keepCatalog(place, catalog, round);
      return catalog;
    })
    .catch((error) => { console.warn("CLI のモデル一覧を確認できませんでした", error); return null; })
    .finally(() => reading.delete(key));
  reading.set(key, next);
  return next;
}

/** 会話の画面の Codex を動かす WSL の名前。この PC で動かすとき・Codex でないときは undefined。 */
export const useCodexPlace = (codex: boolean) =>
  useSyncExternalStore(watchCodexPlace, () => codex ? savedCodexPlace() : undefined, () => undefined);

/**
 * Codex の一覧は、会話の画面で動かす場所（この PC か WSL）の物を読む。onPc はいつもこの PC で動かす用途（題名など）。
 * wakesWsl が false の画面（設定）は、ボタンを押すまで WSL の一覧を読まない。開いただけで WSL を起こさないため。
 */
export function useModelCatalog(provider: string | undefined, current: ModelChoice | null, checkOnOpen = false, onPc = false, wakesWsl = !checkOnOpen, profile?:string) {
  const [result, setResult] = useState<{ provider: ModelProvider; place?: string; profile?:string; round: number; extra?: ExtraModel; catalog: ModelCatalog | null }>();
  const [attempt, setAttempt] = useState(0);
  const [requested, setRequested] = useState(false);
  const source = provider && isModelProvider(provider) ? provider : null;
  const place = useCodexPlace(source === "codex" && !onPc && profile === undefined);
  const round = useSyncExternalStore(watchWslCatalogs, () => place === undefined ? 0 : catalogRound(), () => 0);
  const kept = useSyncExternalStore(watchWslCatalogs, () => keptCatalog(place), () => undefined);
  const refresh = useCallback(() => {
    if (place !== undefined) forgetWslCatalogs();
    setResult(undefined);
    setRequested(true);
    setAttempt((n) => n + 1);
  }, [place]);
  const raw = useSyncExternalStore(watchModelLists, () => readModelList(source), () => null);
  const prefs = source ? parseModelList(source, raw) : null;
  const extra = source === "claude"
    ? prefs?.extra ?? (isExtraModel(current?.model) ? current.model : undefined)
    : undefined;
  const check = requested || ((place === undefined || wakesWsl) && (checkOnOpen || fixedModel(current?.model)));
  useEffect(() => {
    if (!check || !source || kept) return;
    let alive = true;
    void loadModelCatalog(source, extra, place, profile).then((catalog) => { if (alive) setResult({ provider: source, extra, place, profile, round, catalog }); });
    return () => { alive = false; };
  }, [source, extra, place, profile, round, kept, check, attempt]);
  const catalog = kept ?? (result && result.provider === source && result.extra === extra && result.place === place && result.profile === profile && result.round === round
    ? result.catalog : undefined);
  // 新しい接続先で選んだモデルが同梱版に無い場合だけ、保存された指定の対応を確かめる。
  const [verified, setVerified] = useState<{ key:string; catalog:ModelCatalog | null }>();
  const missing = source && current && isModelChoice(current, source) &&
    (connectedClaude(current.model) || (source === "codex" && fixedModel(current.model))) &&
    check && catalog !== undefined && !selectable(catalog?.models ?? [], current)
    ? JSON.stringify([source, place, profile, round, current.model, current.effort, attempt]) : "";
  useEffect(() => {
    if (!missing || !source) return;
    let active = true;
    void (profile === undefined ? agentConnectedModels(source, place) : agentConnectedModels(source,place,profile)).then((raw) => {
      if (active) setVerified({ key:missing, catalog:readCatalog(source, raw) });
    }).catch(() => { if (active) setVerified({ key:missing, catalog:null }); });
    return () => { active = false; };
  }, [source, place, profile, missing]);
  const loading = !!source && check && catalog === undefined;
  /** 選ぶ窓を開いたとき。この PC は毎回読み直し、WSL は読めた物か、いま読んでいる物を使う。 */
  const open = () => { if (place !== undefined && (kept || loading)) setRequested(true); else refresh(); };
  const allRows = source ? modelRows(source, catalog) : [];
  if (missing && verified?.key === missing) {
    const match = verified.catalog?.models.find(row => row.id === current?.model);
    if (match) {
      const index = allRows.findIndex(row => row.id === match.id);
      if (index === -1) allRows.unshift(match);
      else allRows[index] = match;
    }
  }
  if (namedProvider(provider)) {
    allRows.push({ id: `${provider}:`, efforts: [] });
    if (current && isModelChoice(current, provider) && current.model !== `${provider}:`) {
      allRows.push({ id: current.model, efforts: [] });
    }
  }
  // 一覧で隠したことを、契約の変更やCLIでの非対応と混同しない。
  const rows = pickerModels(allRows, prefs ?? initialList(), current?.model);
  // モデルごとに問い合わせる強さは明示取得したときだけ一覧に載る。保存済みの指定は、送信前に CLI の実際の設定と再照合する。
  const ready = hasRemoteLevels(provider) ? isModelChoice(current, provider) : selectable(allRows, current);
  return { rows, allRows, prefs, raw, catalog, place, refresh, open, ready,
    loading:loading || (!!missing && verified?.key !== missing) };
}
