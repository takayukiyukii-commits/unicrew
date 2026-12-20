"use client";

import { Check } from "lucide-react";
import { claudeDetails } from "@/lib/office/claude-details";
import { useOfficeT } from "@/lib/office/i18n";
import { isAlias, isModelProvider, keepsSessionModel, namedProvider, type ModelChoice, type ModelRow } from "@/lib/office/model-options";
import type { Provider } from "@/lib/types";
import { moveBetweenRows } from "./ModelPicker";
import type { useModelCatalog } from "./useModelCatalog";
import type { useNamedModels, useRemoteLevels } from "./useNamedModels";

type Edit = { draft: ModelChoice | null; edit: (next: ModelChoice) => void; valid: boolean };

export function ModelSources({ provider, draft, edit, valid, found, catalog, ask }: Edit & {
  provider: Provider; found: ReturnType<typeof useNamedModels>; catalog: ReturnType<typeof useModelCatalog>; ask: boolean;
}) {
  const { t } = useOfficeT();
  const { status } = found;
  const connected = isModelProvider(provider) && status === "loaded";
  const named = namedProvider(provider);
  return <div className="space-y-1.5 px-3 pb-2 text-xs leading-snug [overflow-wrap:anywhere]">
    {named && <label className="block">
      {t(provider === "pi" || provider === "muse" || provider === "fx" ? "model.piID" : "picker.name")}
      <input data-model-name="" className="mt-1 block w-full rounded-md border border-[var(--picker-border)] bg-transparent px-2 py-1.5 text-sm"
        autoComplete="off" spellCheck={false} maxLength={100} aria-invalid={!valid}
        value={draft?.model.startsWith(provider + ":") ? draft.model.slice(provider.length + 1) : ""}
        onChange={e => edit({ model: `${provider}:${e.target.value}` })} />
    </label>}
    {found.available && <>
      <button type="button" data-fetch-models="" disabled={status === "loading"}
        className="rounded-md border border-[var(--picker-border)] px-2 py-1 hover:bg-[var(--picker-hover)]"
        onClick={() => void found.read()}>{t(status === "loading" ? "model.loading" : "picker.fetch")}</button>
      {connected && <button type="button" className="ml-2 underline" onClick={found.reset}>{t("model.localList")}</button>}
      <p role="status" data-model-discovery={status}>
        {status === "loaded" ? t("model.loaded", { count: found.ids.length }) :
          status === "empty" ? t(named ? "picker.none" : "picker.noCatalog") : status === "login" ? t("model.login") :
          status === "failed" ? t("picker.failed") : t(named ? "model.fetchHint" : "model.updateHint")}
      </p>
    </>}
    <div role="status">
      {named ? t(keepsSessionModel(provider, ask) ? "picker.session" : "picker.named") : !connected && (
        catalog.loading ? t(catalog.place === undefined ? "model.loading" : "picker.loadingPlace") : <>
          {catalog.catalog?.models.length ? t("model.entitlement") : t(catalog.place === undefined ? "picker.noCatalog" : "picker.unread")}{" "}
          {(!catalog.catalog?.models.length || catalog.place !== undefined) &&
            <button type="button" className="underline" onClick={catalog.refresh}>{t("picker.retry")}</button>}
        </>)}
    </div>
  </div>;
}

