import { t } from "../i18n";
import { currentLockedPdf } from "../private-document";
import { addPrivateEntry } from "../tauri";
import { invalid, refused, type ToolResult } from "./tool-review";
import type { Office } from "./types";
import { only, sameMembers, type WorkspaceTool } from "./workspace-scope";

export type PrivateDestination = "pdf" | "anthropic_api" | "openai_api";
export type PrivateEntry = { destination: PrivateDestination; deliver: (value: string) => Promise<boolean> };

// 入力値は画面から直接目的の処理へ渡す。AI の呼び出しにも結果にも値を入れない。
export async function requestPrivateEntry(tool: WorkspaceTool, members: Office[]): Promise<ToolResult> {
  const args = tool.call.arguments;
  if (!only(args, ["purpose"])) return invalid();
  const dest = args.purpose;
  if (dest !== "pdf" && dest !== "anthropic_api" && dest !== "openai_api") return invalid();
  const active = () => tool.settings().privateTools === true && sameMembers(tool, members) &&
    (dest !== "anthropic_api" || tool.settings().authMode !== "apikey");
  if (!active() || tool.scope.privateAsked) return refused();
  const pdf = dest === "pdf" ? currentLockedPdf() : undefined;
  if (dest === "pdf" && !pdf) return [false, "The user must open one locked PDF in the current window first. Never ask for a password in chat."];
  let used = false, delivered = false, closed = false;
  const entry: PrivateEntry = { destination: dest, deliver: async (value) => {
    if (closed || used || !active() || !value || /[\r\n\0]/.test(value) || value.length > 512) return false;
    used = true;
    if (dest === "pdf") {
      if (!pdf || currentLockedPdf() !== pdf) return false;
      pdf(value);
      delivered = true;
    } else {
      delivered = await addPrivateEntry(dest, value);
    }
    return delivered;
  }};
  tool.scope.privateAsked = true;
  const label = (name: string) => t("toolReview.private." + name, undefined, tool.locale);
  try {
    const ok = await tool.review("private", label(dest), label(dest === "pdf" ? "local" : "key"), { entry });
    return ok && delivered
      ? [true, dest === "pdf" ? "The viewer received the input. Only the user can check the document." :
        "Saved in the system key store. Settings and billing mode are unchanged. Do not use without separate approval."]
      : refused();
  } finally { closed = true; }
}
