"use client";

// T3 Code 64fe9a63 apps/web/src/components/files/FontViewer.tsx の読込時間と隔離表示。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { fontData, fontSample } from "@/lib/documents/font";

export function FontPreview({ file, bytes }: { file: string; bytes: ArrayBuffer }) {
  const { t, locale } = useTranslation();
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const [custom, setCustom] = useState("");
  const [draft, setDraft] = useState("");
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    const update = () => setDark(getComputedStyle(root).colorScheme === "dark");
    const changes = new MutationObserver(update);
    changes.observe(root, { attributes: true, attributeFilter: ["style", "class"] });
    update();
    return () => changes.disconnect();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => { controller.abort(); setError("doc.slow"); }, 30_000);
    void fontData(file, bytes, signal).then((data) => {
      if (!signal.aborted) setSource(data);
    }, (err) => {
      if (!signal.aborted) setError(err?.message === "REVIEW_SIZE" ? "fileLimits.font" : "font.invalid");
    }).finally(() => clearTimeout(timer));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [file, bytes]);
  const phrase = custom || t("font.phrase");
  const heading = t("font.title");
  const html = useMemo(() => source ? fontSample(source, phrase, heading, locale, dark) : "", [source, phrase, heading, locale, dark]);
  if (error) return <p className="p-3" role="alert">{t(error)}</p>;
  if (!html) return <p className="p-3" role="status">{t("doc.load")}</p>;
  return <div data-font-preview="" className="flex h-full min-w-0 flex-col gap-1 text-xs text-[var(--color-text)]">
    <form className="flex max-h-[40%] flex-wrap items-center gap-1 overflow-auto p-1"
      onSubmit={(event) => {
        event.preventDefault();
        setCustom(draft.trim());
      }}>
      <input aria-label={t("font.sample")} value={draft} onChange={(event) => setDraft(event.currentTarget.value)} autoComplete="off" maxLength={120} placeholder={t("font.sample")}
        className="min-w-0 flex-1 rounded-lg bg-[var(--color-surface)] px-2 py-1.5 text-[var(--color-text)] ring-1 ring-current/20" />
      <button className="rounded-lg p-1.5 font-medium hover:underline" type="submit">{t("font.apply")}</button>
      {(draft || custom) && <button className="rounded-lg p-1.5 hover:underline" type="button" onClick={() => { setDraft(""); setCustom(""); }}>{t("font.reset")}</button>}
    </form>
    <p className="px-2 text-[var(--color-muted)]">{t("font.fallback")}</p>
    <iframe title={heading} sandbox="" srcDoc={html} className="min-h-0 flex-1 border-0" />
  </div>;
}
