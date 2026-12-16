"use client";

import { useTranslation } from "@/lib/i18n";

/**
 * 製品名の横に付ける「ベータ」の小さな印。
 * 名前の文字そのもの（UNICREW）は変えず、横に添えるだけにする。
 * 外すときはこの部品の呼び出しを消すだけで戻る。
 */
export function BetaBadge({ className = "" }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <span
      className={`ml-1.5 inline-flex items-center rounded-full border border-[var(--color-accent)] px-1.5 py-px text-[10px] font-semibold leading-none text-[var(--color-accent)] align-middle ${className}`}
    >
      {t("app.beta")}
    </span>
  );
}
