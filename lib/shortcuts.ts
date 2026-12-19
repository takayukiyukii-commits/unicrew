import { projectKey } from "./project-settings";

// T3 Code 64fe9a63 packages/shared/src/keybindings.ts の会話・モデルの既定キー。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
// AI の切り替えは、プロバイダーを変更せず、割り当て済みの相手との会話を開く。
export const chatActions = ["back", "forward", "worktree", "previousAI", "nextAI", "copyReference", "branch"] as const;
export type ChatAction = typeof chatActions[number];
export const previewActions = ["previewIn", "previewOut", "previewReset", "previewFind", "previewAddress", "previewReload"] as const;
export type PreviewAction = typeof previewActions[number];
export function isPreviewAction(action: string): action is PreviewAction {
  return previewActions.some((item) => item === action);
}
export const shortcutActions = [...previewActions, ...chatActions, "modelPicker", "palette", "file", "preferred", "settings", "sidebar", "explorer", "terminal", "office", "new", "routines", "addons", "runner", "focus", "dictation", "capture", "regenerateTitle", "threadFind", "projectFind"] as const;
export type ShortcutAction = typeof shortcutActions[number];
export function isChatAction(action: ShortcutAction): action is ChatAction {
  return chatActions.some((value) => value === action);
}

export function ariaBinding(key?: string) {
  return key?.replace(/^Cmd\+/, "Meta+").replace(/^Ctrl\+/, "Control+");
}

export const shortcutPlaces = ["outside", "office", "terminal", "preview", "all"] as const;
export function officeShortcut(action: ShortcutAction) {
  return [...chatActions, "modelPicker", "new", "dictation", "capture", "regenerateTitle", "threadFind", "projectFind"].includes(action);
}

export type ShortcutPlace = typeof shortcutPlaces[number];
export type ShortcutView = "preview" | "office" | "terminal" | "past" | "addons" | "runner";
export type ShortcutSystem = "mac" | "pc";
export type Binding = { action: ShortcutAction; key: string; when: ShortcutPlace };
const VIEWS: ShortcutView[] = ["preview", "office", "terminal", "past", "addons", "runner"];
export const SHORTCUT_CHANGED = "unicrew:shortcuts-changed";

export function shortcutSystem(): ShortcutSystem {
  return typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform) ? "mac" : "pc";
}

export function shortcutKey(system: ShortcutSystem, folder?: string | null) {
  const scope = folder ? "project." + projectKey(folder, { caseInsensitive: /^[a-z]:[\\/]|^\\\\/i.test(folder) }) : "device";
  return "unicrew.shortcuts.v1." + system + "." + scope;
}

export function defaultBindings(system: ShortcutSystem): Binding[] {
  const mod = system === "mac" ? "Cmd+" : "Ctrl+";
  return [
    { action: "palette", key: mod + "K", when: "outside" },
    { action: "palette", key: mod + "Shift+P", when: "all" },
    { action: "back", key: mod + "[", when: "office" },
    { action: "forward", key: mod + "]", when: "office" },
    { action: "worktree", key: mod + "Shift+L", when: "office" },
    { action: "previousAI", key: mod + "Shift+ArrowUp", when: "office" },
    { action: "nextAI", key: mod + "Shift+ArrowDown", when: "office" },
    { action: "copyReference", key: mod + "Shift+C", when: "office" },
    { action: "branch", key: mod + "Shift+G", when: "office" },
    { action: "modelPicker", key: mod + "Shift+M", when: "office" },
    { action: "threadFind", key: mod + "F", when: "office" },
    { action: "projectFind", key: mod + "Shift+F", when: "office" },
    { action: "file", key: mod + "P", when: "outside" },
    { action: "preferred", key: mod + "Shift+O", when: "outside" },
    { action: "settings", key: mod + ",", when: "all" },
    { action: "sidebar", key: mod + "B", when: "outside" },
    { action: "terminal", key: mod + "J", when: "outside" },
    { action: "new", key: mod + "N", when: "office" },
    { action: "dictation", key: mod + "Shift+D", when: "office" },
    { action: "capture", key: mod + "Shift+E", when: "office" },
    { action: "previewIn", key: mod + "=", when: "preview" },
    { action: "previewOut", key: mod + "-", when: "preview" },
    { action: "previewReset", key: mod + "0", when: "preview" },
    { action: "previewFind", key: mod + "F", when: "preview" },
    { action: "previewAddress", key: mod + "L", when: "preview" },
    { action: "previewReload", key: mod + "R", when: "preview" },
    { action: "focus", key: "F6", when: "all" },
  ];
}

export function applies(when: ShortcutPlace, view: ShortcutView) {
  // ページ内の入力では会話と端末の割り当てを使わない。
  if (view === "preview") return when === "preview";
  return when === "all" || view === when || (when === "outside" && view !== "terminal");
}

