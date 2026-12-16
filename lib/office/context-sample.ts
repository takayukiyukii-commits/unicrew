import type { BossMessage, OfficeAgentEvent, StaffRuntime } from "./types";

export interface ContextSample {
  tokens: number;
  /** 送信時刻から見た再利用期限の目安。CLI が期限を知らせた場合のみ。 */
  cacheMinutes?: 5 | 60;
  turns: { question: string; reply: string }[];
}

export const LONG_INPUT = 200_000;

// 最終結果の usage は複数の処理の累計。現在の長さの目安には、最後の返事の入力だけを使う。
export function lastMessageInput(event: Extract<OfficeAgentEvent, { kind: "usage_delta" }>) {
  if (event.iteration_input_tokens !== undefined) {
    const n = event.iteration_input_tokens;
    return Number.isSafeInteger(n) && n > 0 ? n : undefined;
  }
  if (event.input_tokens == null) return;
  const counts = [event.input_tokens, event.cache_read_tokens ?? 0, event.cache_creation_tokens ?? 0];
  if (counts.some((v) => !Number.isSafeInteger(v) || v < 0)) return;
  const size = counts.reduce((sum, value) => sum + value, 0);
  return Number.isSafeInteger(size) && size > 0 ? size : undefined;
}

export function validSample(value: unknown): value is ContextSample {
  const sample = value as ContextSample | null;
  return !!sample && Number.isSafeInteger(sample.tokens) && sample.tokens > 0 &&
    Array.isArray(sample.turns) && sample.turns.length > 0 && sample.turns.length <= 3 &&
    sample.turns.every((turn) => typeof turn?.question === "string" && typeof turn.reply === "string");
}

/** 依頼と返事の組を数えるときの行。返事の途中に出した表示（途中経過・図・道具の画面）は含めない。 */
export const turnLines = (log: BossMessage[]) => log.filter((m) => !m.publication);

// 同じ接続で続けた直近のやり取りの番号だけを残す。添付や、内容を変更できる待ち列は引用しない。
export function contextSample(staff: StaffRuntime, log: BossMessage[], at: number): ContextSample | undefined {
  log = turnLines(log);
  const reply = log.at(-1);
  const ask = log.at(-2);
  if (!staff.latestInput || staff.turnSource?.provider !== "claude" ||
      reply?.kind !== "lead" || reply.workOnly || reply.at !== at ||
      ask?.kind !== "boss" || ask.instruction !== true || ask.steering) return;
  const previous = validSample(staff.context) && staff.context.turns.at(-1)?.reply === log.at(-3)?.id
    ? staff.context.turns.slice(-2) : [];
  const minutes = staff.latestCacheMinutes;
  return { tokens: staff.latestInput, ...(minutes === 5 || minutes === 60 ? { cacheMinutes: minutes } : {}), turns: [...previous, { question: ask.id, reply: reply.id }] };
}
