"use client";

/**
 * 対話 PTY セッション（ハイブリッド方針 B）のフロント側ラッパ。
 * Rust の pty_* コマンド／pty:// イベントと橋渡しするだけ。
 * 既存の agent (headless) 系とは完全独立。
 */

import { t } from "./i18n";
import { isTauri } from "./tauri";
import { loadRoomEnabled, roomPrepare, shouldUseRoom } from "./ai-guard";

async function invoker() {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke;
}

function b64encode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function b64decode(b64: string): Uint8Array {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

/**
 * ペインのキーから PTY の id を作る（正本はここ 1 か所）。
 * ターミナル本体と一斉送信の両方から同じ id を指す必要があるため、
 * 文字列の組み立てを 2 か所に書かない。
 */
export function ptyIdForPane(paneKey: string): string {
  return `term-${paneKey}`;
}

export interface PtyOpenParams {
  id: string;
  program: string;
  args?: string[];
  cwd?: string | null;
  cols: number;
  rows: number;
  /** もう閉じられたか。部屋の準備を待つ間に閉じられたら、起動しない。 */
  closed?: () => boolean;
}

/**
 * 端末を開き、開いた回の番号を返す（閉じられていて起動しなかったときは null）。
 * 起動のあとに閉じられたと分かったら、この番号で止める（同じ id で開き直した新しい方を止めないため）。
 */
export async function ptyOpen(p: PtyOpenParams): Promise<number | null> {
  const invoke = await invoker();
  let program = p.program;
  let args = p.args ?? [];
  let cwd = p.cwd ?? null;
  // 部屋の中で動かすと cwd は無くなる。作業中のフォルダを消したり戻したりしないよう、元の場所も渡す。
  const folder = cwd;
  // AIの守り：「AI を部屋で動かす」がオンなら、Claude Code・Codex は AI 専用の部屋で起動する。
  // 部屋の守りを確かめられないときは roomPrepare が断る（PC の上で黙って起動し直さない）。
  const isWindows = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);
  if (shouldUseRoom({ enabled: loadRoomEnabled(), isWindows, program, cwd })) {
    if (!cwd || !cwd.trim()) {
      throw new Error(t("aiGuard.noFolder"));
    }
    const spec = await roomPrepare(cwd, program, args);
    program = spec.program;
    args = spec.args;
    cwd = null;
  } else if (isWindows && program === "wsl.exe" && args[0] === "-e") {
    // Muse など、WSL の中で動く道具。利用者の WSL が無い PC では部屋が既定になるので、名前を指定して部屋へは入れない
    args = ["-d", await invoke<string>("wsl_user_distro"), ...args];
  }
  if (p.closed?.()) return null;
  return invoke<number>("pty_open", {
    id: p.id,
    program,
    args,
    cwd,
    folder,
    cols: p.cols,
    rows: p.rows,
  });
}

// ペインの外から入力を送る場合も、シェルの起動待ちにあるタスクと混ぜない。
const pendingTasks = new Map<string, () => void>();

export function registerPendingTask(id: string, cancel: () => void) {
  pendingTasks.set(id, cancel);
  return () => {
    if (pendingTasks.get(id) === cancel) pendingTasks.delete(id);
  };
}

export function cancelPtyTask(id: string) {
  pendingTasks.get(id)?.();
}

export async function ptyWriteText(id: string, text: string): Promise<void> {
  const invoke = await invoker();
  await invoke("pty_write", {
    id,
    data: b64encode(new TextEncoder().encode(text)),
  });
}

export async function ptyResize(
  id: string,
  cols: number,
  rows: number,
): Promise<void> {
  const invoke = await invoker();
  await invoke("pty_resize", { id, cols, rows });
}

/** 端末を止める。generation（ptyOpen の返事）を渡すと、その回の端末だけを止める。 */
export async function ptyKill(id: string, generation?: number): Promise<void> {
  try {
    const invoke = await invoker();
    await invoke("pty_kill", { id, generation: generation ?? null });
  } catch {
    /* noop */
  }
}

export async function onPtyData(
  id: string,
  cb: (bytes: Uint8Array) => void,
): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<{ id: string; data: string }>("pty://data", (e) => {
    if (e.payload.id === id) cb(b64decode(e.payload.data));
  });
}

/**
 * PTY プロセスの終了情報。
 * code / success は Rust 側が try_wait で取れたときだけ入る。
 * 取れなかった場合は null（＝「分からない」）。0 で埋めない。
 */
export interface PtyExitInfo {
  code: number | null;
  success: boolean | null;
}

export async function onPtyExit(
  id: string,
  cb: (info: PtyExitInfo) => void,
): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<{ id: string; code?: number | null; success?: boolean | null }>(
    "pty://exit",
    (e) => {
      if (e.payload.id !== id) return;
      cb({
        code: e.payload.code ?? null,
        success: e.payload.success ?? null,
      });
    },
  );
}

export { isTauri };
