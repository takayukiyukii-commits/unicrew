"use client";

import { useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Trash2 } from "lucide-react";
import { useTranslation } from "@/lib/i18n";

export function threadAnchor(event: MouseEvent<HTMLElement>) {
  event.preventDefault();
  event.stopPropagation();
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: event.clientX || rect.left, y: event.clientY || rect.bottom };
}

export function ThreadMenu({ anchor, title, close, children, remove, reason }: {
  anchor: { x: number; y: number }; title: string; close: () => void; children: ReactNode;
  remove?: () => void; reason?: string;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    if (el.showModal) el.showModal();
    else el.open = true;
    const place = () => {
      el.style.left = Math.max(6, Math.min(anchor.x, window.innerWidth - el.offsetWidth - 6)) + "px";
      el.style.top = Math.max(6, Math.min(anchor.y, window.innerHeight - el.offsetHeight - 6)) + "px";
    };
    place();
    window.addEventListener("resize", place);
    return () => { window.removeEventListener("resize", place); el.close?.(); };
  }, [anchor]);
  return createPortal(<dialog ref={ref} aria-label={title} data-thread-menu=""
    className="fixed inset-auto m-0 max-h-[95dvh] w-60 max-w-[95vw] overflow-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-1 text-[13px] text-[var(--color-text)] shadow-xl backdrop:bg-transparent"
    onCancel={(e) => { e.stopPropagation(); close(); }}
    onClick={(e) => {
      e.stopPropagation();
      if (e.target === e.currentTarget || (e.target as Element).closest("button")) close();
    }}
    onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const items = Array.from(e.currentTarget.querySelectorAll("button:not(:disabled)"));
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      (items[(index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length] as HTMLElement)?.focus();
    }}>
    <div>
      <bdi className="block truncate px-2 py-1 text-xs opacity-75">{title}</bdi>
      {children}
      {remove && <button type="button" disabled={!!reason} onClick={remove} className="text-red-600">
        <Trash2 size={14} aria-hidden />{t("sidebar.deleteThread")}
      </button>}
      {reason && <p className="px-2 py-1 text-xs opacity-75">{reason}</p>}
    </div>
  </dialog>, document.body);
}
