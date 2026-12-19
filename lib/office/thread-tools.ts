import { canQuote } from "./shareable";
import { t } from "../i18n";
import { mcpSession } from "../agent-mcp";
import { withRoutineTurn } from "../routine-delivery";
import { reviewedTeam } from "../routine-review";
import { addFiles, transferLimit, attachmentTarget, withinAttachmentLimit, type Attachment } from "./attachments";
import { agentName } from "./agents";
import { staffChoice } from "./model-options";
import { commandInput } from "./composer-command";
import { activity, storedActivity } from "./conversation-list";
import { taskFor, taskSnapshot } from "./delegated-task";
import { autoLevelOf } from "./engine";
import { currentStops, forceStop, hasPendingStop } from "./session-stop";
import { savedConversation } from "./store";
import { dataAnswer, invalid, refused, shareData, type ToolResult } from "./tool-review";
import type { Office } from "./types";
import { integer, only, sameMembers, shareable, threadTarget, type WorkspaceTool } from "./workspace-scope";

export const THREAD_ACTIONS = ["attachment_prepare_upload","attachment_discard","thread_send_attachments",
  "thread_send","thread_wait","thread_interrupt","thread_force_stop","background_wait"];

async function stage(tool: WorkspaceTool): Promise<ToolResult> {
  const args = tool.call.arguments;
  const uploads = tool.scope.uploads ??= new Map<string,Attachment>();
  if (tool.call.action === "attachment_discard") {
    return only(args, ["upload"]) && typeof args.upload === "string" && uploads.delete(args.upload)
      ? [true, "Discarded."] : invalid();
  }
  if (uploads.size >= transferLimit || !only(args,["name","content"])) return invalid();
  const picked: { file?: File | null } = {};
  const synthetic = args.name !== undefined || args.content !== undefined;
  if (synthetic) {
    if (!canQuote(tool.office,args.name,255) || !canQuote(tool.office,args.content,12_000) || /\.(jpe?g|png)$/i.test(args.name)) return invalid();
    picked.file = new File([args.content],args.name,{type:"text/plain"});
  } else if (!await tool.review("pick", t("toolReview.pickFile",undefined,tool.locale),
      t("toolReview.pickNotice",undefined,tool.locale), { choose: (file) => { picked.file = file; } })) return refused();
  if (!tool.current() || !picked.file || !canQuote(tool.office,picked.file.name,255)) return refused();
  let file: Attachment;
  try {
    file = (await addFiles([], [picked.file]))[0];
  } catch (error) {
    console.warn("添付を読み込めませんでした", error instanceof Error ? error.name : "file");
    return [false, "Invalid file, unsupported type or too large. No attachment prepared."];
  }
  if (file.kind === "text" && !canQuote(tool.office,file.body,48_000)) return refused();
  if (synthetic && !await tool.review("pick",t("toolReview.stageText",undefined,tool.locale),
    t("toolReview.pickNotice",undefined,tool.locale),{files:[file]})) return refused();
  if (!tool.current() || !withinAttachmentLimit([...uploads.values(),file])) return refused();
  const upload = crypto.randomUUID();
  uploads.set(upload,file);
  return dataAnswer({ upload });
}

export function destination(target: Office) {
  const lead = target.staff.find((s) => s.lead);
  if (!lead || target.staff.filter((s) => s.lead).length !== 1 || !target.workspace || target.legacy ||
      !shareable(target.name,240) || !shareable(target.workspace,2048) || !shareable(agentName(target,lead),240)) return;
  const { model, effort } = staffChoice(lead) ?? {};
  if (model && !shareable(model,240)) return;
  return { conversation: target.name, workspace: target.workspace, lead: agentName(target,lead), provider: lead.provider,
    model, effort, permissions: autoLevelOf(target) };
}

async function send(tool: WorkspaceTool, members: Office[], target: Office): Promise<ToolResult> {
  const { action, arguments: args } = tool.call;
  const attached = action === "thread_send_attachments";
  if (!tool.send || !only(args, attached ? ["thread","text","uploads"] : ["thread","text"]) ||
      !canQuote(tool.office,args.text,4000) || commandInput(args.text.trim())) return invalid();
  const text = args.text.trim();
  const keys = attached ? args.uploads : [];
  if (!Array.isArray(keys) || (attached && !keys.length) || keys.length > transferLimit || new Set(keys).size !== keys.length) return invalid();
  const files: Attachment[] = [];
  for (const key of keys) {
    const file = typeof key === "string" && tool.scope.uploads?.get(key);
    if (!file) return invalid();
    files.push(file);
  }
  const where = destination(target);
  const team = reviewedTeam(target, tool.settings());
  const raw = savedConversation(target);
  const lead = target.staff.find((s) => s.lead);
  if (!where || !lead || !team || raw === undefined || (attached && (!withinAttachmentLimit(files) ||
      !attachmentTarget(target,lead.id,"subscription")))) return invalid();
  const ready = () => {
    const state = storedActivity(target);
    return sameMembers(tool,members) && savedConversation(target) === raw && !state.unknown && !state.attention &&
      !hasPendingStop(target.id) && !tool.observe?.(target) && reviewedTeam(target,tool.settings()) === team &&
      mcpSession(target,lead.provider)?.extra.length === 0 && keys.every((key,i) => tool.scope.uploads?.get(key) === files[i]);
  };
  if (!ready()) return invalid();
  if (!await tool.review("send", t("toolReview.threadSend",undefined,tool.locale),
    JSON.stringify({ ...where, text }, null, 2), { files })) return refused();
  return withRoutineTurn((opened) => {
    if (!opened || opened.includes(target.id) || !ready() || !tool.send?.(target,raw,text,files)) return refused();
    for (const key of keys) tool.scope.uploads?.delete(key);
    return dataAnswer({ thread:args.thread, started:true, attachments:files.length });
  });
}

