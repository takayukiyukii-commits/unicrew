"use client";

import { FolderOpen, Lock, RefreshCw, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { WorkspaceTree } from "./WorkspaceTree";
import { FileNameSearch } from "./FileNamePicker";
import { useTranslation } from "@/lib/i18n";

/** 一覧を横に置いて入力欄の幅が足りなくなるときは、会話を残して手前に重ねる。 */
export function useExplorerOverlay(enabled: boolean) {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    if (!enabled) return;
    const query = window.matchMedia("(max-width: 42rem)");
    const measure = () => setNarrow(query.matches);
    measure();
    query.addEventListener("change", measure);
    return () => query.removeEventListener("change", measure);
  }, [enabled]);
  return enabled && narrow;
}

interface Props {
  overlay?: boolean;
  workspace: string | null;
  onPickWorkspace: () => void;
  onClose: () => void;
  onSelectFile: (path: string) => void;
  onAddToChat?: (path: string) => void;
  /** true なら制限モード（書込み抑止）を視覚的に示す */
  restricted?: boolean;
}

/**
 * VS Code 風のエクスプローラー列。Sidebar と main の間に挿入する。
 *
 * UNICREW のメイン画面（チャット）を狭めずにファイル一覧を出すための専用列。
 * ファイルクリックは親側で `openFileInEditorWindow` に流すため、ここでは
 * onSelectFile を上に投げるだけ。
 */
export function ExplorerPanel({
  overlay = false,
  workspace,
  onPickWorkspace,
  onClose,
  onSelectFile,
  onAddToChat,
  restricted = false,
}: Props) {
  const { t } = useTranslation();
  // 作業場所を替えたときだけ木を作り直す。更新・絞り込みでは開いた枝を保つ。
  const [refreshKey, setRefreshKey] = useState(0);
  const close = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!overlay) return;
    const button = close.current;
    button?.focus({ preventScroll: true });
    return () => {
      requestAnimationFrame(() => {
        // 幅変更や設定画面への移動では、移動先のフォーカスを奪わない。
        if (button?.isConnected || document.activeElement !== document.body) return;
        const opener = Array.from(document.querySelectorAll<HTMLElement>("[data-toggle-files]"))
          .find((el) => el.getClientRects().length && !el.closest("[inert]"));
        opener?.focus({ preventScroll: true });
      });
    };
  }, [overlay]);

  return (
    <aside data-key-region="explorer" data-files-overlay={overlay} aria-label={t("explorer.title")}
      onKeyDown={(event) => {
        if (!overlay || event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229) return;
        // 名前の入力とファイルの操作メニューに、最初の Esc を渡す。
        if (event.currentTarget.querySelector('[role="dialog"],dialog[open],[data-file-actions]')) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      className="w-64 shrink-0 border-r border-[var(--color-border)] bg-[var(--color-panel,var(--color-bg))] flex flex-col">
      <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--color-border)]">
        <div className="text-[11px] uppercase tracking-wider font-semibold text-[var(--color-muted)]">
          {t("explorer.title")}
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setRefreshKey((k) => k + 1)}
            className="p-1 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)]"
            aria-label={t("explorer.refresh")} title={t("explorer.refresh")}
          >
            <RefreshCw size={12} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--color-surface)] text-[var(--color-muted)]"
            ref={close} aria-label={t("explorer.close")} title={t("explorer.close")}
          >
            <X size={13} />
          </button>
        </div>
      </div>

      <button
        type="button"
        onClick={onPickWorkspace}
        className="mx-3 my-2 flex items-center justify-center gap-1.5 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-panel,var(--color-bg))] py-1.5 text-[12px] text-[var(--color-text)]"
        title={t("explorer.pickWorkspaceTitle")}
      >
        <FolderOpen size={13} />
        {workspace ? t("explorer.changeWorkspace") : t("explorer.openFolder")}
      </button>

      {restricted && (
        <div className="mx-3 mb-2 px-2 py-1.5 rounded-md bg-amber-50 border border-amber-200 text-[10.5px] text-amber-800 flex items-center gap-1.5">
          <Lock size={11} className="shrink-0" />
          <span>{t("explorer.restricted")}</span>
        </div>
      )}
      {workspace ? <FileNameSearch key={workspace} folder={workspace} refresh={refreshKey} onOpen={onSelectFile}>
        <WorkspaceTree workspace={workspace} onSelectFile={onSelectFile} onAddToChat={onAddToChat}
          refreshVersion={refreshKey} restricted={restricted} />
      </FileNameSearch> : <WorkspaceTree workspace={null} onSelectFile={onSelectFile} restricted={restricted} />}

      <div className="border-t border-[var(--color-border)] px-3 py-1.5 text-[10.5px] text-[var(--color-muted)] leading-snug">
        {t("explorer.footerLine1")}
        <br />
        {t("explorer.footerLine2")}
      </div>
    </aside>
  );
}
