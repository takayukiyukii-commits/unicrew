"use client";

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Scan } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { pageExcerpt } from "@/lib/browser-quote";
import { ChatButton } from "./office/ChatHint";

export type QuoteTarget = { key:string; add:(text:string)=>boolean };

export function BrowserQuote({ id,url,target }: { id:string; url:string; target:QuoteTarget }) {
  const { t } = useTranslation();
  const [state,setState] = useState<"picking"|"error"|"draft"|"copied">();
  const [excerpt,setExcerpt] = useState("");
  const [full,setFull] = useState(false);
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => { task.current?.abort(); },[id,url,target.key]);
  const cancel = () => {
    task.current?.abort();
    setState(undefined);
    setExcerpt("");
    setFull(false);
  };
  const start = async () => {
    cancel();
    const abort = new AbortController();
    task.current = abort;
    const ticket = crypto.randomUUID();
    const request = (op:"start"|"read"|"stop") =>
      invoke<{status?:string}>("pick_web_quote",{id,url,ticket,op});
    setState("picking");
    try {
      const end = Date.now() + 30000;
      let result = await request("start");
      while (!abort.signal.aborted && result.status === "waiting" && Date.now() < end) {
        await new Promise<void>(resolve => setTimeout(resolve,300));
        if (abort.signal.aborted) return;
        result = await request("read");
      }
      if (abort.signal.aborted) return;
      const data = pageExcerpt(result);
      if (data) { setExcerpt(data); setState("draft"); }
      else setState("error");
    } catch {
      if (!abort.signal.aborted) setState("error");
    } finally {
      if (task.current === abort) task.current = null;
      try { await request("stop"); } catch {
        // 移動直後など、選んでいたページが既にない場合。選択面はページ側にも有効期限を持つ。
        if (!abort.signal.aborted) console.warn("ページの引用選択を閉じられませんでした");
      }
    }
  };
  return <>
    <ChatButton data-web-pick="" label={t("web.quote")} onClick={() => state ? cancel() : void start()}>
      <Scan size={16} aria-hidden />
    </ChatButton>
    {state && <div className="order-last w-full space-y-1 px-1 py-1 text-xs" data-web-picking="">
      <span role="status">{t(state === "picking" ? "web.selectOne" : state === "copied" ? "web.quoted" :
        state === "error" ? "web.noElement" : "web.checkQuote")}</span>
      {state === "draft" && <>
        <blockquote tabIndex={0} className="max-h-24 select-text overflow-auto whitespace-pre-wrap border-l-2 px-2 [overflow-wrap:anywhere]">{excerpt}</blockquote>
        <button type="button" data-web-add="" className="mr-2 py-1 font-medium underline" onClick={() => {
          if (!target.add(t("web.citation") + "\n" + excerpt)) return setFull(true);
          setState("copied"); setExcerpt(""); setFull(false);
        }}>{t("web.addQuote")}</button>
        {full && <p role="alert">{t("web.quoteFull")}</p>}
      </>}
      <button type="button" className="ml-1 py-1 underline" onClick={cancel}>{t("web.hide")}</button>
    </div>}
  </>;
}
