"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, AppWindow, ExternalLink, Globe, History, MousePointer2, RotateCw, Search, SlidersHorizontal, X } from "lucide-react";
import { normalizeTextScale } from "@/lib/appearance";
import { useTranslation } from "@/lib/i18n";
import { windowRow } from "@/lib/window-frame";
import { useShortcuts } from "@/lib/use-shortcuts";
import { ariaBinding, shortcutFor, type PreviewAction } from "@/lib/shortcuts";
import { previewKeys, repeats, resolvePreviewKey, stepZoom } from "@/lib/preview-keys";
import { pageDisplay, zoomLabel } from "@/lib/preview-display";
import type { AppSettings } from "@/lib/types";
import { profileKey, profiles, resolveAddress, searchTemplate, webUrl, type BrowserProfile } from "@/lib/web-address";
import { openFloatingPage, openSystemPage, type WebState } from "@/lib/web-view";
import { BrowserSurface, type Page, type PageUpdate, type WebControls } from "./BrowserSurface";
import { BrowserQuote, type QuoteTarget } from "./BrowserQuote";
import PreviewPlaces from "./PreviewPlaces";
import { rememberPage } from "@/lib/preview-places";
import { BrowserRecording } from "./BrowserRecording";
import { ChatButton } from "./office/ChatHint";
import { PreviewControls, usePreviewSize } from "./PreviewWidth";

export interface WebVisit { url?: string; profile?: BrowserProfile }
const empty: WebState = { url: null, back: false, forward: false };

