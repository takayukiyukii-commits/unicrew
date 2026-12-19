import { t } from "../i18n";
import { workspaceStatus, worktreePlaces } from "../tauri";
import type { AppSettings } from "../types";
import { groupAction } from "./topic-tools";
import { arrangement, keepReceipt, positionFor, reviseAll, storedActivity } from "./conversation-list";
import { BOSS_PREFIX, step } from "./engine";
import { ORGANIZE, type Choice } from "./organize";
import { currentProject } from "./project-tools";
import { loadOffices } from "./store";
import { invalid, refused, shareData, type ToolResult } from "./tool-review";
import { safeBranch } from "./turn-context";
import type { Office } from "./types";
import { historyTool } from "./workspace-history";
import { SCHEDULE_ACTIONS, scheduleAction } from "./schedule-tools";
import { workflowAction } from "./workflow-tools";
import { THREAD_ACTIONS, threadAction } from "./thread-tools";
import { LAUNCH_ACTIONS, launchAction } from "./launch-tools";
import { pendingRequest } from "./pending-request";
import { DEVICE_ACTIONS, deviceAction } from "./device-tools";
import { PREVIEW_ACTIONS, previewAction } from "./preview-tools";
import { GITHUB_ACTIONS, githubAction } from "./github-tools";
import { SERVER_ACTIONS, serverAction } from "./server-tools";
import { feedbackAction } from "./feedback-tool";
import { requestPrivateEntry } from "./private-entry";
import { integer, only, sameMembers, shareable, threadTarget, type WorkspaceTool } from "./workspace-scope";

import { linkAction, LINK_ACTIONS } from "./link-tools";

const history = ["project_list","thread_list","thread_read","thread_search"];
export const WORKSPACE_ACTIONS = [...history, ...LINK_ACTIONS, ...THREAD_ACTIONS, ...LAUNCH_ACTIONS, ...SCHEDULE_ACTIONS, ...DEVICE_ACTIONS, ...PREVIEW_ACTIONS, ...GITHUB_ACTIONS, ...SERVER_ACTIONS, "feedback", "request_secret", "pending_request", "workflow", "workflow_stop", "thread_organize", "thread_group", "queue", "worktree_list", "worktree_status"];
export const workspaceEnabled = (s: AppSettings) => s.conversationTools === true && s.workspaceTools === true;

async function organize(tool: WorkspaceTool, members: Office[]): Promise<ToolResult> {
  const args=tool.call.arguments;
  const keys=[args.thread];
  const placement = args.placement as Choice | "stored";
  if (!only(args, ["thread","placement"]) || (placement !== "stored" && !ORGANIZE.includes(placement))) return invalid();
  const changes = [], detail = [];
  const time = Date.now();
  const hiding = placement !== "normal" && placement !== "pinned";
  const targets = [];
  for (const key of keys) {
    const target = threadTarget(tool, key, members);
    if (!target || !shareable(target.name, 240)) return invalid();
    const before = arrangement(target);
    if (before.failed) return invalid();
    if (hiding && target.id !== tool.office.id) {
      const state = storedActivity(target);
      if (state.unknown || state.attention) return invalid();
    }
    const value = { ...before.value };
    value.position = positionFor(placement, time, tool.settings());
    value.unread = undefined;
    detail.push({ title: target.name, thread: key,
      before: before.value.position?.mode ?? "—",
      after: value.position?.mode ?? "—",
      ...(value.position?.until && { until: new Date(value.position.until).toLocaleString(tool.locale) }) });
    changes.push({ before, value });
    targets.push(target);
  }
  if (!await tool.review("change", t("toolReview.organize", undefined, tool.locale), JSON.stringify(detail, null, 2)) ||
      !sameMembers(tool, members)) return refused();
  if (hiding && targets.some((o) => {
    if (o.id === tool.office.id) return false;
    const state = storedActivity(o);
    return state.unknown || state.attention;
  })) return invalid();
  const result = reviseAll(changes);
  if (!result) return [false, "Could not save the selection. Inspect the conversation list before any further changes."];
  keepReceipt({ changes: result, unfolded: [] });
  return [true, JSON.stringify({ changed: result.length })];
}

