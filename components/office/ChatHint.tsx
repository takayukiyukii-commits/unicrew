"use client";

import { createPortal } from "react-dom";
import { forwardRef, useCallback, useEffect, useId, useLayoutEffect, useRef, useState,
  type ButtonHTMLAttributes, type ReactNode } from "react";

// T3 Code 64fe9a63 apps/web/src/components/ui/shared-tooltip.tsx の待ち時間とキー操作を利用。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
// 最初だけ待ち、隣へ移ったときはすぐに開く。タッチは長押しにする。
const OPEN_DELAY_MS = 600;
const REOPEN_WINDOW_MS = 400;
let lastClosedAt = -Infinity;
const OPEN = "unicrew:chat-hint";

export function ChatHint({ text, children, disabled, className = "" }: {
  text: string; children: ReactNode; disabled?: boolean; className?: string;
}) {
  const id = useId();
  const anchor = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPress = useRef(false);
  const [visible, setVisible] = useState(false);
  const cancel = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const hide = useCallback(() => { cancel(); setVisible(false); }, [cancel]);
  const show = useCallback(() => {
    cancel();
    if (!anchor.current?.getClientRects().length ||
        (anchor.current.ownerDocument.querySelector("dialog[open]") && !anchor.current.closest("dialog[open]"))) return;
    anchor.current.ownerDocument.dispatchEvent(new CustomEvent(OPEN, { detail: id }));
    setVisible(true);
  }, [cancel, id]);
  useEffect(() => cancel, [cancel]);
  useLayoutEffect(() => {
    const el = anchor.current;
    const tip = popup.current;
    if (!visible || !el || !tip) return;
    const owner = el.ownerDocument;
    const view = owner.defaultView ?? window;
    const target = el.querySelector("button,select,summary") ?? el;
    const previous = target.getAttribute("aria-describedby");
    const describe = target.getAttribute("aria-label") !== text;
    if (describe) target.setAttribute("aria-describedby", [previous, id].filter(Boolean).join(" "));
    const place = () => {
      const rect = el.getBoundingClientRect();
      const x = rect.left + (rect.width - tip.offsetWidth) / 2;
      const above = rect.top - tip.offsetHeight - 7;
      const y = above < 6 ? rect.bottom + 7 : above;
      tip.style.left = Math.max(6, Math.min(view.innerWidth - tip.offsetWidth - 6, x)) + "px";
      tip.style.top = Math.max(6, Math.min(view.innerHeight - tip.offsetHeight - 6, y)) + "px";
    };
    const onScroll = (event: Event) => {
      // 履歴だけが動いたときは、入力欄にフォーカスがある説明まで消さない。
      const source = event.target;
      if (source === view || source === owner || (source instanceof Node && source.contains(el))) hide();
    };
    const outside = (e: Event) => { if (!el.contains(e.target as Node)) hide(); };
    const other = (e: Event) => { if ((e as CustomEvent).detail !== id) hide(); };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      hide();
      // 「止める · Esc」のように Esc そのものを案内している間は、押した Esc を案内どおりに働かせる。
      if (target.getAttribute("aria-keyshortcuts") === "Escape") return;
      // フォーカスを移した直後にも、Esc 1回で開いた欄やダイアログを閉じられるようにする。
      // 入れ子のポータルから来るEscは、前面のダイアログが先に扱う。
      if (owner.querySelector("dialog[open]") || !el.getClientRects().length ||
          el.closest("[data-overlay=true], [data-left-floats=true] .crew-list")) return;
      e.preventDefault();
      e.stopPropagation();
    };
    place();
    view.addEventListener("resize", place);
    view.addEventListener("scroll", onScroll, true);
    owner.addEventListener("pointerdown", outside, true);
    owner.addEventListener(OPEN, other);
    view.addEventListener("keydown", escape, true);
    return () => {
      lastClosedAt = performance.now();
      view.removeEventListener("resize", place);
      view.removeEventListener("scroll", onScroll, true);
      owner.removeEventListener("pointerdown", outside, true);
      owner.removeEventListener(OPEN, other);
      view.removeEventListener("keydown", escape, true);
      if (describe) {
        if (previous) target.setAttribute("aria-describedby", previous);
        else target.removeAttribute("aria-describedby");
      }
    };
  }, [visible, text, hide, id]);
  return <span ref={anchor} className={"crew-hint " + className}
    tabIndex={disabled ? 0 : undefined} aria-disabled={disabled || undefined}
    aria-label={disabled ? text : undefined}
    onPointerEnter={(e) => {
      if (e.pointerType === "touch") return;
      cancel();
      if (performance.now() - lastClosedAt < REOPEN_WINDOW_MS) show();
      else timer.current = setTimeout(show, OPEN_DELAY_MS);
    }}
    onPointerLeave={(e) => { if (e.pointerType !== "touch") hide(); }}
    onPointerDown={(e) => {
      longPress.current = false;
      hide();
      if (e.pointerType === "touch") {
        if (disabled) show();
        else timer.current = setTimeout(() => { longPress.current = true; show(); }, 450);
      }
    }}
    onPointerUp={cancel} onPointerCancel={hide}
    onContextMenu={(e) => { if (longPress.current) e.preventDefault(); }}
    onClickCapture={(e) => {
      if (longPress.current && e.detail) {
        longPress.current = false;
        e.preventDefault();
        e.stopPropagation();
      } else if (!disabled) hide();
    }}
    onFocus={(e) => {
      const focused = e.target instanceof Element ? e.target : e.currentTarget;
      // ポータルで開いた録音画面などのフォーカスで元の説明を再表示しない。
      if (e.currentTarget.contains(focused) && focused.matches(":focus-visible")) show();
    }}
    onBlur={hide}>
    {children}
    {visible && createPortal(<div role="tooltip" id={id} ref={popup} className="crew-tooltip">{text}</div>,
      anchor.current?.closest("dialog[open]") ?? anchor.current?.ownerDocument.body ?? document.body)}
  </span>;
}

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { label: string; hint?: string };
export const ChatButton = forwardRef<HTMLButtonElement, Props>(function ChatButton(
  { label, hint, className = "", disabled, ...props }, ref,
) {
  return <ChatHint text={hint && hint !== label ? label + " · " + hint : label} disabled={disabled}>
    <button {...props} ref={ref} type="button" disabled={disabled} aria-label={label}
      className={"crew-icon-button " + className} />
  </ChatHint>;
});
