"use client";

/**
 * 対話 PTY セッション（ハイブリッド方針 B）のフロント側ラッパ。
 * Rust の pty_* コマンド／pty:// イベントと橋渡しするだけ。
 * 既存の agent (headless) 系とは完全独立。
 */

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
}

export async function ptyOpen(p: PtyOpenParams): Promise<void> {
  const invoke = await invoker();
  let program = p.program;
  let args = p.args ?? [];
  let cwd = p.cwd ?? null;
  // AIの守り：「AI を部屋で動かす」がオンなら、Claude Code・Codex は AI 専用の部屋で起動する。
  // 部屋の守りを確かめられないときは roomPrepare が断る（PC の上で黙って起動し直さない）。
  const isWindows = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);
  if (shouldUseRoom({ enabled: loadRoomEnabled(), isWindows, program, cwd })) {
    if (!cwd || !cwd.trim()) {
      throw new Error("AI を部屋で動かす設定がオンですが、作業フォルダが決まっていません。フォルダを開いてからもう一度起動してください");
    }
    const spec = await roomPrepare(cwd, program, args);
    program = spec.program;
    args = spec.args;
    cwd = null;
  }
  await invoke("pty_open", {
    id: p.id,
    program,
    args,
    cwd,
    cols: p.cols,
    rows: p.rows,
  });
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

export async function ptyKill(id: string): Promise<void> {
  try {
    const invoke = await invoker();
    await invoke("pty_kill", { id });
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
