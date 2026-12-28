// @vitest-environment node
import { describe, expect, it } from "vitest";
import { agentAddress } from "./agents";
import { canResumeTask, lastDelegation, taskSnapshot } from "./delegated-task";
import { emptyRun, MAX_THREAD_LINES, recentThread, reconcileRun, step } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeAgentEvent, OfficeInput, Staff } from "./types";

function world() {
  const office = buildOffice({ template: OFFICE_TEMPLATES.find(t => t.id === "site")!, name: "テスト", workspace: "D:/test", now: 1 });
  const lead = office.staff.find(s => s.lead)!;
  const [a,b] = office.staff.filter(s => !s.lead);
  a.manual = "担当だけの手順";
  let state = emptyRun(office);
  let at = 1;
  const dispatch = (input: OfficeInput) => {
    const next = step(state, office, input);
    state = next.run;
    return next.effects;
  };
  const event = (s: Staff, ev: OfficeAgentEvent) => dispatch({ t:"agent", staffId:s.id, ev, at:++at });
  const say = (s: Staff, text: string) => {
    event(s, { kind:"assistant_text", text });
    return event(s, { kind:"result", subtype:"success" });
  };
  dispatch({ t:"boss", text:"比較", at:++at });
  dispatch({ t:"started", staffId:lead.id });
  const assign = (member: Staff) => dispatch({ t:"delegate", address:agentAddress(member), text:"対象を確認", at:++at });
  const task = (s: Staff) => lastDelegation(state,s.id)!;
  const act = (t: "task_stop"|"task_resume", taskId:string, by:"user"|"lead"="user") =>
    dispatch({ t, taskId, by, at:++at });
  return {office,lead,a,b,dispatch,say,event,assign,task,act,get state(){return state;},
    restart:()=>{state=reconcileRun(state,office,{afterRestart:true});}};
}

describe("一回の依頼の役割と制限", () => {
  it("仕事を再開しても役割・許可の範囲を保ち、保存後に変わったら再送しない", () => {
    const w = world();
    w.office.autoLevel = "full";
    const original = w.a.manual;
    const jobs = w.dispatch({ t:"delegate", address:agentAddress(w.a), text:"点検する", at:5,
      limits:{ role:"review", approvalRequired:true } });
    expect(jobs[0]).toMatchObject({ t:"send", text:expect.stringContaining("レビューを担当") });
    expect(w.a.manual).toBe(original);
    const id = w.task(w.a).id;
    expect(w.task(w.a).text).toBe("点検する");
    w.event(w.a,{kind:"error",message:"失敗"});
    w.task(w.a).delegation.role = "design";
    expect(w.act("task_resume",id,"lead")).toEqual([]);
    w.task(w.a).delegation.role = "review";
    delete w.task(w.a).delegation.approvalRequired;
    expect(w.act("task_resume",id,"lead")).toEqual([]);
    w.task(w.a).delegation.approvalRequired = true;
    const next = w.act("task_resume",id,"lead");
    expect(next[0]).toMatchObject({ t:"send", text:expect.stringMatching(/レビューを担当[\s\S]+前の試行[\s\S]+点検する/) });
    expect(w.task(w.a).delegation).toMatchObject({ role:"review", approvalRequired:true, previous:id });
    const effects = w.event(w.a,{ kind:"permission_request", request_id:"1", tool_name:"Write", input:{} });
    expect(effects.some(e=>e.t==="permission")).toBe(false);
    expect(w.dispatch({ t:"auto", at:10 })).toEqual([]);
    expect(w.state.permissions).toHaveLength(1);
  });

  it.each(["pi","muse","fx","codex"] as const)("対話で待っている %s の操作は自動に切り替えても通さない", provider => {
    const w = world();
    w.lead.provider = provider;
    w.event(w.lead,{ kind:"permission_request", request_id:provider + ".1", tool_name:"Write", input:{} });
    expect(w.state.permissions).toHaveLength(1);
    w.office.autoLevel = "full";
    expect(w.dispatch({ t:"auto", at:10 })).toEqual([]);
    expect(w.state.permissions).toHaveLength(1);
  });

  it.each(["担当だけの手順", "api_key: QA_ONLY", "確認\u202E中"])("主会話に渡せない発言を取りまとめず、担当の原文を残す", privateText => {
    const w = world();
    expect(w.dispatch({ t:"delegate", address:agentAddress(w.a), text:privateText, at:4 })).toEqual([]);
    w.assign(w.a);
    w.say(w.a,privateText);
    expect(w.task(w.a).delegation.state).toBe("withheld");
    expect(w.state.threads![w.a.id].at(-1)?.text).toBe(privateText);
    const effects = w.say(w.lead,"[[完了]]");
    expect(effects[0]).toMatchObject({ t:"send", text:expect.stringContaining("転送を止め") });
    expect(JSON.stringify(effects)).not.toContain(privateText);
    expect(w.assign(w.a)).toEqual([]);
  });
});

