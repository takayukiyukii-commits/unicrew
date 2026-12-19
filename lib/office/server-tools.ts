import { parseMcpRules, saveMcpRules, resolveMcp, type McpProvider, type McpNames, type McpScope, type McpSnapshot } from "../agent-mcp";
import { activeExtra, combinedExtra, extraName, extraPrefix, extraSnapshot, extraValue, parseExtra, saveExtra,
  type ExtraRules, type ExtraTransport } from "../agent-servers";
import { t } from "../i18n";
import { agentMcpNames, pickEditorFile } from "../tauri";
import { mcpEnabled, mcpPage, mcpProposal, mcpSamePlace, mcpView, saveMcpProposal, type McpView } from "./mcp-tools";
import { loadOffices } from "./store";
import { dataAnswer, invalid, refused, shareData, type ToolResult } from "./tool-review";
import type { Office } from "./types";
import { integer, only, sameMembers, shareable, type WorkspaceTool } from "./workspace-scope";

export const SERVER_ACTIONS=["mcp_servers_read","mcp_server_update"];
export type ServerSnapshot={view:McpView;names:McpNames;extra:McpSnapshot;shown:string[]};

async function snapshot(office:Office,provider:McpProvider,profile?:string):Promise<ServerSnapshot|undefined>{
  const data=await agentMcpNames(provider,office.workspace,...(profile === undefined ? [] : [profile]));
  if(!data?.entries || typeof data.entries!=="object" || Array.isArray(data.entries) || typeof data.partial!=="boolean")return;
  const entries=Object.fromEntries(Object.entries(data.entries).sort(([a],[b])=>a.localeCompare(b)));
  const view=mcpView(office,provider,Object.keys(entries));
  if (!view) return;
  const extra=extraSnapshot(provider,view.target?.root);
  if(!activeExtra(extra))return;
  return {view,names:{...data,entries},extra,shown:[]};
}

const sameSnapshot=(first:ServerSnapshot,next?:ServerSnapshot)=>!!next &&
  JSON.stringify([first.view,first.names,first.extra])===JSON.stringify([next.view,next.names,next.extra]);

function readRules(stamp:ServerSnapshot){
  const shared=parseExtra(stamp.extra.shared,"shared");
  const project=parseExtra(stamp.extra.project,"project");
  const {before,provider}=stamp.view;
  const disabled=resolveMcp(provider,{shared:before.shared,project:before.project});
  const chat=parseMcpRules(provider,"chat" in before ? before.chat : null);
  if (!shared || !project || !disabled || !chat)return;
  const records=combinedExtra(shared,project);
  const names=stamp.view.names.filter(key=>!records[key] || Object.hasOwn(stamp.names.entries,key) || !chat[key]);
  return {shared,project,records,chat,
    taken:new Set([...names,...disabled].map((name)=>name.toLowerCase()))};
}

export function serverPage(stamp:ServerSnapshot,offset:number) {
  const rules=readRules(stamp);
  if(!rules || !integer(offset,0,10000)) return;
  const {view,names}=stamp;
  const added=Object.keys(rules.records).sort();
  const ids=[...new Set([...view.names,...added])].filter((name)=>shareable(name,100));
  if (offset>0 && offset>=ids.length) return;
  const shown=ids.slice(offset,offset+20);
  const servers=shown.map((name)=>{
    const server=rules.records[name];
    if(server) {
      const own=rules.project[name];
      const shared=rules.shared[name];
      return {name,origin:"unicrew",transport:server.kind,
        scope:name.startsWith(extraPrefix("shared"))?"shared":"project",
        enabled:server.enabled && !rules.chat[name],shared:shared?.enabled,
        ...(rules.chat[name] ? {chat:"off"} : {}),
        projectOverride:!!own && "ref" in own && own.ref===server.id,
        conflict:rules.taken.has(name.toLowerCase())};
    }
    const raw=mcpPage(view,{offset:view.names.indexOf(name)});
    if(!raw) throw Error("MCP_INVALID");
    const status=JSON.parse(raw).servers[0];
    return {...status,origin:"cli",disabledInCli:names.entries[name]?.disabledInCli===true};
  });
  return {shown,data:{provider:view.provider,projectScope:!!view.target,partial:names.partial,canAdd:names.canAdd===true,
    servers,nextOffset:offset+shown.length<ids.length?offset+shown.length:null}};
}

