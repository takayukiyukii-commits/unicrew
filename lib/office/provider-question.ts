import { shareable } from "./shareable";

export type ProviderQuestion = {
  header: string;
  question: string;
  options: { label: string; description: string; preview: string }[];
  multiple: boolean;
  write: boolean;
  min?: number;
  max?: number;
};
export type ProviderPick = { selected: number[]; text?: string };
const field = (value: unknown, max: number) => value == null || value === "" ? "" : shareable(value, max) ? value : null;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// 要求元ごとの項目を照合する。質問の省略・重複・秘密の入力は見せずに見送る。
export function providerQuestions(input: unknown, provider: string): ProviderQuestion[] | null {
  if (!record(input) || !Array.isArray(input.questions) || !input.questions.length || input.questions.length > 8 ||
    !["codex","claude","pi","muse","kimi"].includes(provider) || JSON.stringify(input).length > 40_000) return null;
  if (provider === "kimi" && (input.acpQuestion !== true || input.mcpForm !== undefined || input.questions.length !== 1)) return null;
  const codex = provider !== "claude";
  const result: ProviderQuestion[] = [], seen = new Set<string>();
  for (const q of input.questions) {
    if (!record(q) || (q.isSecret !== undefined && q.isSecret !== false) || !shareable(q.question, 1200)) return null;
    const key = codex ? q.id : q.question;
    if (!shareable(key, 1200) || seen.has(key) || ["constructor","prototype","__proto__"].includes(key)) return null;
    seen.add(key);
    const header = field(q.header, 160);
    const choices = q.options ?? (codex ? [] : null);
    if ((provider === "pi" || provider === "muse") && (!Array.isArray(choices) || !choices.length || q.isOther === true)) return null;
    if (header === null || !Array.isArray(choices) || choices.length > 12) return null;
    if (provider === "kimi" && (!/^q[0-7]$/.test(key) || choices.length < 2 || q.isOther !== false || q.multiSelect === true)) return null;
    const options: ProviderQuestion["options"] = [];
    for (const item of choices) {
      if (!record(item) || !shareable(item.label, 200) || options.some(x => x.label === item.label)) return null;
      const description = field(item.description, 1800), preview = field(item.preview, 8000);
      if (description === null || preview === null) return null;
      options.push({label:item.label,description,preview});
    }
    const multiple=(!codex || provider==="muse") && q.multiSelect === true;
    const min = provider==="muse" && multiple ? q.min : undefined;
    const max = provider==="muse" && multiple ? q.max : undefined;
    if (provider==="muse" && multiple && (typeof min!=="number" || typeof max!=="number" || !Number.isInteger(min) ||
      !Number.isInteger(max) || min<1 || max<min || max>options.length)) return null;
    result.push({ header, question:q.question, options, multiple,
      ...(typeof min==="number" && typeof max==="number" ? {min,max} : {}),
      write:input.mcpForm !== true && (!codex || q.isOther === true || !options.length) });
  }
  return result;
}

export function canAnswerProvider(questions: ProviderQuestion[], picks: ProviderPick[]): boolean {
  return !!questions.length && picks.length === questions.length && questions.every((q,i) => {
    const answer=picks[i];
    if (!answer || !Array.isArray(answer.selected)) return false;
    const { selected, text } = answer;
    if (text !== undefined && (!q.write || !shareable(text,800))) return false;
    const count=selected.length + Number(text !== undefined);
    return count >= (q.min ?? 1) && (q.max === undefined || count <= q.max) && (q.multiple || count === 1) && new Set(selected).size === selected.length &&
      selected.every(n=>Number.isInteger(n) && n >= 0 && n < q.options.length);
  });
}
