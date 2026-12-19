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
};

/** 会話を PC の外へ送ってよいかを聞く求め（src-tauri/src/providers/opencode.rs）。自動で進める設定でも、本人が答える。 */
export const asksToLeave = (toolName: string) => toolName === "OPENCODE_ONLINE";
export const leaveText = (locale: Locale) => officeT("engine.opencodeLeave", locale);

/** 知らない印や、ふつうの文なら null。起動や送信の失敗では、印の前に「session error: 」が付いて届く。 */
export function markText(code: string, locale: Locale): string | null {
  const mark = code.replace(/^session error: /, "");
  return Object.hasOwn(MARKS, mark) ? officeT(MARKS[mark], locale) : null;
}
