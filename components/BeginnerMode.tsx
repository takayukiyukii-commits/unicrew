"use client";

import { ArrowLeft } from "lucide-react";
import { useTranslation } from "@/lib/i18n";

export function BeginnerMode({ onReturnToChat }: { onReturnToChat: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="shrink-0 border-b border-[var(--color-border)] bg-white px-4 py-2">
      <button type="button" onClick={onReturnToChat} className="flex items-center gap-2 text-sm text-[var(--color-accent)] hover:underline">
        <ArrowLeft size={16} aria-hidden="true" />
        {t("office.returnToChat")}
      </button>
    </div>
  );
}
