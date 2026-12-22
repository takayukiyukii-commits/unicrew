"use client";

import { useEffect, useState } from "react";
import { agentTitle } from "@/lib/office/agents";
import { useOfficeT } from "@/lib/office/i18n";
import { initialAgent } from "@/lib/office/new-chat";
import { initialList, parseModelList, pickerModels, readModelList, watchModelLists } from "@/lib/office/model-preferences";
import { copyModelChoice, isModelChoice, isModelProvider, namedProvider, selectable, type ModelChoice, type ModelRow } from "@/lib/office/model-options";
import { connectionName, GLIMMER_ID, GLIMMER_NAME, pickerTitle, previousModel } from "@/lib/office/provider-switch";
import { isSetUp } from "@/lib/provider-registry";
import type { Office, Staff } from "@/lib/office/types";
import { SELECTABLE_PROVIDERS, type AppSettings, type Provider } from "@/lib/types";
import { ollamaLocalModels, opencodeModelIsSet, type CliEntry } from "@/lib/tauri";
import type { useChatProviders } from "./ComposerProvider";
import type { Connection, PickerItem } from "./ModelBrowser";
import type { useTurnModel } from "./ModelPicker";
import { useModelCatalog } from "./useModelCatalog";
import { useNamedModels, useRemoteLevels } from "./useNamedModels";

type Sources = {
  office: Office; staff: Staff; settings: AppSettings; control: ReturnType<typeof useTurnModel>;
  providers: ReturnType<typeof useChatProviders>; allowChange: boolean; transferring: boolean;
};

export function usePickerConnections({ office, staff, settings, control, providers, allowChange, transferring }: Sources) {
  const { t } = useOfficeT();
  const { entries, states } = providers;
  function connection(provider: Provider, entry?: CliEntry): Connection {
    const current = provider === staff.provider && entry?.id === staff.cliProfile;
    const saved = !current ? previousModel(office, staff, provider, entry?.id) : undefined;
    const name = connectionName(provider, entry?.name ?? (entries.some(e => e.provider === provider) ? t("profile.default") : undefined));
    const billed = entry?.billing ? " · " + (entry.billing === "gemini" ? "Gemini" : "Google Cloud") + " · " + t("picker.charged") : "";
    const restricted = entry && (settings.authMode !== "subscription" || (provider === "codex" && settings.codexWsl !== undefined));
    const ready = current || entry || isSetUp(states[provider] ?? "unknown");
    const label = [name,
      restricted ? t("profile.mode") : !ready ? t(states[provider] ? "picker.ready" : "model.probing") :
        !current && !entry && states[provider] === "installed" ? t("model.installed") : ""].filter(Boolean).join(" · ") + billed;
    return { key: entry?.id ?? provider, provider, entry, label, current,
      disabled: !ready || !!restricted || (!current && !allowChange) || (transferring && !!entry),
      returning: !!saved, normal: current ? control.normal : saved ?? initialAgent(provider).choice ?? null };
  }
  // 登録した接続先は通常の接続と同じ AI でも分けて扱う。
  return [...entries.map(entry => connection(entry.provider, entry)), ...SELECTABLE_PROVIDERS.map(id => connection(id))];
}

function namedLists() {
  return new Map(SELECTABLE_PROVIDERS.filter(namedProvider).map(provider => {
    const raw = readModelList(provider);
    return [provider, { raw, prefs: parseModelList(provider, raw) }];
  }));
}

/** OpenCode の一覧に Glimmer があったか。作業フォルダ・接続先ごとに、最後にうまく読めた結果だけを持つ（アプリを閉じると消える）。 */
const openCodeListings = new Map<string, boolean>();

/** 試験用。覚えている一覧の結果を消す。 */
export function forgetOpenCodeListings() {
  openCodeListings.clear();
}

// unlisted＝OpenCode の一覧にない。configured＝OpenCode の設定でモデルが決めてあり、一覧を見ないと使えるか分からない。
type GlimmerStatus = "checking" | "installed" | "missing" | "unknown" | "unlisted" | "configured";

