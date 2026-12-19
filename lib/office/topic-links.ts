import {pullContext, pullHere, type ChatPull} from "./chat-pull";
import type {Arrangement} from "./conversation-list";
import {topicState,type Topic,type TopicKey,type TopicSource} from "./github-topic";
import type {Office} from "./types";

export type Watch={revision:string;team:string;viewer:string;branch:string;head:string;until:number;wake:boolean};
export type TopicLink=TopicKey & {
  repo:string;context:string;state:"open"|"draft"|"closed"|"merged";head?:string;
  guide?:{head:string;text:string};
  watch?:Watch;
  notice?:"updated"|"expired"|"paused"|"reported"|"failed";
};

const sha=(v:unknown)=>typeof v==="string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v);
const hash=(v:unknown)=>typeof v==="string" && /^[a-f0-9]{64}$/.test(v);
export const sameTopic=(a:TopicKey,b:TopicKey)=>a.kind===b.kind && a.number===b.number;
export const linkId=(v:TopicKey)=>v.kind+"/"+v.number;
export const maxLinks=24;
export function validTopicLinks(links:TopicLink[]) {
  if (!Array.isArray(links) || links.length>maxLinks) return false;
  const unique=new Set<string>();
  return links.every((v)=>{
    if (!v || typeof v!=="object" || !(v.kind==="issue" || v.kind==="pull") ||
      typeof v.repo!=="string" || !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(v.repo) ||
      typeof v.context!=="string" || !v.context || !Number.isSafeInteger(v.number) || v.number<1 || v.number>2147483647 ||
      !["open","draft","closed","merged"].includes(v.state) ||
      (v.notice!==undefined && !["updated","paused","expired","failed","reported"].includes(v.notice))) return false;
    const id=JSON.stringify([v.context,v.repo.toLowerCase(),v.kind,v.number]);
    if (unique.has(id)) return false;
    unique.add(id);
    if(v.kind==="issue") return v.watch===undefined && v.guide===undefined && v.head===undefined && (v.state==="open"||v.state==="closed");
    if (!sha(v.head)) return false;
    if (v.guide!==undefined && (!v.guide || !sha(v.guide.head) || typeof v.guide.text!=="string" || !v.guide.text.trim() ||
      v.guide.text.length>4000 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(v.guide.text))) return false;
    const w=v.watch;
    return w===undefined || (!!w && typeof w.wake==="boolean" && hash(w.revision) &&
      (w.wake?hash(w.team):w.team==="") && typeof w.viewer==="string" && /^[A-Za-z0-9_-]{1,100}$/.test(w.viewer) &&
      typeof w.branch==="string" && !!w.branch && sha(w.head) && Number.isSafeInteger(w.until) && w.until>0);
  });
}

export function hereLinks(office:Office,value:Arrangement,repo?:string) {
  return (value.links??[]).filter((v)=>v.context===pullContext(office) && (!repo || v.repo.toLowerCase()===repo.toLowerCase()));
}

export function allLinks(office:Office,value:Arrangement,repo:string):TopicLink[] {
  const list=hereLinks(office,value,repo);
  const legacy=pullHere(office,value.pull);
  if(legacy && legacy.repo.toLowerCase()===repo.toLowerCase() && !list.some((v)=>v.kind==="pull" && v.number===legacy.number)) {
    list.unshift({kind:"pull",number:legacy.number,repo,context:legacy.context,state:legacy.state,head:legacy.head});
  }
  return list;
}

export function putLink(value:Arrangement,link:TopicLink):Arrangement {
  const links=[...(value.links??[])];
  const i=links.findIndex((v)=>sameTopic(v,link) && v.context===link.context && v.repo.toLowerCase()===link.repo.toLowerCase());
  if(i>=0) links[i]=link; else links.push(link);
  return {...value,links};
}

export function withoutLink(value:Arrangement,link:TopicLink):Arrangement {
  const matches=(repo:string,context:string)=>repo.toLowerCase()===link.repo.toLowerCase() && context===link.context;
  const links=value.links?.filter((v)=>!sameTopic(v,link) || !matches(v.repo,v.context));
  const pull=value.pull;
  const clear=link.kind==="pull" && pull && matches(pull.repo,pull.context) && pull.number===link.number;
  return {...value,links:links?.length?links:undefined,pull:clear?undefined:pull};
}

export function linkTopic(value:Arrangement,office:Office,source:TopicSource,key:TopicKey,topic:Topic):Arrangement{
  const repo=source.project.repo;
  const context=pullContext(office);
  const s=topic.subject;
  const old=hereLinks(office,value,repo).find((v)=>sameTopic(v,key));
  const item:TopicLink={...old,kind:key.kind,number:key.number,repo,context,state:topicState(topic),head:s.headRefOid??undefined};
  const next=putLink(value,item);
  // 既存の「対応済み」は手元のブランチとコミットが両方一致する1件だけに使う。
  const current=next.pull;
  if(key.kind==="pull" && s.headRefOid===source.head && !s.isCrossRepository && s.headRefName===source.project.searchBranch &&
      (!current || (current.context===context && current.repo===repo && current.number===key.number && current.head===source.head))){
    const mergedAt=s.mergedAt ? Date.parse(s.mergedAt):null;
    if(!s.merged || (mergedAt && mergedAt<=Date.now())){
      const pull:ChatPull={context,repo,number:s.number,head:source.head,branch:source.branch,
        searchBranch:source.project.searchBranch,state:s.merged?"merged":s.closed?"closed":"open",mergedAt};
      next.pull=pull;
    }
  }
  return next;
}
