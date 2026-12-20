"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { loadSettings, SETTINGS_KEY } from "@/lib/storage";
import { MAX_MARKDOWN, markupKind } from "@/lib/markdown-formats";
import { Mermaid } from "./MarkdownGraphics";
import { subscribeSettings } from "@/lib/settings-store";
import { FileDocument, useDocumentEdits } from "./documents/FileDocument";
import { documentType, textDocument } from "@/lib/documents/format";
import { Markdown } from "./Markdown";
import {
  RefreshCw,
  ExternalLink,
  AlertCircle,
  Folder,
  FolderOpen,
  FileText,
  FileCode2,
  Image as ImageIcon,
  Globe,
  File as FileIcon,
  Copy,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import {
  PREVIEW_NAVIGATE_EVENT,
  loadPreviewSession,
  openExternal,
  type PreviewSession,
} from "@/lib/preview-window";
import {
  isTauri,
  readPreviewText,
  revealInFileManager,
  writeClipboardText,
} from "@/lib/tauri";
import { kindOf, type Artifact } from "@/lib/turn-artifacts";
import { TablePreview } from "./DocumentTable";
import { defaultAppSupports, openDefaultDocument } from "@/lib/document-open";
import { editorSupports } from "@/lib/file-link";
import OpenInEditorButton from "./OpenInEditorButton";
import FileCopyButton from "./FileCopyButton";
import NoticeHost from "./NoticeHost";
import { NotebookOutputs } from "./office/NotebookOutputs";
import { useOfficeT } from "@/lib/office/i18n";
import { useLocaleInit, useTranslation } from "@/lib/i18n";
import { PreviewFrame } from "./PreviewWidth";
import { useWindowTextScale } from "@/components/useWindowTextScale";

type Target = { url: string } | { file: string } | null;

function targetOf(a: Artifact): Target {
  return a.kind === "web" ? { url: a.target } : { file: a.target };
}

function KindIcon({ kind }: { kind: Artifact["kind"] }) {
  const cls = "shrink-0 text-[var(--color-muted)]";
  if (kind === "web") return <Globe size={13} className={cls} />;
  if (kind === "html") return <FileCode2 size={13} className={cls} />;
  if (kind === "doc") return <FileText size={13} className={cls} />;
  if (kind === "image") return <ImageIcon size={13} className={cls} />;
  return <FileIcon size={13} className={cls} />;
}

/** 作業フォルダの中なら、そこからの相対で短く見せる（Codex の変更一覧と同じ見せ方）。 */
function shortDir(dir: string, workspace: string | null): string {
  if (!workspace || !dir) return dir;
  const norm = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const w = norm(workspace);
  const d = norm(dir);
  if (d === w) return "./";
  if (d.startsWith(`${w}/`)) return `./${dir.replace(/\\/g, "/").slice(w.length + 1)}`;
  return dir;
}

export function PreviewWindow() {
  useWindowTextScale();
  const { t: office } = useOfficeT();
  useLocaleInit(true);
  const [format, setFormat] = useState(() => loadSettings());
  useEffect(() => {
    const reload = (event: StorageEvent) => {
      if (!event.key || event.key === SETTINGS_KEY) setFormat(loadSettings());
    };
    const stop = subscribeSettings(setFormat);
    window.addEventListener("storage", reload);
    return () => { stop(); window.removeEventListener("storage", reload); };
  }, []);
  const { t } = useTranslation();
  const sp = useSearchParams();
  const initial: Target = sp.get("url")
    ? { url: sp.get("url") as string }
    : sp.get("file")
      ? { file: sp.get("file") as string }
      : null;
  const initialSession = sp.get("session") ? loadPreviewSession() : null;

  const [session, setSession] = useState<PreviewSession | null>(initialSession);
  const [target, setTarget] = useState<Target>(() => {
    if (initialSession?.selected) {
      const a = initialSession.items.find((x) => x.target === initialSession.selected);
      if (a) return targetOf(a);
    }
    return initial;
  });
  const [html, setHtml] = useState<string | null>(null);
  const [doc, setDoc] = useState<{ text: string; markdown: boolean; diagram?: boolean; notebook?: boolean; sep?: "," | "\t"; clipped?: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [sideOpen, setSideOpen] = useState(true);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const { mayLeave, noteEdits, marked } = useDocumentEdits();
  // 確かめている間に別の移動を頼まれたら、答えの後に最後の1つだけを行う。
  const move = useRef<(() => void) | null>(null);
  const leave = useCallback(async (go: () => void) => {
    const asking = move.current;
    move.current = go;
    if (asking) return;
    const yes = await mayLeave();
    const last = move.current;
    move.current = null;
    if (yes) last?.();
  }, [mayLeave]);

  // ウィンドウ再利用時の遷移イベント（単発のプレビュー or 作業ごとのまとめ）
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let un: (() => void) | undefined;
    (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      if (!active) return;
      const u = await listen<Target | { session: true }>(PREVIEW_NAVIGATE_EVENT, (e) => void leave(() => {
        if (!active) return;
        setError(null);
        setHtml(null);
        setDoc(null);
        const p = e.payload;
        if (p && "session" in p) {
          const s = loadPreviewSession();
          setSession(s);
          const a = s?.items.find((x) => x.target === s.selected) ?? s?.items[0];
          setTarget(a ? targetOf(a) : null);
        } else {
          setSession(null);
          setTarget(p as Target);
        }
        // 同一URL/同一パスを再クリックしても確実に作り直す。
        // iframe は src/srcDoc が同値だと React が再読込しないため、
        // key に効く reloadKey を必ず進めて強制リマウントする。
        setReloadKey((k) => k + 1);
      }));
      if (active) un = u;
      else u();
    })().catch((error) => console.warn("プレビューの切り替えを受け取れませんでした", error));
    return () => { active = false; un?.(); };
  }, [leave]);

  const loadFile = useCallback(async (file: string, signal: AbortSignal) => {
    setError(null);
    setHtml(null);
    setDoc(null);
    if (!isTauri()) {
      setError("previewPane.desktop");
      return;
    }
    try {
      if (documentType(file)) return;
      const type = textDocument(file);
      if (!type && !editorSupports(file)) { setError("previewPane.unsupported"); return; }
      const part = await readPreviewText(file);
      if (signal.aborted) return;
      if (type === "html") setHtml(part.text);
      else setDoc({
        ...part,
        notebook: type === "notebook",
        sep: type === "table" ? (/\.tsv$/i.test(file) ? "\t" : ",") : undefined,
        markdown: markupKind(file) === "markdown",
        diagram: markupKind(file) === "mermaid",
      });
    } catch (e) {
      if (signal.aborted) return;
      const reason = String(e);
      setError(reason.includes("REVIEW_LINE") ? "previewPane.longLine" :
        reason.includes("REVIEW_BINARY") ? "previewPane.invalidText" :
        reason.includes("REVIEW_SIZE") ? (textDocument(file) === "notebook" ? "fileLimits.notebook" : "fileLimits.html") :
        "previewPane.error");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    if (target && "file" in target) void loadFile(target.file, controller.signal);
    return () => controller.abort();
  }, [target, loadFile, reloadKey]);

  /** 左の一覧：フォルダごとにまとめる（Web ページは先頭に別枠）。 */
  const groups = useMemo(() => {
    const out = new Map<string, Artifact[]>();
    for (const a of session?.items ?? []) {
      const k = a.kind === "web" ? "" : a.dir;
      out.set(k, [...(out.get(k) ?? []), a]);
    }
    return [...out.entries()];
  }, [session]);

  const current =
    target && "url" in target ? target.url : target && "file" in target ? target.file : null;
  const currentDir = current && target && "file" in target
    ? current.slice(0, Math.max(current.lastIndexOf("/"), current.lastIndexOf("\\")))
    : null;

  const [editorError, setEditorError] = useState<string | null>(null);
  const [appError, setAppError] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState<{ file: string; text: string; error: boolean } | null>(null);
  const onExternal = () => {
    if (!current) return;
    setAppError(null);
    if (target && "file" in target && defaultAppSupports(current) && isTauri()) {
      void openDefaultDocument(current).catch((error) => {
        console.warn("資料を開けませんでした", error);
        setAppError(current);
      });
    } else void openExternal(current);
  };
  const onReload = () => leave(() => setReloadKey((k) => k + 1));
  const onCopy = async (text: string) => {
    try {
      await writeClipboardText(text);
      setCopyError(null);
      setCopied(text);
      setTimeout(() => setCopied((c) => (c === text ? null : c)), 1500);
    } catch (error) {
      console.warn("パスをコピーできませんでした", error);
      setCopied(null);
      setCopyError(text);
    }
  };
  const onRevealFolder = (path: string) => {
    void revealInFileManager(path).catch(() => openExternal(path));
  };

  const hasSide = (session?.items.length ?? 0) > 0;

  return (
    <div className="h-screen w-screen flex flex-col bg-[var(--color-bg)]">
      {/* ツールバー：いま見ているもののフルパス */}
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-[var(--color-border)] bg-[var(--color-surface)] shrink-0">
        {hasSide && (
          <button
            onClick={() => setSideOpen((v) => !v)}
            title={t(sideOpen ? "previewPane.hide" : "previewPane.show")}
            className="p-1 rounded hover:bg-[var(--color-bg)] text-[var(--color-muted)]"
          >
            {sideOpen ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
          </button>
        )}
        <button
          onClick={onReload}
          title={t("previewPane.refresh")}
          className="p-1 rounded hover:bg-[var(--color-bg)] text-[var(--color-muted)]"
        >
          <RefreshCw size={14} />
        </button>
        <span
          className="min-w-0 flex-1 select-text truncate text-[11.5px] font-mono text-[var(--color-muted)]"
          title={current ?? ""}
          data-testid="preview-current-path"
        >
          {current ?? t("previewPane.title")}
        </span>
        {current && (
          <button
            onClick={() => void onCopy(current)}
            title={t("previewPane.path")}
            className="p-1 rounded hover:bg-[var(--color-bg)] text-[var(--color-muted)]"
          >
            <Copy size={13} />
          </button>
        )}
        {current && target && "file" in target && isTauri() && <OpenInEditorButton
          key={current} file={current} editor={format.preferredEditor} onStart={() => setEditorError(null)}
          onError={(error) => {
            console.warn("エディタで開けませんでした", error);
            setEditorError(current);
          }} />}
        {current && target && "file" in target && <FileCopyButton key={"copy-" + current} file={current} workspace={null} marked={marked}
          onMessage={(text, kind) => setCopyNote({ file: current, text, error: kind === "error" })} />}
        {currentDir && (
          <button
            onClick={() => onRevealFolder(current as string)}
            title={t("previewPane.reveal")}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] border border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-bg)]"
          >
            <FolderOpen size={12} />
            {t("previewPane.folder")}
          </button>
        )}
        <button
          onClick={onExternal}
          disabled={!current}
          title={t(target && "url" in target ? "previewPane.browser" : "previewPane.app")}
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] border border-[var(--color-border)] text-[var(--color-text)] hover:bg-[var(--color-bg)] disabled:opacity-40"
        >
          <ExternalLink size={12} />
          {t(target && "url" in target ? "previewPane.browser" : "previewPane.app")}
        </button>
      </div>

      {current && editorError === current && <p role="alert" className="px-3 py-1 text-xs">{t("preferred.failed")}</p>}
      {current && appError === current && <p role="alert" className="px-3 py-1 text-xs">{t("openMode.failed")}</p>}
      {current && copyNote?.file === current && <p role={copyNote.error ? "alert" : "status"} className="px-3 py-1 text-xs">{copyNote.text}</p>}
      {current && copyError === current && <div role="alert" className="break-all bg-amber-50 px-3 py-1 text-xs text-amber-950">
        {t("previewPane.copyError")} <bdi className="select-all font-mono">{current}</bdi>
      </div>}
      {current && copied === current && <span role="status" className="sr-only">{t("previewPane.copied")}</span>}
      <div className="flex-1 min-h-0 flex">
        {/* 左：この作業で作った・直したもの（フォルダごと） */}
        {hasSide && sideOpen && (
          <aside
            className="w-72 max-w-[40%] shrink-0 border-r border-[var(--color-border)] bg-[var(--color-surface)] overflow-y-auto"
            data-testid="preview-artifacts"
          >
            <div className="px-3 pt-2.5 pb-1">
              <div className="text-[12px] font-medium text-[var(--color-text)] truncate">
                {session?.title || t("previewPane.made")}
              </div>
              {session?.workspace && (
                <button
                  onClick={() => onRevealFolder(session.workspace as string)}
                  className="mt-0.5 flex w-full items-center gap-1 text-left text-[10.5px] font-mono text-[var(--color-muted)] hover:text-[var(--color-text)]"
                  title={t("previewPane.place", { path: session.workspace })}
                >
                  <Folder size={11} className="shrink-0" />
                  <span className="truncate">{session.workspace}</span>
                </button>
              )}
              <div className="mt-1 text-[10.5px] text-[var(--color-muted)]">
                {t("previewPane.items", { n: session?.items.length ?? 0 })}
              </div>
            </div>
            {groups.map(([dir, items]) => (
              <div key={dir || "__web"} className="px-1.5 pb-1.5">
                <div
                  className="flex items-center gap-1 px-1.5 pt-1.5 pb-0.5 text-[10.5px] font-mono text-[var(--color-muted)]"
                  title={dir || t("previewPane.server")}
                >
                  {dir ? <Folder size={11} className="shrink-0" /> : <Globe size={11} className="shrink-0" />}
                  <span className="truncate">
                    {dir ? shortDir(dir, session?.workspace ?? null) : t("previewPane.server")}
                  </span>
                  {dir && (
                    <button
                      onClick={() => onRevealFolder(items[0].target)}
                      className="ml-auto shrink-0 rounded p-0.5 hover:bg-[var(--color-bg)]"
                      title={t("previewPane.openFolder", { path: dir })}
                    >
                      <FolderOpen size={11} />
                    </button>
                  )}
                </div>
                {items.map((a) => {
                  const active = current === a.target;
                  const viewable = a.kind !== "other" || kindOf(a.target) !== "other";
                  return (
                    <button
                      key={a.target}
                      onClick={() => void leave(() => {
                        setError(null);
                        setDoc(null);
                        setHtml(null);
                        setTarget(targetOf(a));
                        setReloadKey((k) => k + 1);
                      })}
                      title={a.target}
                      className={`group flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[12px] ${
                        active
                          ? "bg-[var(--color-accent)] text-white"
                          : "text-[var(--color-text)] hover:bg-[var(--color-bg)]"
                      }`}
                    >
                      <KindIcon kind={a.kind} />
                      <span className={`truncate ${viewable ? "" : "opacity-70"}`}>{a.name}</span>
                      {copied === a.target && (
                        <span className="ml-auto text-[10px]">{t("previewPane.copied")}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </aside>
        )}

        {/* 本体 */}
        <div className="flex-1 min-w-0 min-h-0 relative bg-[var(--color-panel,var(--color-bg))] text-[var(--color-text)]">
          {target && "file" in target && documentType(target.file) ? (
            <FileDocument key={JSON.stringify([target.file, reloadKey])} file={target.file} workspace={null} onDirty={noteEdits} />
          ) : error ? (
            <div className="h-full flex flex-col items-center justify-center gap-2 text-[12px] text-[var(--color-muted)] px-6 text-center">
              <AlertCircle size={20} className="text-amber-500" />
              <p>{t(error)}</p>
              {current && <p className="font-mono text-[11px] break-all">{current}</p>}
            </div>
          ) : target && "url" in target ? (
            <PreviewFrame key={reloadKey} settings={format}><iframe
              key={`u-${reloadKey}`}
              src={target.url}
              className="w-full h-full border-0"
              title={t("previewPane.title")}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
            /></PreviewFrame>
          ) : html != null ? (
            <PreviewFrame key={reloadKey} settings={format}><iframe
              key={`h-${reloadKey}`}
              srcDoc={html}
              className="w-full h-full border-0"
              title={t("previewPane.title")}
              sandbox="allow-scripts allow-forms allow-popups allow-modals"
            /></PreviewFrame>
          ) : doc?.notebook ? (
            <div className="flex h-full flex-col gap-1 text-sm">
              <p className="px-3 pt-2 text-xs">{office("notebook.hint")}</p>
              <div className="min-h-0 flex-1"><NotebookOutputs body={doc.text} /></div>
            </div>
          ) : doc?.sep ? (
            <TablePreview key={current} text={doc.text} sep={doc.sep} clipped={!!doc.clipped} />
          ) : doc ? (
            <div className="h-full overflow-auto bg-white text-neutral-800" data-reading-doc="" data-testid="preview-doc">
              {doc.clipped && <p className="p-2 text-xs text-amber-900">{t("previewPane.limit")}</p>}
              {doc.markdown && doc.text.length > MAX_MARKDOWN &&
                <p className="p-2 text-xs">{t("previewPane.markdownLimit")}</p>}
              {doc.diagram && format.renderDiagrams !== false ? (
                <div className="mx-auto max-w-3xl px-4"><Mermaid key={doc.text} source={doc.text} /></div>
              ) : doc.markdown && doc.text.length <= MAX_MARKDOWN ? (
                <article className="prose prose-sm max-w-3xl mx-auto px-8 py-6 text-[14px] leading-7 text-neutral-800 [&_h1]:text-2xl [&_h1]:font-bold [&_h1]:mt-4 [&_h1]:mb-3 [&_h2]:text-xl [&_h2]:font-bold [&_h2]:mt-6 [&_h2]:mb-2 [&_h3]:font-bold [&_h3]:mt-4 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-2 [&_code]:bg-neutral-100 [&_code]:px-1 [&_code]:rounded [&_pre]:bg-neutral-100 [&_pre]:p-3 [&_pre]:rounded [&_pre]:overflow-x-auto [&_table]:border-collapse [&_td]:border [&_td]:px-2 [&_th]:border [&_th]:px-2 [&_blockquote]:border-l-4 [&_blockquote]:pl-3 [&_blockquote]:text-neutral-600 [&_a]:text-blue-600 [&_a]:underline">
                  <Markdown format={format}>{doc.text}</Markdown>
                </article>
              ) : (
                <pre className="px-6 py-4 text-[12.5px] leading-6 whitespace-pre-wrap break-words font-mono text-neutral-800">
                  {doc.text}
                </pre>
              )}
            </div>
          ) : (
            <div className="h-full flex items-center justify-center text-[12px] text-[var(--color-muted)]">
              {t(target ? "previewPane.loading" : "previewPane.select")}
            </div>
          )}
        </div>
      </div>
      {/* 外のブラウザやアプリで開けなかったことを、この窓の中で知らせる */}
      <NoticeHost />
    </div>
  );
}
