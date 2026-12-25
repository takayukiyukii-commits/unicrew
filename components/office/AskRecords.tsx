"use client";

import { useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { askRecords } from "@/lib/office/ask-ui";
import type { Office, OfficeRun } from "@/lib/office/types";

/**
 * どの AI にも渡していない確認・質問の記録（2026-12-23）。記録があるときだけ出す。
 * - 届いたか分からない答え：中身を見せ、宛先の仕事が続いていれば「送り直す」（2段階）。自動では送り直さない
 * - どの仕事のものか決まらない確認・質問／閉じた質問：記録として見せるだけ（どの AI にも渡さない）
 * どれも「記録を消す」で一覧から外せる。
 */
export function AskRecords({ office, run, onResend, onDismiss }: {
  office: Office; run: OfficeRun; onResend: (askId: string) => boolean; onDismiss: (askId: string) => boolean;
}) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState<string | null>(null);
  const records = askRecords(run, office);
  if (!records.length) return null;
  return (
    <section aria-label={t("askRecords.label")} data-ask-records="" className="flex flex-col gap-1 text-[13px]">
      <div className="text-[12px] font-bold">{t("askRecords.label")}</div>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {records.map((r) => (
          <li key={r.id} data-ask-record={r.id} data-ask-state={r.state}
            className="flex flex-col gap-1 rounded-lg border-l-2 border-current px-[10px] py-2">
            <span className="font-semibold">
              {t(`askRecords.title.${r.state}`, { name: r.name, kind: t(`askRecords.kind.${r.kind}`) })}
            </span>
            <span className="whitespace-pre-wrap break-words text-[12px]">{r.text ?? t("askRecords.hidden")}</span>
            {r.state === "unknown" && (
              <span className="whitespace-pre-wrap break-words text-[12px]">
                {t("askRecords.answer", { text: r.answer ?? t("askRecords.hidden") })}
              </span>
            )}
            <span className="text-[11px] opacity-75">{t(`askRecords.note.${r.note}`)}</span>
            <span className="flex flex-wrap items-center gap-1">
              {r.canResend && (asking === r.id ? (
                <>
                  <button type="button" className="rounded px-2 py-1 text-[12px] underline focus-visible:outline focus-visible:outline-2"
                    onClick={() => { setAsking(null); onResend(r.id); }}>{t("askRecords.resendConfirm")}</button>
                  <button type="button" className="rounded px-2 py-1 text-[12px] focus-visible:outline focus-visible:outline-2"
                    onClick={() => setAsking(null)}>{t("askRecords.keep")}</button>
                </>
              ) : (
                <button type="button" className="rounded px-2 py-1 text-[12px] focus-visible:outline focus-visible:outline-2"
                  onClick={() => setAsking(r.id)}>{t("askRecords.resend")}</button>
              ))}
              {asking !== r.id && (
                <button type="button" className="rounded px-2 py-1 text-[12px] focus-visible:outline focus-visible:outline-2"
                  onClick={() => onDismiss(r.id)}>{t("askRecords.dismiss")}</button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
