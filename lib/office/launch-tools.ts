import { canQuote } from "./shareable";
// 新しい会話には確認した依頼だけを渡す。既存会話の個別指示・直前の許可・AIの会話番号は複製しない。
import { t } from "../i18n";
import { mcpSession } from "../agent-mcp";
import { projectWorktree } from "../project-worktree";
import { withRoutineTurn } from "../routine-delivery";
import { reviewedTeam } from "../routine-review";
import { sameConversations } from "../worktree-cleanup";
import { worktreeBranch, type WorktreeOptions } from "../worktree";
import { currentBranch, worktreeBases } from "../tauri";
import { knownAgent } from "./agents";
import { codexPlaceFor } from "./codex-place";
import { commandInput } from "./composer-command";
import { connectedRows } from "./connected-models";
import { chosenProfile } from "./cli-profile";
import { handoffPair, type WorktreePair } from "./handoff";
import { isModelChoice, sameModel, selectable, setStaffChoice, staffChoice, type ModelRow, type ModelChoice } from "./model-options";
import { currentProject, projectEnabled } from "./project-tools";
import { adjacentConversations, quoteIntoDraft } from "./side-history";
import { prepareReturn, returnTarget, sameReply, transferReplies } from "./thread-merge";
import { loadOffices } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { destination, threadAction } from "./thread-tools";
import { validTitle } from "./thread-title";
import { dataAnswer, invalid, refused, shareData, type ToolResult } from "./tool-review";
import type { Office } from "./types";
import { integer, offerRows, only, sameMembers, shareable, threadHandle, threadTarget, visibleName, type WorkspaceTool } from "./workspace-scope";

export const LAUNCH_ACTIONS = ["thread_launch","create_threads","thread_configure","worktree_handoff","thread_transfer"];
export type Launch = { office: Office; text: string; notify: boolean };
export type Available = { rows: ModelRow[]; shown: Set<string>; place?:string; profile?:string };
export type LaunchHost = {
  create: (owner: Office, entries: Launch[]) => boolean[] | undefined;
  separate: (owner: Office, entry: Launch, options: WorktreeOptions, current: () => boolean) => Promise<boolean>;
  configure: (owner: Office, choice: ModelChoice, current: () => boolean) => Promise<boolean>;
  move: (owner: Office, pair: WorktreePair) => Promise<boolean>;
  fork: (owner: Office, replyId: string, current: () => boolean) => Promise<boolean>;
};

function selected(tool:WorkspaceTool, provider:string, args:Record<string,unknown>) {
  if (!shareable(args.model,200)) return;
  const available = tool.scope.models?.get(provider);
  const value = { model:args.model, ...(args.effort !== undefined && { effort:args.effort }) };
  const connection = chosenProfile(tool.office,tool.staff,provider);
  if (!available || !connection || available.profile!==connection.id || available.place !== codexPlaceFor(provider,tool.settings().codexWsl) ||
      !available.shown.has(args.model) || !isModelChoice(value,provider) || !selectable(available.rows,value)) return;
  return value;
}

function later(tool:WorkspaceTool, members:Office[], label:string,
    apply:(host:LaunchHost, current:()=>boolean)=>Promise<boolean>):ToolResult {
  const team = reviewedTeam(tool.office,tool.settings());
  if (!team || !tool.launch?.() || !sameMembers(tool,members) || !tool.afterRequest?.(tool.office,{
    label,success:"toolReview.nextApplied",failure:"toolReview.nextFailed",
    apply:async (active) => {
      const current = () => active() && team === reviewedTeam(tool.office,tool.settings()) &&
        sameConversations(currentProject(tool.office,loadOffices()) ?? [],members);
      const host = tool.launch?.();
      return !!host && current() && apply(host,current);
    },
  })) return refused();
  return dataAnswer({queued:true,started:false,when:"after this turn, if still eligible"});
}

