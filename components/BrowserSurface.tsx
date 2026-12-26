"use client";

import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { useTranslation } from "@/lib/i18n";
import type { BrowserProfile } from "@/lib/web-address";
import type { LoginRequest } from "@/lib/browser-auth";
import { webDisplay, webWidth } from "@/lib/web-display";
import { isPreviewAction, type PreviewAction } from "@/lib/shortcuts";
import type { PreviewKey } from "@/lib/preview-keys";
import type { PageDisplay } from "@/lib/preview-display";
import { onPageUpdate, operate, type Operation, type WebState } from "@/lib/web-view";

export type Page = { url: string; profile: BrowserProfile; key: string; assisted?: boolean; personal?: boolean; workspace?: LoginRequest };
export type WebControls = { send: (op: Operation) => Promise<WebState | undefined> };
export type PageUpdate = "loading" | "ready" | "blocked" | "failed" | "problem" | "findFailed" | "keysFailed";

function covered(area: HTMLElement, rect: DOMRect) {
  // OS の子ビューはポインターキャプチャより手前に出る。境界を動かす間だけ退避し、終了時に再配置する。
  if (document.body.classList.contains("resizing-right-pane")) return true;
  if (document.hidden || !area.getClientRects().length || area.closest("[inert],[hidden]")) return true;
  if (rect.top < 0 || rect.bottom > innerHeight + 1 || rect.right > innerWidth + 1) return true;
  for (const dialog of document.querySelectorAll('dialog[open], [role="alertdialog"], [role="dialog"][aria-modal="true"]')) {
    if (!dialog.contains(area) && dialog.getClientRects().length) return true;
  }
  // ネイティブの枠はCSSの重なり順が効かない。前に開いたメニューや注意を覆わない。
  const overlays = document.querySelectorAll('[role="menu"],[role="listbox"],[role="tooltip"],[role="alert"],[data-quit-hint],[data-notice-host] > *');
  for (const item of overlays) {
    if (area.contains(item) || item.contains(area)) continue;
    const r = item.getBoundingClientRect();
    if (r.width && r.height && r.left < rect.right && r.right > rect.left && r.top < rect.bottom && r.bottom > rect.top)
      return true;
  }
  for (const x of [rect.left + 3, rect.left + rect.width / 2, rect.right - 3]) {
    for (const y of [rect.top + 3, rect.top + rect.height / 2, rect.bottom - 3]) {
      const top = document.elementFromPoint(x, y);
      if (top && !area.contains(top)) return true;
    }
  }
  return false;
}

