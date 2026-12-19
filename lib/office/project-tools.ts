// T3 Code 64fe9a63 apps/server/src/mcp/toolkits/project/tools.ts の読み取りと変更を分離。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import type { AppSettings } from "../types";
import type { Office } from "./types";
import { knownAgent } from "./agents";
import { validTitle } from "./thread-title";
import { groupProjects } from "./projects";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { sameConversations } from "../worktree-cleanup";
import { arrangement, tagKey, validTopic, type Revision } from "./conversation-list";
import { labelRaw, parseProjectLabel } from "../project-label";
import { projectTarget } from "../project-preferences";
import { projectKey } from "../project-settings";

export type ProjectProposal = {
  source: Office; members: Office[]; action: "create" | "rename" | "register" | "import" | "label" | "close" | "topic"; title: string;
  beforeLabel?: string | null; beforeTopic?: Revision; cloneUrl?: string;
};
export function projectEnabled(s: Pick<AppSettings, "projectTools" | "conversationTools">) {
  return s.conversationTools === true && s.projectTools === true;
}

// プロジェクトの識別子はフォルダ名を含む。AIにはパス、内部ID、履歴、手順を渡さない。
export function currentProject(source: Office, offices: Office[]) {
  const matches = offices.filter((o) => o.id === source.id);
  if (!sameConversations(matches, [source])) return null;
  const members = groupProjects(offices).find((p) => p.conversations.includes(matches[0]))?.conversations;
  if (!members || new Set(members.map((o) => o.id)).size !== members.length) return null;
  return members;
}

export function projectPage(source: Office, members: Office[], args: Record<string, unknown>) {
  const offset = Object.hasOwn(args, "offset") ? args.offset : 0;
  if (Object.keys(args).some((k) => k !== "offset") || typeof offset !== "number" ||
      !Number.isSafeInteger(offset) || offset < 0 || offset >= members.length) return null;
  const page = members.slice(offset, offset + 20);
  return JSON.stringify({
    conversations: page.map((o) => ({ title: o.name.slice(0, 120), current: o.id === source.id, topic: arrangement(o).value.topic })),
    nextOffset: offset + page.length < members.length ? offset + page.length : null,
  });
}

export function projectProposal(source: Office, members: Office[], args: Record<string, unknown>): ProjectProposal | null {
  const { action, title } = args;
  if (action === "close") {
    if (Object.keys(args).length !== 1 || !projectTarget(source) ||
        !members.some((o) => o.id === source.id)) return null;
    return { source, members, action, title: source.name };
  }
  if (Object.keys(args).length !== 2 || (action !== "create" && action !== "rename" && action !== "register" && action !== "import" && action !== "label" && action !== "topic") ||
      typeof title !== "string" || validTitle(title) !== title || !members.some((o) => o.id === source.id)) return null;
  if (action === "label") {
    const target = projectTarget(source);
    if (!target) return null;
    const beforeLabel = labelRaw(target.root);
    const current = parseProjectLabel(beforeLabel);
    if (!current || current.label === title) return null;
    return { source, members, action, title, beforeLabel };
  }
  if (action === "topic") {
    if (!validTopic(title)) return null;
    const beforeTopic = arrangement(source);
    if (beforeTopic.failed || tagKey(beforeTopic.value.topic ?? "") === tagKey(title)) return null;
    return { source, members, action, title, beforeTopic };
  }
  if ((action === "create" || action === "import") && (!source.workspace || source.worktree || source.parkedWorktree)) return null;
  if (action !== "register" && members.some((o) => o.name.trim().normalize("NFC").toLowerCase() === title.toLowerCase())) return null;
  return { source, members, action, title };
}

export function prepareProjectChange(proposal: ProjectProposal, source: Office, saved: Office[], folder: string | null, now: number) {
  const { action, title } = proposal;
  if (action === "close") return null; // 登録解除は別途、全会話と予約・別窓を確認する。
  const members = currentProject(source, saved);
  if (!members || !sameConversations([proposal.source], [source]) || !sameConversations(members, proposal.members) ||
      !projectProposal(source, members, { action, title })) return null;
  if (action === "label") {
    const target = projectTarget(source);
    if (!target || proposal.beforeLabel === undefined || labelRaw(target.root) !== proposal.beforeLabel) return null;
    return source;
  }
  if (action === "topic") {
    if (!proposal.beforeTopic || arrangement(source).raw !== proposal.beforeTopic.raw) return null;
    return source;
  }
  if (action === "rename") return { ...source, name: title, updatedAt: now };
  const workspace = action === "register" ? folder : source.workspace;
  if (!workspace?.trim()) return null;
  if (action === "register") {
    // この値は本人が選んだフォルダだけ。AIの引数からは受け取らない。
    const key = (s: string) => projectKey(s, { caseInsensitive: true });
    if (saved.some((o) => [o.workspace, o.worktree?.root, o.worktree?.source, o.parkedWorktree?.root]
      .some((path) => path && key(path) === key(workspace)))) return null;
  }
  const provider = source.staff.find((s) => s.lead)?.provider;
  if (!provider || !knownAgent(provider)) return null;
  const next = buildOffice({ name: title, workspace, provider, template: OFFICE_TEMPLATES[0], now });
  // 新規の会話は標準の構成。元の個別手順、履歴、権限、予約や接続は引き継がない。
  return { ...next, id: crypto.randomUUID().replaceAll("-", "").slice(0, 24), autoLevel: "ask" as const, autoMode: false };
}