describe("個別の依頼", () => {
  it("進捗が多くても依頼を保ち、不正な識別子や重複した識別子を返さない", () => {
    const w = world();
    w.assign(w.a);
    w.assign(w.b);
    const row = w.task(w.a);
    const lines = recentThread([row, ...Array.from({ length: 200 }, (_, i) => ({
      role: "out" as const, id: String(i), text: "進捗", at: i + 4,
    }))]);
    expect(lines).toHaveLength(MAX_THREAD_LINES);
    expect(lines[0]).toBe(row);
    expect(lines.at(-1)?.id).toBe("199");
    row.delegation.previous = "保存された別の文字列";
    expect(taskSnapshot(w.office, w.state, w.a)).toBeNull();
    delete row.delegation.previous;
    w.task(w.b).id = row.id;
    expect(taskSnapshot(w.office, w.state, w.a)).toBeNull();
    expect(w.act("task_stop", row.id)).toEqual([]);
  });
  it("止めた仕事を道具でも本文の合図でも自動で再送しない。利用者の次の依頼は通る", () => {
    const w = world();
    w.assign(w.a);
    w.act("task_stop", w.task(w.a).id);
    w.say(w.lead, "受け取りました");
    expect(w.assign(w.a)).toEqual([]);
    const instruction = "[[依頼:" + agentAddress(w.a) + "]]再試行[[/依頼]]";
    expect(w.say(w.lead, instruction)).toEqual([]);
    expect(w.state.busy).toBe(false);
    w.dispatch({ t: "boss", text: "改めて頼んで", at: 100 });
    expect(w.assign(w.a)).toContainEqual(expect.objectContaining({ t: "send", staffId: w.a.id }));
  });
  it("主会話が返事を終える前の報告も待って、取りまとめに一度だけ渡す", () => {
    const w=world();
    expect(w.assign(w.a)).toContainEqual(expect.objectContaining({t:"send",staffId:w.a.id}));
    expect(w.assign(w.a)).toEqual([]);
    w.assign(w.b);
    const summary = taskSnapshot(w.office,w.state,w.a);
    expect(JSON.stringify(summary)).not.toMatch(/担当だけ|対象を確認|D:|手順/);
    expect(w.say(w.a,"先着")).toEqual([]);
    expect(w.say(w.b,"後着")).toEqual([]);
    expect(w.state.awaiting).toHaveLength(2);
    const end=w.say(w.lead,"[[完了]]");
    expect(end).toHaveLength(1);
    expect(end[0]).toMatchObject({t:"send",staffId:w.lead.id,text:expect.stringMatching(/先着[\s\S]+後着/)});
    expect(w.state.awaiting).toEqual([]);
    expect(w.state.reports).toEqual([]);
    expect(w.task(w.b).delegation.state).toBe("reported");
    expect(w.act("task_stop",w.task(w.b).id)).toEqual([]);
  });
  it("一人の許可待ちを止めても、もう一人の許可・報告と途中の返答を失わない", () => {
    const w=world();
    w.say(w.lead,[w.a,w.b].map(s=>"[[依頼:"+agentAddress(s)+"]]調べる[[/依頼]]").join("\n"));
    w.event(w.a,{kind:"assistant_text",text:"途中の結果"});
    for(const s of [w.a,w.b]) w.event(s,{kind:"permission_request",request_id:s.id,tool_name:"Write",input:{file_path:"result.txt"}});
    expect(taskSnapshot(w.office,w.state,w.a)?.state).toBe("waiting_permission");
    const id=w.task(w.a).id;
    expect(w.act("task_stop",id)).toEqual([{t:"stop",staffId:w.a.id}]);
    expect(w.state.permissions.map(p=>p.staffId)).toEqual([w.b.id]);
    expect(w.state.threads![w.a.id]).toContainEqual(expect.objectContaining({text:"途中の結果",stopped:true}));
    expect(w.act("task_stop",id)).toEqual([]);
    expect(w.act("task_resume",id,"lead")).toEqual([]);
    w.dispatch({ t:"permission",askId:w.state.permissions[0].id,allow:true,at:13 });
    const events=w.say(w.b,"本当の結果");
    expect(events[0]).toMatchObject({staffId:w.lead.id,text:expect.stringContaining("本当の結果")});
    expect(JSON.stringify(events)).not.toContain("途中の結果");
    w.say(w.lead,"残りは停止しました");
    expect(w.act("task_resume",id)).toContainEqual(expect.objectContaining({t:"send",staffId:w.a.id,text:expect.stringContaining("済んだ操作")}));
    expect(w.task(w.a).id).not.toBe(id);
    expect(w.act("task_stop",id)).toEqual([]);
  });
  it("失敗した作業の再開は同じ依頼で一度。別のAIや別の依頼は対象にしない", () => {
    const w=world();
    w.assign(w.a);
    const id=w.task(w.a).id;
    w.event(w.a,{kind:"error",message:"実行失敗"});
    expect(w.act("task_resume",id,"lead")).toHaveLength(1);
    expect(w.task(w.a).delegation.previous).toBe(id);
    w.event(w.a,{kind:"error",message:"実行失敗"});
    expect(w.act("task_resume",w.task(w.a).id,"lead")).toEqual([]);
    expect(w.act("task_resume",id,"lead")).toEqual([]);
  });
  it("主会話の異常終了で作業を残さず、再起動後は利用者の確認でのみ再開できる", () => {
    const w=world();
    w.assign(w.a);
    w.assign(w.b);
    const fail=w.event(w.lead,{kind:"error",message:"停止"});
    expect(fail.filter(e=>e.t==="stop")).toHaveLength(2);
    expect(w.state.busy).toBe(false);
    expect(w.state.awaiting).toEqual([]);
    expect(w.task(w.a).delegation.state).toBe("interrupted");
    const x=world();
    x.assign(x.a);
    x.restart();
    const row=x.task(x.a);
    expect(row.delegation.state).toBe("interrupted");
    expect(canResumeTask(x.office,x.state,x.a,row,"lead")).toBe(false);
    expect(canResumeTask(x.office,x.state,x.a,row,"user")).toBe(true);
    x.a.manual="別の手順";
    expect(x.act("task_resume",row.id)).toEqual([]);
    x.a.manual="担当だけの手順";
    x.office.workspace="D:/different";
    expect(x.act("task_resume",row.id)).toEqual([]);
    x.office.workspace="D:/test";
    x.office.autoLevel="full";
    expect(x.act("task_resume",row.id)).toEqual([]);
  });
  it("権限を断った仕事、本文の切れた依頼、見えない宛先は再実行しない", () => {
    const w=world();
    w.assign(w.a);
    w.event(w.a,{kind:"permission_request",request_id:"id",tool_name:"Write",input:{}});
    w.dispatch({t:"permission",askId:w.state.permissions[0].id,allow:false,at:11});
    w.event(w.a,{kind:"result",subtype:"interrupted"});
    expect(w.task(w.a).delegation.state).toBe("denied");
    expect(w.act("task_resume",w.task(w.a).id)).toEqual([]);
    for (const [address,text] of [[agentAddress(w.lead),"調査"],["x","調査"],[agentAddress(w.b),"a".repeat(4001)]]) {
      expect(w.dispatch({t:"delegate",address,text,at:13})).toEqual([]);
    }
  });
});
