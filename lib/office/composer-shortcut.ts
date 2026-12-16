import { flushSync } from "react-dom";
import type { ShortcutAction } from "../shortcuts";
import type { AppSettings } from "../types";
import { dispatchVoiceKey } from "../voice/shortcut";
import { openThreadFind } from "./thread-find";

export type ComposerOptions = Pick<AppSettings, "voiceInput" | "windowCapture">;

export function openOverlay(owner: Document, exceptPalette = false) {
  return Array.from(owner.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"]'))
    .some((el) => el.getClientRects().length && !(exceptPalette && el.hasAttribute("data-command-palette")));
}

// 一つの会話を二つの窓で開いていても、実際にキーを押した窓の入力欄だけで受け取る。
export function handleComposerKey(owner: Document, event: KeyboardEvent, action: ShortcutAction,
  settings: ComposerOptions, exceptPalette = false): boolean {
  const input = event.target;
  if (action === "dictation" && input instanceof Element && input.closest("dialog[data-voice-dialog][open]")) {
    dispatchVoiceKey(event);
    return true;
  }
  if (action === "modelPicker") {
    const menu = owner.querySelector("dialog[data-model-menu][open]");
    if (!menu && openOverlay(owner)) return true;
    if (!menu && input instanceof Element && (input.closest(".unicrew-review, .unicrew-side, [data-key-region=terminal]") ||
      (!input.closest("[data-chat-composer]") && input.closest("input, textarea, select, [contenteditable]")))) return true;
    const toggles = (menu ?? owner).querySelectorAll<HTMLButtonElement>(menu
      ? "button[data-model-cancel]" : "[data-chat-composer] button[data-model-trigger]");
    const visible = Array.from(toggles).filter((item) => !item.disabled && item.getClientRects().length);
    if (visible.length === 1) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) visible[0].click();
    }
    return true;
  }
  if (openOverlay(owner, exceptPalette)) return true;
  if (action === "threadFind") {
    // 端末・内蔵ブラウザー・資料にある検索と競合させない。
    if (input instanceof Element && input.closest(".unicrew-review, .unicrew-side, [data-key-region=terminal]")) return true;
    if (openThreadFind(owner)) { event.preventDefault(); event.stopPropagation(); }
    return true;
  }
  if (action === "dictation") {
    if (settings.voiceInput === "local") dispatchVoiceKey(event);
    return true;
  }
  if (action !== "capture") return false;
  if (settings.windowCapture !== true || !(input instanceof HTMLTextAreaElement) ||
      input.disabled || input.readOnly || input !== owner.activeElement) return true;
  const trigger = input.closest("[data-chat-composer]")?.querySelector<HTMLButtonElement>("button[data-attach]:not(:disabled)");
  if (!trigger?.getClientRects().length) return true;
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat) return true;
  // 同じキー操作の中で確認画面を開いて、窓の選択へ進む。
  flushSync(() => trigger.click());
  const dialog = owner.getElementById(trigger.getAttribute("aria-controls") ?? "");
  dialog?.querySelector<HTMLButtonElement>("button[data-capture]:not(:disabled)")?.click();
  return true;
}
