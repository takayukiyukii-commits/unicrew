"use client";

import { useEffect, useState } from "react";
import { SettingGroup, SettingTile } from "@/components/SettingsLayout";
import { useTranslation } from "@/lib/i18n";
import { recordTime, savedInspectionHistory, watchInspectionHistory } from "@/lib/site-inspection/history";
import { diagnose, findings, findingText, hasPage, indicatorName, type Language } from "@/lib/site-inspection/report";
import type { InspectionRecord } from "@/lib/site-inspection/types";
import { stamp } from "./text";
import "./panel.css";

type Target = "all" | number;

// 過去の記録を読むだけの画面。サイトを再訪する操作や、仕事・AIに渡す操作を持たない。
function SavedCheck({ row, language }: { row: InspectionRecord; language: Language }) {
  const ja = language === "ja";
  const checked = hasPage(row);
  const codes = findings(row);
  return <>
    <p dir="ltr">{row.url}</p>
    <p>{stamp(recordTime(row), language)} · {checked
      ? (ja ? "取得済み・指摘 " + codes.length + "件" : "Checked · " + codes.length + " findings")
      : (ja ? "未確認" : "Unchecked")}</p>
    <details>
      <summary><SettingTile item="inspectionHistory" />{ja ? "保存した結果" : "Saved result"}</summary>
      <p>{ja ? "仕事 " : "Job "}{row.jobId} · {ja ? "区画 " : "Profile "}{row.profileId}</p>
      <p>{ja ? "点検の許可期限 " : "Permission end "}{stamp(row.expiresAt, language)}</p>
      {!row.ok && <p>{diagnose(row.reason, language)}</p>}
      {row.ok && row.status !== undefined && <p>HTTP {row.status}</p>}
      {checked && <p>{indicatorName("headings", language)} {row.facts.headings} ·
        {" "}{indicatorName("brokenImages", language)} {row.facts.brokenImages} ·
        {" "}{indicatorName("errors", language)} {row.console?.errors ?? (ja ? "未確認" : "Not checked")}</p>}
      {codes.length > 0 && <ol>{codes.map(code => <li key={code}>{findingText(code, language).title}</li>)}</ol>}
    </details>
  </>;
}

export function InspectionHistorySettings() {
  const { t, locale } = useTranslation();
  const ja = locale === "ja";
  const [saved, setSaved] = useState<ReturnType<typeof savedInspectionHistory>>();
  const [pending, setPending] = useState<Target>();
  const [error, setError] = useState<"read" | "write" | "changed">();
  const [removed, setRemoved] = useState(false);
  const open = !!saved;
  function read() {
    setPending(undefined);
    setRemoved(false);
    try {
      setSaved(savedInspectionHistory());
      setError(undefined);
    } catch {
      setSaved(undefined);
      setError("read");
    }
  }
  useEffect(() => {
    if (open) return watchInspectionHistory(read);
  }, [open]);

  function remove(target: Target) {
    if (!saved || pending !== target) return;
    try {
      saved.remove(target, pending === target);
      // 同じ画面への削除通知で一覧も更新される。
      setRemoved(true);
    } catch (e) {
      read();
      setError(e instanceof Error && e.message === "INSPECTION_HISTORY_CHANGED" ? "changed" : "write");
    }
  }

  function action(target: Target) {
    const all = target === "all";
    if (pending !== target) return <button type="button" disabled={pending !== undefined}
      onClick={() => { setPending(target); setRemoved(false); }}>
      {all ? (ja ? "すべて消す" : "Delete all") : (ja ? "この1件を消す" : "Delete this check")}
    </button>;
    return <div className="uci-stack">
      <p role="alert">{all
        ? (ja ? "この端末に保存した全仕事の点検履歴をすべて消しますか？" : "Delete saved inspections for every job on this device?")
        : (ja ? "この1件の点検履歴を消しますか？" : "Delete this saved check?")}
        {ja ? " 元に戻せません。タブの操作記録・会話・設定は残ります。" :
          " This cannot be undone. Tab activity, conversations and settings will remain."}</p>
      <div className="uci-row">
        <button type="button" onClick={() => setPending(undefined)}>{ja ? "戻る" : "Cancel"}</button>
        <button type="button" onClick={() => remove(target)}>{ja ? "確認して消す" : "Confirm deletion"}</button>
      </div>
    </div>;
  }

  return <SettingGroup item="inspectionHistory" className="uci-inspection uci-archive"
    heading={<h3>{t("settingsItem.inspectionHistory")}</h3>}>
    <div className="uci-row">
      <button type="button" data-testid="setting-inspectionHistory" aria-expanded={open}
        onClick={() => { if (open) { setSaved(undefined); setPending(undefined); setError(undefined); setRemoved(false); } else read(); }}>
        {open ? (ja ? "一覧を閉じる" : "Close history") : (ja ? "履歴を見る" : "View history")}
      </button>
    </div>
    <p className="uci-muted">{ja ? "Windows 版でこの端末に保存した点検結果です。再起動前の分も含みます。別の仕事との比較には使いません。" :
      "Checks saved on this device by the Windows app, including earlier sessions. Checks are not compared across jobs."}</p>
    {error && <p role="alert">{error === "changed" ? (ja ? "履歴が変わりました。消す内容をもう一度確認してください。" :
      "History changed. Review the entries before deleting.") : error === "write" ?
      (ja ? "履歴を消せませんでした。" : "Could not delete history.") :
      (ja ? "端末の履歴を読み込めませんでした。" : "Could not read local history.")}</p>}
    {removed && !error && <p role="status">{ja ? "点検履歴を消しました。" : "Deleted the selected history."}</p>}
    {saved && <>
      {saved.unreadable ? <p role="alert">{ja ? "保存形式を読み取れません。内容は表示できませんが、点検履歴だけをすべて消せます。" :
        "The saved data cannot be displayed. You can still delete all inspection history."}</p>
        : <p>{ja ? "保存した点検 " + saved.rows.length + "件" : "Saved checks · " + saved.rows.length}</p>}
      {(saved.unreadable || saved.rows.length > 0) && <div>{action("all")}</div>}
      {saved.rows.length > 0 && <div className="uci-stack uci-saved-list">
        {saved.rows.map((row, index) => <article className="uci-box" key={row ?
          JSON.stringify([row.jobId, row.profileId, row.url, recordTime(row), index]) : index}>
          {row ? <SavedCheck row={row} language={locale} /> : <p>{ja ? "この記録は表示できません。" : "This entry cannot be displayed."}</p>}
          <div>{action(index)}</div>
        </article>)}
      </div>}
    </>}
  </SettingGroup>;
}
