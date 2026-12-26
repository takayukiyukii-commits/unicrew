"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  campaignDraft, compareMarket, landingSuggestions, signalName,
  type CampaignBrief, type Channel, type MetricReport,
} from "@/lib/marketing-research";
import {
  diagnose, hasPage, jobEvidence, planInspection, runInspection, saveInspections, validScope,
  type Language, type Observation,
} from "@/lib/site-inspection";
import type { SiteInspectionPanelProps } from "./SiteInspectionPanel";
import { Metrics } from "./Metrics";
import { stamp } from "./text";
import type { ResearchSession } from "./session";

type ResearchProps = SiteInspectionPanelProps & { record: Observation; language: Language; memory: ResearchSession };

export function Research(props: ResearchProps) {
  const { scope, comparisonScopes } = props;
  const allowed = (comparisonScopes ?? []).filter(target => validScope(target) &&
    target.jobId === scope.jobId && target.profileId === scope.profileId && target.site !== scope.site);
  return <ResearchBody key={JSON.stringify([allowed.map(a => a.site), !!props.readMetrics])}
    {...props} comparisonScopes={allowed} />;
}

function ResearchBody({ scope, record, inspect, checkPermission, comparisonScopes = [], language, readMetrics, googleReader, onEvidence, memory, sessionKey }: ResearchProps) {
  const ja = language === "ja";
  const [competitors, setCompetitors] = useState<Observation[]>(memory.competitors ?? []);
  const [address, setAddress] = useState(comparisonScopes[0]?.site ?? "");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [channel, setChannel] = useState<Channel>(memory.channel ?? "landing");
  const [report, setReport] = useState<MetricReport | undefined>(memory.report);
  const [brief, setBrief] = useState<CampaignBrief>(memory.brief ?? {});
  const [draft, setDraft] = useState(memory.draft ?? "");
  const [confirm, setConfirm] = useState(false);
  useLayoutEffect(() => {
    Object.assign(memory, { competitors, channel, brief, draft, report: report?.source === "manual" ? report : undefined });
  }, [memory, competitors, channel, brief, draft, report]);
  function createDraft() {
    setDraft(campaignDraft(record, market, channel, language, report, brief));
    memory.draftPage = record.url;
    memory.draftedAt = record.observedAt;
    setConfirm(false);
  }
  const target = comparisonScopes.find(candidate => planInspection(candidate, [address]).length === 1);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => { controller.current?.abort(); controller.current = null; }, []);

  async function compare() {
    if (!target || controller.current) return;
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
    setMessage("");
    try {
      const rows = await runInspection({ scope: target, urls: [address], inspect, checkPermission, signal: current.signal });
      if (controller.current !== current) return;
      const [row] = rows;
      if (row && hasPage(row)) setCompetitors(old => [row, ...old.filter(r => r.site !== row.site)].slice(0, 4));
      else setMessage(diagnose(row && !row.ok ? row.reason : "unavailable", language));
      try { saveInspections(rows); onEvidence?.(jobEvidence(target, rows)); }
      catch { setMessage(ja ? "履歴または仕事に記録できませんでした。" : "Could not save history or job evidence."); }
    } catch {
      setMessage(diagnose("scope", language));
    } finally {
      if (controller.current === current) { controller.current = null; setBusy(false); }
    }
  }

  const market = compareMarket(record, competitors, comparisonScopes);
  const ideas = landingSuggestions(record, market, language);
  const channels = ja ? { landing: "LPの見出し", post: "投稿", ad: "広告" } :
    { landing: "Landing page", post: "Post", ad: "Ad" };
  const found = ja ? "検出" : "Found";
  const absent = ja ? "見当たらず" : "Not found";
  const unchecked = ja ? "未確認" : "Unknown";

  return <>
    <h3>{ja ? "公開ページと市場の比較" : "Public page comparison"}</h3>
    <p className="uci-muted">{ja ? "選んだ公開ページの表示を比較します。市場全体の傾向や競合の実績は未確認です。" :
      "Compare the selected public pages. Market-wide trends and competitor results are unknown."}</p>
    {comparisonScopes.length > 0 ? <>
      <label className="uci-stack">{ja ? "許可済みの比較先" : "Approved comparison site"}
        <select disabled={busy} value={target?.site ?? ""} onChange={event => setAddress(event.target.value + "/")}>
          <option value="" disabled>{ja ? "選んでください" : "Choose a site"}</option>
          {comparisonScopes.map(item => <option key={item.site} value={item.site}>{item.site}</option>)}
        </select>
      </label>
      <input value={address} spellCheck={false} autoComplete="off" dir="ltr" disabled={busy}
        aria-label={ja ? "比較する公開URL" : "Public URL to compare"} onChange={e => setAddress(e.target.value)} />
      {busy ? <button type="button" onClick={() => controller.current?.abort()}>{ja ? "比較を停止" : "Stop comparison"}</button> :
        <button type="button" disabled={!target} onClick={() => void compare()}>{ja ? "1ページを読み比較に追加" : "Read and compare one page"}</button>}
      {message && <p role="status">{message}</p>}
    </> : <p>{ja ? "この仕事と区画で許可された比較先はありません。" : "No comparison site is approved for this job and profile."}</p>}
    <div className="uci-grid-wrap">
      <table>
        <thead><tr><th>{ja ? "確認項目" : "Signal"}</th><th>{ja ? "点検先" : "Target"}</th>
          {market.competitors.map((page, i) => <th key={page.url}>{ja ? "比較" : "Site "}{i + 1}</th>)}
        </tr></thead>
        <tbody>{market.summary.map(row => <tr key={row.signal}>
          <th scope="row">{signalName(row.signal, language)}</th>
          {[market.own, ...market.competitors].map(page => <td key={page.url}>
            {page.signals[row.signal] === undefined ? unchecked : page.signals[row.signal] ? found : absent}
          </td>)}
        </tr>)}</tbody>
      </table>
    </div>
    {market.competitors.map((page, index) => <p className="uci-muted" key={page.url}>
      {ja ? "比較" : "Site "}{index + 1} · {page.url} · {stamp(page.observedAt, language)}
    </p>)}
    <Metrics scope={scope} language={language} readMetrics={readMetrics} googleReader={googleReader}
      report={report} update={setReport} memory={memory} />
    <h3>{ja ? "ランディングページの改善案" : "Landing page ideas"}</h3>
    <ol>{ideas.map(idea => <li key={idea}>{idea}</li>)}</ol>
    <details>
      <summary>{ja ? "下書きに使う情報を入力（任意）" : "Add details for the draft (optional)"}</summary>
      <p>{ja ? "公開してよいと確認した内容だけを入力してください。空欄は仮の記載になります。" :
        "Enter only details approved for publication. Blank fields use placeholders."}</p>
      {(["product", "audience", "task"] as const).map((key, i) => <label key={key} className="uci-stack">
        {(ja ? ["商品名", "対象の人", "実際にできること（例　請求書の整理）"] : ["Product", "Audience", "Verified task"])[i]}
        <input maxLength={80} autoComplete="off" spellCheck={false} value={brief[key] ?? ""}
          onChange={event => setBrief({ ...brief, [key]: event.target.value })} />
      </label>)}
    </details>
    <div className="uci-row">
      <select aria-label={ja ? "下書きの種類" : "Draft type"} value={channel}
        onChange={e => setChannel(e.target.value as Channel)}>
        {Object.entries(channels).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
      </select>
      <button type="button" className="uci-main" onClick={() => draft ? setConfirm(true) : createDraft()}>
        {draft ? (ja ? "下書きを作り直す" : "Replace draft") : (ja ? "下書きを作る" : "Create draft")}
      </button>
    </div>
    {confirm && <div className="uci-box">
      <p>{ja ? "編集内容を含め今の下書きを置き換えますか？" : "Replace the draft and your edits?"}</p>
      <div className="uci-row">
        <button type="button" onClick={() => setConfirm(false)}>{ja ? "残す" : "Keep draft"}</button>
        <button type="button" onClick={createDraft}>{ja ? "置き換える" : "Replace"}</button>
      </div>
    </div>}
    {draft && memory.draftedAt && <p className="uci-muted">{ja ? "下書きの元の点検 " : "Draft based on "}
      {memory.draftPage} · {stamp(memory.draftedAt, language)}</p>}
    {memory.draftedAt && <textarea rows={10} spellCheck={false} aria-label={ja ? "施策の下書き" : "Campaign draft"}
      value={draft} onChange={e => { setDraft(e.target.value); setConfirm(false); }} />}
    <p className="uci-muted">{sessionKey ?
      (ja ? "比較・手入力・下書きは同じ仕事のブラウザタブ内で保持します。再点検や表示の切替では残りますが、タブを閉じると消え、再起動後も戻りません。閉じる前に必要な文を控えてください。" :
        "Comparison, manual values and drafts stay in this job’s browser tab across checks and view changes. Copy needed edits before closing the tab or restarting.") :
      (ja ? "再点検中も比較・手入力・下書きは残ります。点検を閉じる前に必要な文を控えてください。閉じたり再起動すると消えます。" :
        "Comparisons, manual values and drafts survive checks. Copy needed edits before closing this panel or restarting.")}</p>
    <p>{ja ? "投稿・出稿・支払いは行いません。実行には個別の承認が必要です。" :
      "Nothing is posted, placed or paid for. Each action requires separate approval."}</p>
  </>;
}
