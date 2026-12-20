"use client";

import { useEffect, useRef, useState } from "react";
import { Markdown } from "./Markdown";
import { Sparkles, X } from "lucide-react";
import { fetchWhatsNew, markWhatsNewSeen, UNICREW_VERSION } from "@/lib/whatsnew";
import { useTranslation } from "@/lib/i18n";

interface Props {
  open: boolean;
  onClose: () => void;
}

export function WhatsNewModal({ open, onClose }: Props) {
  const { t, locale } = useTranslation();
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    el.showModal();
    return () => el.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    fetchWhatsNew(UNICREW_VERSION, locale)
      .then((md) => {
        if (cancelled) return;
        setContent(md);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, locale]);

  if (!open) return null;

  const close = () => {
    if (content && !loading) markWhatsNewSeen();
    onClose();
  };

  return (
    <dialog
      ref={dialog}
      data-release-notes={UNICREW_VERSION}
      className="m-auto w-full max-w-2xl border-0 bg-transparent p-3 backdrop:bg-black/40"
      onCancel={(event) => { event.preventDefault(); close(); }}
      aria-label={t("whatsNew.dialogLabel")}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="w-full max-w-2xl bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] rounded-2xl shadow-2xl border border-[var(--color-border)] overflow-hidden flex flex-col max-h-[85vh]">
        <div className="px-6 py-4 border-b border-[var(--color-border)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles size={18} className="text-[var(--color-accent)]" />
            <div>
              <div className="text-[15px] font-bold tracking-tight">
                {t("whatsNew.title", { version: UNICREW_VERSION })}
              </div>
              <div className="text-[11.5px] text-[var(--color-muted)]">
                {t("whatsNew.subtitle")}
              </div>
            </div>
          </div>
          <button
            onClick={close}
            className="p-1.5 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)]"
            aria-label={t("whatsNew.closeHint")}
            title={t("whatsNew.closeHint")}
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto unicrew-scroll px-6 py-4">
          {loading && (
            <div className="text-[12px] text-[var(--color-muted)] py-6 text-center">
              {t("whatsNew.loading")}
            </div>
          )}
          {!loading && !content && (
            <div className="text-[12px] text-[var(--color-muted)] py-6 text-center">
              {t("whatsNew.notFound")}
            </div>
          )}
          {!loading && content && (
            <div className="prose prose-sm max-w-none unicrew-md">
              <Markdown>{content}</Markdown>
            </div>
          )}
        </div>

        <div className="px-6 py-3 border-t border-[var(--color-border)] flex items-center justify-end gap-2 bg-[var(--color-surface)]">
          <button
            onClick={close}
            className="px-3 py-1.5 rounded-md bg-[var(--color-accent)] text-white text-[12.5px] font-medium hover:opacity-90"
          >
            {t("whatsNew.closeCta")}
          </button>
        </div>
      </div>
    </dialog>
  );
}
