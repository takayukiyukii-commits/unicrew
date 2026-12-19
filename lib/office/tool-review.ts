// 通常の確認は1回だけ。作業場所の一覧と状態だけは、本人が同じ表示をもう一度見せることを選べる。
import type { Locale } from "../i18n";
import type { Office, Staff, OfficeRun } from "./types";
import type { AppSettings } from "../types";
import type { ConversationCall } from "./conversation-tools";

export type ToolReview = {
  scope?: import("./same-review").ReviewScope;
  entry?: import("./private-entry").PrivateEntry;
  rate?: (rating: import("../feedback").FeedbackRating) => void;
  files?: readonly import("./attachments").Attachment[];
  choose?: (file: File | null) => void;
  action: string; provider: Staff["provider"]; detail: string;
  purpose: "share" | "change" | "send" | "run" | "remove" | "pick" | "private";
  /** 信頼できる画面側が決めた見出し。AI の文は detail の枠内だけに表示する。 */
  title: string; current: () => boolean; expires: number;
};
export type ReviewTool = (request: ToolReview) => Promise<boolean>;
export type ToolResult = [boolean, string];
export type AttendedTool = {
  office: Office; staff: Staff; locale: Locale; call: ConversationCall;
  current: () => boolean; getRun: () => OfficeRun | null; settings: () => AppSettings;
  review: (purpose: ToolReview["purpose"], title: string, detail: string, options?: Pick<ToolReview, "files" | "choose" | "rate" | "entry">) => Promise<boolean>;
};
export const refused = (): ToolResult => [false, "Request expired, unavailable or declined. Do not retry or bypass the user's decision."];
export const invalid = (): ToolResult => [false, "Check the arguments, current conversation and enabled tools. No change was made."];
export const fitsAnswer = (text: string) => !text.includes("\0") && new TextEncoder().encode(text).length <= 16000;
export const dataAnswer = (data: object): ToolResult => {
  const text = JSON.stringify(data);
  return fitsAnswer(text) ? [true, text] : [false, "Result too large. Ask for a smaller range."];
};

/** AI が目にする値だけを表示する。確認後にも対象を照合する。 */
export async function shareData(tool: AttendedTool, title: string, data: object): Promise<ToolResult> {
  const result = dataAnswer(data);
  if (!result[0]) return result;
  return tool.current() && await tool.review("share", title, JSON.stringify(data, null, 2)) && tool.current() ? result : refused();
}
