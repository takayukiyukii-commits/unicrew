import { agentTitle } from "./agents";
import { getLocale } from "../i18n";
import { normalizeModelId, type ModelId } from "../types";
import { officeT } from "./i18n";
import type { Staff } from "./types";
import { claudeControls, claudeDetails, supportsClaudeDetails, validClaudeDetails,
  type ClaudeControls, type ClaudeDetails, type PromptOptions } from "./claude-details";

export const claudeAliases = ["opus", "sonnet", "haiku"] as const;
const liveClaude = ["live:default", "live:opus", "live:sonnet", "live:haiku", "live:fable"] as const;
type ConnectedClaude = typeof liveClaude[number];
export function connectedClaude(value: unknown): value is ConnectedClaude {
  return liveClaude.some((id) => id === value);
}
export const claudeVersions = {
  "claude-opus-5-5": "Claude Opus 5.5",
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
  "claude-haiku-5-5": "Claude Haiku 5.5",
  "claude-fable-5-2": "Claude Fable 5.2",
} as const;
export const levels = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"] as const;
export type ModelProvider = "claude" | "codex";
export const piLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const agyLevels = ["none","low","medium","high","xhigh","max"] as const;
export const museLevels = ["none","minimal","low","medium","high","xhigh","max","ultra"] as const;
export type Effort = typeof levels[number] | typeof piLevels[number] | typeof museLevels[number];
export const codexAcpLevels = ["none","minimal","low","medium","high","xhigh"] as const;
export function hasRemoteLevels(provider: unknown): provider is "muse" | "pi" | "antigravity" | "codex-acp" | "goose" {
  return provider === "muse" || provider === "pi" || provider === "antigravity" ||
    provider === "codex-acp" || provider === "goose";
}
export type ExtraModel = `custom:${string}`;
const acpProviders = ["fx", "goose", "kiro", "kimi", "qwen", "grok", "codex-acp", "antigravity", "opencode"] as const;
type AcpProvider = typeof acpProviders[number];
export function acpProvider(id: unknown): id is AcpProvider {
  return acpProviders.some((p) => p === id);
}
type NamedProvider = "muse" | "pi" | "gemini" | "cursor" | AcpProvider;
export type NamedModel = `${NamedProvider}:${string}`;
export function namedProvider(id: unknown): id is NamedProvider {
  return id === "pi" || id === "muse" || id === "gemini" || id === "cursor" || acpProvider(id);
}
// 接続先とモデルを対にして保存。空の ID は CLI の既定を明示的に選んだ場合だけ。
export function namedModel(id: unknown): id is NamedModel {
  if (typeof id !== "string" || !id.includes(":")) return false;
  const provider = id.slice(0, id.indexOf(":"));
  const raw = id.slice(provider.length + 1);
  if (!namedProvider(provider)) return false;
  if (!raw) return true;
  if (raw.length > 100) return false;
  // Qwen の接続方式は一覧でも識別子の一部。判定時だけ外し、保存と送信は元の値を使う。
  const name = provider === "qwen" ? raw.replace(/\((openai|qwen-oauth|gemini|vertex-ai|anthropic)\)$/, "") : raw;
  if (!name) return false;
  if (name.includes("..") || name.includes("//") || name.split(/[/:]/).some((part) =>
    /^(?:sk-|ghp_|github_pat_|xoxb-|aiza|aq\.|bearer|eyjh)/i.test(part) ||
    part.split(/[-._]/).some((token) => token.length > 30 && /[0-9]/.test(token) && /[a-z]/i.test(token))
  )) return false;
  if (provider === "pi" || provider === "muse" || provider === "fx") return name.length <= 100 &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(name);
  return acpProvider(provider) ? /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$/.test(name)
    : /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(name);
}
export type ChatModel = NamedModel | ExtraModel | ModelId | ConnectedClaude | keyof typeof claudeVersions | `gpt-${string}` | "codex-default";
export type ModelChoice = PromptOptions & { model: ChatModel; effort?: Effort };
export type ModelRow = { id: ChatModel; efforts: Effort[]; defaultEffort?: Effort; details?: ClaudeControls; fast?: true };
export type ModelCatalog = { version: string; models: ModelRow[]; autoCompactWindow?: boolean };
export const effortLabels: Record<Effort, string> = {
  none: "None", off: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max", ultra: "Ultra", persistent: "Persistent",
};

