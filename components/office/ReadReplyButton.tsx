"use client";

import { Square, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { showToast } from "@/lib/toast";
import { speakReply } from "@/lib/voice/reader";
import { ChatButton } from "./ChatHint";

// 送信用の本文やリンク先ではなく、選んだ返事に表示した文章を読む。
export function ReadReplyButton({ id }: { id: string }) {
  const { t, locale } = useTranslation();
  const [reading, setReading] = useState(false);
  const stop = useRef<() => void>(undefined);
  useEffect(() => () => stop.current?.(), [id]);
  return <ChatButton className="crew-copy" label={t(reading ? "voice.stopReading" : "voice.listen")}
    data-reading={reading ? "on" : undefined} onClick={(event) => {
      if (reading) { stop.current?.(); return; }
      const article = event.currentTarget.closest("[data-timeline-row]")?.querySelector<HTMLElement>("[data-agent-body]");
      if (!article) return;
      const copy = article.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("button,script,style,[aria-hidden=true],[hidden]").forEach((el) => el.remove());
      copy.querySelectorAll("p,li,h1,h2,h3,h4,h5,h6,tr,br,pre,blockquote").forEach((el) => el.after("\n"));
      const text = copy.textContent?.trim();
      if (!text) return;
      setReading(true);
      stop.current = speakReply(text, locale, (issue) => {
        setReading(false);
        if (issue) showToast(t(issue), "error");
      });
    }}>
    {reading ? <Square size={12} aria-hidden fill="currentColor" /> : <Volume2 size={14} aria-hidden />}
  </ChatButton>;
}