// T3 Code 64fe9a63 apps/web/src/components/chat/ComposerModelEffort.tsx と TraitsPicker.tsx。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function PickerOptions({ active, title, draft, edit, valid, remote, back, pick }: Edit & {
  active?: ModelRow; title: string; remote: ReturnType<typeof useRemoteLevels>; back: () => void;
  pick: (choice: ModelChoice) => void;
}) {
  const { t } = useOfficeT();
  const details = active?.details;
  const levels = active?.efforts ?? [];
  const controls = !!levels.length || !!details?.ultrathink || (!!remote.enabled && !!draft?.effort);
  const select = "max-w-full rounded-md border border-[var(--picker-border)] bg-[var(--color-surface)] p-1";
  return <div data-model-picker-effort=""
    className="flex min-h-0 w-48 flex-col border-l border-[var(--picker-border)] bg-[var(--picker-pane)] max-sm:h-64 max-sm:w-full max-sm:border-t max-sm:border-l-0 sm:shrink-0"
    onKeyDown={e => {
      if (e.key !== "ArrowLeft" || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing ||
          e.nativeEvent.keyCode === 229 || (e.target as HTMLElement).tagName === "SELECT") return;
      e.preventDefault();
      back();
    }}>
    <div className="shrink-0 px-3 pt-2.5">
      <div className="flex h-8.25 -translate-y-px items-center gap-2 border-b border-[var(--picker-border)] pb-1.5 text-sm">
        <span className="shrink-0">{t("model.effort")}</span>
        <span className="ms-auto truncate text-xs" title={title}>{title}</span>
      </div>
    </div>
    <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-2 pt-2.5 pb-1.5 text-xs leading-snug [overflow-wrap:anywhere]">
      {remote.enabled && <button type="button" data-named-levels="" className="px-2 py-1 text-left underline"
        onClick={remote.read} disabled={remote.status === "loading"}>
        {t(remote.status === "loading" ? "model.loading" : "model.piLevels")}
      </button>}
      {remote.status === "failed" && <p role="alert" className="p-2">{t("model.piFail")}</p>}
      {controls && draft ? <div role="radiogroup" aria-label={t("model.effort")} className="flex flex-col gap-0.5" onKeyDown={moveBetweenRows}>
        {(["default", ...levels, ...(details?.ultrathink ? ["ultrathink" as const] : [])] as const).map(level => {
          const selected = level === (draft.ultrathink ? "ultrathink" : draft.effort ?? "default");
          const label = level === "default" ? t("model.default") : level === "ultrathink" ? t("picker.ultrathink") : t(`picker.level.${level}`);
          return <button type="button" key={level} role="radio" aria-checked={selected}
            tabIndex={selected || (!valid && level === "default") ? 0 : -1}
            data-effort={level} data-option-name={level} data-ultrathink={level === "ultrathink" ? "" : undefined}
            className="flex h-8 w-full shrink-0 items-center gap-2 rounded-sm px-2 text-left text-sm hover:bg-[var(--picker-hover)] focus-visible:bg-[var(--picker-hover)]"
            onClick={() => pick({ model: draft.model, ...claudeDetails(draft),
              ...(level === "ultrathink" ? { ultrathink: true } : level === "default" ? {} : { effort: level }) })}>
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {selected && <Check size={14} aria-hidden />}
          </button>;
        })}
      </div> : (!remote.enabled || remote.status === "empty") &&
        <p className="px-2 py-1">{t(draft && isAlias(draft.model) ? "model.alias" : "model.noEffort")}</p>}
      {draft && details && <div data-claude-details="" className="mt-1 space-y-2 border-t border-[var(--picker-border)] px-2 pt-2">
        {!!details.windows.length && <label className="flex flex-wrap items-center gap-1">
          {t("picker.context")}
          <select data-model-context="" className={select} value={draft.contextWindow ?? ""}
            onChange={e => {
              const size = e.target.value;
              edit({ ...draft, contextWindow: size === "200k" || size === "1m" ? size : undefined });
            }}>
            <option value="">{t("model.default")}</option>
            {details.windows.map(size => <option key={size} value={size}>{t(`picker.context.${size}`)}</option>)}
            {draft.contextWindow && !details.windows.includes(draft.contextWindow) &&
              <option disabled value={draft.contextWindow}>{t("model.invalid")}</option>}
          </select>
        </label>}
        {details.thinking === "fixed" && <p>{t("picker.thinkingAlways")}</p>}
        {details.thinking === "toggle" && <label className="flex flex-wrap items-center gap-1">
          {t("picker.thinking")}
          <select data-model-thinking="" className={select} value={draft.thinking === undefined ? "" : String(draft.thinking)}
            onChange={e => edit({ ...draft, thinking: e.target.value === "" ? undefined : e.target.value === "true" })}>
            <option value="">{t("model.default")}</option>
            <option value="true">{t("model.thinkingOn")}</option>
            <option value="false">{t("model.thinkingOff")}</option>
          </select>
        </label>}
        {draft.contextWindow === "1m" && <p>{t("model.contextNote")}</p>}
        {draft.thinking === false && <p>{t("model.thinkingNote")}</p>}
        {draft.ultrathink && <p>{t("picker.ultraNote")}</p>}
      </div>}
      {!valid && active && <button type="button" className="mt-2 px-1 underline" onClick={() => edit({ model: active.id })}>{t("model.resetDetails")}</button>}
    </div>
  </div>;
}
