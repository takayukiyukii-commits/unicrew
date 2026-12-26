"use client";

/**
 * 知らせの描き手（計画 4.13）。lib/notices.ts の列を右下に積み重ねて出す。
 * - 時間で消える知らせは、画面が見えていてアプリが前にある間だけ時間を数える
 * - ×・「閉じる」で閉じる。Esc は知らせの中にいるときだけ（ターミナルの Esc を奪わない）
 */

import { createPortal } from "react-dom";
import { noticeWindow, subscribeNoticeWindow } from "@/lib/notice-window";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "@/lib/i18n";
import {
  dismissNotice,
  getNotices,
  runNoticeAction,
  subscribeNotices,
  tickNotices,
  visibleNotices,
  type Notice,
  type NoticeKind,
} from "@/lib/notices";

const TICK_MS = 250;
const EMPTY: readonly Notice[] = [];

function isActive(): boolean {
  if (typeof document === "undefined") return false;
  const owner = noticeWindow() ?? document;
  return owner.visibilityState === "visible" && owner.hasFocus();
}

const KIND_CLASS: Record<NoticeKind, string> = {
  info: "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)]",
  success: "border-emerald-300 bg-emerald-50 text-emerald-950",
  warning: "border-amber-300 bg-amber-50 text-amber-950",
  error: "border-red-300 bg-red-50 text-red-950",
};

function reduceMotion(): boolean {
  if (typeof document === "undefined") return true;
  if (document.documentElement.dataset.motion === "reduce") return true;
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function Confetti({ seed }: { seed: number }) {
  const bits = useMemo(
    () =>
      Array.from({ length: 22 }, (_, i) => {
        const r = Math.sin(seed * 97 + i * 13.7) * 10_000;
        const f = r - Math.floor(r);
        return {
          left: `${(i * 4.5 + f * 8) % 100}%`,
          delay: `${Math.round(f * 180)}ms`,
          hue: Math.round((i * 47 + f * 60) % 360),
          drift: `${Math.round((f - 0.5) * 60)}px`,
        };
      }),
    [seed],
  );
  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 -top-2 h-0 overflow-visible">
      {bits.map((b, i) => (
        <span
          key={i}
          className="unicrew-confetti"
          style={{ left: b.left, animationDelay: b.delay, background: `hsl(${b.hue} 80% 55%)`, ["--drift" as string]: b.drift }}
        />
      ))}
    </div>
  );
}

function NoticeCard({ n }: { n: Notice }) {
  const { t } = useTranslation();
  const [celebrate] = useState(() => n.celebrate && !reduceMotion());
  return (
    <div
      role={n.kind === "error" || n.kind === "warning" ? "alert" : "status"}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          dismissNotice(n.id, "close");
        }
      }}
      className={`relative pointer-events-auto w-[340px] max-w-[calc(100vw-32px)] rounded-lg border shadow-[0_6px_18px_rgba(0,0,0,0.10)] px-3 py-2.5 text-[12.5px] leading-[1.55] ${KIND_CLASS[n.kind]}`}
    >
      {celebrate && n.celebrate && <Confetti seed={n.rev + n.id.length} />}
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {n.title && <div className="font-semibold mb-0.5">{n.title}</div>}
          <div className="whitespace-pre-wrap break-words">{n.body}</div>
        </div>
        <button
          type="button"
          aria-label={t("notice.close")}
          title={t("notice.close")}
          onClick={() => dismissNotice(n.id, "close")}
          className="shrink-0 -mr-1 -mt-0.5 h-6 w-6 rounded hover:bg-black/5 text-[15px] leading-none opacity-70 hover:opacity-100"
        >
          ×
        </button>
      </div>
      {n.actions.length > 0 && (
        <div className="mt-2 flex flex-wrap justify-end gap-2">
          {n.actions.map((a, i) => (
            <button
              key={i}
              type="button"
              onClick={() => runNoticeAction(n.id, i)}
              className={
                a.primary
                  ? "px-2.5 py-1 rounded-md bg-[var(--color-accent)] text-white hover:opacity-90"
                  : "px-2.5 py-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)] hover:underline"
              }
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function NoticeHost() {
  const owner = useSyncExternalStore(subscribeNoticeWindow, noticeWindow, () => null);
  const list = useSyncExternalStore(subscribeNotices, getNotices, () => EMPTY);
  const shown = visibleNotices(list);
  // 表示中の知らせに期限がある間だけ数える。順番待ちの時間は引かない。
  const ticking = shown.some((notice) => notice.remainingMs !== null);
  useEffect(() => {
    if (!ticking) return;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      // 眠っていた間などで大きく飛んだ分は数えない（戻ってきた瞬間に全部消えないように）
      const elapsed = Math.min(now - last, TICK_MS * 4);
      last = now;
      tickNotices(elapsed, isActive());
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [ticking]);
  if (shown.length === 0) return null;
  const notices = (
    <div data-notice-host="" className="fixed right-4 bottom-4 z-[9999] flex flex-col-reverse items-end gap-2 pointer-events-none">
      {shown.map((n) => (
        <NoticeCard key={`${n.id}:${n.rev}`} n={n} />
      ))}
    </div>
  );
  return owner?.body ? createPortal(notices, owner.body) : notices;
}
