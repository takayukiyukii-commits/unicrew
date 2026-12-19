import { t } from "../i18n";
import { readReview } from "../tauri";
import { readPublication } from "./conversation-tools";
import { htmlSample, isHtmlDocument } from "./html-sample";
import { integer, only, shareable } from "./workspace-scope";
import { invalid, refused, type AttendedTool, type ToolResult } from "./tool-review";
import { jpegPreview, sharePicture } from "./visual-reply";
import { currentProject } from "./project-tools";
import { loadOffices } from "./store";

async function limited<T>(promise:Promise<T>) {
  let timer:ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(new Error("HTML_TIME")),5000);
    })]);
  } finally { clearTimeout(timer); }
}

// 表示専用のサンプルに対して、計測中だけ親から寸法を読めるようにする。
// スクリプト、フォーム送信、外部参照は許可しない。利用者の画面や他のページは撮らない。
export async function measureHtml(html:string,width:number,height:number) {
  const sample=htmlSample(html);
  if (!sample || !integer(width,240,1600) || !integer(height,80,1200)) throw Error("INVALID_HTML");
  const frame=document.createElement("iframe");
  frame.setAttribute("sandbox","allow-same-origin");
  frame.setAttribute("aria-hidden","true");
  frame.setAttribute("inert","");
  frame.referrerPolicy="no-referrer";
  Object.assign(frame.style,{position:"fixed",top:"0",left:"-30000px",width:width+"px",height:height+"px",
    maxWidth:"none",maxHeight:"none",border:"0",pointerEvents:"none",opacity:"0"});
  try {
    const ready=new Promise<void>((resolve,reject)=>{
      frame.onload=()=>resolve();
      frame.onerror=()=>reject(new Error("HTML_LOAD"));
    });
    frame.srcdoc=sample;
    document.body.appendChild(frame);
    await limited(ready);
    const doc=frame.contentDocument;
    if (!doc?.body || !doc.documentElement || !doc.body.hasAttribute("inert")) throw Error("HTML_DOCUMENT");
    const fixed=doc.createElement("style");
    fixed.textContent="*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";
    doc.head.appendChild(fixed);
    await limited(doc.fonts.ready);
    const root=doc.documentElement;
    const warnings: string[]=[];
    const scrollWidth=Math.max(root.scrollWidth,doc.body.scrollWidth);
    const scrollHeight=Math.max(root.scrollHeight,doc.body.scrollHeight);
    const actualHeight=Math.max(doc.body.offsetHeight,Math.ceil(doc.body.getBoundingClientRect().bottom),
      scrollHeight>height?scrollHeight:0);
    const brokenImages=Array.from(doc.images).filter((img)=>!img.complete || !img.naturalWidth).length;
    if (scrollWidth>width+1) warnings.push("horizontal overflow");
    if (scrollHeight>height+1) warnings.push("vertical overflow");
    if (brokenImages) warnings.push("images not loaded");
    // 取得済みの DOM を静的な SVG として描く。外部の URL は取り込まない。
    const node=new XMLSerializer().serializeToString(root);
    const size='width="'+width+'" height="'+height+'"';
    const source='<svg xmlns="http://www.w3.org/2000/svg" '+size+'><foreignObject '+size+'>'+node+'</foreignObject></svg>';
    const image=new Image();
    image.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(source);
    await limited(image.decode());
    const shot=jpegPreview(image,width,height,"preview.jpg");
    return { shot, meta:{width,height,contentHeight:actualHeight,scrollWidth,scrollHeight,
      horizontalOverflow:Math.max(0,scrollWidth-width),brokenImages,warnings} };
  } finally { frame.remove(); }
}

async function source(tool:AttendedTool) {
  const {html,file}=tool.call.arguments;
  if (typeof html==="string" && file===undefined) return html.length<=96000 && html.trim() ? html : undefined;
  const workspace=tool.office.workspace;
  if (!workspace || html!==undefined || !shareable(file,512) || !isHtmlDocument(file) ||
      file.includes("\\") || file.includes(":") || file.split("/").some((part)=>!part || part.startsWith("."))) return;
  if (!await tool.review("run",t("toolReview.readHtml",undefined,tool.locale),JSON.stringify({workspace,file},null,2)) ||
      !tool.current() || !currentProject(tool.office,loadOffices())) return;
  const result=await readReview({comparison:"document",workspace,file,label:file});
  if (result.binary || result.too_large || !shareable(result.modified,96000) || !tool.current()) return;
  return result.modified;
}

export async function htmlPreview(tool:AttendedTool):Promise<ToolResult> {
  const args=tool.call.arguments;
  const width=args.width ?? 760, height=args.height ?? 480;
  if (!only(args,["html","file","width","height"]) || !integer(width,240,1600) || !integer(height,80,1200)) return invalid();
  const html=await source(tool);
  if (!html || !tool.current()) return refused();
  const {shot,meta}=await measureHtml(html,width,height);
  return sharePicture(tool,shot,meta,()=>tool.current() && !!currentProject(tool.office,loadOffices()));
}

export async function filePublication(tool:AttendedTool,mode:string) {
  const args=tool.call.arguments;
  if (!only(args,["file","title","height"]) || !args.file) return null;
  const html=await source(tool);
  if (!html || !tool.current()) return null;
  const title=args.title ?? args.file;
  const height=args.height ?? 280;
  const value=readPublication({action:"html_render",arguments:{title,html,height}},mode);
  if (!value || !integer(height,80,1200)) return null;
  const {shot}=await measureHtml(html,760,height);
  if (!await tool.review("change",t("toolReview.keepHtml",undefined,tool.locale),
      JSON.stringify({file:args.file,title,height},null,2),{files:[shot]}) || !tool.current() ||
      !currentProject(tool.office,loadOffices())) return null;
  return value;
}
