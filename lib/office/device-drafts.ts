import {sha256} from "@noble/hashes/sha2.js";
import {bytesToHex, utf8ToBytes} from "@noble/hashes/utils.js";
import {agentAddress} from "./agents";
import {draftKey} from "./composer-drafts";
import {shareable} from "./shareable";
import type {Office,Staff} from "./types";

import {draftPrefix as prefix} from "../draft-storage";
type Texts = Record<string,string>;
type Snapshot = {raw:string|null; text:string; scope:string; conflict?:boolean};
type KeyValue = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Problem = "changed" | "private" | "storage";
const keysOf = (o:Office) => o.staff.map(s=>draftKey(o,s));

function scopeOf(o: Office, staff: Staff) {
  const recipient=agentAddress(staff);
  if(!recipient || !o.id || !o.workspace || o.legacy)return "";
  // 宛先や作業場所が変わった下書きは他のAIへ復元しない。個別指示の本文も残さない。
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([o.id,o.createdAt,o.workspace,recipient,staff.lead===true]))));
}
function permitted(text:string) {
  return shareable(text,16000) &&
    !/(?:\b(?:password|passphrase|private key|api[_ -]?key|credential|authorization|secret|cookie|token)\b|パスワード|秘密鍵|認証情報|暗証番号|認証コード|確認コード|(?:^|\s)[A-Za-z0-9+_=-]{36,}|https?:\/\/\S+[?#]\S+)/iu.test(text);
}

export function draftOffices(offices:Office[],texts:Texts) {
  return new Set(offices.filter(o=>keysOf(o).some(key=>texts[key]?.trim())).map(o=>o.id));
}

/** 利用者が選んだ時だけ、入力途中の本文を宛先単位で保存する。添付と今回だけの設定は受け取らない。 */
export class DeviceDrafts {
  private known=new Map<string,Snapshot>();
  private enabled=false;
  private previous:Texts={};
  private offices:Office[]=[];
  private routes=new Map<string,{office:Office;staff:Staff}>();

  sync(enabled:boolean,offices:Office[],texts:Texts,storage?:KeyValue) {
    const restored:Texts={};
    let problem:Problem|undefined;
    if(!enabled){
      this.enabled=false;
      this.previous={};
      this.offices=[];
      this.known.clear();
      this.routes.clear();
      return {restored,problem};
    }
    const changedOffices=this.offices!==offices;
    if(changedOffices){
      this.offices=offices;
      this.routes.clear();
      for(const office of offices)for(const staff of office.staff){
        this.routes.set(draftKey(office,staff),{office,staff});
      }
    }
    const initial=!this.enabled;
    this.enabled=true;
    if(!initial&&!changedOffices&&this.previous===texts)return {restored,problem};
    const keys=initial||changedOffices?this.routes.keys():new Set([...Object.keys(this.previous),...Object.keys(texts)]).keys();
    for(const key of keys){
      const pair=this.routes.get(key);
      if(!pair)continue;
      const text=texts[key]??"";
      const prior=this.known.get(key);
      if(prior?.conflict){
        if(text!==prior.text)problem="changed";
        continue;
      }
      if(prior && !changedOffices && text===prior.text)continue;
      const name=prefix+key;
      try{
        const store=storage??window.localStorage;
        const scope=scopeOf(pair.office,pair.staff);
        if(!scope)continue;
        if(prior && prior.scope===scope && text===prior.text)continue;
        const raw=store.getItem(name);
        if(!prior&&raw!==null){
          const item=JSON.parse(raw);
          if(!item || typeof item.text!=="string" || typeof item.scope!=="string" || !permitted(item.text))
            throw new Error("DRAFT_FORMAT");
          if(item.scope===scope&&!text){
            this.known.set(key,{raw,text:item.text,scope});
            restored[key]=item.text;
            continue;
          }
          if(item.scope!==scope || item.text!==text){
            this.known.set(key,{raw,text,scope,conflict:true});
            problem="changed";
            continue;
          }
        }
        if(prior && raw!==prior.raw) {
          // 別の窓で入力が続いている場合は、古い画面から書き戻さない。
          this.known.set(key,{raw,text,scope,conflict:true});
          problem="changed";
          continue;
        }
        if(prior && prior.scope!==scope && text && text===prior.text){
          problem="changed";
          continue;
        }
        const next=text.trim()&&permitted(text)?JSON.stringify({scope,text}):null;
        if(raw!==next){
          if(next===null)store.removeItem(name);
          else store.setItem(name,next);
        }
        if(!next&&text.trim()&&!problem)problem="private";
        this.known.set(key,{raw:next,text,scope});
      }catch(error){
        console.warn("PCの下書きを読み書きできませんでした",error instanceof Error?error.name:"storage");
        problem="storage";
      }
    }
    this.previous=texts;
    return {restored,problem};
  }
}
