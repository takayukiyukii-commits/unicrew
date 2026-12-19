// 会話から扱えるのは、この会話・作業場所に送り先を固定した予定。別の窓で確認中の予定には触れない。
import { t } from "../i18n";
import { deliveryGate, withRoutineTurn } from "../routine-delivery";
import { reviewedTeam } from "../routine-review";
import { sameTarget, targetOf } from "../routine-target";
import { initialLastFiredDay, markFired, newRoutineId, nextRunAt, onceAt, routineSnapshot, saveRoutines,
  type Routine, type RoutinePlan } from "../routines";
import { validText } from "../workflow";
import { sendBossInstruction } from "./boss-bus";
import { commandInput } from "./composer-command";
import { autoLevelOf } from "./engine";
import { loadOffices } from "./store";
import { invalid, refused, shareData, type ToolResult } from "./tool-review";
import { integer, only, sameMembers, shareable, visibleName, type WorkspaceTool } from "./workspace-scope";
import type { Office } from "./types";

export const SCHEDULE_ACTIONS = ["schedule_task", "list_scheduled_tasks", "delete_scheduled_task", "run_scheduled_task_now"];

export function routinePlan(args: Record<string, unknown>, now: Date): RoutinePlan | null {
  const { frequency: type, hour, minute, everyHours, days, date } = args;
  const base = ["frequency","name","task"];
  if (type === "interval") return only(args, [...base,"everyHours"]) && integer(everyHours, 1, 24)
    ? { type, everyHours, hour:0, minute:0 } : null;
  if (!integer(hour,0,23) || !integer(minute,0,59)) return null;
  const timed = [...base,"hour","minute"];
  if (type === "weekly" && only(args, [...timed,"days"]) && typeof days === "string" && /^[0-6](?:,[0-6]){0,6}$/.test(days)) {
    const selected = days.split(",").map(Number);
    return new Set(selected).size === selected.length ? { type, hour, minute, days:selected.sort() } : null;
  }
  if (type === "once" && typeof date === "string" && only(args, [...timed,"date"]) &&
      (onceAt(date,hour,minute)?.getTime() ?? 0) > now.getTime()) return { type, hour, minute, date };
  return (type === "daily" || type === "weekdays") && only(args,timed) ? { type, hour, minute } : null;
}

function scheduleForDisplay(row: Routine, now: Date) {
  const { type, date, hour, minute, everyHours, days } = row.schedule;
  return { name: visibleName(row.label), enabled: row.enabled, frequency: type ?? "daily",
    ...(type === "interval" ? { everyHours } : { time: String(hour).padStart(2,"0") + ":" + String(minute).padStart(2,"0") }),
    ...(type === "once" && { date }), ...(type === "weekly" && { days }), nextUtc: nextRunAt(row, now)?.toISOString() ?? null };
}

const oneWindow = (opened: readonly string[] | undefined, id: string) =>
  opened?.filter((name) => name === id).length === 1;
const unchanged = (snapshot: string) => routineSnapshot()?.stamp === snapshot;
const equal = (a: Routine, b: Routine) => JSON.stringify(a) === JSON.stringify(b);
function matching(tool: WorkspaceTool, row: Routine) {
  return !!row.target && sameTarget(row.target, targetOf(tool.office));
}

function queueRun(tool: WorkspaceTool, item: Routine, team: string) {
  return tool.afterRequest?.(tool.office, {
    label: item.label, success: "toolReview.started", failure: "toolReview.laterFailed",
    apply: (current) => withRoutineTurn((opened) => {
      const saved = loadOffices().find((o) => o.id === tool.office.id);
      const list = routineSnapshot()?.rows;
      const row = list?.find((r) => r.id === item.id);
      if (!current() || !saved || !list || !row?.target || !equal(row,item) || !matching(tool,row) ||
          !oneWindow(opened, saved.id) || !sameTarget(row.target, targetOf(saved)) ||
          reviewedTeam(saved,tool.settings()) !== team || (row.reviewedTeam && row.reviewedTeam !== team)) return false;
      const gate = deliveryGate(markFired(list, row.id), opened, row, true);
      gate.reviewedTeam = team;
      return sendBossInstruction(row.prompt, row.target, gate) === "accepted";
    }),
  });
}

