import { mcpSession } from "../agent-mcp";
import { reviewedTeam } from "../routine-review";
import { unaskedNames } from "../provider-registry";
import { autoLevelOf } from "./engine";
import { arrangement, revise, type Arrangement } from "./conversation-list";
import { getTopic,topicKey,topicPath,type TopicKey,type TopicKind } from "./github-topic";
import { selectTopic,share,sourceId,textField,type Session } from "./github-tool-data";
import { allLinks,hereLinks,linkTopic,maxLinks,putLink,sameTopic,withoutLink,type TopicLink } from "./topic-links";
import { dataAnswer, invalid, refused,type ToolResult } from "./tool-review";
import { only } from "./workspace-scope";

export const LINK_ACTIONS=["link_issue","unlink_issue","list_thread_issues","link_pull_request","link_pull_requests",
  "unlink_pull_request","unlink_pull_requests","list_thread_pull_requests","watch_pull_request","unwatch_pull_request",
  "write_pull_request_guides","read_pull_request_guide"];

export function selectedLinks(repo:string,kind:TopicKind,action:string,args:Record<string,unknown>):TopicKey[]|undefined{
  if (action==="link_pull_requests" || action==="unlink_pull_requests"){
    if (!only(args,["urls"]) || !Array.isArray(args.urls) || !args.urls.length || args.urls.length>6) return;
    const keys:TopicKey[]=[];
    for(const raw of args.urls){
      const key=typeof raw==="string" && topicKey(repo,kind,raw);
      if(!key || keys.some((v)=>sameTopic(v,key)))return;
      keys.push(key);
    }
    return keys;
  }
  const extra=action==="write_pull_request_guides"?["guide"]:action==="watch_pull_request"?["wake"]:[];
  const key=selectTopic(repo,kind,args);
  if(!key || !only(args,["url","number",...extra])) return;
  return [key];
}

export function canWake(office:Session["tool"]["office"],settings:ReturnType<Session["tool"]["settings"]>){
  if (settings.githubTools!==true || autoLevelOf(office)!=="ask" || unaskedNames(office.staff).length) return "";
  const leader=office.staff.find((s)=>s.lead);
  if(!leader || mcpSession(office,leader.provider)?.extra.length!==0) return "";
  return reviewedTeam(office,settings);
}

export async function linkedAction(session:Session,kind:TopicKind):Promise<ToolResult>{
  const {tool,valid,source }=session;
  const {office,call:{action,arguments:args}}=tool;
  const repo=source.project.repo;
  const before=arrangement(office);
  if(before.failed) return refused();
  const list=allLinks(office,before.value,repo).filter((link)=>link.kind===kind);
  const save=(next:Arrangement,result:object):ToolResult=>valid() && revise(before,next)?dataAnswer(result):refused();
  if(action==="list_thread_issues" || action==="list_thread_pull_requests"){
    if(!only(args,[])) return invalid();
    return share(session,{links:list.map((v)=>({url:topicPath(repo,v),state:v.state,head:v.head,
      guide:!!v.guide,watchUntil:v.watch?.until,notice:v.notice}))});
  }
  const keys=selectedLinks(repo,kind,action,args);
  if(!keys) return invalid();
  const urls=keys.map((v)=>topicPath(repo,v));
  const chosen=keys.map((v)=>list.find((item)=>sameTopic(v,item)));
  if (action.startsWith("link_")){
    if((before.value.links?.length??0)+chosen.filter((v)=>!v || !before.value.links?.includes(v)).length>maxLinks) return invalid();
    if (!await session.confirm("change","githubLink",{urls})) return refused();
    let next=before.value;
    for(const key of keys){
      if(!valid())return refused();
      const topic=await getTopic(source,key);
      next=linkTopic(next,office,source,key,topic);
    }
    return save(next,{linked:urls});
  }
  if (!chosen.every(Boolean)) return invalid();
  const links=chosen as TopicLink[];
  if (action.startsWith("unlink_")){
    if (!await session.confirm("remove","githubUnlink",{urls,guides:links.filter((v)=>v.guide).length,watches:links.filter((v)=>v.watch).length})) return refused();
    return save(links.reduce(withoutLink,before.value),{unlinked:urls});
  }
  const link=links[0],key=keys[0],url=urls[0];
  if (action==="unwatch_pull_request"){
    if(!link.watch) return invalid();
    if(!await session.confirm("change","githubUnwatch",{url})) return refused();
    return save(putLink(before.value,{...link,watch:undefined}),{watching:false});
  }
  if (action==="watch_pull_request") {
    if (!navigator.locks || link.watch || (args.wake!==undefined && typeof args.wake!=="boolean") ||
        hereLinks(office,before.value).filter((v)=>v.watch).length>=4) return invalid();
    const wake=args.wake===true;
    const team=wake?canWake(office,tool.settings()):"";
    if(wake && !team) return invalid();
    if(!await session.confirm("change",wake?"githubWake":"githubWatch",{url,conversation:office.name})) return refused();
    const topic=await getTopic(source,key);
    if(topic.subject.closed || !valid() || (wake && canWake(office,tool.settings())!==team)) return refused();
    const until=Date.now()+24*3600*1000;
    const next=linkTopic(before.value,office,source,key,topic);
    const found=hereLinks(office,next,repo).find((v)=>sameTopic(v,key));
    if(!found) return refused();
    return save(putLink(next,{...found,notice:undefined,watch:{
      wake,team,viewer:topic.viewer,revision:topic.revision,branch:source.branch,head:source.head,until,
    }}),{watching:true,wake,until});
  }
  if(action==="read_pull_request_guide"){
    if (!link.guide || !await session.confirm("run","githubRead",{url})) return refused();
    const topic=await getTopic(source,key);
    return share(session,{guide:link.guide.text,head:link.guide.head,currentHead:topic.subject.headRefOid,
      stale:topic.subject.headRefOid!==link.guide.head});
  }
  if(action!=="write_pull_request_guides" || tool.settings().reviewGuide!==true || !textField(args.guide,4000,true)) return invalid();
  const stamp=tool.scope.github?.get(url.toLowerCase());
  if(!stamp?.head || stamp.source!==sourceId(source)) return invalid();
  if(!await session.confirm("change","githubGuide",{url,head:stamp.head,replace:!!link.guide,guide:args.guide})) return refused();
  const topic=await getTopic(source,key);
  if (topic.subject.headRefOid!==stamp.head || topic.revision!==stamp.revision || tool.settings().reviewGuide!==true) return refused();
  return save(putLink(before.value,{...link,head:stamp.head,guide:{head:stamp.head,text:args.guide}}),{saved:true,head:stamp.head});
}
