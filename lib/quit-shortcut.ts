import type { ShortcutSystem } from "./shortcuts";

// T3 Code 64fe9a63 apps/desktop/src/window/QuitHold.ts の長押し、2回押しと繰り返し待ちを移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export const HOLD_MS = 1200;
export const DOUBLE_MS = 500;
const RELEASE_MS = 600;
const REPEAT_GAP = 2;
export type QuitMode = "hold" | "double-click" | "direct";
export type QuitHint = "hold" | "again" | "ready";
export function quitMode(value: unknown): QuitMode {
  return value === "double-click" || value === "direct" ? value : "hold";
}

type Input = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat" | "type" | "isComposing" | "keyCode" | "defaultPrevented" | "preventDefault">;
type Options = {
  system: ShortcutSystem;
  mode: QuitMode;
  notify: (hint: QuitHint | null) => void;
  quit: () => void;
};

export function makeQuitShortcutHandler({ system, mode, notify, quit }: Options) {
  const mac = system === "mac";
  const modifier = mac ? "meta" : "control";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let heldSince: number | undefined;
  let lastPress: number | undefined;
  let lastRepeat: number | undefined;
  let ready = false;
  let visible = false;

  function hint(state: QuitHint) {
    visible = true;
    notify(state);
  }
  function reset() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    lastRepeat = heldSince = lastPress = undefined;
    ready = false;
    if (visible) notify(null);
    visible = false;
  }
  function finish() {
    reset();
    quit();
  }
  function after(ms: number, action: () => void) {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(action, ms);
  }

  function handle(e: Input) {
    const key = e.key.toLowerCase();
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey ||
        (mac ? e.ctrlKey : e.metaKey)) return reset();
    const now = performance.now();
    if (key === modifier) {
      if (e.type === "keyup" && heldSince !== undefined && !ready) reset();
      return;
    }
    if (key !== "q") {
      if (e.type === "keydown") reset();
      return;
    }
    if (e.type === "keyup") {
      if (heldSince === undefined) return;
      // キーの自動反復を切った環境でも、実際のキーを離したときに長さを確認できる。
      if (ready || (mode === "hold" && (mac ? e.metaKey : e.ctrlKey) && now - heldSince >= HOLD_MS)) return finish();
      heldSince = lastRepeat = undefined;
      const remaining = lastPress === undefined ? 0 : DOUBLE_MS - (now - lastPress);
      if (remaining <= 0) return reset();
      hint("again");
      after(remaining, reset);
      return;
    }
    if (e.type !== "keydown" || !(mac ? e.metaKey : e.ctrlKey)) return reset();
    e.preventDefault();
    if (e.repeat) {
      if (mode !== "hold" || heldSince === undefined) return;
      const cadence = lastRepeat === undefined ? 0 : now - lastRepeat;
      lastRepeat = now;
      if (now - heldSince < HOLD_MS) return;
      // macOS では Command を押したまま Q を放すと keyup が来ない場合がある。
      // 実際の反復を確認したときだけ、次のアプリにキーを流さないよう反復が止まるのを待つ。
      if (!ready) hint("ready");
      ready = true;
      after(Math.max(RELEASE_MS, cadence * REPEAT_GAP), finish);
      return;
    }
    if (mode === "direct" || (lastPress !== undefined && now - lastPress <= DOUBLE_MS)) {
      return finish();
    }
    reset();
    heldSince = lastPress = now;
    if (mode === "double-click") {
      hint("again");
      after(DOUBLE_MS, reset);
    } else {
      hint("hold");
      // 一度押しただけ、またはキーを見失った場合は時間が来ても終了しない。
      after(HOLD_MS + RELEASE_MS, reset);
    }
  }

  return { handle, reset };
}

export type NativeQuitRisk = "agent" | "terminal" | "preview";
export type QuitRisk = NativeQuitRisk | "draft" | "edits" | "video" | "editor" | "unknown";
export function nativeRisks(value: unknown): NativeQuitRisk[] | null {
  if (value === null) return null;
  if (!Array.isArray(value) || value.length > 3 || new Set(value).size !== value.length || value.includes(undefined) ||
      value.some((v) => v !== "agent" && v !== "terminal" && v !== "preview")) {
    throw Error("QUIT_UNKNOWN");
  }
  return value;
}
