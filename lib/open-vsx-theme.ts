// T3 Code 64fe9a63 apps/web/src/openVsxThemes.ts の include と各上限を参考にした。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
// 配布物は保存・インストールしない。参照できるのは同じ ZIP の extension/ 以下の JSON だけ。
import { colorName, type ThemeColors, type ThemeSide } from "./color-themes";
import { presetVars } from "./appearance";
import { readZip } from "./documents/zip";
import { record, type Extension } from "./open-vsx";

export type Choice={name:string;side:ThemeSide;colors:ThemeColors};
const LIMIT=256*1024;
const text=new TextDecoder("utf-8",{fatal:true});

function decode(bytes:Uint8Array|undefined){
  if(!bytes||!bytes.length||bytes.length>LIMIT)throw Error("file");
  return text.decode(bytes);
}

// 文字列内の // や \" をそのまま残す。コメントと末尾のカンマ以外は JSON として読む。
export function themeJson(input:string):Record<string,unknown>{
  const out:string[]=[];
  let quoted=false;
  let comma=-1;
  for(let i=0;i<input.length;i++){
    const c=input[i];
    if(quoted){
      out.push(c);
      if(c==="\\"&&i+1<input.length)out.push(input[++i]);
      else if(c==='"')quoted=false;
      continue;
    }
    if(c==="/"&&input[i+1]==="/"){
      while(i+1<input.length&&input[i+1]!=="\n"&&input[i+1]!=="\r")i++;
      out.push(" ");
      continue;
    }
    if(c==="/"&&input[i+1]==="*"){
      const end=input.indexOf("*/",i+2);
      if(end<0)throw Error("json");
      i=end+1;
      out.push(" ");
      continue;
    }
    if(!/\s/.test(c)){
      if(comma>=0&&(c==="}"||c==="]"))out[comma]=" ";
      comma=c===","?out.length:-1;
      quoted=c==='"';
    }
    out.push(c);
  }
  const data:unknown=JSON.parse(out.join(""));
  if(!record(data))throw Error("json");
  return data;
}

function resolve(from:string,path:unknown){
  if(typeof path!=="string"||path.length>1024||/^[\/\\]|[\\:\x00-\x1f\x7f?#%]/.test(path)||
      !/\.jsonc?$/i.test(path))throw Error("path");
  const result=from.split("/").slice(0,-1);
  for(const part of path.split("/")){
    if(part===".."){
      if(result.length<=1)throw Error("path");
      result.pop();
    }else if(part!=="."&&part!=="")result.push(part);
  }
  const name=result.join("/");
  if(!name.startsWith("extension/")||name.length>1024)throw Error("path");
  return name;
}

function declarations(bytes:Uint8Array|undefined,ext:Extension){
  const data:unknown=JSON.parse(decode(bytes));
  if(!record(data)||data.publisher!==ext.publisher||data.name!==ext.name||
    data.version!==ext.version||typeof data.license!=="string"||
    data.license.trim().toLowerCase()!==ext.license.toLowerCase()||
    !record(data.contributes)||!Array.isArray(data.contributes.themes)||
    data.contributes.themes.length===0||data.contributes.themes.length>40)throw Error("manifest");
  return data.contributes.themes.map(entry=>{
    if(!record(entry))throw Error("manifest");
    const name=colorName(entry.label)||colorName(entry.id);
    const side:ThemeSide|null=entry.uiTheme==="vs"||entry.uiTheme==="hc-light"?"light":
      entry.uiTheme==="vs-dark"||entry.uiTheme==="hc-black"?"dark":null;
    if(!name||!side)throw Error("manifest");
    return {name,side,file:resolve("extension/package.json",entry.path)};
  });
}

export function blend(value:unknown,bg:string){
  if(typeof value!=="string"||!/^#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.test(value))return null;
  const full=value.length<=5?value.slice(1).replace(/./g,"$&$&"):value.slice(1);
  const a=full.length===8?parseInt(full.slice(6),16)/255:1;
  return "#"+[0,2,4].map(i=>Math.round(a*parseInt(full.slice(i,i+2),16)+
    (1-a)*parseInt(bg.slice(i+1,i+3),16)).toString(16).padStart(2,"0")).join("");
}

const background=["editor.background","editorPane.background","sideBar.background"];
const emphasis=["focusBorder","textLink.foreground","button.background","activityBarBadge.background","editorLink.activeForeground","progressBar.background"];
export async function extractThemes(buffer:ArrayBuffer,manifest:Uint8Array,ext:Extension):Promise<Choice[]>{
  const expected=declarations(manifest,ext);
  const archive=await readZip(buffer);
  const unique=new Set<string>();
  for(const name of archive.keys()){
    const key=name.normalize("NFKC").toLowerCase();
    if(unique.has(key))throw Error("duplicate");
    unique.add(key);
  }
  const declared=declarations(archive.get("extension/package.json"),ext);
  if(JSON.stringify(declared)!==JSON.stringify(expected))throw Error("manifest");
  // 同じ土台を複数の配色で読む場合も一度だけ解析する。記憶するのは必要な色と参照名のみ。
  const files=new Map<string,{parent?:string;colors:Map<string,string>}>();
  function colors(file:string,seen:Set<string>):Map<string,string>{
    if(seen.has(file)||seen.size>=8)throw Error("include");
    seen.add(file);
    let entry=files.get(file);
    if(!entry){
      const data=themeJson(decode(archive.get(file)));
      if(data.colors!==undefined&&!record(data.colors))throw Error("colors");
      const picked=new Map<string,string>();
      for(const key of [...background,...emphasis]){
        const value=data.colors?.[key];
        if(typeof value==="string"&&value.length<=128)picked.set(key,value);
      }
      entry={parent:data.include===undefined?undefined:resolve(file,data.include),colors:picked};
      files.set(file,entry);
    }
    const result:Map<string,string>=entry.parent?colors(entry.parent,seen):new Map();
    for(const [key,value] of entry.colors)result.set(key,value);
    return result;
  }
  return declared.map(({name,side,file})=>{
    const palette=colors(file,new Set());
    const preset=presetVars(side==="light"?"default":"dark");
    const canvas=background.map(key=>blend(palette.get(key),preset.bg)).find(Boolean);
    if(!canvas)throw Error("colors");
    const accent=emphasis.map(key=>blend(palette.get(key),canvas)).find(Boolean)??preset.accent;
    return {name,side,colors:{canvas,accent}};
  });
}