async function configure(tool:WorkspaceTool, members:Office[]):Promise<ToolResult> {
  const { office, locale } = tool;
  const args = tool.call.arguments;
  const provider = args.provider ?? tool.staff.provider;
  if (!office.workspace || !knownAgent(provider) || !office.staff.some((s) => s.provider === provider) ||
      !reviewedTeam(office,tool.settings())) return invalid();
  const place = codexPlaceFor(provider,tool.settings().codexWsl);
  const connection = chosenProfile(office,tool.staff,provider);
  if (!connection || (place && connection.id)) return invalid();
  if (args.action === "list") {
    const offset = args.offset ?? 0;
    if (!only(args,["provider","action","offset"]) || !integer(offset,0,255)) return invalid();
    const cache = tool.scope.models ??= new Map<string,Available>();
    if (!offset) {
      cache.delete(provider);
      if (!await tool.review("run",t("toolReview.liveModels",undefined,locale),JSON.stringify({
          provider, workspace:office.workspace, place },null,2)) || !sameMembers(tool,members)) return refused();
      try {
        const rows = await connectedRows(provider,office.workspace,place,connection.id);
        if (!sameMembers(tool,members)) return refused();
        cache.set(provider,{ rows:rows.filter((item) => shareable(item.id,200)), place, profile:connection.id, shown:new Set() });
      } catch (err) {
        return [false,err === "LOGIN" ? "The user must sign in to the CLI first." : "Could not verify the models for this CLI."];
      }
    }
    const available = cache.get(provider);
    if (!available || available.profile!==connection.id || available.place !== place || offset > available.rows.length) return invalid();
    const models = available.rows.slice(offset,offset+20).map((row) => ({ id:row.id,efforts:row.efforts }));
    const result = await shareData(tool,t("toolReview.showModels",undefined,locale),{
      provider,models,nextOffset:available.rows.length > offset+20 ? offset+20 : null,
    });
    if (!result[0] || !sameMembers(tool,members) || cache.get(provider) !== available ||
        place !== codexPlaceFor(provider,tool.settings().codexWsl)) return refused();
    for (const row of models) available.shown.add(row.id);
    return result;
  }
  if (args.action !== "set" || provider !== tool.staff.provider || !only(args,["action","provider","model","effort"])) return invalid();
  const choice = selected(tool,provider,args);
  const before = staffChoice(tool.staff);
  if (!choice || sameModel(choice,before)) return invalid();
  if (!await tool.review("change",t("toolReview.useModel",undefined,locale),
    JSON.stringify({conversation:office.name,provider,before,after:choice},null,2))) return refused();
  return later(tool,members,choice.model,(host,current) => place === codexPlaceFor(provider,tool.settings().codexWsl)
    ? host.configure(office,choice,current) : Promise.resolve(false));
}

