"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppWindow, ChevronDown, CircleHelp, ClipboardCheck, Globe2, History, Maximize2, Minimize2,
  Minus, PanelRightOpen, Pin, PinOff, ShieldCheck, Square, X } from "lucide-react";
import { normalizeTextScale } from "@/lib/appearance";
import { loginStatus, requestLogin, stopLogin, validSite, type LoginPhase, type LoginRequest, type LoginResult } from "@/lib/browser-auth";
import { inspectionAllowed, inspectionScope, publicInspector } from "@/lib/browser-workspace/inspection";
import { localGoogle } from "@/lib/browser-workspace/google-totals";
import type { BrowserState } from "@/lib/browser-workspace/ownership";
import { useTranslation, type Locale } from "@/lib/i18n";
import { PreviewDesk, type PreviewTab } from "@/lib/office/preview-desk";
import type { OfficeRun } from "@/lib/office/types";
import { usePageRecording } from "@/lib/page-recording";
import { inspectionUrl } from "@/lib/site-inspection/boundary";
import { openFloatingPage, useBrowserSupport } from "@/lib/web-view";
import type { AppSettings } from "@/lib/types";
import { BrowserLogin } from "../browser-auth";
import { SiteInspectionPanel, type SiteInspectionPanelProps } from "../site-inspection";
import { BrowserSurface } from "../BrowserSurface";
import styles from "./PreviewTabs.module.css";
import { RightPaneDivider, savePaneWidth } from "@/components/RightPaneDivider";
import { paneWidth } from "@/lib/right-pane";

const stopAccess = (job: string) => {
  void stopLogin(job).catch(() => console.warn("ログインの停止を確認できませんでした"));
};

export function usePreviewTabs(office: string | undefined, active: boolean, settings: AppSettings, run: OfficeRun | null) {
  const available = useBrowserSupport();
  const supported = !!office && active && available === true;
  const enabled = supported && settings.conversationTools === true &&
    settings.workspaceTools === true && settings.browserTools === true;
  const [desk] = useState(() => new PreviewDesk(stopAccess, requestLogin, loginStatus));
  const ref = useRef<PreviewDesk | undefined>(undefined);
  useLayoutEffect(() => {
    ref.current = enabled ? desk : undefined;
    return () => { ref.current = undefined; };
  }, [enabled, desk]);
  useLayoutEffect(() => () => desk.clear(), [office, supported, desk]);
  useLayoutEffect(() => {
    // AIの設定をオフにしても、本人が開いたタブの作業を中断しない。
    desk.reconcile(enabled ? run : null);
  }, [desk, enabled, run]);
  return {
    get: () => ref.current,
    openPersonal: supported ? (url: string) => desk.openPersonal(url) : undefined,
    view: supported ? <PreviewTabs desk={desk} hostScale={normalizeTextScale(settings.appearance?.textScale)} saved={paneWidth(settings.rightPaneWidths?.preview)} /> : null,
  };
}

const noShortcut = () => {};
const noKeys: never[] = [];
const states: Record<Locale, Record<BrowserState, string>> = {
  ja: {ready: "待機中", working: "操作中", waiting: "本人の確認待ち", stopped: "停止中", failed: "できませんでした", expired: "期限切れ"},
  en: {ready: "Ready", working: "Working", waiting: "Waiting for you", stopped: "Stopped", failed: "Failed", expired: "Expired"},
};
const storageKey = "unicrew.browser.clientProfiles.v1";
const actions: Record<string, [string, string]> = {
  login: ["ログイン", "Sign in"], inspection: ["点検", "Inspection"], preview_act: ["ページ操作", "Page action"],
  preview_open: ["開く", "Open"], preview_navigate: ["移動", "Navigate"], preview_dialog: ["確認画面", "Dialog"],
  preview_snapshot: ["ページの確認", "Read page"], preview_wait_for: ["表示待ち", "Wait for page"],
  preview_evaluate: ["内容の確認", "Check content"], preview_resize: ["サイズ", "Resize"],
  preview_set_appearance: ["表示設定", "Appearance"], preview_recording_start: ["録画開始", "Start recording"],
  preview_recording_stop: ["録画停止", "Stop recording"],
};

