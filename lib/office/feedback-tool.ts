import { getVersion } from "@tauri-apps/api/app";
import { RATING_OPTIONS, type FeedbackRating } from "../feedback";
import { t } from "../i18n";
import { invalid, refused, type ToolResult } from "./tool-review";
import type { Office } from "./types";
import { only, sameMembers, shareable, type WorkspaceTool } from "./workspace-scope";

// 既存のアンケートと違い、AIが提案した障害報告では宛先を差し替えない。
const destination = "https://drop.uni-core.jp/api/unicrew-feedback";

export function reportText(args: Record<string, unknown>, failure?: { name: string; at: number }) {
  if (!only(args, ["summary", "details", "includeFailure"]) || !shareable(args.summary, 150) ||
      /[\r\n]/.test(args.summary) || (args.details !== undefined && !shareable(args.details, 1400)) ||
      (args.includeFailure !== undefined && typeof args.includeFailure !== "boolean")) return;
  const content = [args.summary, args.details].filter(Boolean).join("\n");
  // ファイル名、メール、URL、引用したソースを報告に入れない。送信の最終判断は必ず人が行う。
  if (/(?:[\w.+-]+@[\w.-]+|:\/\/|www\.|[\\/]|[\x60<>]|[A-Za-z0-9_=-]{40})/.test(content)) return;
  let suffix = "";
  if (args.includeFailure) {
    if (!failure || !/^[a-z_]{2,48}$/.test(failure.name) || !Number.isSafeInteger(failure.at) ||
        failure.at < 1 || failure.at > Date.now()) return;
    suffix = "\n\nUnsuccessful tool: " + failure.name + "\nUTC: " + new Date(failure.at).toISOString();
  }
  return "[UNICREW]\n" + content + suffix;
}

export async function feedbackAction(tool: WorkspaceTool, members: Office[]): Promise<ToolResult> {
  const allowed = () => tool.settings().feedbackTools === true && sameMembers(tool, members);
  if (!allowed() || tool.scope.reportTried) return refused();
  const failure = tool.scope.lastFailure;
  const improvement = reportText(tool.call.arguments, failure);
  if (!improvement) return invalid();
  const version = await getVersion();
  if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version)) return invalid();
  const data = { improvement, app_version: version };
  let rating: FeedbackRating | undefined;
  if (!allowed() || !await tool.review("send", t("toolReview.feedback", undefined, tool.locale),
      JSON.stringify({ destination, ...data }, null, 2), { rate: (value) => { rating = value; } }) ||
      !rating || !RATING_OPTIONS.some((opt) => opt.id === rating) || !allowed() || tool.scope.reportTried ||
      (tool.call.arguments.includeFailure && failure !== tool.scope.lastFailure)) return refused();

  // 結果が分からない場合の重複投稿も防ぐため、同じ依頼の送信は一度に限る。
  tool.scope.reportTried = true;
  try {
    const response = await fetch(destination, {
      method: "POST", headers: { "Content-Type": "application/json" },
      credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", cache: "no-store",
      body: JSON.stringify({ ...data, rating }), signal: AbortSignal.timeout(10000),
    });
    if (response.ok && (await response.json())?.ok === true) return [true, "UNICREW received the report."];
  } catch {
    console.warn("不具合報告の受領を確認できませんでした。内容は記録しません。");
  }
  return [false, "Delivery could not be confirmed. Tell the user. Do not send again."];
}
