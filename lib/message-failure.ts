import type { Message } from "./types";

/**
 * 印（Message.failed）が無かった版の会話を、文頭の決まり文句で見分ける。
 * 新しい会話は印で見分けるので、ここに文を足さない。
 */
const OLD_FAILURE_HEADS = ["**エラー**", "**起動エラー", "**利用上限", "**Error**", "**Startup error", "**Usage limit"];

export function looksLikeFailure(text: string | null | undefined): boolean {
  const head = text?.trim() ?? "";
  return OLD_FAILURE_HEADS.some((mark) => head.startsWith(mark));
}

/** AI の返事が失敗だったか。画面の言語には頼らない。 */
export function isFailedMessage(message: Pick<Message, "failed" | "content">): boolean {
  return message.failed === true || looksLikeFailure(message.content);
}
