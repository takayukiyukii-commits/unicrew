import type { Thread } from "./types";

/** 過去の会話（読むだけ）の一覧の1行。 */
export interface SidebarEntry {
  thread: Thread;
  /** 0=本線 / 1=前の版のサイドチャット（親の直下に字下げして出す） */
  depth: number;
}

/**
 * 一覧の並び：更新順に本線を並べ、各本線の直下にそのサイドチャット（更新順）を置く。
 * 親が無い（消えた）サイドチャットは本線として扱う。しまった会話は showArchived のときだけ出す。
 */
export function orderThreadsForSidebar(threads: readonly Thread[], showArchived = false): SidebarEntry[] {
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

/** しまった会話の件数。 */
export function archivedCount(threads: Thread[]): number {
  return threads.filter((t) => t.archived).length;
}