export async function scheduleAction(tool: WorkspaceTool, members: Office[]): Promise<ToolResult> {
  const { action, arguments: args } = tool.call;
  const { office, scope, locale } = tool;
  const state = routineSnapshot();
  const target = targetOf(office);
  if (!target || !state) return [false, "The target or existing schedule records are unavailable. Nothing changed."];
  const now = new Date();
  if (action === "list_scheduled_tasks") {
    const offset = args.offset ?? 0;
    if (!only(args, ["offset"]) || !integer(offset,0,100_000)) return invalid();
    const mine = state.rows.filter((r) => matching(tool,r));
    const handles = new Map<string,Routine>();
    const tasks = mine.slice(offset,offset+12).map((row) => {
      const schedule = crypto.randomUUID();
      handles.set(schedule,row);
      return { schedule, ...scheduleForDisplay(row,now) };
    });
    const data = { tasks, nextOffset:mine.length > offset + 12 ? offset+12 : null };
    const result = await shareData(tool, t("toolReview.routines",undefined,locale), data);
    if (!result[0] || !sameMembers(tool,members) || !unchanged(state.stamp)) return refused();
    scope.schedules = handles;
    return result;
  }
  const team = reviewedTeam(office,tool.settings());
  const heading = { conversation:office.name, folder:office.workspace, provider:tool.staff.provider, approval:autoLevelOf(office) };
  let next: Routine[] = [];
  if (action === "schedule_task") {
    const { name, task } = args;
    const plan = routinePlan(args,now);
    if (!team || !plan || !shareable(name,80) || !validText(name,80) || /[\t\n]/.test(name) ||
        !shareable(task,4000) || !validText(task,4000) || commandInput(task.trim())) return invalid();
    if (state.rows.some((r)=>matching(tool,r) && r.label === name.trim())) return [false,"Use a distinct schedule name."];
    const item: Routine = { id:newRoutineId(), label:name.trim(), prompt:task.trim(), target, reviewedTeam:team,
      enabled:true, createdAt:now.getTime(), schedule:{ ...plan,
        ...(!["interval","once"].includes(plan.type) && {lastFiredDay:initialLastFiredDay(plan.hour,plan.minute,now)}) } };
    if (state.rows.some((r)=>r.id===item.id)) return invalid();
    const detail = t("toolReview.scheduledHint",undefined,locale) + "\n\n" +
      JSON.stringify({ ...heading, ...scheduleForDisplay(item,now), message:item.prompt },null,2);
    if (!await tool.review("change",t("toolReview.schedule",undefined,locale),detail)) return refused();
    next = [item,...state.rows];
  } else {
    const key = args.schedule;
    const seen = typeof key === "string" && scope.schedules?.get(key);
    if (!seen || !only(args,["schedule"]) || !matching(tool,seen)) return invalid();
    const item = state.rows.find((r)=>r.id===seen.id);
    if (!item || !equal(item,seen) || !shareable(item.label,240)) return invalid();
    delete scope.schedules;
    const removing = action === "delete_scheduled_task";
    if (!removing && (action !== "run_scheduled_task_now" || !team || (item.reviewedTeam && team !== item.reviewedTeam) ||
        !shareable(item.prompt,4000) || commandInput(item.prompt.trim()) || !tool.afterRequest)) return invalid();
    const detail = JSON.stringify({ ...heading, ...scheduleForDisplay(item,now), ...(!removing && {message:item.prompt}) },null,2);
    if (!await tool.review(removing?"remove":"run",t(removing?"toolReview.unschedule":"toolReview.runNow",undefined,locale),detail)) return refused();
    if (!removing) {
      if (!sameMembers(tool,members) || !unchanged(state.stamp) || team !== reviewedTeam(office,tool.settings()) || !queueRun(tool,item,team)) return refused();
      return [true,"Accepted for one run after this request finishes. It has not started. End this turn and do not run it again."];
    }
    next = state.rows.filter((r)=>r!==item);
  }
  return withRoutineTurn<ToolResult>((opened) => {
    if (!oneWindow(opened,office.id) || !sameMembers(tool,members) || !unchanged(state.stamp)) return refused();
    if (action === "schedule_task") {
      const latest = new Date();
      if (team !== reviewedTeam(office,tool.settings()) || !routinePlan(args,latest)) return refused();
      const row = next[0];
      if (row.schedule.type === "interval") row.createdAt = latest.getTime();
      else if (row.schedule.type !== "once") {
        const nextAt = nextRunAt(row,now)?.getTime();
        row.schedule.lastFiredDay = initialLastFiredDay(row.schedule.hour,row.schedule.minute,latest);
        if (nextAt !== nextRunAt(row,latest)?.getTime()) return refused();
      }
    }
    if (!saveRoutines(next,false)) return [false,"Schedule storage failed. Check the list before trying again."];
    delete scope.schedules;
    return [true,action === "schedule_task" ? "Schedule saved for this conversation. It runs when the app and conversation are available." : "Removed this schedule."];
  });
}