export function BrowserPane({ settings, visit, active, onClose, project = null, folder = project, quote, onReview }: {
  onReview?: (url: string) => boolean;
  quote?: QuoteTarget;
  folder?: string | null;
  project?: string | null;
  settings: AppSettings; visit: WebVisit; active: boolean; onClose?: () => void;
}) {
  const { t, locale } = useTranslation();
  const [reviewError, setReviewError] = useState(false);
  const root = useRef<HTMLElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const controls = useRef<WebControls>(null);
  const [owner, setOwner] = useState<string>();
  const [page, setPage] = useState<Page & { folder: string | null }>();
  const [placesOpen, setPlacesOpen] = useState(false);
  const [state, setState] = useState(empty);
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("ready");
  const [problem, setProblem] = useState<string>();
  const [profile, chooseProfile] = useState<BrowserProfile>();
  const [switchTo, setSwitchTo] = useState<BrowserProfile>();
  const [draft, setDraft] = useState<string>();
  const [more, setMore] = useState(false);
  const selection = usePreviewSize();
  const [temp, setTemp] = selection;
  const { bindings, system } = useShortcuts(project);
  const keys = useMemo(() => previewKeys(bindings), [bindings]);
  const hint = (action: PreviewAction) => shortcutFor(bindings, action, "preview");
  const { previewZoom, previewWidth, previewTheme } = settings;
  const display = useMemo(() => pageDisplay({ previewZoom, previewWidth, previewTheme }, temp),
    [previewZoom, previewWidth, previewTheme, temp]);
  const hostScale = normalizeTextScale(settings.appearance?.textScale);
  const actual = page?.profile ?? profile ?? profileKey(settings.browserProfile);
  const current = state.url ?? page?.url ?? "";
  const resolution = draft !== undefined ? resolveAddress(draft, settings) : null;
  const template = searchTemplate(settings);
  const searchHost = template && webUrl(template.replaceAll("%s", "a"))?.hostname;
  const update = useCallback((next: PageUpdate) => {
    if (next === "problem" || next === "blocked" || next === "findFailed" || next === "keysFailed") setProblem("web." + next);
    else setPhase(next);
  }, []);

  const status = useCallback((next: WebState) => {
    setState({ ...next, url: webUrl(next.url)?.href ?? null });
  }, []);
  const selectAddress = useCallback(() => {
    address.current?.focus({ preventScroll: true });
    address.current?.select();
  }, []);
  const start = useCallback((url: string | undefined, selected: BrowserProfile) => {
    setProblem(undefined);
    setDraft(undefined);
    setState(empty);
    setPhase(url ? "loading" : "ready");
    chooseProfile(selected);
    setSwitchTo(undefined);
    setPlacesOpen(false);
    setPage(url ? { url, folder, profile: selected, key: crypto.randomUUID() } : undefined);
    if (!url) requestAnimationFrame(selectAddress);
  }, [folder, selectAddress]);
  const navigate = useCallback((url: string, selected: BrowserProfile) => {
    const dest = webUrl(url);
    if (!dest) { setProblem("web.invalidAddress"); return; }
    setPlacesOpen(false);
    if (!page || folder !== page.folder || selected !== page.profile || phase !== "ready" || !controls.current) {
      start(dest.href, selected);
      return;
    }
    setDraft(undefined);
    setProblem(undefined);
    void controls.current.send({ action: "navigate", url: dest.href });
  }, [page, phase, start, folder]);

  useEffect(() => {
    if (folder && page?.folder === folder && state.url && phase === "ready" && active && !switchTo)
      rememberPage(folder, actual, state.url);
  }, [page, state.url, phase, folder, actual, active, switchTo]);
  const placesPanel = folder && actual !== "private" && active && !switchTo
    ? <PreviewPlaces folder={folder} profile={actual} key={JSON.stringify([folder, actual, state.url])}
        visit={(url) => navigate(url, actual)} /> : null;

  const lastVisit = useRef<WebVisit | undefined>(undefined);
  useEffect(() => {
    if (!active || lastVisit.current === visit) return;
    lastVisit.current = visit;
    if (visit.url) navigate(visit.url, profileKey(visit.profile ?? settings.browserProfile));
    else selectAddress();
  }, [active, visit, navigate, selectAddress, settings.browserProfile]);

  const shortcut = useCallback((action: PreviewAction, fromPage = false) => {
    if (!active || switchTo || document.hidden) return;
    if (action === "previewAddress") {
      if (!fromPage) return selectAddress();
      // ネイティブの閲覧枠が受けたときは、親にキーボードを戻してから選択する。
      const input = address.current;
      void controls.current?.send({ action: "address" }).then((result) => {
        if (result && input?.isConnected && !input.closest("[inert],[hidden]") && input.getClientRects().length &&
            !document.querySelector("dialog[open]")) selectAddress();
      });
      return;
    }
    if (!page || phase === "failed") return;
    if (action === "previewIn" || action === "previewOut" || action === "previewReset") {
      // 連続入力は直前の表示倍率に対して適用。既定の設定を変更しない。
      setTemp((last) => ({ ...last, zoom: stepZoom(pageDisplay({ previewZoom }, last).zoom, action) }));
      return;
    }
    if (action === "previewFind" && phase !== "ready") return;
    setProblem(undefined);
    void controls.current?.send({ action: action === "previewFind" ? "find" : "reload" });
  }, [active, switchTo, page, phase, selectAddress, setTemp, previewZoom]);

  useEffect(() => {
    if (!active) return;
    const node = root.current;
    function key(event: KeyboardEvent) {
      const action = resolvePreviewKey(bindings, event, system);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (action !== "removed" && (!event.repeat || repeats(action))) shortcut(action);
    }
    node?.addEventListener("keydown", key);
    return () => node?.removeEventListener("keydown", key);
  }, [active, bindings, system, shortcut]);

  const openElsewhere = async (floating: boolean) => {
    setProblem(undefined);
    try {
      const latest = phase === "failed" ? page?.url : (await controls.current?.send({ action: "state" }))?.url;
      if (!latest || !webUrl(latest)) throw new Error("WEB_URL");
      if (floating) await openFloatingPage(latest, actual);
      else await openSystemPage(latest);
    } catch { setProblem("web.failed"); }
  };
  const action = (name: "back" | "forward" | "focus") => {
    setProblem(undefined);
    setDraft(undefined);
    void controls.current?.send({ action: name });
  };
  const loading = phase === "loading";
  const failed = phase === "failed";
  const bad = problem === "web.invalidAddress" || problem === "web.invalidTemplate";

  return <section data-web-pane="" ref={root} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[inherit] bg-[var(--crew-panel,var(--color-surface))] text-xs text-[var(--color-text)] [overflow-wrap:anywhere]"
    aria-label={t("web.title")}>
    <div className="max-h-[65%] shrink-0 overflow-auto p-1.5">
      <div ref={windowRow} className="flex min-w-0 flex-wrap items-center gap-0.5">
        {onReview && <button type="button" disabled={!active || loading || !state.url?.startsWith("https://")}
          className="rounded-lg px-2 py-1 font-medium hover:bg-black/5 disabled:opacity-50"
          title={locale==="ja"?"履歴やログインを引き継がず、このサイトを本人専用タブで開きます":"Open this site in a personal tab without sharing history or sign-in"}
          onClick={()=>{
            const site=webUrl(state.url)?.origin;
            setReviewError(!site || !onReview(site));
          }}>{locale==="ja"?"ログイン・点検":"Sign in & inspect"}</button>}
        <ChatButton label={t("web.back")} disabled={loading || !state.back} onClick={() => action("back")}>
          <ArrowLeft size={16} aria-hidden /></ChatButton>
        <ChatButton label={t("web.forward")} disabled={loading || !state.forward} onClick={() => action("forward")}>
          <ArrowRight size={16} aria-hidden /></ChatButton>
        <ChatButton label={t("web.refresh")} disabled={!page || failed} hint={hint("previewReload")}
          aria-keyshortcuts={ariaBinding(hint("previewReload"))} onClick={() => shortcut("previewReload")}>
          <RotateCw size={15} aria-hidden className={loading ? "motion-safe:animate-spin" : ""} /></ChatButton>
        <ChatButton label={t("web.find")} data-web-find="" disabled={!page || loading || failed} hint={hint("previewFind")}
          aria-keyshortcuts={ariaBinding(hint("previewFind"))} onClick={() => shortcut("previewFind")}>
          <Search size={15} aria-hidden /></ChatButton>
        {quote && owner && state.url && active && !switchTo && phase === "ready" &&
          <BrowserQuote key={JSON.stringify([quote.key,owner,state.url])} id={owner} url={state.url} target={quote} />}
        {page && placesPanel && <ChatButton label={t("web.places")} data-web-history="" aria-expanded={placesOpen}
          onClick={() => setPlacesOpen(!placesOpen)}><History size={15} aria-hidden /></ChatButton>}
        <ChatButton label={t("web.more")} data-web-more="" aria-expanded={more} hint={zoomLabel(display.zoom)} onClick={() => setMore(!more)}>
          <SlidersHorizontal size={15} aria-hidden /></ChatButton>
        <span role="status" aria-live="polite" data-web-zoom={display.zoom} className={display.zoom === 1 ? "sr-only" : "text-[11px] tabular-nums"}>
          {zoomLabel(display.zoom)}
        </span>
        <button className="min-w-0 flex-1 truncate rounded-md px-1.5 py-2 text-start font-medium hover:underline"
          type="button" onClick={() => setMore(!more)} aria-expanded={more}
          aria-label={t("settingsItem.browserProfile") + " · " + t("web.profile." + actual)}>
          {t("web.profile." + actual)}
        </button>
        {onClose && <ChatButton label={t("web.pop")} disabled={loading || !page}
          onClick={() => void openElsewhere(true)}><AppWindow size={15} aria-hidden /></ChatButton>}
        <ChatButton label={t("web.openSystem")} disabled={loading || !page}
          onClick={() => void openElsewhere(false)}><ExternalLink size={15} aria-hidden /></ChatButton>
        {onClose && <ChatButton label={t("web.close")} data-close-side="" onClick={onClose}>
          <X size={16} aria-hidden /></ChatButton>}
      </div>
      {onReview && reviewError && <p role="alert">{locale==="ja"?"録画中、またはタブが4枚あります。録画を止めるか、不要なタブを閉じてください。":"Stop recording or close a tab before opening another."}</p>}
      <div className="flex min-w-0 flex-wrap items-center gap-1">
      <form className="flex min-w-0 flex-1 items-center gap-1" onSubmit={(event) => {
        event.preventDefault();
        const item = resolveAddress(draft ?? current, settings);
        if ("url" in item) {
          navigate(item.url, actual);
          address.current?.blur();
        } else {
          setProblem(item.kind === "template" ? "web.invalidTemplate" : "web.invalidAddress");
          address.current?.focus();
        }
      }}>
        <div className="flex min-w-0 flex-1 items-center gap-1 rounded-lg bg-[var(--color-panel,var(--color-bg))] px-2 focus-within:outline-2 focus-within:outline-[var(--crew-focus,var(--color-panel-accent))]">
          <Globe size={14} className="shrink-0" aria-hidden />
          <input className="min-w-0 flex-1 bg-transparent py-2 text-sm" type="text" dir="ltr" data-web-address="" ref={address}
            aria-label={t("web.address")} aria-keyshortcuts={ariaBinding(hint("previewAddress"))} aria-invalid={bad} autoComplete="off" spellCheck={false} autoCapitalize="none"
            placeholder={t("web.address")} value={draft ?? current} onChange={(e) => {
              setDraft(e.target.value);
              setProblem(undefined);
            }} onFocus={(e) => e.target.select()} onKeyDown={(e) => {
              if (e.key === "Escape" && draft !== undefined && !e.nativeEvent.isComposing) {
                e.stopPropagation();
                e.preventDefault();
                setDraft(undefined); setProblem(undefined);
              }
            }} />
        </div>
        <button className="max-w-[35%] rounded-lg px-2 py-2 font-semibold hover:underline" type="submit">{t("web.go")}</button>
      </form>
      <BrowserRecording owner={phase === "ready" && active && !switchTo ? owner : undefined}
        label={onClose ? "main" : "browser"} settings={settings} />
      </div>
      {page && placesOpen && placesPanel}
      {(resolution?.kind === "search" || !page) && <div className="px-2 pt-1 text-[var(--color-secondary-text)]">
        {searchHost ? t("web.searchAt", { host: searchHost }) : t("web.noSearch")}
      </div>}
      {page && draft !== undefined && <div dir="auto" className="truncate px-2 pt-1 text-[var(--color-secondary-text)]">
        {t("web.openPage", { host: webUrl(current)?.host ?? "" })}
      </div>}
      {more && <div className="mt-1 space-y-1 rounded-lg bg-[var(--color-bg)] p-1">
        <div className="flex flex-wrap items-center justify-between gap-2 px-2">
          <label className="flex min-w-0 flex-wrap items-center gap-2 font-medium">
            {t("settingsItem.browserProfile")}
            <select data-web-profile="" className="min-w-0 max-w-full rounded-lg bg-[var(--color-surface)] p-1.5" value={actual}
              onChange={(e) => {
                const next = profileKey(e.target.value);
                if (page) setSwitchTo(next);
                else start(undefined, next);
              }}>
              {profiles.map((id) => <option key={id} value={id}>{t("web.profile." + id)}</option>)}
            </select>
          </label>
          <ChatButton label={t("web.focus")} disabled={loading || !state.url} onClick={() => action("focus")}>
            <MousePointer2 size={15} aria-hidden /></ChatButton>
        </div>
        <p className="px-2 text-[var(--color-secondary-text)]">{t("web.profileHint")}</p>
        <PreviewControls settings={settings} selection={selection} />
      </div>}
      {switchTo && <div role="alert" className="flex flex-wrap items-center gap-2 p-2">
        <strong>{t("web.profile." + switchTo)}</strong>
        <span>{t("web.confirmProfile")}</span>
        <button type="button" className="rounded-md px-1 py-2 underline" onClick={() => setSwitchTo(undefined)}>{t("web.keep")}</button>
        <button type="button" className="rounded-md px-1 py-2 font-semibold underline"
          data-web-switch="" onClick={() => start(undefined, switchTo)}>{t("web.switch")}</button>
      </div>}
      {problem && <div role="alert" className="flex items-center justify-between gap-2 px-2">
        {t(problem)}<ChatButton label={t("web.hide")} onClick={() => setProblem(undefined)}><X size={14} aria-hidden /></ChatButton>
      </div>}
    </div>
    {page && !failed ? <BrowserSurface key={page.key} page={page} active={active && !switchTo}
      keys={keys} onShortcut={(action) => { if (keys.some((item) => item.action === action)) shortcut(action, true); }}
      controls={controls} visible={setOwner} update={update} status={status} display={display} hostScale={hostScale} />
      : <div className="flex min-h-0 flex-1 flex-col items-center gap-2 overflow-auto p-4 text-center">
        <Globe className="mt-auto shrink-0" size={26} strokeWidth={1.25} aria-hidden />
        {failed && page ? <>
          <span role="alert">{t("web.failed")}</span>
          <button type="button" className="p-2 font-semibold underline" onClick={() => start(page.url, page.profile)}>{t("web.retry")}</button>
        </> : <button type="button" className="p-2 text-[var(--color-secondary-text)]" onClick={selectAddress}>{t("web.waiting")}</button>}
        {!page && placesPanel}
        <span className="mb-auto" />
      </div>}
  </section>;
}
