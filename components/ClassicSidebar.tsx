"use client";

import {
  Plus,
  Trash2,
  Settings,
  FolderOpen,
  Loader2,
  Columns2,
  Puzzle,
  SquareTerminal,
  Search,
  X,
  FolderTree,
  Pencil,
  Archive,
  Building2,
  MessageSquare,
  Activity,
} from "lucide-react";
import { useState, useMemo } from "react";
import type { Thread } from "@/lib/types";
import { archivedCount, orderThreadsForSidebar } from "@/lib/side";
import { getCharacter } from "@/lib/characters";
import type { MainView } from "./Sidebar";
import { BetaBadge } from "@/components/BetaBadge";
import { CharacterAvatar } from "./CharacterAvatar";
import { useTranslation } from "@/lib/i18n";
import clsx from "clsx";

/** 「前のチャット」を開いている間の左の一覧。会話の検索・名前の変更・並列ペインに開く操作を持つ。 */
interface Props {
  threads: Thread[];
  activeThreadId: string | null;
  /**
   * 並列ペインに開かれているスレッド ID の配列。空なら単一ペイン。
   * 主ペインを含めて最大6ペイン（splitThreadIds は最大5まで）。
   */
  splitThreadIds?: readonly string[];
  /** 現在ストリーミング中のスレッド ID 集合（裏で動いてるスレッドにスピナーを出す）。 */
  streamingThreadIds?: ReadonlySet<string>;
  /** 通常クリック = 主ペインに開く。Ctrl/Cmd+クリック = 並列ペインに開く。 */
  onSelect: (id: string, modifiers?: { intoSplit?: boolean }) => void;
  onCreate: () => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  /** サイドチャット（v0.4.0）を閉じる＝アーカイブ（削除しない）。 */
  onArchive?: (id: string) => void;
  onOpenSettings: () => void;
  /** 現在中央に表示している view。"addons" の場合はサイドバーのプラグインボタンをアクティブ化。 */
  mainView?: MainView;
  /** プラグイン/スキル/MCP のページに切替 */
  onOpenAddons?: () => void;
  onOpenTerminal?: () => void;
  /** RUNner の画面（WEB の RUNner の仕事の進み具合）を開く */
  onOpenRunner?: () => void;
  /** RUNner でまだ見ていない新しい仕事の数 */
  runnerUnseen?: number;
  onOpenChat: () => void;
  onOpenOffice: () => void;
  /** エクスプローラーパネルが開いているか */
  explorerOpen?: boolean;
  /** エクスプローラーパネルの開閉トグル */
  onToggleExplorer?: () => void;
  /**
   * 折り畳み表示（アイコンのみの細列）。エクスプローラー併用時に画面幅を稼ぐため、
   * 親側で `explorerOpen` と連動して true を渡す想定。
   */
  collapsed?: boolean;
  /**
   * 畳まれてる状態でユーザーが「やっぱり広げたい」と思ったときの解除トリガ。
   * collapsed 時のヘッダ/空白領域クリックで発火する。エクスプローラーは閉じない。
   */
  onExpand?: () => void;
}

