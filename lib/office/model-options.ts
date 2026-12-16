import { getLocale } from "../i18n";
import { normalizeModelId, type ModelId } from "../types";
import { officeT } from "./i18n";
import type { Staff } from "./types";
import { claudeControls, claudeDetails, supportsClaudeDetails, validClaudeDetails,
  type ClaudeControls, type ClaudeDetails, type PromptOptions } from "./claude-details";

export const claudeAliases = ["opus", "sonnet", "haiku"] as const;
export const claudeVersions = {
  "claude-opus-5-5": "Claude Opus 5.5",
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
  "claude-haiku-5-5": "Claude Haiku 5.5",
  "claude-fable-5-2": "Claude Fable 5.2",
} as const;
export const levels = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"] as const;
export type ModelProvider = "claude" | "codex";
export type Effort = typeof levels[number];
export type ExtraModel = `custom:${string}`;
export type ChatModel = ExtraModel | ModelId | keyof typeof claudeVersions | `gpt-${string}` | "codex-default";
export type ModelChoice = PromptOptions & { model: ChatModel; effort?: Effort };
export type ModelRow = { id: ChatModel; efforts: Effort[]; defaultEffort?: Effort; details?: ClaudeControls; fast?: true };
export type ModelCatalog = { version: string; models: ModelRow[]; autoCompactWindow?: boolean };
export const effortLabels: Record<Effort, string> = {
  low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max", ultra: "Ultra", persistent: "Persistent",
};

export function isModelProvider(provider: string): provider is ModelProvider {
  return provider === "claude" || provider === "codex";
}
export function isAlias(value: unknown): value is ModelId {
  return claudeAliases.some((id) => id === value);
}
export function isEffort(value: unknown): value is Effort {
  return levels.some((id) => id === value);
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

export function fixedModel(id: unknown): id is Exclude<ChatModel, ModelId | "codex-default"> {
  return typeof id === "string" && (Object.hasOwn(claudeVersions, id) || isCodexModel(id) || isExtraModel(id));
}

/** 別名には版ごとの機能を決め打ちしない。実際の対応段階は CLI の一覧と起動直前の検査で絞る。 */
export function isModelChoice(value: unknown, provider?: string): value is ModelChoice {
  if (!value || typeof value !== "object") return false;
  const { model, effort } = value as Partial<ModelChoice>;
  if (!validClaudeDetails(model, value as Partial<ModelChoice>)) return false;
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

export function modelTitle(id: ChatModel): string {
  if (isExtraModel(id)) return id.slice(7);
  if (id === "codex-default") return officeT("model.titleDefault", getLocale(), { name: "Codex" });
  if (isAlias(id)) return officeT("model.titleLatest", getLocale(), { name: `Claude ${id[0].toUpperCase()}${id.slice(1)}` });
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
  if (!isModelProvider(staff.provider)) return null;
  if (staff.modelChoice !== undefined) return isModelChoice(staff.modelChoice, staff.provider) && !staff.modelChoice.ultrathink ? staff.modelChoice : null;
  return { model: staff.provider === "codex" ? "codex-default" : normalizeModelId(staff.model) };
}

export function setStaffChoice(staff: Staff, choice: ModelChoice): Staff {
  if (!isModelChoice(choice, staff.provider) || choice.ultrathink) throw Error("MODEL_UNSUPPORTED");
  // 保管するのはモデルと起動時の設定だけ。今だけの利用・候補・宛先の印を次回に持ち越さない。
  const next = { ...staff };
  delete next.modelChoice;
  if (isAlias(choice.model)) next.model = choice.model;
  else if (fixedModel(choice.model)) {
    next.modelChoice = copyModelChoice(choice);
    if (staff.provider === "claude" && !isExtraModel(choice.model) && !choice.model.startsWith("claude-fable-")) next.model = normalizeModelId(choice.model);
  }
  return next;
}

export function cliSelection(staff: Staff): ClaudeDetails & { model: string; effort?: Effort } {
  if (!isModelProvider(staff.provider)) return { model: "" };
  const choice = staffChoice(staff);
  if (!choice) throw Error("MODEL_UNSUPPORTED");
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
