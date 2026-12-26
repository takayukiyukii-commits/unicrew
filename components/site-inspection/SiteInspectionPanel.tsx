"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarClock, ClipboardCheck, Square } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import {
  clearJobHistory, hasPage, inspectionHistory, invalidPage, jobEvidence, planInspection, recordTime, runInspection, saveInspections, validScope,
  type CheckPermission, type InspectPage, type InspectionRecord, type InspectionScope,
} from "@/lib/site-inspection";
import type { ReadMetrics } from "@/lib/marketing-research";
import type { GoogleReader } from "@/lib/browser-workspace/google-totals";
import { InspectionReport } from "./InspectionReport";
import { inspectionSession } from "./session";
import { maxInspectionDuration } from "@/lib/site-inspection/boundary";
import { watchInspectionHistory } from "@/lib/site-inspection/history";
import { stamp } from "./text";
import "./panel.css";

export type SiteInspectionPanelProps = {
  scope: InspectionScope;
  inspect: InspectPage;
  checkPermission: CheckPermission;
  sessionKey?: object;
  initialUrl?: string;
  comparisonScopes?: readonly InspectionScope[];
  readMetrics?: ReadMetrics;
  googleReader?: GoogleReader;
  onEvidence?: (records: ReturnType<typeof jobEvidence>) => void;
};

type Watch = { urls: string[]; days: 1 | 7; remaining: number; nextAt: number };
const day = 86_400_000;

export function SiteInspectionPanel(props: SiteInspectionPanelProps) {
  const { locale } = useTranslation();
  if (props.scope?.expiresAt > Date.now() + maxInspectionDuration) return <p role="status">{locale === "ja" ?
    "点検の許可期間は最長22日です。期間を短くしてください。" :
    "Inspection permission can last up to 22 days. Choose a shorter period."}</p>;
  if (!validScope(props.scope)) return <p role="status">{locale === "ja" ?
    "この点検には仕事・区画と一般公開のHTTPSサイトが必要です。" :
    "Select a job, profile and public HTTPS site to inspect."}</p>;
  const { jobId, site, profileId, expiresAt } = props.scope;
  return <Panel key={JSON.stringify([jobId, site, profileId, expiresAt])} {...props} />;
}

