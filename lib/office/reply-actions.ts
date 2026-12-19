// T3 Code 64fe9a63 packages/shared/src/codexMarkdownDirectives.ts と codexArtifactTemplates.ts の表示形式に対応。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
import { shareable } from "./shareable";

export const templateKinds = [
  "document", "presentation", "spreadsheet", "site", "google-docs", "google-slides",
  "google-sheets", "image", "email", "slack",
] as const;
type TemplateKind = typeof templateKinds[number];
export type ReplyAction =
  | { kind: "template"; output: TemplateKind; skill: string; directory: string; label: string }
  | { kind: "follow"; label: string; prompt: string }
  | { kind: "file"; label: string; path: string; line?: number; last?: number };

const mark = /(::artifact-template|:codex-followup(?:\[[^\r\n\[\]]{1,150}\])?|:codex-file-citation)\{[^{}\n\r]{1,5000}\}/g;
function attributes(raw: string): Map<string, string> | null {
  const values = new Map<string,string>();
  const attribute = /\s*([a-z_]+)=(?:"([^"\r\n]+)"|'([^'\r\n]+)')(?=\s|$)/y;
  let start=0;
  const trimmed=raw.trim();
  while(start<trimmed.length) {
    attribute.lastIndex=start;
    const match=attribute.exec(trimmed);
    if (!match || values.has(match[1]) || values.size>=8) return null;
    values.set(match[1],match[2]??match[3]);
    start=attribute.lastIndex;
  }
  return values;
}

const number = (s: string | undefined) => s && /^[1-9]\d{0,7}$/.test(s) ? Number(s) : undefined;
export function replyAction(raw: string): ReplyAction | null {
  if (!raw || raw.length>5300 || !raw.endsWith("}") || /[\r\n{}]/.test(raw.slice(raw.indexOf("{")+1,-1))) return null;
  const prefix=raw.slice(0,raw.indexOf("{"));
  const fields=attributes(raw.slice(prefix.length+1,-1));
  if(!fields)return null;
  const only=(...names:string[])=>Array.from(fields.keys()).every(k=>names.includes(k));
  if(prefix==="::artifact-template" && only("skill_name","skill_directory","display_name","artifact_kind","gallery_kind")){
    const skill=fields.get("skill_name")??"";
    const directory=fields.get("skill_directory")??"";
    const label=fields.get("display_name")?.trim();
    const output=fields.get("artifact_kind") as TemplateKind;
    const gallery=fields.get("gallery_kind");
    if(!/^artifact-template-[a-zA-Z0-9][a-zA-Z0-9_-]{0,108}$/.test(skill) ||
        !shareable(label,120)||!templateKinds.includes(output)||
        (gallery!==undefined && gallery!=="product-design" && gallery!=="imagegen")||
        !shareable(directory,2048) || !/^(?:[a-zA-Z]:[\\/]|\/(?!\/))/.test(directory) ||
        /[?#<>|]|(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(directory)) return null;
    return {kind:"template",skill,directory,label,output};
  }
  if(prefix===":codex-file-citation" && only("path","purpose","line_range_start","line_range_end")){
    const path=fields.get("path");
    const line=number(fields.get("line_range_start")),last=number(fields.get("line_range_end"));
    if(!shareable(path,2048) || /^(?:[a-zA-Z][\w+.-]{1,}:|[\\/]{2})/.test(path) ||
        /[?#<>|]|(?:^|[\\/])\.{2}(?:[\\/]|$)/.test(path) ||
        (fields.has("line_range_start")&&!line) || (fields.has("line_range_end")&&(!last||!line||last<line)))return null;
    const label=path.split(/[\\/]/).at(-1);
    return label?{kind:"file",path,label,line,last}:null;
  }
  const title=/^:codex-followup(?:\[([^\r\n\[\]]{1,150})\])?$/.exec(prefix);
  if(title && only("prompt")){
    const prompt=fields.get("prompt")?.trim();
    const label=title[1]?.replace(/\*\*/g,"").trim()||prompt;
    if(shareable(prompt,2000)&&shareable(label,200) && !/^(?:\/|\[\[)/.test(prompt))
      return {kind:"follow",label,prompt};
  }
  return null;
}

// 同じ候補を続けて押しても重ねない。送信は本人が入力欄から行う。
export function appendReplyAction(draft: string, prompt: string, max: number) {
  const trimmed=draft.trimEnd();
  const content=prompt.trimEnd();
  const start=trimmed.length-content.length;
  if(start>=0 && trimmed.endsWith(content) && (start===0||/\s/.test(trimmed[start-1])))return draft;
  const result=draft+(!draft||/\s$/.test(draft)?"":"\n")+prompt;
  return result.length<=max?result:null;
}

type Node = {type:string; value?:string; children?:Node[]; data?:unknown;
  position?:{start:{offset?:number};end:{offset?:number}}};
function actionNode(raw:string):Node{
  return {type:"ucReply",data:{hName:"span",hProperties:{dataUcReply:raw}},children:[{type:"text",value:raw}]};
}

// コード、引用、リンクの中身はそのままにする。raw HTML は解釈しない。
export function replyDirectives(){
  return (root:unknown,file:{value:unknown})=>{
    if(typeof file.value!=="string")return;
    const source=file.value;
    let count=0;
    const visit=(node:Node,depth:number)=>{
      if(depth>12||count>=40||!node.children)return;
      if(node.type==="paragraph"){
        const a=node.position?.start.offset, b=node.position?.end.offset;
        // 強調を含む見出しや Windows のパスも、元の文字で照合する。
        if(a!==undefined&&b!==undefined&&b-a<=5300&&source[a]===":"){
          const raw=source.slice(a,b);
          if(replyAction(raw)){
            node.children=[actionNode(raw)];
            count++;
            return;
          }
        }
        node.children=node.children.flatMap(part=>{
          if(part.type!=="text"||!part.value?.includes(":codex-"))return [part];
          const result:Node[]=[];
          let start=0;
          for(const match of part.value.matchAll(mark)){
            if(count>=40)break;
            if(match[0].startsWith("::")||!replyAction(match[0]))continue;
            const from=match.index!;
            if(from>start)result.push({type:"text",value:part.value.slice(start,from)});
            result.push(actionNode(match[0]));
            start=from+match[0].length;
            count++;
          }
          if(!start)return [part];
          if(start<part.value.length)result.push({type:"text",value:part.value.slice(start)});
          return result;
        });
        return;
      }
      if(["root","list","listItem"].includes(node.type))node.children.forEach(child=>visit(child,depth+1));
    };
    visit(root as Node,0);
  };
}
