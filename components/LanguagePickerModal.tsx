"use client";

/**
 * 初回起動時の言語選択（2026-12-13 段1で作り直し）。
 *
 * - localStorage に `unicrew.locale` が未設定なら表示（page.tsx が Walkthrough より前に出す）
 * - 見出しは英語＋日本語。新しく使う人の画面は英語で始まる（lib/locales.ts）
 * - 🚨 押した1回で切り替えて次へ進む（「選ぶ→続ける」の2回をやめた）
 * - 並びは OS の言語が先頭。選べるのは訳がある言語だけ（名簿は11言語）
 */

import { Globe, ChevronRight } from "lucide-react";
import { setLocale, t, type Locale } from "@/lib/i18n";
import { selectableLocales } from "@/lib/locales";

interface Props {
  open: boolean;
  onClose: () => void;
}

export function LanguagePickerModal({ open, onClose }: Props) {
  if (!open) return null;
  const osLang = typeof navigator === "undefined" ? null : navigator.language;
  const choices = selectableLocales(osLang);

  const pick = (code: Locale) => {
    setLocale(code);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Language / 言語"
    >
      <div className="w-full max-w-md bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)] rounded-2xl shadow-2xl border border-[var(--color-border)] overflow-hidden">
        <div className="px-6 py-5 border-b border-[var(--color-border)] flex items-center gap-2">
          <Globe size={20} className="text-[var(--color-accent)]" aria-hidden />
          <div>
            <div className="text-[15px] font-bold tracking-tight">Choose your language / 言語を選んでください</div>
            <div className="text-[11.5px] text-[var(--color-muted)] mt-0.5">
              {t("languagePicker.subtitle", "en")}
              <br />
              {t("languagePicker.subtitle", "ja")}
            </div>
          </div>
        </div>

        <div className="px-6 py-5 space-y-2">
          {choices.map((c, i) => (
            <button
              key={c.code}
              type="button"
              autoFocus={i === 0}
              onClick={() => pick(c.code as Locale)}
              className="w-full flex items-center justify-between gap-3 px-4 py-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] text-left transition hover:border-[var(--color-accent)] hover:bg-[var(--color-picked)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            >
              <div>
                <div className="text-[14px] font-semibold text-[var(--color-text)]">{c.nativeName}</div>
                {c.englishName !== c.nativeName && (
                  <div className="text-[11.5px] text-[var(--color-muted)]">{c.englishName}</div>
                )}
              </div>
              <ChevronRight size={16} className="text-[var(--color-muted)]" aria-hidden />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
