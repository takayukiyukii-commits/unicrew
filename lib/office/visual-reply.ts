import { t } from "../i18n";
import type { Attachment } from "./attachments";
import { fitsAnswer, invalid, refused, type AttendedTool, type ToolResult } from "./tool-review";

type Picture=Extract<Attachment,{kind:"image"}>;

export function jpegPreview(source: CanvasImageSource, width:number, height:number, name:string): Picture {
  if (![width,height].every((v)=>Number.isInteger(v)&&v>=1&&v<=8192) || width*height>16_000_000) throw Error("IMAGE_SIZE");
  const canvas=document.createElement("canvas");
  let scale=Math.min(1,1400/width,1200/height);
  for (let attempt=0;attempt<5;attempt++,scale*=0.78) {
    canvas.width=Math.max(1,Math.round(width*scale));
    canvas.height=Math.max(1,Math.round(height*scale));
    const ctx=canvas.getContext("2d");
    if (!ctx) throw Error("IMAGE_CONTEXT");
    ctx.fillStyle="#ffffff";
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(source,0,0,canvas.width,canvas.height);
    const url=canvas.toDataURL("image/jpeg",attempt===0?0.89:0.8);
    if (!url.startsWith("data:image/jpeg;base64,")) throw Error("IMAGE_FORMAT");
    const data=url.slice(url.indexOf(",")+1);
    if (data.length<=160000) return {kind:"image",name,size:atob(data).length,mime:"image/jpeg",data};
  }
  throw Error("IMAGE_SIZE");
}

export async function sharePicture(tool:AttendedTool, image:Picture, meta:object,
    current:()=>boolean = tool.current):Promise<ToolResult> {
  const text=JSON.stringify(meta);
  if (!fitsAnswer(text)) return invalid();
  const body="UNICREW_IMAGE\n"+JSON.stringify({mime:image.mime,data:image.data,text});
  if (new TextEncoder().encode(body).length>192*1024) return invalid();
  if (!current() || !await tool.review("share",t("toolReview.sharePicture",undefined,tool.locale),
    JSON.stringify(meta,null,2),{files:[image]}) || !current()) return refused();
  return [true,body];
}
