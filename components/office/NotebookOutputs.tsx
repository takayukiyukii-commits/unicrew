"use client";

import { useMemo, useState } from "react";
import { useOfficeT } from "@/lib/office/i18n";
import { savedOutputs } from "@/lib/office/notebook-output";

function SavedImage({ src, width, height, cell }: { src: string; width: number; height: number; cell: number }) {
  const { t } = useOfficeT();
  const [failed, setFailed] = useState(false);
  if (failed) return <p role="status">{t("notebook.imageFailed")}</p>;
  // 保存されたPNGとJPEGだけを読み込み、文字の中にあるURLは開かない。
  // eslint-disable-next-line @next/next/no-img-element
  return <img loading="lazy" alt={t("notebook.image", { n: cell })} src={src} width={width} height={height}
    className="h-auto max-w-full rounded-md bg-white" onError={() => setFailed(true)}
    onLoad={(e) => {
      const image = e.currentTarget;
      if (!((image.naturalWidth === width && image.naturalHeight === height) ||
            (image.naturalHeight === width && image.naturalWidth === height))) setFailed(true);
    }} />;
}

/** 保存した値を読み、HTMLや外部の描画機能は使わない。 */
export function NotebookOutputs({ body }: { body: string }) {
  const { t } = useOfficeT();
  const result = useMemo(() => savedOutputs(body), [body]);
  if ("error" in result) return <p role="status" className="p-3 text-amber-900">{t(result.error)}</p>;
  if (!result.outputs.length) return <p role="status" className="p-3">{t("notebook.empty")}</p>;
  return <ol aria-label={t("notebook.saved")} className="h-full space-y-3 overflow-auto p-3">
    {result.outputs.map((entry, i) => (
      <li key={i} className="space-y-1">
        <p className={result.outputs[i - 1]?.cell === entry.cell ? "sr-only" : "font-semibold"}>{t("notebook.cell", { n: entry.cell })}</p>
        {entry.image && <SavedImage key={entry.image.src} {...entry.image} cell={entry.cell} />}
        {entry.kind === "unsupported" ? <p className="text-slate-600">{t("notebook.unsupported")}</p> :
          (!entry.image || entry.text) && <pre dir="auto" className={"select-text whitespace-pre-wrap break-all rounded-md p-2 leading-5 " +
            (entry.kind === "error" ? "border border-amber-200 bg-amber-50 text-amber-950" : "bg-current/5")}>
            {entry.kind === "error" && <strong className="block">{t("notebook.error")}</strong>}
            {entry.text || t("notebook.blank")}
          </pre>}
      </li>
    ))}
  </ol>;
}
