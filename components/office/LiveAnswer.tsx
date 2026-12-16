"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Markdown } from "@/components/Markdown";
import { makeParagraphPreview } from "@/lib/office/response-streaming";
import type { StaffRuntime } from "@/lib/office/types";
import type { AppSettings } from "@/lib/types";

// 入力途中のリンクや画像はまだ変わり得る。確定するまで文字だけを見せる。
const previewParts = {
  a: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  img: ({ alt }: { alt?: string }) => alt ? <span>{alt}</span> : null,
};

function Paragraphs({ draft, settings }: { draft: string; settings: AppSettings }) {
  const [preview] = useState(makeParagraphPreview);
  const text = useSyncExternalStore(preview.subscribe, preview.snapshot, () => "");
  useEffect(() => { preview.receive(draft); }, [preview, draft]);
  if (!text.trim() || !draft.startsWith(text)) return null;
  return <div data-live-answer="" data-agent-body="" aria-busy="true" className="office-md mt-1 min-w-0 text-[var(--crew-ink)] [overflow-wrap:anywhere]">
    <Markdown copyCode={false} format={{ mathRendering: settings.mathRendering, renderDiagrams: false }} components={previewParts}>{text}</Markdown>
  </div>;
}

export function LiveAnswer({ conversation, member, state, settings }: {
  conversation: string; member: string; state?: StaffRuntime; settings: AppSettings;
}) {
  if (settings.responseStreamingMode === "turn" || !state?.draft ||
      (state.status !== "working" && state.status !== "waiting")) return null;
  return <Paragraphs key={JSON.stringify([conversation, member, state.turns, state.turnAt])}
    draft={state.draft} settings={settings} />;
}
