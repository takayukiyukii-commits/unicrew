"use client";

import { useLayoutEffect, useRef } from "react";
import { t, useTranslation } from "@/lib/i18n";
import { notify } from "@/lib/notices";
import { clampPane, paneKey, paneRange, paneWidth, type PaneKind } from "@/lib/right-pane";
import { updateSettings } from "@/lib/settings-store";
import { loadSettings } from "@/lib/storage";

export function savePaneWidth(kind: PaneKind, width?: number) {
  const widths = { ...loadSettings().rightPaneWidths };
  if (width === undefined) delete widths[kind];
  else widths[kind] = width;
  const result = updateSettings({ rightPaneWidths: Object.keys(widths).length ? widths : undefined });
  if (!result.ok) notify({ key: "pane-width", kind: "error", body: t("rightPane.failed") });
  return result.ok;
}

export function RightPaneDivider({ kind, saved }: { kind: PaneKind; saved?: number }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const preferred = paneWidth(saved);
  useLayoutEffect(() => {
    const bar = ref.current!;
    const pane = kind === "review" || kind === "side" ? bar.closest<HTMLElement>(".unicrew-side") : bar.parentElement;
    if (!pane?.parentElement) return;
    const container = pane.parentElement;
    const chat = container.querySelector<HTMLElement>(":scope > .crew-main");
    let range: ReturnType<typeof paneRange>;
    let drag: { id: number; x: number; start: number; width: number } | undefined;
    let frame = 0;
    // ドラッグ中はこの枠だけを描き直す。会話の再描画と設定への書き込みは毎回行わない。
    const draw = (width?: number) => {
      const px = width === undefined ? "" : width + "px";
      if (pane.style.width !== px) pane.style.width = px;
      if (kind === "side") pane.toggleAttribute("data-expanded-side", (width ?? 0) > 280);
      bar.setAttribute("aria-valuenow", String(width ?? pane.offsetWidth));
    };
    const restore = () => draw(range && preferred !== undefined ? clampPane(preferred, range) : undefined);
    const commit = (width?: number) => {
      if (width === preferred || !savePaneWidth(kind, width)) restore();
      else draw(width);
    };
    const finish = (save: boolean) => {
      if (!drag) return;
      const { id, width, start } = drag;
      drag = undefined;
      cancelAnimationFrame(frame);
      frame = 0;
      document.body.classList.remove("resizing-right-pane");
      bar.removeAttribute("data-dragging");
      if (bar.hasPointerCapture(id)) bar.releasePointerCapture(id);
      if (save && width !== start) commit(width);
      else restore();
    };
    const cancel = () => finish(false);
    const measure = () => {
      const space = kind === "preview" ? window.innerWidth :
        container.clientWidth - (chat?.offsetLeft ?? 0);
      const next = bar.getClientRects().length ? paneRange(kind, space, pane.dataset.overlay === "true") : undefined;
      if (drag && next?.max !== range?.max) cancel();
      range = next;
      if (range) {
        bar.setAttribute("aria-valuemin", String(range.min));
        bar.setAttribute("aria-valuemax", String(range.max));
      }
      if (!drag) restore();
    };
    const down = (event: PointerEvent) => {
      if (!range || !event.isPrimary || event.button !== 0 || drag || document.body.classList.contains("resizing-right-pane")) return;
      event.preventDefault();
      bar.focus({ preventScroll: true });
      bar.setPointerCapture(event.pointerId);
      const start = pane.offsetWidth;
      drag = { id: event.pointerId, x: event.clientX, start, width: start };
      bar.setAttribute("data-dragging", "");
      document.body.classList.add("resizing-right-pane");
    };
    const move = (event: PointerEvent) => {
      if (!range || drag?.id !== event.pointerId) return;
      drag.width = clampPane(drag.start + drag.x - event.clientX, range);
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (drag) draw(drag.width); });
    };
    const up = (event: PointerEvent) => {
      if (drag?.id !== event.pointerId) return;
      move(event);
      finish(true);
    };
    const lost = (event: PointerEvent) => { if (drag?.id === event.pointerId) cancel(); };
    const reset = () => { if (!drag && range && preferred !== undefined) commit(); };
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
      if (drag && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      } else if (!drag && range && event.target === bar) {
        const next = paneKey(event.key, pane.offsetWidth, event.shiftKey, range);
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        if (next === null) reset();
        else if (next !== pane.offsetWidth) commit(next);
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const el of [bar, pane, container, chat]) if (el) observer.observe(el);
    const controller = new AbortController();
    const { signal } = controller;
    bar.addEventListener("pointerdown", down, { signal });
    bar.addEventListener("pointermove", move, { signal });
    bar.addEventListener("pointerup", up, { signal });
    bar.addEventListener("pointercancel", lost, { signal });
    bar.addEventListener("lostpointercapture", lost, { signal });
    bar.addEventListener("dblclick", reset, { signal });
    window.addEventListener("keydown", key, { capture: true, signal });
    window.addEventListener("blur", cancel, { signal });
    window.addEventListener("resize", measure, { signal });
    document.addEventListener("visibilitychange", cancel, { signal });
    return () => {
      controller.abort();
      observer.disconnect();
      cancel();
      pane.style.removeProperty("width");
      pane.removeAttribute("data-expanded-side");
    };
  }, [kind, preferred]);
  return <div ref={ref} role="separator" aria-orientation="vertical" tabIndex={0}
    aria-label={t("settingsItem.rightPaneWidths")} title={t("rightPane.resize")}
    className="right-pane-divider" data-resize-pane={kind} />;
}
