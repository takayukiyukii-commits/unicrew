"use client";

import { useOfficeT } from "@/lib/office/i18n";
import { failureMessage, type WorkDetails } from "@/lib/office/work-details";

/** 送信・引用対象の本文とは別に、装飾とリンクを付けずに描画する。 */
export function WorkNotes({details,notes=true}:{details?:WorkDetails; notes?:boolean}) {
  const { t }=useOfficeT();
  if(!details)return null;
  return <>
    {!!details.failures.length && <details data-failed-actions="" className="my-1 rounded-md border border-red-400/50 px-2 py-1 text-xs">
      <summary className="cursor-pointer">{t("work.openError",{n:details.failures.length})}</summary>
      <ol className="max-h-48 select-none space-y-2 overflow-auto py-1">
        {details.failures.map((item,i)=>{
          const reason=failureMessage(item);
          return <li key={i} className="break-words">
            <span className="font-semibold">{t("work.number",{n:item.action})}</span>{" "}{item.code}
            <p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{reason??t("work.hiddenError")}</p>
          </li>;
        })}
      </ol>
      <p>{t("work.privateError")}</p>
    </details>}
    {notes && !!details.notes.length && <details data-work-notes="" className="my-1 rounded-md border border-[var(--color-border)] px-2 py-1 text-xs">
      <summary className="cursor-pointer">{t("work.openNotes",{n:details.notes.length})}</summary>
      <ol className="max-h-48 list-decimal space-y-1 overflow-auto py-1 pl-5">
        {details.notes.map((text,i)=><li key={i} dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</li>)}
      </ol>
    </details>}
    {details.omitted && (notes||!!details.failures.length) && <p className="text-xs">{t("work.partial")}</p>}
  </>;
}