async function queueTool(tool: WorkspaceTool): Promise<ToolResult> {
  const args = tool.call.arguments;
  const { action, index, text } = args;
  const queue = tool.getRun()?.pending;
  const eligible = (line: string) => line.startsWith(BOSS_PREFIX) && shareable(line.slice(BOSS_PREFIX.length), 4000);
  if (action === "list") {
    if (!only(args, ["action"])) return invalid();
    const data = (queue ?? []).map((line, i) => eligible(line) ? { index: i + 1, preview: line.slice(BOSS_PREFIX.length, BOSS_PREFIX.length + 100),
      truncated: line.length > BOSS_PREFIX.length + 100 } : { index: i + 1, editable: false });
    delete tool.scope.queue;
    const result = await shareData(tool, t("toolReview.queue", undefined, tool.locale), { pending: data });
    if (!result[0] || tool.getRun()?.pending !== queue) return refused();
    tool.scope.queue = queue;
    return result;
  }
  if (!queue || queue !== tool.scope.queue || !integer(index, 1, queue.length) || !eligible(queue[index - 1]) ||
      (action !== "up" && action !== "down" && action !== "remove" && action !== "edit") ||
      !only(args, action === "edit" ? ["action","index","text"] : ["action","index"]) ||
      (action === "edit" && !shareable(text, 4000))) return invalid();
  delete tool.scope.queue;
  const other = action === "up" ? index - 2 : action === "down" ? index : -1;
  if ((action === "up" || action === "down") && (!queue[other] || !eligible(queue[other]))) return invalid();
  const detail = { action, index, before: queue[index - 1].slice(BOSS_PREFIX.length), after: typeof text === "string" ? text.trim() : undefined,
    swapWith: other < 0 ? undefined : queue[other].slice(BOSS_PREFIX.length) };
  if (!await tool.review(action === "remove" ? "remove" : "change", t("toolReview.queueChange", undefined, tool.locale), JSON.stringify(detail, null, 2))) return refused();
  const before = tool.getRun();
  if (!tool.current() || !before || before.pending !== queue) return refused();
  const edited = step(before, tool.office, { t: "revise_queue", queue, change: action, index: index - 1,
    ...(typeof text === "string" && { text }), at: Date.now() }, tool.locale);
  if (edited.effects.length || edited.run.pending === queue || !edited.run.pending ||
      !tool.save(before, edited.run)) return invalid();
  return [true, "Updated the queued request. Read the queue again before any other change."];
}

async function worktreeTool(tool: WorkspaceTool, members: Office[]): Promise<ToolResult> {
  const { action, arguments: args } = tool.call;
  const workspace = tool.office.workspace;
  if (!workspace) return invalid();
  const title = t("toolReview.workspace", undefined, tool.locale);
  const branch = (raw: unknown) => shareable(raw, 220) ? safeBranch(raw) ?? "[withheld]" : null;
  if (action === "worktree_list") {
    const offset = args.offset ?? 0;
    if (!integer(offset, 0, 100_000) || !only(args, ["offset"])) return invalid();
    const rows = await worktreePlaces(workspace);
    const worktrees = rows.slice(offset, offset + 16).map((row) => ({
      branch: branch(row.branch), main: row.main, current: row.current, detached: row.detached, locked: row.locked,
      head: row.head && /^[0-9a-f]{12}$/i.test(row.head) ? row.head : null, prunable: row.prunable, bare: row.bare,
    }));
    return sameMembers(tool, members) ? shareData(tool, title, { worktrees,
      nextOffset: rows.length > offset + 16 ? offset + 16 : null }) : refused();
  }
  if (!only(args, [])) return invalid();
  const { history, paths, truncated } = await workspaceStatus(workspace);
  const comparison = history?.comparison;
  const snapshot = { branch: branch(history?.branch), separate: !!tool.office.worktree,
    comparison: comparison ? { base: branch(comparison.base), ahead: comparison.ahead, behind: comparison.behind } : null,
    files: paths.length, staged: paths.filter((p) => p.staged).length, working: paths.filter((p) => p.working).length, truncated };
  return sameMembers(tool, members) ? shareData(tool, title, snapshot) : refused();
}

export async function workspaceAction(tool: WorkspaceTool): Promise<ToolResult> {
  if (!tool.current() || !workspaceEnabled(tool.settings()) || !WORKSPACE_ACTIONS.includes(tool.call.action)) return refused();
  const members = currentProject(tool.office, loadOffices());
  if (!members) return invalid();
  const { action } = tool.call;
  if (history.includes(action)) return historyTool(tool, members);
  if (THREAD_ACTIONS.includes(action)) return threadAction(tool, members);
  if (action === "pending_request") return pendingRequest(tool,members);
  if (DEVICE_ACTIONS.includes(action)) return deviceAction(tool,members);
  if (PREVIEW_ACTIONS.includes(action)) return previewAction(tool,members);
  if (GITHUB_ACTIONS.includes(action)) return githubAction(tool,members);
  if (SERVER_ACTIONS.includes(action)) return serverAction(tool,members);
  if (action === "feedback") return feedbackAction(tool, members);
  if (action === "request_secret") return requestPrivateEntry(tool, members);
  if (LINK_ACTIONS.includes(action)) return linkAction(tool, members);
  if (LAUNCH_ACTIONS.includes(action)) return launchAction(tool, members);
  if (SCHEDULE_ACTIONS.includes(action)) return scheduleAction(tool, members);
  if (action === "workflow" || action === "workflow_stop") return workflowAction(tool, members);
  if (action === "thread_group") return groupAction(tool, members);
  if (action === "thread_organize") return organize(tool, members);
  if (action === "queue") return queueTool(tool);
  if (action === "worktree_list" || action === "worktree_status") return worktreeTool(tool, members);
  return invalid();
}
