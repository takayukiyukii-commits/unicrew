import { fixedModel, isExtraModel, isModelChoice, isModelProvider, modelLabel,
  type ModelCatalog, type ModelChoice, type ModelProvider } from "./office/model-options";
import { appendUsage, readHistory, type UsageRow } from "./office/usage";
import { compare } from "./semver-mini";
import { findHiddenChars } from "./hidden-chars";
import type { AppSettings } from "./types";

export type ShortWriter = ModelChoice & { provider: ModelProvider };
export type ShortTask = "title" | "branch" | "commit";
export type WriterField = "shortWriter" | "titleWriter" | "changeWriter";
type Answer = { text: string; input?: number | null; output?: number | null; read?: number | null;
  write?: number | null; usd?: number | null };
export const shortUsageKey = "unicrew.short.usage.v1";
export const writerMinimum = { claude: "2.1.346", codex: "0.177.3" };

export function isWriter(value: unknown): value is ShortWriter {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { provider, model } = value as ShortWriter;
  return isModelProvider(provider) && isModelChoice(value, provider) && fixedModel(model) && !isExtraModel(model)
    && Object.keys(value).every((key) => ["provider", "model", "effort"].includes(key));
}

export function writerFor(settings: AppSettings, purpose: ShortTask) {
  if (settings.authMode !== "subscription") return null;
  const local = settings[purpose === "title" ? "titleWriter" : "changeWriter"];
  const writer = local === undefined ? settings.shortWriter : local;
  return isWriter(writer) ? writer : null;
}

export function writerCatalog(provider: ModelProvider, catalog?: ModelCatalog | null) {
  return catalog && /^\d+\.\d+\.\d+$/.test(catalog.version) && compare(catalog.version, writerMinimum[provider]) >= 0
    ? catalog.models.filter((row) => isWriter({ provider, model: row.id })) : [];
}

export function sameWriter(a: ShortWriter | null, b: ShortWriter | null) {
  return a?.provider === b?.provider && a?.model === b?.model && a?.effort === b?.effort;
}

export function writerLabel(value: ShortWriter) {
  return modelLabel(value);
}

export function instructions(text: unknown) {
  return typeof text === "string" && text.length <= 800 && !text.includes("\0") && !findHiddenChars(text).length
    ? text.trim() : null;
}

export function readShortUsage(): UsageRow[] | null {
  try {
    const raw = localStorage.getItem(shortUsageKey);
    if (raw === null) return [];
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries) || !entries.every((r) => r && count(r.at) && count(r.input) && count(r.output) &&
        isModelProvider(r.provider))) return null;
    const parsed = readHistory(entries);
    return parsed.length === entries.length ? parsed : null;
  } catch { return null; }
}

function count(x: unknown): x is number {
  return Number.isSafeInteger(x) && Number(x) >= 0;
}

// 依頼文、候補、会話名を残さず、CLIが返した内訳だけをこのPCの使用量に含める。
export function noteShortUsage(writer: ShortWriter, data: Answer, at: number) {
  const { input, output, read, write, usd } = data;
  if (!count(input) || !count(output)) return false;
  const cache = count(read) && count(write) && read + write <= input ? { read, write } : undefined;
  const model = (["haiku", "sonnet", "opus"] as const).find((m) => writer.model.startsWith("claude-" + m + "-"));
  const rows = readShortUsage();
  if (!rows) return false;
  const updated = appendUsage(rows, at, input, output, usd, { provider: writer.provider, model, cache });
  try {
    localStorage.setItem(shortUsageKey, JSON.stringify(updated));
    return true;
  } catch { return false; }
}

export function validPrompt(text: string) {
  return !!text.trim() && new TextEncoder().encode(text).length <= 48 * 1024 &&
    !/[\p{Cs}]/u.test(text) && !text.includes("\0") && !findHiddenChars(text).length;
}

export async function shortText(id: string, writer: ShortWriter, prompt: string, purpose: ShortTask, signal?: AbortSignal,
                                root?: string | null, unchanged?: () => boolean) {
  const { invoke } = await import("@tauri-apps/api/core");
  const { loadSettings } = await import("./storage");
  const { effectiveWriters } = await import("./project-writer");
  if (signal?.aborted) throw Error("SHORT_CANCEL");
  if (!isWriter(writer) || (unchanged && !unchanged()) ||
      !sameWriter(writer, writerFor(effectiveWriters(loadSettings(), root), purpose))) throw Error("SHORT_CHANGED");
  if (!validPrompt(prompt)) throw Error("SHORT_INVALID");
  const result = await invoke<Answer>("short_text", { request: {
    id, provider: writer.provider, model: writer.model, effort: writer.effort, prompt,
  } });
  if (!result || typeof result.text !== "string") throw Error("SHORT_FAILED");
  const recorded = noteShortUsage(writer, result, Date.now());
  return { text: result.text, recorded };
}

export async function cancelShortText(id: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<boolean>("cancel_short_text", { id });
}
