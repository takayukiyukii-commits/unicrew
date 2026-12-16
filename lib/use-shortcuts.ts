"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { resolveBindings, SHORTCUT_CHANGED, shortcutKey, shortcutSystem, type ShortcutSystem } from "./shortcuts";

function listen(refresh: () => void) {
  const storage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith("unicrew.shortcuts.v1.")) refresh();
  };
  window.addEventListener("storage", storage);
  window.addEventListener(SHORTCUT_CHANGED, refresh);
  return () => {
    window.removeEventListener("storage", storage);
    window.removeEventListener(SHORTCUT_CHANGED, refresh);
  };
}

const serverValue = () => null;
function useBindingList(key: string | null) {
  return useSyncExternalStore(listen, useCallback(() => {
    if (!key) return null;
    try {
      return localStorage.getItem(key);
    } catch {
      // JSON として読めない印を返し、設定に警告を出す。
      return "!";
    }
  }, [key]), serverValue);
}

export function useShortcuts(folder: string | null, system: ShortcutSystem = shortcutSystem()) {
  const common = useBindingList(shortcutKey(system));
  const local = useBindingList(folder ? shortcutKey(system, folder) : null);
  const bindings = useMemo(() => resolveBindings(common, local, system), [common, local, system]);
  return { system, common, local, bindings };
}
