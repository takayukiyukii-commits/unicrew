"use client";

/**
 * 貼り付けに見えない文字が入っていたときの確認（2026-12-13 段1・親の計画 4.5 U）。
 *
 * - 使い方：`const choice = await askPasteGuard(text, hits)` → "strip"（消して貼る）／"keep"（そのまま貼る）／"cancel"
 * - 画面に1つだけ `<PasteGuardHost />` を置く（app/page.tsx）。置いていないときは聞かずに "keep"（今までどおり貼る）
 * - 主ボタン：タグ文字・向きを変える文字があれば［消して貼る］、幅ゼロなどだけなら［そのまま貼る］（Codex の見直し R12）
 * - タグ文字に隠れた英数字は、読める形にして見せる（AI には送らない）
 */

import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { codePointLabel, decodeTagText, recommendStrip, type HiddenHit } from "@/lib/hidden-chars";

export type PasteChoice = "strip" | "keep" | "cancel";

interface Request {
  text: string;
  hits: HiddenHit[];
  resolve: (c: PasteChoice) => void;
}

let host: ((r: Request) => void) | null = null;

export function askPasteGuard(text: string, hits: HiddenHit[]): Promise<PasteChoice> {
  if (!host) return Promise.resolve("keep");
  const show = host;
  return new Promise((resolve) => show({ text, hits, resolve }));
}

export function PasteGuardHost() {
  const { t } = useTranslation();
  const [req, setReq] = useState<Request | null>(null);

  useEffect(() => {
    host = (r) => setReq((cur) => {
      // 前の確認が残っていたら「やめる」で閉じてから新しいものを出す
      cur?.resolve("cancel");
      return r;
    });
    return () => {
      host = null;
    };
  }, []);

  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        done("cancel");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req]);

  if (!req) return null;
  const strong = recommendStrip(req.hits);
  const hidden = decodeTagText(req.text);
  const kinds = Array.from(new Set(req.hits.map((h) => h.kind)));
  const sample = req.hits.slice(0, 6).map((h) => codePointLabel(h.codePoint)).join(" ");

  function done(c: PasteChoice) {
    req?.resolve(c);
    setReq(null);
  }

  const primary = strong ? "strip" : "keep";
  const btn = "px-3 py-1.5 rounded-lg text-[13px] font-semibold";
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="paste-guard-title">
      <div className="w-full max-w-md bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] rounded-2xl shadow-2xl border border-[var(--color-border)] overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--color-border)] flex items-start gap-2">
          <ShieldAlert size={20} className={strong ? "text-red-600 mt-0.5" : "text-amber-600 mt-0.5"} aria-hidden />
          <div>
            <div id="paste-guard-title" className="text-[14px] font-bold">{t("pasteGuard.title", { n: req.hits.length })}</div>
            <div className="text-[12px] text-[var(--color-muted)] mt-1 leading-relaxed">
              {strong ? t("pasteGuard.bodyStrong") : t("pasteGuard.bodyMild")}
            </div>
          </div>
        </div>
        <div className="px-5 py-3 text-[12px] space-y-1.5">
          <div>{t("pasteGuard.kinds")}：{kinds.map((k) => t(`pasteGuard.kind.${k}`)).join("・")}</div>
          <div className="font-mono text-[11px] text-[var(--color-muted)]">{sample}{req.hits.length > 6 ? " …" : ""}</div>
          {hidden && (
            <div className="rounded-md bg-red-50 border border-red-200 px-2 py-1.5 text-red-900">
              {t("pasteGuard.hiddenText")}<span className="font-mono break-all">「{hidden.slice(0, 200)}」</span>
            </div>
          )}
        </div>
        <div className="px-5 py-3 border-t border-[var(--color-border)] bg-[var(--color-surface)] flex flex-wrap justify-end gap-2">
          <button type="button" className={`${btn} hover:bg-[var(--color-panel,var(--color-bg))]`} onClick={() => done("cancel")}>{t("pasteGuard.cancel")}</button>
          <button
            type="button"
            autoFocus={primary === "keep"}
            className={primary === "keep" ? `${btn} bg-[var(--color-accent)] text-white` : `${btn} border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))]`}
            onClick={() => done("keep")}
          >
            {t("pasteGuard.keep")}
          </button>
          <button
            type="button"
            autoFocus={primary === "strip"}
            className={primary === "strip" ? `${btn} bg-[var(--color-accent)] text-white` : `${btn} border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))]`}
            onClick={() => done("strip")}
          >
            {t("pasteGuard.strip")}
          </button>
        </div>
      </div>
    </div>
  );
}