/** 送るときに OpenCode が受け付けるのは、OpenCode の一覧にある ID だけ。手元に入っていても、それだけでは送れるとは限らない。 */
function useGlimmerCheck(selected: boolean, workspace: string | null | undefined, listed: boolean | undefined, reread: () => void) {
  const [status, setStatus] = useState<GlimmerStatus>("checking");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!selected) {
      setStatus("checking");
      return;
    }
    if (listed) {
      setStatus("installed");
      return;
    }
    setStatus("checking");
    let active = true;
    void Promise.all([ollamaLocalModels(), listed === undefined ? opencodeModelIsSet(workspace) : false]).then(([names, set]) => {
      if (!active) return;
      const here = names?.includes(GLIMMER_NAME) || names?.includes(GLIMMER_NAME + ":latest");
      if (names && !here) setStatus("missing");
      else if (listed === false) setStatus("unlisted");
      // 設定を確かめられなかったとき（null）も、一覧で確かめるまで保存しない（第7回 監査 R7-7）
      else if (set !== false) setStatus("configured");
      else setStatus(names === null ? "unknown" : "installed");
    });
    return () => { active = false; };
  }, [selected, attempt, workspace, listed]);
  function retry() {
    setStatus("checking");
    setAttempt(n => n + 1);
    // 一覧で「無い」と確かめた後は、入れた直後でも一覧が古いまま。OpenCode の一覧も読み直す（第7回 監査 R7-4）
    if (listed === false) reread();
  }
  return selected ? { status, retry } : undefined;
}

export type GlimmerCheck = ReturnType<typeof useGlimmerCheck>;

/** 確かめ終わって、送れないと分かっていない（確かめられなかったときは案内だけ出して保存を許す）。 */
export function glimmerReady(check: GlimmerCheck) {
  return !!check && (check.status === "installed" || check.status === "unknown");
}