/** この接続で発生したコマンドだけを対象に、終了を待つかどうかの印を付ける。 */
function waitOnCommands(tool: WorkspaceTool): ToolResult {
  const args = tool.call.arguments;
  const ids = args.taskIds;
  const waiting = args.waiting ?? true;
  if (!only(args, ["taskIds", "waiting", "needsUserAction"]) || !Array.isArray(ids) ||
      !ids.length || ids.length > 20 || new Set(ids).size !== ids.length ||
      !ids.every(id => typeof id === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/.test(id)) ||
      (args.waiting !== undefined && typeof args.waiting !== "boolean") ||
      (args.needsUserAction !== undefined && typeof args.needsUserAction !== "boolean") ||
      (!waiting && args.needsUserAction)) return invalid();
  const { staff, office } = tool;
  const run = tool.getRun();
  const state = run?.staff[staff.id];
  if (!tool.current() || !staff.lead || staff.provider !== "claude" || run?.officeId !== office.id ||
      !state?.started || state.status !== "working" || state.compaction || state.planning) return refused();
  const commands = new Set(state.providerTasks?.filter(task => task.command).map(task => task.id));
  const matched = ids.filter(id => commands.has(id));
  const unmatched = ids.filter(id => !commands.has(id));
  if (matched.length) {
    const wait = waiting ? args.needsUserAction ? "user" as const : "working" as const : "released" as const;
    const providerTasks = state.providerTasks?.map(task => matched.includes(task.id) ? { ...task, wait } : task);
    if (!tool.save(run, { ...run, staff: { ...run.staff, [staff.id]: { ...state, providerTasks } } })) return refused();
  }
  return dataAnswer({ matched, unmatched });
}

async function wait(tool: WorkspaceTool, members: Office[], target?: Office): Promise<ToolResult> {
  const args = tool.call.arguments;
  const seconds = args.seconds ?? 10;
  if (!integer(seconds,0,30) || !only(args,[target ? "thread" : "taskId","seconds"])) return invalid();
  const end = Date.now() + seconds * 1000;
  for (;;) {
    if (!tool.current()) return refused();
    let status: string;
    if (target) {
      const live = tool.observe?.(target);
      const state = live ? activity(target, live.run) : storedActivity(target);
      status = state.unknown ? "unknown" : hasPendingStop(target.id) ? "stopping" : state.attention ?? "idle";
    } else {
      const run = tool.getRun();
      if (!run || typeof args.taskId !== "string") return invalid();
      const found = taskFor(tool.office,run,args.taskId);
      const snap = found && taskSnapshot(tool.office,run,found.member);
      if (!snap) return invalid();
      status = snap.state;
    }
    const left = end - Date.now();
    if (left <= 0 || (status !== "working" && status !== "stopping")) {
      if (!sameMembers(tool,members)) return refused();
      const data = { ...(target ? { thread:args.thread } : { taskId:args.taskId }), status,
        timedOut: left <= 0 && (status === "working" || status === "stopping") };
      if (!target) return dataAnswer(data);
      const result = await shareData(tool, t("toolReview.threadWait",undefined,tool.locale), data);
      return sameMembers(tool,members) ? result : refused();
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(1000,left)));
  }
}

export async function threadAction(tool: WorkspaceTool, members: Office[]): Promise<ToolResult> {
  const { action, arguments: args } = tool.call;
  if (action === "attachment_prepare_upload" || action === "attachment_discard") return stage(tool);
  if (action === "background_wait") return "taskIds" in args ? waitOnCommands(tool) : wait(tool,members);
  const target = threadTarget(tool,args.thread,members);
  if (!target || target.id === tool.office.id) return invalid();
  if (action === "thread_wait") return wait(tool,members,target);
  if (action === "thread_send" || action === "thread_send_attachments") return send(tool,members,target);
  if (!only(args,["thread"]) || !shareable(target.name,240)) return invalid();
  if (action === "thread_interrupt") {
    const job = tool.observe?.(target);
    if (!job) return invalid();
    const detail = JSON.stringify({ conversation:target.name, workspace:target.workspace,
      requestsWaiting:job.run.pending?.length ?? 0, requestsPaused:job.run.pausedRequests?.length ?? 0,
      active:target.staff.filter((s) => job.run.staff[s.id]?.started).map((s) => agentName(target,s)) },null,2);
    if (!shareable(detail) || !await tool.review("change",t("toolReview.threadStop",undefined,tool.locale),detail) ||
        !sameMembers(tool,members) || !job.interrupt()) return refused();
    return dataAnswer({ stopRequested:true });
  }
  if (action !== "thread_force_stop") return invalid();
  const tickets = currentStops().filter((ticket) => ticket.officeId === target.id && (ticket.phase === "slow" || ticket.phase === "failed"));
  if (!tickets.length) return invalid();
  const detail = JSON.stringify({ conversation:target.name, staff:tickets.map((ticket) => ticket.name) },null,2);
  if (!shareable(detail) || !await tool.review("change",t("toolReview.threadForce",undefined,tool.locale),detail) ||
      !sameMembers(tool,members) || !tickets.every((ticket) => currentStops().includes(ticket))) return refused();
  return dataAnswer({ requested:tickets.filter(forceStop).length, total:tickets.length });
}
