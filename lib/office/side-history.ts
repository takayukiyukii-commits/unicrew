import { stampedName } from "./agents";
import { canCopyInstruction } from "./conversation-fork";
import type { Office } from "./types";

// 同じプロジェクト内の、明示的につながった二つの会話だけ。旧データは名前から推測しない。
function linked(main: Office, side: Office) {
  const origin = side.sideOrigin;
  return !!origin && main.id !== side.id && origin.id === main.id && Number.isFinite(main.createdAt) &&
    origin.createdAt === main.createdAt && main.folderVisit === origin.folderVisit && !side.folderVisit &&
    !main.worktree && !side.worktree && !!main.workspace && main.workspace === side.workspace &&
    main.localBranch?.current === side.localBranch?.current;
}

export function adjacentConversations(office: Office, list: Office[]) {
  if (new Set(list.map((item) => item.id)).size !== list.length) return [];
  return list.flatMap<{ other: Office; origin: boolean }>((item) => {
    if (linked(item, office)) return [{ other: item, origin: true }];
    if (linked(office, item)) return [{ other: item, origin: false }];
    return [];
  });
}

/** 右の一覧は、元の会話と同じ保存世代でつながる枝だけ。名前やフォルダーの一致から推測しない。 */
export function relatedConversations(current: Office, list: Office[]) {
  const byId = new Map(list.map(o => [o.id, o]));
  const links = new Map<Office, Office[]>();
  if (byId.size !== list.length || byId.get(current.id) !== current) return [];
  for (const child of list) {
    const parent = child.sideOrigin && byId.get(child.sideOrigin.id);
    if (parent && linked(parent, child)) {
      const children = links.get(parent) ?? [];
      children.push(child);
      links.set(parent, children);
    }
  }
  const visited = new Set<Office>();
  let root = current;
  while (root.sideOrigin) {
    const parent = byId.get(root.sideOrigin.id);
    if (!parent || !linked(parent, root)) break;
    if (visited.has(parent)) return [];
    visited.add(root);
    root = parent;
  }
  const rows = [{ office: root, depth: 0 }];
  // 幅優先。同じ深さでは保存順を保ち、未読の解除で位置を飛ばさない。
  for (let i=0; i<rows.length; i++) {
    const {office, depth} = rows[i];
    for (const child of links.get(office) ?? []) rows.push({ office: child, depth: depth + 1 });
  }
  return rows;
}

export function quoteIntoDraft(draft: string, selection: string) {
  if (!canCopyInstruction(selection)) return null;
  const text = selection.trim().split(/\r\n?|\n/).map((line) => "> " + line).join("\n");
  const result = (draft ? draft + "\n\n" : "") + text + "\n";
  return canCopyInstruction(result) ? result : null;
}

/** 文だけでは中身が見えない公開物（図と道具の画面）。途中経過や JSON は、文がそのまま全部。 */
export function needsWindow(line: { publication?: { form?: string } | null }): { card?: true } {
  return ["app", "html"].includes(line.publication?.form ?? "") ? { card: true } : {};
}

// 表示する本文だけを取り出す。セッションや道具の記録、許可、未送信の指示は扱わない。
export function displayHistory(raw: string | null | undefined, id: string) {
  if (raw === null) return [];
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw);
    if (saved?.officeId !== id || !Array.isArray(saved.log)) return null;
    const rows: { id: string; agent?: string; provider?: string; text: string; user: boolean; system: boolean; unconfirmed: boolean; card?: true }[] = [];
    for (const line of saved.log.slice(-200)) {
      if (line?.workOnly || !["boss", "lead", "question", "system"].includes(line?.kind) ||
          typeof line.id !== "string" || typeof line.text !== "string" || !line.text.trim()) continue;
      rows.push({ id: line.id, ...(line.agent ? { agent: stampedName(line.agent), provider: line.agent.provider } : {}), text: line.text, ...needsWindow(line), user: line.kind === "boss", system: line.kind === "system",
        unconfirmed: line.kind === "boss" && (line.instruction === false ||
          line.steering === "unknown" || line.steering === "sending") });
    }
    return rows;
  } catch {
    return null;
  }
}
