"use client";

import dynamic from "next/dynamic";
import type { EditorProps, DiffEditorProps } from "@monaco-editor/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { X, Save, FileText, Plus, AlertCircle, GitCompare, Undo2 } from "lucide-react";
import clsx from "clsx";
import { askUser } from "@/lib/ask-user";
import { readTextFile, saveEditorText, isTauri, workspaceFileDiff } from "@/lib/tauri";
import { forEdit, restoreText } from "@/lib/text-format";
import { saveErrorKey } from "@/lib/office/file-edits";
import { officeT } from "@/lib/office/i18n";
import {
  EDITOR_OPEN_DIFF_EVENT,
  EDITOR_OPEN_TAB_EVENT,
  editorFileKey,
  editorLocation,
  type EditorLocation,
  listenEditorClose,
  closeEditorWindow,
  answerEditorQuit,
  type DiffRequest,
} from "@/lib/editor-window";
import { getLocale, useTranslation, t as translate } from "@/lib/i18n";
import { toOpenFileArg } from "@/lib/terminal-links";
import { eventKey, shortcutSystem } from "@/lib/shortcuts";
import { localEditor } from "@/lib/local-editor";
import { useWindowTextScale } from "@/components/useWindowTextScale";

// 後読みを保ち、通常と差分のどちらを先に開いても同梱した版を使う。
async function loadEditor() {
  try {
    return await localEditor();
  } catch (error) {
    console.error("同梱のエディタを開けませんでした", error);
    return { default: TextOnly, DiffEditor: TextOnly };
  }
}

function LoadingEditor() {
  return <div role="status" className="grid h-full w-full place-items-center p-4 text-xs text-neutral-300">
    {translate("editor.loading")}
  </div>;
}

function TextOnly({ value, original, modified }: { value?: string; original?: string; modified?: string }) {
  const { t } = useTranslation();
  return <section className="flex h-full flex-col gap-2 p-3 text-sm text-neutral-200" data-reading-doc="">
    <p role="alert">{t("editor.unavailable")}</p>
    {original !== undefined && <><strong>{t("editor.original")}</strong>
      <pre className="min-h-0 flex-1 select-text overflow-auto">{original}</pre></>}
    {modified !== undefined && <strong>{t("editor.modified")}</strong>}
    <pre className="min-h-0 flex-1 select-text overflow-auto">{value ?? modified}</pre>
  </section>;
}

const MonacoEditor = dynamic<EditorProps>(() => loadEditor().then((m) => m.default), { ssr: false, loading: LoadingEditor });
const MonacoDiffEditor = dynamic<DiffEditorProps>(() => loadEditor().then((m) => m.DiffEditor), { ssr: false, loading: LoadingEditor });

interface Tab {
  /** ファイル絶対パス（差分タブは `diff://<workspace>::<base>::<file>` の合成キー） */
  path: string;
  /** ファイル名（タブ表示用） */
  name: string;
  /** ディスク上のオリジナル内容（BOM と改行を含む全文。保存のときに元の形へ戻す） */
  original: string;
  /** original を編集欄の形にした文（未保存の判定用） */
  base?: string;
  /** 現在編集中の内容 */
  content: string;
  /** 言語ID（Monaco 用） */
  language: string;
  /** 読み込み中フラグ */
  loading: boolean;
  saving?: boolean;
  /** 読み込み失敗時のエラーメッセージ */
  error: string | null;
  /**
   * 差分タブ（v0.4.0・読み取り専用）。original=基準側 / content=今側 として使う。
   * 保存・編集は一切できない（Ctrl+S も無視）。
   */
  diff?: DiffRequest;
  /** 差分タブで本文を出せない理由（バイナリ・大きすぎ）。あれば本文の代わりに表示 */
  diffNote?: string | null;
}

function isDirty(tab: Tab): boolean {
  return !tab.diff && (tab.base ?? "") !== forEdit(tab.content);
}

function diffTabKey(req: DiffRequest): string {
  return `diff://${req.workspace}::${req.comparison ?? "all"}::${req.base ?? "HEAD"}::${req.file}`;
}

