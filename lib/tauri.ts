"use client";

/**
 * Tauri との橋渡しレイヤ。
 *
 * - Tauriウィンドウで動いている場合は本物のコマンド／API を呼ぶ
 * - ブラウザ（npm run dev）で動いている場合は安全にno-op／例外で落ちる
 */


export type TauriEnv = "tauri" | "browser";

export function detectEnv(): TauriEnv {
  if (typeof window === "undefined") return "browser";
  // @ts-expect-error injected by Tauri
  if (window.__TAURI_INTERNALS__ || window.__TAURI__) return "tauri";
  return "browser";
}

export const isTauri = () => detectEnv() === "tauri";

/** 専用の入力欄では実際の保管庫だけを使う。ブラウザーの保存先には移さない。 */
export async function addPrivateEntry(target: "anthropic_api" | "openai_api", key: string) {
  if (!isTauri()) return false;
  const invoke = await loadInvoke();
  return invoke<boolean>("add_private_entry", { target, key });
}

async function loadInvoke() {
  const mod = await import("@tauri-apps/api/core");
  return mod.invoke;
}

async function loadEvent() {
  return await import("@tauri-apps/api/event");
}

async function loadDialog() {
  return await import("@tauri-apps/plugin-dialog");
}

// ---------- Clipboard ----------
// コピー＆ペーストを WebView のネイティブ clipboard / paste イベントに頼ると、
// WebView2 等で「コピペができない」事例がある。OS レベルの Tauri clipboard-manager
// プラグインを第一経路にし、失敗時のみ navigator.clipboard へフォールバックする。

/** 書けたら true（「クリップボードに入れました」と知らせてよいかの判定に使う）。 */
export async function writeClipboardText(text: string): Promise<boolean> {
  if (isTauri()) {
    try {
      const mod = await import("@tauri-apps/plugin-clipboard-manager");
      await mod.writeText(text);
      return true;
    } catch {
      /* プラグイン未初期化等はフォールバックへ */
    }
  }
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/** 成否を画面で知らせる箇所が使う別名。 */
export const tryWriteClipboard = writeClipboardText;

export async function resourceSnapshot() {
  const invoke = await loadInvoke();
  return invoke<import("./diagnostics").Resources>("resource_snapshot");
}

export async function readClipboardText(): Promise<string> {
  if (isTauri()) {
    try {
      const mod = await import("@tauri-apps/plugin-clipboard-manager");
      const t = await mod.readText();
      return t ?? "";
    } catch {
      /* プラグイン未初期化等はフォールバックへ */
    }
  }
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
      return (await navigator.clipboard.readText()) ?? "";
    }
  } catch {
    /* 権限なし等 */
  }
  return "";
}

// 同期コピー。WebView2 では Tauri plugin / navigator.clipboard の書き込みが
// （権限・ユーザージェスチャ消失・環境差で）失敗し「コピーできない」事象がある。
// keydown ジェスチャ内で同期実行できる execCommand("copy") は WebView2 でも確実に
// 動く最も互換性の高い書き込み方法なので、これを第一経路にする。
export function copyTextSync(text: string): boolean {
  try {
    if (typeof document === "undefined") return false;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    const prev = document.activeElement as HTMLElement | null;
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    document.body.removeChild(ta);
    try {
      prev?.focus?.();
    } catch {
      /* フォーカス復帰失敗は無視 */
    }
    return ok;
  } catch {
    return false;
  }
}

// ---------- Keychain ----------

// 保存済みの値・参照先を画面に持ち込まない。ブラウザーには保存先を作らない。
export type KeySlot = "anthropic" | "openai" | "elevenlabs" | "openrouter" | "xai" | "gemini";
export type KeyState = "vault" | "device" | null;

export async function keyState(slot: KeySlot): Promise<KeyState> {
  if (!isTauri()) return null;
  const invoke = await loadInvoke();
  const status = await invoke<unknown>("api_key_status", { slot });
  if (status === "vault" || status === "device") return status;
  if (status === "empty") return null;
  throw new Error("KEY_UNAVAILABLE");
}

export const getApiKeyState = () => keyState("anthropic");
export const getOpenAiApiKeyState = () => keyState("openai");

async function updateKey(slot: KeySlot, key: string, remove: boolean) {
  if (!isTauri()) throw new Error("KEY_UNAVAILABLE");
  if (!remove && !key.trim()) throw new Error("KEY_INVALID");
  const invoke = await loadInvoke();
  const result = await invoke<unknown>("api_key_store", { slot, key, remove });
  if (result !== (remove ? "empty" : key.startsWith("op://") ? "vault" : "device")) {
    throw new Error("KEY_UNAVAILABLE");
  }
}

export const saveKey = (slot: KeySlot, key: string) => updateKey(slot, key, false);
export const forgetKey = (slot: KeySlot) => updateKey(slot, "", true);
export const setApiKey = (key: string) => saveKey("anthropic", key);
export const setOpenAiApiKey = (key: string) => saveKey("openai", key);

/** Claude のつなぎ方の様子（SDK を動かせるか・直前にどちらで動いたか）。値は画面の説明だけに使う。 */
export async function claudeConnectionStatus(): Promise<unknown> {
  const invoke = await loadInvoke();
  return invoke("claude_connection_status");
}


// ---------- Workspace selection ----------

export async function pickWorkspace(opts?: {
  /**
   * ダイアログを最初に開いた時に表示するフォルダ。
   * 「新しいターミナル/会話を開いた時に最後に開いたフォルダがデフォルト選択されてほしい」
   * 要望に応えるため、呼び出し側で `loadLastWorkspace()` を渡すのが既定の使い方。
   */
  defaultPath?: string | null;
  title?: string;
}): Promise<string | null> {
  if (!isTauri()) {
    alert(
      "ワークスペース選択は Tauri アプリ起動時のみ利用できます。\n`npm run tauri:dev` で起動してください。",
    );
    return null;
  }
  const dialog = await loadDialog();
  const path = await dialog.open({
    directory: true,
    multiple: false,
    title: opts?.title ?? "ワークスペースとして開くフォルダを選択",
    defaultPath: opts?.defaultPath ?? undefined,
  });
  if (!path || Array.isArray(path)) return null;
  return path as string;
}

/** 本人がファイルを1つ選んだときだけ編集画面に渡す。 */
export async function pickEditorFile(title: string, folder: string | null): Promise<string | null> {
  if (!isTauri()) return null;
  const dialog = await loadDialog();
  const selected = await dialog.open({
    directory: false, multiple: false, title, defaultPath: folder ?? undefined,
  });
  return typeof selected === "string" && selected ? selected : null;
}

// ---------- Filesystem ----------

export interface DirEntry {
  name: string;
  path: string;
  is_dir: boolean;
}

/** メイン画面で本人が明示的に選ぶまで、過去の作業場所は探さない。 */
export async function recentWorkspaces(): Promise<unknown> {
  if (!isTauri()) throw new Error("FOLDERS_UNAVAILABLE");
  const invoke = await loadInvoke();
  return invoke<unknown>("recent_workspaces");
}

export async function recentWorkspaceAvailable(folder: string) {
  if (!isTauri()) return false;
  const invoke = await loadInvoke();
  return await invoke<boolean>("recent_workspace_available", { folder }) === true;
}

/** 作業場所が無くなったと言い切れるときだけ true。つないだドライブやリンクの先など、確かめない場所は false。 */
export async function workspaceMissing(folder: string) {
  if (!isTauri()) return false;
  try {
    const invoke = await loadInvoke();
    return await invoke<boolean>("workspace_missing", { folder }) === true;
  } catch { return false; }
}

export async function agentMcpNames(provider: import("./agent-mcp").McpProvider, workspace?: string | null, profile?:string) {
  const invoke = await loadInvoke();
  if (profile !== undefined) return invoke<import("./agent-mcp").McpNames>("profile_mcp_names", {provider,workspace:workspace ?? null,id:profile});
  return invoke<import("./agent-mcp").McpNames>("agent_mcp_names", { provider, workspace: workspace ?? null });
}

export async function referenceNames(workspace: string, directory: string,
  kind: import("./office/composer-reference").ReferenceKind) {
  if (!isTauri()) throw new Error("REFERENCE_FOLDER");
  const invoke = await loadInvoke();
  return invoke<import("./office/composer-reference").ReferenceList>("reference_names", { workspace, directory, kind });
}

export async function projectFileNames(workspace: string, query: string,
  channel: import("./project-names").NameChannel, requestId: string) {
  if (!isTauri()) throw new Error("SEARCH_UNAVAILABLE");
  const invoke = await loadInvoke();
  return invoke<import("./project-names").NameResult>("project_file_names", { workspace, query, channel, requestId });
}

export async function projectSearch(workspace: string, options: import("./project-search").ProjectQuery, requestId: string) {
  if (!isTauri()) throw new Error("SEARCH_UNAVAILABLE");
  const invoke = await loadInvoke();
  return invoke<import("./project-search").ProjectMatches>("project_search", { workspace, options, requestId });
}

export async function cancelProjectSearch(requestId: string) {
  if (!isTauri()) return;
  const invoke = await loadInvoke();
  await invoke("cancel_project_search", { requestId });
}

export async function listDirectory(path: string): Promise<DirEntry[]> {
  if (!isTauri()) return [];
  const invoke = await loadInvoke();
  return invoke<DirEntry[]>("list_directory", { path });
}

/**
 * パスが実在するか。失敗（未起動・権限）は false に倒す。
 * 「無いかもしれない場所」を使う前の確認用（例: 前回のターミナルの作業場）。
 */
export interface FileTail {
  size: number;
  modified_ms: number;
  text: string;
}

/** ファイルの大きさ・更新時刻と、末尾（fromStart のときは先頭）だけを読む。maxBytes が 0 なら中身は読まない。無ければ null */
export async function fileTail(path: string, maxBytes: number, fromStart = false): Promise<FileTail | null> {
  if (!isTauri()) return null;
  try {
    const invoke = await loadInvoke();
    return await invoke<FileTail>("file_tail", { path, maxBytes, fromStart });
  } catch {
    return null;
  }
}

export async function pathExists(path: string, literalDirectory = false): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    const invoke = await loadInvoke();
    return await invoke<boolean>("path_exists", { path, literalDirectory });
  } catch {
    return false;
  }
}

