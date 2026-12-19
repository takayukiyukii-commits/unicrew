import { webUrl, type BrowserProfile } from "./web-address";
import { projectKey } from "./project-settings";
import { stripAnsi } from "./terminal-status";
import { shareable } from "./office/shareable";

type Item={url:string;time:number};
const pages=new Map<string,string[]>();
const running=new Map<string,Item[]>();
export const NEW_SERVICE="unicrew:local-preview-added";
const key=(folder:string,profile:BrowserProfile)=>JSON.stringify([projectKey(folder),profile]);
const MAX_AGE=2*60*60*1000;

function store<T>(data:Map<string,T[]>,id:string,items:T[]){
  data.delete(id);
  if(items.length)data.set(id,items.slice(0,8));
  while(data.size>32)data.delete(data.keys().next().value!);
}

/** 端末の作業フォルダ単位で、起動案内にあったローカルの開発用URLだけを覚える。 */
export function serviceOrigin(value:string) {
  const url=webUrl(value);
  if(!url||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||Number(url.port)<1024)return;
  return url.origin;
}

export function serviceLine(folder:string|null,value:string,now=Date.now()){
  if(!folder||!value||value.length>2048)return;
  const text=stripAnsi(value).trim();
  const candidate=text.match(/(?:\blocal\b|\bserver (?:is )?(?:running|started|listening)(?: (?:on|at))?|\b(?:listening|serving|ready) (?:on|at)|起動しました)[\s:：-]*(https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{4,5})(?=[/\s]|$)/i)?.[1];
  if(!candidate)return;
  const url=serviceOrigin(candidate.replace("://0.0.0.0:","://127.0.0.1:"));
  if(!url)return;
  const id=projectKey(folder);
  const current=running.get(id)??[];
  store(running,id,[{url,time:now},...current.filter(x=>x.url!==url)]);
  if(!current.some(x=>x.url===url&&now-x.time<30_000)&&typeof window!=="undefined")window.dispatchEvent(new Event(NEW_SERVICE));
}

/** 行の途中で切れて届く場合に備える。改行前の短い断片はこの端末内だけに置く。 */
export function watchServices(){
  let tail="",previous:string|null=null;
  return (folder:string|null,chunk:string)=>{
    if(folder!==previous)tail="";
    previous=folder;
    if(!folder||!chunk)return;
    const lines=(tail+chunk.slice(-32000)).split(/[\n\r]/);
    tail=lines.pop()?.slice(-2048)??"";
    for(const line of lines.slice(-96))if(/https?:\/\//i.test(line))serviceLine(folder,line);
    // ポート番号の途中かもしれない行は、区切りが来るまで候補にしない。
    if(/:\d+\/(?:\s|$)/.test(tail))serviceLine(folder,tail);
  };
}

export function recentPage(raw:string) {
  const u=webUrl(raw);
  if(!u||u.href.length>1600)return;
  let path:string;
  try{path=decodeURIComponent(u.pathname);}catch{return;}
  // 検索語・位置・招待/認証の経路を履歴候補にしない。短いURLだけを保持する。
  if(!shareable(u.origin+path,300)||/[\\?#%]/.test(path)||
      /(?:^|[/._-])(?:account|sign[-_]?in|login|logout|reset|auth|oauth2?|callback|sso|invite|secret|connect|token|password|verify|session|magic|private|credentials?)(?:$|[/._-])/i.test(path)||
      /[a-zA-Z0-9_-]{32,}/.test(path)||/\b[0-9]{8,}\b/.test(path))return;
  u.search="";u.hash="";
  return u.href;
}

export function rememberPage(folder:string|null,profile:BrowserProfile,address:string) {
  if(!folder||profile==="private")return;
  const url=recentPage(address);
  if(!url)return;
  const id=key(folder,profile);
  store(pages,id,[url,...(pages.get(id)??[]).filter(x=>x!==url)]);
}

export function places(folder:string,profile:BrowserProfile,now=Date.now()){
  if(profile==="private")return {recent:[],origins:[]};
  const recent=[...(pages.get(key(folder,profile))??[])];
  const local=recent.map(serviceOrigin).filter((x):x is string=>!!x);
  const observed=(running.get(projectKey(folder))??[]).filter(x=>now-x.time<MAX_AGE&&now>=x.time);
  return {recent,origins:Array.from(new Set([...observed.map(x=>x.url),...local])).slice(0,8)};
}

export function clearPlaces(folder:string,profile:BrowserProfile){
  if(profile==="private")return;
  pages.delete(key(folder,profile));
  running.delete(projectKey(folder));
}

export async function activeServices(origins:string[]){
  if(!origins.length)return [];
  const {invoke}=await import("@tauri-apps/api/core");
  const active=await invoke<string[]>("preview_services",{origins});
  return origins.filter(x=>active.includes(x));
}
