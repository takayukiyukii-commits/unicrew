import { findHiddenChars } from "../hidden-chars";
import { commandInput } from "./composer-command";
import { isExtraModel, isModelChoice, type ChatModel, type ModelChoice, type ModelProvider } from "./model-options";

// T3 Code 64fe9a63 packages/shared/src/promptLinks.ts の sanitizeLinkedPrompt と
// shortFormRepositoryUrl を移植。Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
// 外部のサイトやOSを経由しない。本文の長さはUNICREWの主会話・直接依頼の上限に合わせる。
export const promptPrefix = "unicrew://prompt/v1#";
export const promptLimit = 4000;
/** 入力欄に入る字数。AIを替えたときの引用（最大64,000バイト）が入っている間は、その後ろにも書けるようにする。 */
export const draftLimit = (current: number) => current > promptLimit ? 64_000 + promptLimit : promptLimit;
/** 上限で切る。2つで1文字になる字（「𠮷」や絵文字）の途中では切らない。 */
export const cutDraft = (text: string, limit: number) =>
  text.slice(0, text.length > limit && /[\uD800-\uDBFF]/.test(text[limit - 1]) ? limit - 1 : limit);
export const linkLimit = 52000;
const owner = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const name = /^[A-Za-z0-9._-]{1,100}$/;
const unsafeFormatting = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u2060-\u206F\u3164\uFE00-\uFE0D\uFFA0\uFFF0-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/u;

export type PromptContext = { repo: string; provider: ModelProvider; model: ChatModel };
export type SharedPrompt = { text: string; context?: PromptContext };
export type PromptIssue = "empty" | "long" | "invisible" | "command" | "invalid";

export function promptIssue(text: string): PromptIssue | null {
  if (text.length > promptLimit) return "long";
  if (!text.trim()) return "empty";
  // 見えない指示を黙って消した文も、元の指示として送らない。
  if (unsafeFormatting.test(text) || findHiddenChars(text).length || /[\uD800-\uDFFF]/u.test(text)) return "invisible";
  if (commandInput(text) || /^unicrew:\/\//i.test(text.trimStart())) return "command";
  return null;
}

export function promptRepository(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 140) return false;
  const parts = value.split("/");
  return parts.length === 2 && owner.test(parts[0]) && name.test(parts[1]) && !/^\.+$/.test(parts[1]);
}

export function promptModel(provider: string | undefined, choice: ModelChoice | null) {
  if ((provider !== "claude" && provider !== "codex") || !isModelChoice(choice, provider) || isExtraModel(choice.model)) return null;
  return { provider, model: choice.model } as const;
}

function validContext(value: unknown): value is PromptContext {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { repo, provider, model } = value as PromptContext;
  return promptRepository(repo) && !!promptModel(provider, { model });
}

// 配列の順序を固定し、画面の識別子・作業パス・履歴・モデルの詳細や添付を入れない。
export function promptLink(text: string, context?: PromptContext) {
  if (promptIssue(text) || (context !== undefined && !validContext(context))) return null;
  const parts = context ? [text, context.repo, context.provider, context.model] : [text];
  const link = promptPrefix + encodeURIComponent(JSON.stringify(parts));
  return link.length <= linkLimit ? link : null;
}

export function parsePromptLink(source: string): SharedPrompt | null {
  if (source.length > linkLimit) return null;
  const raw = source.trim();
  if (!raw.startsWith(promptPrefix) || raw.length > linkLimit) return null;
  try {
    const data: unknown = JSON.parse(decodeURIComponent(raw.slice(promptPrefix.length)));
    if (!Array.isArray(data) || (data.length !== 1 && data.length !== 4) || !data.every((item) => typeof item === "string")) return null;
    const [text, repo, provider, model] = data;
    const context = data.length === 4 ? { repo, provider, model } : undefined;
    // 未知の項目・別形式・不完全なエンコードを解釈しない。
    if (context && !validContext(context)) return null;
    if (promptLink(text, context) !== raw) return null;
    return { text, ...(context ? { context } : {}) };
  } catch {
    return null;
  }
}

export function appendPrompt(original: string, shared: SharedPrompt) {
  const combined = original ? original + (original.endsWith("\n") ? "" : "\n") + shared.text : shared.text;
  return promptIssue(combined) ? null : combined;
}