type Change={scope:McpScope;name:string;operation:string;transport?:ExtraTransport};
export function prepareServer(stamp:ServerSnapshot,change:Change){
  const rules=readRules(stamp);
  const {scope,name,operation,transport}=change;
  if(!rules || stamp.names.partial || !stamp.names.canAdd || (scope==="project" && !stamp.view.target)) return;
  const key=operation==="add"?extraName(scope,name):name;
  if(!key || (operation!=="add" && !stamp.shown.includes(key))) return;
  const row=rules.records[key];
  const own=key.startsWith(extraPrefix(scope));
  const next:ExtraRules={...rules[scope]};
  if(operation==="add" || operation==="replace"){
    if(!transport || !own || (operation==="add"?!!row:!row) || rules.taken.has(key.toLowerCase())) return;
    const value=extraValue(transport.kind,transport.value);
    if (!value || !shareable(value,320)) return;
    // 置き換え時も新しい接続先としてオフで保存し、以前のプロジェクトの許可を引き継がない。
    next[key]={id:crypto.randomUUID(),kind:transport.kind,value,enabled:false};
  }else{
    if (!row || transport || (!own && scope!=="project"))return;
    if (operation==="remove"){
      if(!own) return;
      delete next[key];
    }else if(operation==="inherit"){
      if(own || !next[key] || !("ref" in next[key]) || next[key].ref!==row.id) return;
      delete next[key];
    }else if(operation==="enable" || operation==="disable"){
      const enabled=operation==="enable";
      if (enabled && rules.taken.has(key.toLowerCase()))return;
      next[key]=own?{...row,enabled}:{ref:row.id,enabled};
    }else return;
  }
  const raw=JSON.stringify(next);
  if(!parseExtra(raw,scope) || raw===JSON.stringify(rules[scope]))return;
  const active=activeExtra({...stamp.extra,[scope]:raw});
  if(!active)return;
  const enabledHere=!rules.chat[key] && active.some((v)=>v.name===key);
  if((operation==="disable" && enabledHere) || (operation==="enable" && !enabledHere))return;
  const details={name:key,operation,scope,transport:transport?.kind??row?.kind,
    previous:row?.value,destination:transport?.value,enabledHere};
  return {key,next,details,enabledHere};
}

