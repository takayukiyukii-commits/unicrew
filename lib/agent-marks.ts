import type { Locale } from "./i18n";
import { officeT, type OfficeKey } from "./office/i18n";

/** Rust から届く印と、画面に出す言葉。AI から届いた文はそのまま出さないので、Rust は印だけを送る。 */
const MARKS: Readonly<Record<string, OfficeKey>> = {
  MUSE_CONNECTION: "engine.museConnection",
  MUSE_REVIEW: "engine.museReview",
  PI_OLD: "engine.piOld",
  PI_GATE: "engine.piGate",
  PI_NO_MODEL: "engine.piNoModel",
  PI_ENDED: "engine.piEnded",
  PI_QUESTION: "engine.piQuestion",
  PI_LOGIN_FAILED: "engine.piLoginFailed",
  PI_LIMIT_FAILED: "engine.piLimitFailed",
  PI_CUT_FAILED: "engine.piCutFailed",
  PI_FAILED: "engine.piFailed",
  ACP_QUESTION: "engine.acpQuestion",
  ACP_LIMIT_FAILED: "engine.acpLimit",
  OPENCODE_ONLINE: "engine.opencodeOnline",
  OPENCODE_REMOTE: "engine.opencodeRemote",
  OPENCODE_UNSURE: "engine.opencodeUnsure",
};

/**
 * 会話を PC の外へ送ってよいかを聞く求め（src-tauri/src/providers/opencode.rs）。自動で進める設定でも、本人が答える。
 * 印は送り先の種類で分かれる＝ネットの無料の AI（ONLINE）／設定に書かれた別の PC（REMOTE）／設定から確かめられない（UNSURE）。
 */
const LEAVES = ["OPENCODE_ONLINE", "OPENCODE_REMOTE", "OPENCODE_UNSURE"];
export const asksToLeave = (toolName: string) => LEAVES.includes(toolName);
/** 送り先の種類に合う確認の文。REMOTE は、届いたホスト名を添える（読めなかったときは「別のパソコン」とだけ書く）。 */
export function leaveText(locale: Locale, toolName = "OPENCODE_ONLINE", input?: Record<string, unknown> | null): string {
  if (toolName === "OPENCODE_UNSURE") return officeT("engine.opencodeLeaveUnsure", locale);
  if (toolName !== "OPENCODE_REMOTE") return officeT("engine.opencodeLeave", locale);
  const host = typeof input?.host === "string" ? input.host.trim() : "";
  return host ? officeT("engine.opencodeLeaveRemote", locale, { host }) : officeT("engine.opencodeLeaveRemoteNoHost", locale);
}

/** 知らない印や、ふつうの文なら null。起動や送信の失敗では、印の前に「session error: 」が付いて届く。 */
export function markText(code: string, locale: Locale): string | null {
  const mark = code.replace(/^session error: /, "");
  return Object.hasOwn(MARKS, mark) ? officeT(MARKS[mark], locale) : null;
}
