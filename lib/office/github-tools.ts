import { githubActivity,githubPullList } from "../tauri";
import { excerpt,makeSession,readSelected,selectTopic,share,sourceId,textField,type Session } from "./github-tool-data";
import { linkedAction,LINK_ACTIONS } from "./github-tool-links";
import { jobId,post,POST_ACTIONS } from "./github-tool-write";
import { getJobLog,topicPath,topicSource,type TopicKind } from "./github-topic";
import { invalid,refused,type ToolResult } from "./tool-review";
import type { Office } from "./types";
import { integer,only,sameMembers,type WorkspaceTool } from "./workspace-scope";

export const GITHUB_ACTIONS=[...LINK_ACTIONS,...POST_ACTIONS,"list_issues","read_issue","pull_request_list","pull_request_read","ci_logs"];
const cursor=(v:unknown)=>typeof v==="string" && /^[A-Za-z0-9_+=/:-]{1,512}$/.test(v);
async function directory(session:Session,kind:TopicKind):Promise<ToolResult>{
  const {source,tool }=session;
  const args=tool.call.arguments;
  const issue=kind==="issue";
  const offset=args.offset??0;
  if(!only(args,["offset","query",issue?"state":"after"]) || !integer(offset,0,issue?10000:50) ||
    (args.query!==undefined && !textField(args.query,100)) || (args.after!==undefined && !cursor(args.after)) ||
    (args.state!==undefined && !["open","closed","all"].includes(args.state as string))) return invalid();
  const filter=String(args.query??"").toLowerCase();
  const matches=(row:{title:string})=>row.title.toLowerCase().includes(filter);
  if (!await session.confirm("run","githubRead",{kind,...args})) return refused();
  if (issue){
    const activity=await githubActivity(source,source.project,"issues");
    const rows=activity.items.filter((v)=>matches(v) && (!args.state || args.state==="all" || v.state===args.state));
    return share(session,{items:rows.slice(offset,offset+12).map((v)=>({number:v.number,url:v.url,
      title:excerpt(v.title,160),state:v.state,labels:v.labels.slice(0,4).map((l)=>excerpt(l,40))})),
      limited:activity.limited,nextOffset:rows.length>offset+12?offset+12:null});
  }
  const page=await githubPullList(source,source.project,typeof args.after==="string"?args.after:null);
  const rows=page.rows.filter(matches);
  return share(session,{items:rows.slice(offset,offset+12).map((v)=>({number:v.number,url:v.url,
    title:excerpt(v.title,160),state:v.state,review:v.review,author:v.author,head:v.head,branch:v.branch,base:v.base})),
    nextOffset:rows.length>offset+12?offset+12:null,nextCursor:rows.length>offset+12?null:page.nextCursor});
}

export async function githubAction(tool:WorkspaceTool,members:Office[]):Promise<ToolResult>{
  const {action,arguments:args}=tool.call;
  const valid=()=>tool.settings().githubTools===true && sameMembers(tool,members);
  if(!valid()) return [false,"GitHub requests require the user's GitHub action setting."];
  const kind=action.includes("issue")?"issue":"pull";
  try{
    const source=await topicSource(tool.office);
    if (!source || !valid()) return refused();
    const session=makeSession(tool,source,valid);
    if (action==="list_issues" || action==="pull_request_list") return directory(session,kind).catch(githubFailure);
    if (LINK_ACTIONS.includes(action)) return await linkedAction(session,kind);
    const key=selectTopic(source.project.repo,kind,args);
    if (POST_ACTIONS.includes(action)) return await post(session,key);
    const offset=args.offset??0;
    if(!key || !integer(offset,0,1000000)) return invalid();
    const url=topicPath(source.project.repo,key);
    const stamp=tool.scope.github?.get(url.toLowerCase());
    if(action==="ci_logs"){
      const job=jobId(args);
      if(!job || !only(args,["url","number","run","job","offset"]) || stamp?.source!==sourceId(source)) return invalid();
      if (!await session.confirm("run","githubRead",{url,job})) return refused();
      const log=await getJobLog(source,key.number,stamp.revision,job);
      return await share(session,{text:excerpt(log.text,3200,offset),truncated:log.truncated,filtered:log.filtered,
        nextOffset:log.text.length>offset+3200?offset+3200:null});
    }
    if(!["read_issue","pull_request_read"].includes(action) || !only(args,["url","number","offset","after"]) ||
        (args.after!==undefined && (kind!=="pull" || !cursor(args.after) || stamp?.source!==sourceId(source) ||
         stamp.page?.data.subject.threads?.pageInfo.endCursor!==args.after))) return invalid();
    tool.scope.github?.delete(url.toLowerCase());
    if(!await session.confirm("run","githubRead",{url,offset})) return refused();
    return await readSelected(session,key,offset,typeof args.after==="string"?args.after:null);
  }catch(error){return githubFailure(error);}
}

function githubFailure(error:unknown):ToolResult{
  const code=String(error);
  console.warn("GitHub の対象、権限、または実行結果を確認できませんでした");
  if(code.includes("GITHUB_UNCERTAIN")) return [false,"The submission may already have reached GitHub. Recheck the result manually. Never resend automatically."];
  if(code.includes("GITHUB_LOCAL_ONLY")) return [false,"GitHub writes are unavailable in this build."];
  return [false,"Could not verify GitHub access, revision or request. Do not retry a write or use another route."];
}