function Panel(props: SiteInspectionPanelProps) {
  const { scope, inspect, initialUrl, onEvidence, checkPermission } = props;
  const { jobId, profileId, site, expiresAt } = scope;
  const [memory] = useState(() => inspectionSession(scope, props.sessionKey));
  const { locale } = useTranslation();
  const ja = locale === "ja";
  const [input, setInput] = useState(() => initialUrl === undefined ? scope.site + "/" :
    planInspection(scope, [initialUrl])[0]?.url ?? "");
  const [progress, setProgress] = useState("");
  const [history, setHistory] = useState<InspectionRecord[]>([]);
  const [selected, setSelected] = useState<InspectionRecord>();
  const [recent, setRecent] = useState<InspectionRecord[]>([]);
  const [storageFailed, setStorageFailed] = useState(false);
  const [jobFailed, setJobFailed] = useState(false);
  const [notice, setNotice] = useState("");
  const [days, setDays] = useState<1 | 7>(1);
  const [watch, setWatch] = useState<Watch>();
  const [clearPending, setClearPending] = useState(false);
  const [expired, setExpired] = useState(() => Date.now() >= expiresAt);
  const active = useRef<AbortController | null>(null);
  const lines = input.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const plan = planInspection(scope, lines);
  const invalid = !plan.length && invalidPage(scope, input.split(/\r?\n/));
  const busy = !!progress;

  useEffect(() => {
    try {
      const rows = inspectionHistory({ jobId, site, profileId, expiresAt });
      setHistory(rows);
      setSelected(rows[0]);
    } catch { setStorageFailed(true); }
    const unsubscribe = watchInspectionHistory(() => {
      // 設定で消した記録を、開いたままの点検画面や「前回との差」に残さない。
      setClearPending(false);
      try {
        const rows = inspectionHistory({ jobId, site, profileId, expiresAt });
        const kept = (r: InspectionRecord) => rows.find(row => row.url === r.url && recordTime(row) === recordTime(r));
        setHistory(rows);
        setSelected(current => (current && kept(current)) ?? rows[0]);
        setRecent(current => current.map(kept).filter((row): row is InspectionRecord => !!row));
        setStorageFailed(false);
      } catch {
        setHistory([]); setSelected(undefined); setRecent([]); setStorageFailed(true);
      }
    });
    const expire = () => { setExpired(true); setWatch(undefined); };
    const timer = window.setTimeout(expire, Math.max(0, expiresAt - Date.now()));
    return () => { unsubscribe(); window.clearTimeout(timer); active.current?.abort(); active.current = null; };
  }, [jobId, site, profileId, expiresAt]);

  async function run(urls: string[], cycle?: Watch) {
    if (active.current || Date.now() >= expiresAt) return;
    setClearPending(false);
    const controller = new AbortController();
    active.current = controller;
    setNotice("");
    setJobFailed(false);
    setProgress(ja ? "準備中" : "Preparing");
    try {
      const rows = await runInspection({ scope, urls, inspect, checkPermission, signal: controller.signal,
        onProgress: (index, total) => setProgress((ja ? "点検中 " : "Checking ") + index + " / " + total) });
      if (active.current !== controller) return;
      setRecent(rows);
      setSelected(rows[0]);
      try {
        saveInspections(rows);
        setHistory(inspectionHistory(scope));
        setStorageFailed(false);
      } catch {
        setStorageFailed(true);
        setHistory(old => [...rows, ...old].slice(0, 100));
      }
      try { onEvidence?.(jobEvidence(scope, rows)); } catch { setJobFailed(true); }
      const stopped = controller.signal.aborted || rows.length < urls.length;
      const allRead = !stopped && rows.every(hasPage);
      if (cycle) {
        if (allRead && cycle.remaining > 1 && Date.now() + cycle.days * day < expiresAt) {
          setWatch({ ...cycle, nextAt: Date.now() + cycle.days * day, remaining: cycle.remaining - 1 });
        } else {
          setWatch(undefined);
          setNotice(allRead ? (ja ? "定期点検が終了しました。" : "Scheduled checks ended.") :
            (ja ? "未確認のページがあり、定期点検を停止しました。" : "A page could not be checked. Schedule stopped."));
        }
      }
      if (stopped) setNotice(ja ? "点検を停止しました。残りは未確認です。" : "Stopped. Remaining pages were not checked.");
    } catch {
      setWatch(undefined);
      setNotice(ja ? "点検先と読み取り許可を確認してください。" : "Check the target and read permission.");
    } finally {
      if (active.current === controller) { active.current = null; setProgress(""); }
    }
  }

  // 画面を閉じたら終了。遅れた分を連続で取り戻さない。許可と対象は各回の取得側でも照合する。
  useEffect(() => {
    if (!watch || busy) return;
    const timer = window.setTimeout(() => {
      if (document.hidden) stop();
      else void run(watch.urls, watch);
    }, Math.max(0, watch.nextAt - Date.now()));
    return () => window.clearTimeout(timer);
  });

  useEffect(() => {
    if (!watch) return;
    const visibility = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  });

  function stop() {
    setWatch(undefined);
    active.current?.abort();
    setNotice(ja ? "停止しました。次回の自動実行はありません。" : "Stopped. No further checks are scheduled.");
  }

  return <section className="uci-inspection" aria-label={ja ? "サイト点検" : "Site inspection"}>
    <header className="uci-row">
      <ClipboardCheck size={18} aria-hidden />
      <h2>{ja ? "サイト点検" : "Site inspection"}</h2>
      <span className="uci-pill">{ja ? "読み取り専用" : "Read only"}</span>
    </header>
    <p className="uci-muted">{ja ? "ログイン前の一時区画で公開ページを開き、表示から手掛かりを探します。サイトに閲覧が伝わります。ボタンの操作やフォームの送信はしません。" :
      "Inspect the visible signs on public pages in a temporary signed-out profile. Sites receive page visits. No clicks or form submissions."}</p>
    <p className="uci-muted">{expired ? (ja ? "許可期限が切れました。点検先を選び直してください。" :
      "Permission expired. Review the site again.") : (ja ? "点検の許可期限（最長22日） " : "Permission ends (up to 22 days) ") + stamp(expiresAt, locale)}</p>
    <label className="uci-stack">
      <strong>{ja ? "点検する公開URL" : "Public URLs to check"}</strong>
      <span className="uci-muted">{scope.site} {ja ? "内で1行に1件、最大10件" : "· one URL per line, up to 10"}</span>
      <textarea rows={2} dir="ltr" value={input} maxLength={10300} disabled={busy || !!watch}
        autoComplete="off" spellCheck={false} onChange={e => setInput(e.target.value)} aria-invalid={!plan.length} />
    </label>
    {!plan.length && <p role="status">{invalid && (ja ? (invalid.index + 1) + "行目　" : "Line " + (invalid.index + 1) + " · ")}
      {invalid && invalid.reason === "count" ? (ja ? "最大10件です。" : "Limit of 10 URLs.") :
        invalid && invalid.reason === "site" ? (ja ? "別のサイトは比較先で選んでください。" : "Choose other sites under comparison.") :
        invalid && invalid.reason === "query" ? (ja ? "検索条件や # は含められません。" : "Remove queries and # fragments.") :
        invalid && invalid.reason === "format" ? (ja ? "URLの文字・長さ・形式を確認してください。" : "Check the URL characters, length and format.") :
        invalid && invalid.reason === "url" ? (ja ? "認証・手続き用などの保護対象のパスは使えません。" : "Protected paths, including sign-in and transaction pages, are unavailable.") :
        (ja ? "公開HTTPS URLを指定してください。" : "Enter a public HTTPS URL.")}</p>}
    <div className="uci-row">
      {!watch && !busy && <button type="button" className="uci-main" disabled={!plan.length || expired}
        onClick={() => void run(plan.map(p => p.url))}>
        {ja ? "点検を始める" : "Start inspection"}{plan.length > 0 && " (" + plan.length + ")"}
      </button>}
      {(busy || watch) && <button type="button" onClick={stop}><Square size={12} aria-hidden />
        {ja ? "停止する" : "Stop"}</button>}
      <span role="status">{progress || notice}</span>
    </div>
    {watch ? <div className="uci-box">
      <strong>{ja ? "定期点検中" : "Scheduled checks"}</strong>
      <p>{ja ? "上の" + watch.urls.length + "件を" + watch.days + "日ごとにあと" + watch.remaining + "回" :
        watch.urls.length + " URLs · every " + watch.days + " day(s) · " + watch.remaining + " left"}</p>
      <p>{ja ? "次回 " : "Next "}{stamp(watch.nextAt, locale)}</p>
      <p>{ja ? "画面の非表示・終了、仕事の切替、同じタブでのAIの操作、期限切れ、取得失敗でも停止します。" : "Hiding or closing this view, a job change, an AI action on this tab, expiry or a failed check stops the schedule."}</p>
    </div> : !busy && <details>
      <summary><CalendarClock size={14} aria-hidden /> {ja ? "定期点検を設定" : "Schedule checks"}</summary>
      <p>{ja ? "この画面を表示中、上のURLだけを次の間隔で最大3回読みます。初回は指定日数後です。解析・広告の集計や通知送信は行いません。停止ボタン、画面の非表示・終了、仕事の切替、同じタブでのAIの操作、期限切れ、取得失敗で終了します。" :
        "Check only the URLs above up to three times while this panel is visible, starting after one interval. No analytics, ad reports or notifications. Stop, hiding or closing this view, a job change, an AI action on this tab, expiry or a failed read ends the schedule."}</p>
      <div className="uci-row">
        <select aria-label={ja ? "点検間隔" : "Interval"} value={days} onChange={e => setDays(e.target.value === "7" ? 7 : 1)}>
          <option value="1">{ja ? "1日ごと" : "Daily"}</option><option value="7">{ja ? "7日ごと" : "Weekly"}</option>
        </select>
        <button type="button" disabled={!plan.length || expired || Date.now() + days * day * 3 >= expiresAt} onClick={() => {
          setNotice("");
          setWatch({ urls: plan.map(p => p.url), days, remaining: 3, nextAt: Date.now() + days * day });
        }}>{ja ? "この範囲で3回を許可" : "Allow 3 checks"}</button>
      </div>
      {Date.now() + days * day * 3 >= expiresAt && <p>{ja ? "この間隔では許可期限内に3回実行できません。" :
        "Three checks at this interval do not fit before permission expires."}</p>}
    </details>}
    {storageFailed && <p role="alert">{ja ? "端末の履歴を読み書きできません。" : "Local history is unavailable."}</p>}
    {jobFailed && <p role="alert">{ja ? "仕事へ記録できませんでした。" : "Could not record evidence for this job."}</p>}
    {recent.length > 1 && <div className="uci-stack">
      {recent.map((r, i) => <button key={r.url} type="button"
        aria-pressed={r.url === selected?.url && recordTime(r) === recordTime(selected)}
        onClick={() => setSelected(r)}>{i + 1}. {new URL(r.url).pathname} · {hasPage(r) ? (ja ? "取得済み" : "Checked") : (ja ? "未確認" : "Unchecked")}</button>)}
    </div>}
    {history.length > 0 && <label className="uci-stack">
      {ja ? "この仕事の点検履歴" : "History for this job"}
      <select value={history.findIndex(r => selected && recordTime(r) === recordTime(selected) && r.url === selected.url)}
        onChange={event => setSelected(history[Number(event.target.value)])}>
        {history.map((row, index) => <option key={index} value={index}>{stamp(recordTime(row), locale)} · {new URL(row.url).pathname}
          {hasPage(row) ? "" : ja ? "（未確認）" : " (Unchecked)"}</option>)}
      </select>
    </label>}
    {selected && !busy && <InspectionReport key={selected.url + ":" + recordTime(selected)} {...props}
      record={selected} history={history} language={locale} memory={memory} />}
    <small className="uci-muted">{ja ? "公開URL・取得時刻・点検結果などを端末に保存します。同じ仕事・区画の各ページ10回、全体で100件までです。以前の仕事の分は設定の「サイト点検の履歴」で確認・削除できます。" :
      "Public URLs, timestamps and results stay on this device. Up to 10 checks per page in each job and profile, and 100 overall. To review or delete checks from earlier jobs, open Site inspection history in Settings."}</small>
    {history.length > 0 && !busy && !watch && (clearPending ? <div className="uci-box">
      <p>{ja ? "この仕事の全サイト・全区画の点検履歴を消しますか？ タブの操作記録は残ります。" :
        "Clear inspection history for every site and profile in this job? Tab activity will remain."}</p>
      <div className="uci-row">
        <button type="button" onClick={() => setClearPending(false)}>{ja ? "戻る" : "Cancel"}</button>
        <button type="button" onClick={() => {
          try {
            clearJobHistory(scope, clearPending);
            setHistory([]); setRecent([]); setSelected(undefined); setClearPending(false);
            setNotice(ja ? "この仕事の点検履歴を消しました。" : "Inspection history for this job cleared.");
          } catch { setStorageFailed(true); }
        }}>{ja ? "確認して消す" : "Confirm removal"}</button>
      </div>
    </div> : <button type="button" onClick={() => setClearPending(true)}>{ja ? "この仕事の点検履歴を消す" : "Clear inspection history for this job"}</button>)}
  </section>;
}