export function isModelProvider(provider: string): provider is ModelProvider {
  return provider === "claude" || provider === "codex";
}
export function isAlias(value: unknown): value is ModelId {
  return claudeAliases.some((id) => id === value);
}
export function isEffort(value: unknown): value is Effort {
  return value === "none" || levels.some((id) => id === value) || piLevels.some((id) => id === value);
}
export function isCodexModel(id: unknown): id is `gpt-${string}` {
  return typeof id === "string" && id.length <= 80 && /^gpt-[a-z0-9]+([.-][a-z0-9]+)*$/.test(id);
}

// CLI が宣言した追加の ID とだけ照合する。組み込みの別名や固定版とは混ぜない。
// src-tauri/src/model_catalog.rs の valid_extra_id と同じ条件。
export function extraId(raw: string): ExtraModel | null {
  if (!raw || raw.length > 100 || Object.hasOwn(claudeVersions, raw)) return null;
  const parts = raw.split("/");
  const name = parts.pop()!;
  if (!name.startsWith("claude-") || parts.length > 3 || parts.some((p) => p.startsWith("sk-"))) return null;
  if (![...parts, name].every((part) => /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(part))) return null;
  return `custom:${raw}`;
}

export function isExtraModel(value: unknown): value is ExtraModel {
  return typeof value === "string" && value.startsWith("custom:") && extraId(value.slice(7)) === value;
}

export function fixedModel(id: unknown): id is Exclude<ChatModel, NamedModel | ModelId | "codex-default"> {
  return typeof id === "string" && (Object.hasOwn(claudeVersions, id) || isCodexModel(id) || isExtraModel(id) || connectedClaude(id));
}

/** 別名には版ごとの機能を決め打ちしない。実際の対応段階は CLI の一覧と起動直前の検査で絞る。 */
export function isModelChoice(value: unknown, provider?: string): value is ModelChoice {
  if (!value || typeof value !== "object") return false;
  const { model, effort } = value as Partial<ModelChoice>;
  if (!validClaudeDetails(model, value as Partial<ModelChoice>)) return false;
  if (namedModel(model)) {
    if (provider !== undefined && !model.startsWith(provider + ":")) return false;
    if (effort === undefined) return true;
    if (model.startsWith("codex-acp:") && model !== "codex-acp:") return codexAcpLevels.some(id => id === effort);
    if (model.startsWith("goose:") && model !== "goose:") return piLevels.some(id => id === effort);
    if (model.startsWith("antigravity:") && model !== "antigravity:") return agyLevels.some((id) => id === effort);
    if (model.startsWith("muse:") && model !== "muse:") return museLevels.some((id) => id === effort);
    return model.startsWith("pi:") && model !== "pi:" && piLevels.some((id) => id === effort);
  }
  if (effort === "none" || effort === "off" || effort === "minimal") return false;
  const codex = model === "codex-default" || isCodexModel(model);
  if (provider !== undefined && provider !== (codex ? "codex" : "claude")) return false;
  if (isAlias(model) || model === "codex-default" || isExtraModel(model)) return effort === undefined;
  if (!fixedModel(model)) return false;
  return effort === undefined || (isEffort(effort) && (codex || (effort !== "ultra" && effort !== "persistent")));
}

export function sameModel(a: ModelChoice | undefined | null, b: ModelChoice | undefined | null) {
  return a?.model === b?.model && a?.effort === b?.effort && a?.contextWindow === b?.contextWindow &&
    a?.thinking === b?.thinking && a?.ultrathink === b?.ultrathink;
}

