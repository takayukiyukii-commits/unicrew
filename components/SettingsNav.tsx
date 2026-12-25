"use client";

/**
 * 設定の左の一覧と、設定を探す欄（2026-12-13 段1・設定の計画 順3・5）。
 * - 一覧は settings-registry の SETTINGS_SECTIONS から作る（手で書かない）
 * - 探すのは settings-search。名前は今の言語ともう一方の言語の両方で探す（「Language」でも「言語」でも届く）
 * - 🚨 探すだけ。見つけた設定をオンにしない（押すとその項目の場所へ移るだけ）
 */

import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import {
  Bot, CalendarClock, Camera, Cpu, Eye, FileDiff, FlaskConical, Folder, Gauge, GitBranch, GitPullRequest, Info, Keyboard, ListTree, Lock,
  MessageSquare, MessagesSquare, Mic, Palette, Search, Settings2, ShieldCheck, Wrench, X, type LucideIcon,
  Archive, MonitorSmartphone,
} from "lucide-react";
import clsx from "clsx";
import { t as tAny, useTranslation } from "@/lib/i18n";
import { SETTINGS, SETTINGS_GROUPS, SETTINGS_SECTIONS, type SettingsSectionId } from "@/lib/settings-registry";
import { nameCatalog } from "@/lib/display-names/catalog";
import { matchesName } from "@/lib/display-names/search";
import { searchSettings } from "@/lib/settings-search";

/** 狭い窓（48rem 未満）では、節を絵だけの細い列（56px）で出す。T3 Code v0.1.16 の設定と同じ形 */
const SECTION_ICONS: Record<SettingsSectionId, LucideIcon> = {
  general: Settings2, appearance: Palette, chat: MessageSquare, diffs: FileDiff, audio: Mic, shortcuts: Keyboard,
  capture: Camera, ai: Bot, permissions: ShieldCheck, usage: Gauge, tools: Wrench, conversation: MessagesSquare,
  organization: ListTree, preview: Eye, devices: MonitorSmartphone, routines: CalendarClock, project: Folder, changes: GitPullRequest,
  worktrees: GitBranch, privacy: Lock, system: Cpu, experiments: FlaskConical, about: Info, archive: Archive,
};

/** 設定の窓の Esc から使う：検索中か・検索だけを閉じる（見出しの閉じるボタンなど一覧の外からの Esc でも、まず検索を閉じる） */
export type SettingsSearchControl = { active: () => boolean; close: () => void };

