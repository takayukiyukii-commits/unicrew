import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { agentAddress, knownAgent } from "./agents";
import { commandInput } from "./composer-command";
import { canSeparate } from "./projects";
import { currentReports, isActive } from "./jobs";
import { shareable } from "./shareable";
import type { Office, OfficeRun } from "./types";

// 客からの相談や確認の返事を、本人がまた送れる依頼に変えない。
export const queueLimit = 30;
// job：答える前に止まった仕事への答えを残したときの、その仕事の番号（記録だけ。送り直すと新しい指示として渡す）
export type PausedRequest = { text: string; target: string; at: number; job?: string };

export function requestTarget(office: Office) {
  const team = office.staff.map(s=>[agentAddress(s), s.lead, s.model, s.modelChoice, s.manual, ...(s.cliProfile === undefined ? [] : [s.cliProfile])]);
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([office.id,office.createdAt,office.workspace,
    office.folderVisit, office.worktree?.branch,office.localBranch?.current,office.autoLevel,office.autoMode,team]))));
}

export function resumableText(text: unknown): text is string {
  return shareable(text,4000) && text.trim() === text && !commandInput(text);
}

export function readPaused(value: unknown) {
  if (!Array.isArray(value)) return;
  const list: PausedRequest[] = [];
  for (const item of value.slice(0,queueLimit)) {
    if (resumableText(item?.text) && typeof item.target === "string" && /^[a-f0-9]{64}$/.test(item.target) &&
        Number.isSafeInteger(item.at) && item.at >= 0) {
      list.push({text:item.text, target:item.target, at:item.at,
        ...(typeof item.job === "string" && item.job && item.job.length <= 80 ? {job:item.job} : {})});
    }
  }
  return list.length ? list : undefined;
}

// 0.10.0 は会話の未知の項目を保存し直さない。本人の発言の上に、保留の位置だけを残す。
// 読み込み時に印を外す。発言が消えたり変わった場合は復元しない。
// 待っている間に直した依頼は同じ本文の発言が無いため、最後の行の印に本文も入れる。並び順は番号で持つ。
type Row = OfficeRun["log"][number];
type Hold = Omit<PausedRequest, "text"> & { index:number; digest:string; text?:string };
type Marked = Row & { heldRequests?: Hold[] };
function signature(officeId:string,row:Row,{index,at,target,text}:Omit<Hold,"digest">) {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([officeId,row.id,row.at,row.text,at,target,index,text??null]))));
}

export function markPaused(run:OfficeRun) {
  const {log,pausedRequests:items}=run;
  if (!items?.length) return log;
  const marked: Marked[] = log.slice();
  const add=(n:number,hold:Omit<Hold,"digest">)=>{
    const row=marked[n];
    marked[n]={...row,heldRequests:[...row.heldRequests??[],{...hold,digest:signature(run.officeId,row,hold)}]};
  };
  for (let index=items.length-1;index>=0;index--) {
    const {text,at,target,job}=items[index];
    const n=marked.findLastIndex(row=>row.kind==="boss" && row.staffId===null && !row.instruction && row.text===text &&
      !row.heldRequests?.some(hold=>hold.text===undefined));
    if (n>=0) add(n,{index,at,target,...(job ? {job} : {})});
    else if (marked.length) add(marked.length-1,{index,at,target,text,...(job ? {job} : {})});
  }
  return marked;
}

export function restorePaused(officeId:string,rows:Row[],saved:unknown) {
  const found = new Map<number,PausedRequest>();
  let conflict=false;
  const log=rows.map(row=>{
    if (!("heldRequests" in row)) return row;
    const {heldRequests:marks,...original}=row as Marked;
    for (const mark of saved===undefined && Array.isArray(marks) ? marks.slice(0,queueLimit) : []) {
      if (!mark || !Number.isSafeInteger(mark.index) || mark.index<0 || mark.index>=queueLimit ||
          (mark.text===undefined && (row.kind!=="boss" || row.staffId!==null || row.instruction))) continue;
      const item=readPaused([{at:mark.at,target:mark.target,text:mark.text??row.text,job:mark.job}])?.[0];
      if (!item || mark.digest!==signature(officeId,row,mark)) continue;
      if (found.has(mark.index)) conflict=true;
      found.set(mark.index,item);
    }
    return original;
  });
  const list=saved===undefined && !conflict
    ? [...found].sort(([left],[right])=>left-right).map(([,item])=>item) : saved;
  return {log,pausedRequests:readPaused(list)};
}

export function mayResumeRequest(office: Office, run: OfficeRun, item: PausedRequest) {
  const leads = office.staff.filter(s => s.lead);
  return run.officeId === office.id && !!office.workspace && !office.legacy &&
    leads.length === 1 && knownAgent(leads[0].provider) && run.pausedRequests?.includes(item) &&
    resumableText(item.text) && item.target === requestTarget(office) && canSeparate(run) &&
    // 止まった仕事への答え（job 付き）は、止めた仕事の報告が残っていても新しい仕事として送り直せる
    !run.limitWait && (!run.reports.length || (!!item.job && !currentReports(run).length && !run.jobs?.some(isActive))) &&
    !run.checkingRecipient &&
    !["running","waiting"].includes(run.routineResults?.[0]?.state ?? "");
}
