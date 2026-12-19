"use client";

/**
 * 設定の左の一覧と、設定を探す欄（2026-12-13 段1・設定の計画 順3・5）。
 * - 一覧は settings-registry の SETTINGS_SECTIONS から作る（手で書かない）
 * - 探すのは settings-search。名前は今の言語ともう一方の言語の両方で探す（「Language」でも「言語」でも届く）
 * - 🚨 探すだけ。見つけた設定をオンにしない（押すとその項目の場所へ移るだけ）
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import clsx from "clsx";
import { t as tAny, useTranslation } from "@/lib/i18n";
import { SETTINGS, SETTINGS_SECTIONS, type SettingsSectionId } from "@/lib/settings-registry";
import { nameCatalog } from "@/lib/display-names/catalog";
import { matchesName } from "@/lib/display-names/search";
import { searchSettings } from "@/lib/settings-search";

export function SettingsNav({
  active,
  hasProject,
  onJump,
}: {
  active: SettingsSectionId;
  hasProject: boolean;
  onJump: (section: SettingsSectionId, item?: string, query?: string) => void;
}) {
  const { t, locale, names } = useTranslation();
  const [q, setQ] = useState("");
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      const el = event.target instanceof Element ? event.target : null;
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
        event.altKey || event.shiftKey || el?.closest("[data-record-shortcut],dialog")) return;
      const find = event.key.toLowerCase() === "f" && event.ctrlKey !== event.metaKey;
      const slash = event.key === "/" && !event.ctrlKey && !event.metaKey &&
        !el?.closest("input,textarea,select,[contenteditable],[role=textbox]");
      if (!find && !slash) return;
      event.preventDefault();
      search.current?.focus();
      search.current?.select();
    };
    document.addEventListener("keydown", focusSearch);
    return () => document.removeEventListener("keydown", focusSearch);
  }, []);
  const other = locale === "ja" ? "en" : "ja";
  const hits = useMemo(() => {
    const results = searchSettings(q, (d) => [t(d.labelKey), tAny(d.labelKey, locale), tAny(d.labelKey, other)]);
    // 実際の設定を先に出し、名称の一致からも編集画面に移れるようにする。
    const editor = SETTINGS.find((d) => d.id === "displayNames");
    if (editor && q.trim() && !results.slice(0, 12).some((h) => h.def === editor) &&
      [...nameCatalog.keys()].some((id) => matchesName(id, locale, names, q))) {
      return [...results.slice(0, 11), { def: editor, score: 0 }];
    }
    return results;
  }, [q, locale, names, other, t]);

  return (
    <nav className="w-60 shrink-0 [overflow-wrap:anywhere] border-r border-[var(--color-border)] bg-[var(--color-surface)] flex flex-col min-h-0" aria-label={t("settings.title")}>
      <div className="p-2">
        <label className="flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] px-2 py-1.5 text-[var(--color-text)] focus-within:ring-2 focus-within:ring-current">
          <Search size={14} className="shrink-0 text-[var(--color-secondary-text)]" aria-hidden />
          <input
            ref={search}
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("settingsNav.searchPlaceholder")}
            aria-label={t("settingsNav.searchPlaceholder")}
            className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-[var(--color-secondary-text)]"
          />
        </label>
      </div>
      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {q.trim() ? (
          hits.length === 0 ? (
            <div className="px-2 py-3 text-[12px] text-[var(--color-secondary-text)]">{t("settingsNav.noResults")}</div>
          ) : (
            <ul className="space-y-0.5">
              {hits.slice(0, 12).map((h) => (
                <li key={h.def.id}>
                  <button
                    type="button"
                    onClick={() => { onJump(h.def.section, h.def.id, q); setQ(""); }}
                    className="w-full text-left rounded-md px-2 py-1.5 text-[12.5px] hover:bg-[var(--color-panel,var(--color-bg))]"
                  >
                    <div className="text-[var(--color-text)]">{t(h.def.labelKey)}</div>
                    <div className="text-[11px] text-[var(--color-secondary-text)]">
                      {t(SETTINGS_SECTIONS.find((s) => s.id === h.def.section)?.labelKey ?? "")}
                      {" · "}{t(h.def.store.kind === "project" ? "settingsNav.scopeProject" : h.def.scope === "conversation" ? "settingsNav.scopeChat" : hasProject && h.def.scope === "project" ? "settingsNav.scopeBoth" : "settingsNav.scopeDevice")}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : (
          <>
          <select aria-label={t("settings.title")} value={active} className="settings-mobile-page w-full rounded-md border bg-[var(--color-bg)] p-2 text-sm"
            onChange={(e) => onJump(e.target.value as SettingsSectionId)}>
            {SETTINGS_SECTIONS.map((s) => <option key={s.id} value={s.id}>{t(s.labelKey)}</option>)}
          </select>
          <ul className="settings-page-links space-y-0.5">
            {SETTINGS_SECTIONS.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => onJump(s.id)}
                  aria-current={active === s.id ? "true" : undefined}
                  className={clsx(
                    "w-full text-left rounded-md px-2 py-1.5 text-[12.5px] text-[var(--color-text)] transition",
                    active === s.id ? "bg-[var(--color-picked)] font-semibold" : "hover:bg-[var(--color-panel,var(--color-bg))]",
                  )}
                >
                  {t(s.labelKey)}
                </button>
              </li>
            ))}
          </ul>
          </>
        )}
      </div>
    </nav>
  );
}
