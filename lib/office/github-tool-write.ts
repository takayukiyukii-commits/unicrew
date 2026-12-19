import { githubReviewChange } from "../tauri";
import { prepareReview,type GitHubChoice,type ReviewAction } from "./github-actions";
import { changeTopic,topicPath,type TopicChange,type TopicKey } from "./github-topic";
import { sourceId,textField,type Args,type ReadStamp,type Session } from "./github-tool-data";
import { dataAnswer,invalid,refused,type ToolResult } from "./tool-review";
import { safeBranch } from "./turn-context";
import { only } from "./workspace-scope";
import { mergeChoice, mergeOptions } from "./github-merge";

export const POST_ACTIONS=["create_issue","comment_on_issue","set_issue_state","pull_request_create",
  "pull_request_update","pull_request_review","pull_request_respond","pull_request_merge","ci_rerun"];
const content=(v:unknown):v is string=>textField(v,1200,true);
export function jobId(args:Args){
  const {run,job}=args;
  if (typeof run==="string" && typeof job==="string" && [run,job].every((v)=>/^[1-9][0-9]{0,19}$/.test(v))) return {run,id:job};
}
export function proposedChange(action:string,args:Args,stamp?:ReadStamp):TopicChange|GitHubChoice|undefined{
  const {title,body,base,mode,method}=args;
  const exact=(...keys:string[])=>only(args,["url","number",...keys]);
  const review=(op:ReviewAction,value="",message="")=>stamp?.page?prepareReview(stamp.page,op,value,message)??undefined:undefined;
  switch(action){
    case "create_issue":
      if (only(args,["title","body"]) && textField(title,200) && content(body)) return {action:"createIssue",title,body};
      break;
    case "comment_on_issue":
      if (exact("body") && content(body)) return {action:"comment",body};
      break;
    case "set_issue_state":
      if (exact("state") && (args.state==="open" || args.state==="closed")) return {action:"state",closed:args.state==="closed"};
      break;
    case "pull_request_create":
      if (only(args,["title","body","draft","base"]) && textField(title,200) && content(body) &&
          textField(base,220) && safeBranch(base)===base && (args.draft===undefined || typeof args.draft==="boolean"))
        return {action:"createPull",title,body,base,draft:args.draft!==false};
      break;
    case "pull_request_update":
      if(exact("label","add") && textField(args.label,100) && typeof args.add==="boolean")
        return review(args.add?"addLabel":"removeLabel",args.label);
      if(exact("title","body") && (title!==undefined || body!==undefined) &&
        (title===undefined || textField(title,200)) && (body===undefined || content(body)))
        return {action:"updatePull",title,body};
      break;
    case "pull_request_respond":
      if (!textField(args.reviewThreadId,256)) break;
      if (exact("body","reviewThreadId") && content(body)) return review("reply",args.reviewThreadId,body);
      if (exact("resolved","reviewThreadId") && typeof args.resolved==="boolean")
        return review(args.resolved?"resolve":"reopen",args.reviewThreadId);
      break;
    case "pull_request_review":
      if (exact("event","body") && content(body) && (args.event==="APPROVE" || args.event==="COMMENT" || args.event==="REQUEST_CHANGES"))
        return review(args.event==="APPROVE"?"approve":args.event==="COMMENT"?"comment":"changes","",body);
      break;
    case "pull_request_merge":
      if (exact("mode") && mode==="queue") return {action:"merge",mode};
      if (exact("mode","method") && (mode==="now" || mode==="auto") &&
          (method==="squash" || method==="rebase" || method==="merge")) return {action:"merge",mode,method};
      break;
    case "ci_rerun":{
      const job=jobId(args);
      if (job && exact("run","job")) return {action:"rerun",job};
      break;
    }
  }
}

export async function post(session:Session,key?:TopicKey):Promise<ToolResult>{
  const {source,tool,valid}=session;
  const {action,arguments:args}=tool.call;
  const creating=action==="create_issue" || action==="pull_request_create";
  if (creating===!!key) return invalid();
  const url=key?topicPath(source.project.repo,key):undefined;
  const stamp=url?tool.scope.github?.get(url.toLowerCase()):undefined;
  if(!creating && (!stamp?.available || stamp.source!==sourceId(source))) return [false,"Read and review this issue or pull request first. Changes must be available."];
  const proposal=proposedChange(action,args,stamp);
  if(!proposal) return invalid();
  // AIは除外を指定できない。本人がこの接続先で選んだ場合だけ確認内容に含める。
  const change="action" in proposal && proposal.action==="merge" && proposal.method && stamp?.page
    ? mergeChoice(proposal.mode,{...mergeOptions(source.project.repo,stamp.page.data.viewer),method:proposal.method})
    : proposal;
  if (!await session.confirm("send",action==="ci_rerun"?"githubCost":"githubSend",{url,headOfPull:stamp?.head,change})) return refused();
  if (!valid()) return refused();
  const expires=Math.min(Date.now()+60_000,(tool.call.expires_at??0)-5000);
  const english=tool.locale==="en";
  if (url) tool.scope.github?.delete(url.toLowerCase());
  if ("kind" in change) {
    if(!stamp?.page) return invalid();
    const saved=await githubReviewChange(source,source.project,stamp.page,change,english,expires);
    return saved?dataAnswer({sent:true,url}):refused();
  }
  const target=key && stamp?{...key,revision:stamp.revision}:null;
  const result=await changeTopic(source,change,target,english,expires);
  return result.sent?dataAnswer(result):refused();
}
