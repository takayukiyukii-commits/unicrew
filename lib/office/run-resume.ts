/**
 * 「この仕事に入る」：RUNner が画面なしで進めている仕事に、人が途中から入るための部品。
 *
 * RUNner の受け取り役は、AI の出力を「作業フォルダ/<ゴールの番号8桁>/.run-runner.log」に書き足している。
 * そこから AI の会話の番号を読み、同じ作業フォルダで、同じ会話の続きをターミナルに開く
 * （Claude Code＝`claude --resume <番号>`／Codex＝`codex resume <番号>`）。
 * 人が手で仕上げたあと、RUNner の次の依頼も同じ会話の続きから動く（RUNner は会話の番号を覚えている）。
 *
 * 🚨 開くときはシェルに文字を打ち込むので、記録から読んだ値をそのまま使わない。
 *    記録は AI の出力そのもの＝AI が書いた文字が混ざる。会話の番号は決まった形（UUID）だけ、
 *    フォルダ名はゴールの番号8桁（16進）だけを通す。それ以外は「入れない」にする。
 */

import { doneHowtoArgs } from "./run-done";

export type ResumeAgent = "claude" | "codex";

export interface RunSession {
  agent: ResumeAgent;
  id: string;
}

/** 末尾に会話の番号が無いとき、さかのぼって読む上限（Codex は番号が最初の方にしか出ない）。
 *  🚨 Rust の file_tail が1回に返す上限（src-tauri/src/lib.rs の FILE_TAIL_MAX）と同じにする */
export const RUN_ENTER_MAX_BYTES = 4 * 1024 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GOAL_KEY = /^[0-9a-f]{8}$/i;

export function isSessionId(v: unknown): v is string {
  return typeof v === "string" && UUID.test(v);
}

export function isGoalKey(v: unknown): v is string {
  return typeof v === "string" && GOAL_KEY.test(v);
}

/**
 * 記録（全部でも末尾だけでもよい）から、いちばん新しい会話の番号を読む。読めなければ null。
 * - Claude Code（stream-json）：各行に `session_id` がある
 * - Codex（exec --json）：`{"type":"thread.started","thread_id":…}` の行だけにある（続きから動かしたときも出る）
 * 行の途中から始まる末尾・JSON でない行（エラー文など）は読み飛ばす。
 * 🚨 依頼の始まり（run.started）で読み直す＝いちばん新しい依頼の会話だけを返す。
 *    新しい依頼が続きから開けない AI（番号が出ない）だったとき、前の依頼の別の会話を開かない（監査 2026-12-03）
 */
export function sessionFromRunLog(text: string): RunSession | null {
  let found: RunSession | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line[0] !== "{") continue;
    let o: Record<string, unknown> | null = null;
    try {
      const v: unknown = JSON.parse(line);
      o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
      continue;
    }
    if (!o) continue;
    if (o.type === "run.started") found = null;
    else if (o.type === "thread.started" && isSessionId(o.thread_id)) found = { agent: "codex", id: o.thread_id };
    else if (isSessionId(o.session_id)) found = { agent: "claude", id: o.session_id };
  }
  return found;
}

/**
 * ターミナルで続きを開くコマンド。形の合わない番号には作らない（null）。
 * howto＝終わったら RUNner に終了を書き込むための指示を渡す（作業フォルダに doneHowto を置いてから使う・run-done.ts）
 */
export function resumeCommand(s: RunSession, howto = false): string | null {
  if (!isSessionId(s.id)) return null;
  const extra = howto ? ` ${doneHowtoArgs(s.agent)}` : "";
  if (s.agent === "claude") return `claude --resume ${s.id}${extra}`;
  if (s.agent === "codex") return `codex resume ${s.id}${extra}`;
  return null;
}

/** ゴールの作業フォルダ（RUNner の作業フォルダ／ゴールの番号8桁）。番号の形が合わなければ null。 */
export function goalFolder(runDir: string, key: string): string | null {
  if (!isGoalKey(key) || !runDir.trim()) return null;
  return `${runDir.replace(/[\\/]+$/, "")}/${key}`;
}

/** 入れるか：AI が作業している最中は入れない（同じ会話を2か所で動かすと、記録が混ざる） */
export function canEnter(status: "working" | "waiting" | "done"): boolean {
  return status !== "working";
}

// ── ターミナルに「このフォルダで、このコマンドを開いて」と頼む口（オフィス → ターミナル・画面の切り替え）

export interface ResumePaneRequest {
  cwd: string;
  command: string;
  /** ペインの見出しに使う一言（ゴールの番号など） */
  label: string;
}

/** ペインを開く受け取り手は、開けたら true（満杯で開けなかったら false）。画面を切り替えるだけの受け取り手は何も返さない */
type Listener = (req: ResumePaneRequest) => boolean | void;
const listeners = new Set<Listener>();

export function onResumePane(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 開けたら true。受け取り手がいない（ターミナルの画面がまだ用意できていない）・満杯で開けなかったら false */
export function requestResumePane(req: ResumePaneRequest): boolean {
  let opened = false;
  for (const fn of [...listeners]) if (fn(req)) opened = true;
  return opened;
}
