"use client";

import { useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { X } from "lucide-react";
import { askUser } from "@/lib/ask-user";
import type { Locale } from "@/lib/i18n";
import { ariaBinding, shortcutFor } from "@/lib/shortcuts";
import { showToast } from "@/lib/toast";
import { useShortcuts } from "@/lib/use-shortcuts";
import type { AppSettings, Provider } from "@/lib/types";
import { agentTitle } from "@/lib/office/agents";
import { glyphHeight, resolveEffortGlyph } from "@/lib/office/effort-display";
import { autoLevelOf } from "@/lib/office/engine";
import { useOfficeT } from "@/lib/office/i18n";
import { copyModelChoice, namedProvider, restorablePick, sameModel, type ModelChoice } from "@/lib/office/model-options";
import { editModelList, saveModelList } from "@/lib/office/model-preferences";
import { GLIMMER_ID, modelChangeText, pickerLabel, pickerTitle, switchLabel, type ProviderSelection } from "@/lib/office/provider-switch";
import type { Office, Staff } from "@/lib/office/types";
import { ChatHint } from "./ChatHint";
import { useChatProviders, type ChangeProvider } from "./ComposerProvider";
import { ModelBrowser, ProviderMark, type Connection, type PickerItem } from "./ModelBrowser";
import type { ModelSetting, useTurnModel } from "./ModelPicker";
import { ModelSources, PickerOptions } from "./PickerOptions";
import { glimmerReady, usePickerCatalogs, usePickerConnections } from "./usePickerCatalogs";
import styles from "./ProviderModelPicker.module.css";

type Props = {
  office: Office;
  staff: Staff;
  settings: AppSettings;
  control: ReturnType<typeof useTurnModel>;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  once: ModelSetting;
  change?: ChangeProvider;
  onPrepareAi?: () => void;
  history?: (next: Provider, locale: Locale) => string | undefined;
  quote?: string;
  disabled?: boolean;
};

// T3 Code 64fe9a63 apps/web/src/components/chat/ProviderModelPicker.tsx、ComposerControlsBar.tsx、ComposerFooterControls.tsx と ui/popover.tsx。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export function ProviderModelPicker(props: Props) {
  const { office, staff, settings, control, buttonRef, once, change } = props;
  const { t } = useOfficeT();
  const { value, catalog, choice, enabled } = control;
  const own = useRef<HTMLButtonElement>(null);
  const trigger = buttonRef ?? own;
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const providers = useChatProviders(staff.provider, staff.cliProfile, open);
  const { bindings } = useShortcuts(office.worktree?.source ?? office.workspace ?? null);
  const shortcut = shortcutFor(bindings, "modelPicker", "office");
  const disabled = props.disabled || (enabled ? !choice : !change);
  const glyph = resolveEffortGlyph(settings.effortDisplay, value, catalog.allRows);
  const annotation = once.picked ? t("picker.once") : choice?.until ? t("model.fallback") : "";
  const name = agentTitle(staff.provider, t("staff.unset"));
  const label = [t("picker.choose"), name + providers.suffix, value && enabled && pickerLabel(value, t), annotation,
    disabled && t("picker.wait")].filter(Boolean).join(" · ");
  const source = JSON.stringify([office.id, office.createdAt, office.workspace, office.folderVisit, office.worktree?.branch,
    office.localBranch?.current, staff.id, settings.authMode, settings.codexWsl]);
  const original = useRef("");
  const expected = useRef("");
  const current = staff.cliProfile ?? staff.provider;
  const close = () => dialog.current?.close();
  useLayoutEffect(() => {
    if (open && (disabled || source !== original.current || current !== expected.current)) dialog.current?.close();
  }, [source, current, disabled, open]);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el?.open) return;
    const view = el.ownerDocument.defaultView ?? window;
    function place() {
      const anchor = trigger.current?.getBoundingClientRect();
      if (!el || !anchor) return;
      const left = view.innerWidth < 640 ? anchor.left : anchor.right - el.offsetWidth;
      el.style.left = Math.max(8, Math.min(view.innerWidth - el.offsetWidth - 8, left)) + "px";
      el.style.top = Math.max(8, Math.min(view.innerHeight - el.offsetHeight - 8, anchor.top - el.offsetHeight - 4)) + "px";
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    view.addEventListener("resize", place);
    return () => { observer.disconnect(); view.removeEventListener("resize", place); };
  }, [open, trigger]);

  return <>
    <ChatHint className="min-w-0" text={[label, !disabled && shortcut].filter(Boolean).join(" · ")} disabled={disabled}>
      <button type="button" ref={trigger} data-model-trigger="" aria-haspopup="dialog" aria-controls={id}
        aria-expanded={open} aria-label={label} aria-keyshortcuts={disabled ? undefined : ariaBinding(shortcut)}
        disabled={disabled} className={styles.trigger} onClick={() => {
          if (disabled || !dialog.current || open) return;
          original.current = source;
          expected.current = current;
          providers.reset();
          catalog.open();
          setOpen(true);
          dialog.current.showModal();
        }}>
        <ProviderMark provider={staff.provider} />
        <span className="min-w-0 max-w-56 overflow-hidden text-ellipsis">{enabled ? value ? pickerLabel(value, t, !!glyph) : t("model.invalid") : name}{providers.suffix}</span>
        {glyph && <svg data-effort-bars="" aria-hidden className="shrink-0" width={glyph.width} height={glyphHeight}
          viewBox={`0 0 ${glyph.width} ${glyphHeight}`}>
          {glyph.bars.map(({ x, y, height, filled }) => <rect key={x} x={x} y={y} width={2} height={height}
            fill="currentColor" opacity={filled ? 1 : 0.4} />)}
        </svg>}
        {annotation && <span className="shrink-0 text-xs">{annotation}</span>}
      </button>
    </ChatHint>
    {disabled && once.picked && <button type="button" className="underline" onClick={() => once.setPicked(null)}>{t("picker.reset")}</button>}
    <dialog id={id} ref={dialog} data-model-menu="" aria-label={t("picker.choose")} className={styles.popup}
      onClose={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }); }}
      onCancel={e => { if (saving) e.preventDefault(); }}
      onClick={e => {
        if (e.target !== e.currentTarget || saving) return;
        const rect = e.currentTarget.getBoundingClientRect();
        if (e.clientX < rect.left || e.clientY < rect.top || e.clientX > rect.right || e.clientY > rect.bottom) close();
      }}
      onKeyDown={e => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        e.stopPropagation();
        e.preventDefault();
        if (!saving) close();
      }}>
      {open && <PickerContent {...props} providers={providers} expected={expected} saving={saving} setSaving={setSaving} close={close} />}
    </dialog>
    {enabled && !disabled && !catalog.ready && !(catalog.place && value && !catalog.loading && !catalog.catalog) &&
      <span role="status">{t(catalog.loading ? catalog.place ? "picker.loadingPlace" : "model.loading" : "model.unavailable")}</span>}
  </>;
}

