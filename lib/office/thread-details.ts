// 表示順の保存には、場所・コマンド・会話内容を含めない。
export const sections = [
  "environment", "open", "scripts", "branch", "changes", "repositories", "github",
  "servers", "routines", "threads", "tasks", "usage", "context", "resources",
] as const;
export type DetailSection = (typeof sections)[number];
export type DetailOrder = { order: DetailSection[]; hidden: DetailSection[] };

export function detailsLayout(value?: Partial<DetailOrder>): DetailOrder {
  const order = new Set((Array.isArray(value?.order) ? value.order : []).filter(k => sections.includes(k)));
  for (const k of sections) order.add(k);
  const hidden = sections.filter(k => Array.isArray(value?.hidden) && value.hidden.includes(k));
  return { order: [...order], hidden: hidden.length === sections.length ? [] : hidden };
}

export function changeDetail(layout: DetailOrder, key: DetailSection, action: 1 | -1 | "show") {
  const next = detailsLayout(layout);
  if (action === "show") {
    if (next.hidden.includes(key)) next.hidden = next.hidden.filter(k => k !== key);
    else if (next.hidden.length < sections.length - 1) next.hidden.push(key);
  } else {
    const at = next.order.indexOf(key), to = at + action;
    if (at >= 0 && to >= 0 && to < next.order.length) {
      [next.order[at], next.order[to]] = [next.order[to], next.order[at]];
    }
  }
  return next;
}
