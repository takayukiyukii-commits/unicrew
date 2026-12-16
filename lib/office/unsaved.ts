import type { Office } from "./types";

// 保存に失敗した窓へ別窓の変更が届いたとき、変更していない会話は最新のものを採用する。
// 削除や作業場所の変更を巻き戻さない。両方で変更された内容は、この窓で取り出せるようにする。
export function preserveEdits(base: Office[], local: Office[], incoming: Office[]) {
  const saved = new Map(base.map((o) => [o.id, o]));
  const pending = new Map(local.filter((o) => JSON.stringify(o) !== JSON.stringify(saved.get(o.id))).map((o) => [o.id, o]));
  const conflicts: Office[] = [];
  const list = incoming.map((latest) => {
    const edit = pending.get(latest.id);
    if (!edit) return latest;
    pending.delete(latest.id);
    const previous = saved.get(latest.id);
    if (JSON.stringify(edit) === JSON.stringify(latest)) return latest;
    if (JSON.stringify(previous) === JSON.stringify(latest)) return edit;
    // 同じ会話を同時に編集したとき、作業と権限に影響しない名前と説明だけなら合わせられる。
    const merged = { ...latest };
    let conflict = false;
    for (const k of new Set([...Object.keys(previous ?? {}), ...Object.keys(edit)] as (keyof Office)[])) {
      if (k === "updatedAt" || JSON.stringify(previous?.[k]) === JSON.stringify(edit[k]) ||
          JSON.stringify(latest[k]) === JSON.stringify(edit[k])) continue;
      if ((k === "name" || k === "tagline") && previous && previous[k] === latest[k]) {
        merged[k] = edit[k];
        merged.updatedAt = Math.max(merged.updatedAt, edit.updatedAt);
      } else conflict = true;
    }
    if (conflict) conflicts.push(edit);
    return merged;
  });
  return { list, conflicts: [...conflicts, ...pending.values()] };
}