export function ClassicSidebar({
  threads,
  activeThreadId,
  splitThreadIds = [],
  streamingThreadIds,
  onSelect,
  onCreate,
  onDelete,
  onRename,
  onArchive,
  onOpenSettings,
  mainView = "classic",
  onOpenAddons,
  onOpenTerminal,
  onOpenRunner,
  runnerUnseen = 0,
  onOpenChat,
  onOpenOffice,
  explorerOpen = false,
  onToggleExplorer,
  collapsed = false,
  onExpand,
}: Props) {
  const { t } = useTranslation();
  /** アイデア11: 全スレッド横断検索（最小実装：In-Memoryでタイトル＋メッセージ全文grep） */
  const [searchQuery, setSearchQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  // サイドチャット（v0.4.0）: 本線の直下にサイドを置く。アーカイブは既定で隠す
  const sorted = useMemo(() => {
    const entries = orderThreadsForSidebar(threads, showArchived);
    const q = searchQuery.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(({ thread: th }) => {
      if (th.title.toLowerCase().includes(q)) return true;
      return th.messages.some((m) => m.content.toLowerCase().includes(q));
    });
  }, [threads, searchQuery, showArchived]);
  const commitRename = () => {
    if (!editingThreadId) return;
    const title = editingTitle.trim();
    if (title) onRename(editingThreadId, title);
    setEditingThreadId(null);
    setEditingTitle("");
  };
  if (collapsed) {
    return (
      <aside data-key-region="sidebar" className="w-12 shrink-0 border-r border-[var(--color-border)] bg-[var(--color-surface)] flex flex-col">
        <button
          type="button"
          onClick={() => onExpand?.()}
          className="px-1 py-3 border-b border-[var(--color-border)] flex items-center justify-center w-full hover:bg-white/60 transition"
          title={t("sidebar.expand")}
          aria-label={t("sidebar.expandShort")}
        >
          <span
            className="text-[10px] px-1 py-0.5 rounded bg-[var(--color-accent-soft)] text-[var(--color-accent)] font-bold pointer-events-none"
          >
            U
          </span>
        </button>

        <button
          type="button"
          onClick={onCreate}
          className="mx-2 mt-3 flex items-center justify-center rounded-lg bg-[var(--color-accent)] text-white py-2 hover:opacity-90 transition"
          title={t("sidebar.newConversation")}
          aria-label={t("sidebar.newConversation")}
        >
          <Plus size={16} />
        </button>

        <div className="flex-1 min-h-0 overflow-y-auto px-1 py-2 space-y-1 unicrew-scroll">
          {sorted.map(({ thread: th }) => {
            const character = getCharacter(th.characterId);
            const isActive = th.id === activeThreadId;
            const isInSplit = splitThreadIds.includes(th.id);
            const isStreaming = streamingThreadIds?.has(th.id) ?? false;
            return (
              <button
                key={th.id}
                type="button"
                onClick={(e) =>
                  onSelect(th.id, { intoSplit: e.ctrlKey || e.metaKey })
                }
                className={clsx(
                  "relative w-full flex items-center justify-center py-1.5 rounded-md border transition",
                  isActive
                    ? "bg-white border-[var(--color-border)] shadow-sm"
                    : isInSplit
                      ? "bg-white/80 border-[var(--color-accent)]/40"
                      : "border-transparent hover:bg-white/60",
                )}
                title={`${th.title}${character?.name ? `（${character.name}）` : ""}`}
              >
                <CharacterAvatar character={character} size={24} />
                {isStreaming && (
                  <Loader2
                    size={9}
                    className="absolute -top-0.5 -right-0.5 text-[var(--color-accent)] animate-spin bg-white rounded-full"
                  />
                )}
                {isInSplit && (
                  <Columns2
                    size={9}
                    className="absolute -bottom-0.5 -right-0.5 text-[var(--color-accent)] bg-white rounded-full"
                  />
                )}
              </button>
            );
          })}
        </div>

        <div className="border-t border-[var(--color-border)] p-1.5 space-y-1">
          <button type="button" onClick={onOpenChat} title={t("sidebar.chat")} aria-label={t("sidebar.chat")} aria-pressed={mainView === "classic"} className="w-full flex items-center justify-center py-2 rounded-md hover:bg-white">
            <MessageSquare size={15} />
          </button>
          {onToggleExplorer && (
            <button
              type="button"
              onClick={onToggleExplorer}
              className={clsx(
                "w-full flex items-center justify-center py-2 rounded-md transition",
                explorerOpen
                  ? "bg-white text-[var(--color-accent)] shadow-sm border border-[var(--color-border)]"
                  : "text-[var(--color-muted)] hover:bg-white hover:text-[var(--color-text)]",
              )}
              title={t("sidebar.explorerTooltip")}
              aria-label={t("sidebar.explorer")}
            >
              <FolderTree size={15} />
            </button>
          )}
          {onOpenTerminal && (
            <button
              type="button"
              onClick={onOpenTerminal}
              className={clsx(
                "w-full flex items-center justify-center py-2 rounded-md transition",
                mainView === "terminal"
                  ? "bg-white text-[var(--color-accent)] shadow-sm border border-[var(--color-border)]"
                  : "text-[var(--color-muted)] hover:bg-white hover:text-[var(--color-text)]",
              )}
              title={t("sidebar.terminal")}
              aria-label={t("sidebar.terminal")}
            >
              <SquareTerminal size={15} />
            </button>
          )}
          {onOpenRunner && (
            <button
              type="button"
              onClick={onOpenRunner}
              className={clsx(
                "relative w-full flex items-center justify-center py-2 rounded-md transition",
                mainView === "runner"
                  ? "bg-white text-[var(--color-accent)] shadow-sm border border-[var(--color-border)]"
                  : "text-[var(--color-muted)] hover:bg-white hover:text-[var(--color-text)]",
              )}
              title={t("sidebar.runner")}
              aria-label={t("sidebar.runner")}
            >
              <Activity size={15} />
              {runnerUnseen > 0 && <span className="absolute top-1 right-2 w-2 h-2 rounded-full bg-[var(--color-accent)]" />}
            </button>
          )}
          {onOpenAddons && (
            <button
              type="button"
              onClick={onOpenAddons}
              className={clsx(
                "w-full flex items-center justify-center py-2 rounded-md transition",
                mainView === "addons"
                  ? "bg-white text-[var(--color-accent)] shadow-sm border border-[var(--color-border)]"
                  : "text-[var(--color-muted)] hover:bg-white hover:text-[var(--color-text)]",
              )}
              title={t("sidebar.addons")}
              aria-label={t("sidebar.addons")}
            >
              <Puzzle size={15} />
            </button>
          )}
          <button type="button" onClick={onOpenOffice} title={t("sidebar.office")} aria-label={t("sidebar.office")} aria-pressed={mainView === "office"} className="w-full flex items-center justify-center py-2 rounded-md hover:bg-white">
            <Building2 size={15} />
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="w-full flex items-center justify-center py-2 rounded-md text-[var(--color-muted)] hover:bg-white hover:text-[var(--color-text)] transition"
            title={t("sidebar.settings")}
            aria-label={t("sidebar.settings")}
          >
            <Settings size={15} />
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside data-key-region="sidebar" className="w-64 shrink-0 border-r border-[var(--color-border)] bg-[var(--color-surface)] flex flex-col">
      <div className="px-4 py-3 border-b border-[var(--color-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-lg font-bold tracking-tight">UNICREW</span><BetaBadge />
        </div>
      </div>

      <button
        onClick={onCreate}
        className="mx-3 mt-3 flex items-center justify-center gap-2 rounded-lg bg-[var(--color-accent)] text-white py-2 text-sm font-medium hover:opacity-90 transition"
      >
        <Plus size={16} />
        {t("sidebar.newConversation")}
      </button>

      {/* アイデア11: 全スレッド横断検索バー */}
      <div className="mx-3 mt-2 relative">
        <Search
          size={11}
          className="absolute left-2 top-1/2 -translate-y-1/2 text-[var(--color-muted)] pointer-events-none"
        />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={t("sidebar.searchPlaceholder")}
          className="w-full pl-7 pr-7 py-1.5 text-[12px] border border-[var(--color-border)] rounded-md bg-white outline-none focus:border-[var(--color-accent)]"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery("")}
            className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)]"
            aria-label={t("sidebar.searchClear")}
          >
            <X size={11} />
          </button>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-2 py-3 space-y-0.5 unicrew-scroll">
        {sorted.length === 0 && (
          <div className="px-3 py-6 text-xs text-[var(--color-muted)] text-center">
            {searchQuery
              ? t("sidebar.noResults")
              : t("sidebar.noThreads")}
          </div>
        )}
        {sorted.map(({ thread: th, depth }) => {
          const character = getCharacter(th.characterId);
          const isActive = th.id === activeThreadId;
          const isInSplit = splitThreadIds.includes(th.id);
          const isStreaming = streamingThreadIds?.has(th.id) ?? false;
          const wsName = th.workspace?.split(/[/\\]/).pop() ?? null;
          return (
            <div
              key={th.id}
              className={clsx(
                "group flex items-start gap-2 px-2 py-2 rounded-md cursor-pointer text-sm border",
                depth > 0 && "ml-4",
                th.archived && "opacity-60",
                isActive
                  ? "bg-white border-[var(--color-border)] shadow-sm"
                  : isInSplit
                    ? "bg-white/80 border-[var(--color-accent)]/40"
                    : "border-transparent hover:bg-white/60",
              )}
              onClick={(e) =>
                onSelect(th.id, { intoSplit: e.ctrlKey || e.metaKey })
              }
              title={
                isInSplit
                  ? t("sidebar.titleHintSplit")
                  : t("sidebar.titleHint")
              }
            >
              <CharacterAvatar character={character} size={26} className="mt-0.5" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1 min-w-0">
                  {editingThreadId === th.id ? (
                    <input
                      autoFocus
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitRename();
                        }
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setEditingThreadId(null);
                          setEditingTitle("");
                        }
                      }}
                      className="min-w-0 flex-1 rounded border border-[var(--color-accent)] bg-white px-1 py-0.5 text-[13px] font-medium outline-none"
                    />
                  ) : (
                    <span className="truncate text-[13px] font-medium text-[var(--color-text)]">
                      {th.title}
                    </span>
                  )}
                  {isStreaming && (
                    <Loader2
                      size={11}
                      className="shrink-0 text-[var(--color-accent)] animate-spin"
                      aria-label={t("sidebar.streaming")}
                    />
                  )}
                  {isInSplit && (
                    <Columns2
                      size={11}
                      className="shrink-0 text-[var(--color-accent)]"
                      aria-label={t("sidebar.inSplit")}
                    />
                  )}
                </div>
                <div className="truncate text-[11px] text-[var(--color-muted)]">
                  {character?.name ?? "—"}
                </div>
                {wsName && (
                  <div className="flex items-center gap-1 text-[10.5px] text-[var(--color-muted)] mt-0.5">
                    <FolderOpen size={10} />
                    <span className="truncate font-mono" title={th.workspace ?? undefined}>
                      {wsName}
                    </span>
                  </div>
                )}
              </div>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingThreadId(th.id);
                  setEditingTitle(th.title);
                }}
                className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)] transition"
                title={t("sidebar.renameThread")}
                aria-label={t("sidebar.renameThread")}
              >
                <Pencil size={13} />
              </button>
              {th.kind === "side" && onArchive && !th.archived ? (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onArchive(th.id);
                  }}
                  className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)] transition"
                  title={t("side.archive")}
                  aria-label={t("side.archive")}
                >
                  <Archive size={13} />
                </button>
              ) : (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(th.id);
                  }}
                  className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-red-50 text-red-500 transition"
                  title={t("sidebar.deleteThread")}
                  aria-label={t("sidebar.deleteThread")}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          );
        })}
        {archivedCount(threads) > 0 && (
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            className="w-full mt-1 px-3 py-1.5 rounded-md text-[11px] text-[var(--color-muted)] hover:bg-white/60 flex items-center gap-1.5"
          >
            <Archive size={11} />
            {showArchived
              ? t("sidebar.hideArchived")
              : t("sidebar.showArchived", { count: archivedCount(threads) })}
          </button>
        )}
      </div>

      <div className="border-t border-[var(--color-border)] p-2 space-y-0.5">
        <button type="button" onClick={onOpenChat} aria-pressed={mainView === "classic"} className="w-full flex items-center gap-2 px-3 py-2 rounded-md text-sm hover:bg-white">
          <MessageSquare size={15} />{t("sidebar.chat")}
        </button>
        {onToggleExplorer && (
          <button
            onClick={onToggleExplorer}
            className={clsx(
              "w-full flex items-center gap-2 px-3 py-2 rounded-md text-sm transition",
              explorerOpen
                ? "bg-white text-[var(--color-accent)] font-medium shadow-sm border border-[var(--color-border)]"
                : "text-[var(--color-muted)] hover:bg-white hover:text-[var(--color-text)]",
            )}
            title={t("sidebar.explorerLong")}
          >
            <FolderTree size={15} />
            {t("sidebar.explorer")}
          </button>
        )}
        {onOpenTerminal && (
          <button
            onClick={onOpenTerminal}
            className={clsx(
              "w-full flex items-center gap-2 px-3 py-2 rounded-md text-sm transition",
              mainView === "terminal"
                ? "bg-white text-[var(--color-accent)] font-medium shadow-sm border border-[var(--color-border)]"
                : "text-[var(--color-muted)] hover:bg-white hover:text-[var(--color-text)]",
            )}
            title={t("sidebar.terminalTooltip")}
          >
            <SquareTerminal size={15} />
            {t("sidebar.terminal")}
          </button>
        )}
        {onOpenRunner && (
          <button
            onClick={onOpenRunner}
            className={clsx(
              "w-full flex items-center gap-2 px-3 py-2 rounded-md text-sm transition",
              mainView === "runner"
                ? "bg-white text-[var(--color-accent)] font-medium shadow-sm border border-[var(--color-border)]"
                : "text-[var(--color-muted)] hover:bg-white hover:text-[var(--color-text)]",
            )}
            title={t("sidebar.runnerTooltip")}
          >
            <Activity size={15} />
            {t("sidebar.runner")}
            {runnerUnseen > 0 && (
              <span className="ml-auto text-[10.5px] px-1.5 rounded-full bg-[var(--color-accent)] text-white">{runnerUnseen}</span>
            )}
          </button>
        )}
        {onOpenAddons && (
          <button
            onClick={onOpenAddons}
            className={clsx(
              "w-full flex items-center gap-2 px-3 py-2 rounded-md text-sm transition",
              mainView === "addons"
                ? "bg-white text-[var(--color-accent)] font-medium shadow-sm border border-[var(--color-border)]"
                : "text-[var(--color-muted)] hover:bg-white hover:text-[var(--color-text)]",
            )}
            title={t("sidebar.addonsTooltip")}
          >
            <Puzzle size={15} />
            {t("sidebar.addons")}
          </button>
        )}
        <button type="button" onClick={onOpenOffice} aria-pressed={mainView === "office"} className="w-full flex items-center gap-2 px-3 py-2 rounded-md text-sm hover:bg-white">
          <Building2 size={15} />{t("sidebar.office")}
        </button>
        <button
          onClick={onOpenSettings}
          className="w-full flex items-center gap-2 px-3 py-2 rounded-md text-sm text-[var(--color-muted)] hover:bg-white hover:text-[var(--color-text)] transition"
        >
          <Settings size={15} />
          {t("sidebar.settings")}
        </button>
      </div>
    </aside>
  );
}
