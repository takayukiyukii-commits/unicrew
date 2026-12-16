"use client";

/**
 * スターのお願いを、条件がそろったときに1回だけ出す（計画 4.13 の 1）。条件は lib/star-prompt.ts。
 */

import { useEffect } from "react";
import { useTranslation } from "@/lib/i18n";
import { notify } from "@/lib/notices";
import { openExternal } from "@/lib/preview-window";
import {
  markStarDone,
  readSendCount,
  shouldOfferStar,
  starDone,
  STAR_REPO_URL,
} from "@/lib/star-prompt";

const CHECK_MS = 5_000;
/** 1回の起動で1回だけ（言語を変えてフックが作り直されても数え直さない） */
let shownThisLaunch = false;

export function useStarPrompt(enabled: boolean): void {
  const { t } = useTranslation();
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    let lastActivity = Date.now();
    const onActivity = () => {
      lastActivity = Date.now();
    };
    const events = ["keydown", "pointerdown", "wheel"] as const;
    for (const e of events) window.addEventListener(e, onActivity, { capture: true, passive: true });
    const timer = setInterval(() => {
      let store: Storage;
      try {
        store = window.localStorage;
      } catch {
        return;
      }
      const ok = shouldOfferStar({
        sendCount: readSendCount(store),
        done: starDone(store),
        shownThisLaunch,
        idleMs: Date.now() - lastActivity,
        active: document.visibilityState === "visible" && document.hasFocus(),
      });
      if (!ok) return;
      shownThisLaunch = true;
      clearInterval(timer);
      const key = "star-prompt";
      notify({
        key,
        kind: "info",
        title: t("star.title"),
        body: t("star.body"),
        timeoutMs: null,
        onDismiss: (how) => {
          // ×・閉じる・Esc＝二度と出さない（GitHub を開いた場合も下で記録する）
          if (how !== "replaced") markStarDone(store);
        },
        actions: [
          { label: t("star.dismiss"), run: () => markStarDone(store) },
          {
            label: t("star.open"),
            primary: true,
            keepOpen: true,
            run: () => {
              markStarDone(store);
              void openExternal(STAR_REPO_URL);
              notify({ key, kind: "success", body: t("star.thanks"), timeoutMs: 5_000, celebrate: true });
            },
          },
        ],
      });
    }, CHECK_MS);
    return () => {
      clearInterval(timer);
      for (const e of events) window.removeEventListener(e, onActivity, { capture: true });
    };
  }, [enabled, t]);
}
