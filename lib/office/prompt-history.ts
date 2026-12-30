// T3 Code 64fe9a63 apps/web/src/components/chat/composerPromptHistory.ts の前後の移動を移植し、
// 材料を会話の記録に合わせた。Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { canCopyInstruction } from "./conversation-fork";
import { withoutPapers } from "./desk/papers";
import { officeT } from "./i18n";
import type { OfficeRun } from "./types";

export type SentPrompt = { id: string; text: string };

/** 添付して送った記録の最後に付く「（添付 n 件）」。本人の文ではない。 */
const attachedNotes = (["ja", "en"] as const).flatMap((locale) => [1, 2, 3, 4].map((n) => "\n" + officeT("attach.count", locale, { n })));

/** 本人がこの入力欄から送った依頼を、古い順に返す。staffId があれば担当への直接の依頼。 */
export function sentPrompts(run: OfficeRun, staffId?: string): SentPrompt[] {
  const scheduled = new Set((run.routineResults ?? []).map((result) => result.startedAt));
  const lines = staffId !== undefined ? (run.threads?.[staffId] ?? []).filter((line) => line.role === "direct")
    // 確認への返事と、担当への依頼の写しには instruction も steering も付かない。
    : run.log.filter((line) => line.kind === "boss" && (line.instruction !== undefined || line.steering) && !scheduled.has(line.at));
  const prompts: SentPrompt[] = [];
  for (const { id, text: body } of lines) {
    const note = attachedNotes.find((end) => body.endsWith(end));
    const text = withoutPapers(note ? body.slice(0, -note.length) : body);
    if (!text.trim() || !canCopyInstruction(text)) continue;
    if (prompts.at(-1)?.text === text) prompts.pop();
    prompts.push({ id, text });
  }
  return prompts;
}

/** 動かす先が無ければ null。position が null の結果は、空の欄に戻ったことを表す。 */
export function stepPrompt(direction: "back" | "forward", prompts: readonly SentPrompt[], position: SentPrompt | null, current: string) {
  let index = -1;
  if (position && position.text === current) {
    index = prompts.findIndex((prompt) => prompt.id === position.id);
    // 記録は古い方から減る。同じ文がまだあれば、そこから続ける。
    if (index < 0) index = prompts.map((prompt) => prompt.text).lastIndexOf(current);
  }
  if (direction === "back") {
    if (index < 0 && current) return null;
    const prompt = prompts[index < 0 ? prompts.length - 1 : index - 1];
    return prompt ? { position: prompt, text: prompt.text } : null;
  }
  if (index < 0) return null;
  const prompt = prompts[index + 1];
  return prompt ? { position: prompt, text: prompt.text } : { position: null, text: "" };
}
