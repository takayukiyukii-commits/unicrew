import type { Thread } from "./types";
import { characterForSeat } from "./characters";
import { effectiveParticipants, rosterGrew } from "./participants";
import { createThread, digest } from "./storage";

/**
 * サイドチャット（v0.4.0・Cursor の side chat の輸入）。
 *
 * 本線（親スレッド）の文脈を持ったまま、脇で短い相談をする。
 * - 親の直近会話を system prompt に注入して起動（読み取り専用 plan）
 * - 入れ子は不可（サイドのサイドは作らない）
 * - 閉じる＝アーカイブ（削除しない）。「親に戻す」でサイドの結論を親の次の送信に前置きする
 * ここは純関数だけ（判定・作成・並べ替え・`/side` の解釈）。
 */

export function isSideThread(thread: Thread | null | undefined): boolean {
  return !!thread && thread.kind === "side";
}

/** `/side 質問` を解釈する。質問は無くてもよい（空なら作るだけ）。サイドコマンドでなければ null。 */
export function parseSideCommand(text: string): { question: string } | null {
  const m = /^\/side(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!m) return null;
  return { question: (m[1] ?? "").trim() };
}

/** 質問の無いサイドチャットの名前。親の名前は写さない（親の名前を利用者が直しても、写した名前が残って別の AI に渡る・第21回 監査）。 */
export const SIDE_TITLE = "↳ サイドチャット";

/** サイドチャットの名前。質問から付ける。質問が無ければ SIDE_TITLE。 */
export function sideTitle(question: string): string {
  const head = question.replace(/\s+/g, " ").trim();
  return head ? `↳ ${head.length > 24 ? `${head.slice(0, 24)}…` : head}` : SIDE_TITLE;
}

/**
 * 親から派生したサイドスレッドを作る（作業フォルダ・モデルを引き継ぎ、plan 固定）。
 * 相手は親の先頭の席（審判を除く）の AI。席に残った番号のキャラクターの AI ではない（席の AI を替えた後に、前の AI へ送らない・第29回監査）。
 * 審判しかいない会話では先頭の席の AI（親の会話にいない AI へは送らない・第30回監査）。
 */
export function createSideThread(parent: Thread, question: string): Thread {
  const seats = effectiveParticipants(parent);
  const seat = seats.find((s) => s.role !== "moderator") ?? seats[0];
  const base = createThread({
    characterId: (seat && characterForSeat(seat)?.id) ?? parent.characterId,
    workspace: parent.workspace,
    splitMode: false,
    conferenceMode: false,
  });
  return {
    ...base,
    model: parent.model,
    kind: "side",
    parentId: parent.id,
    permissionMode: "plan",
    title: sideTitle(question),
    titleEdited: true,
  };
}

/** いちばん新しい依頼への、最後の AI 発言（監査役の発言と空の発言は数えない）。 */
export function lastReply(side: Thread) {
  for (let i = side.messages.length - 1; i >= 0; i--) {
    const m = side.messages[i];
    if (m.role === "user") return null;
    // お知らせ（notice）は返事ではない
    if (m.role === "assistant" && !m.audit && !m.notice && m.content.trim()) return m;
  }
  return null;
}

/**
 * サイドの結論＝いちばん新しい依頼への、最後の AI 発言（無ければ null）。
 * 返事がまだ無い依頼に、前の依頼の返事を当てない。失敗の案内（failed）と、終わりまで書けていない返事（partial）は結論にしない。
 */
export function sideConclusion(side: Thread): string | null {
  const reply = lastReply(side);
  return reply && !reply.failed && !reply.partial ? reply.content.trim() : null;
}

/** いちばん新しい依頼への返事が、失敗で終わっているか。 */
export function sideReplyFailed(side: Thread): boolean {
  return !!lastReply(side)?.failed;
}

/** いちばん新しい依頼への返事が、終わりまで書けずに終わっているか（止めた・中止や上限で終わった）。 */
export function sideReplyPartial(side: Thread): boolean {
  return !!lastReply(side)?.partial;
}

/**
 * 親の「次の送信に前置きする結論」に追加する。roster は、控える時の顔ぶれ（lineupOf）。
 */
export function withPendingConclusion(parent: Thread, conclusion: string, roster: string): Thread {
  const next = [...(parent.pendingSideConclusions ?? []), conclusion];
  return { ...parent, pendingSideConclusions: next, pendingSideFor: roster, pendingSideMark: conclusionsMark(next) };
}

