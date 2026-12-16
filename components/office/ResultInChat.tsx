"use client";

import { useMemo } from "react";
import type { MarkdownSettings } from "@/lib/markdown-formats";
import type { Publication } from "@/lib/office/conversation-tools";
import { htmlSample } from "@/lib/office/html-sample";
import { useOfficeT } from "@/lib/office/i18n";
import { Markdown } from "../Markdown";
import { McpAppCard, type AppPlace } from "./McpAppCard";

// 途中経過からの外部画像、フォーム、リンク先の自動読み込みは行わない。
const displayOnly = {
  img: ({ alt }: { alt?: string }) => <span>{alt ?? ""}</span>,
  a: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
};

export function ResultInChat({ publication, text, format, place }: {
  publication: Publication; text: string; format: MarkdownSettings; place?: AppPlace;
}) {
  const { t } = useOfficeT();
  const source = publication?.form === "html" && typeof publication.html === "string" && publication.html.length <= 96000
    ? publication.html : "";
  const page = useMemo(() => {
    if (!source) return null;
    try { return htmlSample(source); } catch { return null; }
  }, [source]);
  const caption = "mb-1 text-xs font-medium text-[var(--color-secondary-text)]";
  if (publication?.form === "app") return <McpAppCard app={publication} place={place} />;
  if (publication?.form === "progress") return <div data-published="progress">
    <div className={caption}>{t("chatTools.progress")}</div>
    <Markdown format={format} components={displayOnly} skipHtml>{text}</Markdown>
  </div>;
  if (publication?.form === "json") return <div data-published="json" className="min-w-0">
    <div className={caption}>{t("chatTools.json")}</div>
    <pre tabIndex={0} className="max-h-96 overflow-auto whitespace-pre-wrap break-all"><code>{text}</code></pre>
  </div>;
  if (publication?.form === "html" && page && Number.isInteger(publication.height)) {
    const title = t("chatTools.html") + " · " + text;
    return <div data-published="html" className="min-w-0">
      <div className={caption}>{title}</div>
      <iframe title={title} srcDoc={page} sandbox="" referrerPolicy="no-referrer" loading="lazy"
        className="w-full rounded-lg border-0 bg-white" height={Math.min(1200,Math.max(80,publication.height))} />
      <details className="mt-1 text-xs">
        <summary className="cursor-pointer py-1">{t("chatTools.source")}</summary>
        <pre tabIndex={0} className="max-h-72 overflow-auto whitespace-pre-wrap break-all"><code>{source}</code></pre>
      </details>
    </div>;
  }
  return <p role="status">{t("chatTools.unavailable")}</p>;
}