export function BrowserSurface({ page, active, display, hostScale, controls, update, status, visible, connected, keys, onShortcut }: {
  keys: PreviewKey[];
  onShortcut: (action: PreviewAction) => void;
  page: Page; active: boolean; display: PageDisplay; hostScale: number; controls: Ref<WebControls>;
  visible?: (id?: string) => void;
  connected?: (id?: string) => void;
  update: (phase: PageUpdate) => void; status: (state: WebState) => void;
}) {
  const { t } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const pending = useRef<WebControls | null>(null);
  const [owner, setOwner] = useState<string>();
  const [hidden, setHidden] = useState<"suspended" | "narrow">();
  useLayoutEffect(() => {
    if (!owner || !active || hidden) return;
    visible?.(owner);
    return () => visible?.();
  }, [active, owner, hidden, visible]);

  const handleKey = useRef<((action: PreviewAction) => void) | undefined>(undefined);
  useLayoutEffect(() => {
    handleKey.current = active && !hidden ? onShortcut : undefined;
    return () => { handleKey.current = undefined; };
  }, [active, hidden, onShortcut]);
  useLayoutEffect(() => {
    if (!owner || page.workspace) return;
    let live = true;
    void operate(owner, { action: "shortcuts", bindings: keys }).catch(() => {
      if (live) update("keysFailed");
    });
    return () => { live = false; };
  }, [owner, keys, update, page.workspace]);
  useImperativeHandle(controls, () => ({
    send: async (request) => pending.current?.send(request),
  }), []);

  useLayoutEffect(() => {
    // 開き直すごとに新しい印を使い、古い窓の応答・終了を新しい枠へ渡さない。
    const id = (page.workspace ? "ucw-" : page.personal ? "ucm-" : page.assisted ? "ucp-" : "") + crypto.randomUUID();
    let live = true;
    let started = false;
    let ready = false;
    let sequence = 0;
    let stop: (() => void) | undefined;
    const send = async (op: Operation) => {
      if (!live || !ready) return;
      const serial = ++sequence;
      try {
        const state = await operate(id, op);
        if (!live) return;
        if (serial === sequence) status(state);
        return state;
      } catch {
        if (live) update(op.action === "find" ? "findFailed" : "problem");
      }
    };
    async function connect() {
      const unlisten = await onPageUpdate((message) => {
        if (!live || message.id !== id) return;
        if (isPreviewAction(message.state)) {
          if (ready) handleKey.current?.(message.state);
          return;
        }
        if (message.state === "findFailed") { update(message.state); return; }
        if (message.state !== "history") update(message.state);
        if (ready && message.state !== "blocked") void send({ action: "state" });
      });
      if (!live) { unlisten(); return; }
      stop = unlisten;
      started = true;
      const state = await operate(id, page.workspace
        ? { action: "workspace", url: page.url, lease: page.workspace }
        : { action: "open", url: page.url, profile: page.profile });
      if (!live) return;
      ready = true;
      status(state);
      pending.current = { send };
      connected?.(id);
      setOwner(id);
    }
    void connect().catch(() => { if (live) update("failed"); });
    return () => {
      live = false;
      stop?.();
      pending.current = null;
      connected?.();
      if (started) void operate(id, { action: "close" }).catch(() => {
        console.warn("ページの表示枠を閉じられませんでした");
      });
    };
  }, [page, status, update, connected]);

  useLayoutEffect(() => {
    const box = area.current;
    if (!owner || !box) return;
    let disposed = false;
    let frame = 0;
    let last = "";
    let change = 0;
    const place = () => {
      frame = 0;
      const rect = box.getBoundingClientRect();
      const placement = webDisplay({ left: rect.left, top: rect.top, width: box.clientWidth,
        height: box.clientHeight, scrollLeft: box.scrollLeft }, display, window.devicePixelRatio, hostScale);
      const reason = !active || covered(box, rect) ? "suspended" : !placement ? "narrow" : undefined;
      const key = reason ?? JSON.stringify(placement);
      if (last === key) return;
      setHidden(reason);
      last = key;
      const stamp = ++change;
      void operate(owner, !reason && placement ? { action: "place", display: placement } : { action: "hide" })
        .catch(() => {
          if (disposed || change !== stamp) return;
          if (reason) update("failed");
          else update("problem");
        });
    };
    const schedule = () => { if (!frame && !disposed) frame = requestAnimationFrame(place); };
    place();
    const size = new ResizeObserver(schedule);
    size.observe(box);
    const changes = new MutationObserver(schedule);
    changes.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ["open", "hidden", "inert", "aria-modal", "data-closed", "data-overlay", "style", "class"] });
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      disposed = true;
      size.disconnect();
      changes.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      document.removeEventListener("visibilitychange", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [owner, active, display, hostScale, update]);

  const width = webWidth(display, hostScale);
  return <div className="relative min-h-0 min-w-0 flex-1" data-web-visible={!!owner && !hidden}>
    <div className="absolute inset-0 overflow-x-auto overflow-y-hidden" data-web-area ref={area}
      role="region" tabIndex={0} aria-label={t("web.scroll")}>
      <div style={{ width: width ?? "100%", height: "100%" }} className="mx-auto" />
    </div>
    {(hidden || !owner) && <div className="pointer-events-none absolute inset-0 grid place-items-center p-3 text-center text-xs">
      {t(hidden ? "web." + hidden : "web.loading")}
    </div>}
  </div>;
}
