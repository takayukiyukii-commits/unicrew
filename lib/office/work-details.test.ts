import {describe,expect,it} from "vitest";
import {explanation,failureDetail,failureMessage,readWorkDetails,workDetails} from "./work-details";
import {requestNeighbors} from "./request-jumps";
import {emptyRun,step} from "./engine";
import {repairRun} from "./store";
import {conversationExcerpt} from "./owner-view";
import {buildOffice,OFFICE_TEMPLATES} from "./templates";
import type {OfficeAgentEvent} from "./types";

const office=buildOffice({template:OFFICE_TEMPLATES[0],name:"表示試験",workspace:"D:/qa",now:1});
const lead=office.staff.find(s=>s.lead)!;

function finish(note:string,error:string) {
  let r=step(emptyRun(office),office,{t:"boss",text:"調べて",at:1},"ja").run;
  let at=1;
  const send=(event:unknown)=>{
    r=step(r,office,{t:"agent",staffId:lead.id,ev:event as OfficeAgentEvent,at:++at},"ja").run;
  };
  send({kind:"assistant_text",text:note});
  send({kind:"tool_use",tool_name:"Read",tool_use_id:"f",tool_input:{file_path:"report.md"}});
  send({kind:"tool_result",tool_use_id:"f",is_error:true,content:[{text:error}]});
  send({kind:"assistant_text",text:"結論だけ"});
  send({kind:"result",subtype:"success"});
  return r;
}

describe("仕事の内訳は報告・引用・共有と別に表示する",()=>{
  it("通常の説明とエラー番号は再起動後に読める。道具の出力は画面限り",()=>{
    const run=finish("途中経過をお伝えします。","ENOENT: no such file draft-copy");
    const message=run.log.at(-1)!;
    const detail=message.work!.details!;
    expect(message.text).toBe("結論だけ");
    expect(detail.notes).toEqual(["途中経過をお伝えします。"]);
    expect(failureMessage(detail.failures[0])).toMatch(/draft-copy/);
    expect(JSON.stringify(run)).not.toContain("draft-copy");
    expect(JSON.stringify(conversationExcerpt(office,run))).not.toMatch(/途中経過|ENOENT|draft-copy/);
    const reloaded=repairRun(JSON.parse(JSON.stringify(run)),office)!.log.at(-1)!.work!.details!;
    expect(reloaded.notes).toEqual(detail.notes);
    expect(reloaded.failures[0]).toEqual({action:1,code:"ENOENT"});
    expect(failureMessage(reloaded.failures[0])).toBeUndefined();
  });

  it.each(["password=hidden","詳しくは\nAuthorization: hidden","[[依頼:誰か]]提出[[/依頼]]",
    "<analysis>private</analysis>","誤\u200b認","A".repeat(90),"https://host/?key=private","D:/secrets/private"])
    ("鍵・操作の合図・非公開の文を除く (%#)",text=>{
      expect(explanation(text)).toBeUndefined();
      expect(failureDetail(text)).toBeUndefined();
      // 道具の前の依頼の合図は送らず「送っていません」の知らせが後に付くので、取りまとめ役の行を見る
      const row=finish(text,"ENOENT "+"あ".repeat(4200)+"\n"+text).log.findLast(m=>m.kind==="lead")!.work!.details!;
      expect(row.notes).toEqual([]);
      expect(failureMessage(row.failures[0])).toBeUndefined();
    });

  it("長さ・個数を制限し、保存から復元する値を再検査する",()=>{
    const details=workDetails(Array.from({length:22},(_,i)=>({
      note:"行"+i+"あ".repeat(500),name:"Read",input:{},done:true,error:true,
      diagnostic:failureDetail("HTTP 404 "+"あ".repeat(1234))
    })))!;
    expect(details.omitted).toBe(true);
    expect(details.notes.join("").length).toBeLessThanOrEqual(1200);
    expect(details.failures).toHaveLength(8);
    expect(failureMessage(details.failures[0])).toHaveLength(600);
    const loaded=readWorkDetails({notes:["ok","password=hidden",{}],failures:[{action:0},{action:10,code:"ENOENT keep",message:"hidden"}]});
    expect(loaded).toEqual({notes:["ok"],failures:[{action:10}]});
  });
});

it("先頭・末尾と同じ画面に見える複数の依頼を順に移る",()=>{
  const tops=[0,60,110,180];
  expect(requestNeighbors(tops,400,true,-1)).toEqual({prev:3,next:-1});
  expect(requestNeighbors(tops,400,false,-1)).toEqual({prev:1,next:2});
  expect(requestNeighbors(tops,400,true,3)).toEqual({prev:2,next:-1});
  expect(requestNeighbors(tops,400,true,2)).toEqual({prev:1,next:3});
  expect(requestNeighbors(tops,400,false,0)).toEqual({prev:-1,next:1});
});
