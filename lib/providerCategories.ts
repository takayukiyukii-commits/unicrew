import type { Provider } from "./types";
import { PROVIDER_CATEGORY } from "./provider-registry";

export type ProviderCategory =
  | "claude_family"
  | "openai_family"
  | "google_family"
  | "open_local";

export const CATEGORY_LABELS: Record<ProviderCategory, string> = {
  claude_family: "Claude 系",
  openai_family: "OpenAI 系",
  google_family: "Google 系",
  open_local: "ローカル / OSS 系",
};

const englishCategories: Record<ProviderCategory, string> = {
  claude_family: "Claude",
  openai_family: "OpenAI",
  google_family: "Google",
  open_local: "Local / Open source",
};

export function categoryLabel(category: ProviderCategory, locale: string) {
  return (locale === "ja" ? CATEGORY_LABELS : englishCategories)[category];
}

export const CATEGORY_COLORS: Record<ProviderCategory, string> = {
  claude_family: "#dd6b20",
  openai_family: "#10a37f",
  google_family: "#4285f4",
  open_local: "#7c3aed",
};

export const CATEGORY_DESCRIPTIONS: Record<ProviderCategory, string> = {
  claude_family: "Anthropic Claude 公式 CLI、Claude モデルで動く OSS エージェント",
  openai_family: "OpenAI Codex 公式 CLI、ChatGPT/GPT モデルで動く OSS エージェント",
  google_family: "Google Gemini 公式 CLI、Gemini モデルで動くエージェント",
  open_local: "Ollama など、この PC で動く AI やその他の接続。ログインや料金は接続先によって異なります。",
};

const englishDescriptions: Record<ProviderCategory, string> = {
  claude_family: "Claude and agents that use Claude models.",
  openai_family: "Codex and agents that use GPT models.",
  google_family: "Gemini CLI and agents that use Gemini models.",
  open_local: "Local AI such as Ollama and other connections. Sign-in and fees vary by provider.",
};

export function categoryDescription(category: ProviderCategory, locale: string) {
  return (locale === "ja" ? CATEGORY_DESCRIPTIONS : englishDescriptions)[category];
}

export { PROVIDER_CATEGORY };

export const CATEGORY_ORDER: ProviderCategory[] = [
  "open_local",
  "claude_family",
  "openai_family",
  "google_family",
];

export function categoryOf(provider: Provider): ProviderCategory {
  return PROVIDER_CATEGORY[provider];
}

export function colorOf(provider: Provider): string {
  return CATEGORY_COLORS[categoryOf(provider)];
}
