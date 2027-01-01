// T3 Code 64fe9a63 apps/server/src/mcp/toolkits/{message,thread,html} の通知と結果の区別を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import type { AppSettings } from "../types";
import type { Office, OfficeRun, Staff } from "./types";
import { agentStamp } from "./agents";
import { recentThread } from "./engine";
import { trimMoved } from "./older-rows";
import { htmlSample } from "./html-sample";

export interface ConversationCall {
  kind: "conversation_tool";
  session_id: string;
  request_id: string;
  expires_at?: number;
  action: string;
  arguments: Record<string, unknown>;
}
export type Publication = { form: "progress" | "json" } | ({ form: "app" } & import("../mcp-apps/screen").AppRef) | { form: "html"; html: string; height: number };
type Content = { text: string; publication: Publication };
type ToolPrefs = Pick<AppSettings,"conversationJson" | "conversationTools">;
export const SETTINGS_ACTIONS = ["settings_read", "settings_change", "environment_read", "environment_preferences_update", "theme_read", "theme_set"];
export const shapeExample = '{"result":"string","count":"integer","checks":["boolean"]}';
const plain = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const types = ["string","number","boolean","integer","null"];
function shapeField(shape: unknown, depth: number): boolean {
  if (depth > 6) return false;
  if (typeof shape === "string") return types.includes(shape);
  if (Array.isArray(shape)) return shape.length === 1 && shapeField(shape[0], depth + 1);
  return plain(shape) && Object.keys(shape).length > 0 && Object.entries(shape).every(([key, field]) =>
    /^[\p{L}_][\p{L}\p{M}\p{N}_.-]{0,47}$/u.test(key) && !["__proto__", "prototype", "constructor"].includes(key)
      && shapeField(field, depth + 1));
}

/** 例の値は受け取らず、項目名と型だけをこの機能を使う AI に伝える。 */
export function resultShape(raw: unknown): string | null {
  if (raw === undefined || raw === "") return "";
  if (typeof raw !== "string" || raw.length > 2048) return null;
  try {
    const shape: unknown = JSON.parse(raw);
    return plain(shape) && shapeField(shape, 0) ? JSON.stringify(shape) : null;
  } catch { return null; }
}
function fits(value: unknown, shape: unknown): boolean {
  if (typeof shape === "string") {
    if (shape === "integer") return Number.isSafeInteger(value);
    if (shape === "null") return value === null;
    if (shape === "number") return Number.isFinite(value);
    return typeof value === shape;
  }
  if (Array.isArray(shape)) return Array.isArray(value) && value.every((v) => fits(v, shape[0]));
  return plain(shape) && plain(value) && Object.keys(shape).length === Object.keys(value).length
    && Object.entries(shape).every(([key, spec]) => Object.hasOwn(value, key) && fits(value[key], spec));
}
function bounded(value: unknown, depth: number): boolean {
  if (depth > 40) return false;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((x) => bounded(x, depth + 1));
  return !plain(value) || Object.values(value).every((x) => bounded(x, depth + 1));
}
export function toolMode(settings: ToolPrefs, provider: string): string | null | undefined {
  return settings.conversationTools === true && (provider === "claude" || provider === "codex")
    ? resultShape(settings.conversationJson) : undefined;
}
/** 設定を変える道具（追補630）。会話の道具がオンで、本人が許したときだけ。 */
export function settingsToolsOn(settings: Pick<AppSettings, "conversationJson" | "conversationTools" | "settingsTools">, provider: string) {
  return settings.settingsTools === true && toolMode(settings, provider) != null;
}
export function toolGuide(mode: string | undefined, settingsTools = false) {
  if (mode === undefined) return "";
  return "\n\nUNICREW の会話の道具が使えます。途中経過は send_to_user。図は html_render を tool_search で調べて tool_call で表示できます。表示した内容は繰り返さず、元の仕事の完了や報告は前の決まりに従ってください。" +
    (mode ? "\n指定された JSON の結果は submit_output を探し、tool_call で返します。項目と型は次の通りです。配列の中は各要素の型です。\n" + mode : "") +
    (settingsTools ? "\n利用者に頼まれたときだけ、settings_read で今の値と選べる値を確かめてから、settings_change で UNICREW の外観と動作の設定を変えられます。配色の追加は theme_read と theme_set、端末の混み具合は environment_read で本人が確認できます。頼まれていない設定は変えないでください。" : "");
}

const valueText = (s: unknown, max: number): s is string =>
  typeof s === "string" && s.length <= max && !!s.trim() && !s.includes("\0");

export function readPublication(call: Pick<ConversationCall,"action" | "arguments">, mode: string): Content | null {
  const { action, arguments: args } = call;
  if (!plain(args)) return null;
  const keys = Object.keys(args);
  if (action === "send_to_user" && keys.length === 1 && valueText(args.message, 8000)) {
    return { text: args.message, publication: { form: "progress" } };
  }
  if (action === "submit_output" && keys.length === 1 && valueText(args.json, 64000)) {
    try {
      const parsed: unknown = JSON.parse(args.json);
      if (!plain(parsed) || !bounded(parsed, 0) || (mode && !fits(parsed, JSON.parse(mode)))) return null;
      // 数字の桁や記号を変えないよう、コピーに使う原文は保持する。
      return { text: args.json, publication: { form: "json" } };
    } catch { return null; }
  }
  if (action === "html_render" && keys.every((key) => ["html","title","height"].includes(key)) && valueText(args.html, 96000)) {
    const height = args.height === undefined ? 280 : args.height;
    const title = args.title === undefined ? "HTML" : args.title;
    if (!valueText(title, 120) || typeof height !== "number" || !Number.isInteger(height) || height < 80 || height > 1200) return null;
    if (!htmlSample(args.html)) return null;
    return { text: title, publication: { form: "html", html: args.html, height } };
  }
  return null;
}

// 途中経過と結果は会話本文の合図として読まない。AI の返事・確認待ち・報告先も書き換えない。
export function publish(run: OfficeRun, office: Office, staff: Staff, content: Content, at: number): OfficeRun | null {
  const app = content.publication.form === "app" ? content.publication : null;
  // 道具の画面は、次の道具の許可を待っている間にも届く（読み出しより許可の問い合わせが先に着くため）。
  const status = run.staff[staff.id]?.status;
  if (run.officeId !== office.id || !run.staff[staff.id]?.started || !(status === "working" || (app && status === "waiting"))) return null;
  // 履歴から流れた後や巻き戻した後でも、会話を消すときに保存も消せるよう番号を控える（Rust が残すのは新しい100件）。
  if (app) run = { ...run, screens: [...(run.screens ?? []), { id: app.id }].slice(-100) };
  const row = { id: "display." + crypto.randomUUID(), at, agent: agentStamp(office, staff), ...content };
  if (staff.lead) return { ...run, log: trimMoved(run.officeId, [...run.log, { ...row, kind:"lead" as const, staffId:staff.id }]) };
  const threads = run.threads ?? {};
  return { ...run, threads: { ...threads,
    [staff.id]: recentThread([...(threads[staff.id] ?? []), { ...row, role: "out" }]) } };
}
