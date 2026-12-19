import {t, type Locale} from "../i18n";
import {withRoutineTurn,type RoutineGate} from "../routine-delivery";
import {targetOf} from "../routine-target";
import {newRoutineId} from "../routines";
import {loadSettings} from "../storage";
import type {AppSettings} from "../types";
import {sendBossInstruction} from "./boss-bus";
import {pullContext} from "./chat-pull";
import {arrangement,revise,type Revision} from "./conversation-list";
import {canWake} from "./github-tool-links";
import {getTopic,topicName,topicSource,type Topic,type TopicSource} from "./github-topic";
import {loadOffices} from "./store";
import {hereLinks,linkTopic,putLink,sameTopic,type TopicLink} from "./topic-links";
import type {Office} from "./types";

export const githubAllowed=(s:AppSettings)=>s.conversationTools===true && s.workspaceTools===true && s.githubTools===true;
export type Notice=(name:string,number:number,reason:NonNullable<TopicLink["notice"]>)=>void;
function currentOffice(office:Office,link:TopicLink){
  const all=loadOffices().filter((v)=>v.id===office.id);
  const selected=all[0];
  return all.length===1 && !!selected && selected.createdAt===office.createdAt && pullContext(selected)===link.context?selected:undefined;
}

function unchanged(office:Office,before:Revision,link:TopicLink){
  const current=currentOffice(office,link);
  if (!current) return;
  const now=arrangement(current);
  if (now.failed || now.raw!==before.raw) return;
  return current;
}

function stop(before:Revision,link:TopicLink,office:Office,reason:NonNullable<TopicLink["notice"]>,notice:Notice){
  if(revise(before,putLink(before.value,{...link,watch:undefined,notice:reason}))) notice(office.name,link.number,reason);
}

/** 監視を1回分消費したと記録できたときだけ、確認済みの担当へ固定の要約依頼を渡す。 */
export async function reportChange(office:Office,before:Revision,link:TopicLink,source:TopicSource,
    topic:Topic,locale:Locale,notice:Notice,active:()=>boolean){
  const watch=link.watch;
  if(!watch || !active())return;
  await withRoutineTurn((opened)=>{
    const current=unchanged(office,before,link);
    if (!current || !active()) return;
    const latest=loadSettings();
    if (!githubAllowed(latest) || source.project.repo.toLowerCase()!==link.repo.toLowerCase() ||
      source.branch!==watch.branch || source.head!==watch.head || watch.viewer!==topic.viewer ||
      (watch.wake && canWake(current,latest)!==watch.team)) {
      stop(before,link,current,"paused",notice);
      return;
    }
    if (watch.until<=Date.now()) {stop(before,link,current,"expired",notice);return;}
    if (topic.revision===watch.revision) return;
    const next=linkTopic(before.value,current,source,link,topic);
    const found=hereLinks(current,next,link.repo).find((item)=>sameTopic(item,link));
    if(!found) return;
    let delivered=false;
    const commit=(reason:"updated"|"reported")=>{
      if(delivered || !active()) return false;
      const saved=revise(before,putLink({...next,unread:true},{...found,watch:undefined,notice:reason}));
      if(!saved) return false;
      delivered=true;
      notice(current.name,link.number,reason);
      return true;
    };
    const target=targetOf(current);
    if (watch.wake && opened && target) {
      const gate:RoutineGate=(id)=>id!==current.id || opened.filter((v)=>v===id).length!==1?
        "severalWindows":commit("reported")?"ready":"recordFailed";
      gate.reviewedTeam=watch.team;
      gate.routine={id:newRoutineId(),manual:false,label:topicName(link)};
      if(target.root) gate.background=(id,prepare)=>{
        if(id!==current.id || opened.includes(id)) return "severalWindows";
        return prepare() && commit("reported")?"ready":"recordFailed";
      };
      const failed=topic.checks.filter((v)=>v.state==="failed").length;
      const pending=topic.checks.filter((v)=>v.state==="pending").length;
      // リポジトリ上の文章やブランチ名は AI の依頼文に入れない。
      const prompt=t("topicWatch.prompt",{number:link.number,state:t("topicWatch."+found.state,locale),failed,pending},locale);
      const result=sendBossInstruction(prompt,target,gate);
      if(result==="accepted" && delivered) return;
    }
    if(!delivered && !commit("updated")) console.warn("PRの変化を会話に記録できませんでした");
  });
}

export async function checkWatches(locale:Locale,notice:Notice,active:()=>boolean) {
  if(!active()) return;
  for(const office of loadOffices()){
    const stored=arrangement(office);
    if (stored.failed) continue;
    for(const link of stored.value.links??[]){
      const watch=link.watch;
      if(!watch || !active()) continue;
      const before=arrangement(office);
      const saved=before.value.links?.find((v)=>sameTopic(v,link) && v.repo===link.repo && v.context===link.context);
      if(before.failed || JSON.stringify(saved?.watch)!==JSON.stringify(watch))continue;
      const latest=loadSettings();
      if(!githubAllowed(latest) || !currentOffice(office,link) || (watch.wake && canWake(office,latest)!==watch.team)) {
        stop(before,link,office,"paused",notice);
        continue;
      }
      if (watch.until<=Date.now()) {stop(before,link,office,"expired",notice);continue;}
      try {
        const source=await topicSource(office);
        if(!active() || !unchanged(office,before,link))continue;
        if(!source || source.project.repo.toLowerCase()!==link.repo.toLowerCase() || source.branch!==watch.branch ||
            source.head!==watch.head || !githubAllowed(loadSettings())) {stop(before,link,office,"paused",notice);continue;}
        const topic=await getTopic(source,link);
        await reportChange(office,before,link,source,topic,locale,notice,active);
      } catch {
        console.warn("PRの確認を続けられないため停止しました");
        if(active() && unchanged(office,before,link)) stop(before,link,office,"failed",notice);
      }
    }
  }
}
