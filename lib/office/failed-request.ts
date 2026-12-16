import { BOSS_PREFIX } from "./engine";
import type { OfficeRun } from "./types";

/**
 * 止まった仕事の元になった指示の本文（入力欄に戻すために使う）。failure は失敗の行の位置。
 * 添付つき・定期の仕事・確認への返事は戻さない。預かった指示は、まとめて渡したり、渡す前に直したり外したりできるので、
 * どの指示が渡ったかを記録から1つに決められないときも null。前の仕事の指示を「同じ指示」として戻さない。
 * 受け箱の相談は log に行が残らないので、指示の後に相談も渡っていたら、止まったのは相談かもしれないとみる。
 */
export function failedRequest(run: OfficeRun, failure: number): string | null {
  type Row = OfficeRun["log"][number];
  const queued = (m: Row) => m.kind === "boss" && m.instruction === false && !m.manualAttachment &&
    !run.routineResults?.some((r) => r.startedAt === m.at);
  // 預かったことを知らせる行（指示と同じ時刻で、すぐ次に残る）のほかに、何かの知らせがあるか
  const changed = (from: number, to?: number) => run.log.slice(from + 1, to).some((m, i, rows) => {
    const previous = i ? rows[i - 1] : run.log[from];
    return m.kind === "question" || (m.kind === "system" && !(queued(previous) && previous.at === m.at));
  });
  const asks = run.log.slice(0, failure).flatMap((m, i) => m.kind === "boss" ? [{ m, i }] : []);
  // まだ預かっている指示は、止まった仕事には渡っていない
  const held = (run.pending ?? []).filter((text) => text.startsWith(BOSS_PREFIX));
  while (held.length) if (BOSS_PREFIX + asks.pop()?.m.text !== held.pop()) return null;
  const ask = asks.pop();
  if (!ask || (ask.m.instruction !== true && !queued(ask.m))) return null;
  // 受け箱は新しい順。まだ預かっている相談は、いちばん新しい側にある
  const waiting = (run.pending ?? []).filter((text) => !text.startsWith(BOSS_PREFIX)).length;
  if (run.inbox.filter((q) => q.text).slice(waiting).some((q) => q.at > ask.m.at && q.at <= run.log[failure].at)) return null;
  const before = asks.findLast(({ m }) => m.instruction !== undefined);
  const joined = !!before && queued(before.m) && before.m.text !== ask.m.text;
  if (ask.m.instruction) return joined && changed(before.i, ask.i) ? null : ask.m.text;
  return joined || changed(ask.i, failure) || run.log.slice(failure).some((m) => m.kind === "system" && !m.failure) ? null : ask.m.text;
}
