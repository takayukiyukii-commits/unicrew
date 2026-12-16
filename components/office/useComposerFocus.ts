"use client";

// T3 Code 64fe9a63 apps/web/src/components/chat/useFocusComposerOnThreadOpen.ts を移植し、
// 移さない場面と、会話を移るキーを残す印を加えた。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { useEffect, type RefObject } from "react";
import { openOverlay } from "@/lib/office/composer-shortcut";
import { noticeWindow } from "@/lib/notice-window";

// 打っている途中の場所と、会話の外で読んでいる場所からは移さない。
const busy = "input, textarea, [contenteditable]:not([contenteditable=false]), iframe, .xterm, " +
  "[data-key-region=terminal], .unicrew-side, .unicrew-review, .monaco-editor";

function canFocus(el: HTMLTextAreaElement) {
  const owner = el.ownerDocument;
  return owner.activeElement !== el &&
    !!el.getClientRects().length && !el.closest("[inert]") &&
    // 同じ会話を二つの窓で開けるので、使っている窓の欄だけに入れる。
    (noticeWindow() ?? document) === owner &&
    // 指で触る端末では、画面のキーボードが出て会話が隠れる。
    !owner.defaultView?.matchMedia?.("(pointer: coarse)").matches &&
    !openOverlay(document) && (owner === document || !openOverlay(owner)) &&
    !owner.activeElement?.closest(busy);
}

/** 会話を開いたとき1回だけ、入力欄の文末にカーソルを入れる。 */
export function useComposerFocus(box: RefObject<HTMLTextAreaElement | null>, conversation: string) {
  useEffect(() => {
    const el = box.current;
    const view = el?.ownerDocument.defaultView;
    if (!el || !view) return;
    // 本人が触るまでは、続けて別の会話へ移るキーを文字の入力より優先する（lib/office/navigation.ts）。
    const touched = (event?: Event) => {
      const key = event as KeyboardEvent | undefined;
      if (event?.type === "keydown" && (key!.ctrlKey || key!.metaKey || key!.key === "Shift")) return;
      // ほかのアプリの窓へ移っただけなら、カーソルはこの欄に残っている。戻った後も続けて移れるようにする。
      if (event?.type === "blur" && el.ownerDocument.activeElement === el) return;
      delete el.dataset.untouched;
      for (const name of events) el.removeEventListener(name, touched);
    };
    const events = ["keydown", "input", "pointerdown", "blur"] as const;
    // 窓や引き出しを閉じた後の戻し先が決まってから動かす。
    const frame = view.requestAnimationFrame(() => {
      if (!canFocus(el)) return;
      el.focus({ preventScroll: true });
      // 使えない欄には入らない。
      if (el.ownerDocument.activeElement !== el) return;
      el.setSelectionRange(el.value.length, el.value.length);
      el.scrollTop = el.scrollHeight;
      el.dataset.untouched = "";
      for (const name of events) el.addEventListener(name, touched);
    });
    return () => { view.cancelAnimationFrame(frame); touched(); };
  }, [box, conversation]);
}