/**
 * 控えた結論の並びの印。宛先（pendingSideFor）は、この並びに付けたもの。
 * 印を知らない版（0.10.0）が結論を足す・入れ替えると合わなくなる（足した結論の宛先は、どこにも控えられていない）。
 */
function conclusionsMark(list: readonly string[]): string {
  return `s2.${list.length}.${digest(JSON.stringify(list))}`;
}

/**
 * 控えた結論を、いまの顔ぶれ（roster）には添えられないか。
 * 控えた結論は、控えた時の顔ぶれに宛てたもの。その時にいなかった相手（替えた AI・足した人・空いた枠に入った人）がいたら添えない。
 * 控えた時の顔ぶれを持たない結論（この印ができる前の版で控えたもの）と、宛先を付けたあとで前の版が足した結論（並びの印が合わない）は、宛先を確かめられないので添えない。
 * 返すのは理由。changed＝顔ぶれが変わった／unknown＝宛先を確かめられない／null＝添えられる。
 */
export function conclusionsStale(thread: Thread, roster: string): "changed" | "unknown" | null {
  if (!thread.pendingSideConclusions?.length) return null;
  if (thread.pendingSideFor === undefined || thread.pendingSideMark !== conclusionsMark(thread.pendingSideConclusions)) return "unknown";
  return rosterGrew(thread.pendingSideFor, roster) ? "changed" : null;
}

/** 控えた結論を外す（サイドチャットはアーカイブに残る）。 */
export function withoutConclusions(thread: Thread): Thread {
  return { ...thread, pendingSideConclusions: undefined, pendingSideFor: undefined, pendingSideMark: undefined };
}

/**
 * 送信本文に前置きする。結論を消した Thread と本文を返す。
 *
 * `only` を渡すと **その結論だけ**を前置きし、残りは pending に残す。
 * 🚨 2026-09-04 監査: 応答中にキューへ積んだ送信は、実行時に「そのとき pending にある全部」を
 * 拾っていた。積んだ後に戻ってきた別のサイドの結論まで、無関係な古い指示に混ざる。
 * キューは積んだ時点の結論を控えて `only` で渡す。
 */
export function prependConclusions(
  thread: Thread,
  text: string,
  only?: string[],
): { thread: Thread; text: string } {
  const pending = thread.pendingSideConclusions ?? [];
  if (pending.length === 0) return { thread, text };
  const use = only ? pending.filter((c) => only.includes(c)) : pending;
  if (use.length === 0) return { thread, text };
  const rest = pending.filter((c) => !use.includes(c));
  const block = use.map((c) => c.trim()).join("\n\n---\n\n");
  return {
    thread: { ...thread, pendingSideConclusions: rest.length > 0 ? rest : undefined, pendingSideFor: rest.length > 0 ? thread.pendingSideFor : undefined,
      pendingSideMark: rest.length > 0 && thread.pendingSideMark !== undefined ? conclusionsMark(rest) : undefined },
    text: `## サイドチャットの結論\n\n${block}\n\n---\n\n[ユーザーからのメッセージ]\n${text}`,
  };
}

export interface SidebarEntry {
  thread: Thread;
  /** 0=本線 / 1=サイド（親の直下にインデント表示） */
  depth: number;
}

/**
 * サイドバーの並び：更新順に本線を並べ、各本線の直下にそのサイド（更新順）を置く。
 * 親が無い（消えた）サイドは本線として扱う。archived は showArchived でだけ出す。
 */
export function orderThreadsForSidebar(threads: Thread[], showArchived = false): SidebarEntry[] {
  const visible = threads.filter((t) => showArchived || !t.archived);
  const byUpdated = [...visible].sort((a, b) => b.updatedAt - a.updatedAt);
  const ids = new Set(visible.map((t) => t.id));
  const roots = byUpdated.filter((t) => !(t.kind === "side" && t.parentId && ids.has(t.parentId)));
  const out: SidebarEntry[] = [];
  for (const r of roots) {
    out.push({ thread: r, depth: 0 });
    for (const s of byUpdated) {
      if (s.kind === "side" && s.parentId === r.id) out.push({ thread: s, depth: 1 });
    }
  }
  return out;
}

/** アーカイブ済みの件数。 */
export function archivedCount(threads: Thread[]): number {
  return threads.filter((t) => t.archived).length;
}