function makeDiffTab(req: DiffRequest): Tab {
  return {
    path: diffTabKey(req),
    name: translate("editor.diffTab", { name: req.comparison ? basename(req.file) + " · " + req.label : basename(req.file) }),
    original: "",
    content: "",
    language: detectLanguage(req.file),
    loading: true,
    error: null,
    diff: req,
    diffNote: null,
  };
}

function basename(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

function detectLanguage(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    json: "json",
    md: "markdown",
    mdx: "markdown",
    html: "html",
    htm: "html",
    css: "css",
    scss: "scss",
    less: "less",
    py: "python",
    rs: "rust",
    go: "go",
    java: "java",
    kt: "kotlin",
    swift: "swift",
    rb: "ruby",
    php: "php",
    sh: "shell",
    bash: "shell",
    zsh: "shell",
    ps1: "powershell",
    sql: "sql",
    yml: "yaml",
    yaml: "yaml",
    toml: "ini",
    ini: "ini",
    xml: "xml",
    c: "c",
    h: "c",
    cpp: "cpp",
    hpp: "cpp",
    cc: "cpp",
    cs: "csharp",
  };
  return map[ext] ?? "plaintext";
}

function makeNewTab(path: string): Tab {
  return {
    path,
    name: basename(path),
    original: "",
    content: "",
    language: detectLanguage(path),
    loading: true,
    error: null,
  };
}

