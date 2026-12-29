"use client";

import { useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { chatLayout, panelFor, updatePanel, type ChatWidth, type Panels } from "@/lib/office/chat-layout";

/** ウィンドウ全幅ではなく、ファイルや端末を除いたチャットの幅を測る。 */
export function useChatLayout(id: string | null, mounted: boolean, active: boolean, beside: boolean,
  sidebar: Ref<() => void> | undefined, hideTerminal?: () => void, web?: boolean, column?: ChatWidth, threads = false) {
  const root = useRef<HTMLDivElement>(null);
  const leftOpener = useRef<HTMLButtonElement>(null);
  const [{ width, rem }, measure] = useState({ width: 0, rem: 16 });
  const [hideLeft, setHideLeft] = useState(false);
  const [floating, setFloating] = useState(false);
  const [panels, setPanels] = useState<Panels>({});
  const key = id ?? "";
  const panel = panelFor(panels, key, threads);
  const normal = chatLayout(width, rem, hideLeft, floating, panel, beside, undefined, column);
  // 関連スレッドを明示的に開いた時はブラウザと同じ本文の最小幅で並べる。
  const dock = web === undefined && threads && column !== "full" && !normal.room &&
    chatLayout(width, rem, hideLeft, floating, panel, beside, true).room;
  const layout = web !== undefined ? chatLayout(width, rem, hideLeft, floating, panel, beside, web)
    : dock ? { ...normal, room: true, right: panel.inlineOpen, overlay: false } : normal;
  const leftOpen = layout.left && layout.leftFloats;
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || !mounted || !active) return;
    const resize = () => {
      const width = el.clientWidth;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      if (width) measure((old) => old.width === width && old.rem === rem ? old : { width, rem });
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    const text = new MutationObserver(resize);
    text.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    return () => { observer.disconnect(); text.disconnect(); };
  }, [mounted, active]);
  const start = useRef(threads);
  useLayoutEffect(() => { start.current = threads; }, [threads]);
  // 開いたまま幅や会話を変えたとき、前の会話の重ね表示を持ち込まない。
  // 重ねた欄の中で「関連スレッド」を選んだだけ（threads が変わっただけ）では閉じない。
  useLayoutEffect(() => {
    setFloating(false);
    setPanels((prev) => updatePanel(prev, key, { popoverOpen: false }, start.current));
  }, [key, normal.leftFloats, normal.room, active]);
  const closeLeft = useCallback(() => {
    setFloating(false);
    requestAnimationFrame(() => leftOpener.current?.focus({ preventScroll: true }));
  }, []);
  const toggleLeft = useCallback(() => {
    if (layout.overlay) return;
    if (leftOpen) return closeLeft();
    if (layout.leftFloats) setFloating(true);
    else setHideLeft((v) => !v);
    requestAnimationFrame(() => (root.current?.querySelector<HTMLButtonElement>("[data-collapse-list]") ??
      leftOpener.current)?.focus({ preventScroll: true }));
  }, [layout.leftFloats, layout.overlay, leftOpen, closeLeft]);
  useImperativeHandle(sidebar, () => toggleLeft, [toggleLeft]);
  const prepareSide = useCallback(() => {
    setFloating(false);
    if (beside) hideTerminal?.();
  }, [beside, hideTerminal]);
  const setSideOpen = useCallback((show: boolean) => {
    if (show) prepareSide();
    setPanels((prev) => updatePanel(prev, key, dock ? { inlineOpen: show, popoverOpen: false }
      : beside && show ? { inlineOpen: true, popoverOpen: true }
      : normal.room ? { inlineOpen: show } : { popoverOpen: show }, threads));
  }, [normal.room, key, beside, prepareSide, dock, threads]);
  const keepSideVisible = () => {
    if (dock || normal.room || (column !== "full" && chatLayout(width,rem,hideLeft,floating,panel,beside,true).room)) {
      setPanels(prev => updatePanel(prev, key, { inlineOpen: true, popoverOpen: dock }, threads));
    }
  };
  useLayoutEffect(() => {
    if (!leftOpen) return;
    const target = root.current?.querySelector<HTMLElement>("[data-key-region=sidebar]");
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || e.defaultPrevented ||
          // 取得中にボタンが無効になると、Esc の宛先が body になる。
          // サイドバー外のポータルも含め、開いているダイアログを優先する。
          document.querySelector("dialog[open]")) return;
      if (e.target !== document.body && !target?.contains(e.target as Node)) return;
      e.preventDefault();
      closeLeft();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [leftOpen, closeLeft]);
  return { root, measured: width > 0, layout, leftOpener, leftOpen, toggleLeft, closeLeft, setSideOpen, prepareSide, keepSideVisible,
    /** 資料の欄を会話の横に並べられるか。layout.room は、内蔵ブラウザーや関連スレッドを並べるときの、もっと狭い幅でも真になる。 */
    sideRoom: normal.room };
}
