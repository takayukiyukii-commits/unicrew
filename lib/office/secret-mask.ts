// 自動で通した操作の記録・知らせ・許可の札から、道具の引数に入った鍵を保存に残さないための部品。
// 判定は作業の記録（workLabel）と同じ shareable を使う。伏せた行には、通した道具の名前だけを残す。
import type { Locale } from "../i18n";
import { officeT } from "./i18n";
import { shareable } from "./shareable";

/** 道具の名前として残してよい形（ACP では引数を含む題名が来ることがあるので、短い識別子だけ） */
const SAFE_TOOL = /^[\w.:-]{1,64}$/;

/** 「入力の内容を伏せた作業（道具の名前）」。名前そのものが鍵らしいときは名前も出さない */
export function privateToolLabel(toolName: string, locale: Locale): string {
  const label = officeT("work.privateTool", locale);
  return SAFE_TOOL.test(toolName) && shareable(toolName) ? `${label}（${toolName}）` : label;
}

/** 保存する道具の名前。名前に鍵らしい文字があれば空にする（ACP では引数を含む題が名前として来る） */
export function maskStoredToolName(toolName: string): string {
  return shareable(toolName) ? toolName : "";
}

/** 道具の引数そのもの（JSON）に鍵らしい文字があるか */
export function argumentsPrivate(toolName: string, input: unknown): boolean {
  try {
    return !shareable(JSON.stringify([toolName, input ?? null]));
  } catch {
    return true;
  }
}

/** 自動で通した記録に残す文。説明の文か引数に鍵らしい文字があれば伏せる。 */
export function autoLogText(text: string, toolName: string, locale: Locale, opts: { input?: unknown; hidden?: boolean } = {}): string {
  const open = !opts.hidden && shareable(text) && (opts.input === undefined || !argumentsPrivate(toolName, opts.input));
  return open ? text : privateToolLabel(toolName, locale);
}

/** 保存済みの自動の記録の本文。鍵らしい文字があれば空にする（画面は「入力の内容を伏せた作業」と出す） */
export function maskStoredAutoText(text: string): string {
  return !text.trim() || shareable(text) ? text : "";
}

/** 「〇〇 の操作を自動で許可しました：…」の知らせ（ja・en と、0.7.1〜0.9.3 の ja）。名前と本文を取り出す形 */
const noticeForms = ([
  ["ja", officeT("engine.autoAllowed", "ja", { name: "{name}", text: "{text}" })],
  ["en", officeT("engine.autoAllowed", "en", { name: "{name}", text: "{text}" })],
  ["ja", "{name}さんの操作を自動で許可しました：{text}"],
] as const).map(([locale, template]) => {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const [pre, rest = ""] = template.split("{name}");
  const [mid, post = ""] = rest.split("{text}");
  return { locale, template, re: new RegExp(`^${esc(pre)}([\\s\\S]*?)${esc(mid)}([\\s\\S]*)${esc(post)}$`) };
});

/** 保存済みの知らせ。本文（text）と、前の版から読み直したときに作る表示用の文（display）の両方を伏せる */
export function maskStoredNotice<T extends { text: string; display?: unknown }>(notice: T): T {
  const text = maskAutoNotice(notice.text);
  const display = typeof notice.display === "string" ? maskAutoNotice(notice.display) : notice.display;
  return text === notice.text && display === notice.display ? notice : { ...notice, text, ...(display === undefined ? {} : { display }) };
}

/** 保存済みの「自動で許可しました」の知らせのうち、本文に鍵らしい文字があるものだけ本文を伏せる。ほかの知らせは変えない */
export function maskAutoNotice(text: string): string {
  if (!text.trim() || shareable(text)) return text;
  for (const { locale, template, re } of noticeForms) {
    const m = re.exec(text);
    if (m) return template.replace("{name}", () => m[1]).replace("{text}", () => officeT("work.privateTool", locale));
  }
  return text;
}
