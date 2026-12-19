import { effectiveParticipants, seatOf } from "./participants";
import type { Message, Thread } from "./types";

/**
 * 「前のチャット」の会議で、「議論を続ける」に使う発言の選び方。
 * ボタンを出すかどうか（ChatPane）と、押したあとに渡す発言（ClassicChat）で、同じ一覧を使う。
 */

/** 会議の発言として次の人に渡せる返事か。審判・監査役の発言、失敗の案内、終わりまで書けていない返事、お知らせ、空の発言は渡さない。 */
const counts = (m: Message) => m.role === "assistant" && m.participantRole !== "moderator" && !m.audit
  && !m.failed && !m.partial && !m.notice && m.content.trim() !== "";

/**
 * いちばん新しい依頼について、いまの参加者それぞれの、最後の有効な発言（枠の番号 → 発言）。
 * 前の依頼の発言は数えない。失敗や中断で終わっただけの人と、あとから加わった人は入らない。
 * 枠の番号は、外したあとに足した人が使い回す。発言した時の AI・席の番号（と、控えていればキャラクター）がいまの担当と違う発言は、その人の発言に数えない。
 * 枠・席の番号・キャラクターの控えが無い発言（0.10.0 が保存したもの）は、どの席の人の発言かを確かめられないので数えない（その会議は「議論を続ける」を出さない。もう一度送れば、新しく始まる）。
 */
export function conferenceStatements(thread: Thread): Map<string, Message> {
  let from = thread.messages.length;
  while (from > 0 && thread.messages[from - 1].role !== "user") from--;
  const speakers = effectiveParticipants(thread).filter((slot) => slot.role !== "moderator");
  const said = new Map<string, Message>();
  for (const m of thread.messages.slice(from)) {
    if (!counts(m)) continue;
    const slot = speakers.find((s) => m.provider === s.provider && m.participantSlotId === s.id
      && m.participantSeat === seatOf(thread, s.id) && m.participantCharacterId === s.characterId);
    if (slot) said.set(slot.id, m);
  }
  return said;
}

/**
 * 「議論を続ける」を出せるか。いちばん新しい依頼に、会議の有効な発言が2人ぶん以上あり、まだ誰も [合意] と言っていないとき。
 * 有効な発言が無い人（失敗や中断で終わった人・あとから加わった人）は、続きで、ほかの人の発言を読んで加わる。
 */
export function canContinueConference(thread: Thread): boolean {
  if (!thread.conferenceMode) return false;
  const said = [...conferenceStatements(thread).values()];
  return said.length >= 2 && said.every((m) => m.conferenceRound !== undefined)
    && !said.some((m) => m.content.trim().startsWith("[合意]"));
}
