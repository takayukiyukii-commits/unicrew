"use client";

import { useEffect, useId, useRef } from "react";
import { registerLockedPdf } from "@/lib/private-document";
import { useTranslation } from "@/lib/i18n";

export type UnlockRequest = { wrong: boolean; submit: (value: string) => void };

// 入力値はこの欄からその場で渡す。設定、会話、画面の状態には保持しない。
export function DocumentPassword({ request, onCancel }: { request: UnlockRequest; onCancel: () => void }) {
  const { t } = useTranslation();
  const hint = useId();
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => registerLockedPdf(form.current!, request.submit), [request]);
  return <form ref={form} autoComplete="off" className="mx-auto max-h-full max-w-sm space-y-2 overflow-auto p-3 text-sm text-[var(--color-text)]"
    onSubmit={(event) => {
      event.preventDefault();
      const field = event.currentTarget.querySelector("input")!;
      const value = field.value;
      field.value = "";
      request.submit(value);
    }}>
    <label className="block">{t("doc.password")}
      <input type="password" autoComplete="off" required aria-describedby={hint} autoCapitalize="none" spellCheck={false}
        className="mt-1 block w-full rounded-lg bg-[var(--color-surface)] px-3 py-2 text-[var(--color-text)] ring-1 ring-current/30" />
    </label>
    <p id={hint} className="text-xs">{t("doc.localOnly")}</p>
    {request.wrong && <p role="alert">{t("doc.wrong")}</p>}
    <div className="flex flex-wrap items-center justify-end gap-2">
      <button type="button" className="rounded-lg p-2 hover:underline" onClick={onCancel}>{t("common.cancel")}</button>
      <button type="submit" className="rounded-lg bg-[var(--color-text)] px-3 py-2 text-[var(--color-surface)]">{t("doc.unlock")}</button>
    </div>
  </form>;
}
