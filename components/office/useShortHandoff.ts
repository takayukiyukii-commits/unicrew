"use client";

import { useEffect, useMemo, useState } from "react";
import type { Locale } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { handoffWindow, shortDraft } from "@/lib/office/conversation-fork";
import type { Office, OfficeRun } from "@/lib/office/types";

/** 引き継ぎの案内だけを表示する。送信・会話の作成・編集中の原稿の書き換えは行わない。 */
export function useShortHandoff(
  office: Office, run: OfficeRun, locale: Locale, active: boolean, mode: AppSettings["handoffHint"],
) {
  const reply = run.log.at(-1);
  const replyId = reply?.kind === "lead" ? reply.id : undefined;
  const [returned, setReturned] = useState(replyId);
  const [beforeExpiry, setBeforeExpiry] = useState<string>();
  const timing = mode === "beforeExpiry" && active ? handoffWindow(office, run) : undefined;
  const { start, end, received } = timing ?? {};

  useEffect(() => {
    if (!replyId || mode === "off" || mode === "immediate") return;
    if (mode !== "beforeExpiry") {
      // 隠れている間に来た返事も、次に戻ったときの対象にする。
      if (!active) { setReturned(replyId); return; }
      if (returned === replyId) return;
      const onReturn = () => { if (!document.hidden) setReturned(replyId); };
      window.addEventListener("focus", onReturn);
      document.addEventListener("visibilitychange", onReturn);
      return () => {
        window.removeEventListener("focus", onReturn);
        document.removeEventListener("visibilitychange", onReturn);
      };
    }
    if (start === undefined || end === undefined || received === undefined) return;
    let timer: number | undefined;
    const check = () => {
      window.clearTimeout(timer);
      const now = Date.now();
      if (document.hidden || now < received || now >= end) {
        setBeforeExpiry(undefined);
      } else if (now < start) {
        setBeforeExpiry(undefined);
        timer = window.setTimeout(check, start - now);
      } else {
        // 期限内に開いた抜粋は、読んでいる途中で閉じない。
        setBeforeExpiry(replyId);
      }
    };
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
    };
  }, [replyId, mode, active, returned, start, end, received]);

  const show = active && !!replyId && mode !== "off" && (mode === "beforeExpiry"
    ? !!timing && beforeExpiry === replyId
    : mode === "immediate" || returned === replyId);
  return useMemo(() => show ? shortDraft(office, run, locale) : null, [show, office, run, locale]);
}