function entry(tool:WorkspaceTool, raw:unknown, used:Set<string>):Launch | null {
  const source = tool.office;
  if (!source.workspace || source.worktree || source.legacy || !raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const args = raw as Record<string,unknown>;
  const {title,text} = args;
  const provider = args.provider ?? tool.staff.provider;
  if (!only(args,["title","text","provider","model","effort","notify"]) || !knownAgent(provider) ||
      !source.staff.some((s)=>s.provider===provider) || !canQuote(source,title,40) || validTitle(title)!==title ||
      used.has(title.normalize("NFC").toLowerCase()) || !canQuote(source,text,4000) || commandInput(text.trim()) ||
      (args.notify !== undefined && typeof args.notify !== "boolean")) return null;
  const connection=chosenProfile(source,tool.staff,provider);
  if (!connection) return null;
  const office = buildOffice({ name:title,provider,workspace:source.workspace,template:OFFICE_TEMPLATES[0] });
  if (connection.id) office.staff=office.staff.map(s=>s.provider===provider ? {...s,cliProfile:connection.id} : s);
  office.id=crypto.randomUUID().replaceAll("-","").slice(0,24);
  office.autoLevel="ask";
  office.autoMode=false;
  if (source.localBranch) office.localBranch={...source.localBranch};
  if (args.model !== undefined || args.effort !== undefined) {
    const choice = selected(tool,provider,args);
    if (!choice) return null;
    office.staff = office.staff.map((s)=>s.lead ? setStaffChoice(s,choice) : s);
  }
  if (!reviewedTeam(office,tool.settings()) || mcpSession(office,provider)?.extra.length !== 0) return null;
  used.add(title.normalize("NFC").toLowerCase());
  return {office,text:text.trim(),notify:args.notify === true};
}

async function launch(tool:WorkspaceTool,members:Office[]):Promise<ToolResult> {
  const {office,locale,call} = tool;
  const args = call.arguments;
  if (!projectEnabled(tool.settings()) || !tool.launch?.() || !office.workspace || office.worktree) return invalid();
  const multiple = call.action === "create_threads";
  const {placement="shared",...request} = args;
  if (placement !== "shared" && placement !== "worktree") return invalid();
  let raw:unknown = [request];
  if (multiple) {
    if (!only(args,["requests"]) || !shareable(args.requests,16000)) return invalid();
    try { raw = JSON.parse(args.requests); } catch { return invalid(); }
  }
  if (!Array.isArray(raw) || !integer(raw.length,1,4)) return invalid();
  const used=new Set(members.map((o)=>o.name.trim().normalize("NFC").toLowerCase()));
  const rows: Launch[] = [];
  for (const item of raw) {
    const job = entry(tool,item,used);
    if (!job || !destination(job.office)) return invalid();
    rows.push(job);
  }
  const valid = () => projectEnabled(tool.settings()) && sameMembers(tool,members) &&
    rows.every((job) => reviewedTeam(job.office,tool.settings()) && mcpSession(job.office,job.office.staff[0].provider)?.extra.length===0);
  const details = rows.map(({office,text,notify})=>({...destination(office),text,notify}));
  if (placement === "worktree") {
    const settings = projectWorktree(office.workspace,tool.settings());
    if (!settings) return invalid();
    const branch = await currentBranch(office.workspace);
    const bases = await worktreeBases(office.workspace);
    const base = branch && bases.find((b)=>b.reference==="refs/heads/"+branch);
    if (!base || !valid() || !shareable(base.reference,240) || !/^[a-f0-9]{40,64}$/i.test(base.commit)) return invalid();
    const options: WorktreeOptions = { directory:settings.worktreeParent,prefix:settings.worktreePrefix ?? "unicrew",
      name:"chat",base,fromRemote:false,submodules:"none" };
    const job=rows[0];
    const branchName = worktreeBranch(job.office.id,options);
    const detail = { ...details[0], placement, base, branch:branchName, parent:options.directory };
    if (!await tool.review("send",t("toolReview.startSeparate",undefined,locale),JSON.stringify(detail,null,2)) || !valid()) return refused();
    return later(tool,members,job.office.name,(host,current)=>host.separate(office,job,options,()=>current() && projectEnabled(tool.settings())));
  }
  if (!await tool.review("send",t("toolReview.startThreads",undefined,locale),JSON.stringify(details,null,2))) return refused();
  return withRoutineTurn((opened) => {
    if (!opened || opened.filter((id)=>id===office.id).length!==1 || !valid() ||
        rows.some((job)=>opened.includes(job.office.id))) return refused();
    const started = tool.launch?.()?.create(office,rows);
    if (!started || started.length !== rows.length) return refused();
    const threads = rows.map((entry,i)=>{
      const thread=threadHandle(tool.scope,entry.office,office);
      tool.scope.threads.set(thread,entry.office);
      return {thread,created:true,started:started[i]};
    });
    return dataAnswer({threads});
  });
}

export async function launchAction(tool:WorkspaceTool,members:Office[]):Promise<ToolResult> {
  const {office,call,locale}=tool;
  if (call.action === "thread_launch" || call.action === "create_threads") return launch(tool,members);
  if (call.action === "thread_configure") return configure(tool,members);
  const args=call.arguments;
  if (call.action === "worktree_handoff") {
    const pair=handoffPair(office);
    if (!pair || !only(args,[])) return invalid();
    const to=office.worktree ? pair.source : pair.workspace;
    if (!await tool.review("change",t("toolReview.moveThread",undefined,locale),
      JSON.stringify({conversation:office.name,from:office.workspace,to,branch:pair.branch},null,2))) return refused();
    return later(tool,members,office.name,(host)=>host.move(office,pair));
  }
  if (call.action !== "thread_transfer") return invalid();
  const run = tool.getRun();
  if (!run) return invalid();
  if (args.action === "status" && only(args,["action"])) {
    const handles: [string,Office][] = [];
    const related = adjacentConversations(office,members).slice(0,20).map(({other,origin}) => {
      const thread = threadHandle(tool.scope,other,office);
      handles.push([thread,other]);
      return {thread, name:visibleName(other.name), relation:origin ? "origin" : "branch"};
    });
    const points = new Map(transferReplies(office,run).slice(-8).map(item => [crypto.randomUUID() as string,item]));
    const replies = [...points].reverse().map(([sourcePoint,m]) => ({
      sourcePoint, at:m.at, preview:m.text.slice(0,100),
      canReturn:!!returnTarget(office,members) && sameReply(office,run,m,true) && !!quoteIntoDraft("",m.text),
    }));
    const received = run.log.filter(row => row.kind === "system" && row.mergedReply).slice(-8).map(row => row.at);
    const shown = await offerRows(tool,t("toolReview.transferList",undefined,locale),
      {related,replies,received},members,handles,()=>tool.getRun()?.log===run.log);
    if (shown[0]) tool.scope.points = points;
    return shown;
  }
  if (args.action === "merge_back" && only(args,["action","sourcePoint","targetThreadId"])) {
    const origin = threadTarget(tool,args.targetThreadId,members);
    if (!origin || origin.id !== returnTarget(office,members)?.id || tool.observe?.(origin)) return invalid();
    const reply = args.sourcePoint === undefined ? transferReplies(office,run,true).at(-1) :
      typeof args.sourcePoint === "string" && tool.scope.points?.get(args.sourcePoint);
    const proposal = reply && prepareReturn(office,run,origin,reply,locale);
    if (!proposal || !reply) return invalid();
    if (!await tool.review("change",t("toolReview.transferReturn",undefined,locale),proposal.review)) return refused();
    const ok = await proposal.commit(() => sameMembers(tool,members) && !tool.observe?.(origin) &&
      sameReply(office,tool.getRun(),reply,true));
    return ok ? dataAnswer({returned:true,started:false,as:"draft"}) : refused();
  }
  if (args.action === "return" && only(args,["action","text","thread"])) {
    const origin = threadTarget(tool,args.thread,members);
    if (!origin || !adjacentConversations(office,members).some((item)=>item.origin && item.other.id===origin.id)) return invalid();
    return threadAction({...tool,call:{...call,action:"thread_send",arguments:{thread:args.thread,text:args.text}}},members);
  }
  if (args.action !== "fork" || !only(args,["action","sourcePoint"]) || !projectEnabled(tool.settings()) || office.worktree) return invalid();
  const reply = args.sourcePoint === undefined ? transferReplies(office,run).at(-1) :
    typeof args.sourcePoint === "string" && tool.scope.points?.get(args.sourcePoint);
  if (!reply || !sameReply(office,run,reply) || !shareable(office.name,240)) return invalid();
  if (!await tool.review("change",t("toolReview.forkThread",undefined,locale),
      JSON.stringify({ from:office.name, through:reply.text.slice(0,2000),at:reply.at },null,2))) return refused();
  return later(tool,members,office.name,(host,current)=>host.fork(office,reply.id,()=>current() && projectEnabled(tool.settings()) && sameReply(office,tool.getRun(),reply)));
}
