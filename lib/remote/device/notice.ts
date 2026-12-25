/**
 * 端末の側に出す案内の文（設計 8-1「障害のときの動き」）。日本語と英語。
 * 端末のページは UNICREW の本体の外（最終的には UNIHUB の側）に置くので、本体の文言の表（lib/messages）とは別に持つ。
 */
import type { CommandOutcome, Notice } from "./session";

export type Lang = "ja" | "en";
type Text = Record<Lang, string>;

export const NOTICE_TEXT: Record<Notice, Text> = {
  connecting: { ja: "つないでいます", en: "Connecting" },
  reconnecting: { ja: "つなぎ直しています", en: "Reconnecting" },
  pc_asleep: { ja: "PC の接続を待っています。接続が戻ると自動で再開します。", en: "Waiting for the PC. The conversation will resume when it reconnects." },
  account_check: { ja: "アカウントの確認が必要です。一覧に戻り、組織が許可した環境でサインインと本人確認を済ませてください。", en: "Return to the list and verify your account from a device and location allowed by your organization." },
  busy: { ja: "この PC につなげる数がいっぱいです。少し待ってつなぎ直します。", en: "This PC has too many connections right now. Trying again shortly." },
  share_off: { ja: "この会話は、いま共有されていません。PC で共有を始めると出ます。", en: "This conversation is not shared right now. Start sharing on your PC to see it." },
  share_changed: { ja: "共有が終了または変更されました。PC の共有を確認し、一覧から会話を開き直してください。", en: "Sharing stopped or changed. Check sharing on the PC and reopen the conversation from the list." },
  history_lost: { ja: "途中が欠けたので、会話を読み直しています。", en: "Part of the conversation was missed. Reading it again." },
  revoked: { ja: "この端末の接続は取り消されました。もう一度つなぐには、PC で改めて許可してください。", en: "This device was disconnected. Approve it again on your PC to reconnect." },
  choose_devices: { ja: "使う PC を選び直す必要があります。PC の登録は消えていません。", en: "You need to choose which PCs to use. Your PCs are still registered." },
  ticket: { ja: "PC の接続とこの端末の許可を確認して、会話を開き直してください。PC に申請がない場合はもう一度申請してください。", en: "Check the PC connection and device approval, then reopen the conversation. If the request is missing, submit it again." },
  version: { ja: "PC とこのページの版が合いません。PC の UNICREW とこのページを新しくしてください。", en: "Your PC and this page are on different versions. Update UNICREW on your PC and reload this page." },
};

/** 自動ではつなぎ直さない知らせ（「もう一度試す」を出す） */
export const NEEDS_RETRY: readonly Notice[] = ["revoked", "choose_devices", "ticket", "version", "share_changed", "account_check"];

const COMMAND_TEXT = {
  done: { ja: "", en: "" },
  duplicate: { ja: "", en: "" },
  offline: { ja: "いまは遠くから操作できません。PC の作業は止まっていません。", en: "Remote control is unavailable right now. Work on your PC has not stopped." },
  failed: { ja: "PC が受け付けませんでした。画面が変わっていないか確かめて、もう一度試してください。", en: "Your PC did not accept that. Check that the screen is still the same and try again." },
  rejected: { ja: "PC が受け付けませんでした。画面が変わっていないか確かめて、もう一度試してください。", en: "Your PC did not accept that. Check that the screen is still the same and try again." },
  unknown: { ja: "届いたかどうかが分かりません。PC の画面で確かめてください。", en: "It is unclear whether that arrived. Check on your PC." },
  none: { ja: "届いていません。もう一度送ってください。", en: "That did not arrive. Please send it again." },
  revoked: { ja: "この端末の接続は取り消されました。", en: "This device was disconnected." },
  not_connected: { ja: "つながっていないので、送っていません。つながってから、もう一度試してください。", en: "Not connected, so nothing was sent. Try again once connected." },
  view_only: { ja: "この端末は見るだけです。操作は PC でしてください。", en: "This device can only view. Use your PC to act." },
  not_bound: { ja: "この会話は、いま共有されていません。", en: "This conversation is not shared right now." },
  too_big: { ja: "長すぎて送れません。短くして、もう一度送ってください。", en: "That is too long to send. Shorten it and try again." },
  other: { ja: "送れませんでした。もう一度試してください。", en: "That could not be sent. Please try again." },
} satisfies Record<string, Text>;

/** 命令の結果を、利用者に出す文にする（うまくいったときは空の文） */
export function commandText(o: CommandOutcome, lang: Lang): string {
  if (o.ok) return (o.state in COMMAND_TEXT ? COMMAND_TEXT[o.state as keyof typeof COMMAND_TEXT] : COMMAND_TEXT.other)[lang];
  if (o.why === "read_only") return COMMAND_TEXT.view_only[lang];
  return (o.why in COMMAND_TEXT ? COMMAND_TEXT[o.why as keyof typeof COMMAND_TEXT] : COMMAND_TEXT.other)[lang];
}