export function copyModelChoice(choice: ModelChoice): ModelChoice {
  return { model: choice.model, ...(choice.effort ? { effort: choice.effort } : {}), ...claudeDetails(choice),
    ...(choice.ultrathink ? { ultrathink: true } : {}) };
}

export function modelTitle(id: ChatModel, compact = false): string {
  if (namedModel(id)) {
    const provider = id.slice(0, id.indexOf(":"));
    return id.slice(provider.length + 1) || officeT(acpProvider(provider) ? "model.session" : "model.titleDefault", getLocale(), { name: agentTitle(provider) });
  }
  if (isExtraModel(id)) return id.slice(7);
  if (id === "codex-default") return officeT("model.titleDefault", getLocale(), { name: "Codex" });
  if (id === "live:default") return officeT("model.titleDefault", getLocale(), { name: "Claude" });
  if (connectedClaude(id)) return "Claude " + id[5].toUpperCase() + id.slice(6);
  if (isAlias(id)) {
    const name = `Claude ${id[0].toUpperCase()}${id.slice(1)}`;
    return compact ? name : officeT("model.titleLatest", getLocale(), { name });
  }
  if (isCodexModel(id)) {
    const [, version, ...family] = id.split("-");
    return [`GPT-${version}`, ...family.map((v) => v[0].toUpperCase() + v.slice(1))].join(" ");
  }
  return claudeVersions[id];
}

export function modelLabel(choice: ModelChoice) {
  return [modelTitle(choice.model), choice.effort && effortLabels[choice.effort], choice.ultrathink && "Ultrathink",
    choice.contextWindow?.toUpperCase(), choice.thinking === undefined ? null : choice.thinking ? "Thinking On" : "Thinking Off",
  ].filter(Boolean).join(" · ");
}

// 旧記録の Codex に入っている Claude 別名を送らない。読めない新しい指定は勝手に別名へ戻さない。
export function staffChoice(staff: Pick<Staff, "provider" | "model" | "modelChoice">): ModelChoice | null {
  if (!isModelProvider(staff.provider) && !namedProvider(staff.provider)) return null;
  if (staff.modelChoice !== undefined) return isModelChoice(staff.modelChoice, staff.provider) && !staff.modelChoice.ultrathink ? staff.modelChoice : null;
  if (namedProvider(staff.provider)) return { model: `${staff.provider}:` };
  return { model: staff.provider === "codex" ? "codex-default" : normalizeModelId(staff.model) };
}

// Pi・Muse と ACP は再開後にも選択が残るため、今回だけの指定は受け付けない。
export function oneTurnChoice(value: unknown): value is ModelChoice {
  return isModelChoice(value) && !hasRemoteLevels(value.model.split(":", 1)[0]) && !acpProvider(value.model.split(":", 1)[0]);
}

// Gemini と Cursor も許可を確認する接続は ACP。明示した通常モデルに戻せるときだけ切り替える。
export function keepsSessionModel(provider: string, ask: boolean) {
  return hasRemoteLevels(provider) || acpProvider(provider) || (ask && (provider === "gemini" || provider === "cursor"));
}
export function restorablePick(provider: string, ask: boolean, normal: ModelChoice | null, pick: ModelChoice | null) {
  if (!keepsSessionModel(provider, ask)) return true;
  return !hasRemoteLevels(provider) && !acpProvider(provider) && !!normal && !!pick && !normal.model.endsWith(":") && !pick.model.endsWith(":");
}