export function SettingsNav({
  active,
  hasProject,
  onJump,
  control,
}: {
  active: SettingsSectionId;
  hasProject: boolean;
  onJump: (section: SettingsSectionId, item?: string, query?: string) => void;
  control?: Ref<SettingsSearchControl>;
}) {
  const { t, locale, names } = useTranslation();
  const [q, setQ] = useState("");
  // 細い列のときは検索の欄を隠し、虫眼鏡で開く。開いている間は列を本文の上に広げる
  const [searching, setSearching] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  // 開いた直後のフォーカス：検索の欄が見えていればそこへ、細い列で隠れていれば虫眼鏡へ（窓の中に必ず入れて Esc を届かせる）
  useEffect(() => {
    const input = search.current;
    if (input?.getClientRects().length) input.focus();
    else opener.current?.focus();
    // 開いたまま窓の幅が変わって、フォーカスのあった欄や虫眼鏡が隠れたら、見えている方へ移す（窓の外へ落とすと Esc が届かない）
    let frame = 0;
    const keep = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const now = document.activeElement as HTMLElement | null;
        if (now && now !== document.body && now.getClientRects().length) return;
        const field = search.current;
        (field?.getClientRects().length ? field : opener.current)?.focus();
      });
    };
    window.addEventListener("resize", keep);
    return () => { window.removeEventListener("resize", keep); cancelAnimationFrame(frame); };
  }, []);
  const nav = useRef<HTMLElement>(null);
  // 閉じたあとは、見えている方（細い列なら虫眼鏡、広い窓なら検索の欄）へ戻る
  const closeSearch = (back: boolean) => {
    setQ("");
    setSearching(false);
    if (back) requestAnimationFrame(() => {
      const button = opener.current;
      (button && button.getClientRects().length ? button : search.current)?.focus();
    });
  };
  useImperativeHandle(control, () => ({ active: () => !!q.trim() || searching, close: () => closeSearch(true) }));
  // 検索の結果は T3 と同じく、フォーカスを欄に置いたまま ↑↓ で選び（端で反対側へ回る）、Enter で開く
  const [activeHit, setActiveHit] = useState(0);
  const pick = (h: { def: { section: SettingsSectionId; id: string } }) => { onJump(h.def.section, h.def.id, q); closeSearch(false); };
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
      setSearching(true);
      requestAnimationFrame(() => { search.current?.focus(); search.current?.select(); });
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
      const rest = results.filter((h) => h.def !== editor);
      return [...rest.slice(0, 11), { def: editor, score: 0 }, ...rest.slice(11)];
    }
    return results;
  }, [q, locale, names, other, t]);

  return (
    <nav ref={nav} data-settings-nav="" data-searching={searching || q.trim() ? "" : undefined}
      onKeyDown={(e) => {
        // 検索中の Esc は、検索の欄・結果・閉じるボタンのどこにいても検索だけを閉じる（設定の窓は閉じない）
        if (e.key !== "Escape" || e.nativeEvent.isComposing || e.keyCode === 229 || (!q.trim() && !searching)) return;
        e.preventDefault();
        e.stopPropagation();
        closeSearch(true);
      }}
      onBlur={(e) => {
        // 何も打たずに一覧の外へ出たら、重ねた検索をしまう（本文を覆ったままにしない）
        // 広い窓の検索は本文を覆わないので、空のまま外へ出ても検索中のまま（次の Esc で検索だけを閉じる）
        if (!q.trim() && searching && !e.currentTarget.contains(e.relatedTarget as Node | null) &&
          window.matchMedia("(max-width: 47.99rem)").matches) setSearching(false);
      }}
      className="settings-nav w-60 shrink-0 [overflow-wrap:anywhere] border-r border-[var(--color-border)] bg-[var(--color-surface)] flex flex-col min-h-0" aria-label={t("settings.title")}>
      <div className="p-2">
        <button ref={opener} type="button" data-settings-search-open="" className="settings-search-open"
          aria-label={t("settingsNav.searchPlaceholder")} title={t("settingsNav.searchPlaceholder")}
          onClick={() => { setSearching(true); requestAnimationFrame(() => search.current?.focus()); }}>
          <Search size={16} aria-hidden />
        </button>
        <label className="settings-search flex items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] px-2 py-1.5 text-[var(--color-text)] focus-within:ring-2 focus-within:ring-current">
          <Search size={14} className="shrink-0 text-[var(--color-secondary-text)]" aria-hidden />
          <input
            ref={search}
            value={q}
            onChange={(e) => { setQ(e.target.value); setActiveHit(0); }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              const shown = q.trim() ? hits : [];
              if (!shown.length || !["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) return;
              e.preventDefault();
              if (e.key === "Enter") { const h = shown[Math.min(activeHit, shown.length - 1)]; if (h) pick(h); return; }
              const next = (Math.min(activeHit, shown.length - 1) + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length;
              setActiveHit(next);
              document.getElementById("settings-search-result-" + shown[next].def.id)?.scrollIntoView({ block: "nearest" });
            }}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={!!q.trim() && hits.length > 0}
            aria-controls={q.trim() && hits.length ? "settings-search-results" : undefined}
            aria-activedescendant={q.trim() && hits.length ? "settings-search-result-" + hits[Math.min(activeHit, hits.length - 1)].def.id : undefined}
            placeholder={t("settingsNav.searchPlaceholder")}
            aria-label={t("settingsNav.searchPlaceholder")}
            className="min-w-0 flex-1 bg-transparent text-[12.5px] outline-none placeholder:text-[var(--color-secondary-text)]"
          />
          {(searching || !!q.trim()) && <button type="button" data-settings-search-close="" className="settings-search-close shrink-0 rounded p-0.5"
            aria-label={t("common.close")} onClick={() => closeSearch(true)}><X size={12} aria-hidden /></button>}
        </label>
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {/* 結果なしの知らせは、文言より先に置いておく（入れ物ごと足すと読み上げが落ちることがある） */}
        <div role="status" data-settings-no-results="" className={q.trim() && hits.length === 0 ? "px-2 py-3 text-[12px] text-[var(--color-secondary-text)]" : "sr-only"}>
          {q.trim() && hits.length === 0 ? t("settingsNav.noResults") : ""}
        </div>
        {q.trim() ? (
          hits.length === 0 ? null : (
            <ul id="settings-search-results" role="listbox" aria-label={t("settingsNav.searchPlaceholder")} className="space-y-0.5">
              {hits.map((h, index) => (
                <li key={h.def.id} role="presentation">
                  <button
                    type="button"
                    id={"settings-search-result-" + h.def.id}
                    role="option"
                    aria-selected={index === Math.min(activeHit, hits.length - 1)}
                    tabIndex={-1}
                    onMouseMove={() => setActiveHit(index)}
                    onClick={() => pick(h)}
                    className={clsx("w-full text-left rounded-md px-2 py-1.5 text-[12.5px] hover:bg-[var(--color-panel,var(--color-bg))]",
                      index === Math.min(activeHit, hits.length - 1) && "bg-[var(--color-picked)]")}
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
          // まとまりは T3 Code v0.1.16 と同じ5つ。見出しはまとまりの外に置き（読み上げで名前を2回読ませない）、
          // 最初（よく使う設定）と最後（その他）の見出しは読み上げだけにする
          // 節の一覧は ↑↓・Home・End でフォーカスだけを移す（開くのは Enter・Space・クリック。T3 と同じ）
          <div className="settings-page-links flex flex-col gap-4" onKeyDown={(e) => {
            if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || !(e.target instanceof HTMLElement) || !e.target.matches("[data-settings-page]")) return;
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[data-settings-page]"));
            const at = items.indexOf(e.target);
            const next = e.key === "ArrowDown" ? Math.min(at + 1, items.length - 1) : e.key === "ArrowUp" ? Math.max(at - 1, 0)
              : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : undefined;
            if (next === undefined) return;
            e.preventDefault();
            items[next].scrollIntoView({ block: "nearest" });
            items[next].focus({ preventScroll: true });
          }}>
            {SETTINGS_GROUPS.map((group) => (
              <div key={group.id} className="settings-nav-group flex flex-col gap-1">
                <h3 id={"settings-nav-group-" + group.id}
                  className={clsx("settings-nav-heading px-2 text-[11px] font-medium text-[var(--color-secondary-text)]", group.hidden && "sr-only")}>
                  {t(group.labelKey)}
                </h3>
                <ul role="group" aria-labelledby={"settings-nav-group-" + group.id} className="space-y-0.5">
                  {SETTINGS_SECTIONS.filter((s) => s.group === group.id).map((s) => {
                    const Icon = SECTION_ICONS[s.id];
                    return (
                      <li key={s.id}>
                        <button
                          type="button"
                          data-settings-page={s.id}
                          onClick={() => { onJump(s.id); setSearching(false); }}
                          aria-current={active === s.id ? "true" : undefined}
                          title={t(s.labelKey)}
                          className={clsx(
                            "settings-page-link relative flex w-full items-center gap-2 text-left rounded-md px-2 py-1.5 text-[12.5px] text-[var(--color-text)] transition",
                            active === s.id ? "bg-[var(--color-picked)] font-semibold" : "hover:bg-[var(--color-panel,var(--color-bg))]",
                          )}
                        >
                          <Icon size={16} className="shrink-0 text-[var(--color-secondary-text)]" aria-hidden />
                          <span className="settings-nav-label min-w-0">{t(s.labelKey)}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </nav>
  );
}