// AltGr、変換中のキー、連打をアプリの操作に読み替えない。
export function eventKey(e: KeyboardEvent, system: ShortcutSystem): string | null {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.getModifierState?.("AltGraph")) return null;
  if (e.key === "F6" && !e.ctrlKey && !e.metaKey && !e.shiftKey) return "F6";
  const mac = system === "mac";
  if (mac ? (!e.metaKey || e.ctrlKey) : (!e.ctrlKey || e.metaKey)) return null;
  if (e.key === "+" || e.key === "=") return (mac ? "Cmd+" : "Ctrl+") + "=";
  if (!e.shiftKey && (e.key === "-" || e.key === "0")) return (mac ? "Cmd+" : "Ctrl+") + e.key;
  if (!e.shiftKey && (e.key === "[" || e.key === "]")) return (mac ? "Cmd+" : "Ctrl+") + e.key;
  if (e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) return (mac ? "Cmd+" : "Ctrl+") + "Shift+" + e.key;
  if (!/^[a-zA-Z,]$/.test(e.key) || (e.shiftKey && e.key === ",")) return null;
  return (mac ? "Cmd+" : "Ctrl+") + (e.shiftKey ? "Shift+" : "") + e.key.toUpperCase();
}

export type KeyProblem = { reason: "conflict" | "invalid" | "reserved"; index: number; other?: number };
export function checkBindings(data: unknown, system: ShortcutSystem): KeyProblem | null {
  if (!Array.isArray(data) || data.length > 64) return { reason: "invalid", index: 0 };
  const mod = system === "mac" ? "Cmd+" : "Ctrl+";
  for (let index = 0; index < data.length; index++) {
    const b = data[index];
    if (!b || typeof b !== "object" || Object.keys(b).sort().join(",") !== "action,key,when" ||
        !shortcutActions.includes(b.action) || !shortcutPlaces.includes(b.when) || typeof b.key !== "string" ||
        (b.key !== "F6" && !(b.key.startsWith(mod) && /^(?:,|\[|\]|[-=0]|Shift\+Arrow(?:Up|Down)|(?:Shift\+)?[A-Z])$/.test(b.key.slice(mod.length))))) {
      return { reason: "invalid", index };
    }
    const chord = b.key.slice(mod.length);
    // 編集、終了、会話の移動、ターミナルの入力を奪わない。
    if (isPreviewAction(b.action) !== (b.when === "preview") ||
      (b.when === "preview" && !/^(?:[-=0]|(?:Shift\+)?[A-Z])$/.test(chord)) ||
      (b.when !== "preview" && /^[-=0]$/.test(chord)) ||
      (officeShortcut(b.action) && b.when !== "office") || (b.key !== "F6" && (
      (/^(?:[ACFVWXYZQ]|Shift\+[ACFLVWXZQ])$/.test(chord) &&
        !(b.action === "previewFind" && chord === "F") && !(b.action === "threadFind" && chord === "F") && !(b.action === "projectFind" && chord === "Shift+F") &&
        !(b.action === "copyReference" && chord === "Shift+C") && !(b.action === "worktree" && chord === "Shift+L")) ||
      (/^(?:\[|\]|Shift\+Arrow(?:Up|Down))$/.test(chord) && !isChatAction(b.action)) ||
      (applies(b.when, "terminal") && chord !== "," && !chord.startsWith("Shift+"))))) {
      return { reason: "reserved", index };
    }
    const other = data.findIndex((prior, i) => i < index && b.key === prior.key &&
      VIEWS.some((view) => applies(b.when, view) && applies(prior.when, view)));
    if (other >= 0) return { reason: "conflict", index, other };
  }
  return null;
}

const RETIRED_ACTIONS: ReadonlySet<unknown> = new Set(["classic"]);

export function bindingsFrom(raw: string | null, system: ShortcutSystem) {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    // 外した画面（前のチャット）を開くキーだけを落とし、本人が決めたほかのキーは残す
    const data = Array.isArray(parsed) ? parsed.filter((b: unknown) =>
      !(b && typeof b === "object" && RETIRED_ACTIONS.has((b as { action?: unknown }).action))) : parsed;
    if (!checkBindings(data, system)) return data as Binding[];
  } catch {
    // 復元対象は無効な行が1件でもあれば一覧全体。壊れた内容は上書きしない。
  }
  return null;
}

export function resolveBindings(common: string | null, local: string | null, system: ShortcutSystem) {
  return bindingsFrom(local, system) ?? bindingsFrom(common, system) ?? defaultBindings(system);
}

export function shortcutFor(bindings: Binding[], action: ShortcutAction, view: ShortcutView) {
  return bindings.find((b) => b.action === action && applies(b.when, view))?.key;
}

export function matchShortcut(bindings: Binding[], e: KeyboardEvent, view: ShortcutView, system: ShortcutSystem) {
  const key = eventKey(e, system);
  if (!key) return;
  return bindings.find((b) => b.key === key && applies(b.when, view))?.action;
}

export async function saveBindings(system: ShortcutSystem, folder: string | null, common: string | null,
  local: string | null, next: Binding[] | null) {
  if (next && checkBindings(next, system)) return "invalid";
  const write = () => {
    const key = shortcutKey(system, folder);
    if (localStorage.getItem(shortcutKey(system)) !== common ||
        (folder && localStorage.getItem(key) !== local)) return "changed" as const;
    if (next) localStorage.setItem(key, JSON.stringify(next));
    else localStorage.removeItem(key);
    window.dispatchEvent(new Event(SHORTCUT_CHANGED));
    return "saved" as const;
  };
  return navigator.locks ? navigator.locks.request("unicrew.shortcuts", write) : write();
}
