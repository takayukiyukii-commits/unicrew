import type { Arrangement } from "./conversation-list";
import { isTicket } from "./device-receipt";
import { shareable } from "./shareable";

// 同じ名前の別の話題を混ぜない。以前の会話は今までどおり名前で並べ、明示的にまとめた時だけ番号を持つ。
export type TopicGroup={id:string; pcs?:string[]};
const normalized=(s:string)=>s.normalize("NFKC").toLowerCase().trim();
export function validGroup(group:TopicGroup|undefined) {
  if (!group || !isTicket(group.id) || Object.keys(group).some(k=>k!=="id"&&k!=="pcs")) return false;
  const names=group.pcs;
  return names===undefined || (Array.isArray(names)&&names.length>0&&names.length<=8&&new Set(names).size===names.length&&
    names.every(label=>shareable(label,40)&&label.trim()===label&&!/[\p{Cc}\p{Zl}\p{Zp}]/u.test(label)));
}
export function topicIdentity(v:Arrangement) {
  return v.topic ? v.group ? "id:"+v.group.id : normalized(v.topic) : "";
}

export function changeTopic(before:Arrangement, topic?:string, group?:TopicGroup):Arrangement {
  const value={...before};
  delete value.group;
  delete value.topic;
  if (topic) {
    value.topic=topic;
    if (group) value.group=group;
  }
  return value;
}

// 同名が複数なら、名前だけで参加先を決めない。選択済みの話題を開いて追加してもらう。
export function uniqueTopic(known:Arrangement[], name:string):TopicGroup|undefined|null {
  const same=known.filter(v=>v.topic&&normalized(v.topic)===normalized(name));
  if (new Set(same.map(topicIdentity)).size>1) return null;
  return same[0]?.group && {id:same[0].group.id};
}
export function linkTopicHere(value:Arrangement, name:string, id:string, pc:string):Arrangement|undefined {
  if (value.topic && normalized(value.topic)!==normalized(name) || value.group && value.group.id!==id) return;
  const pcs=Array.from(new Set([...(value.group?.pcs??[]),pc]));
  if (!validGroup({id,pcs})) return;
  return changeTopic(value,name,{id,pcs});
}
