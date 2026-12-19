import { shareable } from "./shareable";
import type { StaffRuntime } from "./types";

type Tool = StaffRuntime["tools"][string];
interface Failure { action: number; code?: string }
export interface WorkDetails {
  notes: string[];
  failures: Failure[];
  omitted?: true;
}

// エラー本文は表示中の記録からだけ引く。JSON保存、転送、引用、報告、次のAIの入力には付けない。
const messages = new WeakMap<Failure,string>();
export const failureMessage = (entry:Failure) => messages.get(entry);
const codePattern = /\b(?:EACCES|ENOENT|EEXIST|ENOSPC|EPERM|ETIMEDOUT|ENOTFOUND|ECONN(?:RESET|REFUSED)|EADDRINUSE|ERR_MODULE_NOT_FOUND|TS\d{4,5}|HTTP [45]\d\d|E\d{4}|exit code [0-9]{1,3})\b/i;
const maxNotes = 6;
const maxLength = 1200;
const maxFailures = 8;

function visible(value:unknown):value is string {
  return shareable(value,16000) &&
    !/(?:\[\[|［［|(?:<\/?|^\s*)(?:think(?:ing)?|analysis|reasoning|system|developer|instructions?|tool_call)\b|(?:^|[\s"'\\/])(?:\.env\b|\.ssh\b|credentials?\b|secrets?\b)|(?:\b(?:password|token|api[_ -]?key|cookie|bearer|authorization|passwords?)\b|パスワード|秘密鍵|暗証番号)|[A-Za-z0-9_+/=-]{36,})/im.test(value);
}

function shorten(value:string,max:number) {
  return value.length<=max ? value : value.slice(0,max-1).replace(/[\uD800-\uDBFF]$/,"")+"…";
}

export function explanation(value:unknown) {
  return visible(value) ? shorten(value.trim(),500) : undefined;
}

// 先に全文を確認する。切った後では行末や続きにある鍵を見落とす。
export function failureDetail(text:string) {
  if (!visible(text)) return;
  return { message:shorten(text.trim(),600), code:text.match(codePattern)?.[0] };
}

function note(target:WorkDetails,value:unknown) {
  if (typeof value!=="string" || !value.trim()) return;
  const text=explanation(value);
  if (!text || target.notes.at(-1)===text) return;
  const remaining=maxLength-target.notes.reduce((n,x)=>n+x.length,0);
  if (target.notes.length>=maxNotes || remaining<20) { target.omitted=true; return; }
  target.notes.push(shorten(text,remaining));
  if(text.length>remaining) target.omitted=true;
}

export function workDetails(tools:Tool[]) {
  const out:WorkDetails={notes:[],failures:[]};
  tools.forEach((tool,i)=>{
    note(out,tool.note);
    if(!tool.error)return;
    if(out.failures.length>=maxFailures) {out.omitted=true;return;}
    const data=tool.diagnostic;
    const entry: Failure={action:i+1,...(data?.code && {code:data.code})};
    if(data?.message) messages.set(entry,data.message);
    out.failures.push(entry);
  });
  return out.notes.length||out.failures.length ? out : undefined;
}

export function readWorkDetails(value:unknown) {
  if (!value||typeof value!=="object")return;
  const v=value as WorkDetails;
  const out:WorkDetails={notes:[],failures:[],...(v.omitted===true&&{omitted:true as const})};
  if(Array.isArray(v.notes)) for(const text of v.notes.slice(0,maxNotes))note(out,text);
  if(Array.isArray(v.failures))for(const item of v.failures.slice(0,maxFailures)) {
    if(!Number.isSafeInteger(item?.action)||item.action<1||item.action>100000)continue;
    const code=typeof item.code==="string"&&item.code.length<=24&&item.code.match(codePattern)?.[0]===item.code ? item.code : undefined;
    out.failures.push({action:item.action,...(code&&{code})});
  }
  return out.notes.length||out.failures.length ? out : undefined;
}
