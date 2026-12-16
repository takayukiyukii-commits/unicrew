// MCP の道具が返した画面の、会話に残す札と Rust とのやりとり（追補636）。
import { invoke } from "@tauri-apps/api/core";
import type { Locale } from "../i18n";
import { squeeze } from "../office/ask-text";
import type { AppSettings } from "../types";
import { cleanResult, type AppResult } from "./host";

/** 会話に残すのはこれだけ。画面の中身は Rust が別のファイルに持つ。other＝分けた元の会話で作られた画面。workspace＝作ったときの作業フォルダ（決めていなければ空）。 */
export interface AppRef { id: string; server: string; tool: string; other?: true; workspace?: string }
export interface AppScreen {
  html: string; connect: string[]; resource: string[]; border: boolean;
  tools: { name: string; readOnly: boolean }[]; input: Record<string, unknown>; result: AppResult;
}
const dict = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const name = (x: unknown): x is string => typeof x === "string" && !!x.trim() && x.length <= 256;
const texts = (x: unknown) => Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : [];

export function readCard(raw: unknown): AppRef | null {
  if (!dict(raw) || typeof raw.id !== "string" || !/^[0-9a-f]{32}$/.test(raw.id) || !name(raw.server) || !name(raw.tool)) return null;
  return { id: raw.id, server: raw.server, tool: raw.tool, ...(raw.other === true ? { other: true as const } : {}),
    ...(typeof raw.workspace === "string" ? { workspace: raw.workspace } : {}) };
}

/** 相手の決めた名前や文を見せるとき、並びを変える字・見えない字を、そうと分かる形にする。 */
export function visible(text: string): string {
  // 残すのは改行・タブ・ふつうの空白・全角の空白と、絵文字の直後の FE0F（絵の形を選ぶだけ）。
  // 後読み (?<!…) は使わない。古い Mac では、この書き方が1つあるだけで画面が動かなくなる。
  return text.replace(/(\p{Extended_Pictographic}\uFE0F)|\uFE0F|(?![\n\t \u3000\uFE0F])[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu,
    (c, emoji) => emoji ?? "\\u{" + c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0") + "}");
}
/** 文の中に入れる相手の名前。かぎや句点を混ぜて、UNICREW の説明の続きに見せられないようにする。 */
export function label(name: string): string {
  const text = visible(name).replace(/[「」『』“”‘’"'`。．！？]/g, "_").replace(/\s+/g, " ");
  const all = Array.from(text);
  return all.length > 80 ? all.slice(0, 60).join("") + "…" + all.slice(-15).join("") : text;
}
/** 確認に出す文。長い空白や空行で、後ろの中身を枠の外へ追い出せないようにする。 */
export const shown = (text: string, locale: Locale) => squeeze(visible(text), locale);
/** 札の行に残す1行の文。 */
export const cardText = (app: AppRef) => label(app.server) + " · " + label(app.tool);

/** Mac と Linux では、箱の外へ出られないことを確かめられていないので出さない（2026-12-15）。 */
export const appsAvailable = () => typeof navigator !== "undefined" && navigator.userAgent?.includes("Windows") === true;
export function appsOn(settings: Pick<AppSettings, "mcpApps" | "claudeConnection">, provider: string): boolean {
  return provider === "claude" && settings.claudeConnection !== "cli" && settings.mcpApps !== false && appsAvailable();
}

export async function openScreen(id: string): Promise<AppScreen> {
  const raw = await invoke<unknown>("mcp_app_open", { id });
  if (!dict(raw) || typeof raw.html !== "string" || !dict(raw.input)) throw new Error("MCP_APP_BROKEN");
  return { html: raw.html, connect: texts(raw.connect), resource: texts(raw.resource), border: raw.border !== false,
    tools: (Array.isArray(raw.tools) ? raw.tools : []).filter(dict).filter((x) => name(x.name)).map((x) => ({ name: x.name as string, readOnly: x.readOnly === true })),
    input: raw.input, result: cleanResult(raw.result) };
}
export async function callScreen(sessionId: string, id: string, callId: string, tool: string, args: Record<string, unknown>,
  confirmed: { readOnly: boolean; asked: boolean }): Promise<AppResult> {
  return cleanResult(await invoke<unknown>("mcp_app_call", { sessionId, id, callId, tool, arguments: args, ...confirmed }));
}
export async function cancelScreen(sessionId: string, callId: string): Promise<void> {
  await invoke("mcp_app_cancel", { sessionId, callId }).catch(() => undefined);
}
export async function forgetScreens(ids: string[]): Promise<void> {
  if (ids.length) await invoke("mcp_app_forget", { ids }).catch((e) => console.warn("画面の保存を消せませんでした", e));
}

const CODES = ["session", "off", "starting", "confirm", "changed", "owner", "server", "tool", "unsupported", "busy", "folder", "cancelled", "timeout", "unknown", "denied", "held", "too_large", "missing"] as const;
export type ScreenError = (typeof CODES)[number] | "failed";
export function screenError(error: unknown): ScreenError {
  const text = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  return CODES.find((c) => c === text) ?? "failed";
}
