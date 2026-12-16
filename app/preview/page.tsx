"use client";

import { Suspense } from "react";
import { useTranslation } from "@/lib/i18n";
import { PreviewWindow } from "@/components/PreviewWindow";

export const dynamic = "force-static";

export default function PreviewPage() {
  const { t } = useTranslation();
  return (
    <Suspense
      fallback={
        <div className="h-screen w-screen flex items-center justify-center text-[12px] text-neutral-500">
          {t("previewPane.loading")}
        </div>
      }
    >
      <PreviewWindow />
    </Suspense>
  );
}
