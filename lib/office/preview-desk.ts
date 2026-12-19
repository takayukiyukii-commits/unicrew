import type { Page, PageUpdate, WebControls } from "../../components/BrowserSurface";
import type { PageDisplay } from "../preview-display";
import type { WebState } from "../web-view";
import { recording } from "../page-recording";
import { webUrl } from "../web-address";
import { shareable } from "./workspace-scope";

// 普段の閲覧履歴やプロファイルへの参照を持たない。会話を切り替えたら破棄する。
export function previewUrl(value:unknown) {
  if (!shareable(value,2048)) return;
  const url=webUrl(value);
  if (!url || /(?:^|[?&#])(?:token|auth|access_token|session|password|key|code|secret|api_?key|signature)=/i.test(url.search+url.hash)) return;
  return url;
}

export class PreviewTab {
  readonly key=crypto.randomUUID();
  readonly page:Page;
  readonly controls:{current:WebControls|null}={current:null};
  state:WebState={url:null,back:false,forward:false};
  phase:PageUpdate="loading";
  display:PageDisplay={size:"fit",theme:"system",zoom:1};
  revision=0;
  owner?:string;
  lastOwner?:string;
  node:HTMLDivElement|null=null;
  element=(node:HTMLDivElement|null)=>{this.node=node;};
  get viewport(){return this.node?.querySelector<HTMLElement>("[data-web-area]")??undefined;}
  constructor(readonly origin:string,url:string,private refresh:()=>void){
    this.page={url,key:this.key,profile:"private",assisted:true};
  }
  update=(phase:PageUpdate)=>{
    if (phase==="loading") this.revision++;
    this.phase=phase;
    this.refresh();
  };
  status=(state:WebState)=>{
    const url=previewUrl(state.url);
    const current=url?.origin===this.origin ? url.href : null;
    if (current!==this.state.url) this.revision++;
    this.state={url:current,back:state.back===true,forward:state.forward===true};
    this.refresh();
  };
  visible=(owner?:string)=>{
    this.owner=owner;
    if (owner) this.lastOwner=owner;
    this.refresh();
  };
  get activeRecording(){
    const state=recording.read();
    return "owner" in state && !!this.lastOwner && state.owner===this.lastOwner;
  }
  stop(){
    if (this.activeRecording) recording.stop();
  }
  summary(){
    return {tab:this.key,...this.state,status:this.phase,visible:!!this.owner,
      width:this.display.customWidth??"fit",appearance:this.display.theme,recording:this.activeRecording};
  }
}

export class PreviewDesk {
  tabs:PreviewTab[]=[];
  selected?:PreviewTab;
  minimized=false;
  private change=0;
  private listeners=new Set<()=>void>();
  getSnapshot=()=>this.change;
  subscribe=(notify:()=>void)=>{this.listeners.add(notify);return ()=>{this.listeners.delete(notify);};};
  publish=()=>{this.change++; for (const notify of this.listeners) notify();};
  add(url:URL){
    if (this.tabs.length>=4 || this.selected?.activeRecording) return;
    const tab=new PreviewTab(url.origin,url.href,this.publish);
    this.tabs=[...this.tabs,tab];
    this.focus(tab);
    return tab;
  }
  byId(key:unknown){
    return key===undefined ? this.selected : this.tabs.find((v)=>v.key===key);
  }
  focus(tab:PreviewTab){
    if (!this.tabs.includes(tab) || (this.selected!==tab && this.selected?.activeRecording)) return false;
    this.selected=tab;
    this.minimized=false;
    this.publish();
    return true;
  }
  close(tab:PreviewTab){
    if (!this.tabs.includes(tab)) return false;
    tab.stop();
    this.tabs=this.tabs.filter((v)=>v!==tab);
    if (this.selected===tab) this.selected=this.tabs.at(-1);
    this.publish();
    return true;
  }
  clear=()=>{
    for (const tab of this.tabs) tab.stop();
    this.tabs=[];
    this.selected=undefined;
    this.minimized=false;
    this.publish();
  };
}
