import { canSeparate } from "./projects";
import { ordinaryQuestion } from "./ordinary-question";
import { commandInput } from "./composer-command";
import { shareable } from "./shareable";
import { attachmentLimit } from "./attachments";
import type { Office, OfficeRun } from "./types";

/** 列に残すのは本人の文と順番だけ。ファイル名・本文・画像・宛先の情報は含めない。 */
export type WaitingFiles = {id:string; text:string; count:number; before:number; state:"queued" | "reselect"};

export function reselectFiles(item: WaitingFiles | undefined) {
  if (!item || item.state === "reselect") return item;
  return {...item,state:"reselect" as const,before:0};
}

export function readWaitingFiles(value: unknown): WaitingFiles|undefined {
  if (!value || typeof value !== "object") return;
  const item=value as WaitingFiles;
  if (!shareable(item.text,4000) || commandInput(item.text) || typeof item.id !== "string" ||
      !/^[0-9a-f-]{36}$/.test(item.id) || !Number.isSafeInteger(item.count) || item.count < 1 || item.count > attachmentLimit) return;
  // 復元した列にはファイルが無い。古い窓の記録から実行可能な状態を復元しない。
  return {id:item.id,text:item.text,count:item.count,before:0,state:"reselect"};
}

export function fileAnswer(office: Office, run: OfficeRun) {
  return ordinaryQuestion(office,run.pending?.length ? {...run,pending:[]} : run);
}

export function mayWaitForFiles(office: Office,run: OfficeRun) {
  const lead=office.staff.find(s=>s.lead);
  return !!lead && !!office.workspace && !office.legacy && run.officeId === office.id && run.busy &&
    !run.waitingFiles && !run.approval && !run.permissions.length && !run.awaiting.length && !run.reports.length &&
    !run.deviceMove && !run.interruption && !run.limitWait && !run.checkingRecipient && !run.usage.budgetStopped &&
    !run.log.some(m => m.kind === "question" && !m.answered) &&
    run.staff[lead.id]?.status === "working" && !run.staff[lead.id]?.planning && !run.staff[lead.id]?.denied &&
    !["running","waiting"].includes(run.routineResults?.[0]?.state ?? "");
}

export function readyForFiles(run: OfficeRun) {
  return canSeparate({...run,pending:[]}) && !run.usage.budgetStopped && !run.interruption && !run.limitWait &&
    !run.reports.length && !run.checkingRecipient && !["running","waiting"].includes(run.routineResults?.[0]?.state ?? "");
}