type Input = PickerItem | ModelChoice | "once" | "keep";
type Request = { connection: Connection; selection?: ProviderSelection };
type Reselect = { connection: Connection; reselect: ModelChoice };
type Review = { request: Request; text?: string };
const action = "rounded-md px-2 py-1.5 text-xs hover:bg-[var(--picker-hover)]";
const primary = "rounded-md bg-[var(--color-text)] px-2 py-1.5 text-xs text-[var(--color-surface)] hover:underline";

// T3 Code 64fe9a63 apps/web/src/components/chat/ProviderModelPicker.tsx と ComposerModelEffort.tsx。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
function PickerContent(props: Props & {
  providers: ReturnType<typeof useChatProviders>; expected: RefObject<string>;
  saving: boolean; setSaving: (saving: boolean) => void; close: () => void;
}) {
  const { staff, office, control, providers, quote, history, once, change, saving, setSaving, close, expected } = props;
  const { t, locale } = useOfficeT();
  const search = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLFieldSetElement>(null);
  const [key, setKey] = useState(staff.cliProfile ?? staff.provider);
  const [edited, setEdited] = useState<ModelChoice | null>(null);
  const [favorites, setFavorites] = useState(() => !!control.value && !!control.catalog.prefs?.favorites.includes(control.value.model));
  const [query, setQuery] = useState("");
  const [include, setInclude] = useState(false);
  const [selectedQuote, selectQuote] = useState<string>();
  const [review, setReview] = useState<Review>();
  const [problem, setProblem] = useState("");
  const [focusLevel, setFocusLevel] = useState(false);
  const sources = { ...props, allowChange: !!change, transferring: include || !!selectedQuote };
  const connections = usePickerConnections(sources);
  const target = connections.find(c => c.key === key) ?? {
    key, provider: staff.provider, label: t("profile.missing"), disabled: true, current: false, normal: null,
  };
  const { provider, current, entry } = target;
  const { items, catalog, found, active, remote, draft, glimmer, valid, validChoice, unavailableEffort, busy, canChoose } =
    usePickerCatalogs(sources, connections, target, edited, query, favorites);
  const pendingEnter = useRef<{ choice: ModelChoice; query: string } | null>(null);
  const glimmerBlocked = !!glimmer && !glimmerReady(glimmer);
  const invalidEffort = unavailableEffort(draft);
  const ask = autoLevelOf(office) === "ask";
  const canTransfer = !current && !!change && !staff.cliProfile && !entry;
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  useLayoutEffect(() => {
    const view = panel.current?.ownerDocument.defaultView;
    if (review) panel.current?.querySelector<HTMLElement>("[data-history-review]")?.focus();
    else if (!view?.matchMedia?.("(pointer: coarse)").matches) search.current?.focus({ preventScroll: true });
  }, [review]);
  useLayoutEffect(() => {
    if (!focusLevel || saving || review || catalog.loading) return;
    // 強さが使えないときは、強さを一覧に持つ AI でも個別に取得する AI でも「おまかせ」から選び直す。
    const level = panel.current?.querySelector<HTMLButtonElement>(invalidEffort
      ? '[data-effort=default]' : '[data-effort][aria-checked="true"], [data-named-levels]:enabled');
    (level ?? search.current)?.focus();
    setFocusLevel(false);
  }, [focusLevel, saving, review, catalog.loading, invalidEffort]);

  function edit(next: ModelChoice) {
    setProblem("");
    setEdited(next);
  }
  function selectConnection(id: string) {
    if (id !== key) {
      setInclude(false);
      selectQuote(undefined);
      setKey(id);
    }
  }
  function browse(id: string) {
    setProblem("");
    setFavorites(id === "favorites");
    if (id === "favorites") return;
    const c = connections.find(item => item.key === id);
    if (!c || c.disabled) return;
    selectConnection(id);
    setEdited(null);
  }
  function star(item: PickerItem) {
    const { catalog: data, connection: c, row } = item;
    if (!data?.prefs) return;
    const next = editModelList([row], data.prefs, row.id, "favorite");
    setProblem(next && saveModelList(c.provider, data.raw, next) === "saved" ? "" : t("picker.starError"));
  }

  function canUseOnce(c: Connection, choice: ModelChoice | null) {
    return c.current && restorablePick(c.provider, ask, c.normal, choice);
  }

  function choiceFor(item: PickerItem): ModelChoice {
    const { connection: c, row } = item;
    if (c === target && draft?.model === row.id) return draft;
    const saved = c.current ? control.value : c.normal;
    // 使用中の指定や個別に確認した強さは、無効でも外さずに確定前の検査に渡す。
    if (saved?.model === row.id && (c.current || namedProvider(c.provider) || validChoice(saved, item))) {
      return copyModelChoice(saved);
    }
    return { model: row.id };
  }

  function canApply({ connection: c, selection }: Request) {
    if (saving || busy || (!c.current && !change) || !connections.some(item => item.key === c.key && !item.disabled)) return false;
    if (!selection) return !c.current && c.key === key && !canChoose;
    const { choice, keep } = selection;
    if (choice.model === GLIMMER_ID && (!glimmer || glimmerBlocked)) return false;
    if (c.key === key) {
      if (choice.model === draft?.model && !valid) return false;
      if (choice !== draft && !validChoice(choice)) return false;
    } else {
      // 横断検索から直接決めるときは、表示中の AI ではなく選んだ行で確かめる。
      const item = items.find(item => item.connection.key === c.key && item.row.id === choice.model);
      if (!item || !validChoice(choice, item)) return false;
    }
    return keep ? !choice.ultrathink && (!c.current || (!!once.onKeepModel && !sameModel(choice, c.normal))) :
      canUseOnce(c, choice);
  }

  function resolveAction(input: Input): Request | Reselect | "close" | undefined {
    const fromRow = typeof input === "object" && "row" in input;
    const connection = fromRow ? input.connection : target;
    let choice = canChoose ? draft : null;
    if (fromRow) choice = choiceFor(input);
    else if (typeof input === "object") choice = input;
    if (fromRow && choice?.model === GLIMMER_ID) {
      // 横断検索などから直接 Enter を押したときも、先に下書きにして手元の一覧を確かめる。
      if (!glimmer) return { connection, reselect: choice };
      if (glimmerBlocked) return;
    }
    // 上限で代わりのモデルを自動で出しているあいだは、元のモデルを選んでも今回だけの指定として残す。
    const substitute = connection.current && !once.picked && !sameModel(control.value, connection.normal);
    const unchanged = connection.current && !substitute && choice && sameModel(once.picked ?? connection.normal, choice);
    // 使用中の行は、強さが使えるときだけそのまま閉じる。使えない強さは強さの欄で選び直す。
    if (fromRow && unchanged && !unavailableEffort(choice, input)) return "close";
    const keep = input === "keep" || (input !== "once" && !canUseOnce(connection, choice));
    const request = { connection, selection: choice ? { choice, keep } : undefined };
    if (!canApply(request)) {
      if (fromRow && choice && unavailableEffort(choice, input)) return { connection, reselect: choice };
      // 使えない強さからの選び直しは下書きにとどめ、次の確定で再検査する。
      if (!fromRow && typeof input === "object" && invalidEffort && validChoice(input)) {
        return { connection, reselect: input };
      }
      return;
    }
    return unchanged && !keep ? "close" : request;
  }

  async function apply(input: Input | Review) {
    const reviewed = typeof input === "object" && "request" in input;
    const request = reviewed ? input.request : resolveAction(input);
    if (!request) return;
    if (request === "close") return close();
    if ("reselect" in request) {
      selectConnection(request.connection.key);
      edit(request.reselect);
      if (request.reselect.model === GLIMMER_ID) pendingEnter.current = { choice: request.reselect, query };
      else if (typeof input === "object" && "row" in input) setFocusLevel(true);
      return;
    }
    if (reviewed && !canApply(request)) return;
    const { connection: c, selection } = request;
    setProblem("");
    if (!reviewed && selection) {
      selectConnection(c.key);
      setEdited(selection.choice);
    }
    const transfer = canTransfer && c.key === key;
    if (transfer && include && history && !reviewed) {
      setReview({ request, text: history(c.provider, locale) });
      return;
    }
    if (c.current && selection && !selection.keep) {
      once.setPicked(selection.choice);
      close();
      return;
    }
    setSaving(true);
    try {
      if (!c.current) {
        if (!change) return;
        const quoted = transfer && quote && selectedQuote === quote ? quote : undefined;
        expected.current = c.key;
        const changed = await change(c.provider, quoted, reviewed ? input.text : undefined, c.entry, selection,
          ...(providers.selected ? [providers.selected.name] : []));
        if (changed !== true) {
          expected.current = staff.cliProfile ?? staff.provider;
          if (changed === "windows") setProblem(t("model.windows"));
          return;
        }
      } else {
        if (!selection || !once.onKeepModel) return;
        const model = pickerLabel(selection.choice, t);
        if (!await askUser(modelChangeText(office, staff, selection.choice, props.settings, t))) return;
        const now = latest.current;
        if (!panel.current?.closest("dialog")?.open || now.office !== office || now.staff !== staff ||
            now.once.picked !== once.picked || !now.once.onKeepModel) return;
        const result = await now.once.onKeepModel(selection.choice);
        if (result !== true) {
          setProblem(t(result === "windows" ? "model.windows" : "model.notSaved"));
          return;
        }
        showToast(t("model.kept", { model }));
      }
      close();
    } catch {
      expected.current = staff.cliProfile ?? staff.provider;
      setProblem(t("model.notSaved"));
    } finally { setSaving(false); }
  }

  // 確認中に検索語や選択が変わったら、前の Enter で確定しない。続けるときも同じ行を再検査する。
  useLayoutEffect(() => {
    const pending = pendingEnter.current;
    if (!pending) return;
    const row = pending.choice === draft && pending.query === query && panel.current?.closest("dialog")?.open
      ? items.find(item => item.connection.key === key && item.row.id === GLIMMER_ID) : undefined;
    if (row && glimmer?.status === "checking") return;
    pendingEnter.current = null;
    if (row) void apply(row);
  });

  function pick(input: PickerItem | ModelChoice, confirm: boolean) {
    const c = "row" in input ? input.connection : target;
    if (busy || saving || c.disabled) return;
    if (confirm) return void apply(input);
    selectConnection(c.key);
    edit("row" in input ? choiceFor(input) : input);
    setFocusLevel(true);
  }

  const allowReview = !!review && canApply(review.request);
  const name = agentTitle(provider);
  const title = draft ? pickerTitle(draft.model, t) : "";
  const checked = control.value && JSON.stringify([staff.cliProfile ?? staff.provider, control.value.model]);
  return <fieldset ref={panel} disabled={saving} aria-busy={saving}>
    {review && <div data-history-review="" tabIndex={-1} className="max-h-[calc(100dvh-20px)] space-y-2 overflow-auto p-3 text-sm">
      <button type="button" data-model-cancel="" aria-label={t("model.cancel")} title={t("model.cancel")} onClick={close} className="float-right p-1"><X size={16} /></button>
      <p>{t("model.historyInfo", { name: review.request.connection.label })}</p>
      <p className="text-xs">{t("model.historyHelp")}</p>
      {review.text ? <>
        <blockquote tabIndex={0} className="max-h-48 overflow-auto whitespace-pre-wrap border-l-2 pl-2 [overflow-wrap:anywhere]">{review.text}</blockquote>
        <button type="button" data-history-add="" className={primary}
          disabled={!allowReview || review.text !== history?.(review.request.connection.provider, locale)}
          onClick={() => void apply(review)}>{t("model.historyAdd")}</button>
      </> : <p>{t("model.historyNone")}</p>}
      <button type="button" className={action} disabled={!allowReview} onClick={() => void apply({ request: review.request })}>{t("model.historySkip")}</button>
      <button type="button" className={action} onClick={() => setReview(undefined)}>{t("model.historyBack")}</button>
    </div>}
    {!review && <>
      <div className="flex h-86.5 min-h-0 max-sm:h-auto max-sm:flex-col">
        <ModelBrowser connections={connections} selected={favorites ? "favorites" : key} choose={browse} heading={target.label}
          search={search} query={query} filter={setQuery} items={items} checked={checked ?? undefined}
          pick={pick}
          draftKey={draft ? JSON.stringify([key, draft.model]) : undefined} edited={!!edited}
          star={star} close={close} busy={busy || saving || (catalog.loading && !active && !query.trim())}>
          {!query.trim() && !favorites && <>
            {current && control.value && catalog.prefs?.hidden.includes(control.value.model) && <p className="px-3 pb-1.5 text-xs">{t("model.hidden")}</p>}
            {!canChoose && <p className="px-3 pb-2 text-xs">{t("picker.fixed")}</p>}
            {canChoose && !target.disabled && <ModelSources {...{ provider, draft, edit, valid, catalog, found }} />}
          </>}
          {providers.failed && <p role="alert" className="px-3 py-1 text-xs">{t("profile.unavailable")}</p>}
          {props.onPrepareAi && <button type="button" data-picker-settings="" className="px-3 pb-2 text-left text-xs underline"
            onClick={() => { close(); props.onPrepareAi?.(); }}>{t("picker.settings")}</button>}
        </ModelBrowser>
        <PickerOptions {...{ active, name, title, draft, glimmer, edit, valid, invalidEffort, remote, current, pick }} back={() => search.current?.focus()} />
      </div>
      <div className="flex max-h-[36dvh] shrink-0 flex-wrap items-center gap-2 overflow-y-auto border-t border-[var(--picker-border)] bg-[var(--picker-pane)] px-3 py-2 text-xs [overflow-wrap:anywhere]">
        {canTransfer && (history || quote) && <div className="flex w-full flex-wrap items-start gap-x-3 gap-y-1">
          {history && <label className="flex items-center gap-1">
            <input type="checkbox" data-history-select="" checked={include}
              onChange={e => { setInclude(e.target.checked); selectQuote(undefined); }} />
            {t("picker.historyOption", { name })}
          </label>}
          {quote && <details className="min-w-0">
            <summary>{t("model.reviewQuote")}</summary>
            <blockquote tabIndex={0} className="my-1 max-h-32 overflow-auto whitespace-pre-wrap">{quote}</blockquote>
            <label className="flex items-start gap-1">
              <input type="checkbox" data-provider-quote="" checked={selectedQuote === quote}
                onChange={e => { selectQuote(e.target.checked ? quote : undefined); setInclude(false); }} />
              {t("model.includeQuote")}
            </label>
          </details>}
        </div>}
        {current && once.picked && <button type="button" className={action} data-reset-model=""
          onClick={() => { once.setPicked(null); close(); }}>{t("picker.reset")}</button>}
        <div className="ml-auto flex flex-wrap justify-end gap-1">
          {!current && <button type="button" className={primary} data-switch-provider=""
            disabled={!resolveAction("keep")} onClick={() => void apply("keep")}>
            {switchLabel(provider, entry?.name, (target.returning && canChoose) || draft?.model === GLIMMER_ID ? draft?.model : undefined, t)}</button>}
          {current && canChoose && once.onKeepModel && <button type="button" className={action} data-save-model=""
            disabled={!resolveAction("keep")} onClick={() => void apply("keep")}>{t("picker.keep")}</button>}
          {canChoose && canUseOnce(target, draft) && <button type="button" data-pick-model="" className={primary} disabled={!resolveAction("once")}
            onClick={() => void apply("once")}>{t("picker.once")}</button>}
        </div>
      </div>
    </>}
    {problem && <p role="alert" className="px-3 py-1 text-xs font-semibold">{problem}</p>}
  </fieldset>;
}
