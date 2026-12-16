"use client";

import { useRef, useState } from "react";
import { FilePenLine } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { editorName, openPreferredEditor, type EditorId } from "@/lib/document-open";
import { editorSupports } from "@/lib/file-link";

export default function OpenInEditorButton({ file, editor, onStart, onError, disabled, showName }: {
  file: string;
  editor?: EditorId;
  onStart?: () => void;
  onError: (error: unknown) => void;
  disabled?: boolean;
  showName?: boolean;
}) {
  const { t } = useTranslation();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  if (!editorSupports(file) || /^https?:/i.test(file)) return null;
  const name = editorName(editor);
  const label = t("preferred.choose") + " (" + name + ")";
  return <button type="button" data-open-preferred aria-label={label} title={label} disabled={disabled || busy}
    className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1.5 text-xs text-[var(--color-text)] hover:bg-[var(--color-bg)] disabled:opacity-50"
    onClick={() => {
      if (lock.current) return;
      lock.current = true;
      setBusy(true);
      onStart?.();
      void openPreferredEditor(file, editor).catch(onError).finally(() => {
        lock.current = false;
        setBusy(false);
      });
    }}>
    <FilePenLine size={14} aria-hidden />{showName && name}
  </button>;
}
