"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Check, ChevronDown, EyeOff, Star, X } from "lucide-react";
import { agentName, agentTitle } from "@/lib/office/agents";
import { useOfficeT } from "@/lib/office/i18n";
import {
  effortLabels, isAlias, isExtraModel, isModelProvider, keepsSessionModel, namedProvider, isModelChoice, modelLabel, modelTitle, restorablePick, sameModel, selectable, staffChoice,
  type Effort, type ModelChoice,
} from "@/lib/office/model-options";
import { claudeDetails } from "@/lib/office/claude-details";
import { codexPlaceFor, placeBlock } from "@/lib/office/codex-place";
import { turnChoice, turnPick } from "@/lib/office/turn-model";
import { modelChangeText } from "@/lib/office/provider-switch";
import { autoLevelOf } from "@/lib/office/engine";
import type { Office, OfficeRun, Staff } from "@/lib/office/types";
import type { AppSettings, Provider } from "@/lib/types";
import { askUser } from "@/lib/ask-user";
import { loadSettings } from "@/lib/storage";
import { showToast } from "@/lib/toast";
import { ariaBinding, shortcutFor } from "@/lib/shortcuts";
import { useShortcuts } from "@/lib/use-shortcuts";
import { ChatHint } from "./ChatHint";
import { AgentIcon } from "./AgentIcon";
import { glyphHeight, resolveEffortGlyph, type EffortDisplay } from "@/lib/office/effort-display";
import { useModelCatalog } from "./useModelCatalog";
import { useNamedModels, useRemoteLevels } from "./useNamedModels";
import { initialList, pickerModels } from "@/lib/office/model-preferences";

// T3 Code の ComposerModelEffort.tsx の moveBetweenRows をモデル欄にも使える形に調整。
// apps/web/src/components/chat/ComposerModelEffort.tsx @ 64fe9a63
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function moveBetweenRows(event: KeyboardEvent<HTMLElement>) {
  const arrow = event.key === "ArrowDown" || event.key === "ArrowUp";
  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
      event.ctrlKey || event.altKey || event.metaKey || !event.currentTarget.contains(event.target as Node) ||
      (!arrow && (event.key.length !== 1 || !event.key.trim()))) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-option-name]:not(:disabled)"));
  const index = rows.findIndex((row) => row === row.ownerDocument.activeElement);
  const next = arrow
    ? rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))]
    : [...rows.slice(index + 1), ...rows.slice(0, index + 1)].find((row) =>
        row.dataset.optionName?.toLowerCase().startsWith(event.key.toLowerCase()));
  if (!next) return;
  event.preventDefault();
  event.stopPropagation();
  next.focus();
  next.scrollIntoView({ block: "nearest" });
}

export type KeepModel = (choice: ModelChoice) => Promise<boolean | "windows">;
export type ModelSetting = {
  picked: ModelChoice | null;
  setPicked: (value: ModelChoice | null) => void;
  onKeepModel?: KeepModel;
};

export function useTurnModel(office: Office, run: OfficeRun, settings: AppSettings, staff: Staff | undefined | null, picked: ModelChoice | null) {
  const provider = staff?.provider;
  const choice = staff && turnChoice(office, run, settings, Date.now(), staff.id);
  const pick = turnPick(choice ?? undefined, picked);
  const normal = staff ? staffChoice(staff) : null;
  const value = pick ?? picked ?? normal;
  const enabled = !!staff && !!provider && (isModelProvider(provider) || namedProvider(provider)) && (provider !== "claude" || settings.authMode === "subscription");
  const catalog = useModelCatalog(enabled ? provider : undefined, value, false, false, true, staff?.cliProfile);
  const name = codexPlaceFor(provider, settings.codexWsl);
  // 固定したモデルを確かめられない理由が WSL にあるときは、モデルの選び直しを頼まない
  const unread = !!name && enabled && catalog.catalog === null && !catalog.ready;
  const place = { name, block: placeBlock(settings, provider, office) ?? (unread ? "unread" as const : null), retry: unread ? catalog.refresh : undefined };
  const blocked = !!place.block || (!!picked && (!choice || !provider || !restorablePick(provider, autoLevelOf(office) === "ask", normal, picked))) || (enabled && !catalog.ready);
  return { choice, normal, pick, value, enabled, catalog, blocked, place };
}

