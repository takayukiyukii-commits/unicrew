"use client";

import { SettingTile } from "@/components/SettingsLayout";
import { ArrowDown, ArrowUp, Eye, EyeOff, RefreshCw, Star } from "lucide-react";
import { useRef, useState } from "react";
import { askUser } from "@/lib/ask-user";
import { useTranslation } from "@/lib/i18n";
import { agentTitle } from "@/lib/office/agents";
import { modelTitle, type ChatModel, type ModelProvider } from "@/lib/office/model-options";
import {
  editModelList, initialList, orderedModels, repairModelList, saveModelList, withoutExtra, type ModelListAction, type ModelPrefs,
} from "@/lib/office/model-preferences";
import { ExtraModelSettings } from "./ExtraModelSettings";
import { ChatButton } from "./office/ChatHint";
import { OfficialMark } from "./office/AgentIcon";
import { useModelCatalog } from "./office/useModelCatalog";
import { WslCatalogNote } from "./WslCatalogNote";

const button = "rounded-lg bg-[var(--color-surface)] px-2.5 py-2 text-xs text-[var(--color-text)] hover:underline aria-pressed:bg-[var(--color-picked)]";
const keyOf = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\s.-]+/g, "");

function Models({ provider }: { provider: ModelProvider }) {
  const { t } = useTranslation();
  const { raw, prefs, allRows, catalog, loading, place, refresh } = useModelCatalog(provider, null, true);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<string>();
  const search = useRef<HTMLInputElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const needle = keyOf(query);
  const list = prefs ?? initialList();
  const rows = orderedModels(allRows, list);
  const shown = rows.filter((row) => !needle || keyOf(modelTitle(row.id)).includes(needle) || keyOf(row.id).includes(needle));
  const changed = !!(list.hidden.length || list.order.length || list.favorites.length);
  const disabled = !prefs || loading;

  function save(next: ModelPrefs) {
    const result = saveModelList(provider, raw, next);
    setNotice(result);
    return result === "saved";
  }

  function edit(id: ChatModel, action: ModelListAction) {
    if (!prefs || disabled) return;
    const next = editModelList(allRows, prefs, id, action);
    if (!next) {
      if (action === "hide") setNotice("one");
      return;
    }
    if (!save(next)) return;
    requestAnimationFrame(() => {
      const row = Array.from(container.current?.querySelectorAll<HTMLElement>("[data-list-model]") ?? [])
        .find((el) => el.dataset.listModel === id);
      if (!row || (document.activeElement !== document.body && !row.contains(document.activeElement))) return;
      const controls = row.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
      const control = Array.from(controls).find((el) => el.dataset.action === action) ?? controls[0];
      control?.focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest" });
    });
  }

  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <input type="search" ref={search} autoComplete="off" className="min-w-32 flex-1 rounded-lg bg-[var(--color-bg)] p-2"
        value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("models.search")} aria-label={t("models.search")} />
      <ChatButton label={t("models.list")} disabled={loading} onClick={() => { setNotice(undefined); refresh(); }}>
        <RefreshCw size={15} aria-hidden />
      </ChatButton>
      {changed && <button type="button" className="text-xs underline" data-list-reset="" disabled={disabled}
        onClick={async () => {
          if (await askUser(t("models.confirm", { name: agentTitle(provider) })) && save({ ...initialList(), extra: list.extra })) {
            setQuery("");
            search.current?.focus();
          }
        }}>{t("models.reset")}</button>}
    </div>
    {!prefs ? <>
      <p role="alert">{t("models.separate")}</p>
      {typeof raw === "string" && <button type="button" className={button} data-list-repair="" onClick={async () => {
        if (!await askUser(t("models.repair", { name: agentTitle(provider) }))) return;
        const result = repairModelList(provider, raw);
        setNotice(result);
        if (result === "saved") search.current?.focus();
      }}>{t("start.repair")}</button>}
    </> : place !== undefined && !catalog
      ? <p role="status" className="text-xs"><WslCatalogNote failed={catalog === null} loading={loading} refresh={refresh} /></p>
      : !loading && !catalog?.models.length && <p role="status">{t("models.noCatalog")}</p>}
    {notice && notice !== "saved" && <p role="alert" className="text-xs">
      {t(notice === "one" ? "models.one" : notice === "repairFailed" ? "start.repairFailed" : "projectPrefs." + notice)}</p>}
    {!!needle && <p className="text-xs">{t(shown.length ? "models.filter" : "models.none")}</p>}
    <div ref={container} role="list" aria-label={t("models.order")} aria-busy={loading}
      className="max-h-72 space-y-0.5 overflow-y-auto overscroll-contain px-1">
      {shown.map(({ id }, index) => {
        const name = modelTitle(id);
        const favorite = list.favorites.includes(id);
        const hidden = list.hidden.includes(id);
        const canMove = (i: number) => !disabled && !needle && shown[i] && list.favorites.includes(shown[i].id) === favorite;
        return <div role="listitem" key={id} data-list-model={id}
          className="flex min-w-0 flex-wrap items-center justify-between gap-x-1 rounded-lg py-0.5 focus-within:bg-[var(--color-picked)]">
          <div className="min-w-0 flex-[1_1_145px] py-1 [overflow-wrap:anywhere]">
            {name}{hidden && <span className="ms-1 text-xs">· {t("models.hidden")}</span>}
          </div>
          <div className="ms-auto flex flex-wrap items-center">
            <ChatButton data-action="favorite" aria-pressed={favorite} disabled={disabled}
              label={t(favorite ? "models.unfavorite" : "models.favorite", { name })} onClick={() => edit(id, "favorite")}>
              <Star size={16} fill={favorite ? "currentColor" : "none"} aria-hidden />
            </ChatButton>
            <ChatButton data-action="hide" disabled={disabled}
              label={t(hidden ? "models.show" : "models.hide", { name })} onClick={() => edit(id, "hide")}>
              {hidden ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
            </ChatButton>
            <ChatButton data-action="up" disabled={!canMove(index - 1)} label={t("models.up", { name })}
              onClick={() => edit(id, "up")}><ArrowUp size={16} aria-hidden /></ChatButton>
            <ChatButton data-action="down" disabled={!canMove(index + 1)} label={t("models.down", { name })}
              onClick={() => edit(id, "down")}><ArrowDown size={16} aria-hidden /></ChatButton>
          </div>
        </div>;
      })}
    </div>
    {provider === "claude" && prefs && <ExtraModelSettings extra={list.extra} loading={loading}
      available={!!list.extra && rows.some((r) => r.id === list.extra)}
      add={(id) => { setQuery(""); return save({ ...list, extra: id }); }}
      remove={() => save(withoutExtra(list))} />}
    <p role="status" className="min-h-4 text-xs">{notice === "saved" ? t("projectPrefs.saved") : ""}</p>
  </div>;
}

export function ModelListSettings() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState<ModelProvider>("claude");
  return <details className="space-y-2 text-[13px] text-[var(--color-text)] [overflow-wrap:anywhere]"
    onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary data-testid="setting-modelList" className="cursor-pointer py-2 font-semibold" tabIndex={0}><SettingTile item="modelList" />
      {t("settingsItem.modelList")}
    </summary>
    {open && <>
      <p className="text-xs">{t("models.hint")}</p>
      <div role="group" aria-label={t("models.pick")} className="flex flex-wrap items-center gap-1">
        {(["claude", "codex"] as const).map((id) => <button type="button" className={button + " inline-flex items-center gap-2"}
          key={id} data-list-agent={id} aria-pressed={id === provider} onClick={() => setProvider(id)}>
          <OfficialMark provider={id} />{agentTitle(id)}
        </button>)}
      </div>
      <Models provider={provider} key={provider} />
    </>}
  </details>;
}