export function EditorWindow() {
  const text = useWindowTextScale();
  const { t: tr } = useTranslation();
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  // この窓で閉じた直近20件。保存しなかった本文は持たず、開き直す時点で読み直す。
  const [closed, setClosed] = useState<Pick<Tab, "path" | "diff">[]>([]);
  const opened = useRef(new Map<string, string>());
  const visibleTabs = useRef(tabs);
  useLayoutEffect(() => { visibleTabs.current = tabs; }, [tabs]);
  const saving = useRef(new Set<string>());
  const closing = useRef(false);
  const [guard, setGuard] = useState<"loading" | "ready" | "failed" | "closing">("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    const changed = () => visibleTabs.current.filter(isDirty);
    const unload = (event: BeforeUnloadEvent) => {
      if (closing.current || (!saving.current.size && !changed().length)) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", unload);
    if (!isTauri()) setGuard("ready");
    else {
      const request = async (quitId?: number) => {
        if (disposed || closing.current) return;
        const dirty = changed();
        const savingNow = saving.current.size > 0;
        const confirmed = !savingNow && (!dirty.length || await askUser(translate(quitId ? "editor.quitAll" : "editor.discardAll", {
          n: dirty.length, paths: dirty.slice(0, 5).map((tab) => tab.path).join("\n") + (dirty.length > 5 ? "\n…" : ""),
        }), { ok: translate("editor.discardYes"), cancel: translate("editor.keep") }));
        // 確かめている間に増えた編集や、始まった保存は、まだ捨ててよいと聞いていない。
        const same = !saving.current.size && changed().every((tab) =>
          dirty.some((asked) => asked.path === tab.path && asked.content === tab.content));
        if (!confirmed || !same) {
          if (savingNow) window.alert(translate("editor.waitSave"));
          if (quitId) {
            try { await answerEditorQuit(quitId, false); }
            catch (error) { console.warn("終了の取り消しを伝えられませんでした", error); }
          }
          return;
        }
        if (disposed || closing.current) return;
        closing.current = true;
        setGuard("closing");
        try {
          if (quitId) await answerEditorQuit(quitId, true);
          else await closeEditorWindow();
        } catch (error) {
          console.warn("エディターを閉じられませんでした", error);
          if (disposed) return;
          closing.current = false;
          setGuard("ready");
          window.alert(translate("editor.closeFailed"));
        }
      };
      void listenEditorClose(request).then((off) => {
        if (disposed) off();
        else { stop = off; setGuard("ready"); }
      }).catch((error) => {
        console.warn("エディターを閉じる前の確認を準備できませんでした", error);
        if (!disposed) setGuard("failed");
      });
    }
    return () => {
      disposed = true;
      window.removeEventListener("beforeunload", unload);
      stop?.();
    };
  }, [attempt]);
  const [modifier, setModifier] = useState("Ctrl");
  useEffect(() => { if (shortcutSystem() === "mac") setModifier("Cmd"); }, []);

  const initialUrlHandled = useRef(false);
  const beginTab = useCallback((tab: Tab) => {
    const id = editorFileKey(tab.path);
    const existing = opened.current.get(id);
    if (existing) {
      setActivePath(existing);
      const previous = visibleTabs.current.find((item) => item.path === existing);
      if (!previous || previous.loading || saving.current.has(existing) ||
          isDirty(previous)) return false;
      // 保存済みのファイルと読み取り専用の差分は、再び選んだ時点で更新する。
      // 選択と同時に入力が届いた場合は、そちらを残す。
      setTabs((prev) => prev.map((item) => item === previous ? tab : item));
      return true;
    }
    setActivePath(tab.path);
    opened.current.set(id, tab.path);
    setClosed((items) => items.filter((item) => editorFileKey(item.path) !== id));
    setTabs((prev) => [...prev, tab]);
    return true;
  }, []);

  /** 単発のファイル open 処理（未保存の入力を保ったまま切り替える） */
  const jump = useRef<{ path: string; point: EditorLocation } | null>(null);
  const mounted = useRef<{ path: string; editor: Parameters<NonNullable<EditorProps["onMount"]>>[0] } | null>(null);
  const jumpToMatch = useCallback(() => {
    const target = jump.current;
    const view = mounted.current;
    const model = view?.editor.getModel();
    if (!target || !view || !model || target.path !== view.path) return;
    jump.current = null;
    const point = model.validatePosition(target.point);
    view.editor.setPosition(point);
    view.editor.revealPositionInCenter(point);
  }, []);
  const openPath = useCallback(async (rawPath: string, point?: EditorLocation) => {
    if (!rawPath) return;
    const tab = makeNewTab(opened.current.get(editorFileKey(rawPath)) ?? rawPath);
    jump.current = point ? { path: tab.path, point } : null;
    if (!beginTab(tab)) { jumpToMatch(); return; }
    // 閉じて開き直した同じパスに、古い読み込み結果が届いても適用しない。
    if (!isTauri()) {
      // ブラウザ開発時はファイル読めないのでダミー内容を入れる
      setTabs((prev) =>
        prev.map((t) =>
          t === tab
            ? {
                ...t,
                original: "",
                content: `// browser preview: cannot read ${rawPath}\n`,
                loading: false,
              }
            : t,
        ),
      );
      return;
    }
    // (i18n note: 上記コメント "// browser preview: cannot read" はファイル内容なのでそのまま)
    try {
      const text = await readTextFile(toOpenFileArg(tab.path));
      setTabs((prev) =>
        prev.map((t) =>
          t === tab
            ? { ...t, original: text, base: forEdit(text), content: forEdit(text), loading: false }
            : t,
        ),
      );
    } catch (e) {
      setTabs((prev) =>
        prev.map((t) =>
          t === tab
            ? {
                ...t,
                loading: false,
                error: e instanceof Error ? e.message : String(e),
              }
            : t,
        ),
      );
    }
  }, [beginTab, jumpToMatch]);

  /** 差分タブを開く（同じ要求でも差分を取り直す）。本文は Rust 側から基準側・今側の2本で受け取る */
  const openDiff = useCallback(async (req: DiffRequest) => {
    if (!req || typeof req.file !== "string" || typeof req.workspace !== "string") return;
    const tab = makeDiffTab(req);
    if (!beginTab(tab)) return;
    if (!isTauri()) {
      setTabs((prev) =>
        prev.map((t) => (t === tab ? { ...t, loading: false, error: "browser preview" } : t)),
      );
      return;
    }
    try {
      const d = await workspaceFileDiff(req.workspace, req.file, req.base, req.comparison);
      const note = d.binary
        ? translate("editor.diffBinary")
        : d.too_large
          ? translate("editor.diffTooLarge")
          : null;
      setTabs((prev) =>
        prev.map((t) =>
          t === tab
            ? { ...t, original: d.original, content: d.modified, diffNote: note, loading: false, error: null }
            : t,
        ),
      );
    } catch (e) {
      setTabs((prev) =>
        prev.map((t) =>
          t === tab
            ? { ...t, loading: false, error: e instanceof Error ? e.message : String(e) }
            : t,
        ),
      );
    }
  }, [beginTab]);

  // URL ?file=... / ?diff=... から初期タブを開く（ウィンドウ生成時の最初のファイル）
  useEffect(() => {
    if (initialUrlHandled.current) return;
    initialUrlHandled.current = true;
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const initial = params.get("file");
    if (initial) {
      void openPath(initial, editorLocation(Number(params.get("line")), Number(params.get("column"))));
    }
    const diffRaw = params.get("diff");
    if (diffRaw) {
      try {
        void openDiff(JSON.parse(diffRaw) as DiffRequest);
      } catch {
        /* 壊れたクエリは無視 */
      }
    }
  }, [openPath, openDiff]);

  // メインウィンドウから飛んでくる「タブ追加」イベントを購読
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      const fn = await listen<{ path: string } & Partial<EditorLocation>>(
        EDITOR_OPEN_TAB_EVENT,
        (event) => {
          const p = event.payload?.path;
          if (typeof p === "string" && p.length > 0) {
            void openPath(p, editorLocation(Number(event.payload.lineNumber), Number(event.payload.column)));
          }
        },
      );
      const fnDiff = await listen<DiffRequest>(EDITOR_OPEN_DIFF_EVENT, (event) => {
        void openDiff(event.payload);
      });
      const both = () => {
        fn();
        fnDiff();
      };
      if (cancelled) {
        both();
      } else {
        unlisten = both;
      }
    })();
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [openPath, openDiff]);

  const activeTab = useMemo(
    () => tabs.find((t) => t.path === activePath) ?? null,
    [tabs, activePath],
  );

  // 読み直しが同じ描画にまとまると Monaco は作り直されない。再利用時にも一度だけ移動する。
  useEffect(() => {
    if (activeTab && !activeTab.loading && !activeTab.error && !activeTab.diff) jumpToMatch();
  }, [activeTab, jumpToMatch]);

  const closeTab = useCallback(async (path: string) => {
    const tab = visibleTabs.current.find((t) => t.path === path);
    if (!tab || saving.current.has(path)) return;
    if (isDirty(tab) &&
        !await askUser(tr("editor.discard", { name: tab.name }), { ok: tr("editor.discardYes"), cancel: tr("editor.keep") })) return;
    if (saving.current.has(path)) return;
    const shown = visibleTabs.current;
    const idx = shown.findIndex((t) => t.path === path);
    // 確かめている間に中身が変わったら閉じない。捨ててよいと聞いたのは、前の中身だけ。
    if (idx < 0 || shown[idx].content !== tab.content) return;
    if (!opened.current.delete(editorFileKey(path))) return;
    setClosed((items) => [{ path, diff: tab.diff }, ...items].slice(0, 20));
    setTabs((prev) => prev.filter((t) => t.path !== path));
    setActivePath((now) => now === path ? shown[idx - 1]?.path ?? shown[idx + 1]?.path ?? null : now);
  }, [tr]);

  const reopen = useCallback(() => {
    const last = closed[0];
    if (!last) return;
    if (last.diff) void openDiff(last.diff);
    else void openPath(last.path);
  }, [closed, openDiff, openPath]);

  const updateContent = useCallback((path: string, value: string) => {
    // 入力の直後、再描画より先に届いた閉じる通知にも編集内容を反映する。
    const apply = (t: Tab) => t.path === path ? { ...t, content: value } : t;
    visibleTabs.current = visibleTabs.current.map(apply);
    setTabs((prev) => prev.map(apply));
  }, []);

  const saveActive = useCallback(async () => {
    if (!activeTab || closing.current) return;
    if (activeTab.diff) return; // 差分タブは読み取り専用
    if (activeTab.loading) return;
    const current = visibleTabs.current.find((t) => t.path === activeTab.path);
    if (!current || !isDirty(current)) return;
    if (!isTauri()) {
      alert(translate("editor.browserSaveBlocked"));
      return;
    }
    const { path, content } = current;
    if (saving.current.has(path)) return;
    saving.current.add(path);
    setTabs((prev) => prev.map((t) => t.path === path ? { ...t, saving: true } : t));
    try {
      const file = toOpenFileArg(path);
      // 比べることと書くことを1つの命令で行う。外で変わっていたら、今の中身を元にしてもう一度確かめる。
      let before = current.original;
      for (;;) {
        const after = restoreText(before, content);
        const now = await saveEditorText(file, before, after);
        if (now === null) {
          // 書き込み中に入力した部分は未保存のままにする。
          setTabs((prev) => prev.map((t) => t.path === path ? { ...t, original: after, base: forEdit(after) } : t));
          return;
        }
        if (!await askUser(translate("editor.overwrite", { name: activeTab.name }), { ok: translate("editor.overwriteYes"), cancel: translate("editor.keep") })) return;
        before = now;
      }
    } catch (e) {
      const code = e instanceof Error ? e.message : String(e);
      alert(code.includes("REVIEW_GONE") ? translate("editor.goneFile") :
        code.includes("REVIEW_READONLY") ? translate("editor.readOnlyFile") :
        code.includes("REVIEW_") ? officeT(saveErrorKey(code), getLocale()) :
        translate("editor.saveFailed", { error: code }));
    } finally {
      saving.current.delete(path);
      setTabs((prev) => prev.map((t) => t.path === path ? { ...t, saving: false } : t));
    }
  }, [activeTab]);

  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = eventKey(e, shortcutSystem());
      if (key !== modifier + "+S" && key !== modifier + "+W" && key !== modifier + "+Shift+T") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat || closing.current) return;
      if (key.endsWith("+S")) void saveActive();
      else if (key.endsWith("+T")) reopen();
      else if (activePath) closeTab(activePath);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [saveActive, closeTab, activePath, reopen, modifier]);

  return (
    <div inert={guard === "closing"} className="h-screen w-screen flex flex-col bg-[#1e1e1e] text-neutral-100">
      {guard === "failed" && <div role="alert" className="bg-amber-100 px-3 py-2 text-sm text-amber-950">
        {tr("editor.guardFailed")}{" "}
        <button className="font-semibold underline" onClick={() => { setGuard("loading"); setAttempt((n) => n + 1); }}>
          {tr("editor.guardRetry")}
        </button>
      </div>}
      {/* タブストリップ */}
      <div className="flex items-stretch bg-[#252526] border-b border-black/40 overflow-x-auto unicrew-scroll">
        {tabs.length === 0 && (
          <div className="px-4 py-2 text-[12px] text-neutral-500 flex items-center gap-2">
            <FileText size={12} />
            {tr("editor.empty")}
          </div>
        )}
        {tabs.map((t) => {
          const isActive = t.path === activePath;
          const dirty = !t.loading && isDirty(t);
          return (
            <div
              key={t.path}
              className={clsx(
                "group flex items-center gap-1.5 pl-3 pr-1 py-1.5 text-[12px] border-r border-black/40 cursor-pointer select-none",
                isActive
                  ? "bg-[#1e1e1e] text-white"
                  : "bg-[#2d2d2d] text-neutral-400 hover:bg-[#333]",
              )}
              onClick={() => setActivePath(t.path)}
              title={t.path}
            >
              {t.diff ? (
                <GitCompare
                  size={12}
                  className={clsx("shrink-0", isActive ? "text-amber-300" : "text-neutral-500")}
                />
              ) : (
                <FileText
                  size={12}
                  className={clsx(
                    "shrink-0",
                    isActive ? "text-sky-400" : "text-neutral-500",
                  )}
                />
              )}
              <span className="truncate max-w-[200px]">{t.name}</span>
              {dirty && (
                <span
                  className="w-1.5 h-1.5 rounded-full bg-white/80 ml-0.5"
                  title={tr("editor.dirty")}
                />
              )}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t.path);
                }}
                className={clsx(
                  "ml-1 p-0.5 rounded hover:bg-white/10 transition",
                  isActive
                    ? "opacity-80"
                    : "opacity-0 group-hover:opacity-80",
                )}
                disabled={t.saving}
                title={t.saving ? tr("editor.saving") : tr("editor.closeTabTitle") + " (" + modifier + "+W)"}
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
      </div>

      {/* ステータスバー（パス + 保存ボタン） */}
      <div className="flex items-center justify-between gap-2 px-3 py-1 bg-[#181818] border-b border-black/40 text-[11px] text-neutral-400">
        <div className="truncate font-mono">
          {activeTab
            ? activeTab.diff
              ? `${activeTab.diff.file}  ←  ${activeTab.diff.comparison ? activeTab.diff.label : activeTab.diff.base ? activeTab.diff.base.slice(0, 7) : "HEAD"}${!activeTab.diff.comparison && activeTab.diff.label ? ` (${activeTab.diff.label})` : ""}`
              : activeTab.path
            : "—"}
        </div>
        <div className="flex items-center gap-2">
          <span className="opacity-60">
            {activeTab?.diff ? tr("editor.diffReadOnly") : (activeTab?.language ?? "")}
          </span>
          <button
            onClick={reopen}
            disabled={!closed.length}
            className="flex shrink-0 items-center gap-1 rounded border border-neutral-700 px-2 py-0.5 hover:bg-white/10 disabled:opacity-40"
            title={tr("editor.reopen") + " (" + modifier + "+Shift+T)"}
          >
            <Undo2 size={11} />
            {tr("editor.reopen")}
          </button>
          <button
            onClick={() => void saveActive()}
            disabled={
              !activeTab ||
              !!activeTab.diff ||
              activeTab.loading || activeTab.saving ||
              !isDirty(activeTab)
            }
            className={clsx(
              "flex items-center gap-1 px-2 py-0.5 rounded text-[11px] border",
              activeTab && isDirty(activeTab)
                ? "border-sky-500 text-sky-300 hover:bg-sky-500/10"
                : "border-neutral-700 text-neutral-600 cursor-not-allowed",
            )}
            title={tr("editor.saveTitle") + " (" + modifier + "+S)"}
          >
            <Save size={11} />
            {activeTab?.saving ? tr("editor.saving") : tr("editor.saveLabel")}
          </button>
        </div>
      </div>

      {/* エディタ本体 */}
      <div className="flex-1 min-h-0">
        {!activeTab && (
          <div className="h-full w-full flex flex-col items-center justify-center gap-3 text-neutral-500">
            <Plus size={28} className="opacity-40" />
            <div className="text-[13px]">{tr("editor.noTab")}</div>
            <div className="text-[11px] opacity-70">
              {tr("editor.noTabHint")}
            </div>
          </div>
        )}
        {activeTab && activeTab.loading && (
          <div className="h-full w-full flex items-center justify-center text-[12px] text-neutral-500">
            {tr("editor.fileLoading")}
          </div>
        )}
        {activeTab && activeTab.error && (
          <div className="h-full w-full flex items-center justify-center text-[12px] text-red-400">
            <AlertCircle size={14} className="mr-2" />
            {tr("editor.loadFailed", { error: activeTab.error })}
          </div>
        )}
        {activeTab && !activeTab.loading && !activeTab.error && activeTab.diff && (
          activeTab.diffNote ? (
            <div className="h-full w-full flex items-center justify-center text-[12px] text-neutral-400">
              {activeTab.diffNote}
            </div>
          ) : (
            <MonacoDiffEditor
              key={activeTab.path}
              height="100%"
              theme="vs-dark"
              language={activeTab.language}
              original={activeTab.original}
              modified={activeTab.content}
              options={{
                readOnly: true,
                originalEditable: false,
                // タブをすぐ切り替えたとき、同じ単語の自動強調が破棄後に失敗するのを防ぐ。
                occurrencesHighlight: "off",
                renderSideBySide: true,
                ...text,
                minimap: { enabled: false },
                automaticLayout: true,
                scrollBeyondLastLine: false,
              }}
            />
          )
        )}
        {activeTab && !activeTab.loading && !activeTab.error && !activeTab.diff && (
          <MonacoEditor
            key={activeTab.path}
            height="100%"
            theme="vs-dark"
            language={activeTab.language}
            value={activeTab.content}
            onMount={(editor) => {
              mounted.current = { path: activeTab.path, editor };
              editor.onDidDispose(() => { if (mounted.current?.editor === editor) mounted.current = null; });
              jumpToMatch();
            }}
            onChange={(v) => { if (guard === "ready" && !closing.current) updateContent(activeTab.path, v ?? ""); }}
            options={{
              readOnly: guard !== "ready",
              // カーソル移動による自動強調だけを止める。選択した文字の強調と検索は残す。
              occurrencesHighlight: "off",
              ...text,
              minimap: { enabled: true },
              automaticLayout: true,
              scrollBeyondLastLine: false,
              tabSize: 2,
              renderWhitespace: "selection",
            }}
          />
        )}
      </div>
    </div>
  );
}
