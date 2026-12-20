"use client";

import { useEffect, useState } from "react";
import { agentTitle } from "@/lib/office/agents";
import { useOfficeT } from "@/lib/office/i18n";
import { initialAgent } from "@/lib/office/new-chat";
import { initialList, parseModelList, pickerModels, readModelList, watchModelLists } from "@/lib/office/model-preferences";
import { isModelChoice, isModelProvider, namedProvider, selectable, type ModelChoice, type ModelRow } from "@/lib/office/model-options";
import { pickerTitle } from "@/lib/office/provider-switch";
import { isSetUp } from "@/lib/provider-registry";
import type { Office, Staff } from "@/lib/office/types";
import { SELECTABLE_PROVIDERS, type AppSettings, type Provider } from "@/lib/types";
import type { CliEntry } from "@/lib/tauri";
import type { useChatProviders } from "./ComposerProvider";
import type { Connection, PickerItem } from "./ModelBrowser";
import type { useTurnModel } from "./ModelPicker";
import { useModelCatalog } from "./useModelCatalog";
import { useNamedModels, useRemoteLevels } from "./useNamedModels";

type Sources = {
  office: Office; staff: Staff; settings: AppSettings; control: ReturnType<typeof useTurnModel>;
  providers: ReturnType<typeof useChatProviders>; allowChange: boolean; transferring: boolean;
};

export function usePickerConnections({ staff, settings, control, providers, allowChange, transferring }: Sources) {
  const { t } = useOfficeT();
  const { entries, states } = providers;
  function connection(provider: Provider, entry?: CliEntry): Connection {
    const current = provider === staff.provider && entry?.id === staff.cliProfile;
    const name = agentTitle(provider);
    const billed = entry?.billing ? " · " + (entry.billing === "gemini" ? "Gemini" : "Google Cloud") + " · " + t("picker.charged") : "";
    const restricted = entry && (settings.authMode !== "subscription" || (provider === "codex" && settings.codexWsl !== undefined));
    const ready = current || entry || isSetUp(states[provider] ?? "unknown");
    const label = [name, entry?.name ?? (entries.some(e => e.provider === provider) ? t("profile.default") : ""),
      restricted ? t("profile.mode") : !ready ? t(states[provider] ? "picker.ready" : "model.probing") :
        !current && !entry && states[provider] === "installed" ? t("model.installed") : ""].filter(Boolean).join(" · ") + billed;
    return { key: entry?.id ?? provider, provider, entry, label, current,
      disabled: !ready || !!restricted || (!current && !allowChange) || (transferring && !!entry),
      normal: provider === staff.provider ? control.normal : initialAgent(provider).choice ?? null };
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

// T3 Code 64fe9a63 apps/web/src/components/chat/ModelPickerContent.tsx、modelPickerKeys.ts。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function usePickerCatalogs({ office, staff, control, settings }: Sources, connections: Connection[],
  target: Connection, draft: ModelChoice | null, query: string, favorites: boolean) {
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
  const remote = useRemoteLevels(provider, source, office.workspace, draft, !target.disabled, entry?.id);
  const connected = isModelProvider(provider) && found.status === "loaded";
  const rows = connected ? pickerModels(found.ids, catalog.prefs ?? initialList(), current ? control.value?.model : undefined) :
    [...catalog.rows, ...found.ids.filter(row => !catalog.rows.some(known => known.id === row.id))];
  const active = remote.row ?? rows.find(row => row.id === draft?.model);
  const busy = found.status === "loading" || remote.status === "loading";
  const valid = !target.disabled && !!draft && !busy && (!remote.row || !draft.effort || remote.row.efforts.includes(draft.effort)) &&
    (namedProvider(provider) ? isModelChoice(draft, provider) : selectable(rows, draft));
  const items: PickerItem[] = [];
  for (const c of connections) {
    if (c.disabled || !enabled(c.provider) || (!across && c !== target)) continue;
    const data = c === target ? catalog : c.current ? control.catalog :
      c.entry ? undefined : c.provider === "claude" ? claude : c.provider === "codex" ? codex : undefined;
    let candidates: ModelRow[] = c === target ? rows : data?.rows ??
      (namedProvider(c.provider) && !c.entry ? [{ id: `${c.provider}:`, efforts: [] }] : []);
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
      items.push({ key: JSON.stringify([c.key, row.id]), connection: c, title, row, catalog: preferences });
    }
  }
  if (terms.length) items.sort((a, b) => Number(!!b.catalog?.prefs?.favorites.includes(b.row.id)) - Number(!!a.catalog?.prefs?.favorites.includes(a.row.id)));
  return { items, catalog, found, active, remote, valid, busy, canChoose: enabled(provider) };
}
