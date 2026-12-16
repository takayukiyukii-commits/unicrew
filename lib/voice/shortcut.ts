// T3 Code 64fe9a63 apps/web/src/speech/useDictationShortcut.ts のキーを離した時の判定。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export type VoiceShortcutMode = "auto" | "hold" | "toggle";
export function finishOnRelease(mode: VoiceShortcutMode, elapsed: number) {
  return mode === "hold" || (mode === "auto" && elapsed >= 300);
}

// ダイアログが開く前にキーを離しても取りこぼさない。次の録音には引き継がない。
export function captureVoiceHold(event: KeyboardEvent, mode: VoiceShortcutMode) {
  const view = event.target instanceof HTMLElement ? event.target.ownerDocument.defaultView ?? window : window;
  const started = performance.now();
  const controller = new AbortController();
  const key = event.code || event.key;
  const modifiers = ["Control", "Meta", "Shift"].filter((k) => event.getModifierState(k));
  const release = (up?: KeyboardEvent) => {
    if (up && (up.code || up.key) !== key && !modifiers.includes(up.key)) return;
    clear();
    if (finishOnRelease(mode, performance.now() - started)) controller.abort();
  };
  const blur = () => release();
  const clear = () => {
    view.removeEventListener("keyup", release, true);
    view.removeEventListener("blur", blur);
  };
  const listen = () => {
    if (mode === "toggle" || controller.signal.aborted) return;
    view.addEventListener("keyup", release, true);
    view.addEventListener("blur", blur);
  };
  listen();
  return { signal: controller.signal, clear, listen };
}

type Receiver = (e: KeyboardEvent) => void;
const listeners = new WeakMap<HTMLElement, Receiver>();

export function bindVoiceKey(element: HTMLElement, handle: Receiver) {
  listeners.set(element, handle);
  return () => { if (listeners.get(element) === handle) listeners.delete(element); };
}

// 他のウィンドウ・端末・見えていない入力欄に音声を送らない。
export function dispatchVoiceKey(event: KeyboardEvent) {
  const target = event.target;
  if (!(target instanceof HTMLElement) || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  const current = target.closest<HTMLElement>("dialog[data-voice-dialog][open]");
  if (!current && (target.ownerDocument.querySelector('dialog[open],[role="alertdialog"]') ||
      !(target instanceof HTMLTextAreaElement) || target.readOnly || target.disabled || target !== target.ownerDocument.activeElement)) return;
  const owner = current ?? target.closest("[data-chat-composer]")?.querySelector<HTMLButtonElement>("button[data-testid=voice-input]:not(:disabled)");
  if (!owner || !owner.getClientRects().length) return;
  const send = listeners.get(owner);
  if (!send) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) send(event);
}
