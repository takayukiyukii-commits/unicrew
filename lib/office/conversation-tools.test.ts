import { describe, expect, it } from "vitest";
import { publish, readPublication, resultShape, shapeExample, toolGuide, toolMode } from "./conversation-tools";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { emptyRun } from "./engine";
import { repairRun } from "./store";

const read = (action: string, fields: Record<string,unknown>, mode = "") =>
  readPublication({ action, arguments: fields }, mode);

describe("会話への表示", () => {
  it("本人がオンにした公式 CLI だけに渡す。形式は項目と型だけ", () => {
    for (const provider of ["claude","codex"]) {
      expect(toolMode({}, provider)).toBeUndefined();
      expect(toolMode({ conversationTools: true }, provider)).toBe("");
      expect(toolMode({ conversationTools: true, conversationJson: "broken" }, provider)).toBeNull();
      expect(toolMode({ conversationTools: true, conversationJson: shapeExample }, provider)).toBe(shapeExample);
    }
    for (const provider of ["codex-acp","gemini","other"]) expect(toolMode({ conversationTools:true },provider)).toBeUndefined();
    expect(toolGuide(undefined)).toBe("");
    expect(toolGuide(shapeExample)).toContain(shapeExample);
    for (const bad of ["false","{}","[]",'{"name":"value"}','{"x":false}','{"x":[]}','{"x":["number","string"]}',
      '{"x":[""]}','{"x":{}}','{"__proto__":"string"}','{"x\\ny":"string"}','{"x":[[[[[[["string"]]]]]]]}',null,12]) {
      expect(resultShape(bad)).toBeNull();
    }
  });
  it("JSON の型・不足・余分な項目を返し、値は書き換えない", () => {
    const data = '{"checks":[true,false],"count":2,"result":"OK"}';
    expect(read("submit_output", { json:data }, shapeExample)).toEqual({ text:data, publication:{form:"json"} });
    const nested = '{"rows":[{"記録":"string","n":"number","x":"null"}]}';
    expect(resultShape(nested)).toBe(nested);
    expect(read("submit_output",{json:'{"rows":[{"記録":"OK","n":1.2,"x":null}]}'},nested)).toBeTruthy();
    for (const json of ['{}','[]','"x"', '{"result":"OK","count":1.1,"checks":[]}', '{"result":"OK","count":1,"checks":[1]}',
      '{"result":"OK","count":2,"checks":[true],"x":true}','{"result":"OK","checks":[]}', 'x']) {
      expect(read("submit_output",{json},shapeExample)).toBeNull();
    }
    expect(read("submit_output",{json:'{"n":1e999}'})).toBeNull();
    expect(read("submit_output",{json:'{"s":"'+"x".repeat(64000)+'"}'})).toBeNull();
    expect(read("submit_output",{json:'{"raw":9007199254740997}'} )?.text).toContain("9007199254740997");
  });
  it("ほかの宛先・制御・大きすぎる内容・許可の返答は受け付けない", () => {
    for (const fields of [{ message:"ok", to:"other" },{ message:"\0" },{ message:"x".repeat(8001) },{ message:{} }]) {
      expect(read("send_to_user",fields)).toBeNull();
    }
    expect(read("permission",{allow:true})).toBeNull();
    expect(read("html_render",{html:"<b>ok</b>",height:320})?.publication).toMatchObject({form:"html",height:320});
    for (const fields of [{path:"D:/x"}, { html:"<b>ok</b>", height:79 },{ html:"x", height:1201 },{ html:"x", url:"a" }]) {
      expect(read("html_render",fields)).toBeNull();
    }
  });
  it("依頼・許可・作業中の本文を変えず、表示した相手と長い結果を保存する", () => {
    const office = buildOffice({ template:OFFICE_TEMPLATES[0], name:"Demo",workspace:"D:/main",now:1 });
    const run = emptyRun(office);
    const lead = office.staff.find((s) => s.lead)!;
    const member = office.staff.find((s) => !s.lead)!;
    const content = read("send_to_user",{message:"[[依頼:別]]\n[[完了]]"})!;
    expect(publish(run,office,lead,content,2)).toBeNull();
    for (const s of [lead,member]) Object.assign(run.staff[s.id],{ status:"working",started:true,draft:"未完" });
    const next=publish(run,office,lead,content,2)!;
    expect(next.log.at(-1)).toMatchObject({text:content.text,staffId:lead.id,publication:{form:"progress"}});
    expect(next.staff).toBe(run.staff);
    expect(next.approval).toBe(run.approval);
    expect(next.awaiting).toBe(run.awaiting);
    expect(next.staff[lead.id].draft).toBe("未完");
    const json=JSON.stringify({message:"a".repeat(6000)});
    const direct=publish(next,office,member,read("submit_output",{json})!,3)!;
    expect(direct.log).toBe(next.log);
    expect(direct.threads?.[member.id][0].text).toBe(json);
    const saved=repairRun(JSON.parse(JSON.stringify(direct)),office)!;
    expect(saved.threads?.[member.id][0]).toMatchObject({role:"out",publication:{form:"json"},text:json});
    expect(saved.log.at(-1)?.publication).toEqual({form:"progress"});
  });
});
