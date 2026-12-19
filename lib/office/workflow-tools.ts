// 手順は既存の読込・照合・送信経路を共用する。端末のコマンドは本人の実行画面に限る。
import { t } from "../i18n";
import { pendingAction } from "../project-actions";
import { withRoutineTurn } from "../routine-delivery";
import { sameTarget, targetOf } from "../routine-target";
import { answerOrContinue, beginWorkflow, currentAttempt, currentCode, finished, parseWorkflow, prepareTask, readWorkflows,
  saveWorkflows, taskText, validText, type WorkflowRun } from "../workflow";
import { workflowTeam, WORKFLOW_CHANGED } from "../workflow-schedule";
import { sendBossInstruction } from "./boss-bus";
import { loadOffices } from "./store";
import { invalid, refused, shareData, type ToolResult } from "./tool-review";
import { only, sameMembers, shareable, type WorkspaceTool } from "./workspace-scope";
import type { Office } from "./types";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function commit(before: WorkflowRun[], next: WorkflowRun[]) {
  saveWorkflows(before, next);
  window.dispatchEvent(new Event(WORKFLOW_CHANGED));
}
function manualTask(tool: WorkspaceTool, before: WorkflowRun[], team: string) {
  const run = before[0];
  return tool.afterRequest?.(tool.office, {
    label: run.spec.title, success: "toolReview.started", failure: "toolReview.laterFailed",
    apply: (current) => withRoutineTurn((opened) => {
      const saved = loadOffices().find((o) => o.id === tool.office.id);
      const settings = tool.settings();
      if (!current() || !saved || !same(readWorkflows(),before) || !sameTarget(run.target,targetOf(saved)) ||
          settings.workflows !== true || settings.workspaceTools !== true || settings.conversationTools !== true ||
          workflowTeam(saved,settings.authMode) !== team || !opened || opened.filter((id) => id === saved.id).length !== 1) return false;
      const task = prepareTask(run,"workflow." + crypto.randomUUID(), opened, (sent) => commit(before,[sent,...before.slice(1)]));
      task.gate.approvedTeam = team;
      return sendBossInstruction(task.text,run.target,task.gate) === "accepted";
    }),
  });
}

export async function workflowAction(tool: WorkspaceTool, members: Office[]): Promise<ToolResult> {
  const { call, office, scope, locale } = tool;
  if (tool.settings().workflows !== true) return [false, "Workflows are disabled."];
  const args = call.arguments, target = targetOf(office);
  const action = call.action === "workflow_stop" ? "stop" : args.action;
  const before = readWorkflows();
  const run = before[0];
  const active = run && !finished(run) && sameTarget(run.target,target);
  const title = (key: string) => t("toolReview." + key, undefined, locale);
  if (!target || (call.action === "workflow_stop" && Object.keys(args).length)) return invalid();
  if (action === "read") {
    delete scope.workflow;
    if (!only(args,["action"])) return invalid();
    if (!active) return [true,"No active workflow in this conversation."];
    const content = { title:run.spec.title, steps:run.spec.steps, current:run.position+1, scheduled:!!run.approved,
      status:currentAttempt(run)?.result ?? (currentAttempt(run) || pendingAction(currentCode(run)) ? "running" : "ready") };
    if (!shareable(JSON.stringify(content))) return refused();
    const reply = await shareData(tool,title("readWorkflow"),content);
    if (!reply[0] || !sameMembers(tool,members) || !same(readWorkflows(),before)) return refused();
    scope.workflow = run;
    return reply;
  }
  const heading = { conversation:office.name, folder:office.workspace, provider:tool.staff.provider };
  let next: WorkflowRun[];
  if (action === "start") {
    if (!only(args,["action","spec"]) || typeof args.spec !== "string" || !before.every(finished)) return invalid();
    const spec = parseWorkflow(args.spec);
    if (!shareable(JSON.stringify(spec))) return refused();
    next = beginWorkflow(before, spec, target, crypto.randomUUID(), Date.now());
    if (!await tool.review("change",title("workflow"),JSON.stringify({ ...heading, ...spec },null,2))) return refused();
  } else {
    if (!active || !same(scope.workflow,run) || pendingAction(currentCode(run))) return [false,"Read the current workflow first. Running tasks need their own stop control."];
    delete scope.workflow;
    const attempt = currentAttempt(run);
    const step = run.spec.steps[run.position];
    if (attempt && !attempt.result) return [false,"A step is still running. Use the running job's stop control."];
    const detail = { ...heading, name:run.spec.title, position:run.position+1, step };
    if (action === "stop" && only(args, ["action"])) {
      if (!await tool.review("change",title("stopWorkflow"),JSON.stringify({ ...detail, cancelsSchedule:!!run.approved },null,2))) return refused();
      next = [{ ...run, approved:undefined, stopped:true },...before.slice(1)];
    } else if (run.approved) return invalid();
    else if (action === "run" && only(args, ["action"]) && step.kind === "task") {
      const team = workflowTeam(office,tool.settings().authMode);
      const message = taskText(run);
      if (!team || !shareable(message, 12000) || !await tool.review("run", title("runNow"),
        JSON.stringify({ ...detail,message },null,2))) return refused();
      if (!sameMembers(tool,members) || !same(readWorkflows(),before) || !manualTask(tool,before,team)) return refused();
      return [true,"Step approved to run after this conversation request. It has not started. End this turn."];
    } else if (action === "answer" && step.kind === "question" && only(args,["action","answer"]) &&
        validText(args.answer) && shareable(args.answer,2000)) {
      if (!await tool.review("change",title("workflowAnswer"),JSON.stringify({ ...detail, answer:args.answer },null,2))) return refused();
      next = [answerOrContinue(run,args.answer,Date.now()),...before.slice(1)];
    } else if (action === "continue" && step.kind === "wait" && only(args,["action"]) && Date.parse(step.until)<=Date.now()) {
      if (!await tool.review("change",title("workflowContinue"),JSON.stringify(detail,null,2))) return refused();
      next = [answerOrContinue(run,"",Date.now()),...before.slice(1)];
    } else return invalid();
  }
  return withRoutineTurn<ToolResult>((opened) => {
    if (!sameMembers(tool,members) || tool.settings().workflows !== true || opened?.filter((id) => id===office.id).length !== 1 ||
        !same(readWorkflows(),before)) return refused();
    commit(before,next);
    delete scope.workflow;
    return [true,"Workflow updated. No script or AI request has been started. Read again before continuing."];
  });
}
