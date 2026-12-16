"use client";

import { useEffect } from "react";
import { followOutsideLinks } from "@/lib/outside-links";
import { t } from "@/lib/i18n";
import { isTauri } from "@/lib/tauri";
import { showToast } from "@/lib/toast";

/** 外のページへのリンクを、いつも使っているブラウザで開く。 */
export function OutsideLinks() {
  useEffect(() => isTauri() ? followOutsideLinks(window) : undefined, []);
  // 右クリックの「新しいウィンドウで開く」は、Rust が断って知らせてくる。
  useEffect(() => {
    if (!isTauri()) return;
    const off = import("@tauri-apps/api/event").then(({ listen }) => listen("outside-window", () => showToast(t("web.newWindow"))));
    off.catch((e) => console.warn("外のリンクの知らせを受け取れません", e));
    return () => { void off.then((stop) => stop(), () => undefined); };
  }, []);
  return null;
}
