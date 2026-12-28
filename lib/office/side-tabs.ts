// 仕事の右欄（納品・変更・知らせ・質問・担当）の表示と順番（追補644）。
// 保存の形と、知らない名前を捨てて新しい欄を既定の位置に差し込む考え方は
// T3 Code 64fe9a63 の apps/web/src/components/chat/threadDetailsItems.ts を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import type { AppSettings } from "../types";

/** 保存に使うので名前を変えない。並びは既定の順番。 */
export const SIDE_TABS = ["deliveries", "changes", "notices", "inbox", "assignments", "threads"] as const;
export type SideTab = (typeof SIDE_TABS)[number];
export type SideTabSettings = NonNullable<AppSettings["sideTabs"]>;

const known = (id: unknown): id is SideTab => SIDE_TABS.includes(id as SideTab);

/** 保存した順番を先に。保存に無い欄（あとで増えた欄など）は既定で隣だった欄の後ろに入る。 */
export function sideTabOrder(value: AppSettings["sideTabs"]): SideTab[] {
  const saved = Array.isArray(value?.order) ? value.order : [];
  const order = [...new Set(saved.filter(known))];
  SIDE_TABS.forEach((id, index) => {
    if (order.includes(id)) return;
    const previous = SIDE_TABS[index - 1];
    order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, id);
  });
  return order;
}

/** 隠した欄。全部は隠せない（最低1つは見える）。 */
export function hiddenSideTabs(value: AppSettings["sideTabs"]): Set<SideTab> {
  const hidden = new Set((Array.isArray(value?.hidden) ? value.hidden : []).filter(known));
  return hidden.size >= SIDE_TABS.length ? new Set() : hidden;
}

/** 既定と同じなら何も保存しない（undefined）。既定が変わったときに、触っていない人へ届くように。 */
function compact(order: readonly SideTab[], hidden: ReadonlySet<SideTab>, details?: SideTabSettings["details"]): AppSettings["sideTabs"] {
  const sameOrder = order.join() === SIDE_TABS.join();
  if (sameOrder && !hidden.size && !details) return undefined;
  return {
    ...(details ? { details } : {}),
    ...(sameOrder ? {} : { order: [...order] }),
    ...(hidden.size ? { hidden: SIDE_TABS.filter((id) => hidden.has(id)) } : {}),
  };
}

/** 全項目が1つずつ含まれている場合だけ、表示の選択を保ったまま並べ替える。 */
export function reorderSideTabs(value: AppSettings["sideTabs"], order: readonly SideTab[]) {
  if (order.length !== SIDE_TABS.length || !SIDE_TABS.every(id => order.includes(id))) return value;
  return compact(order, hiddenSideTabs(value), value?.details);
}

/** 欄を1つ上（-1）か下（+1）へ。端では動かさない。 */
export function moveSideTab(value: AppSettings["sideTabs"], id: SideTab, step: -1 | 1): AppSettings["sideTabs"] {
  const order = sideTabOrder(value);
  const from = order.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= order.length) return value;
  [order[from], order[to]] = [order[to], order[from]];
  return compact(order, hiddenSideTabs(value), value?.details);
}

/** 表示を切り替える。最後に見えている1つは隠さない。 */
export function showSideTab(value: AppSettings["sideTabs"], id: SideTab, visible: boolean): AppSettings["sideTabs"] {
  const hidden = hiddenSideTabs(value);
  if (visible) hidden.delete(id);
  else if (hidden.size + 1 < SIDE_TABS.length) hidden.add(id);
  return compact(sideTabOrder(value), hidden, value?.details);
}

/** 右欄を開いたとき最初に出す欄＝見えている欄の先頭。 */
export function firstSideTab(value: AppSettings["sideTabs"]): SideTab {
  const hidden = hiddenSideTabs(value);
  return sideTabOrder(value).find((id) => !hidden.has(id)) ?? SIDE_TABS[0];
}