// T3 Code 64fe9a63 apps/web/src/components/chat/ModelPickerContent.tsx、modelPickerKeys.ts。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function usePickerCatalogs({ office, staff, control, settings }: Sources, connections: Connection[],
  target: Connection, edited: ModelChoice | null, query: string, favorites: boolean) {
  const { t } = useOfficeT();
  const { provider, entry, current, normal } = target;
  const [lists, setLists] = useState(namedLists);
  useEffect(() => watchModelLists(() => setLists(namedLists())), []);
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const across = !!terms.length || favorites;
  const enabled = (id: Provider) => id !== "claude" || settings.authMode === "subscription";
  const preview = useModelCatalog(!current && !target.disabled && enabled(provider) ? provider : undefined, normal, true, false, true, entry?.id);
  const catalog = current ? control.catalog : preview;
  // 横断検索だけで別の登録先や休止中の環境を起こさない。
  const needs = (id: Provider) => across && enabled(id) &&
    connections.some(c => c.key === id && !c.disabled && !c.current && c !== target);
  const claude = useModelCatalog(needs("claude") ? "claude" : undefined, null, true);
  const codex = useModelCatalog(needs("codex") ? "codex" : undefined, null, true);
  const found = useNamedModels(office, provider, staff.id, enabled(provider) && !target.disabled, catalog.place, { profile: entry?.id });
  const source = JSON.stringify([office.id, office.createdAt, office.workspace, office.folderVisit, office.worktree?.branch,
    office.localBranch?.current, staff.id, provider, catalog.place, entry?.id]);
  const saved = current ? control.value : normal;
  const candidate = edited ?? (saved && copyModelChoice(saved));
  const levels = useRemoteLevels(provider, source, office.workspace, candidate, !target.disabled, entry?.id);
  // null は確認失敗。未確認と区別し、別の候補を見た後も古い強さを使わせない。
  const [checkedLevels, setCheckedLevels] = useState(() => new Map<string, ModelRow | null>());
  const model = candidate?.model;
  const result = levels.status === "failed" ? null : levels.row;
  useEffect(() => {
    if (model && result !== undefined) setCheckedLevels(prev => new Map(prev).set(JSON.stringify([target.key, model]), result));
  }, [target.key, model, result]);
  function levelsFor(c: Connection, model: string) {
    if (c === target && candidate?.model === model && result !== undefined) return result;
    return checkedLevels.get(JSON.stringify([c.key, model]));
  }
  const checked = candidate ? levelsFor(target, candidate.model) : undefined;
  const connected = isModelProvider(provider) && found.status === "loaded";
  // 名前を手で入力できる AI は、本人が一覧を取得したら保存名の候補よりそちらを優先する。
  const unlisted = target.returning && namedProvider(provider) && normal && normal.model !== provider + ":" &&
    (found.status === "loaded" || found.status === "empty") && !found.ids.some(row => row.id === normal.model);
  const local = unlisted ? catalog.rows.filter(row => row.id !== normal.model) : catalog.rows;
  // OpenCode の一覧を読んだあとは、送るときと同じ一覧に Glimmer がちょうどその ID であるかで決める。
  const read = provider === "opencode" && (found.status === "loaded" || found.status === "empty")
    ? found.ids.some(row => row.id === GLIMMER_ID) : undefined;
  // 読み直しの失敗や、別の AI へ行って戻ったときも、同じ場所で最後に読めた結果を使う（第7回 監査 R7-3）
  const listingKey = JSON.stringify([office.id, office.createdAt, office.workspace, provider, entry?.id ?? null, catalog.place ?? null]);
  useEffect(() => {
    if (read !== undefined) openCodeListings.set(listingKey, read);
  }, [listingKey, read]);
  const listed = read ?? openCodeListings.get(listingKey);
  // Glimmer の既定タグは、タグなしの ID も一覧にあるときだけ、おすすめと同じ1行にまとめる。保存済みの名前はそのまま残す。
  const rows = connected ? pickerModels(found.ids, catalog.prefs ?? initialList(), current ? control.value?.model : undefined) :
    [...local, ...found.ids.filter(row => !(read && row.id === GLIMMER_ID + ":latest") && !local.some(known => known.id === row.id))];
  // 一覧の読み込み中に既定に戻したり、読み込み後に本人の編集を上書きしたりしない。
  const missing = target.returning && !edited && normal && (namedProvider(provider)
    ? unlisted || (checked && normal.effort && !checked.efforts.includes(normal.effort))
    : !catalog.loading && !selectable(rows, normal));
  const draft = missing ? initialAgent(provider).choice ?? null : candidate;
  const glimmer = useGlimmerCheck(draft?.model === GLIMMER_ID, office.workspace, listed, () => void found.read());
  const remote: typeof levels = missing ? { ...levels, enabled: false, row: undefined, status: undefined } :
    { ...levels, row: checked ?? undefined, status: levels.status ?? (checked === null ? "failed" : undefined) };
  if (missing && draft && !rows.some(row => row.id === draft.model)) {
    const fallback = catalog.allRows.find(row => row.id === draft.model);
    if (fallback) rows.push(fallback);
  }
  const active = remote.row ?? rows.find(row => row.id === draft?.model);
  const busy = found.status === "loading" || levels.status === "loading";
  function unavailableEffort(choice: ModelChoice | null, item?: PickerItem) {
    if (!choice?.effort) return false;
    const c = item?.connection ?? target;
    const row = namedProvider(c.provider) ? levelsFor(c, choice.model) : item?.row ?? rows.find(r => r.id === choice.model);
    return row === null || (!!row && !row.efforts.includes(choice.effort));
  }
  function validChoice(choice: ModelChoice | null, item?: PickerItem) {
    const c = item?.connection ?? target;
    if (c.disabled || !choice || busy) return false;
    return namedProvider(c.provider) ? isModelChoice(choice, c.provider) && !unavailableEffort(choice, item) :
      selectable(item ? [item.row] : rows, choice);
  }
  const valid = validChoice(draft);
  const items: PickerItem[] = [];
  for (const c of connections) {
    if (c.disabled || !enabled(c.provider) || (!across && c !== target)) continue;
    const data = c === target ? catalog : c.current ? control.catalog :
      c.entry ? undefined : c.provider === "claude" ? claude : c.provider === "codex" ? codex : undefined;
    let candidates: ModelRow[] = c === target ? rows : data?.rows ??
      (namedProvider(c.provider) && !c.entry ? [{ id: `${c.provider}:`, efforts: [] }] : []);
    if (c.provider === "opencode" && !candidates.some(row => row.id === GLIMMER_ID)) {
      candidates = [...candidates, { id: GLIMMER_ID, efforts: [] }];
    }
    const preferences = namedProvider(c.provider) ? lists.get(c.provider) : data;
    // 本人が星を付けた名前だけは、接続先に空の会話を作らずに呼び出せる。
    if (namedProvider(c.provider) && preferences?.prefs && candidates.length) {
      const ids = preferences.prefs.favorites.filter(id => !candidates.some(row => row.id === id));
      candidates = pickerModels([...candidates, ...ids.map(id => ({ id, efforts: [] }))], preferences.prefs, c.current ? control.value?.model : undefined);
    }
    for (const row of candidates) {
      const favorite = preferences?.prefs?.favorites.includes(row.id);
      if (!terms.length && favorites && !favorite) continue;
      const name = agentTitle(c.provider);
      const title = pickerTitle(row.id, t);
      const haystack = [name, c.entry?.name, title, row.id].join(" ").toLowerCase();
      if (!terms.every(term => haystack.includes(term))) continue;
      const subtitle = row.id === GLIMMER_ID ? `ollama/${GLIMMER_NAME}` : undefined;
      items.push({ key: JSON.stringify([c.key, row.id]), connection: c, title, subtitle, row, catalog: preferences });
    }
  }
  if (terms.length) items.sort((a, b) => Number(!!b.catalog?.prefs?.favorites.includes(b.row.id)) - Number(!!a.catalog?.prefs?.favorites.includes(a.row.id)));
  return { items, catalog, found, active, remote, draft, glimmer, valid, validChoice, unavailableEffort, busy, canChoose: enabled(provider) };
}