function clientProfiles() {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(list) && list.length <= 24 && list.every(id => typeof id === "string" &&
        /^p-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))) return [...new Set<string>(list)];
  } catch { console.warn("顧客用の区画一覧を開けませんでした"); }
  return null;
}

function Account({tab, desk}: {tab: PreviewTab; desk: PreviewDesk}) {
  const ja = useTranslation().locale === "ja";
  const [clients, setClients] = useState(clientProfiles);
  const [error, setError] = useState(false);
  const profiles = useMemo(() => [
    {id: "default", name: ja ? "個人" : "Personal"}, {id: "work", name: ja ? "会社" : "Work"},
    ...(clients ?? []).map((id, index) => ({id, name: (ja ? "顧客 " : "Client ") + (index + 1)})),
  ], [clients, ja]);
  const add = () => {
    const saved = clientProfiles();
    if (!saved || saved.length >= 24) { setError(true); return; }
    try {
      const next = [...saved, "p-" + crypto.randomUUID()];
      localStorage.setItem(storageKey, JSON.stringify(next));
      setClients(next);
    } catch { setError(true); }
  };
  const generation = tab.generation;
  const live = useCallback(() => desk.selected === tab && !desk.minimized && desk.tabs.includes(tab) &&
    generation === tab.generation && !tab.stopped, [tab, generation, desk]);
  const selected = useCallback((request?: LoginRequest) => {
    if (!live() || request && (request.job !== tab.job.id || request.site !== tab.origin)) return;
    if (tab.protected && tab.connection?.connectionID !== request?.connectionID) {
      tab.disconnect();
      return;
    }
    if (tab.connection?.connectionID === request?.connectionID && tab.connection?.profile === request?.profile) return;
    tab.connection = request;
    tab.profileLabel = profiles.find(profile => profile.id === request?.profile)?.name ?? "";
    tab.revision++;
    if (!tab.protected) tab.login = undefined;
    desk.publish();
  }, [desk, tab, live, profiles]);
  const account = useCallback((label: string) => {
    if (live() && tab.account !== label) { tab.account = label; desk.publish(); }
  }, [desk, live, tab]);
  const status = useCallback((next: LoginResult["status"], request?: LoginRequest, phase?: LoginPhase) => {
    if (!live() || request && (request.job !== tab.job.id || request.site !== tab.origin) || next === "success") return;
    if (phase === "idle") return;
    if (phase === "expired") { tab.disconnect("expired"); return; }
    if (tab.protected && next !== "waiting") { tab.disconnect(next === "failed" ? "expired" : "stopped"); return; }
    if (tab.login === "waiting" && next !== "waiting") {
      tab.disconnect();
      if (next === "failed") { tab.login = next; tab.note("login", next); }
      return;
    }
    if (tab.login === next) return;
    tab.login = next;
    tab.revision++;
    tab.note("login", next);
  }, [live, tab]);
  const ready = useCallback((request: LoginRequest) => {
    if (!live()) return;
    if (tab.protected && tab.connection?.connectionID === request.connectionID) return;
    if (!tab.authorize(request)) tab.disconnect();
  }, [live, tab]);
  const stopped = useCallback(() => {
    if (live() && (tab.protected || tab.login === "waiting")) tab.disconnect();
  }, [live, tab]);
  return <>
    {tab.login !== "waiting" && !tab.protected && <><p>{ja ? "初回は本人がログインします。次回は同じ接続に残ったログインを使えます。MFA・パスキーは本人が操作してください。"
      : "Sign in yourself the first time. Reuse the same connection while the site keeps you signed in. Complete MFA or passkeys yourself."}</p>
    <p>{ja ? "同じ区画名でも、保存先は接続ごとに分かれます。通常のブラウザーの「会社」とも共有しません。"
      : "Each connection has its own storage, even with the same profile name. It is separate from Work in the regular browser."}</p></>}
    <BrowserLogin site={tab.origin} job={tab.job.id} onReady={ready} onStopped={stopped}
      jobLabel={tab.job.name || (tab.job.lead ? "Job " + tab.job.id.slice(0, 6) : ja ? "本人のタブ" : "Personal tab")}
      onStatus={status} onSelected={selected} onAccount={account} profiles={profiles} />
    {tab.login !== "waiting" && !tab.protected && <button type="button" className={styles.action} onClick={add} disabled={!clients || clients.length >= 24}>
      {ja ? "顧客用の区画を追加" : "Add client profile"}</button>}
    {(error || !clients) && <p role="alert">{ja ? "区画を保存できません。既存の区画を確認してください。" : "Could not save a new profile. Check the existing profiles."}</p>}
  </>;
}

