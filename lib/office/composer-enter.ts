// T3 Code 64fe9a63 apps/web/src/composer-logic.ts の composerRequiresModifier と
// composerSubmissionIntentForKey の Enter 判定を、既存の保存値と入力欄に合わせた。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { shortcutSystem, type ShortcutSystem } from "../shortcuts";
import type { AppSettings } from "../types";

export type SendSetting = AppSettings["ctrlEnterToSend"];
type EnterKey = Pick<KeyboardEvent, "key" | "code" | "keyCode" | "isComposing" | "shiftKey" |
  "ctrlKey" | "metaKey" | "altKey" | "repeat" | "defaultPrevented">;

export function sendMode(saved: SendSetting) {
  if (saved === "multiline") return "multiline";
  // 古い true を保つ。壊れた保存値でも Enter だけで送らない。
  return saved === undefined || saved === false ? "enter" : "ctrl";
}

export function composerRequiresModifier(saved: SendSetting, prompt: string) {
  const mode = sendMode(saved);
  return mode === "ctrl" || (mode === "multiline" && /[\r\n]/.test(prompt));
}

// 「複数行」は画面上の折り返しを含まない。末尾の改行は入力中の一行として数える。
export function composerEnter(event: EnterKey, saved: SendSetting, prompt: string) {
  if (event.key !== "Enter" || event.defaultPrevented || event.shiftKey || event.altKey ||
      event.isComposing || event.keyCode === 229) return;
  const modified = event.ctrlKey || event.metaKey;
  if (!modified && (event.code === "" || composerRequiresModifier(saved, prompt))) return;
  // 押しっぱなしでは送信も改行も繰り返さない。
  return event.repeat ? "ignore" : "send";
}

export function sendModifier(system: ShortcutSystem = shortcutSystem()) {
  return system === "mac" ? "Cmd+Enter" : "Ctrl+Enter";
}

export function sendKeyAria(saved: SendSetting, prompt: string, system: ShortcutSystem = shortcutSystem()) {
  if (!composerRequiresModifier(saved, prompt)) return "Enter";
  return system === "mac" ? "Meta+Enter" : "Control+Enter";
}
