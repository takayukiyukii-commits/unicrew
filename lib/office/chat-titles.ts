/**
 * 本人が一覧の行（メインの会話・担当の AI）に付けるチャット名。
 * - 会話ごとの設定の置き場（chatPreferenceHead）に { 行の番号: 名前 } で持つ。会話（Office）には書かない。
 *   会話のオブジェクトを差し替えると、作業中の AI の待ち合わせ（runner）が「会話が変わった」と読んで止まるため
 * - 会話を消すと、会話ごとの設定と一緒に消える（clearRecords・list-delete）
 * - 一覧と見出しに出すだけ。AI には渡さず、宛先・名簿・仕事名・記録には使わない。自動では書き換えない
 */
import { chatPreferenceHead, preferencesChanged } from "../project-preferences";
import { validTitle } from "./thread-title";

export const chatTitlesKey = (officeId: string) => chatPreferenceHead(officeId) + "titles";

/** 保存の文字そのもの（比べて、ほかの窓の変更を上書きしないため）。読めない環境は undefined */
export function readChatTitles(officeId: string): string | null | undefined {
  try {
    return localStorage.getItem(chatTitlesKey(officeId));
  } catch {
    return undefined;
  }
}

function parse(raw: string | null | undefined): Record<string, string> | null {
  if (raw === null) return {};
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return null;
  }
}

/** 行の名前。無い・使えない値は null（自動の名前を出す） */
export function chatTitle(raw: string | null | undefined, staffId: string | null | undefined): string | null {
  const value = staffId ? parse(raw)?.[staffId] : undefined;
  return typeof value === "string" ? validTitle(value) : null;
}

/**
 * 名前を付ける・外す（空の文字で外す）。開いた時の保存の文字（previous）と今が違えば、ほかの窓の変更を上書きしない。
 * 読めない保存（別の版が書いた形など）も上書きしない。
 */
export function saveChatTitle(officeId: string, staffId: string, title: string, previous: string | null | undefined):
  "saved" | "conflict" | "invalid" | "failed" {
  const name = title === "" ? "" : validTitle(title);
  const before = parse(previous);
  if (name === null || !staffId || previous === undefined || !before) return "invalid";
  const next = { ...before };
  if (name) next[staffId] = name; else delete next[staffId];
  const key = chatTitlesKey(officeId);
  try {
    if (localStorage.getItem(key) !== previous) return "conflict";
    if (Object.keys(next).length) localStorage.setItem(key, JSON.stringify(next));
    else localStorage.removeItem(key);
  } catch {
    return "failed";
  }
  window.dispatchEvent(new Event(preferencesChanged));
  return "saved";
}
