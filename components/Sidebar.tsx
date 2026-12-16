"use client";

import { BetaBadge } from "@/components/BetaBadge";
import { ChatButton } from "./office/ChatHint";
import { UpdateDot, useAvailableUpdate } from "./UpdateNotice";
import { Activity, Archive, Building2, ChevronDown, ChevronRight, FolderTree, MessageSquare, Puzzle, Settings, SquareTerminal, Trash2 } from "lucide-react";
import { useState } from "react";
import type { Thread } from "@/lib/types";
import { archivedCount, orderThreadsForSidebar } from "@/lib/side";
import { useTranslation } from "@/lib/i18n";
import clsx from "clsx";

/** classic＝前のチャット（v0.9.3 までのチャット）、runner＝RUNner の仕事の進み具合 */
export type MainView = "office" | "past" | "addons" | "terminal" | "classic" | "runner";
interface Props {
  threads: Thread[];
  activeThreadId: string | null;
  onSelect: (id: string) => void;
  onOpenOffice: () => void;
  onDelete: (id: string) => void;
  onOpenSettings: () => void;
  mainView: MainView;
  onOpenAddons: () => void;
  onOpenTerminal: () => void;
  /** 前のチャットを開く */
  onOpenClassic?: () => void;
  /** RUNner の画面（WEB の RUNner の仕事の進み具合）を開く */
  onOpenRunner?: () => void;
  /** RUNner でまだ見ていない新しい仕事の数 */
  runnerUnseen?: number;
  explorerOpen: boolean;
  onToggleExplorer: () => void;
  compactChat?: boolean;
  collapsed: boolean;
  onExpand: () => void;
}

