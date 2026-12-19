"use client";

import { Square, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { showToast } from "@/lib/toast";
import { speakReply } from "@/lib/voice/reader";
import { loadSettings } from "@/lib/storage";
import { voiceService, type ReadRoute } from "@/lib/reviewed-api";
import { CloudReader } from "../ApiReview";
import { ChatButton } from "./ChatHint";

// 送信用の本文やリンク先ではなく、選んだ返事に表示した文章を読む。
export function ReadReplyButton({ id }: { id: string }) {
  const { t, locale } = useTranslation();
  const [cloud,setCloud]=useState<{text:string;route:ReadRoute;voice:string;id:string}|null>(null);
  const [reading, setReading] = useState(false);
  const stop = useRef<() => void>(undefined);
  useEffect(() => () => stop.current?.(), [id]);
  return <><ChatButton data-read-reply="" className="crew-copy" label={t(reading ? "voice.stopReading" : "voice.listen")}
    data-reading={reading ? "on" : undefined} onClick={(event) => {
      if (reading) { stop.current?.(); return; }
      const article = event.currentTarget.closest("[data-timeline-row]")?.querySelector<HTMLElement>("[data-agent-body]");
      if (!article) return;
      const service = voiceService(loadSettings());
      const copy = article.cloneNode(true) as HTMLElement;
      if (service.reader) {
        // 折り畳みの中、スタイルで隠した本文、入力中の値、コード片は送信候補にも入れない。
        const cloned = copy.querySelectorAll("*");
        article.querySelectorAll("*").forEach((el, index) => {
          const style = getComputedStyle(el);
          if (el.matches("pre,code,textarea,input,select,[contenteditable],svg,canvas,video,audio,iframe,details:not([open])") ||
              style.display === "none" || style.visibility !== "visible" || style.opacity === "0" ||
              style.contentVisibility === "hidden" || (style.display !== "contents" && !el.getClientRects().length)) {
            cloned[index].remove();
          }
        });
      }
      copy.querySelectorAll("button,script,style,[aria-hidden=true],[hidden],[data-reply-action]").forEach((el) => el.remove());
      copy.querySelectorAll("p,li,h1,h2,h3,h4,h5,h6,tr,br,pre,blockquote").forEach((el) => el.after("\n"));
      const text = copy.textContent?.trim();
      if (!text) return;
      if(service.reader&&service.voice){
        setCloud({id,text,route:service.reader,voice:service.voice});
        return;
      }
      setReading(true);
      stop.current = speakReply(text, locale, (issue) => {
        setReading(false);
        if (issue) showToast(t(issue), "error");
      });
    }}>
    {reading ? <Square size={12} aria-hidden fill="currentColor" /> : <Volume2 size={14} aria-hidden />}
  </ChatButton>
  {cloud&&cloud.id===id&&<CloudReader text={cloud.text} route={cloud.route} voice={cloud.voice} close={()=>setCloud(null)}/>}
  </>;
}
