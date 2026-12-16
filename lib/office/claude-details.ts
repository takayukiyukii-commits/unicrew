/** 画面の選択と起動直前の共通検査。src-tauri/src/claude_details.rs でも独立に照合する。 */
export type ClaudeDetails = { contextWindow?: "200k" | "1m"; thinking?: boolean };
export type PromptOptions = ClaudeDetails & { ultrathink?: true };
export type ClaudeControls = {
  windows: ("200k" | "1m")[];
  thinking: "fixed" | "toggle" | undefined;
  ultrathink: boolean;
};

const native = new Set(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"]);
// 追加モデルは接続先を含まない、本人がCLIに登録した公式の固定IDに限る。
const switchable = new Set(["custom:claude-opus-5", "custom:claude-sonnet-5", "custom:claude-haiku-4-5"]);
function hasWindow(id: string) {
  return native.has(id) || id === "custom:claude-opus-5" || id === "custom:claude-sonnet-5";
}

export function validClaudeDetails(id: unknown, value: PromptOptions & { effort?: unknown }) {
  if (typeof id !== "string") return false;
  const { contextWindow, thinking, ultrathink } = value;
  if (contextWindow !== undefined && (!hasWindow(id) || (contextWindow !== "1m" && contextWindow !== "200k"))) return false;
  if (thinking !== undefined && (typeof thinking !== "boolean" || !switchable.has(id))) return false;
  return ultrathink === undefined || (ultrathink === true && native.has(id) && value.effort === undefined);
}

export function claudeControls(id: string, version: string, raw: unknown): { details?: ClaudeControls } {
  if (!raw || typeof raw !== "object" || (!native.has(id) && !switchable.has(id))) return {};
  const [major, minor, patch] = version.split(".").map(Number);
  if (major !== 2 || !(minor > 1 || (minor === 1 && patch >= 346))) return {};
  const flags = raw as Record<string, unknown>;
  const windows: ClaudeControls["windows"] = [];
  if (hasWindow(id) && typeof flags.one_million === "boolean") {
    windows.push("200k");
    if (flags.one_million) windows.push("1m");
  }
  const thinking = native.has(id) ? "fixed" : flags.thinking === true ? "toggle" : undefined;
  const ultrathink = native.has(id) && flags.ultrathink === true;
  return { details: { windows, thinking, ultrathink } };
}

export function supportsClaudeDetails(details: ClaudeControls | undefined, choice: PromptOptions) {
  return (choice.contextWindow === undefined || details?.windows.includes(choice.contextWindow)) &&
    (choice.thinking === undefined || details?.thinking === "toggle") &&
    (!choice.ultrathink || details?.ultrathink === true);
}

export function claudeDetails({ contextWindow, thinking }: ClaudeDetails): ClaudeDetails {
  return { ...(contextWindow !== undefined ? { contextWindow } : {}), ...(thinking !== undefined ? { thinking } : {}) };
}

// T3 Code 64fe9a63 packages/shared/src/model.ts の applyClaudePromptEffortPrefix を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
// 履歴に残す本文、スラッシュコマンド、他のAIへの指示に追加しない。
const slashCommand = /^\/[^\s/]+(?:\s|$)/u;
export function applyUltrathink(text: string) {
  const trimmed = text.trimStart();
  if (!trimmed || slashCommand.test(trimmed) || /\bultrathink\b/i.test(trimmed)) return text;
  return `Ultrathink:\n${text}`;
}
