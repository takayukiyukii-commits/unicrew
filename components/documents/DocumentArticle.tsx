"use client";

import { useEffect, useState } from "react";
import type { PageBlock, ReaderArticle } from "@/lib/documents/reader";
import { imageBlob } from "@/lib/documents/image";
import { useTranslation } from "@/lib/i18n";
import { DocumentGrid } from "../DocumentTable";

function Picture({ block }: { block: Extract<PageBlock, { type: "picture" }> }) {
  const { t } = useTranslation();
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    try {
      const url = URL.createObjectURL(imageBlob(block.name, block.data));
      setSrc(url);
      return () => URL.revokeObjectURL(url);
    } catch { setFailed(true); }
  }, [block]);
  if (failed) return <p className="text-xs">{block.alt || t("office.parts")}</p>;
  if (!src) return null;
  // 同じ文書に収録された検査済みの静止画だけを渡す。
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={block.alt || t("office.picture")} className="mx-auto block h-auto max-w-full rounded-md"
    onError={() => setFailed(true)} />;
}

export function DocumentArticle({ page }: { page: ReaderArticle }) {
  const { t } = useTranslation();
  return <article tabIndex={0} className="h-full overflow-auto overscroll-contain px-3 py-1 text-sm leading-relaxed">
    <div className="mx-auto max-w-prose space-y-3 whitespace-pre-wrap break-words py-2">
      {!page.blocks.length && <p className="text-xs">{t("office.blank")}</p>}
      {page.clipped && <p className="text-xs">{t("office.parts")}</p>}
      {page.blocks.map((block, index) => {
        switch (block.type) {
          case "picture": return <Picture key={index} block={block} />;
          case "table": return <div key={index} className="flex max-h-[65vh] min-w-0 flex-col gap-1 whitespace-normal">
            <DocumentGrid rows={block.rows} /></div>;
          case "heading": return <h3 key={index} dir="auto" className="text-lg font-semibold">{block.text}</h3>;
          case "bullet": return <p key={index} dir="auto" className="ps-4 -indent-3">• {block.text}</p>;
          case "code": return <pre key={index} className="whitespace-pre-wrap break-all rounded-lg bg-black/5 p-2">{block.text}</pre>;
          case "quote": return <blockquote key={index} dir="auto" className="ps-4 italic">{block.text}</blockquote>;
          default: return <p key={index} dir="auto">{block.text}</p>;
        }
      })}
    </div>
    <p className="mx-auto mt-4 max-w-prose pb-3 text-xs text-[var(--color-muted)]">{t("office.read")}</p>
  </article>;
}