function Inspection({desk, tab}: {desk: PreviewDesk; tab: PreviewTab}) {
  const ja = useTranslation().locale === "ja";
  const [approved, setApproved] = useState<string[]>([]);
  const others = desk.owned(tab.job).filter(item => item.origin !== tab.origin && !item.protected &&
    !item.detached && !item.connection && item.phase === "ready" && inspectionUrl(item.origin));
  const comparisons = others.filter(item => approved.includes(item.key));
  const scope = useMemo(() => inspectionScope(tab), [tab]);
  const evidence: NonNullable<SiteInspectionPanelProps["onEvidence"]> = rows => {
    if (desk.byId(tab.key, tab.job) !== tab || desk.selected !== tab || desk.minimized || tab.parked ||
        Date.now() >= scope.expiresAt || tab.connection || tab.protected || tab.detached) return;
    tab.evidence = [...rows.filter(row => row.jobId === tab.job.id && row.profileId === "public"),
      ...tab.evidence].slice(0, 40);
    tab.note("inspection", rows.length && rows.every(row => row.ok) ? "ready" : "failed");
  };
  return <>
    {others.length > 0 && <fieldset>
      <legend>{ja ? "この仕事で比較に使う公開サイト" : "Public sites to compare for this job"}</legend>
      {others.map(item => <label key={item.key} className={styles.row}>
        <input type="checkbox" checked={approved.includes(item.key)} disabled={tab.inspecting}
          onChange={event => setApproved(event.target.checked ? [...approved, item.key] : approved.filter(key => key !== item.key))} />
        {item.origin}</label>)}
    </fieldset>}
    <SiteInspectionPanel scope={scope} sessionKey={tab} inspect={publicInspector(desk, tab, comparisons)}
      googleReader={localGoogle(desk, tab)}
      checkPermission={request => inspectionAllowed(desk, tab, comparisons, request)}
      initialUrl={inspectionUrl(tab.state.url)?.href} comparisonScopes={comparisons.map(inspectionScope)} onEvidence={evidence} />
  </>;
}

type Panel = "account" | "inspection" | "history" | "help";

