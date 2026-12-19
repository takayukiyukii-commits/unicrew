// T3 Code 64fe9a63 apps/web/src/openVsxThemes.ts の配布先・ライセンス・容量確認を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { shareable } from "./office/shareable";
import { colorName } from "./color-themes";

export type Order="downloadCount"|"rating"|"timestamp"|"relevance";
export type Extension={publisher:string;name:string;version:string;license:string;title:string;verified:boolean;
  downloads:number;manifest:string;archive:string;digest:string};
const accepted=new Set(["0BSD","Apache-2.0","BSD-2-Clause","BSD-3-Clause","CC0-1.0","ISC","MIT","MPL-2.0","Unlicense"]);
const base="https://open-vsx.org/api/";
const content="https://openvsx.eclipsecontent.org/";
const MAX=20*1024*1024;
const allowed=/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const release=/^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)?$/;
export const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
function identifier(v:unknown):v is string{return typeof v==="string"&&allowed.test(v)}
export function searchWord(raw:string){
  const q=raw.trim();
  return shareable(raw,64)&&!/[\t\n\r]/.test(raw)&&/^[\p{L}\p{N} ._-]{1,64}$/u.test(q)?q:"";
}
function folder(publisher:string,name:string,version:string){
  if(!identifier(publisher)||!identifier(name)||version.length>80||!release.test(version))throw Error("identity");
  return publisher+"/"+name+"/"+version;
}
// レジストリが宣言した対象版のファイルだけ。転送先は追わず、実際の配布元へ同じ名前で取りに行く。
function file(dir:string,raw:unknown,ending:string){
  const path=base+dir+"/file/";
  if(typeof raw!=="string"||!raw.startsWith(path))throw Error("source");
  const name=raw.slice(path.length);
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(name)||!name.endsWith(ending)||
      (ending==="package.json"&&name!==ending))throw Error("source");
  return content+dir+"/"+name;
}
export function extensionInfo(value:unknown,publisher:string,name:string){
  if(!record(value)||!record(value.files)||typeof value.version!=="string"||
    value.namespace!==publisher||value.name!==name)throw Error("identity");
  if(typeof value.license!=="string"||!accepted.has(value.license))throw Error("license");
  const dir=folder(publisher,name,value.version);
  const info:Extension={publisher,name,version:value.version,license:value.license,title:colorName(value.displayName)||name,
    verified:value.verified===true,downloads:typeof value.downloadCount==="number"&&Number.isSafeInteger(value.downloadCount)&&value.downloadCount>=0?value.downloadCount:0,
    manifest:file(dir,value.files.manifest,"package.json"),archive:file(dir,value.files.download,".vsix"),digest:file(dir,value.files.sha256,".sha256")};
  return info;
}
async function boundedRead(url:string,max:number,signal:AbortSignal){
  signal.throwIfAborted();
  if(!url.startsWith(content)&&!url.startsWith(base))throw Error("source");
  const timeout=new AbortController();
  const cancel=()=>timeout.abort();
  signal.addEventListener("abort",cancel,{once:true});
  const id=setTimeout(cancel,15000);
  try{
    const res=await fetch(url,{signal:timeout.signal,credentials:"omit",referrerPolicy:"no-referrer",redirect:"error",cache:"no-store"});
    if(!res.ok||!res.body||res.redirected||Number(res.headers.get("content-length"))>max){
      timeout.abort();
      throw Error("download");
    }
    const stream=res.body.getReader();
    let buffer=new Uint8Array(Math.min(max,4096));
    let size=0;
    try{
      for(;;){
        const next=await stream.read();
        if(next.done)break;
        size+=next.value.length;
        if(size>max){await stream.cancel();throw Error("size")}
        if(size>buffer.length){
          const larger=new Uint8Array(Math.min(max,Math.max(buffer.length*2,size)));
          larger.set(buffer);
          buffer=larger;
        }
        buffer.set(next.value,size-next.value.length);
      }
    }finally{stream.releaseLock()}
    timeout.signal.throwIfAborted();
    return buffer.slice(0,size);
  }finally{
    clearTimeout(id);
    signal.removeEventListener("abort",cancel);
  }
}
function utf8(data:Uint8Array){return new TextDecoder("utf-8",{fatal:true}).decode(data)}
async function detail(publisher:string,name:string,signal:AbortSignal){
  if(!identifier(publisher)||!identifier(name))throw Error("identity");
  const data=await boundedRead(base+publisher+"/"+name,256*1024,signal);
  return extensionInfo(JSON.parse(utf8(data)),publisher,name);
}
export async function searchThemes(input:string,sort:Order,signal:AbortSignal){
  const query=searchWord(input);
  if(!query||!["downloadCount","rating","timestamp","relevance"].includes(sort))throw Error("search");
  const url=new URL(base+"-/search");
  url.search=new URLSearchParams({query,category:"Themes",sortBy:sort,sortOrder:"desc",size:"12"}).toString();
  const result:unknown=JSON.parse(utf8(await boundedRead(url.href,512*1024,signal)));
  if(!record(result)||!Array.isArray(result.extensions))throw Error("search");
  const entries=result.extensions.slice(0,12);
  const matches=new Map<string,Extension>();
  let skipped=0;
  for(let i=0;i<entries.length;i+=3){
    const jobs=await Promise.allSettled(entries.slice(i,i+3).map(async entry=>{
      if(!record(entry)||!identifier(entry.namespace)||!identifier(entry.name))throw Error("identity");
      return detail(entry.namespace,entry.name,signal);
    }));
    signal.throwIfAborted();
    for(const job of jobs){
      if(job.status==="rejected"){skipped++;continue}
      const ext=job.value;
      matches.set(ext.publisher+"."+ext.name,ext);
    }
  }
  return {list:[...matches.values()],skipped};
}
export async function readTheme(ext:Extension,signal:AbortSignal){
  const current=await detail(ext.publisher,ext.name,signal);
  for(const key of ["version","license","manifest","archive","digest","verified"] as const){
    if(current[key]!==ext[key])throw Error("changed");
  }
  const manifest=await boundedRead(current.manifest,256*1024,signal);
  const checksum=utf8(await boundedRead(current.digest,256,signal)).trim().split(/\s+/)[0];
  if(!/^[a-f0-9]{64}$/i.test(checksum))throw Error("checksum");
  const bytes=await boundedRead(current.archive,MAX,signal);
  if(bytesToHex(sha256(bytes))!==checksum.toLowerCase())throw Error("checksum");
  signal.throwIfAborted();
  const {extractThemes}=await import("./open-vsx-theme");
  const choices=await extractThemes(bytes.buffer,manifest,current);
  signal.throwIfAborted();
  return choices;
}
