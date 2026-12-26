"use client";

import { useState } from "react";
import {
  diagnose, findings, findingText, hasPage, indicatorName, inspectionDiff, previousInspection, recordTime,
  type Finding, type InspectionRecord, type Language,
} from "@/lib/site-inspection";
import { Research } from "./Research";
import type { SiteInspectionPanelProps } from "./SiteInspectionPanel";
import { stamp } from "./text";
import type { ResearchSession } from "./session";

type ReportProps = SiteInspectionPanelProps & {
  record: InspectionRecord;
  history: InspectionRecord[];
  language: Language;
  memory: ResearchSession;
};

export function InspectionReport(props: ReportProps) {
  const { record, history, language } = props;
  const [view, setView] = useState<"result" | "diff" | "research">("result");
  const ja = language === "ja";
  const checked = hasPage(record);
  const codes = findings(record);
  const earlier = previousInspection(record, history);
  const diff = inspectionDiff(earlier, record);
  const network = record.ok ? record.network : undefined;
  const messages = record.ok ? record.console : undefined;
  const unknown = ja ? "未確認" : "Not checked";
  const levels = ja ? { error: "優先", warning: "要確認", note: "参考" } :
    { error: "Priority", warning: "Check", note: "Note" };
  const list = (caption: string, entries: Finding[]) => <div className="uci-stack">
    <strong>{caption} · {entries.length}</strong>
    {entries.map(code => <p key={code}>{findingText(code, language).title}</p>)}
  </div>;

  return <article className="uci-stack">
    <div className="uci-box">
      <h3>{checked ? (ja ? "見つかった項目 " + codes.length + "件" : codes.length + " findings") : unknown}</h3>
      <p dir="ltr">{record.url}</p>
      <p className="uci-muted">{record.ok ? (ja ? "取得 " : "Observed ") : (ja ? "試行 " : "Attempted ")}
        {stamp(recordTime(record), language)}</p>
      {!record.ok && <p role="status">{diagnose(record.reason, language)}</p>}
      {record.ok && !checked && <p>{ja ? "HTTPエラーのため、ページ内容は確認できません。" :
        "The HTTP error prevented content checks."}</p>}
    </div>
    <div className="uci-row" role="group" aria-label={ja ? "点検の見方" : "Report views"}>
      <button type="button" aria-pressed={view === "result"} onClick={() => setView("result")}>{ja ? "結果" : "Results"}</button>
      <button type="button" aria-pressed={view === "diff"} onClick={() => setView("diff")}>{ja ? "前回との差" : "Changes"}</button>
      <button type="button" aria-pressed={view === "research"} disabled={!checked}
        onClick={() => setView("research")}>{ja ? "改善案と下書き" : "Ideas and drafts"}</button>
    </div>
    {view === "result" && <>
      <div className="uci-diagnostics">
        <p>HTTP　{record.ok ? record.status ?? unknown : unknown}</p>
        <p>{ja ? "コンソール" : "Console"}　{messages ?
          (ja ? "エラー " + messages.errors + " / 警告 " + messages.warnings :
            messages.errors + " errors / " + messages.warnings + " warnings") : unknown}</p>
        <p>{ja ? "通信" : "Network"}　{network ? (ja ? "全" + network.requests + "件 / 応答なし " + network.failed :
          network.requests + " requests / no response " + network.failed) +
          " / 4xx " + network.clientErrors + " / 5xx " + network.serverErrors : unknown}</p>
        {checked && <p>{ja ? "確認した表示幅 " : "Viewport "}{record.facts.width}px ·
          {ja ? " 大見出し " : " Headings "}{record.facts.headings} ·
          {ja ? " 行動案内 " : " Actions "}{record.facts.callsToAction}</p>}
      </div>
      {checked && record.facts.truncated && <p role="status">{ja ? "ページが長いため一部だけを点検しました。" :
        "Only part of this long page was checked."}</p>}
      {codes.map(code => {
        const text = findingText(code, language);
        return <details key={code}>
          <summary><span className="uci-level" data-level={text.severity}>{levels[text.severity]}</span> {text.title}</summary>
          <p>{text.suggestion}</p>
        </details>;
      })}
      <p className="uci-muted">{ja ? "現在の表示から分かる範囲です。別の画面幅、リンク先、計測の成否、法令への適合は未確認です。" :
        "Based on the current view. Other widths, link destinations, measurement delivery and legal compliance were not verified."}</p>
    </>}
    {view === "diff" && (diff ? <>
      <p className="uci-muted">{ja ? "比較元 " : "Compared with "}{stamp(diff.previousAt, language)}</p>
      {diff.changes.map(item => <p key={item.key}>{indicatorName(item.key, language)}　{item.from} → {item.to}</p>)}
      {list(ja ? "今回見つかった項目" : "New findings", diff.added)}
      {list(ja ? "今回見つからなかった項目" : "No longer detected", diff.cleared)}
      {list(ja ? "前回もあった項目" : "Ongoing", diff.ongoing)}
      {diff.unknown.length > 0 && list(ja ? "条件が違うため未確認" : "Not comparable", diff.unknown)}
    </> : <p>{checked ? (ja ? "同じ仕事・区画でこのページをもう一度点検すると、変化が分かります。" :
      "Check this URL again in the same job and profile to see changes.") :
      (ja ? "今回の結果が未確認のため比較できません。" : "This check cannot be compared.")}</p>)}
    {view === "research" && checked && <Research {...props} record={record} />}
  </article>;
}