function Toolbar({desk, tab, wide, toggleWidth}: {
  desk: PreviewDesk; tab: PreviewTab; wide: boolean; toggleWidth: () => void;
}) {
  const {t, locale} = useTranslation();
  const ja = locale === "ja";
  const state = usePageRecording();
  const [panel, setPanel] = useState<Panel>();
  const accountOpen = panel === "account" || tab.login === "waiting";
  const [loginMounted, setLoginMounted] = useState(false);
  const [popupFailed, setPopupFailed] = useState(false);
  const action = (name: Panel) => {
    setPopupFailed(false);
    if (name === "account") setLoginMounted(true);
    setPanel(panel === name ? undefined : name);
  };
  const personal = !tab.job.lead;
  const recording = tab.activeRecording;
  const accountAvailable = !tab.stopped && !tab.parked && validSite(tab.origin);
  const canInspect = !!inspectionUrl(tab.origin) && !tab.protected && !tab.detached && !tab.stopped && !tab.parked && tab.phase === "ready" &&
    !tab.connection && tab.login !== "waiting" && !recording && !tab.pending;
  const floating = !tab.locked && !tab.protected && !tab.pending && !recording ? inspectionUrl(tab.state.url) : undefined;
  const move = async () => {
    if (!floating) return;
    setPopupFailed(false);
    try { await openFloatingPage(floating.href, "private", true); }
    catch { setPopupFailed(true); }
  };
  const access = personal || tab.stopped || tab.parked ? (ja ? "本人のみ" : "Only you")
    : tab.login === "waiting" ? (ja ? "AIの操作を停止中" : "AI actions paused")
    : tab.protected ? (ja ? "AIは移動・表示のみ" : "AI navigation & display only")
    : (ja ? "AIの操作は毎回確認" : "Approve each AI action");
  const accountTitle = tab.protected ? (ja ? "ログイン済み" : "Signed in") :
    tab.login === "waiting" ? (ja ? "本人の確認待ち" : "Waiting for you") :
    tab.login === "failed" ? (ja ? "ログイン失敗" : "Sign-in failed") :
    tab.login === "expired" ? (ja ? "期限切れ" : "Expired") :
    tab.login === "stopped" ? (ja ? "接続解除済み" : "Disconnected") :
    (ja ? "未接続" : "Not connected");
  const job = personal ? (ja ? "本人のタブ" : "Personal tab") : tab.job.name || "Job " + tab.job.id.slice(0, 6);
  const iconButton = (label: string, onClick: () => void, icon: React.ReactNode, disabled = false) =>
    <button type="button" className={styles.icon} aria-label={label} title={label} onClick={onClick} disabled={disabled}>{icon}</button>;
  return <div className={styles.header} data-waiting={tab.login === "waiting"}>
    <div className={styles.row}>
      <span className={styles.title}><Globe2 size={15} aria-hidden />{ja ? "ブラウザー" : "Browser"}</span>
      <span className={styles.badge} data-state={tab.activity} role="status">{states[locale][tab.activity]}</span>
      <div className={styles.buttons}>
        {iconButton(ja ? "使い方" : "Help", () => action("help"), <CircleHelp size={15} />)}
        {iconButton(wide ? (ja ? "標準の幅" : "Standard width") : (ja ? "幅を広げる" : "Widen"), toggleWidth,
          wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />)}
        {iconButton(ja ? "別窓で公開ページを開く（ログインは引き継ぎません）" : "Open public page in a new window without sign-in",
          () => void move(), <AppWindow size={16} />, !floating)}
        {iconButton(t("previewTabs.hide"), () => desk.minimize(), <Minus size={16} />, recording)}
        {iconButton(t("previewTabs.close"), () => desk.close(tab), <X size={16} />)}
      </div>
    </div>
    {desk.tabs.length > 1 && <div className={styles.tabs} aria-label={t("previewTabs.label")}>
      {desk.tabs.map((item, index) => <button key={item.key} type="button" className={styles.tab}
        disabled={recording && item !== tab} aria-pressed={item === tab} onClick={() => desk.focus(item)}>
        {item.pinned && <Pin size={12} aria-hidden />}<span>{index + 1}. {new URL(item.origin).host}</span>
        {item.activity !== "ready" && <small>{states[locale][item.activity]}</small>}
      </button>)}
    </div>}
    <div className={styles.row}>
      <strong className={styles.ellipsis} dir="ltr" title={tab.origin}>{tab.origin}</strong>
      {iconButton(tab.pinned ? (ja ? "固定を解除" : "Unpin") : (ja ? "タブを固定して残す" : "Pin and keep tab"),
        () => {tab.pinned = !tab.pinned; desk.publish();}, tab.pinned ? <PinOff size={14} /> : <Pin size={14} />)}
    </div>
    <div className={styles.context}>
      <span className={styles.ellipsis} title={job}>{job}{tab.job.name && " · Job " + tab.job.id.slice(0, 6)}</span>
      <span>{access}</span>
    </div>
    <div className={styles.row}>
      <button type="button" className={styles.action} aria-expanded={accountOpen} onClick={() => action("account")}
        disabled={!accountAvailable || recording || tab.pending || tab.inspecting || tab.login === "waiting"}>
        <ShieldCheck size={14} aria-hidden /><span className={styles.ellipsis}>
          {tab.account || (ja ? "ログイン" : "Sign in")} · {accountTitle}</span><ChevronDown size={13} aria-hidden />
      </button>
      <button type="button" className={styles.action} aria-expanded={panel === "inspection"} onClick={() => action("inspection")}
        disabled={!canInspect} title={ja ? "ログイン前の公開ページのみ点検" : "Inspect public pages before sign-in"}>
        <ClipboardCheck size={14} aria-hidden />{ja ? "点検" : "Inspect"}</button>
      {iconButton(ja ? "操作履歴" : "Activity", () => action("history"), <History size={15} />)}
      {recording && <button type="button" className={styles.stop} onClick={() => tab.stop()}>
        <Square size={12} aria-hidden />{t("record.stop")} {"seconds" in state ? state.seconds + "s" : ""}</button>}
      {!tab.stopped && (!personal || tab.protected || tab.login === "waiting") &&
        <button type="button" className={styles.stop} onClick={() => personal ? tab.disconnect() : tab.suspend()}>
          <Square size={11} aria-hidden />{personal ? (ja ? "解除" : "Disconnect") : (ja ? "停止" : "Stop")}</button>}
    </div>
    {tab.parked && <p>{ja ? "ほかの仕事を進める間、このタブを残しています。" : "This job is paused. Its tab is being kept."}</p>}
    {(!accountAvailable && !tab.stopped && !tab.parked) && <p>{ja ? "ログインにはHTTPSのページを開いてください。" : "Open an HTTPS page to sign in."}</p>}
    {tab.protected && <p>{tab.profileLabel && <strong>{tab.profileLabel} · </strong>}{ja ?
      "AIによる本文の取得・撮影・録画はできません。投稿や支払いは本人が確認してください。"
      : "AI cannot read, capture or record this session. Check posts and payments separately."}</p>}
    {tab.detached && !tab.stopped && <button type="button" className={styles.action} onClick={() => tab.reopen()}>
      {ja ? "ログインせずに開き直す" : "Reopen without signing in"}</button>}
    {popupFailed && <p role="alert">{ja ? "別窓を開けませんでした。既に開いている窓はそのままです。" : "Could not open a new window. Existing windows are unchanged."}</p>}
    {tab.navigationBlocked && !tab.detached && tab.login !== "waiting" && <p role="status">{t("web.blocked")}</p>}
    {tab.phase !== "ready" && !tab.detached && tab.login !== "waiting" && <p role="status">{t("web." + tab.phase)}</p>}
    {tab.phase === "failed" && !tab.stopped && !tab.detached && <button type="button" className={styles.action} onClick={() => tab.reopen()}>{t("web.retry")}</button>}
    {loginMounted && accountAvailable && <div className={styles.details} hidden={!accountOpen}>
      <fieldset disabled={recording || tab.pending || tab.inspecting}><Account desk={desk} tab={tab} /></fieldset>
    </div>}
    {panel === "inspection" && canInspect && <div className={styles.details}><Inspection desk={desk} tab={tab} /></div>}
    {panel === "history" && <div className={styles.details}>
      <strong>{ja ? "このタブの操作履歴" : "This tab’s activity"}</strong>
      {!tab.history.length && <p>{ja ? "記録はまだありません。" : "No activity yet."}</p>}
      {tab.history.map((item, index) => <div key={index} className={styles.context}>
        <time>{new Date(item.at).toLocaleTimeString(locale)}</time>
        <span>{actions[item.kind]?.[ja ? 0 : 1] ?? item.kind}</span><span>{states[locale][item.state]}</span>
      </div>)}
      {tab.evidence.map((row, i) => <div className={styles.context} key={i}>
        <span className={styles.ellipsis}>{row.url}</span>
        <span>{"findings" in row ? "HTTP " + (row.status ?? "—") + " · " +
          (ja ? `エラー ${row.console?.errors ?? "—"} 件 · 通信 ${row.network?.requests ?? "—"} 件` : `Errors ${row.console?.errors ?? "—"} · Requests ${row.network?.requests ?? "—"}`)
          : (ja ? "未確認" : "Unchecked")}</span>
      </div>)}
    </div>}
    {panel === "help" && <div className={styles.details}>
      <strong>{ja ? "初めて使うとき" : "Getting started"}</strong>
      <p>{ja ? "1. サイトと仕事を確認します。本人のタブはAIに共有されません。" : "1. Check the site and job. Personal tabs stay private."}</p>
      <p>{ja ? "2. ログインを開き、個人・会社・顧客を選びます。1Passwordがなくても本人が入力できます。" : "2. Open Sign in and pick a profile. You can type credentials yourself without 1Password."}</p>
      <p>{ja ? "3. ログインは専用画面で行います。タブを切り替えるかしまうと、仕事への接続は解除されます。保存したログインはサイトでログアウトするまで残る場合があります。"
        : "3. Sign in on the dedicated screen. Switching or hiding tabs disconnects this job. The saved session may remain until you sign out on the site."}</p>
    </div>}
  </div>;
}

