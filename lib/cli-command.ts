// 端末で使う `unicrew` コマンド（追補635）。T3 Code 64fe9a63 の「t3 command」（設定の About）を参照。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { isTauri } from "./tauri";

export type CliStatus = {
  supported: boolean;
  installed: boolean;
  launcher: string;
  shadowedBy: string | null;
  stale: boolean;
  /** 端末の unicrew が開く UNICREW の場所。 */
  target: string;
  /** その場所に UNICREW があるか。 */
  targetFound: boolean;
  /** 入れる・外すが途中で止まり、UNICREW が置いた物が残っている（「外す」で片付けられる）。 */
  leftover: boolean;
};

const UNSUPPORTED: CliStatus = {
  supported: false, installed: false, launcher: "", shadowedBy: null, stale: false, target: "", targetFound: false, leftover: false,
};

export async function cliStatus(): Promise<CliStatus> {
  // ブラウザで開いた見本では使えない（「確認しています」のまま待たせない）。
  if (!isTauri()) return UNSUPPORTED;
  const { invoke } = await import("@tauri-apps/api/core");
  return await invoke<CliStatus>("cli_command_status");
}

/** 入れる／外す。失敗は理由の短い符号（foreign・semicolon・read・unsupported など）で投げる。
 *  写しの失敗は「write: 」、途中まで外したときは「partial: 」で始まる説明つきの文で投げる（符号は「:」の前。詳しくは記録ファイルに残る）。 */
export async function setCliCommand(on: boolean): Promise<CliStatus> {
  const { invoke } = await import("@tauri-apps/api/core");
  return await invoke<CliStatus>("cli_command_set", { on });
}

/** 起動のときの写し直しが終わったなどで状態が変わったら知らせる（設定を開いたままでも表示を合わせ直すため）。 */
export async function listenCliStatus(onChange: () => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return await listen("cli:status-changed", () => onChange());
}

/** 端末から頼まれたフォルダ。ok=false は開けない場所（ドライブの直下・ネットワークの場所・リンクのフォルダなど）。 */
export type OpenRequest = { folder: string; ok: boolean };

/**
 * 端末から頼まれたフォルダを受け取る。アプリ側は頼まれた分を預かっておき、知らせだけを送る。
 * 画面は先に受け口を作ってから、預けた分を取り出す（受け口ができる前に届いた分も落とさず、同じ依頼を2回扱わない）。
 */
export async function listenOpenFolder(onRequest: (request: OpenRequest) => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const { invoke } = await import("@tauri-apps/api/core");
  const take = async () => {
    const got = await invoke<OpenRequest | null>("cli_take_open_folder").catch(() => null);
    if (got && typeof got.folder === "string" && got.folder) onRequest({ folder: got.folder, ok: got.ok === true });
  };
  const stop = await getCurrentWebviewWindow().listen("cli:open-folder", () => { void take(); });
  await take();
  return stop;
}
