"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  clickRate, fields, manualReport, providers, readApprovedMetrics, type Metric, type MetricFailure,
  type MetricReport, type Provider, type ReadMetrics,
} from "@/lib/marketing-research";
import type { InspectionScope, Language } from "@/lib/site-inspection";
import type { GoogleReader } from "@/lib/browser-workspace/google-totals";
import { stamp } from "./text";
import type { ResearchSession } from "./session";

const names = { ga4: "GA4", "google-ads": "Google Ads", "meta-ads": "Meta Ads" };
const labels: Record<Metric, [string, string]> = {
  sessions: ["セッション", "Sessions"], keyEvents: ["キーイベント", "Key events"],
  impressions: ["表示回数", "Impressions"], clicks: ["クリック", "Clicks"],
  conversions: ["コンバージョン", "Conversions"], purchases: ["購入", "Purchases"],
};
const reasons: Record<MetricFailure, [string, string]> = {
  disconnected: ["未接続です。本人が接続を許可した集計だけを読み取れます。", "Not connected. Only approved connections can be read."],
  permission: ["仕事・区画・対象の許可を確認してください。", "Check the job, profile and account permission."],
  expired: ["許可の期限が切れています。", "Permission expired."],
  cost: ["追加費用の有無が確認できないため読み取れません。", "Additional fees have not been ruled out."],
  timeZone: ["対象の時間帯または集計期間を確認できません。", "The reporting time zone or dates could not be verified."],
  quota: ["取得上限に達しました。自動では再試行しません。", "Reporting limit reached. There is no automatic retry."],
  cancelled: ["読み取りを停止しました。", "Reading stopped."],
  timeout: ["集計が時間内に届きませんでした。", "The report timed out."],
  unavailable: ["集計を確認できませんでした。", "No verified totals were available."],
};

type MetricProps = {
  scope: InspectionScope;
  language: Language;
  readMetrics?: ReadMetrics;
  googleReader?: GoogleReader;
  report?: MetricReport;
  update: (report?: MetricReport) => void;
  memory: ResearchSession;
};