export function PreviewTabs({desk, hostScale, saved}: {desk: PreviewDesk; hostScale: number; saved?: number}) {
  useSyncExternalStore(desk.subscribe, desk.getSnapshot, desk.getSnapshot);
  usePageRecording();
  const {t, locale} = useTranslation();
  const [wide, setWide] = useState(false);
  const active = desk.selected;
  if (!active) return null;
  const title = active.job.lead ? t("previewTabs.label") : locale === "ja" ? "本人専用ブラウザー" : "Personal browser";
  return <section aria-label={title} data-testid="preview-tabs"
    className={styles.root} data-size={desk.minimized ? "mini" : wide ? "wide" : "standard"}>
    {!desk.minimized && <RightPaneDivider kind="preview" saved={saved} />}
    {desk.minimized ? <button type="button" className={styles.restore} onClick={() => desk.focus(active)}>
      <PanelRightOpen size={16} aria-hidden />{title} ({desk.tabs.length}) · {states[locale][active.activity]}
    </button> : <Toolbar key={active.key} desk={desk} tab={active} wide={wide || saved !== undefined} toggleWidth={() => {
      if (saved === undefined) setWide(!wide);
      else if (savePaneWidth("preview")) setWide(false);
    }} />}
    {desk.tabs.map(tab => {
      const shown = tab === active && !desk.minimized;
      return <div ref={tab.element} key={tab.key} hidden={!shown} className={styles.body}>
        {tab.login === "waiting" || tab.detached ?
          <p className={styles.notice}>{tab.login === "waiting" ?
            (locale === "ja" ? "専用画面で確認してください。AIの操作と録画を止めています。" : "Continue in the sign-in window. AI actions and capture are paused.") :
            (locale === "ja" ? "この仕事への接続は終了しました。" : "This job is disconnected.")}</p> :
          <BrowserSurface key={tab.page.key} page={tab.page} active={shown} display={tab.display} hostScale={hostScale}
            controls={tab.controls} update={tab.update} status={tab.status} connected={tab.connected}
            visible={tab.visible} keys={noKeys} onShortcut={noShortcut} />}
      </div>;
    })}
  </section>;
}