export function setStaffChoice(staff: Staff, choice: ModelChoice): Staff {
  if (!isModelChoice(choice, staff.provider) || choice.ultrathink) throw Error("MODEL_UNSUPPORTED");
  // 保管するのはモデルと起動時の設定だけ。今だけの利用・候補・宛先の印を次回に持ち越さない。
  const next = { ...staff };
  delete next.modelChoice;
  if (isAlias(choice.model)) next.model = choice.model;
  else if (namedModel(choice.model)) {
    if (choice.model !== staff.provider + ":") next.modelChoice = copyModelChoice(choice);
  } else if (fixedModel(choice.model)) {
    next.modelChoice = copyModelChoice(choice);
    if (staff.provider === "claude" && !isExtraModel(choice.model) && !connectedClaude(choice.model) && !choice.model.startsWith("claude-fable-")) next.model = normalizeModelId(choice.model);
  }
  return next;
}

export function cliSelection(staff: Staff): ClaudeDetails & { model: string; effort?: Effort } {
  if (!isModelProvider(staff.provider) && !namedProvider(staff.provider)) return { model: "" };
  const choice = staffChoice(staff);
  if (!choice) throw Error("MODEL_UNSUPPORTED");
  if (namedModel(choice.model)) {
    const id = choice.model.slice(staff.provider.length + 1);
    if (id && hasRemoteLevels(staff.provider)) {
      const prefix = acpProvider(staff.provider) ? "uc-acp:" : "uc-" + staff.provider + ":";
      return { model: prefix + id, ...(choice.effort && { effort: choice.effort }) };
    }
    return { model: id && acpProvider(staff.provider) ? "uc-acp:" + id : id };
  }
  return {
    model: choice.model === "codex-default" ? "" : isExtraModel(choice.model) ? modelTitle(choice.model) : choice.model,
    ...(choice.effort ? { effort: choice.effort } : {}),
    ...claudeDetails(choice),
  };
}

// 端末から受け取ったモデルと推論の強さを対で扱う。提供元が違う候補や不明な選択肢は出さない。
export function readCatalog(provider: ModelProvider, raw: unknown, requested?: ExtraModel): ModelCatalog | null {
  if (!raw || typeof raw !== "object") return null;
  const { version, models, auto_compact_window, claude_details } = raw as Record<string, unknown>;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version) || !Array.isArray(models)) return null;
  const rows = new Map<ChatModel, ModelRow>();
  for (const item of models) {
    // 画面が今回たずねた ID だけを足す。既製の一覧が追加を名乗っても採用しない。
    if (provider === "claude" && isExtraModel(requested) && item?.id === modelTitle(requested)) {
      if (rows.has(requested) || !Array.isArray(item.efforts)) return null;
      rows.set(requested, { id: requested, efforts: [], ...claudeControls(requested, version, claude_details) });
      continue;
    }
    if (!item || isExtraModel(item.id) || !fixedModel(item.id) || !isModelChoice({ model: item.id }, provider) || !Array.isArray(item.efforts)) continue;
    if (rows.has(item.id)) return null;
    const efforts = levels.filter((effort) => item.efforts.includes(effort) && isModelChoice({ model: item.id, effort }, provider));
    rows.set(item.id, { id: item.id, efforts, ...(efforts.includes(item.default_effort) ? { defaultEffort: item.default_effort } : {}),
      ...(provider === "claude" ? claudeControls(item.id, version, claude_details) : {}),
      ...(provider === "codex" && item.fast === true ? { fast: true as const } : {}) });
  }
  return { version, models: [...rows.values()],
    ...(provider === "claude" && auto_compact_window === true ? { autoCompactWindow: true } : {}) };
}

export function modelRows(provider: ModelProvider, catalog?: ModelCatalog | null): ModelRow[] {
  const defaults = provider === "claude" ? claudeAliases : ["codex-default"] as const;
  return [...(catalog?.models ?? []), ...defaults.map((id) => ({ id, efforts: [] }))];
}

export function selectable(rows: readonly ModelRow[], choice: ModelChoice | null) {
  return isModelChoice(choice) && rows.some((r) => r.id === choice.model && (!choice.effort || r.efforts.includes(choice.effort)) &&
    supportsClaudeDetails(r.details, choice));
}
