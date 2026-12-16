"use client";

import { useEffect, useState } from "react";
import { applyReading, editorOptions } from "@/lib/reading";
import { applyTextScale, normalizeTextScale } from "@/lib/appearance";
import { loadSettings } from "@/lib/storage";

/**
 * プレビュー・エディタの別窓にも、設定の「文字の大きさ」を当てる（拡大は窓ごとに効くため）。
 * 起動時に1回当て、メインの窓で設定を変えたら（localStorage の storage の知らせで）追いかける。
 */
export function useWindowTextScale() {
  const [text, setText] = useState(() => editorOptions({}));
  useEffect(() => {
    const apply = () => {
      const next = loadSettings();
      applyTextScale(normalizeTextScale(next.appearance?.textScale));
      applyReading(document.documentElement, next);
      const options = editorOptions(next);
      setText((old) => old.fontFamily === options.fontFamily && old.fontSize === options.fontSize &&
        old.wordWrap === options.wordWrap ? old : options);
    };
    apply();
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key.startsWith("unicrew.settings")) apply();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  return text;
}
