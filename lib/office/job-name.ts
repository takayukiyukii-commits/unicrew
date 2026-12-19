/**
 * 取りまとめ役が依頼に付けた「仕事名」（例：コピーライティング）。
 * 画面で「コピーライティング担当」のように見せるためだけに使う。
 * 宛先・割り当て・配送・履歴・承認の照合には使わない（固定の宛先 ID と番号で照合する）。
 */
import { agentName } from "./agents";
import { validTitle } from "./thread-title";

export const MAX_JOB_NAME = 20;

// 制御文字・向きを変える文字・合図や宛名に紛れる括弧は除く。
const DROP = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff[\]［］{}<>＜＞|｜`]/g;

/** 仕事名として見せてよい形に整える。空・長すぎる物は先頭から切る。使えなければ undefined。 */
export function cleanJobName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let s = raw.replace(DROP, " ").replace(/\s+/g, " ").trim();
  // 「〜担当」まで書いてきても、表示で「担当」を足すので重ねない
  s = s.replace(/\s*担当$/u, "").replace(/\s+(?:role|job)$/iu, "").trim();
  const chars = Array.from(s);
  if (chars.length > MAX_JOB_NAME) s = chars.slice(0, MAX_JOB_NAME).join("").trim();
  return s ? s : undefined;
}

/** 依頼の合図の宛名欄（宛先ID|仕事名）を分ける。宛先 ID は encodeURIComponent で作るので | を含まない。 */
export function splitRecipient(raw: string): { to: string; job?: string } {
  const at = raw.search(/[|｜]/);
  if (at < 0) return { to: raw.trim() };
  const job = cleanJobName(raw.slice(at + 1));
  return { to: raw.slice(0, at).trim(), ...(job ? { job } : {}) };
}

/** 画面に出す仕事名。日本語は「〇〇担当」、英語は仕事名そのまま。 */
export function jobTitle(job: string, locale: string): string {
  return locale === "en" ? job : `${job}担当`;
}

/**
 * 一行で見せる名前。仕事名があれば「コピーライティング担当（Claude 2）」（英語は「Copywriting (Claude 2)」）、無ければ AI の名前だけ。
 * 取りまとめ役は Orchestrator(…) のまま（仕事名を付けない）。
 */
/** 本人が付けたチャット名。使えない値（古い保存・手で書き換えた保存）は無いものとして扱う */
export function chatTitle(s: import("./types").Staff | null | undefined): string | null {
  return s && typeof s.title === "string" ? validTitle(s.title) : null;
}

/** チャット名を付ける・外す（空なら外す）。ほかの項目と宛先の番号はそのまま */
export function withChatTitle<T extends import("./types").Staff>(s: T, title: string): T {
  const { title: _old, ...rest } = s;
  void _old;
  return (title ? { ...rest, title } : rest) as T;
}

export function staffDisplayName(office: import("./types").Office, run: { staff: Record<string, { job?: string } | undefined> } | null | undefined,
  s: import("./types").Staff | null | undefined, locale: string, unknown = "—"): string {
  const ai = agentName(office, s, unknown);
  const job = s && !s.lead ? cleanJobName(run?.staff[s.id]?.job) : undefined;
  if (!job) return ai;
  return locale === "en" ? `${jobTitle(job, locale)} (${ai})` : `${jobTitle(job, locale)}（${ai}）`;
}