export function Metrics({ scope, language, readMetrics, googleReader, report, update, memory }: MetricProps) {
  const ja = language === "ja";
  const index = ja ? 0 : 1;
  const [provider, setProvider] = useState<Provider>(memory.provider ?? "ga4");
  const [days, setDays] = useState<7 | 28>(7);
  const [target, setTarget] = useState("");
  const [targetZone, setTargetZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [approved, setApproved] = useState(false);
  const google = !readMetrics && googleReader && provider !== "meta-ads" ? googleReader : undefined;
  const id = provider === "google-ads" && /^\d{3}-\d{3}-\d{4}$/.test(target) ? target.replaceAll("-", "") : target;
  const validTarget = (provider === "ga4" ? /^[1-9]\d{0,19}$/ : /^\d{10}$/).test(id) &&
    !!targetZone.trim() && approved;
  const [forms, setForms] = useState<NonNullable<ResearchSession["manual"]>>(memory.manual ?? {});
  const [invalid, setInvalid] = useState(false);
  const form = forms[provider] ?? { zone: "", period: { startDate: "", endDate: "" }, values: {} };
  const { zone, period, values } = form;
  const [problem, setProblem] = useState<MetricFailure>();
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => { controller.current?.abort(); controller.current = null; }, []);
  useLayoutEffect(() => { Object.assign(memory, { provider, manual: forms }); }, [provider, forms, memory]);

  function reset() { setProblem(undefined); update(); setInvalid(false); }
  function change(next: typeof form) {
    setForms({ ...forms, [provider]: next });
    reset();
  }
  async function read() {
    if (controller.current) return;
    const reader = readMetrics ?? (google && validTarget && provider !== "meta-ads" ?
      google({ provider, resourceId: id, timeZone: targetZone.trim(), noAdditionalCharge: approved }) : undefined);
    if (!reader) return;
    setApproved(false);
    reset();
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
    const result = await readApprovedMetrics({ ...scope, days, provider, readOnly: true }, reader, current.signal,
      google ? scope.expiresAt : undefined);
    if (controller.current !== current) return;
    controller.current = null;
    setBusy(false);
    if (result.ok) update(result);
    else setProblem(result.reason);
  }

  const rate = report && clickRate(report);
  return <details>
    <summary>{ja ? "本人の解析・広告の集計" : "Your analytics and ad totals"} · {readMetrics ?
      (ja ? "読み取り専用" : "Read only") : google ? (ja ? "PCの接続を使う" : "Use this PC") :
        (ja ? "未接続" : "Not connected")}</summary>
    <p className="uci-muted">{ja ? "プロパティまたは広告アカウント全体の集計です。接続先の時間帯で当日を除きます。このページ単独の実績・広告費・費用対効果は未取得です。" :
      "Totals cover the property or ad account, excluding today in its time zone. Page-specific results, spend and return on spend are unavailable."}</p>
    <div className="uci-row">
      <select value={provider} disabled={busy} aria-label={ja ? "情報源" : "Source"}
        onChange={e => { reset(); setTarget(""); setApproved(false); setProvider(e.target.value as Provider); }}>
        {providers.map(key => <option key={key} value={key}>{names[key]}</option>)}
      </select>
      {(google || readMetrics) && <select value={days} disabled={busy} aria-label={ja ? "集計期間" : "Period"}
        onChange={e => { reset(); setApproved(false); setDays(e.target.value === "7" ? 7 : 28); }}>
        {[7, 28].map(n => <option key={n} value={n}>{n}{ja ? "日間" : " days"}</option>)}
      </select>}
    </div>
    {google && <div className="uci-stack">
      <p className="uci-muted">{ja ? "事前にこのPCで " : "On this PC, run "}
        <code>{provider === "ga4" ? "pipx install analytics-mcp" : "pipx install google-ads-mcp"}</code>
        {ja ? " で標準の場所に導入します。pipx run の一時実行は対象外です。Google の認証は別途行ってください。" :
          " to install in the default location. A temporary pipx run does not work here. Sign in to Google separately."}</p>
      <details>
        <summary>{ja ? "Google の認証と利用枠について" : "Google sign-in and quota"}</summary>
        <p>{ja ? "新たな ADC ログインは以前の設定を上書きします。両方を使う場合は analytics.readonly、adwords、cloud-platform の3つを1回の認証で指定します。必要に応じて gcloud auth application-default set-quota-project で利用枠の対象を指定します。詳しくは README の集計手順をご覧ください。" :
          "Signing in to ADC again replaces the previous configuration. If you use both tools, request analytics.readonly, adwords and cloud-platform in one sign-in. Use gcloud auth application-default set-quota-project if needed. See the setup instructions in the README."}</p>
      </details>
      <p className="uci-muted">{ja ? "確認は90秒以内、取得はその後30秒以内です。時間切れのときは対象を確認してから再度お試しください。" :
        "You have 90 seconds to confirm, then 30 seconds for the report. If time runs out, check the account before trying again."}</p>
      <label className="uci-row">{provider === "ga4" ? (ja ? "GA4 プロパティID" : "GA4 property ID") :
        (ja ? "Google 広告の顧客ID" : "Google Ads customer ID")}
        <input autoComplete="off" inputMode="numeric" disabled={busy} maxLength={20} value={target}
          onChange={e => { reset(); setApproved(false); setTarget(e.target.value.trim()); }} />
      </label>
      <label className="uci-row">{ja ? "対象の時間帯" : "Account time zone"}
        <input autoComplete="off" placeholder="Asia/Tokyo" maxLength={64} disabled={busy} value={targetZone}
          onChange={e => { reset(); setApproved(false); setTargetZone(e.target.value); }} />
      </label>
      <label className="uci-approval"><input type="checkbox" checked={approved} disabled={busy}
        onChange={e => setApproved(e.target.checked)} />
        <span>{ja ? "対象の閲覧許可と追加料金がかからないことを確認しました" :
          "I have read access and confirmed there is no additional charge."}</span></label>
    </div>}
    {(google || readMetrics) && (busy ? <button type="button" onClick={() => controller.current?.abort()}>{ja ? "取得を停止" : "Stop reading"}</button> :
      <button type="button" disabled={!!google && !validTarget} onClick={() => void read()}>
        {ja ? "許可済みの集計を1回読む" : "Read approved totals once"}</button>)}
    {!google && !readMetrics && <p>{provider === "meta-ads" ?
      (ja ? "Meta 広告は自動取得に対応していません。確認済みの集計を手入力できます。" :
        "Meta Ads requires manual entry of verified totals.") : reasons.disconnected[index]}</p>}
    <details>
      <summary>{ja ? "確認済みの数値を手入力する" : "Enter verified numbers manually"}</summary>
      <p>{ja ? "元の集計の開始日・終了日・時間帯を入力してください。不明な数値は空欄にします。" :
        "Enter the dates and time zone of the original report. Leave unknown values blank."}</p>
      {(["startDate", "endDate"] as const).map(key => <label key={key} className="uci-row">
        {key === "startDate" ? (ja ? "開始日" : "Start date") : (ja ? "終了日" : "End date")}
        <input type="date" disabled={busy} value={period[key]}
          onChange={e => change({ ...form, period: { ...period, [key]: e.target.value } })} />
      </label>)}
      <label className="uci-row">{ja ? "集計の時間帯" : "Report time zone"}
        <input autoComplete="off" placeholder="Asia/Tokyo" maxLength={64} disabled={busy}
          value={zone} onChange={e => change({ ...form, zone: e.target.value })} />
      </label>
      {fields[provider].map(field => <label key={field} className="uci-row">{labels[field][index]}
        <input inputMode="decimal" autoComplete="off" maxLength={20} disabled={busy} value={values[field] ?? ""}
          onChange={e => change({ ...form, values: { ...values, [field]: e.target.value } })} />
      </label>)}
      <button type="button" disabled={busy} onClick={() => {
        const result = manualReport(provider, period, zone.trim(), values);
        update(result);
        setProblem(undefined);
        setInvalid(!result);
      }}>{ja ? "手入力を反映" : "Use manual totals"}</button>
      {invalid && <p role="alert">{ja ? "昨日までの期間、時間帯（例　Asia/Tokyo）、0以上の数値を確認してください。全角数字と3桁区切りも使えます。" :
        "Check dates through yesterday, the time zone (e.g. Asia/Tokyo) and nonnegative totals. Use commas only for thousands."}</p>}
    </details>
    {problem && <p role="status">{google && problem === "disconnected" ?
      (ja ? "公式ツールの標準配置を確認できません。手入力も利用できます。" :
        "The local tool was not found in its default location. Manual entry is available.") : reasons[problem][index]}</p>}
    {report && <div className="uci-box">
      <strong>{names[report.provider]} · {report.source === "manual" ? (ja ? "手入力" : "Manual") :
        (ja ? "接続先で取得" : "Connected source")}</strong>
      <p>{report.period.startDate} – {report.period.endDate} ({report.timeZone})</p>
      <p>{report.source === "manual" ? (ja ? "入力 " : "Entered ") : (ja ? "取得 " : "Observed ")}{stamp(report.observedAt, language)}</p>
      {fields[report.provider].map(field => <p key={field}>{labels[field][index]}　{report.totals[field] ?? (ja ? "未確認" : "Unknown")}</p>)}
      {report.provider !== "ga4" && <p>{ja ? "クリック率" : "Click-through rate"}　{rate === undefined ?
        (ja ? "未確認" : "Unknown") : rate + "%"}</p>}
      {report.totals.clicks !== undefined && report.totals.impressions !== undefined &&
        report.totals.clicks > report.totals.impressions && <p role="alert">{ja ?
          "クリック数が表示回数を上回っています。集計の対象と指標の定義を確認してください。" :
          "Clicks exceed impressions. Check the reporting scope and metric definitions."}</p>}
    </div>}
  </details>;
}