export async function readTextFile(path: string): Promise<string> {
  if (!isTauri()) throw new Error("readTextFile は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return invoke<string>("read_text_file", { path });
}

/** 右欄の読み込みには作業フォルダーを必ず渡す。別窓は選んだファイルだけを開く。 */
export async function readDocumentPreview(file: string, workspace: string | null) {
  if (!isTauri()) throw Error("REVIEW_FILE");
  const invoke = await loadInvoke();
  const data = await invoke<ArrayBuffer>("read_document_preview", { file, workspace });
  if (!(data instanceof ArrayBuffer)) throw Error("REVIEW_FILE");
  return data;
}

/** 別窓用。編集する原文と区別し、Rustで読み込む量を先に制限する。 */
export async function readPreviewText(file: string) {
  if (!isTauri()) throw Error("REVIEW_FILE");
  const invoke = await loadInvoke();
  const part = await invoke<{ text: string; clipped: boolean }>("read_preview_text", { file });
  if (!part || typeof part.text !== "string" || typeof part.clipped !== "boolean") throw Error("REVIEW_FILE");
  return part;
}

/** 読んだときの中身（before）のままなら書いて null。変わっていたら書かずに、いまの中身を返す。 */
export async function saveReviewText(workspace: string, file: string, before: string, after: string): Promise<string | null> {
  const invoke = await loadInvoke();
  const now = await invoke<string | null>("save_review_text", { workspace, file, before, after });
  if (now !== null && typeof now !== "string") throw Error("REVIEW_WRITE");
  return now;
}

/** エディタの窓の保存。約束は saveReviewText と同じで、場所は read_text_file と同じ決まり。 */
export async function saveEditorText(path: string, before: string, after: string): Promise<string | null> {
  const invoke = await loadInvoke();
  const now = await invoke<string | null>("save_editor_text", { path, before, after });
  if (now !== null && typeof now !== "string") throw Error("REVIEW_WRITE");
  return now;
}

export async function writeTextFile(path: string, contents: string): Promise<void> {
  if (!isTauri()) throw new Error("writeTextFile は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  await invoke("write_text_file", { path, contents });
}

// ---------- エクスプローラーのファイル操作（右クリックメニュー用） ----------

/** 名前を変更し、新しい絶対パスを返す */
export async function fsRename(path: string, newName: string): Promise<string> {
  if (!isTauri()) throw new Error("fsRename は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return invoke<string>("fs_rename", { path, newName });
}

/** OS のゴミ箱へ移動（完全削除はしない） */
export async function fsDelete(path: string): Promise<void> {
  if (!isTauri()) throw new Error("fsDelete は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  await invoke("fs_delete", { path });
}

/** 空ファイルを作成し、絶対パスを返す */
export async function fsCreateFile(dir: string, name: string): Promise<string> {
  if (!isTauri()) throw new Error("fsCreateFile は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return invoke<string>("fs_create_file", { dir, name });
}

/** フォルダを作成し、絶対パスを返す */
export async function fsCreateDir(dir: string, name: string): Promise<string> {
  if (!isTauri()) throw new Error("fsCreateDir は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return invoke<string>("fs_create_dir", { dir, name });
}

/** OS のファイルマネージャーで対象を表示 */
export async function revealInFileManager(path: string): Promise<void> {
  if (!isTauri()) return;
  const invoke = await loadInvoke();
  await invoke("reveal_in_file_manager", { path });
}

// ---------- Claude Code (CLI) status & login ----------

export interface ClaudeStatus {
  installed: boolean;
  logged_in: boolean;
  version: string | null;
  hint: string;
}

export async function claudeStatus(): Promise<ClaudeStatus> {
  if (!isTauri()) {
    return {
      installed: false,
      logged_in: false,
      version: null,
      hint: "（ブラウザ開発モードでは取得できません）",
    };
  }
  const invoke = await loadInvoke();
  return invoke<ClaudeStatus>("claude_status");
}

export async function startClaudeLogin(attemptId?: string): Promise<void> {
  if (!isTauri()) {
    alert("ログイン操作は Tauri アプリ起動時のみ利用できます。");
    return;
  }
  const invoke = await loadInvoke();
  await invoke("start_claude_login", { attemptId: attemptId ?? null });
}

export async function installClaudeCode(): Promise<void> {
  if (!isTauri()) {
    alert("インストール操作は Tauri アプリ起動時のみ利用できます。");
    return;
  }
  const invoke = await loadInvoke();
  await invoke("install_claude_code");
}

export async function defaultWorkspacePath(): Promise<string | null> {
  if (!isTauri()) return null;
  const invoke = await loadInvoke();
  return invoke<string>("default_workspace_path");
}

// ---------- worktree 隔離（v0.4.0） ----------

export interface GitProbe {
  is_repo: boolean;
  has_head: boolean;
  toplevel: string | null;
}

export interface WorktreeInfo {
  path: string;
  branch: string;
  toplevel: string;
}

export interface IntegrateResult {
  ok: boolean;
  message: string;
  conflicts: string[];
  patch_path: string | null;
}

/** workspace が git 管理下か・最初のコミットがあるか。非 Tauri では null。 */
export async function gitProbe(workspace: string): Promise<GitProbe | null> {
  if (!isTauri()) return null;
  const invoke = await loadInvoke();
  return invoke<GitProbe>("git_probe", { workspace });
}

/** 「前のチャット」の AI ごとの作業場（冪等：前に作った場所があればそのまま使う）。git 管理外・コミット無しは Error を投げる。 */
export async function worktreePrepare(
  workspace: string,
  threadId: string,
  slotId: string,
): Promise<WorktreeInfo> {
  if (!isTauri()) throw new Error("worktree 隔離は Tauri アプリ起動時のみ利用できます");
  const invoke = await loadInvoke();
  return invoke<WorktreeInfo>("classic_worktree_prepare", { workspace, threadId, slotId });
}

/** AI のブランチを取り込む（merge = --no-ff --no-commit / patch = 差分ファイル書き出し）。 */
export async function worktreeIntegrate(
  workspace: string,
  branch: string,
  mode: "merge" | "patch",
): Promise<IntegrateResult> {
  if (!isTauri()) throw new Error("取り込みは Tauri アプリ起動時のみ利用できます");
  const invoke = await loadInvoke();
  return invoke<IntegrateResult>("worktree_integrate", { workspace, branch, mode });
}

/** git 管理外のフォルダを git 管理下にする（初期コミットまで）。 */
export async function gitInitWorkspace(workspace: string): Promise<string> {
  if (!isTauri()) throw new Error("git init は Tauri アプリ起動時のみ利用できます");
  const invoke = await loadInvoke();
  return invoke<string>("git_init_workspace", { workspace });
}

// ---------- 変更の差分ビュー（v0.4.0） ----------

export interface ChangedFile {
  path: string;
  /** A=追加 M=変更 D=削除 R=改名 T=種別変更 U=不明 */
  status: string;
  /** 改名時のみ旧パス */
  old_path: string | null;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface WorkspaceChanges {
  /** 実際に比べた基準（tree oid か HEAD の commit oid） */
  base: string;
  /** turn=ターン開始時の tree / head=最後のコミット / empty=コミット無し（全部が追加扱い） */
  base_kind: "turn" | "head" | "empty";
  files: ChangedFile[];
  additions: number;
  deletions: number;
  /** 500件で打ち切ったか */
  truncated: boolean;
}

export async function worktreeBases(workspace: string) {
  const invoke = await loadInvoke();
  return invoke<import("./worktree").WorktreeBase[]>("worktree_bases", { workspace });
}

/** 追跡先の確認は手元だけ。接続は承認後の取得命令に限る。 */
export async function planWorktreeOrigin(workspace: string, base?: import("./worktree").WorktreeBase) {
  const invoke = await loadInvoke();
  return invoke<import("./worktree-origin").RemoteStart>("worktree_origin_plan", { workspace, base: base ?? null });
}

export async function fetchWorktreeOrigin(workspace: string, expected: import("./worktree-origin").RemoteStart) {
  const invoke = await loadInvoke();
  return invoke<string>("worktree_origin_fetch", { workspace, expected });
}

export async function planModules(workspace: string, base?: import("./worktree").WorktreeBase,
                                  origin?: import("./worktree-origin").FetchedStart) {
  const invoke = await loadInvoke();
  return invoke<import("./worktree-modules").ModulePlan>("worktree_modules_plan", {
    workspace, base: base ?? null, origin: origin ?? null,
  });
}

/** 確認だけで、既に作ったフォルダの中身は更新しない。 */
export async function checkModules(workspace: string, root: string, branch: string,
                                   mode: import("./worktree-modules").ActiveMode) {
  const invoke = await loadInvoke();
  return (await invoke<boolean>("worktree_modules_status", { workspace, root, branch, mode })) === true;
}

/** 指定がなければ手元の最新コミットから作る。元のブランチは切り替えない。 */
export async function createWorktree(workspace: string, threadId: string, request: import("./worktree").WorktreeOptions = {},
                                     origin?: import("./worktree-origin").FetchedStart,
                                     modules?: import("./worktree-modules").ModuleRequest) {
  if (!isTauri()) throw new Error("DESKTOP_ONLY");
  const { fromRemote, submodules, ...local } = request;
  if (fromRemote !== undefined && fromRemote !== !!origin) throw new Error("WORKTREE_REMOTE_CHANGED");
  if ((submodules ?? "none") !== (modules?.mode ?? "none")) throw new Error("WORKTREE_MODULES_CHANGED");
  const options = { ...local, ...(origin ? { origin } : {}), ...(modules ? { modules } : {}) };
  const invoke = await loadInvoke();
  return invoke<{ path: string; workspace: string; branch: string; toplevel: string; start?: string; sourceBranch?: string | null;
    modules?: import("./worktree-modules").ModuleSetup }>(
    "worktree_prepare", { workspace, threadId, slotId: "chat", options },
  );
}

export async function inspectCleanup(parent: string | undefined, target: import("./worktree-cleanup").CleanupTarget, otherWorkspaces: string[]) {
  if (!isTauri()) throw new Error("DESKTOP_ONLY");
  const invoke = await loadInvoke();
  return invoke<import("./worktree-cleanup").CleanupReview>("worktree_inspect", { parent: parent ?? null, target, otherWorkspaces });
}

export async function removeCheckedWorktree(parent: string | undefined, expected: import("./worktree-cleanup").CleanupReview, otherWorkspaces: string[]) {
  if (!isTauri()) throw new Error("DESKTOP_ONLY");
  const invoke = await loadInvoke();
  return invoke<void>("worktree_remove", { parent: parent ?? null, expected, otherWorkspaces });
}

type HandoffPair = import("./office/handoff").WorktreePair;
type HandoffPreview = import("./office/handoff").HandoffPreview;

export async function previewHandoff(pair: HandoffPair) {
  const invoke = await loadInvoke();
  return invoke<HandoffPreview>("worktree_handoff_preview", { pair });
}

export async function verifyHandoff(pair: HandoffPair, otherWorkspaces: string[]) {
  const invoke = await loadInvoke();
  return invoke<void>("worktree_handoff_verify", { pair, otherWorkspaces });
}

export async function applyHandoff(pair: HandoffPair, expected: HandoffPreview, otherWorkspaces: string[]) {
  const invoke = await loadInvoke();
  return invoke<void>("worktree_handoff_apply", { pair, expected, otherWorkspaces });
}

export async function checkWorktree(workspace: string, root: string, branch: string, otherWorkspaces?: string[]) {
  const invoke = await loadInvoke();
  return invoke<void>("check_worktree", { workspace, root, branch, otherWorkspaces });
}

import type { FileReview } from "./office/rewind";

export async function createFilePoint(workspace: string, threadId: string, otherWorkspaces: string[]) {
  const invoke = await loadInvoke();
  return invoke<{ oid: string }>("checkpoint_create", { workspace, threadId, otherWorkspaces });
}

export async function previewFilePoint(workspace: string, threadId: string, oid: string, otherWorkspaces: string[]) {
  const invoke = await loadInvoke();
  return invoke<FileReview>("checkpoint_preview", { workspace, threadId, oid, otherWorkspaces });
}

export async function restoreFilePoint(expected: FileReview, otherWorkspaces: string[]) {
  const invoke = await loadInvoke();
  return invoke<{ safety_oid: string; restored: number; deleted: number }>("checkpoint_restore", { expected, otherWorkspaces });
}

type BranchPlan = import("./office/branch").BranchPlan;

export async function previewBranch(workspace: string, target: string | null) {
  const invoke = await loadInvoke();
  return invoke<BranchPlan>("branch_preview", { workspace, target });
}

export async function currentBranch(workspace: string) {
  const invoke = await loadInvoke();
  return invoke<string>("branch_current", { workspace });
}

export async function branchUpstream(workspace: string, branch: string, head: string) {
  const invoke = await loadInvoke();
  return invoke<string>("branch_upstream", { workspace, branch, head });
}

export async function fetchBranch(workspace: string, branch: string, head: string, expected: string) {
  const invoke = await loadInvoke();
  return invoke<string>("branch_fetch", { workspace, branch, head, expected });
}

export interface DefaultBranchPlan {
  branch: string; head: string; upstream: string; target: string; previous: string; location: string;
}

export async function planDefaultBranch(workspace: string, branch: string, head: string) {
  const invoke = await loadInvoke();
  return invoke<DefaultBranchPlan>("branch_default_plan", { workspace, branch, head });
}

export async function fetchDefaultBranch(workspace: string, expected: DefaultBranchPlan) {
  const invoke = await loadInvoke();
  return invoke<string>("branch_default_fetch", { workspace, expected });
}

export async function advanceDefaultBranch(workspace: string, expected: DefaultBranchPlan, commit: string) {
  const invoke = await loadInvoke();
  return invoke<void>("branch_default_apply", { workspace, expected, commit });
}

export async function checkBranch(workspace: string, expected: BranchPlan, otherWorkspaces: string[]) {
  const invoke = await loadInvoke();
  return invoke<void>("branch_check", { workspace, expected, otherWorkspaces });
}

export async function applyBranch(workspace: string, expected: BranchPlan, otherWorkspaces: string[]) {
  const invoke = await loadInvoke();
  return invoke<void>("branch_apply", { workspace, expected, otherWorkspaces });
}

export interface GitHubSource { workspace: string; branch: string; head: string }

export interface GitHubProject { repo: string; searchBranch: string }

export async function githubProject(source: GitHubSource) {
  const invoke = await loadInvoke();
  return invoke<GitHubProject>("github_project", { ...source });
}

export async function githubActivity(source: GitHubSource, project: GitHubProject, section: import("./office/github").GitHubSection) {
  const invoke = await loadInvoke();
  return invoke<import("./office/github").GitHubActivity>("github_activity", { ...source, project, section });
}

export async function githubReviewChange(source: GitHubSource, project: GitHubProject,
  page: import("./office/github-review").ReviewPage, choice: import("./office/github-actions").GitHubChoice, english: boolean, expires?:number) {
  const invoke = await loadInvoke();
  return invoke<boolean>("github_review_change", {
    change: { ...source, project, target: page.target, revision: page.data.revision, choice, ...(expires!==undefined && {expires}) }, english,
  });
}

export async function githubReview(source: GitHubSource, project: GitHubProject, target: import("./office/github-review").ReviewTarget) {
  const invoke = await loadInvoke();
  return invoke<import("./office/github-review").ReviewResult>("github_review", { ...source, project, target });
}

export async function githubPullList(source: GitHubSource, project: GitHubProject, after: string | null) {
  const invoke = await loadInvoke();
  return invoke<import("./office/pull-list").PullPage>("github_pull_list", { ...source, project, after });
}

/** 会話のフォルダと登録したプロジェクトの場所を渡し、本人に関わる物とまとめて1回で読む。 */
export async function githubInbox(section: import("./office/github").GitHubSection, closed: boolean, here: string | null, folders: string[]) {
  const invoke = await loadInvoke();
  return invoke<import("./office/github-inbox").Inbox>("github_inbox", { section, closed, here, folders });
}

/** gh のサインインを始め、終わるまで待つ。鍵は gh が保管し、ここには1回限りの番号だけが届く。 */
export async function githubSignIn(id: string, onCode: (code: string) => void) {
  const [invoke, ev] = await Promise.all([loadInvoke(), loadEvent()]);
  const stop = await ev.listen<{ id: string; code: string }>("github_sign_in:code", ({ payload }) => {
    if (payload.id === id) onCode(payload.code);
  });
  try { await invoke<void>("github_sign_in", { id }); }
  finally { stop(); }
}
/** まだ始まっていない分をやめたときも、後から始まることはない。 */
export async function githubSignInStop(id: string) {
  const invoke = await loadInvoke();
  await invoke<void>("github_sign_in_stop", { id });
}

export async function githubPullStatus(source: GitHubSource, project: GitHubProject, number: number) {
  const invoke = await loadInvoke();
  return invoke<import("./office/chat-pull").PullStatus>("github_pull_status", { ...source, project, number });
}

export async function githubJobLog(source: GitHubSource, project: GitHubProject, number: number, job: import("./office/github").ActionsJob) {
  const invoke = await loadInvoke();
  return invoke<import("./office/github").ActionsLog>("github_job_log", { ...source, project, number, job });
}

export async function worktreePlaces(workspace: string) {
  const invoke = await loadInvoke();
  return invoke<{
    branch: string | null; head: string | null; main: boolean; current: boolean;
    detached: boolean; locked: boolean; prunable: boolean; bare: boolean;
  }[]>("worktree_places", { workspace });
}

export interface ChangeCount { added:number; deleted:number; binary:boolean }

export async function workspaceStatus(workspace: string, lines=false) {
  const invoke = await loadInvoke();
  return invoke<{
    paths: { file: string; staged: boolean; working: boolean; conflict?: boolean;
      staged_lines?:ChangeCount; working_lines?:ChangeCount }[];
    truncated: boolean;
    history: {
      branch: string;
      comparison: { base: string; ahead: number; behind: number } | null;
      commits: { id: string; title: string }[];
    } | null;
  }>(lines ? "workspace_change_list" : "workspace_status", { workspace });
}

export async function readReview(req: import("./office/line-review").ReviewRequest): Promise<FileDiff> {
  const invoke = await loadInvoke();
  if (req.related) {
    const { readRelated } = await import("./project-repositories");
    const { related, ...request } = req;
    return readRelated(related, request.workspace, () => readReview(request));
  }
  const { workspace, file, comparison } = req;
  if (req.comparison === "commit") {
    return invoke<FileDiff>("commit_content", { source: { workspace, branch: req.branch, head: req.head }, file, commit: req.commit });
  }
  return invoke<FileDiff>("review_content", { workspace, file, comparison,
    branch: req.comparison === "document" ? null : req.branch,
    head: req.comparison === "document" ? null : req.head });
}

export async function largeChange(workspace: string, branch: string | null, files: string[]) {
  const invoke = await loadInvoke();
  return invoke<Awaited<ReturnType<typeof workspaceStatus>> | null>("large_change", { workspace, branch, files });
}

export interface FileDiff {
  /** 基準側（追加ファイルなら空） */
  original: string;
  /** 今の作業ツリー側（削除ファイルなら空） */
  modified: string;
  binary: boolean;
  too_large: boolean;
}

/** ターン開始時の作業ツリーを tree として記録し oid を返す（利用者の index/HEAD は動かさない）。非 Tauri では null。 */
export async function workspaceSnapshot(workspace: string): Promise<string | null> {
  if (!isTauri()) return null;
  const invoke = await loadInvoke();
  return invoke<string>("workspace_snapshot", { workspace });
}

/** 変更ファイル一覧。sinceRef（tree/commit oid）が無ければ HEAD 比較。git 管理外は Error("NOT_A_REPO")。 */
export async function workspaceChanges(
  workspace: string,
  sinceRef?: string,
): Promise<WorkspaceChanges> {
  if (!isTauri()) throw new Error("差分ビューは Tauri アプリ起動時のみ利用できます");
  const invoke = await loadInvoke();
  return invoke<WorkspaceChanges>("workspace_changes", { workspace, sinceRef: sinceRef ?? null });
}

/** 1ファイルの基準側・今側の本文（読み取り専用の左右比較用）。 */
export async function workspaceFileDiff(
  workspace: string,
  file: string,
  sinceRef?: string,
  comparison?: "staged" | "unstaged",
): Promise<FileDiff> {
  if (!isTauri()) throw new Error("差分ビューは Tauri アプリ起動時のみ利用できます");
  const invoke = await loadInvoke();
  return invoke<FileDiff>("workspace_file_diff", { workspace, file, sinceRef: sinceRef ?? null, comparison: comparison ?? null });
}

export interface WorkspacePatch {
  /** unified diff（`git diff` そのまま） */
  patch: string;
  /** max_bytes で打ち切ったか */
  truncated: boolean;
  /** 打ち切る前の全体バイト数 */
  bytes: number;
  base: string;
  base_kind: "turn" | "head" | "empty";
}

/** 変更の差分本文（相互監査で監査役に渡す）。基準は workspaceChanges と同じ。maxBytes 既定 64KB。 */
export async function workspacePatch(
  workspace: string,
  sinceRef?: string,
  maxBytes?: number,
): Promise<WorkspacePatch> {
  if (!isTauri()) throw new Error("差分ビューは Tauri アプリ起動時のみ利用できます");
  const invoke = await loadInvoke();
  return invoke<WorkspacePatch>("workspace_patch", {
    workspace,
    sinceRef: sinceRef ?? null,
    maxBytes: maxBytes ?? null,
  });
}

// ---------- チェックポイント／巻き戻し（v0.4.0） ----------

export interface Checkpoint {
  /** commit oid（メッセージに持たせ、復元の鍵にする） */
  oid: string;
  /** tree oid（差分ビューの「このターン」基準にそのまま使う） */
  tree: string;
  seq: number;
  refname: string;
  /** 直前の記録と同じ中身だったので新しい参照を作らなかった */
  reused: boolean;
}

export interface RestoreResult {
  /** 記録の内容で書き戻したファイル数 */
  restored: number;
  /** 記録に無く今あったので消したファイル数 */
  deleted: number;
  /** 戻す直前の状態を記録した commit oid（安全網） */
  safety_oid: string;
}

/** 「前のチャット」用。ターン開始時の作業ツリーを refs/unicrew/checkpoints/<会話>/<連番> に固定する（0.9.3 までの記録と同じ形）。git 管理外は Error("NOT_A_REPO")。非 Tauri では null。 */
export async function checkpointCreate(workspace: string, threadId: string): Promise<Checkpoint | null> {
  if (!isTauri()) return null;
  const invoke = await loadInvoke();
  return invoke<Checkpoint>("classic_checkpoint_create", { workspace, threadId });
}

/** 記録した時点にファイルだけ戻す（HEAD・index・ブランチは動かさない）。 */
export async function checkpointRestore(
  workspace: string,
  threadId: string,
  oid: string,
): Promise<RestoreResult> {
  if (!isTauri()) throw new Error("巻き戻しは Tauri アプリ起動時のみ利用できます");
  const invoke = await loadInvoke();
  return invoke<RestoreResult>("classic_checkpoint_restore", { workspace, threadId, oid });
}

/** スレッド削除時に、そのスレッドの記録（参照）を全部消す。 */
export async function checkpointRemoveThread(workspace: string, threadId: string): Promise<void> {
  if (!isTauri()) return;
  const invoke = await loadInvoke();
  await invoke("checkpoint_remove_thread", { workspace, threadId });
}

// ---------- Avatar image ----------

/** ユーザーに画像を選ばせて、AppData/avatars/ にコピーし、保存先絶対パスを返す。 */
export async function pickAndSaveAvatar(): Promise<string | null> {
  if (!isTauri()) {
    alert("画像選択は Tauri アプリ起動時のみ利用できます。");
    return null;
  }
  const dialog = await loadDialog();
  const file = await dialog.open({
    multiple: false,
    directory: false,
    filters: [
      {
        name: "画像",
        extensions: ["png", "jpg", "jpeg", "webp", "gif", "svg"],
      },
    ],
    title: "アバター画像を選択",
  });
  if (!file || Array.isArray(file)) return null;
  const invoke = await loadInvoke();
  return invoke<string>("save_avatar_image", { sourcePath: file as string });
}

export async function pickAttachment(): Promise<
  { path: string; kind: "image" | "file" } | null
> {
  if (!isTauri()) {
    alert("ファイル添付は Tauri アプリ起動時のみ利用できます。");
    return null;
  }
  const dialog = await loadDialog();
  const IMG = ["png", "jpg", "jpeg", "webp", "gif", "svg"];
  const DOC = [
    "pdf", "txt", "md", "markdown", "csv", "tsv", "json",
    "yaml", "yml", "log", "docx", "xlsx", "pptx", "html", "xml",
  ];
  const file = await dialog.open({
    multiple: false,
    directory: false,
    filters: [
      { name: "画像・書類", extensions: [...IMG, ...DOC] },
      { name: "すべてのファイル", extensions: ["*"] },
    ],
    title: "添付するファイルを選択",
  });
  if (!file || Array.isArray(file)) return null;
  const src = file as string;
  const dot = src.lastIndexOf(".");
  const ext = dot >= 0 ? src.slice(dot + 1).toLowerCase() : "";
  if (IMG.includes(ext)) {
    const invoke = await loadInvoke();
    const saved = await invoke<string>("save_avatar_image", {
      sourcePath: src,
    });
    return { path: saved, kind: "image" };
  }
  // 書類はコピーせず元パスをそのまま渡す（AI が Read ツールで開く）
  return { path: src, kind: "file" };
}

export async function deleteAvatar(path: string): Promise<void> {
  if (!isTauri()) return;
  const invoke = await loadInvoke();
  await invoke("delete_avatar_image", { path });
}

/**
 * Drag&Drop で受け取った File をそのまま AppData/avatars/ に保存する。
 * Tauri webview に画像がドロップされても OS パスが取れない（File API 経由）のため、
 * ArrayBuffer を base64 化して Rust 側に流す。
 */
export async function saveAvatarFromFile(file: File): Promise<string | null> {
  if (!isTauri()) {
    alert("画像保存は Tauri アプリ起動時のみ利用できます。");
    return null;
  }
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const bytes_b64 = btoa(binary);
  // 拡張子: file.name の最後の "." 以降。無ければ MIME から推測
  const dot = file.name.lastIndexOf(".");
  let ext = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : "";
  if (!ext) {
    const m = (file.type || "").match(/^image\/(\w+)$/);
    ext = m ? m[1] : "png";
  }
  const invoke = await loadInvoke();
  return invoke<string>("save_avatar_bytes", { bytesB64: bytes_b64, ext });
}

/** ローカル絶対パスをdata URLとして取得（asset protocol不要の安定方式）。 */
export async function avatarSrc(path: string): Promise<string> {
  if (!isTauri()) return path;
  const invoke = await loadInvoke();
  return invoke<string>("read_image_as_data_url", { path });
}

// ---------- Login / Install progress events ----------

export interface LoginProgressHandlers {
  onBrowserOpened?: (url: string, attemptId: string | null) => void;
  onDone?: (success: boolean, attemptId: string | null) => void;
}

export async function listenLoginProgress(
  h: LoginProgressHandlers,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const ev = await loadEvent();
  const unlistens = await Promise.all([
    ev.listen<{ id: string | null; url: string }>("claude_login:browser_opened", (e) =>
      h.onBrowserOpened?.(e.payload.url, e.payload.id),
    ),
    ev.listen<{ id: string | null; success: boolean }>("claude_login:done", (e) => h.onDone?.(e.payload.success, e.payload.id)),
  ]);
  return () => unlistens.forEach((u) => u());
}

export interface InstallProgressHandlers {
  onLine?: (line: string) => void;
  onDone?: (success: boolean) => void;
}

export async function listenInstallProgress(
  h: InstallProgressHandlers,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const ev = await loadEvent();
  const unlistens = await Promise.all([
    ev.listen<string>("claude_install:line", (e) => h.onLine?.(e.payload)),
    ev.listen<boolean>("claude_install:done", (e) => h.onDone?.(e.payload)),
  ]);
  return () => unlistens.forEach((u) => u());
}

// ---------- Codex CLI ----------

export interface CodexStatus {
  installed: boolean;
  logged_in: boolean;
  version: string | null;
  hint: string;
}

export async function codexStatus(): Promise<CodexStatus> {
  if (!isTauri()) {
    return {
      installed: false,
      logged_in: false,
      version: null,
      hint: "（ブラウザ開発モードでは取得できません）",
    };
  }
  const invoke = await loadInvoke();
  return invoke<CodexStatus>("codex_status");
}

export async function startCodexLogin(attemptId?: string): Promise<void> {
  if (!isTauri()) {
    alert("ログイン操作は Tauri アプリ起動時のみ利用できます。");
    return;
  }
  const invoke = await loadInvoke();
  await invoke("start_codex_login", { attemptId: attemptId ?? null });
}

export async function installCodex(): Promise<void> {
  if (!isTauri()) {
    alert("インストール操作は Tauri アプリ起動時のみ利用できます。");
    return;
  }
  const invoke = await loadInvoke();
  await invoke("install_codex");
}

export interface GeminiStatus {
  installed: boolean;
  logged_in: boolean;
  version: string | null;
  has_api_key_env: boolean;
  hint: string;
}

export async function geminiStatus(): Promise<GeminiStatus> {
  if (!isTauri()) {
    return {
      installed: false,
      logged_in: false,
      version: null,
      has_api_key_env: false,
      hint: "（ブラウザ開発モードでは取得できません）",
    };
  }
  const invoke = await loadInvoke();
  return invoke<GeminiStatus>("gemini_status");
}

export interface AntigravityStatus {
  installed: boolean;
  version: string | null;
  /** null は「確かめられなかった」。未ログインとは言わない。 */
  logged_in: boolean | null;
}

export async function antigravityStatus(): Promise<AntigravityStatus> {
  if (!isTauri()) return { installed: false, version: null, logged_in: null };
  const invoke = await loadInvoke();
  return invoke<AntigravityStatus>("antigravity_status");
}

export async function startAntigravityLogin(attemptId?: string): Promise<void> {
  if (!isTauri()) {
    alert("ログイン操作は Tauri アプリ起動時のみ利用できます。");
    return;
  }
  const invoke = await loadInvoke();
  await invoke("start_antigravity_login", { attemptId: attemptId ?? null });
}

/** ブラウザーは CLI が開く。リンクや出力の行は届かない。 */
export async function listenAntigravityLoginProgress(h: LoginProgressHandlers): Promise<() => void> {
  if (!isTauri()) return () => {};
  const ev = await loadEvent();
  const unlistens = await Promise.all([
    ev.listen<{ id: string | null }>("antigravity_login:browser_opened", (e) => h.onBrowserOpened?.("", e.payload.id)),
    ev.listen<{ id: string | null; success: boolean }>("antigravity_login:done", (e) => h.onDone?.(e.payload.success, e.payload.id)),
  ]);
  return () => unlistens.forEach((u) => u());
}

/** ログアウトの後に、料金のかかる API キーで動くようになるか。鍵は有無だけを Rust が見る。 */
export async function providerKeyPresent(provider: string): Promise<boolean> {
  if (!isTauri()) return false;
  const invoke = await loadInvoke();
  return invoke<boolean>("provider_key_present", { provider });
}

/** CLI の公式のログアウト。失敗は UNSUPPORTED・BUSY・TIMEOUT・FAILED のどれか。 */
export async function providerLogout(provider: string): Promise<void> {
  if (!isTauri()) throw new Error("UNSUPPORTED");
  const invoke = await loadInvoke();
  await invoke("provider_logout", { provider });
}

export interface AcpSessionRow { id: string; title: string | null; updated_at: string | null }
export interface AcpSessionPage { rows: AcpSessionRow[]; next_cursor: string | null }
export interface AcpLine { role: "user" | "assistant"; text: string }
export interface AcpSessionText { lines: AcpLine[]; truncated: boolean }

/** AI に残っている、作業フォルダの会話。失敗は UNSUPPORTED・LOGIN・TIMEOUT・FAILED のどれか。 */
export async function acpSessionsList(provider: string, workspace: string, cursor: string | null): Promise<AcpSessionPage> {
  if (!isTauri()) throw new Error("UNSUPPORTED");
  const invoke = await loadInvoke();
  return invoke<AcpSessionPage>("acp_sessions_list", { provider, workspace, cursor });
}

/** 選んだ会話の過去の発言。失敗の印は acpSessionsList と同じ。 */
export async function acpSessionRead(provider: string, workspace: string, id: string): Promise<AcpSessionText> {
  if (!isTauri()) throw new Error("UNSUPPORTED");
  const invoke = await loadInvoke();
  return invoke<AcpSessionText>("acp_session_read", { provider, workspace, id });
}

export async function installGemini(): Promise<void> {
  if (!isTauri()) {
    alert("インストール操作は Tauri アプリ起動時のみ利用できます。");
    return;
  }
  const invoke = await loadInvoke();
  await invoke("install_gemini");
}

/**
 * `npm install -g @google/gemini-cli` の進捗（stdout/stderr 行）を listen。
 * onDone は exit code success のとき true。
 */
export async function listenGeminiInstallProgress(handlers: {
  onLine?: (line: string) => void;
  onDone?: (success: boolean) => void;
}): Promise<() => void> {
  if (!isTauri()) return () => {};
  const ev = await loadEvent();
  const unlistens = await Promise.all([
    ev.listen<string>("gemini_install:line", (e) =>
      handlers.onLine?.(e.payload),
    ),
    ev.listen<boolean>("gemini_install:done", (e) =>
      handlers.onDone?.(e.payload),
    ),
  ]);
  return () => {
    unlistens.forEach((u) => u());
  };
}

// ---------- ACP / OSS CLI (Goose / OpenCode / Ollama) ----------

/**
 * 外部 CLI の導入状況を共通の方法で調べる。Pi と Muse の会話はそれぞれの RPC を使う。
 * 自動導入の対象は AcpCliAutoInstallProvider に限る。
 */
export type AcpCliProvider =
  | "goose"
  | "opencode"
  | "ollama"
  | "codex-acp"
  | "kiro"
  | "qwen"
  | "kimi"
  | "grok"
  | "cursor"
  | "pi"
  | "muse"
  | "fx";

/**
 * installAcpCli が動く provider だけの subset。
 *
 * - opencode  : 全 OS で `npm install -g opencode-ai`
 * - codex-acp : 全 OS で `npm install -g @zed-industries/codex-acp`（Codex と同じログインで動く）
 * - ollama    : Windows のみ `winget install Ollama.Ollama`、macOS/Linux は手動
 * - qwen      : 全 OS で `npm install -g @qwen-code/qwen-code`（接続先は入れた後に `qwen` の `/auth` で選ぶ）
 * - goose は winget 公式パッケージが無いため auto 除外（manual 扱い、2026-05-11）
 * - kiro は AWS Builder ID 必須のため auto 除外（manual 扱い）
 */
export type AcpCliAutoInstallProvider =
  | "opencode"
  | "codex-acp"
  | "ollama"
  | "qwen";

export interface AcpCliStatus {
  provider: AcpCliProvider;
  installed: boolean;
  version: string | null;
}

/**
 * `<bin> --version` で installed/version を検出する。
 * ブラウザ dev では `installed: false` を返す。
 */
export async function acpCliStatus(
  provider: AcpCliProvider,
): Promise<AcpCliStatus> {
  if (!isTauri()) {
    return { provider, installed: false, version: null };
  }
  const invoke = await loadInvoke();
  return invoke<AcpCliStatus>("acp_cli_status", { provider });
}

/**
 * 指定 provider をインストール。進捗は `listenAcpInstallProgress` で受け取る。
 * - 自動対応 (`AcpCliAutoInstallProvider`) 以外を渡すと Rust 側で reject される
 * - OS 非対応の組合せも Promise reject される（UI 側で外部リンク誘導に切替）
 */
export async function installAcpCli(
  provider: AcpCliAutoInstallProvider,
): Promise<void> {
  if (!isTauri()) {
    alert("インストール操作は Tauri アプリ起動時のみ利用できます。");
    return;
  }
  const invoke = await loadInvoke();
  await invoke("install_acp_cli", { provider });
}

export interface AcpInstallLineEvent {
  provider: AcpCliProvider;
  line: string;
}

export interface AcpInstallDoneEvent {
  provider: AcpCliProvider;
  success: boolean;
}

/**
 * ACP CLI インストール進捗を listen。複数 provider 同時実行に対応するため
 * payload に provider 名が含まれる。UI 側で provider が一致するイベントだけ
 * 拾うこと。
 */
export async function listenAcpInstallProgress(handlers: {
  onLine?: (ev: AcpInstallLineEvent) => void;
  onDone?: (ev: AcpInstallDoneEvent) => void;
}): Promise<() => void> {
  if (!isTauri()) return () => {};
  const ev = await loadEvent();
  const unlistens = await Promise.all([
    ev.listen<AcpInstallLineEvent>("acp_install:line", (e) =>
      handlers.onLine?.(e.payload),
    ),
    ev.listen<AcpInstallDoneEvent>("acp_install:done", (e) =>
      handlers.onDone?.(e.payload),
    ),
  ]);
  return () => unlistens.forEach((u) => u());
}

// ---------- Ollama ----------

/** この PC で動くモデル名。空の一覧と、確かめられなかった場合（null）を区別する。 */
export async function ollamaLocalModels(): Promise<string[] | null> {
  if (!isTauri()) return null;
  try {
    const invoke = await loadInvoke();
    return await invoke<string[] | null>("ollama_local_models");
  } catch {
    return null;
  }
}

/** 利用者の OpenCode の設定が、使えるモデルを決めているか（決めていると、手元の一覧は OpenCode に渡らない）。確かめられなければ null。 */
export async function opencodeModelIsSet(workspace: string | null | undefined): Promise<boolean | null> {
  if (!isTauri()) return false;
  try {
    const invoke = await loadInvoke();
    return await invoke<boolean>("opencode_model_is_set", { workspace: workspace ?? null });
  } catch {
    return null;
  }
}

export interface OllamaPullLineEvent {
  model: string;
  line: string;
}

export interface OllamaPullDoneEvent {
  model: string;
  success: boolean;
}

/**
 * `ollama pull <model>` を起動して指定モデルをダウンロードする。
 * 進捗は `listenOllamaPullProgress` で受ける。
 * Ollama 本体未インストールの場合は Promise reject。
 */
export async function ollamaPull(model: string): Promise<void> {
  if (!isTauri()) {
    alert("Ollama のモデル取得は Tauri アプリ起動時のみ利用できます。");
    return;
  }
  const invoke = await loadInvoke();
  await invoke("ollama_pull", { model });
}

/**
 * `ollama pull` 進捗を listen。複数モデル同時取得に備え payload に model 名を含む。
 */
export async function listenOllamaPullProgress(handlers: {
  onLine?: (ev: OllamaPullLineEvent) => void;
  onDone?: (ev: OllamaPullDoneEvent) => void;
}): Promise<() => void> {
  if (!isTauri()) return () => {};
  const ev = await loadEvent();
  const unlistens = await Promise.all([
    ev.listen<OllamaPullLineEvent>("ollama_pull:line", (e) =>
      handlers.onLine?.(e.payload),
    ),
    ev.listen<OllamaPullDoneEvent>("ollama_pull:done", (e) =>
      handlers.onDone?.(e.payload),
    ),
  ]);
  return () => unlistens.forEach((u) => u());
}

export interface CliVersionInfo {
  name: string;
  package: string;
  current: string | null;
  latest: string | null;
  update_available: boolean;
}

export interface CliVersions {
  claude: CliVersionInfo;
  codex: CliVersionInfo;
}

/**
 * インストール済 CLI バージョンと npm 最新バージョンを取得。
 * Settings の「最新版チェック」用。
 */
export async function cliVersions(): Promise<CliVersions | null> {
  if (!isTauri()) return null;
  const invoke = await loadInvoke();
  return await invoke<CliVersions>("cli_versions");
}

/**
 * 指定 provider の CLI を `npm install -g <pkg>@latest` で更新する。
 * 進捗は `cli_update:line` イベントで stream される（必要なら listen で拾う）。
 */
export async function updateCli(provider: "claude" | "codex"): Promise<void> {
  if (!isTauri()) {
    alert("更新操作は Tauri アプリ起動時のみ利用できます。");
    return;
  }
  const invoke = await loadInvoke();
  await invoke("update_cli", { provider });
}

// ---------- UNICREW 本体（self-update）の自動アップデート ----------

/**
 * GitHub Releases に上がっている latest.json を見にいき、新しいバージョンがあるかチェックする。
 * 戻り値: { available, version, body } / null = エラー or 未対応環境
 */
export interface UnicrewUpdateInfo {
  available: boolean;
  /** 利用可能な最新バージョン（available=false の時は現在バージョン） */
  version: string;
  /** リリースノート（CHANGELOG）。Markdown 文字列。 */
  body: string;
  /** 内部的に保持する「進める準備が出来た Update オブジェクト」へのトークン。
   * downloadAndInstallUnicrewUpdate で再利用する。 */
  __token: number;
}

// Update オブジェクトは Promise を返すと壊れるので、グローバルにキャッシュしてトークンで参照する。
let _updateCache:
  | {
      token: number;
      /** ダウンロード済み。入れ替えをやめた後にもう一度押しても、取り直さない。 */
      downloaded?: boolean;
      update: {
        available: boolean;
        version: string;
        body?: string | null;
        downloadAndInstall: (cb?: (e: unknown) => void) => Promise<void>;
        download: (cb?: (e: unknown) => void) => Promise<void>;
        install: () => Promise<void>;
      };
    }
  | null = null;
let _updateTokenSeq = 1;

export async function checkUnicrewUpdate(): Promise<UnicrewUpdateInfo | null> {
  if (!isTauri()) return null;
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();
    if (!update) {
      // 未対応 or 同じバージョン
      return {
        available: false,
        version: "",
        body: "",
        __token: 0,
      };
    }
    const token = _updateTokenSeq++;
    _updateCache = { token, update };
    return {
      available: update.available,
      version: update.version ?? "",
      body: update.body ?? "",
      __token: token,
    };
  } catch (e) {
    console.error("[updater] check failed", e);
    return null;
  }
}

/**
 * 直前の checkUnicrewUpdate で見つかった更新をダウンロード→インストール→再起動する。
 * 失敗時は throw、進捗は progressCb に DownloadEvent が流れる。
 * beforeInstall は入れ替えの直前に呼ぶ。false ならアプリに手を付けずに戻る（戻り値 false）。
 */
export async function downloadAndInstallUnicrewUpdate(
  token: number,
  progressCb?: (event: unknown) => void,
  beforeInstall?: () => Promise<boolean>,
): Promise<boolean> {
  if (!isTauri()) {
    throw new Error("Tauri アプリ起動時のみ利用できます");
  }
  if (!_updateCache || _updateCache.token !== token) {
    throw new Error("更新トークンが古いため再度チェックしてください");
  }
  // ダウンロードとインストールを分け、インストールの直前に会話の書き残しを書き切る。
  // Windows の updater はインストール後に終了処理（RunEvent::Exit）を通らずプロセスを終わらせるため、
  // ここで書き切らないと最新の変更が失われ、次回の起動でも知らせられない（2026-10-13 監査）
  const target = _updateCache;
  if (!target.downloaded) {
    await target.update.download(progressCb);
    target.downloaded = true;
  }
  if (beforeInstall && !(await beforeInstall())) return false;
  const { prepareThreadUpdate } = await import("./storage");
  const { clearOwnMarker, localStorageKV } = await import("./crash-resume");
  const saved = await prepareThreadUpdate();
  if (!saved()) throw new Error("THREAD_SAVE_UNCONFIRMED");
  try {
    const invoke = await loadInvoke();
    await invoke("threads_flush");
  } catch {
    throw new Error("THREAD_SAVE_UNCONFIRMED");
  }
  if (!saved()) throw new Error("THREAD_SAVE_UNCONFIRMED");
  // 終了処理を通らないので、「動いている」印もここで外す（次の起動で「途中で止まった」と誤って出さない）
  try {
    clearOwnMarker(localStorageKV());
  } catch {
    /* 外せなくても更新は続ける */
  }
  try {
    // 入れ替えに使うと中身は片付く。失敗したら次は取り直す。
    target.downloaded = false;
    await target.update.install();
  } catch (e) {
    // 入れられずに動き続けるので、印の書き直しを戻す
    try {
      const { resumeOwnMarker } = await import("./crash-resume");
      resumeOwnMarker();
    } catch {
      /* noop */
    }
    throw e;
  }
  // インストール直後にアプリ再起動（プロセス入れ替え）
  try {
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (e) {
    console.error("[updater] relaunch failed", e);
    // 入れ替わらずに動き続けるので、「動いている」印の書き直しを戻す
    try {
      const { resumeOwnMarker } = await import("./crash-resume");
      resumeOwnMarker();
    } catch {
      /* noop */
    }
  }
  return true;
}

// ---------- アプリを止める前の確認 ----------

/** いま止めると途切れるもの（AI・端末・資料の別窓）。終了はしない。 */
export async function quitRisks(): Promise<unknown> {
  const invoke = await loadInvoke();
  return invoke("quit_risks");
}

/** 通知領域の「終了」と、常駐を切った人の×（closing）の知らせ。番号は answerTrayQuit にそのまま返す。 */
export async function listenTrayQuit(request: (id: number, closing: boolean) => void): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  const on = (name: string, closing: boolean) => listen<number>(name, ({ payload }) => {
    if (Number.isSafeInteger(payload) && payload > 0) request(payload, closing);
  }, { target: { kind: "Window", label: "main" } });
  const offQuit = await on("tray://quit-requested", false);
  try {
    const offClose = await on("window://close-requested", true);
    return () => { offQuit(); offClose(); };
  } catch (error) {
    offQuit();
    throw error;
  }
}

/** ask が null なら、確認なしで終わる。stay なら、確認も出さずに終わらない。 */
export async function answerTrayQuit(id: number, ask: { body: string; ok: string; cancel: string } | null, stay = false): Promise<void> {
  const invoke = await loadInvoke();
  await invoke("answer_tray_quit", { id, ask, stay });
}

// ---------- Aggregated Addon updates (Phase 1) ----------

/**
 * 設定 → 機能の追加に並ぶ CLI / Plugin / Skill の最新版チェック結果。
 *
 * - `kind` で分岐：cli / claude_plugin / codex_plugin / skill
 * - `id` を `applyAddonUpdate` にそのまま渡すと Rust 側で適切なコマンド（npm / claude / git）が走る
 * - `detail` は人間向け補足（"3 commits behind origin" など）
 */
export interface AddonUpdateItem {
  kind:
    | "cli"
    | "claude_plugin"
    | "codex_plugin"
    | "codex_marketplace"
    | "skill";
  id: string;
  name: string;
  current: string | null;
  latest: string | null;
  has_update: boolean;
  detail: string | null;
}

export interface AddonUpdateSummary {
  /** epoch millis。最終チェック表示用。 */
  checked_at: number;
  items: AddonUpdateItem[];
}

/**
 * 全アドオン（CLI/Plugin/Skill）の最新版を一括チェック。
 * 通信先は npm registry と各 skill の git remote のみ。
 */
export async function checkAddonUpdates(): Promise<AddonUpdateSummary | null> {
  if (!isTauri()) return null;
  const invoke = await loadInvoke();
  return await invoke<AddonUpdateSummary>("check_addon_updates");
}

/**
 * 1 アイテム分のアドオン更新を実行。
 * - kind="cli" → npm install -g <pkg>@latest（進捗は cli_update:line で stream）
 * - kind="claude_plugin" → claude --print /plugin install <id>
 * - kind="skill" → git pull --ff-only
 * 戻り値は CLI / git の stdout 文字列（成功時の表示用）。
 */
export async function applyAddonUpdate(
  kind: AddonUpdateItem["kind"],
  id: string,
): Promise<string> {
  if (!isTauri()) {
    throw new Error("更新操作は Tauri アプリ起動時のみ利用できます。");
  }
  const invoke = await loadInvoke();
  return await invoke<string>("apply_addon_update", { kind, id });
}

export async function listenCliUpdate(
  cb: (line: string) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const ev = await loadEvent();
  const un = await ev.listen<string>("cli_update:line", (e) => cb(e.payload));
  return () => {
    un();
  };
}

export async function listenCodexLoginProgress(
  h: LoginProgressHandlers,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const ev = await loadEvent();
  const unlistens = await Promise.all([
    ev.listen<{ id: string | null; url: string }>("codex_login:browser_opened", (e) =>
      h.onBrowserOpened?.(e.payload.url, e.payload.id),
    ),
    ev.listen<{ id: string | null; success: boolean }>("codex_login:done", (e) => h.onDone?.(e.payload.success, e.payload.id)),
  ]);
  return () => unlistens.forEach((u) => u());
}

export async function listenCodexInstallProgress(
  h: InstallProgressHandlers,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const ev = await loadEvent();
  const unlistens = await Promise.all([
    ev.listen<string>("codex_install:line", (e) => h.onLine?.(e.payload)),
    ev.listen<boolean>("codex_install:done", (e) => h.onDone?.(e.payload)),
  ]);
  return () => unlistens.forEach((u) => u());
}

// ---------- Agent CLI Conductor bridge ----------
//
// Rust 側の providers/ レイヤと話すブリッジ。各 AI の CLI（Claude は claudeConnection の指定で SDK の経路もある）を
// Rust 側で動かし、出力を NormalizedEvent に変換した結果を agent:event イベントで購読する。

export type AuthMode = "subscription" | "apikey";

// Provider 型は lib/types.ts の正本を使う。
// 旧コード（2026-05-10 以前）はここに重複定義していたが、Sprint 1 の
// "goose" 追加で型不整合が発生したため統一した。新プロバイダ追加時は
// lib/types.ts の Provider と lib/providerCategories.ts の PROVIDER_CATEGORY
// だけ更新すれば全コンポーネントに伝播する。
import type { Provider } from "./types";
export type { Provider };

/** 空の会話を開いて接続先のモデル候補だけを受け取る。明示的に取得したときだけ呼ぶ。 */
export async function agentNamedModels(provider: string, workspace: string, profile?:string): Promise<unknown> {
  if (!isTauri()) throw new Error("UNSUPPORTED");
  const invoke = await loadInvoke();
  if (profile !== undefined) {
    if (provider !== "antigravity") throw new Error("UNSUPPORTED");
    return invoke("google_choices", {id:profile,workspace,model:null});
  }
  return invoke("agent_named_models", { provider, workspace });
}

/** 指定した接続先とモデルが一致するときだけ、強さの候補を受け取る。 */
export async function namedModelLevels(provider: "pi" | "muse" | "antigravity" | "codex-acp" | "goose", workspace: string, model: string, profile?:string): Promise<unknown> {
  if (!isTauri()) throw new Error("UNSUPPORTED");
  const invoke = await loadInvoke();
  if (profile !== undefined) {
    if (provider !== "antigravity") throw new Error("UNSUPPORTED");
    return invoke("google_choices", {id:profile,workspace,model});
  }
  if (provider === "codex-acp" || provider === "goose") return invoke("acp_model_levels", { provider, workspace, model });
  const command = { pi: "pi_model_levels", muse: "muse_model_levels", antigravity: "antigravity_model_levels" }[provider];
  return invoke(command, { workspace, model });
}

/** 利用者が候補更新を選んだ場合にだけ、CLI から現在の選択肢を取得する。 */
export type CliProvider = "claude" | "codex" | "antigravity";
export type GoogleConnection = {kind:"gemini"} | {kind:"platform";project:string;location:string};
export type CliEntry = {id:string;name:string;provider:CliProvider;custom:boolean;billing?:GoogleConnection["kind"];startup?:import("./office/cli-startup").StartupOption[]};
export type CliChange = {action:"list"} | ({action:"add";google?:GoogleConnection} & Omit<CliEntry,"id"|"billing">)
  | ({action:"check"|"forget"|"login"} & Pick<CliEntry,"id"|"provider">);
/** 契約の残りを、公式 CLI に聞く。会話や作業ファイルは送らない。 */
export async function accountUsage(provider:CliProvider,id?:string):Promise<unknown> {
  if (!isTauri()) throw new Error("UNSUPPORTED");
  return (await loadInvoke())<unknown>("account_usage",{provider,id});
}

// スマホの RUNner から届いた資料。会話ごとのフォルダに置く（src-tauri/src/phone_files.rs）。
/** 一片を足して、頭から続けて受け取った長さを返す。 */
export async function phoneFilePut(id:string,name:string,size:number,at:number,data:string):Promise<number> {
  if (!isTauri()) throw new Error("UNSUPPORTED");
  return (await loadInvoke())<number>("phone_file_put",{id,name,size,at,data});
}
export async function phoneFilesPlace(chat:string,ids:string[]):Promise<{folder:string;names:string[]}> {
  if (!isTauri()) throw new Error("UNSUPPORTED");
  return (await loadInvoke())<{folder:string;names:string[]}>("phone_files_place",{chat,ids});
}
export async function phoneFilesFolder(chat:string):Promise<string|null> {
  if (!isTauri()) return null;
  return (await loadInvoke())<string|null>("phone_files_folder",{chat});
}
/** 会話に届いた資料を消す。返すのは、ほかのアプリが開いていてまだ消せない資料の名前。 */
export async function phoneFilesDrop(chat:string):Promise<string[]> {
  return isTauri() ? (await loadInvoke())<string[]>("phone_files_drop",{chat}) : [];
}

export async function cliProfiles(request:CliChange):Promise<CliEntry[]> {
  if (!isTauri()) return [];
  return (await loadInvoke())<CliEntry[]>("cli_profiles",{request});
}

export async function agentConnectedModels(provider: "claude" | "codex", place?: string, profile?:string): Promise<unknown> {
  if (!isTauri()) throw new Error("UNSUPPORTED");
  const invoke = await loadInvoke();
  if (profile !== undefined) {
    if (place !== undefined) throw Error("CLI_PROFILE_MODE");
    return invoke("profile_models",{provider,id:profile,online:true});
  }
  return invoke("agent_connected_models", { provider, ...(place ? { place } : {}) });
}

/** この PC にある CLI の情報だけを読む。契約ごとの利用可否や残量は取得しない。 */
export async function agentModelCatalog(provider: "claude" | "codex", requested?: string, place?: string, profile?:string): Promise<unknown> {
  if (!isTauri()) return null;
  const invoke = await loadInvoke();
  if (profile !== undefined) {
    if (place !== undefined) throw Error("CLI_PROFILE_MODE");
    return invoke("profile_models",{provider,id:profile,online:false,requested});
  }
  return invoke("agent_model_catalog", { provider, ...(requested ? { requested } : {}), ...(place ? { place } : {}) });
}

/** 利用者の WSL の名前。AI 専用の部屋は入らない。WSL が無ければ空か失敗。 */
export async function wslDistros(): Promise<string[]> {
  if (!isTauri() || !/windows/i.test(navigator.userAgent)) return [];
  const invoke = await loadInvoke();
  return invoke<string[]>("wsl_distros");
}

export interface CodexWslStatus { found: boolean; version: string | null; login: "ok" | "no" | "unknown" }

/** 選んだ WSL の中の Codex を確かめる。WSL が止まっていれば起こす。 */
export async function codexWslStatus(distro: string): Promise<CodexWslStatus> {
  const invoke = await loadInvoke();
  return invoke<CodexWslStatus>("codex_wsl_status", { distro });
}

export interface AgentStartParams {
  sessionId: string;
  profileId?: string;
  workspace: string | null;
  systemPrompt: string;
  model: string;
  effort?: string;
  autoCompactWindow?: import("./office/compact-window").CompactWindow;
  serviceTier?: import("./office/codex-speed").ServiceTier;
  /** Codex を動かす WSL の名前。省略はこの PC。 */
  wslDistro?: string;
  claudeConnection?: import("./office/claude-connection").ClaudeConnection;
  /** MCP の道具が返す画面を会話に出す（追補636）。 */
  mcpApps?: boolean;
  promptSuggestions?: true;
  disabledSkills?: string[];
  disabledMcp?: string[];
  conversationTools?: boolean;
  /** 会話の道具に設定を読む・変える道具を足す（追補630）。conversationTools と一緒に使う。 */
  settingsTools?: boolean;
  workspaceTools?: boolean;
  toolGroups?: import("./office/tool-access").ToolGroup[];
  extraMcp?: import("./agent-servers").ExtraServer[];
  confirmInJapanese?: boolean;
  claudeDetails?: import("./office/claude-details").ClaudeDetails;
  authMode: AuthMode;
  provider?: Provider;
  /**
   * 既存 CLI の会話を続けるための CLI 側 session_id。
   * Claude: `--resume <sid>` / Codex: `exec resume <sid>` に渡される。
   * 前のチャットでは、その席の会話の番号だと持ち主の控え（thread.resumeFor）で確かめられた時だけ渡す（lib/participants.ts の resumeIdOf）。
   * 続けられなかった時は `resume_lost` が届く。AIオフィスは lib/office/engine.ts で新しい会話に切り替える。前のチャットはこの出来事を使わない（ClassicChat.tsx の KNOWN_EVENTS に無い）。
   */
  resumeCliSessionId?: string | null;
  /** その番号が、この PC の中の AI だけで話した会話の物か（cli_session_id の on_this_pc）。 */
  resumeOnThisPc?: boolean;
  /**
   * 最初の依頼に文で添える前の話に、この PC の中の AI（OpenCode）と交わしたやり取りがあるか。
   * true の時、OpenCode は、送り先が PC の中だと確かめられなければ（UNICREW が書いた PC の中の設定のまま動く時だけ確かめられる）、依頼を受け取らずに OPENCODE_STAYS_HERE で終わる。
   */
  historyOnThisPc?: boolean;
  /**
   * Shift+Tab で切替されるパーミッションモード。
   * "acceptEdits"（既定）= 自動編集 / "plan" = 読み取り・分析のみ。
   */
  permissionMode?: "acceptEdits" | "plan" | "ask";
}

export async function agentStart(params: AgentStartParams): Promise<void> {
  if (!isTauri()) throw new Error("agentStart は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  await invoke("agent_start", {
    req: {
      session_id: params.sessionId,
      ...(params.profileId === undefined ? {} : { profile_id:params.profileId }),
      workspace: params.workspace,
      system_prompt: params.systemPrompt,
      model: params.model,
      ...(params.effort === undefined ? {} : { effort: params.effort }),
      ...(params.disabledSkills?.length || params.disabledMcp?.length || params.extraMcp?.length || params.conversationTools ? { tool_switches: {
        ...(params.conversationTools ? { conversation_tools: true } : {}),
        ...(params.conversationTools && params.settingsTools ? { settings_tools: true } : {}),
        ...(params.conversationTools && params.workspaceTools ? { workspace_tools: true } : {}),
        ...(params.conversationTools && params.toolGroups?.length ? { tool_groups: params.toolGroups } : {}),
        ...(params.disabledSkills?.length ? { disabled_skills: params.disabledSkills } : {}),
        ...(params.disabledMcp?.length ? { disabled_mcp: params.disabledMcp } : {}),
        ...(params.extraMcp?.length ? { extra_mcp: params.extraMcp, confirm_in_japanese: params.confirmInJapanese === true } : {}),
      } } : {}),
      ...(params.autoCompactWindow === undefined ? {} : { auto_compact_window: params.autoCompactWindow }),
      ...(params.serviceTier === undefined ? {} : { service_tier: params.serviceTier }),
      ...(params.wslDistro ? { wsl_distro: params.wslDistro } : {}),
      ...(params.claudeConnection === undefined ? {} : { claude_connection: params.claudeConnection }),
      ...(params.mcpApps ? { mcp_apps: true } : {}),
      ...(params.promptSuggestions ? { prompt_suggestions: true } : {}),
      ...(params.claudeDetails ? { claude_details: {
        ...(params.claudeDetails.contextWindow !== undefined ? { context_window: params.claudeDetails.contextWindow } : {}),
        ...(params.claudeDetails.thinking !== undefined ? { thinking: params.claudeDetails.thinking } : {}),
      } } : {}),
      auth_mode: params.authMode,
      provider: params.provider ?? "claude",
      resume_cli_session_id: params.resumeCliSessionId ?? null,
      ...(params.resumeOnThisPc ? { resume_on_this_pc: true } : {}),
      ...(params.historyOnThisPc ? { history_on_this_pc: true } : {}),
      permission_mode: params.permissionMode ?? "acceptEdits",
    },
  });
}

/** CLI に本物の画像として渡せる添付（Anthropic の image ブロックが受け付ける形式）。 */
const INLINEABLE_IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp"];

/**
 * 添付のうち「画像としてそのまま渡せるもの」だけを抜き出す。
 *
 * 🚨 SVG は除く。Anthropic の image ブロックが受け付けないので、渡すと送信ごと
 *    壊れる。除いたものは本文のパス行が残っているので従来どおり AI 自身が開く。
 */
export function inlineableImages(
  attachments?: { kind: string; path: string; mime?: string }[],
): { path: string; mime: string | null }[] {
  if (!attachments || attachments.length === 0) return [];
  return attachments
    .filter((a) => {
      if (a.kind !== "image") return false;
      const ext = (a.path.split(".").pop() || "").toLowerCase();
      return INLINEABLE_IMAGE_EXTS.includes(ext);
    })
    .map((a) => ({ path: a.path, mime: a.mime ?? null }));
}

export async function agentSend(
  sessionId: string,
  text: string,
  images: { path: string; mime: string | null }[] = [],
  snapshots?: { mime: string; data: string }[],
): Promise<void> {
  if (!isTauri()) throw new Error("agentSend は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  await invoke("agent_send", {
    req: { session_id: sessionId, text, images, ...(snapshots?.length ? { snapshots } : {}) },
  });
}

/**
 * 従量制の接続で、送る本文を本人に確かめるだけ（書き込まない）。確かめたら true、従量制でなければ false。
 * 確かめたあと、呼び出し側が仕事・版・宛先を照合し直してから同じ本文で agentSend を呼ぶ（Rust 側は同じ本文なら確認を出し直さない）。
 */
export async function agentSendReview(sessionId: string, text: string): Promise<boolean> {
  if (!isTauri()) throw new Error("agentSendReview は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return await invoke<boolean>("agent_send_review", { sessionId, text });
}

/**
 * agentSendReview で本人が確かめた本文として送る。従量制で確かめが揃わない（期限切れ・使い済み・本文や接続先の違い）ときは、
 * Rust 側は窓を出し直さず CLI_PROFILE_REVIEW_STALE で断る（書き込まない）。呼び出し側は確かめと照合からやり直す。
 */
export async function agentSendReviewed(sessionId: string, text: string): Promise<void> {
  if (!isTauri()) throw new Error("agentSend は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  await invoke("agent_send", { req: { session_id: sessionId, text, images: [], reviewed: true } });
}

/** 対象の依頼を指定して追送する。受領確認に失敗したとき、新しい依頼に変えて再送しない。 */
export async function steerAgent(sessionId: string, turn: string, text: string): Promise<void> {
  if (!isTauri()) throw new Error("STEER_UNAVAILABLE");
  const invoke = await loadInvoke();
  await invoke("agent_send", { req: { session_id: sessionId, text, steer_turn: turn } });
}

/** クリック時の道具だけを対象にする。優先指定の可否は実際の接続で決める。 */
export async function steerClaude(sessionId: string, tools: string[], text: string, wait: boolean): Promise<"now" | "next"> {
  if (!isTauri() || !tools.length) throw new Error("STEER_UNAVAILABLE");
  const invoke = await loadInvoke();
  const timing = await invoke("agent_send", { req: { session_id: sessionId, text, steer_tools: tools, steer_wait: wait } });
  if (timing !== "next" && (wait || timing !== "now")) throw new Error("STEER_UNCONFIRMED");
  return timing;
}

export async function compactAgent(sessionId: string): Promise<void> {
  if (!isTauri()) throw new Error("COMPACT_UNAVAILABLE");
  const invoke = await loadInvoke();
  await invoke("agent_send",{req:{session_id:sessionId,text:"",compact_context:true}});
}

export async function agentStop(sessionId: string): Promise<void> {
  if (!isTauri()) return;
  const invoke = await loadInvoke();
  await invoke("agent_stop", { req: { session_id: sessionId } });
}

/** 通常停止で終了を確認できず、利用者が明示した場合だけ呼ぶ。 */
export async function forceAgentStop(sessionId: string): Promise<void> {
  if (!isTauri()) throw new Error("AGENT_STOP_UNAVAILABLE");
  const invoke = await loadInvoke();
  await invoke("agent_stop", { req: { session_id: sessionId, force: true } });
}

export async function agentPermissionResponse(
  sessionId: string,
  requestId: string,
  decision: "allow" | "deny" | "allow_once" | `answer:${string}` | `deny_with_note:${string}`,
): Promise<void> {
  if (!isTauri()) return;
  const invoke = await loadInvoke();
  await invoke("agent_permission_response", {
    sessionId,
    requestId,
    decision,
  });
}

export async function answerConversationTool(call: import("./office/conversation-tools").ConversationCall, ok: boolean, message: string) {
  const invoke = await loadInvoke();
  return invoke<void>("conversation_tool_answer", { sessionId: call.session_id, requestId: call.request_id, ok, message });
}

export type AgentEvent =
  | import("./office/conversation-tools").ConversationCall
  | { kind: "mcp_app"; session_id: string; tool_use_id: string; id: string; server: string; tool: string }
  // Rust 側（NormalizedEvent::Ready）は session_id を付けて送っている。
  // 「CLI が生きている合図」として使うので型にも出す。
  | { kind: "ready"; session_id?: string }
  | { kind: "context_compacted"; session_id: string }
  | { kind: "steer_ready"; session_id: string; turn: string }
  | { kind: "prompt_suggestion"; session_id: string; turn: string|null; text: string|null; usage: unknown }
  | { kind: "provider_tasks"; session_id: string; tasks: import("./office/provider-tasks").ProviderTask[] }
  | {
      /**
       * CLI（Claude / Codex）が割り当てた本物のセッションID。
       * フロント側で thread.claudeSessionId / thread.codexSessionId に持ち主の控えと一緒に保存し、
       * 次に起動するとき `--resume` / `exec resume` で続きから始めるのに使う。
       */
      kind: "cli_session_id";
      session_id: string;
      cli_session_id: string;
      on_this_pc?: boolean;
    }
  // 前の会話を引き継げない。前の番号はもう使わない（新しい会話で始めたときは、この後に新しい番号が届く）
  | { kind: "resume_lost"; session_id: string }
  | { kind: "assistant_text"; session_id: string; text: string }
  | {
      kind: "tool_use";
      session_id: string;
      tool_use_id: string;
      tool_name: string;
      tool_input: Record<string, unknown>;
    }
  | {
      kind: "tool_result";
      session_id: string;
      tool_use_id: string;
      is_error: boolean;
      content: unknown;
    }
  | {
      kind: "permission_request";
      session_id: string;
      request_id: string;
      tool_name: string;
      /** null＝中身が届いていない */
      input: Record<string, unknown> | null;
    }
  | {
      kind: "result";
      session_id: string;
      subtype: string;
      cost_usd: number | null;
      usage: unknown;
    }
  /** 仕事は続けたまま伝えること。code は lib/agent-marks.ts で言葉にする */
  | { kind: "notice"; session_id: string; code: string }
  | {
      kind: "rate_limit";
      source?: "codex";
      observed_at?: number;
      session_id: string;
      window: "five_hour" | "seven_day";
      utilization: number;
      resets_at: number;
    }
  | {
      kind: "usage_delta";
      session_id: string;
      input_tokens?: number;
      output_tokens?: number;
      cache_read_tokens?: number;
      cache_creation_tokens?: number;
      cache_ttl_minutes?: number;
      iteration_input_tokens?: number;
    }
  | { kind: "error"; session_id: string; message: string };

export async function listenAgentEvents(
  cb: (event: AgentEvent) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const ev = await loadEvent();
  const unlisten = await ev.listen<string>("agent:event", (e) => {
    try {
      cb(JSON.parse(e.payload) as AgentEvent);
    } catch {
      // ignore
    }
  });
  return unlisten;
}

// ---------- Addons (plugins / skills / MCP) ----------

export type AddonKind = "plugin" | "skill" | "mcp";
export type AddonSource = "claude" | "codex";

export interface AddonItem {
  id: string;
  name: string;
  namespace: string | null;
  version: string | null;
  enabled: boolean;
  scope: string;
  description: string | null;
  kind: AddonKind;
  source: AddonSource;
  path: string | null;
  category: string | null;
  author: string | null;
  /** 説明ページ（plugin.json の homepage / repository）。無ければ null。 */
  homepage: string | null;
  /** プロジェクト用に入れたプラグインの、そのプロジェクトの場所 */
  project?: string | null;
  /** 0.15.0 までに「無効」にしたが、止まっていない MCP */
  still_on?: boolean;
}

export async function listClaudePlugins(): Promise<AddonItem[]> {
  if (!isTauri()) return [];
  const invoke = await loadInvoke();
  return invoke<AddonItem[]>("list_claude_plugins");
}

export async function listClaudeSkills(
  workspace?: string | null,
): Promise<AddonItem[]> {
  if (!isTauri()) return [];
  const invoke = await loadInvoke();
  return invoke<AddonItem[]>("list_claude_skills", { workspace: workspace ?? null });
}

export async function listClaudeMcp(): Promise<AddonItem[]> {
  if (!isTauri()) return [];
  const invoke = await loadInvoke();
  return invoke<AddonItem[]>("list_claude_mcp");
}

export async function listCodexPlugins(): Promise<AddonItem[]> {
  if (!isTauri()) return [];
  const invoke = await loadInvoke();
  return invoke<AddonItem[]>("list_codex_plugins");
}

export async function listCodexSkills(): Promise<AddonItem[]> {
  if (!isTauri()) return [];
  const invoke = await loadInvoke();
  return invoke<AddonItem[]>("list_codex_skills");
}

export async function listCodexMcp(): Promise<AddonItem[]> {
  if (!isTauri()) return [];
  const invoke = await loadInvoke();
  return invoke<AddonItem[]>("list_codex_mcp");
}

export async function addCodexMcp(req: McpAddRequest): Promise<string> {
  if (!isTauri()) throw new Error("Codex MCP 追加は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return invoke<string>("add_codex_mcp", { req });
}

export async function removeCodexMcp(name: string): Promise<string> {
  if (!isTauri()) throw new Error("Codex MCP 削除は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return invoke<string>("remove_codex_mcp", { name });
}

export async function toggleCodexMcp(
  name: string,
  enabled: boolean,
): Promise<void> {
  if (!isTauri()) return;
  const invoke = await loadInvoke();
  await invoke("toggle_codex_mcp", { name, enabled });
}

/**
 * ~/.claude/plugins/marketplaces/ 配下の **全プラグイン** を返す。
 * marketplace.json があれば richer メタデータ（category/author/tags）込で。
 */
export async function listClaudeMarketplaceCatalog(): Promise<AddonItem[]> {
  if (!isTauri()) return [];
  const invoke = await loadInvoke();
  return invoke<AddonItem[]>("list_claude_marketplace_catalog");
}

/**
 * ~/.codex/.tmp/bundled-marketplaces/ と ~/.codex/plugins/marketplaces/ の全プラグイン。
 */
export async function listCodexMarketplaceCatalog(): Promise<AddonItem[]> {
  if (!isTauri()) return [];
  const invoke = await loadInvoke();
  return invoke<AddonItem[]>("list_codex_marketplace_catalog");
}

/**
 * GitHub ユーザー/組織のアバターを data URL で取得。失敗時は null。
 * Tauri 側で 7 日キャッシュ（`~/.claude/plugins/cache/avatars/`）を持つ。
 */
export async function fetchGithubAvatar(
  user: string,
): Promise<string | null> {
  if (!isTauri()) return null;
  const invoke = await loadInvoke();
  return invoke<string | null>("fetch_github_avatar", { user });
}



export async function toggleClaudeMcp(
  name: string,
  enabled: boolean,
): Promise<void> {
  if (!isTauri()) return;
  const invoke = await loadInvoke();
  await invoke("toggle_claude_mcp", { name, enabled });
}

export interface McpAddRequest {
  name: string;
  kind: "stdio" | "sse" | "http";
  command?: string | null;
  args?: string[] | null;
  url?: string | null;
  env?: Record<string, string> | null;
  /** http/sse 用の HTTP ヘッダ。UNI製品MCP一括接続で Bearer 認証に使う。 */
  headers?: Record<string, string> | null;
}

/**
 * graphify ナレッジグラフを指定ワークスペースで更新する（アイデア6）。
 * AI が write/edit したらフロントが debounce して呼んでくる。
 */
export async function graphifyUpdate(workspace: string): Promise<string> {
  if (!isTauri()) throw new Error("graphify 更新は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return invoke<string>("graphify_update", { workspace });
}

/** 返すのは、動く状態か。前に無効にした名前なら、無効のまま登録して false。 */
export async function addClaudeMcp(req: McpAddRequest): Promise<boolean> {
  if (!isTauri()) throw new Error("MCP 追加は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return invoke<boolean>("add_claude_mcp", { req });
}

export async function removeClaudeMcp(name: string): Promise<void> {
  if (!isTauri()) return;
  const invoke = await loadInvoke();
  await invoke("remove_claude_mcp", { name });
}

export async function installClaudePlugin(id: string): Promise<string> {
  if (!isTauri()) throw new Error("プラグイン追加は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return invoke<string>("install_claude_plugin", { id });
}

/** Codex プラグインを marketplace からインストール（`codex plugin add <id>`）。 */
export async function installCodexPlugin(id: string): Promise<string> {
  if (!isTauri()) throw new Error("プラグイン追加は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return invoke<string>("install_codex_plugin", { id });
}

/** Codex プラグインを削除（`codex plugin remove <id>`）。 */
export async function uninstallCodexPlugin(id: string): Promise<string> {
  if (!isTauri()) throw new Error("プラグイン削除は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return invoke<string>("uninstall_codex_plugin", { id });
}

/** 一覧で選んだ1件だけを消す（同じプラグインを、ほかのプロジェクトにも入れていることがある）。 */
export async function uninstallClaudePlugin({ id, scope, project }: AddonItem): Promise<string> {
  if (!isTauri()) throw new Error("プラグイン削除は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return invoke<string>("uninstall_claude_plugin", { id, scope, project: project ?? null });
}

export async function addClaudeMarketplace(
  id: string,
  repo: string,
): Promise<string> {
  if (!isTauri()) throw new Error("marketplace 追加は Tauri 環境のみ対応");
  const invoke = await loadInvoke();
  return invoke<string>("add_claude_marketplace", { id, repo });
}

export async function listenAgentStderr(
  cb: (line: string, sessionId: string) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const ev = await loadEvent();
  const unlisten = await ev.listen<{ session_id: string; line: string }>(
    "agent:stderr",
    (e) => cb(e.payload.line, e.payload.session_id),
  );
  return unlisten;
}
