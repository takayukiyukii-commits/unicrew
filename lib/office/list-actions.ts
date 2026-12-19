import { activity, positionFor, reviseAll, storedActivity, type ConversationRow, type ListSettings } from "./conversation-list";
import { isRunCurrent } from "./store";
import type { OfficeRun } from "./types";

/** 開いていた行から下、次に上の順で、同じプロジェクトの見えている会話を先に選ぶ。 */
export function nearby(rows: ConversationRow[], visible: readonly string[], current: string,
  leaving: readonly string[], removed = false): string | undefined {
  const skip = new Set(leaving);
  const index = rows.findIndex((row) => row.office.id === current);
  if (index < 0 || !skip.has(current)) return;
  const project = rows[index].project;
  const shown = new Set(visible);
  const candidates = [...rows.slice(index + 1), ...rows.slice(0, index).reverse()]
    .filter((row) => !skip.has(row.office.id));
  const adjacent = candidates.filter((row) => shown.has(row.office.id));
  return (adjacent.find((row) => row.project === project) ?? adjacent[0] ??
    (removed ? candidates.find((row) => row.project === project) ?? candidates[0] : undefined))?.office.id;
}

export type ListAction = "archived" | "tomorrow" | "normal";
export const selectable = (row: ConversationRow) =>
  !row.activity.unknown && !row.activity.attention && !row.revision.failed;

export function readyForListChange(rows: ConversationRow[], current: string, run: OfficeRun) {
  if (!rows.length || new Set(rows.map((r) => r.office.id)).size !== rows.length) return false;
  return rows.every((row) => {
    if (!selectable(row)) return false;
    const active = row.office.id === current;
    if (active && (run.officeId !== current || !isRunCurrent(current))) return false;
    const now = active ? activity(row.office, run) : storedActivity(row.office);
    return !now.unknown && !now.attention && now.messageAt === row.activity.messageAt;
  });
}

/** 一覧表示後の返事や許可待ちを、前の状態を使ってまとめて隠さない。 */
export function placeRows(rows: ConversationRow[], action: ListAction, settings: ListSettings,
  current: string, run: OfficeRun, now = Date.now()) {
  if (!readyForListChange(rows, current, run)) return null;
  const position = positionFor(action, now, settings);
  return reviseAll(rows.map(({ revision }) => ({
    before: revision,
    value: { ...revision.value, position, unread: undefined },
  })));
}
