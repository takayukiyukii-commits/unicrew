"use client";

import { claudeDetails } from "@/lib/office/claude-details";
import { useOfficeT } from "@/lib/office/i18n";
import { isModelProvider, namedProvider, type ModelChoice, type ModelRow } from "@/lib/office/model-options";
import type { Provider } from "@/lib/types";
import { moveBetweenRows } from "./ModelPicker";
import type { useModelCatalog } from "./useModelCatalog";
import type { useNamedModels, useRemoteLevels } from "./useNamedModels";
import { useState } from "react";
import { GLIMMER_NAME } from "@/lib/office/provider-switch";
import { writeClipboardText } from "@/lib/tauri";
import type { GlimmerCheck } from "./usePickerCatalogs";

type Edit = { draft: ModelChoice | null; edit: (next: ModelChoice) => void; valid: boolean };

export function ModelSources({ provider, draft, edit, valid, found, catalog }: Edit & {
  provider: Provider; found: ReturnType<typeof useNamedModels>; catalog: ReturnType<typeof useModelCatalog>;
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
      {(status === "empty" || status === "failed" || status === "login") &&
        <p role="status" data-model-discovery={status}>
          {t(status === "empty" ? "picker.none" : status === "login" ? "model.login" : "picker.failed")}
        </p>}
    </>}
    {!connected && catalog.place !== undefined && !catalog.catalog?.models.length && <div role="status">
      {catalog.loading ? t("picker.loadingPlace") : <>
        {t("picker.unread")}{" "}
        <button type="button" className="underline" onClick={catalog.refresh}>{t("picker.retry")}</button>
      </>}
    </div>}
  </div>;
}

/** Glimmer を入れる1行。折り返さずに出し、ボタンで写せるようにする（第7回 監査 R7-11）。写すのはアプリのコピー機能が先で、だめならブラウザーのコピー。どちらも写せなかったときは、選んで写してもらう。 */
export function GlimmerCommand() {
  const { t } = useOfficeT();
  const [copied, setCopied] = useState<"done" | "failed" | null>(null);
  const command = `ollama pull ${GLIMMER_NAME}`;
  return <div className="mt-1">
    <div className="flex items-center gap-1">
    <code data-glimmer-command="" className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded border border-[var(--picker-border)] px-1 py-0.5 font-mono select-all">{command}</code>
    <button type="button" data-copy-glimmer="" className="shrink-0 rounded border border-[var(--picker-border)] px-1.5 py-0.5 hover:bg-[var(--picker-hover)]"
      onClick={async () => {
        // アプリのコピー機能を先に使う（WebView2 ではブラウザーのコピーが拒まれることがある）
        setCopied(await writeClipboardText(command) ? "done" : "failed");
      }}>{t(copied === "done" ? "picker.glimmerCopied" : "picker.glimmerCopy")}</button>
    </div>
    {copied === "failed" && <p role="alert" className="mt-1">{t("picker.glimmerCopyFailed")}</p>}
  </div>;
}