export async function serverAction(tool:WorkspaceTool,members:Office[]):Promise<ToolResult>{
  const {office,call:{action,arguments:args},scope:turn,locale}=tool;
  const provider=tool.staff.provider;
  const valid=()=>mcpEnabled(tool.settings()) && sameMembers(tool,members);
  if((provider!=="claude" && provider!=="codex") || !valid()) return [false,"Only the current Claude or Codex lead can use this tool, with MCP and workspace permissions."];
  const title=(name:string)=>t("toolReview."+name,undefined,locale);
  try{
    if(action==="mcp_servers_read"){
      const offset=args.offset??0;
      if(!only(args,["offset"]) || !integer(offset,0,10000)) return invalid();
      const before=turn.servers;
      delete turn.servers;
      const stamp=await snapshot(office,provider,tool.staff.cliProfile);
      if(!stamp || !valid())return refused();
      const page=serverPage(stamp,offset);
      if(!page)return invalid();
      const result=await shareData(tool,title("serverList"),page.data);
      if(!result[0] || !valid())return refused();
      stamp.shown=before && sameSnapshot(before,stamp)?[...new Set([...before.shown,...page.shown])]:page.shown;
      turn.servers=stamp;
      return result;
    }
    const stamp=turn.servers;
    if(!stamp || stamp.view.provider!==provider || !sameSnapshot(stamp,await snapshot(office,provider,tool.staff.cliProfile)) || !valid()) return invalid();
    const {name,scope,operation,kind,url}=args;
    if(typeof name!=="string" || !shareable(name,100) || !(scope==="shared" || scope==="project" || scope==="chat") || typeof operation!=="string" ||
      (operation!=="add" && !stamp.shown.includes(name)))return invalid();
    const recheck=async()=>valid() && sameSnapshot(stamp,await snapshot(office,provider,tool.staff.cliProfile)) && valid();
    const scopeName=scope==="chat"?t("skillSettings.chat",undefined,locale):scope==="shared"?t("skillSettings.shared",undefined,locale):stamp.view.target?.root;
    if(!scopeName) return invalid();
    const basic={name,scope,operation,provider,appliesTo:scopeName};
    const rules=readRules(stamp);
    if(!rules) return invalid();
    delete turn.servers;
    if(operation!=="add" && !rules.records[name]){
      if(!only(args,["name","scope","operation"]) || !["enable","disable","inherit"].includes(operation))return invalid();
      const proposed=mcpProposal(office,stamp.view,{name,scope,use:operation==="enable"?"cli":operation==="disable"?"off":"default"});
      if(typeof proposed==="string") return invalid();
      if(!await tool.review("change",title("serverCli"),JSON.stringify({...basic,from:proposed.from,use:proposed.use,blockedHere:proposed.offAfter},null,2)) ||
         !await recheck() || !mcpSamePlace(proposed,office))return refused();
      if(saveMcpProposal(proposed,loadOffices())!=="saved")return refused();
      return dataAnswer({name,saved:true,use:proposed.use,appliesOnNextRequest:true});
    }
    if(scope==="chat"){
      const row=rules.records[name];
      if(!row || !stamp.view.target || !only(args,["name","scope","operation"]) ||
        !(operation==="disable" || operation==="inherit") || rules.taken.has(name.toLowerCase()))return invalid();
      const updates={...rules.chat};
      if(operation==="disable") updates[name]=true;
      else delete updates[name];
      const enabledHere=row.enabled && !updates[name];
      const detail=JSON.stringify({...basic,enabledHere},null,2);
      if(!await tool.review("change",title(enabledHere?"serverEnable":"serverDisable"),detail) || !await recheck())return refused();
      if(saveMcpRules(provider,"chat",stamp.view.target,loadOffices(),stamp.view.before,updates)!=="saved")return refused();
      return dataAnswer({name,saved:true,enabledHere,appliesOnNextRequest:true});
    }
    let transport:ExtraTransport|undefined;
    if(operation==="add" || operation==="replace"){
      if (!only(args,["name","scope","operation","kind","url"]) || !stamp.names.canAdd || stamp.names.partial) return invalid();
      if(kind==="http" && typeof url==="string" && extraValue(kind,url)) transport={kind,value:url};
      else if(kind==="stdio" && url===undefined){
        if(!await tool.review("run",title("serverPick"),JSON.stringify(basic,null,2)) || !valid())return refused();
        const file=await pickEditorFile(t("mcpAdd.pick",undefined,locale),null);
        if(!file || !valid()) return refused();
        transport={kind,value:file};
      }else return invalid();
    }else if(!only(args,["name","scope","operation"])) return invalid();
    const plan=prepareServer(stamp,{scope,name,operation,transport});
    if(!plan)return invalid();
    const detail=JSON.stringify({...basic,...plan.details},null,2);
    if (!shareable(detail,4000) || !await tool.review(operation==="remove"?"remove":"change",
      title(operation==="remove"?"serverRemove":transport?"serverSave":plan.enabledHere?"serverEnable":"serverDisable"),detail) ||
      !await recheck()) return refused();
    if(saveExtra(provider,scope,stamp.view.target,loadOffices(),stamp.extra,plan.next)!=="saved")return refused();
    return dataAnswer({name:plan.key,saved:true,enabledHere:plan.enabledHere,appliesOnNextRequest:true});
  }catch{
    console.warn("MCPの登録と変更対象を照合できませんでした");
    return refused();
  }
}
