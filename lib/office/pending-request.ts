import { t } from "../i18n";
import { mcpSession } from "../agent-mcp";
import { withRoutineTurn } from "../routine-delivery";
import { reviewedTeam } from "../routine-review";
import { commandInput } from "./composer-command";
import { ordinaryQuestion } from "./ordinary-question";
import { canQuoteLine } from "./shareable";
import { hasPendingStop } from "./session-stop";
import { repairRun, savedConversation } from "./store";
import { destination } from "./thread-tools";
import { dataAnswer, invalid, refused, shareData, type ToolResult } from "./tool-review";
import type { Office } from "./types";
import { only, sameMembers, shareable, threadTarget, type WorkspaceTool } from "./workspace-scope";

export type PendingQuestion = { key: string; thread: string; id: string; at: number; text: string; raw: string; team: string };

function read(tool:WorkspaceTool,target:Office) {
  const raw = savedConversation(target);
  if (!raw || hasPendingStop(target.id)) return;
  try {
    const live = tool.observe?.(target);
    const stored = repairRun(JSON.parse(raw), target);
    const q = stored && ordinaryQuestion(target,stored);
    const active = live && ordinaryQuestion(target,live.run);
    if (!q || !canQuoteLine(target,q,8000) ||
        (live && (!active || active.privateQuote || active.id !== q.id || active.text !== q.text || active.at !== q.at))) return;
    return { raw,id:q.id,at:q.at,text:q.text,live };
  } catch (error) {
    console.warn("質問を確認できませんでした",error instanceof Error ? error.name : "read");
    return;
  }
}

export async function pendingRequest(tool:WorkspaceTool,members:Office[]):Promise<ToolResult> {
  const args = tool.call.arguments;
  const {thread,action} = args;
  const target = threadTarget(tool,thread,members);
  if (typeof thread !== "string" || !target || target.id===tool.office.id || tool.settings().questionTools!==true) return invalid();
  const where=destination(target);
  const team=reviewedTeam(target,tool.settings());
  const row=read(tool,target);
  if (!row || !where || !team) return [false,"No eligible question. Never grant permissions or answer approval prompts."];
  const valid=()=>tool.settings().questionTools===true && sameMembers(tool,members) && team===reviewedTeam(target,tool.settings()) &&
    read(tool,target)?.raw===row.raw;
  if (action==="read" && only(args,["action","thread"])) {
    delete tool.scope.question;
    const key=crypto.randomUUID();
    const data=await shareData(tool,t("toolReview.readQuestion",undefined,tool.locale),
      {thread,requestId:key,question:row.text});
    if (!data[0] || !valid()) return refused();
    tool.scope.question={ key,thread,id:row.id,at:row.at,text:row.text,raw:row.raw,team };
    return data;
  }
  const saved=tool.scope.question;
  if (action!=="answer" || !only(args,["action","thread","requestId","answer"]) || !saved ||
      args.requestId!==saved.key || thread!==saved.thread || row.raw!==saved.raw || row.id!==saved.id ||
      row.at!==saved.at || row.text!==saved.text || team!==saved.team || !shareable(args.answer,4000) ||
      commandInput(args.answer.trim()) || mcpSession(target,where.provider)?.extra.length!==0) return invalid();
  delete tool.scope.question;
  const answer=args.answer.trim();
  if (!await tool.review("send",t("toolReview.answerQuestion",undefined,tool.locale),
      JSON.stringify({...where,question:row.text,answer},null,2))) return refused();
  return withRoutineTurn((opened)=>{
    if (!opened || !valid() || mcpSession(target,where.provider)?.extra.length!==0) return refused();
    const count=opened.filter((id)=>id===target.id).length;
    const sent=row.live ? count===1 && row.live.answer?.(row.id,answer) :
      count===0 && tool.send?.(target,row.raw,answer,[],row.id);
    return sent ? dataAnswer({started:true,thread}) : refused();
  });
}