// T3 Code 64fe9a63 apps/web/src/components/chat/ComposerModelEffort.tsx と TraitsPicker.tsx。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function PickerOptions({ active, name, title, draft, glimmer, edit, valid, invalidEffort, remote, back, pick, current }: Edit & {
  active?: ModelRow; name: string; title: string; remote: ReturnType<typeof useRemoteLevels>; back: () => void;
  glimmer: GlimmerCheck;
  pick: (choice: ModelChoice, confirm: boolean) => void; current: boolean; invalidEffort: boolean;
}) {
  const { t } = useOfficeT();
  const details = active?.details;
  const levels = active?.efforts ?? [];
  const ultra = current && details?.ultrathink;
  const controls = !!levels.length || !!ultra || (!!remote.enabled && !!draft?.effort);
  const showDetails = details && (controls || details.windows.length > 0 || details.thinking === "toggle");
  const select = "max-w-full rounded-md border border-[var(--picker-border)] bg-[var(--color-surface)] p-1";
  return <div data-model-picker-effort="" tabIndex={-1}
    className="flex min-h-0 w-48 flex-col border-l border-[var(--picker-border)] bg-[var(--picker-pane)] max-sm:h-64 max-sm:w-full max-sm:border-t max-sm:border-l-0 sm:shrink-0"
    onKeyDown={e => {
      if (e.key !== "ArrowLeft" || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing ||
          e.nativeEvent.keyCode === 229 || (e.target as HTMLElement).tagName === "SELECT") return;
      e.preventDefault();
      back();
    }}>
    <div className="shrink-0 px-3 pt-2.5">
      <h3 className="flex min-h-8.25 -translate-y-px flex-wrap items-center justify-between gap-x-1 border-b border-[var(--picker-border)] pb-1.5 text-sm">
        <span>{t("model.effort")}</span>
        <span className="text-xs">{name}</span>
      </h3>
      {title && <p className="truncate pt-1.5 text-xs font-semibold" title={title}>{title}</p>}
    </div>
    <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-2 pt-2.5 pb-1.5 text-xs leading-snug [overflow-wrap:anywhere]">
      {glimmer && glimmer.status !== "installed" && <div className="p-2">
        <p role={glimmer.status === "checking" || glimmer.status === "unknown" ? "status" : "alert"}>
          {t(glimmer.status === "checking" ? "picker.glimmerChecking" :
            glimmer.status === "missing" ? "picker.glimmerMissing" :
            glimmer.status === "unlisted" ? "picker.glimmerUnlisted" :
            glimmer.status === "configured" ? "picker.glimmerConfigured" : "picker.glimmerUnknown", { button: t("picker.fetch") })}
        </p>
        {glimmer.status === "missing" && <GlimmerCommand />}
        {glimmer.status !== "checking" && <button type="button" data-glimmer-retry="" className="mt-1 py-1 underline"
          onClick={glimmer.retry}>{t("picker.glimmerRetry")}</button>}
      </div>}
      {remote.enabled && remote.status !== "empty" && <button type="button" data-named-levels="" className="px-2 py-1 text-left underline"
        onClick={remote.read} disabled={remote.status === "loading"}>
        {t(remote.status === "loading" ? "model.loading" : "model.piLevels")}
      </button>}
      {remote.status === "failed" ? <p role="alert" className="p-2">{t("picker.levelsFailed")}</p> :
        invalidEffort && remote.status !== "loading" && <p role="alert" className="p-2">{t("picker.chooseEffort")}</p>}
      {controls && draft ? <div role="radiogroup" aria-label={t("model.effort")} className="flex flex-col gap-0.5" onKeyDown={moveBetweenRows}>
        {(["default", ...levels, ...(ultra ? ["ultrathink" as const] : [])] as const).map(level => {
          const selected = level === (draft.ultrathink ? "ultrathink" : draft.effort ?? "default");
          const label = level === "default" ? t("model.default") : level === "ultrathink" ? t("picker.ultrathink") : t(`picker.level.${level}`);
          const choice = { model: draft.model, ...claudeDetails(draft),
            ...(level === "ultrathink" ? { ultrathink: true as const } : level === "default" ? {} : { effort: level }) };
          return <button type="button" key={level} role="radio" aria-checked={selected}
            tabIndex={selected || (!valid && level === "default") ? 0 : -1}
            data-effort={level} data-option-name={level} data-ultrathink={level === "ultrathink" ? "" : undefined}
            className="flex h-8 w-full shrink-0 items-center gap-2 rounded-sm px-2 text-left text-sm hover:bg-[var(--picker-hover)] aria-checked:bg-[var(--color-picked)] aria-checked:font-semibold"
            onClick={() => pick(choice, false)}
            onKeyDown={e => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              e.preventDefault();
              if (!e.repeat) pick(choice, true);
            }}>
            <span className="min-w-0 flex-1 truncate">{label}</span>
          </button>;
        })}
      </div> : (!remote.enabled || remote.status === "empty") &&
        <p className="px-2 py-1">{t("picker.autoEffort")}</p>}
      {draft && showDetails && <div data-claude-details="" className="mt-1 space-y-2 border-t border-[var(--picker-border)] px-2 pt-2">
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