export function Sidebar({ threads, activeThreadId, onSelect, onOpenOffice, onDelete, onOpenSettings, mainView, onOpenAddons, onOpenTerminal, onOpenClassic, onOpenRunner, runnerUnseen = 0, explorerOpen, onToggleExplorer, compactChat, collapsed, onExpand }: Props) {
  const { t } = useTranslation();
  // 新しい版があるときは、設定のボタンに印を付けて更新の欄を開く。
  const update = useAvailableUpdate();
  const openSettings = update?.open ?? onOpenSettings;
  const settingsLabel = t("sidebar.settings") + (update ? " · " + t("appmenu.newVersion", { version: update.version }) : "");
  const [showPast, setShowPast] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  // 脇の相談は元の会話のすぐ下に置き、閉じた（しまった）会話は押したときだけ出す。
  const sorted = orderThreadsForSidebar(threads, showArchived);
  const stored = archivedCount(threads);
  const archiveToggle = stored > 0 && <button type="button" onClick={() => setShowArchived(!showArchived)}
    className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs text-[var(--color-muted)] hover:underline">
    <Archive size={12} aria-hidden />{showArchived ? t("sidebar.hideArchived") : t("sidebar.showArchived", { count: stored })}
  </button>;
  const runnerLabel = runnerUnseen > 0 ? `${t("sidebar.runner")}（${runnerUnseen}）` : t("sidebar.runner");
  if (compactChat) return (
    <div className="crew-sidebar-tools">
      {onOpenClassic && threads.length > 0 && <button type="button" data-old-chat="" onClick={onOpenClassic}
        className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-[var(--crew-hover)]">
        <MessageSquare size={14} aria-hidden /><span className="min-w-0 flex-1 truncate">{t("sidebar.chat")}</span>
      </button>}
      {threads.length > 0 && <div>
        <button type="button" aria-expanded={showPast} title={t("sidebar.pastConversationsHint")}
          className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-[var(--crew-hover)]"
          onClick={() => setShowPast(!showPast)}>
          <Archive size={14} aria-hidden /><span className="min-w-0 flex-1 truncate">{t("sidebar.pastConversations")}</span>
          {threads.length}<ChevronDown size={13} aria-hidden />
        </button>
        {showPast && <div className="unipilot-scroll max-h-[22dvh] overflow-y-auto">
          {sorted.map(({ thread, depth }) => <div key={thread.id} className={clsx("flex items-center gap-1 rounded-md hover:bg-[var(--crew-hover)]", depth > 0 && "ml-4", thread.archived && "opacity-60")}>
            <button type="button" className="min-w-0 flex-1 truncate p-2 text-left text-xs"
              onClick={() => onSelect(thread.id)}>{thread.title || t("sidebar.pastConversations")}</button>
            <ChatButton label={t("sidebar.deleteThread")} onClick={() => onDelete(thread.id)}><Trash2 size={14} aria-hidden /></ChatButton>
          </div>)}
          {archiveToggle}
        </div>}
      </div>}
      <div className="flex flex-wrap items-center gap-1">
        <span className="relative inline-flex"><ChatButton label={settingsLabel} onClick={openSettings}><Settings size={16} aria-hidden /></ChatButton><UpdateDot /></span>
        <ChatButton data-toggle-files="" label={t("sidebar.explorer")} aria-pressed={explorerOpen} onClick={onToggleExplorer}><FolderTree size={16} aria-hidden /></ChatButton>
        <ChatButton label={t("sidebar.terminal")} onClick={onOpenTerminal}><SquareTerminal size={16} aria-hidden /></ChatButton>
        {onOpenRunner && <span className="relative inline-flex">
          <ChatButton label={runnerLabel} onClick={onOpenRunner}><Activity size={16} aria-hidden /></ChatButton>
          {runnerUnseen > 0 && <span aria-hidden className="pointer-events-none absolute right-1 top-1 h-2 w-2 rounded-full bg-[var(--color-accent)]" />}
        </span>}
        <ChatButton label={t("sidebar.addons")} onClick={onOpenAddons}><Puzzle size={16} aria-hidden /></ChatButton>
        {onOpenClassic && !threads.length && <ChatButton label={t("sidebar.chat")} onClick={onOpenClassic}><MessageSquare size={16} aria-hidden /></ChatButton>}
      </div>
    </div>
  );
  const buttonClass = (active: boolean) => clsx("w-full flex items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition [overflow-wrap:anywhere] [&_svg]:shrink-0", collapsed && "justify-center px-1", active ? "bg-[var(--color-accent)] text-white" : "text-[var(--color-text)] hover:bg-white");
  // 前の版の会話がある人には、畳んだ一覧でも「前のチャット」だけは字で出す。
  const namedChat = collapsed && !!onOpenClassic && threads.length > 0;
  return (
    <aside data-key-region="sidebar" className={clsx("shrink-0 border-r border-[var(--color-border)] bg-[var(--color-surface)] flex flex-col", collapsed ? (namedChat ? "w-20" : "w-12") : "w-64")}>
      {collapsed ? <button type="button" onClick={onExpand} className="py-3 font-bold border-b border-[var(--color-border)]" aria-label={t("sidebar.expandShort")} title={t("sidebar.expand")}>U</button>
        : <div className="px-4 py-3 font-bold text-lg border-b border-[var(--color-border)]">UNICREW<BetaBadge /></div>}
      <div className={clsx("space-y-2 py-3", collapsed ? "px-1" : "px-3")}>
        <button type="button" className={buttonClass(mainView === "office")} onClick={onOpenOffice} title={t("sidebar.office")} aria-label={t("sidebar.office")}><Building2 size={16} />{!collapsed && t("sidebar.office")}</button>
        <button type="button" className={buttonClass(mainView === "terminal")} onClick={onOpenTerminal} title={t("sidebar.terminal")} aria-label={t("sidebar.terminal")}><SquareTerminal size={16} />{!collapsed && t("sidebar.terminal")}</button>
        {onOpenRunner && <button type="button" className={clsx(buttonClass(mainView === "runner"), "relative")} onClick={onOpenRunner} title={t("sidebar.runnerTooltip")} aria-label={runnerLabel}><Activity size={16} />{!collapsed && t("sidebar.runner")}
          {runnerUnseen > 0 && (collapsed ? <span aria-hidden className="absolute right-1.5 top-1 h-2 w-2 rounded-full bg-[var(--color-accent)]" />
            : <span aria-hidden className="ml-auto rounded-full bg-[var(--color-accent)] px-1.5 text-xs text-white">{runnerUnseen}</span>)}</button>}
        {onOpenClassic && <button type="button" className={clsx(buttonClass(mainView === "classic"), namedChat && "flex-col text-center text-xs")} onClick={onOpenClassic} title={t("sidebar.chat")} aria-label={t("sidebar.chat")}><MessageSquare size={16} />{(!collapsed || namedChat) && t("sidebar.chat")}</button>}
      </div>
      {threads.length > 0 && <button type="button" onClick={() => { if (collapsed) onExpand(); setShowPast((value) => collapsed || !value); }} aria-expanded={showPast && !collapsed}
        aria-label={t("sidebar.pastConversations")} title={t("sidebar.pastConversationsHint")} className="mx-3 flex items-center gap-1 text-xs text-[var(--color-muted)]">
        {collapsed ? <Archive size={16} /> : <>{showPast ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{t("sidebar.pastConversations")}（{threads.length}）</>}
      </button>}
      <div className="flex-1 min-h-0 overflow-y-auto unicrew-scroll px-2 py-3 space-y-1">
        {!collapsed && showPast && sorted.map(({ thread, depth }) => (
          <div key={thread.id} className={clsx("flex items-center rounded-md border", depth > 0 && "ml-4", thread.archived && "opacity-60", mainView === "past" && thread.id === activeThreadId ? "bg-white border-[var(--color-border)]" : "border-transparent hover:bg-white/60")}>
            <button type="button" onClick={() => onSelect(thread.id)} className="flex-1 min-w-0 text-left px-2 py-2 text-sm break-words">{thread.title || t("sidebar.pastConversations")}</button>
            <button type="button" onClick={() => onDelete(thread.id)} className="p-2 text-red-500 rounded hover:bg-red-50" title={t("sidebar.deleteThread")} aria-label={t("sidebar.deleteThread")}><Trash2 size={13} /></button>
          </div>
        ))}
        {!collapsed && showPast && archiveToggle}
      </div>
      <div className="border-t border-[var(--color-border)] p-2 space-y-1">
        <button type="button" className={buttonClass(explorerOpen)} onClick={onToggleExplorer} title={t("sidebar.explorer")} aria-label={t("sidebar.explorer")}><FolderTree size={15} />{!collapsed && t("sidebar.explorer")}</button>
        <button type="button" className={buttonClass(mainView === "addons")} onClick={onOpenAddons} title={t("sidebar.addons")} aria-label={t("sidebar.addons")}><Puzzle size={15} />{!collapsed && t("sidebar.addons")}</button>
        <button type="button" className={clsx(buttonClass(false), "relative")} onClick={openSettings} title={settingsLabel} aria-label={settingsLabel}><Settings size={15} />{!collapsed && t("sidebar.settings")}<UpdateDot /></button>
      </div>
    </aside>
  );
}
