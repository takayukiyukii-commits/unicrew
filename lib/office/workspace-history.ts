import { canQuoteLine } from "./shareable";
import { t } from "../i18n";
import { projectLabel } from "../project-label";
import { sameConversations } from "../worktree-cleanup";
import { groupList } from "./topic-tools";
import { activity, arrangement, storedActivity } from "./conversation-list";
import { BOSS_PREFIX } from "./engine";
import { groupProjects } from "./projects";
import { loadOffices, savedConversation } from "./store";
import { invalid, refused, shareData, type ToolResult } from "./tool-review";
import type { BossMessage, Office, OfficeRun } from "./types";
import { integer, offerRows, only, shareable, threadHandle, threadTarget, visibleName, type WorkspaceTool } from "./workspace-scope";

// ほかの会話を開かず、記録された主会話の発言だけを取る。個別相談、引継ぎ、未送信、承認と道具の出力は対象外。
function records(target: Office) {
  const raw = savedConversation(target);
  if (raw === undefined) return;
  const messages: { speaker: "user" | "assistant"; text: string }[] = [];
  if (raw !== null) {
    let saved: Partial<OfficeRun>;
    try { saved = JSON.parse(raw); } catch { return; }
    if (saved?.officeId !== target.id || !Array.isArray(saved.log) ||
        (saved.pending !== undefined && (!Array.isArray(saved.pending) || saved.pending.some((s) => typeof s !== "string")))) return;
    const unsent = new Set(saved.pending?.map((s) => s.startsWith(BOSS_PREFIX) ? s.slice(BOSS_PREFIX.length) : s));
    for (const entry of saved.log.slice().reverse() as BossMessage[]) {
      if (!entry || entry.workOnly || entry.publication || entry.manualAttachment || entry.stopped ||
          entry.handoffDraft || entry.steering === "sending" || entry.steering === "unknown") continue;
      if (entry.kind !== "lead" && !(entry.kind === "boss" && entry.instruction === true && !unsent.has(entry.text))) continue;
      if (canQuoteLine(target,entry)) messages.push({ speaker: entry.kind === "lead" ? "assistant" : "user", text: entry.text });
    }
  }
  return { messages, unchanged: () => savedConversation(target) === raw };
}

export async function historyTool(tool: WorkspaceTool, members: Office[]): Promise<ToolResult> {
  const { action, arguments: args } = tool.call;
  const offset = args.offset ?? 0;
  if (!integer(offset, 0, 100_000)) return invalid();
  const title = (part: string) => t("toolReview." + part, undefined, tool.locale);
  const handles: [string, Office][] = [];
  const identify = (o: Office) => {
    const thread = threadHandle(tool.scope, o, tool.office);
    handles.push([thread, o]);
    return { thread, title: visibleName(o.name) };
  };
  if (action === "project_list") {
    if (!only(args, ["offset"])) return invalid();
    const saved = loadOffices();
    const summary = () => groupProjects(saved).map((p, index) => ({
      name: visibleName(projectLabel(p.workspace) ?? p.workspace?.split(/[\\/]/).filter(Boolean).at(-1) ?? "Project " + (index + 1)),
      conversations: p.conversations.length, current: p.conversations.some((c) => c.id === tool.office.id),
    }));
    const rows = summary();
    const data = { projects: rows.slice(offset, offset + 20), nextOffset: rows.length > offset + 20 ? offset + 20 : null };
    const result = await shareData(tool, title("projects"), data);
    return sameConversations(saved, loadOffices()) && JSON.stringify(rows) === JSON.stringify(summary()) ? result : refused();
  }
  if (action === "thread_list") {
    if (!only(args, ["offset","allProjects"]) || args.allProjects!==undefined&&typeof args.allProjects!=="boolean") return invalid();
    if (args.allProjects) return groupList(tool,members,offset);
    const page = members.slice(offset, offset + 20);
    const revisions = page.map(arrangement);
    if (revisions.some((r) => r.failed)) return invalid();
    const conversations = page.map((o, index) => {
      const meta = revisions[index].value;
      const status = o.id === tool.office.id ? activity(o, tool.getRun()) : storedActivity(o);
      return { ...identify(o), status: status.unknown ? "unknown" : status.attention ?? "idle",
        placement: meta.position?.mode ?? "normal", topic: meta.topic && visibleName(meta.topic), groupId:meta.group?.id };
    });
    return offerRows(tool, title("list"), { conversations, nextOffset: members.length > offset + 20 ? offset + 20 : null },
      members, handles, () => page.every((o, i) => arrangement(o).raw === revisions[i].raw));
  }
  if (action === "thread_read") {
    const target = threadTarget(tool, args.thread, members);
    const limit = args.limit ?? 3, start = args.start ?? 0;
    if (!target || target.id === tool.office.id || !only(args, ["thread","offset","limit","start"]) ||
        !integer(limit, 1, 6) || !integer(start, 0, 200_000) || (start > 0 && limit !== 1)) return invalid();
    const source = records(target);
    if (!source) return invalid();
    const size = Math.floor(3100 / limit);
    const messages = source.messages.slice(offset, offset + limit).map(({ speaker, text }, index) => ({
      offset: offset + index, speaker, text: text.slice(start, start + size), nextStart: text.length > start + size ? start + size : null,
    }));
    return offerRows(tool, title("read"), { ...identify(target), messages,
      nextOffset: source.messages.length > offset + limit ? offset + limit : null }, members, handles, source.unchanged);
  }
  if (action === "thread_search") {
    if (!only(args, ["query", "offset"]) || !shareable(args.query, 100) || args.query.trim().length < 2) return invalid();
    const needle = args.query.toLowerCase();
    const others = members.filter((o) => o.id !== tool.office.id);
    const matches = [];
    const checks: (() => boolean)[] = [];
    let unavailable = 0;
    for (const target of others.slice(offset, offset + 10)) {
      const source = records(target);
      if (!source) { unavailable++; continue; }
      const at = source.messages.findIndex((m) => m.text.toLowerCase().includes(needle));
      if (at < 0) continue;
      const message = source.messages[at];
      const start = Math.max(0, message.text.toLowerCase().indexOf(needle) - 60);
      matches.push({ ...identify(target), offset: at, speaker: message.speaker, excerpt: message.text.slice(start, start + 230) });
      checks.push(source.unchanged);
    }
    return offerRows(tool, title("search"), { matches, unavailable, nextOffset: others.length > offset + 10 ? offset + 10 : null },
      members, handles, () => checks.every((check) => check()));
  }
  return invalid();
}
