"use client";

import { useRef, useState } from "react";
import { FileDown } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { isTauri } from "@/lib/tauri";
import { showToast } from "@/lib/toast";

/** 見ているファイル（content があれば編集中の文）を、選んだ場所に新しく残す。元のファイルは変えない。 */
export default function FileCopyButton({ file, workspace, content, disabled, marked, onMessage = showToast }: {
  file: string;
  workspace: string | null;
  content?: () => string;
  disabled?: boolean;
  /** 画像に、まだ保存していない書き込みがあるか。写すのは元の画像なので、入らないことを知らせる。 */
  marked?: () => boolean;
  /** 知らせの置き場が無い別窓では、呼ぶ側で文を出す。 */
  onMessage?: (message: string, kind: "info" | "error") => void;
}) {
  const { t, locale } = useTranslation();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  if (!isTauri()) return null;
  const ext = /[^\\/](\.[^.\\/]+)$/.exec(file)?.[1];

  const save = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    const plain = !!marked?.();
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const done = await invoke<boolean>("save_file_copy", {
        file, workspace, content: content?.() ?? null, english: locale === "en",
      });
      if (done === true) onMessage(t(plain ? "fileCopy.unmarked" : "fileCopy.saved"), "info");
      else if (done !== false) throw Error("COPY_WRITE");
    } catch (error) {
      const code = String(error);
      console.warn("別名で保存できませんでした", error);
      onMessage(code.includes("COPY_EXISTS") ? t("export.exists") :
        /REVIEW_SIZE|COPY_LIMIT/.test(code) ? t("fileCopy.limit") :
        code.includes("COPY_NAME") && ext ? t("fileCopy.name", { ext }) : t("export.error"), "error");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  return <button type="button" data-file-copy="" disabled={disabled || busy} aria-busy={busy}
    className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1.5 text-xs text-[var(--color-text)] hover:bg-[var(--color-bg)] disabled:opacity-50"
    onClick={() => void save()}>
    <FileDown size={14} aria-hidden />{t("fileCopy.save")}
  </button>;
}