type PickerProps = ({ office: Office; staff: Staff } | { provider: Provider; once?: never }) & {
  normal: ModelChoice | null;
  value: ModelChoice | null;
  catalog: ReturnType<typeof useModelCatalog>;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  once?: ModelSetting;
  effortDisplay?: EffortDisplay;
  onSelect?: (value: ModelChoice) => void;
  fallback?: boolean;
  disabled?: boolean;
};

export function ModelPicker({ effortDisplay, normal, value, catalog, buttonRef, once, onSelect, disabled, fallback, ...target }: PickerProps) {
  const { t } = useOfficeT();
  const own = useRef<HTMLButtonElement>(null);
  const trigger = buttonRef ?? own;
  const office = "office" in target ? target.office : undefined;
  const { bindings } = useShortcuts(office?.worktree?.source ?? office?.workspace ?? null);
  const key = once && office ? shortcutFor(bindings, "modelPicker", "office") : undefined;
  const dialog = useRef<HTMLDialogElement>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ModelChoice | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const title = useId();
  const provider = "provider" in target ? target.provider : target.staff.provider;
  const ask = !!office && autoLevelOf(office) === "ask";
  const agent = "provider" in target ? agentTitle(provider, t("staff.unset")) : agentName(target.office, target.staff, t("staff.unset"));
  const { rows: known, loading, ready, place } = catalog;
  const found = useNamedModels(office, provider, "staff" in target ? target.staff.id : null, editing, place);
  const connected = isModelProvider(provider) && found.status === "loaded";
  const rows = connected ? pickerModels(found.ids, catalog.prefs ?? initialList(), value?.model) :
    [...known, ...found.ids.filter(row => !known.some(old => old.id === row.id))];
  const source = JSON.stringify([office?.id, office?.createdAt, office?.workspace, office?.folderVisit,
    office?.worktree?.branch, office?.localBranch?.current, "staff" in target && target.staff.id, provider, place, "staff" in target && target.staff.cliProfile]);
  const sourceRef = useRef(source);
  useEffect(() => {
    if (sourceRef.current !== source && dialog.current?.open) dialog.current.close();
    sourceRef.current = source;
  }, [source]);
  const waiting = t(place === undefined ? "model.loading" : "model.loadingWsl");
  const remote = useRemoteLevels(provider, source, office?.workspace, draft, editing, "staff" in target ? target.staff.cliProfile : undefined);
  const active = remote.row ?? rows.find((m) => m.id === draft?.model);
  const valid = draft && remote.status !== "loading" && (!remote.row || !draft.effort || remote.row.efforts.includes(draft.effort)) && found.status !== "loading" && (!draft.ultrathink || !!once) && (namedProvider(provider) ? isModelChoice(draft, provider) : selectable(rows, draft));
  const name = value ? modelLabel(value) : t("model.invalid");
  const glyph = resolveEffortGlyph(effortDisplay, value, catalog.allRows);
  const annotation = once?.picked ? t("model.override") : fallback ? t("model.fallback") : "";
  const label = [once ? t("limit.thisTurn") : t("staff.model"), agent, name, annotation].filter(Boolean).join(" · ");
  function open() {
    if (!dialog.current || disabled) return;
    setDraft(value);
    setProblem("");
    setEditing(true);
    catalog.open();
    dialog.current.showModal();
  }
  function close() {
    if (!saving) dialog.current?.close();
  }
  useEffect(() => {
    const el = dialog.current;
    if (disabled && el?.open) el.close();
    if (!editing || !el?.open) return;
    const view = el.ownerDocument.defaultView ?? window;
    function place() {
      const anchor = trigger.current?.getBoundingClientRect();
      if (!anchor || !el) return;
      const top = anchor.top - el.offsetHeight - 8;
      // 文字拡大時など、起点自体が画面の下にある場合も確定ボタンまで窓内に収める。
      const y = Math.max(8, Math.min(view.innerHeight - el.offsetHeight - 8, top >= 8 ? top : anchor.bottom + 8));
      el.style.left = Math.max(8, Math.min(view.innerWidth - el.offsetWidth - 8, anchor.right - el.offsetWidth)) + "px";
      el.style.top = y + "px";
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    view.addEventListener("resize", place);
    return () => { observer.disconnect(); view.removeEventListener("resize", place); };
  }, [editing, disabled, trigger]);
  useEffect(() => {
    const el = dialog.current;
    if (!editing || !el?.open || loading || (el.contains(el.ownerDocument.activeElement) && el.ownerDocument.activeElement !== el)) return;
    const selected = el.querySelector<HTMLButtonElement>("[data-model-id][aria-pressed=true]") ?? el.querySelector<HTMLButtonElement>("[data-model-id]");
    selected?.focus();
  }, [editing, loading]);
  const latest = useRef({ target, keep: once?.onKeepModel });
  useEffect(() => { latest.current = { target, keep: once?.onKeepModel }; });
  async function keep() {
    if (!draft || draft.ultrathink || !valid || !once?.onKeepModel || saving || !("office" in target)) return;
    const model = modelLabel(draft);
    const { office, staff } = target;
    // 確認の間も、二重に押したり選び直したりできないようにする。
    setSaving(true);
    setProblem("");
    try {
      if (!await askUser(modelChangeText(office, staff, draft, loadSettings(), t))) return;
      // 答えを待つ間に別の会話や別の担当へ移っていたら、そちらには保存しない。
      const now = latest.current;
      const same = dialog.current?.open && sourceRef.current === source && "office" in now.target &&
        now.target.office.id === office.id && now.target.staff.id === staff.id && now.target.staff.provider === staff.provider;
      const result = same && now.keep ? await now.keep(draft) : false;
      if (result !== true) {
        setProblem(t(result === "windows" ? "model.windows" : "model.notSaved"));
        return;
      }
      showToast(t("model.kept", { model }));
      dialog.current?.close();
    } catch (error) {
      console.warn("会話のモデルを保存できませんでした", error);
      setProblem(t("model.notSaved"));
    } finally { setSaving(false); }
  }
  const row = "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left leading-5 hover:bg-black/5 aria-pressed:bg-[var(--color-picked,var(--color-accent-soft))] aria-pressed:text-[var(--color-text)] disabled:opacity-50";
  const action = "rounded-lg px-2.5 py-2 font-semibold disabled:opacity-60";
  const secondary = action + " hover:bg-black/5";
  return <>
    <ChatHint className="min-w-0" text={[label, disabled ? t("model.wait") : key].filter(Boolean).join(" · ")} disabled={disabled}>
    <button type="button" ref={trigger} aria-haspopup="dialog" aria-expanded={editing}
      data-model-trigger="" aria-label={label} aria-keyshortcuts={disabled ? undefined : ariaBinding(key)} disabled={disabled}
      className="flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-[13px] font-medium hover:bg-black/5 disabled:opacity-65"
      onClick={open}>
      {!once && <AgentIcon provider={provider} size={16} />}
      {value && isExtraModel(value.model) && name.length > 30
        ? <span className="flex min-w-0 whitespace-nowrap" aria-hidden>
            <span className="overflow-hidden text-ellipsis">{name.slice(0, -10)}</span>
            <span className="max-w-[55%] shrink-0 overflow-hidden">{name.slice(-10)}</span>
          </span>
        : <span className="truncate">{glyph && value ? modelLabel({ ...value, effort: undefined }) : name}</span>}
      {glyph && <svg data-effort-bars="" aria-hidden="true" className="shrink-0" width={glyph.width} height={glyphHeight}
        viewBox={`0 0 ${glyph.width} ${glyphHeight}`} style={{ width: glyph.width, height: glyphHeight }}>
        {glyph.bars.map(({ x, y, height, filled }) => <rect key={x} x={x} y={y} width={2} height={height}
          fill="currentColor" opacity={filled ? 1 : 0.4} />)}
      </svg>}
      {annotation && <span className="shrink-0 text-xs opacity-75">{annotation}</span>}
      <ChevronDown size={13} className="shrink-0" aria-hidden />
    </button>
    </ChatHint>
    {once?.picked && disabled && <button type="button" className="underline" onClick={() => once.setPicked(null)}>{t("model.reset")}</button>}
    <dialog ref={dialog} data-model-menu="" aria-labelledby={title}
      className="fixed inset-auto m-0 max-h-[calc(100dvh-16px)] w-[min(25rem,calc(100vw-16px))] max-w-none overflow-hidden rounded-2xl border open:flex open:flex-col border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-[13px] text-[var(--color-text)] shadow-lg backdrop:bg-transparent"
      onClose={() => setEditing(false)} onCancel={(e) => { if (saving) e.preventDefault(); }}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const rect = e.currentTarget.getBoundingClientRect();
        if (e.clientX < rect.left || e.clientY < rect.top || e.clientX > rect.right || e.clientY > rect.bottom) close();
      }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); close(); } }}>
      {editing && <>
        <div className="flex shrink-0 items-center justify-between gap-2 px-1 pb-2">
          <h3 id={title} className="min-w-0 truncate font-semibold"><AgentIcon provider={provider} />{agent} · {t("model.choose")}</h3>
          <button className="rounded-full p-1 hover:bg-black/5" type="button" aria-label={t("model.cancel")} data-model-cancel="" disabled={saving} onClick={close}><X size={16} /></button>
        </div>
        <div data-model-choices="" className="min-h-0 overflow-y-auto overscroll-contain">
          {found.available && <div className="mb-2 space-y-1 px-1 text-xs leading-relaxed">
            <button type="button" data-fetch-models="" disabled={saving || found.status === "loading"}
              className="rounded-md border border-current px-2 py-1.5 font-medium hover:bg-black/5 disabled:opacity-50"
              onClick={() => void found.read()}>{t(found.status === "loading" ? "model.loading" : "model.fetch")}</button>
            {connected && <button type="button" className="ml-2 px-1 underline" disabled={saving} onClick={found.reset}>{t("model.localList")}</button>}
            <p role="status" data-model-discovery={found.status} className="text-[var(--color-secondary-text,var(--color-text))]">
              {found.status === "loaded" ? t("model.loaded", { count:found.ids.length }) :
                found.status === "empty" ? t("model.empty") : found.status === "login" ? t("model.login") :
                found.status === "failed" ? t("model.failed") : t(isModelProvider(provider) ? "model.updateHint" : "model.fetchHint")}
            </p>
          </div>}
          {namedProvider(provider) && <label className="block p-1 text-xs">
            {t(provider === "pi" || provider === "muse" || provider === "fx" ? "model.piID" : "model.id")}
            <input data-model-name="" className="mt-1 block w-full rounded border bg-transparent px-2 py-2 text-sm"
              autoComplete="off" spellCheck={false} maxLength={100} disabled={saving}
              aria-invalid={!valid} value={draft && draft.model.startsWith(provider + ":") ? draft.model.slice(provider.length + 1) : ""}
              onChange={(event) => { setProblem(""); setDraft({ model: `${provider}:${event.target.value}` }); }} />
          </label>}
          <div className="grid grid-cols-[minmax(0,1.6fr)_minmax(6.5rem,1fr)] gap-2">
            <div role="group" aria-label={t("staff.model")} className="max-h-64 min-w-0 overflow-y-auto overscroll-contain" onKeyDown={moveBetweenRows}>
              {rows.map((m) => <button type="button" key={m.id} className={row} data-model-id={m.id}
                data-option-name={modelTitle(m.id)} aria-pressed={draft?.model === m.id} disabled={saving}
                onClick={() => {
                  setProblem("");
                  // 別モデルへ移るときは、前のモデルの強さを持ち越さない。
                  if (draft?.model !== m.id || !valid) setDraft({ model: m.id });
                }}>
                {catalog.prefs?.favorites.includes(m.id) && <Star size={13} fill="currentColor" className="shrink-0" aria-label={t("model.favorite")} />}
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{modelTitle(m.id)}</span>
                {catalog.prefs?.hidden.includes(m.id) && <EyeOff size={13} className="shrink-0" aria-label={t("model.hidden")} />}
                {draft?.model === m.id && <Check size={14} className="shrink-0" aria-hidden />}
              </button>)}
            </div>
            <div className="min-w-0">
              <h4 className="px-2 pb-1 text-xs font-semibold text-[var(--color-secondary-text,var(--color-text))]">{t("model.effort")}</h4>
              {remote.enabled && <button type="button" data-named-levels="" className="px-2 py-1 text-left text-xs underline"
                onClick={remote.read} disabled={saving || remote.status === "loading"}>
                {t(remote.status === "loading" ? "model.loading" : "model.piLevels")}
              </button>}
              {remote.status === "failed" && <p role="alert" className="p-2 text-xs">{t("model.piFail")}</p>}
              {remote.enabled && !remote.row?.efforts.length && draft?.effort && <button type="button" className={row}
                disabled={saving || remote.status === "loading"} onClick={() => setDraft({ model: draft.model })}>
                {t("model.default")}
              </button>}
              {active && active.efforts.length ? <div role="group" aria-label={t("model.effort")} onKeyDown={moveBetweenRows}>
                {([undefined, ...active.efforts] as (Effort | undefined)[]).map((effort) =>
                  <button type="button" className={row} key={effort ?? "default"} data-effort={effort ?? "default"}
                    data-option-name={effort ?? "default"} disabled={saving}
                    aria-pressed={!draft?.ultrathink && draft?.effort === effort}
                    onClick={() => { setProblem(""); setDraft({ model: active.id, ...claudeDetails(draft ?? {}), ...(effort ? { effort } : {}) }); }}>
                    {effort ? effortLabels[effort] : t("model.default")}
                    {!draft?.ultrathink && draft?.effort === effort && <Check size={14} className="shrink-0" aria-hidden />}
                  </button>)}
                {once && active.details?.ultrathink && <button type="button" className={row} disabled={saving}
                  data-option-name="Ultrathink" data-ultrathink="" aria-pressed={!!draft?.ultrathink}
                  onClick={() => { setProblem(""); setDraft({ model: active.id, ...claudeDetails(draft ?? {}), ultrathink: true }); }}>
                  <span className="min-w-0 [overflow-wrap:anywhere]">Ultrathink</span>
                  {draft?.ultrathink && <Check size={14} className="shrink-0" aria-hidden />}
                </button>}
              </div> : remote.enabled && remote.status !== "empty" ? null : <p className="px-2 py-1 text-xs leading-relaxed text-[var(--color-secondary-text,var(--color-text))]">
                {draft && isAlias(draft.model) ? t("model.alias") : t("model.noEffort")}
              </p>}
            </div>
          </div>
          {draft && active?.details && (
            <div data-claude-details="" className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 px-1 text-xs">
              {!!active.details.windows.length && <label className="flex min-w-0 flex-wrap items-center gap-1">
                {t("model.context")}
                <select data-model-context="" value={draft.contextWindow ?? ""} disabled={saving}
                  className="max-w-full rounded-md bg-[var(--color-surface)] p-1 text-[var(--color-text)]"
                  onChange={(e) => {
                    const size = e.currentTarget.value;
                    setProblem("");
                    setDraft({ ...draft, contextWindow: size === "200k" || size === "1m" ? size : undefined });
                  }}>
                  <option value="">{t("model.default")}</option>
                  {active.details.windows.map((size) => <option key={size} value={size}>{size.toUpperCase()}</option>)}
                  {draft.contextWindow && !active.details.windows.includes(draft.contextWindow) &&
                    <option value={draft.contextWindow} disabled>{draft.contextWindow.toUpperCase()} · {t("model.invalid")}</option>}
                </select>
              </label>}
              {active.details.thinking === "fixed" && <span className="text-[var(--color-secondary-text)]">{t("model.thinkingAlways")}</span>}
              {active.details.thinking === "toggle" && <label className="flex min-w-0 flex-wrap items-center gap-1">
                Thinking
                <select data-model-thinking="" disabled={saving} value={draft.thinking === undefined ? "" : String(draft.thinking)}
                  className="max-w-full rounded-md bg-[var(--color-surface)] p-1 text-[var(--color-text)]"
                  onChange={(e) => {
                    const mode = e.currentTarget.value;
                    setProblem("");
                    setDraft({ ...draft, thinking: mode === "" ? undefined : mode === "true" });
                  }}>
                  <option value="">{t("model.default")}</option>
                  <option value="true">{t("model.thinkingOn")}</option>
                  <option value="false">{t("model.thinkingOff")}</option>
                </select>
              </label>}
              {draft.contextWindow === "1m" && <p>{t("model.contextNote")}</p>}
              {draft.thinking === false && <p>{t("model.thinkingNote")}</p>}
              {draft.ultrathink && <p>{t("model.ultrathinkNote")}</p>}
            </div>
          )}
          {draft && active && !valid && !loading && (
            <button type="button" className="mt-2 px-1 text-xs underline" disabled={saving}
              onClick={() => { setProblem(""); setDraft({ model: active.id }); }}>{t("model.resetDetails")}</button>
          )}
          <div className="mt-2 px-1 text-xs leading-relaxed text-[var(--color-secondary-text,var(--color-text))]" role="status">
            {value && catalog.prefs?.hidden.includes(value.model) && <p>{t("model.hidden")}</p>}
            {connected ? t("model.entitlement") : keepsSessionModel(provider, ask) ? t("model.acpHint") : namedProvider(provider) ? t("model.namedHint") : loading ? waiting : !catalog.catalog?.models.length ? <>
              {t(place !== undefined && !catalog.catalog ? "codexPlace.unread" : "model.noCatalog")} <button type="button" className="underline" onClick={catalog.refresh}>{t("model.retry")}</button>
            </> : <>{catalog.catalog.version + " · " + t("model.entitlement")}
              {place !== undefined && <> <button type="button" className="underline" onClick={catalog.refresh}>{t("model.retry")}</button></>}</>}
          </div>
          {problem && <p role="alert" className="text-xs font-semibold text-[var(--color-text)]">{problem}</p>}
        </div>
        <div className="mt-2 flex max-h-[36dvh] shrink-0 flex-wrap items-center justify-end gap-1 overflow-y-auto text-xs [overflow-wrap:anywhere]">
          {once?.picked && <button type="button" className={secondary + " mr-auto"} disabled={saving}
            onClick={() => { once.setPicked(null); close(); }}>{t("model.reset")}</button>}
          {once?.onKeepModel && <button type="button" className={secondary} data-save-model=""
            disabled={saving || !valid || !!draft?.ultrathink || sameModel(draft, normal)} onClick={() => void keep()}>{t("model.save")}</button>}
          {(!once || restorablePick(provider, ask, normal, draft)) && <button type="button" className={action + " bg-[var(--color-text)] text-[var(--color-surface)] hover:underline"} data-pick-model=""
            disabled={!valid || saving} onClick={() => {
              if (!draft || !valid) return;
              if (once) once.setPicked(draft); else onSelect?.(draft);
              close();
            }}>{once ? t("model.once") : t("model.select")}</button>}
        </div>
      </>}
    </dialog>
    {/* WSL の一覧をまだ読んでいない設定の画面と、入力欄が理由を出す所では、選び直しを頼まない */}
    {!ready && !disabled && !(place !== undefined && value && !loading && (catalog.catalog === undefined || (once && catalog.catalog === null))) &&
      <span role="status" className="text-xs text-amber-800">{loading ? waiting
        : t(place !== undefined && catalog.catalog === null ? "codexPlace.unread" : "model.unavailable")}</span>}
  </>;
}
