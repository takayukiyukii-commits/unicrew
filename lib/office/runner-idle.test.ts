import { extraCommonKey } from "../agent-servers";
import { mcpCommonKey } from "../agent-mcp";
import { skillPreferences } from "../agent-skills";
import { currentStops, forceStop, STOP_GRACE_MS } from "./session-stop";
import { agentAddress, numberAgents } from "./agents";
import { afterEach, expect, it, vi } from "vitest";
import { PROVIDERS } from "../provider-registry";
import type { AppSettings } from "../types";
import { desktopStatus, observeDesktop } from "./desktop-replies";
import { catalogRound, keepCatalog, keptCatalog } from "./wsl-catalog";
import { attachmentStates, clearKeptAttachments, keptAgent, keptAttachment } from "./attach-hold";
import { answerConversationTool, agentModelCatalog, agentPermissionResponse, checkWorktree, currentBranch, agentSend, steerAgent, steerClaude, agentStart, agentStop, forceAgentStop, getApiKeyState, listenAgentEvents } from "../tauri";
import { shareQuestion, stopShare } from "./question-share";
import { LiveConversations } from "./live-conversations";
import { PROJECTS_KEY, loadRun, saveOffices, saveRun, savedConversation } from "./store";
import type { Attachment } from "./attachments";
import { emptyRun, leadFree } from "./engine";
import { IDLE_STOP_MS, officeSid, OfficeRunner } from "./runner";
import { closeSignedOut } from "../sign-out";
import { arrangement } from "./conversation-list";
import { officeT } from "./i18n";
import { offeredSuggestion } from "./prompt-suggestion";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeAgentEvent } from "./types";

vi.mock("../tauri", () => ({ resourceSnapshot: vi.fn(async () => ({ cpu_percent: 13, memory_percent: 40, free_bytes: 1024, privatePath: "hidden.txt" })), answerConversationTool: vi.fn(async () => {}), agentMcpNames: vi.fn(async () => ({ entries: { docs: { user: true, project: false, disabledInCli: false } }, partial: false })), isTauri: () => true, agentModelCatalog: vi.fn(), currentBranch: vi.fn(async () => "docs"), checkWorktree: vi.fn(async () => {}), listenAgentEvents: vi.fn(async () => () => {}), agentStart: vi.fn(), getApiKeyState: vi.fn(async () => "device"), agentSend: vi.fn(async () => {}), steerClaude: vi.fn(async () => "next"), steerAgent: vi.fn(async () => {}), agentStop: vi.fn(async () => {}), forceAgentStop: vi.fn(async () => {}), agentPermissionResponse: vi.fn(async () => {}) }));
vi.mock("../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));

function setup(officeId?: string, authMode: AppSettings["authMode"] = "subscription", toolPrefs: Partial<AppSettings> = {}) {
  vi.useFakeTimers();
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
  if (officeId) office.id = officeId;
  const member = office.staff.find((s) => !s.lead)!;
  const lead = office.staff.find((s) => s.lead)!;
  const sid = officeSid(office.id, member.id);
  let run = emptyRun(office);
  const interrupted = vi.fn();
  const offerProject = vi.fn(() => true);
  const offerMcp = vi.fn(() => true);
  const host: import("./runner").RunnerHost = {
    onInterrupted: interrupted, offerProject, offerMcp,
    getRun: () => run, setRun: (r) => { run = r; }, getOffice: () => office, getLocale: () => "ja",
    getSettings: () => ({ authMode, autoPreview: false, ...toolPrefs } as AppSettings),
  };
  const runner = new OfficeRunner(host);
  const send = () => runner.dispatch({ t: "direct", staffId: member.id, text: "調査", at: Date.now() });
  const event = (ev: OfficeAgentEvent, staffId = member.id) => runner.dispatch({ t: "agent", staffId, ev, at: Date.now() });
  const finish = () => {
    event({ kind: "cli_session_id", cli_session_id: "remember" });
    event({ kind: "assistant_text", text: "報告" });
    event({ kind: "result", subtype: "success" });
    event({ kind: "assistant_text", text: "[[完了]]" }, lead.id);
    event({ kind: "result", subtype: "success" }, lead.id);
  };
  return { host, office, lead, runner, offerProject, offerMcp, member, sid, send, event, finish, interrupted, state: () => run };
}
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it.each(["期限経過", "入口で拒否", "途中停止", "別の会話"])("PCの確認を待つ間は許可を保留し、元の仕事だけに返す %s", async kind => {
  const a = setup();
  const check = vi.fn();
  const leave = observeDesktop(check);
  try {
    await a.runner.attach();
    a.runner.dispatch({ t:"boss", text:"確認", at:Date.now() });
    await vi.advanceTimersByTimeAsync(5);
    const wire = vi.mocked(agentStart).mock.calls[0][0].sessionId;
    const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
    receive({kind:"permission_request", session_id:wire, request_id:"test", tool_name:"Bash", input:{}});
    const denied = kind === "入口で拒否";
    if (denied) vi.mocked(agentPermissionResponse).mockRejectedValueOnce("DESKTOP_SIGN_IN_REQUIRED");
    else desktopStatus(false);
    a.runner.dispatch({ t:"permission", askId:a.state().permissions[0].id, allow:true, at:Date.now() });
    await vi.advanceTimersByTimeAsync(5);
    expect(agentPermissionResponse).toHaveBeenCalledTimes(Number(denied));
    expect(check).toHaveBeenCalledTimes(Number(denied));
    expect(agentStop).not.toHaveBeenCalled();
    expect(a.interrupted).not.toHaveBeenCalled();
    if (kind === "途中停止") a.runner.dispatch({t:"stop",at:Date.now()});
    if (kind === "別の会話") a.office.id = "different-conversation";
    desktopStatus(true);
    desktopStatus(true);
    await vi.advanceTimersByTimeAsync(5);
    if (kind === "途中停止" || kind === "別の会話") expect(agentPermissionResponse).not.toHaveBeenCalled();
    else {
      expect(agentPermissionResponse).toHaveBeenCalledTimes(Number(denied)+1);
      expect(agentPermissionResponse).toHaveBeenLastCalledWith(wire,"test","allow_once");
      expect(agentStop).not.toHaveBeenCalled();
    }
  } finally { a.runner.dispose(); leave(); }
});

it.each(["再開", "取消"])("通信断の確認中は担当の報告を取りまとめ役に送らない %s",async action=>{
  const a=setup();
  const leave=observeDesktop(vi.fn());
  try {
    await a.runner.attach();
    a.send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentSend).toHaveBeenCalledTimes(1);
    desktopStatus(false);
    a.event({kind:"assistant_text",text:"調査の結果"});
    a.event({kind:"result",subtype:"success"});
    await vi.advanceTimersByTimeAsync(5);
    expect(agentSend).toHaveBeenCalledTimes(1);
    expect(agentStart).toHaveBeenCalledTimes(1);
    expect(agentStop).not.toHaveBeenCalled();
    if(action==="取消")a.runner.dispatch({t:"stop",at:Date.now()});
    desktopStatus(true);
    await vi.advanceTimersByTimeAsync(5);
    expect(agentSend).toHaveBeenCalledTimes(action==="再開"?2:1);
    if(action==="再開") expect(vi.mocked(agentSend).mock.calls.at(-1)![1]).toContain("調査の結果");
  } finally { a.runner.dispose();leave(); }
});

it.each(["DESKTOP_SIGN_IN_REQUIRED", "送信中断"])("担当の報告は書込前の拒否だけ再認証後に元の宛先へ渡す %s",async error=>{
  const a=setup();
  const check=vi.fn();
  const leave=observeDesktop(check);
  try {
    await a.runner.attach();
    a.send();
    await vi.advanceTimersByTimeAsync(5);
    vi.mocked(agentSend).mockRejectedValueOnce(error);
    a.event({kind:"assistant_text",text:"集約用の返答"});
    a.event({kind:"result",subtype:"success"});
    await vi.advanceTimersByTimeAsync(5);
    expect(agentSend).toHaveBeenCalledTimes(2);
    const paused=error==="DESKTOP_SIGN_IN_REQUIRED";
    expect(check).toHaveBeenCalledTimes(Number(paused));
    desktopStatus(true);
    await vi.advanceTimersByTimeAsync(5);
    expect(agentSend).toHaveBeenCalledTimes(paused?3:2);
    if(paused) {
      expect(agentStop).not.toHaveBeenCalled();
      const calls=vi.mocked(agentSend).mock.calls;
      expect(calls[2]).toEqual(calls[1]);
    }
  } finally { a.runner.dispose(); leave(); }
});

it.each(["同じ場所", "途中停止", "別ブランチ"])("担当の報告前にPCの確認が切れたら場所を再確認する %s",async action=>{
  const a=setup();
  const check=vi.fn();
  const leave=observeDesktop(check);
  a.office.localBranch={original:"main",current:"docs"};
  try {
    await a.runner.attach();
    a.send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentSend).toHaveBeenCalledTimes(1);
    vi.mocked(currentBranch).mockRejectedValueOnce("DESKTOP_SIGN_IN_REQUIRED");
    a.event({kind:"assistant_text",text:"変更前に調べた結果"});
    a.event({kind:"result",subtype:"success"});
    await vi.advanceTimersByTimeAsync(5);
    expect(check).toHaveBeenCalledTimes(1);
    expect(agentStop).not.toHaveBeenCalled();
    expect(agentSend).toHaveBeenCalledTimes(1);
    expect(a.interrupted).not.toHaveBeenCalled();
    if(action==="途中停止")a.runner.dispatch({t:"stop",at:Date.now()});
    if(action==="別ブランチ")vi.mocked(currentBranch).mockResolvedValueOnce("different");
    desktopStatus(true);
    await vi.advanceTimersByTimeAsync(5);
    expect(agentSend).toHaveBeenCalledTimes(action==="同じ場所"?2:1);
    if(action==="同じ場所")expect(vi.mocked(agentSend).mock.calls[1][1]).toContain("変更前に調べた結果");
    expect(JSON.stringify(a.state().log)).not.toContain("DESKTOP_SIGN_IN_REQUIRED");
  } finally { a.runner.dispose();leave(); }
});

it.each(["同じ場所", "別の場所"])("担当の報告前にPCの確認が切れたら起動後の分離先を照合する %s",async action=>{
  const a=setup();
  const check=vi.fn();
  const leave=observeDesktop(check);
  a.office.worktree={source:"D:/other",root:"D:/work",branch:"unicrew/one/chat"};
  try {
    await a.runner.attach();
    a.send();
    await vi.advanceTimersByTimeAsync(5);
    vi.mocked(checkWorktree).mockClear().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("DESKTOP_SIGN_IN_REQUIRED"));
    a.event({kind:"assistant_text",text:"調査完了"});
    a.event({kind:"result",subtype:"success"});
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStart).toHaveBeenCalledTimes(2);
    expect(agentSend).toHaveBeenCalledTimes(1);
    expect(agentStop).not.toHaveBeenCalled();
    expect(check).toHaveBeenCalledTimes(1);
    if(action==="別の場所")a.office.worktree.root="D:/elsewhere";
    desktopStatus(true);
    await vi.advanceTimersByTimeAsync(5);
    expect(checkWorktree).toHaveBeenCalledTimes(action==="同じ場所"?3:2);
    expect(agentSend).toHaveBeenCalledTimes(action==="同じ場所"?2:1);
    expect(agentStop).toHaveBeenCalledTimes(action==="同じ場所"?0:1);
    expect(agentStart).toHaveBeenCalledTimes(2);
  } finally { a.runner.dispose();leave(); }
});

it("PC期限直後の会話ツール応答は同じ呼び出しに1回だけ戻す",async()=>{
  const a=setup();
  const leave=observeDesktop(vi.fn());
  try {
    await a.runner.attach();
    a.runner.dispatch({t:"boss",text:"確認",at:Date.now()});
    await vi.advanceTimersByTimeAsync(5);
    const receive=vi.mocked(listenAgentEvents).mock.calls[0][0];
    const wire=vi.mocked(agentStart).mock.calls[0][0].sessionId;
    const call={kind:"conversation_tool" as const,session_id:wire,request_id:"one",action:"task_status",arguments:{}};
    desktopStatus(false);
    receive(call);
    await vi.advanceTimersByTimeAsync(5);
    expect(answerConversationTool).not.toHaveBeenCalled();
    desktopStatus(true);
    desktopStatus(true);
    await vi.advanceTimersByTimeAsync(5);
    expect(answerConversationTool).toHaveBeenCalledTimes(1);
    expect(vi.mocked(answerConversationTool).mock.calls[0][0]).toBe(call);
    expect(agentStop).not.toHaveBeenCalled();
  } finally { a.runner.dispose();leave(); }
});

it("未開始の依頼はPCの確認後にも自動再送しない。AI側の再ログインとは区別する",async()=>{
  const a=setup();
  const leave=observeDesktop(vi.fn());
  try {
    await a.runner.attach();
    vi.mocked(agentStart).mockRejectedValueOnce("DESKTOP_SIGN_IN_REQUIRED");
    a.runner.dispatch({t:"boss",text:"確認",at:Date.now()});
    await vi.advanceTimersByTimeAsync(5);
    desktopStatus(true);
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStart).toHaveBeenCalledTimes(1);
    expect(agentSend).not.toHaveBeenCalled();
    const content=a.state().log.map(e=>e.text).join("\n");
    expect(content).toContain("UNIHUB");
    expect(content).not.toMatch(/DESKTOP_SIGN_IN_REQUIRED|claude login|codex login/);
  } finally { a.runner.dispose();leave(); }
});

it("Claudeの計画は一度だけ。合図を分担に使わず、次の手動依頼で元の設定に戻す", async () => {
  const prefs = { conversationTools: true, workspaceTools: true, browserTools: true };
  const key = "unicrew.settings.v2";
  const before = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify(prefs));
  const { office, runner, lead, member, event, state } = setup(undefined, "subscription", prefs);
  try {
    lead.provider = "claude";
    expect(saveOffices([office])).toBe(true);
    loadRun(office);
    await runner.attach();
    expect(runner.sendPlan("計画を作る")).toBe(true);
    expect(runner.sendPlan("二重送信しない")).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const start = vi.mocked(agentStart).mock.calls[0][0];
    expect(start.permissionMode).toBe("plan");
    expect(start.systemPrompt).toContain('"mode":"plan"');
    expect(start.conversationTools).toBeUndefined();
    expect(start.extraMcp).toBeUndefined();
    expect(runner.canSteer()).toBe(false);
    event({ kind: "permission_request", request_id: "edit", tool_name: "Edit", input: {} }, lead.id);
    await vi.advanceTimersByTimeAsync(1);
    expect(state().permissions).toHaveLength(0);
    expect(vi.mocked(agentPermissionResponse).mock.calls.at(-1)).toContain("deny");
    const example = "[[依頼:" + agentAddress(member) + "]]\n実行例\n[[/依頼]]\n[[完了]]";
    event({ kind: "assistant_text", text: example }, lead.id);
    event({ kind: "result", subtype: "success" }, lead.id);
    await vi.advanceTimersByTimeAsync(1);
    expect(state().awaiting).toHaveLength(0);
    expect(state().staff[lead.id].planning).toBeUndefined();
    expect(state().log.at(-1)?.text).toContain(example);
    expect(state().busy).toBe(false);
    expect(agentSend).toHaveBeenCalledTimes(1);
    runner.dispatch({ t:"boss", text:"次の作業", at:Date.now() });
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.mocked(agentStart).mock.calls.at(-1)?.[0]).toMatchObject({
      permissionMode:"ask", conversationTools:true, workspaceTools:true, toolGroups:expect.arrayContaining(["browser"]),
    });
    expect(vi.mocked(agentSend).mock.calls.at(-1)?.[1]).toContain("preview_status");
    expect(vi.mocked(agentSend).mock.calls.at(-1)?.[1]).not.toContain("device_list");
  } finally {
    runner.dispose();
    if (before === null) localStorage.removeItem(key);
    else localStorage.setItem(key,before);
  }
});

it("予約を渡した後に認証設定が変わっても予約した依頼は定額の方式で起動する", async () => {
  const { runner } = setup(undefined, "apikey");
  await runner.attach();
  runner.dispatch({ t: "boss", text: "確認", at: Date.now(),
    routine: { id: "workflow.123", label: "1回だけ", manual: false } });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ authMode: "subscription" }));
  expect(agentSend).toHaveBeenCalledTimes(1);
  runner.dispose();
});

it.each(PROVIDERS.map(p => [p.id, p.actsUnasked] as const))("%s の主会話・直接依頼に必要な指示だけを渡す", async (id, unasked) => {
  for (const main of [true, false]) {
    const { runner, member, lead, send, office } = setup();
    const target = main ? lead : member;
    target.provider = id;
    target.manual = "この宛先だけの手順";
    (main ? member : lead).manual = "別の宛先だけの手順";
    try {
      await runner.attach();
      if (main) runner.dispatch({ t: "boss", text: "確認", at: Date.now() });
      else send();
      await vi.advanceTimersByTimeAsync(5);
      const first = vi.mocked(agentStart).mock.calls[0][0];
      const message = vi.mocked(agentSend).mock.calls[0][1];
      expect(first.provider).toBe(id);
      expect(first.permissionMode).toBe("ask");
      expect(first.workspace).toBe(office.workspace);
      const embedded = !["claude", "codex", "cursor", "gemini", "muse", "fx"].includes(id);
      const rules = embedded ? message : first.systemPrompt;
      expect(rules).toContain("この宛先だけの手順");
      expect(rules).toContain('"provider":"' + id + '"');
      expect(rules).toContain('"role":"' + (main ? "lead" : "member") + '"');
      expect(rules).toContain('"permissions":"ask"');
      expect(rules).toContain('"branchAtStart":"docs"');
      expect(rules).not.toContain(office.workspace);
      expect(rules).toContain("利用者の承認を意味しません");
      expect(rules.includes("確認が出ません")).toBe(unasked === true);
      expect(rules.includes("確認が出ない場合")).toBe(unasked === "sometimes");
      expect(rules.includes(agentAddress(member))).toBe(main);
      expect(first.systemPrompt + message).not.toContain("別の宛先だけの手順");
      if (!embedded) expect(message).not.toContain("この宛先だけの手順");
    } finally { runner.dispose(); vi.clearAllMocks(); }
  }
});

it("毎回聞くに戻した後は、自動編集の接続をそのまま使わない", async () => {
  const a = setup();
  a.member.provider = "codex";
  a.office.autoLevel = "tools";
  await a.runner.attach();
  try {
    a.send();
    await vi.advanceTimersByTimeAsync(10);
    const original = vi.mocked(agentStart).mock.calls[0][0];
    expect(original.permissionMode).toBe("acceptEdits");
    a.finish();
    await vi.advanceTimersByTimeAsync(10);
    a.office.autoLevel = "ask";
    a.send();
    await vi.advanceTimersByTimeAsync(10);
    expect(agentStop).toHaveBeenCalledWith(original.sessionId);
    expect(vi.mocked(agentStart).mock.calls.at(-1)?.[0]).toMatchObject({
      provider:"codex", permissionMode:"ask", resumeCliSessionId:"remember",
    });
  } finally { a.runner.dispose(); }
});

it("保存した Claude の鍵は Claude だけに渡し、ほかの AI では読みもしない", async () => {
  const key = "unicrew.settings.v2";
  const previous = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify({authMode:"apikey"}));
  try { for (const { id } of PROVIDERS) {
    const { runner, member, send } = setup(undefined, "apikey");
    member.provider = id;
    await runner.attach();
    send();
    await vi.advanceTimersByTimeAsync(1);
    const claude = id === "claude";
    expect(agentStart, id).toHaveBeenCalledWith(expect.objectContaining({ provider: id,
      ...(claude ? { authMode: "apikey" } : { authMode: "subscription" }) }));
    expect(getApiKeyState, id).not.toHaveBeenCalled();
    expect(vi.mocked(agentStart).mock.calls.at(-1)?.[0]).not.toHaveProperty("apiKey");
    runner.dispose();
    vi.clearAllMocks();
  } } finally {
    if (previous === null) localStorage.removeItem(key); else localStorage.setItem(key, previous);
  }
});

it.each(["subscription", "apikey"] as const)("最初は %s。保留するときだけ支払い方法が変わっても、自動で送らない", async (authMode) => {
  const settings = "unicrew.settings.v2";
  for (const detached of [false, true]) {
    localStorage.clear();
    const prefs: Pick<AppSettings, "authMode"> = { authMode };
    localStorage.setItem(settings, JSON.stringify(prefs));
    const a = setup("billing-roundtrip", authMode, prefs);
    const live = new LiveConversations(vi.fn(),vi.fn());
    a.lead.provider = "claude";
    try {
      saveOffices([a.office]);
      a.host.setRun(loadRun(a.office));
      await a.runner.attach();
      a.runner.dispatch({ t:"boss", text:"最初の依頼", at:1 });
      await vi.advanceTimersByTimeAsync(1);
      expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({authMode}));
      prefs.authMode = authMode === "subscription" ? "apikey" : "subscription";
      localStorage.setItem(settings, JSON.stringify(prefs));
      a.runner.dispatch({ t:"boss", text:"二番目の依頼", at:2 });
      if (detached) {
        expect(saveRun(a.state())).toBe(true);
        expect(live.leave(a.office,a.state(),a.runner,a.host)).toBe(true);
      }
      prefs.authMode = authMode;
      localStorage.setItem(settings, JSON.stringify(prefs));
      a.event({kind:"assistant_text",text:"最初はここまでです。[[完了]]"},a.lead.id);
      a.event({kind:"result",subtype:"success"},a.lead.id);
      await vi.advanceTimersByTimeAsync(10);
      const latest = detached ? loadRun(a.office) : a.state();
      expect(agentSend).toHaveBeenCalledTimes(1);
      expect(latest.pausedRequests?.map(r => r.text)).toEqual(["二番目の依頼"]);
      expect(latest.pending ?? []).toEqual([]);
      expect(latest.log.some(m=>m.text.includes("支払い方法"))).toBe(true);
    } finally { live.close(); a.runner.dispose(); localStorage.clear(); vi.clearAllMocks(); }
  }
});

it.each(["subscription", "apikey"] as const)("Claude の %s から切り替えたとき、表・裏の待ち行列を送らず残す", async (authMode) => {
  const settings = "unicrew.settings.v2";
  for (const detached of [false,true]) {
    localStorage.clear();
    const prefs = {authMode} as Pick<AppSettings,"authMode">;
    localStorage.setItem(settings,JSON.stringify(prefs));
    const a = setup("billing",authMode,prefs);
    const live = new LiveConversations(vi.fn(),vi.fn());
    a.lead.provider="claude";
    try {
      saveOffices([a.office]);
      a.host.setRun(loadRun(a.office));
      await a.runner.attach();
      a.runner.dispatch({t:"boss",text:"最初の依頼",at:1});
      await vi.advanceTimersByTimeAsync(1);
      expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({authMode}));
      expect(agentSend).toHaveBeenCalledTimes(1);
      for (const text of ["二番目の依頼","三番目の依頼"]) a.runner.dispatch({t:"boss",text,at:2});
      expect(a.state().pending).toHaveLength(2);
      if (detached) {
        expect(saveRun(a.state())).toBe(true);
        expect(live.leave(a.office,a.state(),a.runner,a.host)).toBe(true);
      }
      prefs.authMode=authMode==="subscription"?"apikey":"subscription";
      localStorage.setItem(settings,JSON.stringify(prefs));
      a.event({kind:"assistant_text",text:"最初はここまでです。[[完了]]"},a.lead.id);
      a.event({kind:"result",subtype:"success"},a.lead.id);
      await vi.advanceTimersByTimeAsync(10);
      const latest=detached ? loadRun(a.office) : a.state();
      expect(latest.pausedRequests?.map((r)=>r.text)).toEqual(["二番目の依頼","三番目の依頼"]);
      expect(latest.pending?.length ?? 0).toBe(0);
      expect(latest.log.some(m=>m.text.includes("支払い方法"))).toBe(true);
      expect(agentStart).toHaveBeenCalledTimes(1);
      expect(agentSend).toHaveBeenCalledTimes(1);
      if (!detached) {
        a.runner.dispatch({t:"boss",text:"新しく頼んだ内容",at:30});
        await vi.advanceTimersByTimeAsync(1);
        expect(vi.mocked(agentStart).mock.calls.at(-1)?.[0].authMode).toBe(prefs.authMode);
        expect(agentSend).toHaveBeenCalledTimes(2);
        expect(vi.mocked(agentSend).mock.calls.at(-1)?.[1]).not.toContain("二番目");
      }
    } finally { live.close(); a.runner.dispose(); localStorage.clear(); vi.clearAllMocks(); }
  }
});

it("別の窓で支払い方法を切り替えたら起動待ちの手動依頼もClaudeへ渡さない", async () => {
  localStorage.clear();
  const a = setup("billing-start");
  a.lead.provider="claude";
  try {
    await a.runner.attach();
    vi.mocked(agentStart).mockImplementationOnce(async () => {
      localStorage.setItem("unicrew.settings.v2", JSON.stringify({authMode:"apikey"}));
    });
    a.runner.dispatch({t:"boss",text:"確認してください",at:1});
    await vi.advanceTimersByTimeAsync(10);
    expect(agentStart).toHaveBeenCalledTimes(1);
    expect(agentSend).not.toHaveBeenCalled();
    expect(agentStop).toHaveBeenCalledTimes(1);
    expect(a.state().log.some(m=>m.text.includes("支払い方法"))).toBe(true);
  } finally { a.runner.dispose(); localStorage.clear(); }
});

it("子だけを2分で一度止め、直接の再依頼で会話番号を引き継ぐ", async () => {
  const { runner, member, send, finish, sid, state } = setup();
  await runner.attach();
  send();
  send();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(state().threads?.[member.id][0].role).toBe("direct");
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS - 1);
  expect(agentStop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(state().staff[member.id]).toMatchObject({ started: false, cliSessionId: "remember" });
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStop).toHaveBeenCalledTimes(1);
  const first = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  const last = vi.mocked(agentStart).mock.calls.at(-1)![0];
  expect(first.startsWith(sid + ".")).toBe(true);
  expect(agentStop).toHaveBeenCalledWith(first);
  expect(last.sessionId).not.toBe(first);
  expect(last.resumeCliSessionId).toBe("remember");
  expect(vi.mocked(agentSend).mock.calls[1][1]).toContain("直接の依頼】\n調査");
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  receive({ kind: "error", session_id: first, message: "遅れたエラー" });
  expect(state().staff[member.id].status).toBe("working");
  receive({ kind: "assistant_text", session_id: last.sessionId, text: "今の返事" });
  expect(state().staff[member.id].draft).toBe("今の返事");
  expect(agentSend).toHaveBeenCalledTimes(3);
  runner.dispose();
});

it("この PC の中の AI だけで話した会話は、その印を付けて続きから始める", async () => {
  for (const local of [true, false]) {
    const { runner, member, send, finish, event, state } = setup();
    member.provider = "opencode";
    await runner.attach();
    send();
    await vi.advanceTimersByTimeAsync(1);
    finish();
    event({ kind: "cli_session_id", cli_session_id: "remember", ...(local ? { on_this_pc: true } : {}) });
    expect(!!state().staff[member.id].onThisPc).toBe(local);
    await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
    send();
    await vi.advanceTimersByTimeAsync(1);
    const last = vi.mocked(agentStart).mock.calls.at(-1)![0];
    expect(last.resumeCliSessionId).toBe("remember");
    expect(last.resumeOnThisPc).toBe(local || undefined);
    // 外の AI で続けた後は、印も外れる。
    event({ kind: "cli_session_id", cli_session_id: "outside" });
    expect(state().staff[member.id].onThisPc).toBeUndefined();
    runner.dispose();
    vi.clearAllMocks();
    vi.useRealTimers();
  }
});

it("OpenCode も止まった後は前の会話の番号で始め、引き継げなければ新しい番号に替えて知らせる", async () => {
  const { runner, member, lead, send, finish, event, state } = setup();
  member.provider = "opencode";
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls[0][0].resumeCliSessionId).toBeNull();
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
  expect(state().staff[member.id]).toMatchObject({ started: false, cliSessionId: "remember" });
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls.at(-1)![0]).toMatchObject({ provider: "opencode", resumeCliSessionId: "remember" });
  // 続きが失われても困らないよう、決まりは起動のたびに伝言へ付ける
  expect(vi.mocked(agentSend).mock.calls.at(-1)![1]).toContain("この会話での決まり");

  const before = state();
  event({ kind: "resume_lost" });
  event({ kind: "cli_session_id", cli_session_id: "new" });
  expect(state().staff[member.id]).toEqual({ ...before.staff[member.id], cliSessionId: "new" });
  expect(state().log).toHaveLength(before.log.length + 1);
  const notice = state().log.at(-1)!;
  expect(notice.kind).toBe("system");
  expect(notice.text).toContain("前の話を引き継げなかった");
  expect(notice.text).toContain("OpenCode");
  // 担当に直接頼んだ人が見ている会話にも、1行だけ出す
  expect(state().threads![member.id]).toHaveLength(before.threads![member.id].length + 1);
  expect(state().threads![member.id].at(-1)).toMatchObject({ role: "system", text: notice.text });
  // 取りまとめ役の分は、担当の会話に混ぜない
  const threads = state().threads;
  event({ kind: "resume_lost" }, lead.id);
  expect(state().threads).toEqual(threads);
  runner.dispose();
});

it("読み込みの途中で落ちた会話の番号は、頼み直したときに使わない", async () => {
  const { runner, member, lead, send, finish, event, state } = setup();
  member.provider = "opencode";
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls.at(-1)![0].resumeCliSessionId).toBe("remember");
  event({ kind: "resume_lost" });
  event({ kind: "error", message: "opencode ACP error: ACP_NO_ANSWER" });
  expect(state().staff[member.id]).toMatchObject({ started: false, cliSessionId: null });
  expect(state().threads![member.id].at(-1)!.text).toContain("準備が終わらない");
  event({ kind: "assistant_text", text: "[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  vi.mocked(agentStart).mockClear();
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls.at(-1)![0].provider).toBe("opencode");
  expect(vi.mocked(agentStart).mock.calls.at(-1)![0].resumeCliSessionId).toBeNull();
  runner.dispose();
});

it("並行依頼では一方の起動待ちがもう一方を止めず、両方の結果を一度だけ返す", async () => {
  const { office, runner, event, lead, member, state } = setup();
  const other = { ...member, id: "parallel-two" };
  office.staff.push(other);
  const initial = emptyRun(office);
  state().staff = initial.staff;
  let resume!: () => void;
  const hold = new Promise<void>((resolve) => { resume = resolve; });
  try {
    loadRun(office);
    await runner.attach();
    runner.dispatch({ t: "boss", text: "二つ調べて", at: 1 });
    await vi.advanceTimersByTimeAsync(5);
    vi.mocked(agentStart).mockImplementationOnce(async () => hold);
    const tasks = [member, other].map((s, n) => "[[依頼:" + agentAddress(s) + "]]\n調査" + n + "\n[[/依頼]]");
    event({ kind: "assistant_text", text: tasks.join("\n") }, lead.id);
    event({ kind: "result", subtype: "success" }, lead.id);
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStart).toHaveBeenCalledTimes(3);
    expect(agentSend).toHaveBeenCalledTimes(2);
    expect(vi.mocked(agentSend).mock.calls[1][1]).toContain("調査1");
    event({ kind: "assistant_text", text: "後の結果" }, other.id);
    event({ kind: "result", subtype: "success" }, other.id);
    expect(state().reports).toHaveLength(1);
    resume();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentSend).toHaveBeenCalledTimes(3);
    event({ kind: "assistant_text", text: "先の結果" });
    event({ kind: "result", subtype: "success" });
    await vi.advanceTimersByTimeAsync(5);
    expect(agentSend).toHaveBeenCalledTimes(4);
    const report = vi.mocked(agentSend).mock.calls[3][1];
    expect(report).toContain("先の結果");
    expect(report).toContain("後の結果");
  } finally { resume(); runner.dispose(); }
});

it("主会話の道具は実際の接続で分担し、止めた一人の遅い返答を次の仕事に混ぜない", async () => {
  const prefs = { conversationTools: true };
  const a = setup("assigned-task", "subscription", prefs);
  const key = "unicrew.settings.v2";
  const before = localStorage.getItem(key);
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    saveOffices([a.office]);
    loadRun(a.office);
    await a.runner.attach();
    a.runner.dispatch({t:"boss", text:"依頼する", at:Date.now()});
    await vi.advanceTimersByTimeAsync(5);
    const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
    const wire = vi.mocked(agentStart).mock.calls[0][0].sessionId;
    let index = 0;
    const call = (action: string, args: Record<string, unknown>, from = wire) => {
      const event = {kind:"conversation_tool" as const, session_id:from, request_id:String(++index), action, arguments:args};
      receive(event);
      const [answer, ok, message] = vi.mocked(answerConversationTool).mock.calls.at(-1)!;
      expect(answer).toBe(event);
      return ok ? JSON.parse(message) : null;
    };
    const request = {address:agentAddress(a.member), task:"確認する"};
    expect(call("delegate_task", {...request, autoLevel:"full"})).toBeNull();
    const first = call("delegate_task", request);
    expect(first).toMatchObject({state:"working",address:request.address});
    expect(call("delegate_task", request)).toBeNull();
    await vi.advanceTimersByTimeAsync(5);
    const child = vi.mocked(agentStart).mock.calls[1][0].sessionId;
    const args = {taskId:first.taskId};
    expect(call("task_status",args,child)).toBeNull();
    expect(call("task_status",args)).toMatchObject({state:"working"});
    expect(call("task_cancel",args)).toMatchObject({state:"stopped"});
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStop).toHaveBeenCalledWith(child);
    expect(agentStop).not.toHaveBeenCalledWith(wire);
    receive({kind:"assistant_text",text:"遅い返答",session_id:child});
    receive({kind:"result",subtype:"success",session_id:child,cost_usd:null,usage:null});
    expect(JSON.stringify(a.state())).not.toContain("遅い返答");
    expect(call("task_resume",args)).toBeNull();
    expect(call("task_cancel",args)).toBeNull();
    expect(call("task_status",args)).toMatchObject({state:"stopped"});
    expect(vi.mocked(agentSend).mock.calls).toHaveLength(2);
  } finally {
    a.runner.dispose();
    if (before == null) localStorage.removeItem(key); else localStorage.setItem(key, before);
  }
});

it.each(["received","late","permission","stopped","closed","too-large","private","lost","timer"] as const)(
  "結果を待つ依頼は早く返せるときだけ一度渡し、それ以外は集約を残す（%s）", async scenario => {
    const prefs = { conversationTools:true };
    const a = setup("task-wait-" + scenario, "subscription", prefs);
    a.office.autoLevel = "full";
    const key = "unicrew.settings.v2";
    const before = localStorage.getItem(key);
    try {
      localStorage.setItem(key, JSON.stringify(prefs));
      saveOffices([a.office]);
      loadRun(a.office);
      await a.runner.attach();
      a.runner.dispatch({ t:"boss", text:"一人に依頼", at:Date.now() });
      await vi.advanceTimersByTimeAsync(5);
      const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
      const wire = vi.mocked(agentStart).mock.calls[0][0].sessionId;
      const answers = vi.mocked(answerConversationTool);
      const args = { address:agentAddress(a.member), task:"対象を試す", role:"test", mode:"wait", timeoutMs:45_000,
        runtimeMode:"approval-required" };
      let index = 0;
      const ask = (extra:Record<string,unknown>={}) => receive({ kind:"conversation_tool", session_id:wire,
        request_id:String(++index), expires_at:Date.now() + 90_000, action:"delegate_task", arguments:{ ...args,...extra } });
      for (const invalid of [{ role:"__proto__" },{ runtimeMode:"full-access" },{ mode:"async" },
        { timeoutMs:0 },{ timeoutMs:45_001 },{ timeoutMs:1.2 },{ title:"名前" }]) {
        ask(invalid);
        expect(answers.mock.calls.at(-1)?.[1]).toBe(false);
      }
      answers.mockClear();
      ask(scenario==="timer" ? { timeoutMs:undefined } : {});
      await vi.advanceTimersByTimeAsync(10);
      expect(answers).not.toHaveBeenCalled();
      const launch = vi.mocked(agentStart).mock.calls[1][0];
      expect(launch.permissionMode).toBe("ask");
      expect(vi.mocked(agentSend).mock.calls[1][1]).toContain("試験を担当");
      const child = launch.sessionId;
      const result = (id:string, text:string) => {
        receive({ kind:"assistant_text", text, session_id:id });
        receive({ kind:"result", subtype:"success", session_id:id, cost_usd:null, usage:null });
      };
      if (scenario==="closed" || scenario==="stopped") {
        if (scenario==="closed") a.runner.dispose();
        else a.runner.dispatch({ t:"stop", at:Date.now() });
        await vi.advanceTimersByTimeAsync(5);
        expect(answers.mock.calls[0][1]).toBe(false);
        return;
      }
      if (scenario==="late" || scenario==="timer") {
        await vi.advanceTimersByTimeAsync((scenario==="late" ? 45_000 : 30_000) - 11);
        expect(answers).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(JSON.parse(answers.mock.calls[0][2])).toMatchObject({ state:"working", reports:"automatic", timedOut:true });
        expect(vi.mocked(agentStop)).not.toHaveBeenCalledWith(child);
      }
      if (scenario==="permission") {
        receive({ kind:"permission_request", session_id:child, request_id:"one", tool_name:"Bash", input:{} });
        await vi.advanceTimersByTimeAsync(5);
        expect(JSON.parse(answers.mock.calls[0][2])).toMatchObject({ state:"waiting_permission", timedOut:false });
        expect(a.state().permissions).toHaveLength(1);
        return;
      }
      if (scenario==="lost") answers.mockRejectedValueOnce(new Error("通信の切断"));
      const text = scenario==="private" ? "password: QA_ONLY" : scenario==="too-large" ? "試".repeat(6000) : "確認した結果";
      result(child,text);
      await vi.advanceTimersByTimeAsync(10);
      expect(answers).toHaveBeenCalledTimes(1);
      const reply = JSON.parse(answers.mock.calls[0][2]);
      expect(reply).toMatchObject({ role:"test", runtimeMode:"approval-required" });
      if (scenario==="received" || scenario==="lost") {
        expect(reply).toMatchObject({ state:"reported", reports:"included", result:{text,files:[]} });
      } else {
        expect(reply.reports).toBe("automatic");
        expect(reply.result).toBeUndefined();
      }
      expect(a.state().reports).toHaveLength(scenario==="received" ? 0 : 1);
      result(wire,"[[完了]]");
      await vi.advanceTimersByTimeAsync(5);
      expect(agentSend).toHaveBeenCalledTimes(scenario==="received" ? 2 : 3);
      if (scenario==="private") {
        expect(JSON.stringify([answers.mock.calls,vi.mocked(agentSend).mock.calls])).not.toContain(text);
      } else if (scenario!=="received") expect(vi.mocked(agentSend).mock.calls[2][1]).toContain(text);
    } finally {
      a.runner.dispose();
      if (before == null) localStorage.removeItem(key); else localStorage.setItem(key, before);
    }
  });

it("起動の完了通知に先行した会話番号を消さない", async () => {
  const { runner, send, state, member } = setup();
  await runner.attach();
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  vi.mocked(agentStart).mockImplementationOnce(async ({ sessionId }) => {
    receive({ kind: "cli_session_id", session_id: sessionId, cli_session_id: "early" });
  });
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(state().staff[member.id].cliSessionId).toBe("early");
  runner.dispose();
});

it("予約が切れる寸前の依頼と許可待ちを止めない", async () => {
  const { runner, send, finish, event, state } = setup();
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS - 1);
  send();
  await vi.advanceTimersByTimeAsync(1);
  event({ kind: "permission_request", request_id: "p", tool_name: "Read", input: {} });
  send();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS * 2);
  expect(state().permissions).toHaveLength(1);
  expect(agentStop).not.toHaveBeenCalled();
  expect(agentSend).toHaveBeenCalledTimes(3);
  runner.dispose();
});

it("停止中に届いた仕事は停止完了後に一度だけ送る", async () => {
  const { runner, send, finish, state, member } = setup();
  let release!: () => void;
  vi.mocked(agentStop).mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
  send();
  expect(agentSend).toHaveBeenCalledTimes(2);
  release();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(3);
  expect(state().staff[member.id]).toMatchObject({ started: true, status: "working" });
  runner.dispose();
});

it("Claude の実行中に同じ宛先へ追送し、返信後の指示と混ぜない", async () => {
  const { runner, lead, state, event } = setup();
  await runner.attach();
  const boss = (text: string) => runner.dispatch({ t: "boss", text, at: Date.now() });
  boss("開始");
  await vi.advanceTimersByTimeAsync(1);
  expect(runner.steer("まだ")).toBe(false);
  event({ kind: "tool_use", tool_name: "Read", tool_use_id: "a", tool_input: {} }, lead.id);
  boss("次");
  expect(runner.steer("いま")).toBe(true);
  expect(runner.steer("連打")).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)?.steering).toBe("sent");
  expect(state().log.at(-1)?.steerTiming).toBe("next");
  expect(steerClaude).toHaveBeenCalledWith(vi.mocked(agentSend).mock.calls[0][0], ["a"], "【利用者から】\nいま", false);
  expect(state().pending).toEqual(["【利用者から】\n次"]);
  event({ kind: "tool_result", tool_use_id: "a", content: "", is_error: false }, lead.id);
  expect(runner.steer("遅れた")).toBe(false);
  event({ kind: "assistant_text", text: "[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentSend).mock.calls[1][1]).toBe("【利用者から】\n次");
  expect(agentStart).toHaveBeenCalledTimes(1);
  runner.dispose();
});

it("Claudeの優先送信と次の送信を区別し、連打と停止後の送信を断り失敗後は手動で続ける", async () => {
  const { runner, lead, state, event } = setup();
  runner.dispatch({ t: "boss", text: "開始", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  event({ kind: "tool_use", tool_name: "Bash", tool_use_id: "id-1", tool_input: {} }, lead.id);
  vi.mocked(steerClaude).mockResolvedValueOnce("now");
  expect(runner.steer("先")).toBe(true);
  expect(runner.steer("重複")).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)).toMatchObject({ steering: "sent", steerTiming: "now" });
  vi.mocked(steerClaude).mockRejectedValueOnce(new Error("STEER_UNAVAILABLE"));
  expect(runner.steer("失敗")).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)?.steering).toBe("unknown");
  expect(runner.steer("手動で続き")).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)).toMatchObject({ steering: "sent", steerTiming: "next" });
  expect(vi.mocked(steerClaude).mock.calls.map(([,ids,body])=>[ids,body])).toEqual(
    ["先","失敗","手動で続き"].map(text=>[["id-1"],"【利用者から】\n"+text]));
  runner.dispose();
  expect(runner.steer("終了後")).toBe(false);
});

it("送れなかった理由の印は、言葉にして残す", async () => {
  const { runner, state } = setup();
  vi.mocked(agentSend).mockRejectedValueOnce(new Error("session error: PI_ENDED"));
  runner.dispatch({ t: "boss", text: "作業", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)?.text).toContain("Pi が途中で終了しました。");
  expect(JSON.stringify(state())).not.toContain("PI_ENDED");
  runner.dispose();
});

it("補助の入力候補は最新の依頼に一度。前の番号、重複、表示中に切った設定を尊重する", async () => {
  const prefs={promptSuggestions:true};
  const key="unicrew.settings.v2";
  const before=localStorage.getItem(key);
  localStorage.setItem(key,JSON.stringify({...prefs,authMode:"subscription"}));
  const {runner,lead,office,state}=setup(undefined,"subscription",prefs);
  lead.provider="codex";
  office.autoLevel="ask";
  try{
    await runner.attach();
    runner.dispatch({t:"boss",text:"相談",at:Date.now()});
    await vi.advanceTimersByTimeAsync(1);
    const start=vi.mocked(agentStart).mock.calls[0][0];
    expect(start.promptSuggestions).toBe(true);
    const receive=vi.mocked(listenAgentEvents).mock.calls[0][0];
    const session_id=start.sessionId;
    receive({kind:"steer_ready",session_id,turn:"a"});
    receive({kind:"assistant_text",session_id,text:"はじめはこの手順です。"});
    receive({kind:"result",subtype:"success",session_id,cost_usd:null,usage:{input_tokens:10,output_tokens:2}});
    const ev={kind:"prompt_suggestion" as const,session_id,turn:"a",text:"次を教えて",usage:{input_tokens:15,output_tokens:2}};
    receive({...ev,turn:"other"});
    expect(state().history?.length).toBe(1);
    receive(ev);
    receive(ev);
    expect(state().history?.length).toBe(2);
    expect(state().usage.inputTokens).toBe(25);
    expect(offeredSuggestion(office,state())?.value).toBe(ev.text);
    expect(JSON.stringify(state())).not.toContain(ev.text);
    prefs.promptSuggestions=false;
    localStorage.setItem(key,JSON.stringify(prefs));
    runner.dispatch({t:"boss",text:"分かりました",at:Date.now()});
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.mocked(agentStart).mock.calls.at(-1)?.[0].promptSuggestions).toBeUndefined();
    expect(offeredSuggestion(office,state())).toBeUndefined();
    receive(ev);
    expect(state().history?.length).toBe(2);
  }finally{
    runner.dispose();
    if(before===null)localStorage.removeItem(key);else localStorage.setItem(key,before);
  }
});

it("個別の担当、利用上限を設定した仕事、ほかの接続では入力候補を頼まない",async()=>{
  const key="unicrew.settings.v2";
  const before=localStorage.getItem(key);
  try{
    for(const mode of ["direct","budget","off","apikey","auto"]){
      const prefs={promptSuggestions:mode!=="off",jobTokenBudget:mode==="budget"?10_000:undefined};
      const auth=mode==="apikey"?"apikey":"subscription";
      localStorage.setItem(key,JSON.stringify({...prefs,authMode:auth}));
      const {runner,office,lead,member,send}=setup(undefined,auth,prefs);
      lead.provider="claude";
      member.provider="codex";
      office.autoLevel=mode==="auto"?"tools":"ask";
      const count=vi.mocked(agentStart).mock.calls.length;
      await runner.attach();
      if(mode==="direct")send();else runner.dispatch({t:"boss",text:"相談",at:Date.now()});
      await vi.advanceTimersByTimeAsync(1);
      expect(vi.mocked(agentStart).mock.calls.length).toBe(count+1);
      expect(vi.mocked(agentStart).mock.calls.at(-1)?.[0].promptSuggestions).toBeUndefined();
      runner.dispose();
    }
  }finally{
    if(before===null)localStorage.removeItem(key);else localStorage.setItem(key,before);
  }
});

it("Codex の受領した依頼にだけ追送し、期限切れ・別番号・許可待ちのときは送らない", async () => {
  const { runner, lead, office, event, state } = setup();
  lead.provider = "codex";
  office.autoLevel = "ask";
  await runner.attach();
  runner.dispatch({ t: "boss", text: "最初", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(runner.steer("まだ")).toBe(false);
  event({ kind: "steer_ready", turn: "invalid id" }, lead.id);
  expect(runner.canSteer()).toBe(false);
  event({ kind: "steer_ready", turn: "turn-1" }, lead.id);
  event({ kind: "steer_ready", turn: "turn-2" }, lead.id);
  expect(runner.steer("追加")).toBe(true);
  expect(runner.steer("重複")).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(steerAgent).toHaveBeenCalledWith(vi.mocked(agentSend).mock.calls[0][0], "turn-1", "【利用者から】\n追加");
  expect(state().log.at(-1)?.steering).toBe("sent");
  vi.mocked(steerAgent).mockRejectedValueOnce(new Error("STEER_UNCONFIRMED"));
  expect(runner.steer("次")).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)?.steering).toBe("unknown");
  event({ kind: "permission_request", tool_name: "Bash", request_id: "r", input: {} }, lead.id);
  expect(runner.steer("許可待ち")).toBe(false);
  runner.dispatch({ t: "stop", at: Date.now() });
  event({ kind: "steer_ready", turn: "late" }, lead.id);
  expect(state().staff[lead.id].steerTurn).toBeUndefined();
  expect(runner.steer("終了後")).toBe(false);
  expect(steerAgent).toHaveBeenCalledTimes(2);
  expect(agentSend).toHaveBeenCalledTimes(1);
  runner.dispose();
});

it("追送失敗時に再送せず、許可待ちと非対応AIへは割り込まない", async () => {
  const { runner, lead, event, state } = setup();
  runner.dispatch({ t: "boss", text: "作業", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  event({ kind: "tool_use", tool_name: "Write", tool_use_id: "a", tool_input: {} }, lead.id);
  vi.mocked(steerClaude).mockRejectedValueOnce(new Error("試験"));
  expect(runner.steer("追加")).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)?.steering).toBe("unknown");
  expect(state().staff[lead.id].status).toBe("working");
  lead.provider = "codex";
  expect(runner.steer("不可")).toBe(false);
  lead.provider = "claude";
  event({ kind: "permission_request", tool_name: "Write", request_id: "r", input: {} }, lead.id);
  expect(state().busy).toBe(false);
  expect(leadFree(state(), lead.id)).toBe(false);
  expect(runner.steer("許可ではない")).toBe(false);
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(steerClaude).toHaveBeenCalledTimes(1);
  runner.dispose();
});

it.each(["WebSearch", "WebFetch"])("%sがある間は混在時も道具の終了を待つ", async tool => {
  const { runner, lead, event } = setup();
  runner.dispatch({t:"boss", text:"開始", at:1});
  await vi.advanceTimersByTimeAsync(1);
  event({kind:"tool_use", tool_name:tool, tool_use_id:"web", tool_input:{}}, lead.id);
  expect(runner.steer("確認")).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  event({kind:"tool_use", tool_name:"Bash", tool_use_id:"sh", tool_input:{}}, lead.id);
  expect(runner.steer("両方")).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(steerClaude).mock.calls.map(([,ids,,wait])=>[ids,wait])).toEqual([
    [["web"],true], [["web","sh"],true],
  ]);
  runner.dispose();
});

it("分離先を照合中に停止して別の仕事を始めても、前の追送は移らない", async () => {
  const { runner, office, lead, state, event } = setup();
  office.worktree = { source: "D:/other", root: "D:/work", branch: "unicrew/one/chat" };
  const start = async (text: string) => {
    runner.dispatch({t:"boss", text, at:Date.now()});
    await vi.advanceTimersByTimeAsync(2);
    event({kind:"tool_use", tool_name:"Bash", tool_use_id:"reused", tool_input:{}}, lead.id);
  };
  await start("最初");
  let resolve!: () => void;
  vi.mocked(checkWorktree).mockReturnValueOnce(new Promise<void>(done => { resolve = done; }));
  expect(runner.steer("停止前")).toBe(true);
  runner.dispatch({t:"stop", at:Date.now()});
  expect(runner.steer("停止後")).toBe(false);
  await vi.advanceTimersByTimeAsync(2);
  await start("別の仕事");
  resolve();
  await vi.advanceTimersByTimeAsync(2);
  expect(steerClaude).not.toHaveBeenCalled();
  expect(state().log.some(m => m.text === "停止前" && m.steering === "sent")).toBe(false);
  expect(runner.steer("続き")).toBe(true);
  await vi.advanceTimersByTimeAsync(2);
  const sends = vi.mocked(agentSend).mock.calls;
  expect(sends[0][0]).not.toBe(sends.at(-1)![0]);
  expect(steerClaude).toHaveBeenCalledWith(sends.at(-1)![0], ["reused"], "【利用者から】\n続き", false);
  runner.dispose();
});

it("並べ替え・訂正・取消は表示中の順番待ちだけに適用する", () => {
  const { runner, state } = setup();
  for (const text of ["開始", "A", "B"]) runner.dispatch({ t: "boss", text, at: 1 });
  const queue = state().pending!;
  const up = { t: "revise_queue", queue, index: 1, change: "up", at: 2 } as const;
  runner.dispatch(up);
  runner.dispatch(up);
  expect(state().pending).toEqual(["【利用者から】\nB", "【利用者から】\nA"]);
  runner.dispatch({ ...up, queue: state().pending!, change: "edit", text: "C" });
  runner.dispatch({ ...up, queue: state().pending!, index: 0, change: "remove" });
  expect(state().pending).toEqual(["【利用者から】\nC"]);
  runner.dispose();
});

it("分離先は追送の直前にも確かめ、確認中に道具が終わっても送らない", async () => {
  const { runner, office, lead, state, event } = setup();
  office.worktree = { source: "D:/other", root: "D:/work", branch: "unicrew/one/chat" };
  runner.dispatch({ t: "boss", text: "開始", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  event({ kind: "tool_use", tool_name: "Read", tool_use_id: "a", tool_input: {} }, lead.id);
  vi.mocked(checkWorktree).mockRejectedValueOnce(new Error("WORKTREE_CHANGED"));
  expect(runner.steer("別ブランチ")).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)?.steering).toBe("unknown");
  expect(runner.steer("確認中")).toBe(true);
  event({ kind: "tool_result", tool_use_id: "a", content: "", is_error: false }, lead.id);
  await vi.advanceTimersByTimeAsync(1);
  expect(checkWorktree).toHaveBeenCalledTimes(4);
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(steerClaude).not.toHaveBeenCalled();
  runner.dispose();
});

it("分離先を確認できなければ起動も元の場所への送信もしない", async () => {
  const { runner, office, lead, state } = setup();
  office.worktree = { source: "D:/other", root: "D:/work", branch: "unicrew/one/chat" };
  vi.mocked(checkWorktree).mockRejectedValueOnce(new Error("WORKTREE_CHANGED"));
  runner.dispatch({ t: "boss", text: "開始", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  expect(state().staff[lead.id].status).toBe("idle");
  expect(agentStart).not.toHaveBeenCalled();
  expect(agentSend).not.toHaveBeenCalled();
  runner.dispose();
});

it("許可待ち中に分離先が変われば許可を渡さず、その起動を閉じる", async () => {
  const { runner, office, lead, state, event } = setup();
  office.worktree = { source: "D:/other", root: "D:/work", branch: "unicrew/one/chat" };
  runner.dispatch({ t: "boss", text: "開始", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  event({ kind: "permission_request", tool_name: "Write", request_id: "p", input: {} }, lead.id);
  vi.mocked(checkWorktree).mockRejectedValueOnce(new Error("WORKTREE_CHANGED"));
  runner.dispatch({ t: "permission", askId: state().permissions[0].id, allow: true, at: 2 });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentPermissionResponse).not.toHaveBeenCalled();
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(state().staff[lead.id].status).toBe("idle");
  runner.dispose();
});

it("失敗時は移動予約を取り消し、移動後に旧接続から届く番号を無視する", async () => {
  const { runner, member, send, state, interrupted } = setup();
  await runner.attach();
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  send();
  await vi.advanceTimersByTimeAsync(1);
  const old = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  receive({ kind: "error", session_id: old, message: "停止" });
  expect(interrupted).toHaveBeenCalledTimes(1);
  expect(state().staff[member.id].started).toBe(false);
  receive({ kind: "cli_session_id", session_id: old, cli_session_id: "after-error" });
  expect(state().staff[member.id].cliSessionId).toBeNull();
  runner.dispatch({ t: "suspend", at: Date.now() });
  receive({ kind: "cli_session_id", session_id: old, cli_session_id: "old" });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStop).toHaveBeenCalledWith(old);
  expect(state().staff[member.id].cliSessionId).toBeNull();
  runner.dispose();
});

it("許可を断られて途中で終えたら、予約した移動は取り消し、接続はそのまま使う", async () => {
  const { runner, lead, state, interrupted } = setup();
  await runner.attach();
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  const ask = async () => {
    runner.dispatch({ t: "boss", text: "確認", at: Date.now() });
    await vi.advanceTimersByTimeAsync(1);
  };
  await ask();
  const wire = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  receive({ kind: "permission_request", session_id: wire, request_id: "q", tool_name: "Bash", input: {} });
  receive({ kind: "permission_request", session_id: wire, request_id: "q2", tool_name: "Bash", input: {} });
  runner.dispatch({ t: "permission", askId: state().permissions[0].id, allow: false, at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  receive({ kind: "result", session_id: wire, subtype: "interrupted", cost_usd: null, usage: {} });
  await vi.advanceTimersByTimeAsync(1);
  expect(state().permissions).toEqual([]);
  expect(interrupted).toHaveBeenCalledTimes(1);
  expect(state().staff[lead.id].status).toBe("idle");
  expect(agentStop).not.toHaveBeenCalled();
  await ask();
  expect(agentStart).toHaveBeenCalledTimes(1);
  expect(agentSend).toHaveBeenCalledTimes(2);
  runner.dispose();
});

it("許可待ちの AI が失敗したら宛先と許可を一緒に外し、予定にも失敗を記録する", async () => {
  const { runner, lead, state, interrupted } = setup();
  await runner.attach();
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  runner.dispatch({ t: "boss", text: "確認", at: Date.now(), routine: { id: "r", label: "点検", manual: false } });
  await vi.advanceTimersByTimeAsync(1);
  const wire = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  receive({ kind: "permission_request", session_id: wire, request_id: "q", tool_name: "Read", input: {} });
  expect(state().permissions).toHaveLength(1);
  receive({ kind: "result", session_id: wire, subtype: "success", cost_usd: null, usage: {} });
  expect(state().permissions).toHaveLength(1);
  expect(interrupted).not.toHaveBeenCalled();
  receive({ kind: "result", session_id: wire, subtype: "cancelled", cost_usd: null, usage: {} });
  await vi.advanceTimersByTimeAsync(1);
  expect(state().permissions).toHaveLength(0);
  expect(state().staff[lead.id].status).toBe("idle");
  expect(state().routineResults?.[0].state).toBe("failed");
  expect(interrupted).toHaveBeenCalledTimes(1);
  expect(agentStop).toHaveBeenCalledWith(wire);
  runner.dispose();
});

it("開始後にブランチが変わったら最初の依頼を渡さず接続を閉じる", async () => {
  const { runner, office, lead, state } = setup();
  office.localBranch = { original: "main", current: "docs" };
  vi.mocked(currentBranch).mockResolvedValueOnce("docs").mockResolvedValueOnce("other");
  vi.mocked(agentStop).mockRejectedValueOnce(new Error("stop"));
  runner.dispatch({ t: "boss", text: "開始", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledTimes(1);
  expect(agentSend).not.toHaveBeenCalled();
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(state().staff[lead.id].status).toBe("idle");
  await expect(runner.suspendForBranch()).rejects.toThrow("BRANCH_STOP");
  runner.dispose();
});

it("Git 操作は待機中の接続の終了を待ち、停止に失敗したら進めない", async () => {
  const { runner, office, lead, event } = setup();
  runner.dispatch({ t: "boss", text: "開始", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  event({ kind: "assistant_text", text: "[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  let reject!: () => void;
  vi.mocked(agentStop).mockReturnValueOnce(new Promise<void>((_, fail) => { reject = () => fail(new Error("stop")); }));
  const resolved = vi.fn();
  const waiting = runner.suspendForBranch().then(resolved);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(resolved).not.toHaveBeenCalled();
  reject();
  await expect(waiting).rejects.toThrow("BRANCH_STOP");
  await expect(runner.suspendForBranch()).rejects.toThrow("BRANCH_STOP");
  runner.dispose();
  const next = setup(office.id);
  await expect(next.runner.suspendForBranch()).rejects.toThrow("BRANCH_STOP");
  next.runner.dispose();
});

it("再開時にもモデルが残る接続では一回限りの指定を送らない", async () => {
  const { office, runner, lead, member } = setup();
  lead.provider = member.provider = "qwen";
  try {
    loadRun(office);
    await runner.attach();
    for (const to of [undefined, member.id]) {
      expect(runner.sendInModel("依頼", { model: "qwen:demo" }, undefined, undefined, to)).toBe(false);
    }
    expect(agentStart).not.toHaveBeenCalled();
  } finally { runner.dispose(); }
});

it.each(["gemini", "cursor"] as const)("%s のモデル ID は指定した相手だけの起動に渡す", async (provider) => {
  for (const direct of [false, true]) {
    const { office, runner, lead, member } = setup();
    const recipient = direct ? member : lead;
    recipient.provider = provider;
    const to = direct ? member.id : undefined;
    office.autoLevel = "ask";
    try {
      loadRun(office);
      await runner.attach();
      const send = (model: string) => runner.sendInModel("依頼", { model } as never, undefined, undefined, to);
      expect(send(provider === "gemini" ? "cursor:abc" : "gemini:abc")).toBe(false);
      expect(send(provider + ":--version")).toBe(false);
      expect(send(provider + ":demo-1.2")).toBe(false);
      recipient.modelChoice = { model: `${provider}:usual` };
      expect(send(provider + ":")).toBe(false);
      expect(send(provider + ":demo-1.2")).toBe(true);
      await vi.advanceTimersByTimeAsync(5);
      expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider, model: "demo-1.2" }));
      expect(recipient.modelChoice).toEqual({ model: `${provider}:usual` });
    } finally { runner.dispose(); vi.clearAllMocks(); }
  }
});

it("一通だけ選んだモデルと費用の記録が一致する。次の依頼は通常のモデルで同じ会話を再開", async () => {
  const { runner, event, lead, state } = setup();
  lead.provider = "claude";
  lead.model = "sonnet";
  await runner.attach();
  expect(runner.sendInModel("依頼", { model: "haiku" })).toBe(true);
  expect(runner.sendInModel("重ねて依頼", { model: "opus" })).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ provider: "claude", model: "haiku", authMode: "subscription" }));
  expect(lead.model).toBe("sonnet");
  event({ kind: "cli_session_id", cli_session_id: "keep" }, lead.id);
  event({ kind: "assistant_text", text: "完了しました。[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success", usage: { input_tokens: 3, output_tokens: 6 } }, lead.id);
  expect(state().history?.at(-1)).toMatchObject({ provider: "claude", model: "haiku", input: 3, output: 6 });
  runner.dispatch({ t: "boss", text: "新しい依頼", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ model: "sonnet", resumeCliSessionId: "keep" }));
  expect(vi.mocked(agentSend).mock.calls.at(-1)?.[1]).not.toContain("この会話での決まり");
  expect(agentSend).toHaveBeenCalledTimes(2);
  runner.dispose();
});

it("表示中に切替条件が変わった場合や定額契約ではない場合は指定した一通を送らない", async () => {
  for (const mode of ["apikey", "subscription"] as const) {
    const { runner, lead } = setup(undefined, mode);
    lead.provider = "claude";
    lead.model = "sonnet";
    await runner.attach();
    if (mode === "apikey") expect(runner.sendInModel("確認", { model: "haiku" })).toBe(false);
    expect(runner.sendInModel("確認", { model: "haiku", suggestion: "haiku" })).toBe(false);
    expect(runner.sendInModel("確認", { model: "bad" as never })).toBe(false);
    lead.provider = "codex";
    expect(runner.sendInModel("確認", { model: "haiku" })).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(agentStart).not.toHaveBeenCalled();
    expect(agentSend).not.toHaveBeenCalled();
    runner.dispose();
  }
});

const attached: Attachment[] = [
  { kind: "text", name: "test.md", body: "内容はここだけ", size: 21 },
  { kind: "image", name: "one.png", data: "UE5HREFUQQ==", mime: "image/png", size: 7 },
];

async function withFiles() {
  const fixture = setup();
  fixture.lead.provider = "claude";
  fixture.member.provider = "codex";
  const assigned = numberAgents(fixture.office);
  Object.assign(fixture.member, assigned.staff[1]);
  fixture.office.agentNumbers = assigned.agentNumbers;
  expect(saveOffices([fixture.office])).toBe(true);
  loadRun(fixture.office);
  await fixture.runner.attach();
  return fixture;
}

it("添付を一通だけ別モデルに渡し、下書きや履歴に添付本体を残さない", async () => {
  const { runner, lead, event, state } = await withFiles();
  expect(runner.sendAttached("/clear", lead.id, attached)).toBe(false);
  expect(runner.sendAttached("指\u200b示", lead.id, attached)).toBe(false);
  expect(runner.sendAttached("読んで", lead.id, attached, { model: "haiku" })).toBe(true);
  expect(runner.sendAttached("二重", lead.id, attached)).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ model: "haiku" }));
  expect(agentSend).toHaveBeenCalledWith(expect.any(String), expect.stringContaining("内容はここだけ"), [],
    [{ mime: "image/png", data: "UE5HREFUQQ==" }]);
  expect(state().log.at(-1)).toMatchObject({ instruction: false, text: expect.stringContaining("添付 2 件") });
  expect(JSON.stringify([state(), localStorage])).not.toMatch(/test\.md|内容はここだけ|UE5HREFUQQ/);
  event({ kind: "assistant_text", text: "完了しました。[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  runner.dispatch({ t: "boss", text: "次", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(2);
  expect(agentSend).toHaveBeenLastCalledWith(expect.any(String), expect.not.stringContaining("内容はここだけ"));
  runner.dispose();
});

it("直接依頼では担当だけが添付を受け取り、報告には添付を複製しない", async () => {
  const { runner, member, event, state, office } = await withFiles();
  clearKeptAttachments();
  expect(runner.sendAttached("確認", member.id, attached)).toBe(true);
  expect(attachmentStates(office.id, member.id)).toEqual(["sending"]);
  await vi.advanceTimersByTimeAsync(1);
  // 書き終えただけでは受け取ったと数えない（書き込み済み・受け取りは未確認のまま手元に残す。本人には見せない）
  expect(attachmentStates(office.id, member.id)).toEqual(["written"]);
  expect(keptAttachment(office.id, member.id)).toBeUndefined();
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ provider: "codex" }));
  expect(vi.mocked(agentSend).mock.calls[0][1]).toContain("内容はここだけ");
  expect(JSON.stringify(state())).not.toContain("内容はここだけ");
  event({ kind: "assistant_text", text: "確認した結果" });
  event({ kind: "result", subtype: "success" });
  // その番の結果が成功で返ったら、受け取ったとして消す
  expect(attachmentStates(office.id, member.id)).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(2);
  expect(agentSend).toHaveBeenLastCalledWith(expect.any(String), expect.stringContaining("確認した結果"));
  expect(JSON.stringify(vi.mocked(agentSend).mock.calls[1])).not.toMatch(/test\.md|内容はここだけ|UE5HREFUQQ/);
  runner.dispose();
});

it.each(["失敗の結果", "エラー", "停止"])("添付つきの依頼を書いたあとに%sで番が終わったら、届いたか分からないとして手元に残す", async (how) => {
  const { runner, member, event, office } = await withFiles();
  clearKeptAttachments();
  expect(runner.sendAttached("確認", member.id, attached)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(attachmentStates(office.id, member.id)).toEqual(["written"]);
  // ほかの番の知らせ（途中の文）は受け取りの証拠にしない
  event({ kind: "assistant_text", text: "途中" });
  expect(attachmentStates(office.id, member.id)).toEqual(["written"]);
  if (how === "失敗の結果") event({ kind: "result", subtype: "error_during_execution" });
  if (how === "エラー") event({ kind: "error", message: "切断しました" });
  if (how === "停止") runner.dispatch({ t: "stop", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(keptAttachment(office.id, member.id)).toMatchObject({ state: "unknown", text: "確認", files: attached });
  runner.dispose();
});

it("添付つきの依頼を書いたあとに AI のプログラムが返事も失敗の知らせも無いまま終わったら、届いたか分からないとして見せ、待ち続けない", async () => {
  const { runner, member, event, office, state } = await withFiles();
  clearKeptAttachments();
  expect(runner.sendAttached("確認", member.id, attached)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(attachmentStates(office.id, member.id)).toEqual(["written"]);
  // src-tauri の forward_events が、結果も失敗も無いまま番が終わったときに送る印
  event({ kind: "error", message: "TURN_ENDED_SILENTLY" });
  await vi.advanceTimersByTimeAsync(1);
  expect(keptAttachment(office.id, member.id)).toMatchObject({ state: "unknown", text: "確認", files: attached });
  expect(state().staff[member.id]?.status).not.toBe("working");
  // 担当の失敗として理由を言葉で残す（印のまま見せない）
  expect(JSON.stringify(state())).toContain(officeT("engine.endedSilently", "ja"));
  expect(JSON.stringify(state())).not.toContain("TURN_ENDED_SILENTLY");
  runner.dispose();
});

it("添付つきの依頼を続けて2つ受け付けても、先の結果であとの控えを消さない", async () => {
  const { runner, lead, event, office, state } = await withFiles();
  clearKeptAttachments();
  expect(runner.sendAttached("先の依頼", lead.id, attached)).toBe(true);
  await vi.advanceTimersByTimeAsync(2);
  expect(attachmentStates(office.id, lead.id)).toEqual(["written"]);
  expect(runner.queueAttached("あとの依頼", lead.id, attached)).toBe(true);
  expect(attachmentStates(office.id, lead.id)).toEqual(["written", "sending"]);
  expect(state().waitingFiles?.state).toBe("queued");
  // 先の依頼の番が成功で終わる＝先の控えだけ消える。あとの依頼はこのあと送る
  event({ kind: "assistant_text", text: "済みました。[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  await vi.advanceTimersByTimeAsync(2);
  expect(vi.mocked(agentSend).mock.calls.at(-1)?.[1]).toContain("あとの依頼");
  expect(attachmentStates(office.id, lead.id)).toEqual(["written"]);
  // あとの依頼を書いたあとに切れたら、あとの依頼が「届いたか分からない」として見える
  event({ kind: "error", message: "切断しました" }, lead.id);
  await vi.advanceTimersByTimeAsync(1);
  expect(keptAttachment(office.id, lead.id)).toMatchObject({ state: "unknown", text: "あとの依頼", files: attached });
  runner.dispose();
});

it("同じ担当枠で AI を替えたら、前の AI に送った控えは新しい AI の窓に出さない", async () => {
  const { runner, member, office } = await withFiles();
  clearKeptAttachments();
  expect(runner.sendAttached("確認", member.id, attached)).toBe(true);
  runner.dispatch({ t: "stop", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(keptAttachment(office.id, member.id, keptAgent(member))?.state).toMatch(/unsent|unknown/);
  expect(keptAttachment(office.id, member.id, "claude")).toBeUndefined();
  // 同じ種類の AI でも、CLI の接続を替えたら前の接続の控えは出さない
  expect(keptAttachment(office.id, member.id, keptAgent({ ...member, cliProfile: "other-profile" }))).toBeUndefined();
  runner.dispose();
});

it("順番待ちのまま停止した添付つきの依頼は、送らなかったものとして手元に残す（黙って消さない）", async () => {
  const { runner, member, office } = await withFiles();
  clearKeptAttachments();
  expect(runner.sendAttached("確認", member.id, attached)).toBe(true);
  runner.dispatch({ t: "stop", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).not.toHaveBeenCalled();
  expect(keptAttachment(office.id, member.id)).toMatchObject({ state: "unsent", text: "確認" });
  runner.dispose();
});

it.each(["宛先変更", "起動失敗", "送信失敗", "早い失敗通知", "担当削除"])("%s で添付のない依頼を取りまとめ役が実行しない", async (failure) => {
  const { office, member, lead, runner, state } = await withFiles();
  vi.mocked(agentStart).mockImplementationOnce(async ({ sessionId }) => {
    if (failure === "宛先変更") saveOffices([{ ...office, workspace: "D:/new" }]);
    if (failure === "起動失敗") throw new Error("起動失敗");
    if (failure === "早い失敗通知") vi.mocked(listenAgentEvents).mock.calls[0][0]({
      kind: "error", session_id: sessionId, message: "起動に失敗しました",
    });
    if (failure === "担当削除") {
      runner.restartStaff(office.id, member.id);
      office.staff = office.staff.filter((s) => s.id !== member.id);
      runner.dispatch({ t: "sync", at: Date.now() });
    }
  });
  if (failure === "送信失敗") vi.mocked(agentSend).mockRejectedValueOnce(new Error("内容はここだけ"));
  clearKeptAttachments();
  expect(runner.sendAttached("依頼", member.id, attached)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  // 送れなかった添付は手元の控えに残す（書き始めたあとの失敗は「届いたか分からない」、書く前に止めたら「送らなかった」）
  expect(keptAttachment(office.id, member.id)).toMatchObject({ state: failure === "送信失敗" ? "unknown" : "unsent", text: "依頼", files: attached });
  expect(agentSend).toHaveBeenCalledTimes(failure === "送信失敗" ? 1 : 0);
  expect(agentStart).toHaveBeenCalledTimes(1);
  expect(state()).toMatchObject({ busy: false, awaiting: [], reports: [] });
  expect(state().staff[lead.id].status).toBe("idle");
  expect(state().log.at(-1)?.text).toContain("依頼文の転送を止めました");
  expect(JSON.stringify(state())).not.toContain("内容はここだけ");
  runner.dispose();
});

it("ほかの窓で先に保存されたら一切送信せず、先の記録も変えない", async () => {
  const { office, lead, runner, state } = await withFiles();
  const key = "unicrew.projects.run.v1." + office.id;
  localStorage.setItem(key, "別の窓");
  expect(runner.sendAttached("依頼", lead.id, attached)).toBe(false);
  expect(state().log).toHaveLength(0);
  expect(localStorage.getItem(key)).toBe("別の窓");
  expect(agentStart).not.toHaveBeenCalled();
  runner.dispose();
});

it.each([
  ["claude", "claude-opus-5-5", "max"],
  ["codex", "gpt-6.3-astra", "persistent"],
] as const)("主会話の %s へ、同モデルの強さだけを変更して会話番号を引き継ぐ", async (provider, model, effort) => {
  const { runner, event, lead } = setup();
  lead.provider = provider;
  lead.modelChoice = { model, effort: "low" };
  await runner.attach();
  const address = agentAddress(lead);
  expect(runner.sendInModel("確認", { model, effort, address })).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ provider, model, effort, resumeCliSessionId: null }));
  event({ kind: "cli_session_id", cli_session_id: "same" }, lead.id);
  event({ kind: "assistant_text", text: "[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  runner.dispatch({ t: "boss", text: "続き", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledTimes(2);
  expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({ provider, model, effort: "low", resumeCliSessionId: "same" }));
  expect(agentSend).toHaveBeenCalledTimes(2);
  expect(lead.modelChoice).toEqual({ model, effort: "low" });
  runner.dispose();
});

it.each([false, true])("個別の Codex 宛てだけに指定を適用。再割り当て前の番号は拒む（添付 %s）", async (files) => {
  const { runner, member, lead, event, state } = await withFiles();
  const pick = { model: "gpt-6.3-astra", effort: "persistent", address: agentAddress(member) } as const;
  const send = (address: string) => files
    ? runner.sendAttached("調べて", member.id, attached, { ...pick, address })
    : runner.sendInModel("調べて", { ...pick, address }, undefined, undefined, member.id);
  expect(send(pick.address + "0")).toBe(false);
  expect(send(agentAddress(lead))).toBe(false);
  expect(runner.sendInModel("宛先違い", pick)).toBe(false);
  expect(agentStart).not.toHaveBeenCalled();
  expect(send(pick.address)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ model: pick.model, effort: pick.effort, provider: "codex" }));
  expect(state().threads?.[member.id][0].role).toBe("direct");
  expect(member.modelChoice).toBeUndefined();
  event({ kind: "assistant_text", text: "結果" });
  event({ kind: "result", subtype: "success" });
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls.at(-1)?.[0].provider).toBe("claude");
  expect(vi.mocked(agentStart).mock.calls.at(-1)?.[0].effort).toBeUndefined();
  runner.dispose();
});

it("主会話を再起動しても次の送信までは起動せず、会話番号と履歴を保持する", async () => {
  const { office, runner, lead, state, event } = setup();
  await runner.attach();
  runner.dispatch({ t: "boss", text: "最初の依頼", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  const first = vi.mocked(agentStart).mock.calls[0][0];
  expect(await runner.reloadSession(office, state(), lead.id, () => true)).toBe("blocked");
  event({ kind: "cli_session_id", cli_session_id: "main" }, lead.id);
  event({ kind: "assistant_text", text: "完了しました。[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  const run = state();
  expect(await runner.reloadSession(office, run, lead.id, () => false)).toBe("blocked");
  expect(await runner.reloadSession(office, run, "missing", () => true)).toBe("blocked");
  expect(agentStop).not.toHaveBeenCalled();
  expect(await runner.reloadSession(office, run, lead.id, () => true)).toBe("ready");
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(agentStop).toHaveBeenCalledWith(first.sessionId);
  expect(state().staff[lead.id]).toMatchObject({ started: false, cliSessionId: "main" });
  expect(state().log).toEqual(run.log);
  expect(agentStart).toHaveBeenCalledTimes(1);
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(await runner.reloadSession(office, run, lead.id, () => true)).toBe("blocked");
  runner.dispatch({ t: "boss", text: "次の依頼", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls[1][0]).toMatchObject({ sessionId: expect.not.stringMatching(first.sessionId),
    resumeCliSessionId: "main", provider: first.provider, permissionMode: first.permissionMode });
  expect(agentSend).toHaveBeenCalledTimes(2);
  runner.dispose();
});

it("再起動中の個別依頼は停止の後に一度だけ送り、別のAIと古い応答は混ぜない", async () => {
  const { office, runner, member, lead, send, state, finish } = setup();
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(1);
  const base = state();
  const old = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  let release!: () => void;
  vi.mocked(agentStop).mockReturnValueOnce(new Promise<void>((resolve) => { release = resolve; }));
  const task = runner.reloadSession(office, base, member.id, () => true);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(agentStop).toHaveBeenCalledWith(old);
  const count = vi.mocked(agentSend).mock.calls.length;
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(count);
  release();
  expect(await task).toBe("ready");
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(count + 1);
  expect(vi.mocked(agentStart).mock.calls.at(-1)![0].resumeCliSessionId).toBe("remember");
  expect(state().threads![member.id].slice(0, base.threads![member.id].length)).toEqual(base.threads![member.id]);
  expect(state().staff[lead.id].started).toBe(base.staff[lead.id].started);
  vi.mocked(listenAgentEvents).mock.calls[0][0]({ kind: "assistant_text", session_id: old, text: "遅れ" });
  expect(state().staff[member.id].draft).not.toContain("遅れ");
  runner.dispose();
});

it("停止の直前にも同じ会話かを確認し、停止失敗を成功扱いしない", async () => {
  const { office, runner, member, send, state, finish } = setup();
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(1);
  let current = true;
  const task = runner.reloadSession(office, state(), member.id, () => current);
  current = false;
  expect(await task).toBe("blocked");
  expect(agentStop).not.toHaveBeenCalled();
  vi.mocked(agentStop).mockRejectedValueOnce(new Error("stop"));
  const before = state();
  expect(await runner.reloadSession(office, state(), member.id, () => true)).toBe("failed");
  expect(state()).toEqual(before);
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(await runner.reloadSession(office, state(), member.id, () => true)).toBe("ready");
  expect(agentStop).toHaveBeenCalledTimes(2);
  runner.dispose();
});

it("ログアウトしたら依頼を受ける AI の接続も止め、作業中とほかの AI は残し、次は続きから起動する", async () => {
  const { runner, lead, member, send, state, event } = setup();
  lead.provider = "codex";
  member.provider = "claude";
  await runner.attach();
  runner.dispatch({ t: "boss", text: "最初の依頼", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  const first = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  // 仕事の途中の接続は止めず、残ったと答える。
  expect(await closeSignedOut("codex-acp")).toBe(false);
  expect(agentStop).not.toHaveBeenCalled();
  event({ kind: "cli_session_id", cli_session_id: "main" }, lead.id);
  event({ kind: "assistant_text", text: "完了しました。[[完了]]" }, lead.id);
  event({ kind: "result", subtype: "success" }, lead.id);
  // 子の仕事が終わるのを待っている間も、親の接続は空いている。
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(state().staff[lead.id].status).toBe("waiting");
  const before = state();
  expect(await closeSignedOut("grok")).toBe(true);
  expect(agentStop).not.toHaveBeenCalled();
  expect(await closeSignedOut("codex-acp")).toBe(true);
  expect(vi.mocked(agentStop).mock.calls).toEqual([[first]]);
  expect(state().staff[lead.id]).toMatchObject({ started: false, cliSessionId: "main", status: "waiting" });
  expect(state().staff[member.id]).toEqual(before.staff[member.id]);
  expect(state().log).toEqual(before.log);
  expect(agentStart).toHaveBeenCalledTimes(2);
  event({ kind: "assistant_text", text: "報告" });
  event({ kind: "result", subtype: "success" });
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentStart).mock.calls[2][0]).toMatchObject({ provider: "codex", resumeCliSessionId: "main" });
  runner.dispose();
});

it("ログアウトの後に止められなかった接続は残ったと答え、片付けた画面には届けない", async () => {
  const { runner, member, send, finish } = setup();
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(1);
  vi.mocked(agentStop).mockRejectedValueOnce(new Error("stop"));
  expect(await closeSignedOut(member.provider)).toBe(false);
  expect(await closeSignedOut(member.provider)).toBe(true);
  runner.dispose();
  await vi.advanceTimersByTimeAsync(1);
  vi.mocked(agentStop).mockClear();
  expect(await closeSignedOut(member.provider)).toBe(true);
  expect(agentStop).not.toHaveBeenCalled();
});

it("既に待機で止まっていれば重ねて停止しない", async () => {
  const { office, runner, member, send, finish, state } = setup();
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
  const before = state();
  expect(await runner.reloadSession(office, before, member.id, () => true)).toBe("ready");
  expect(state()).toBe(before);
  expect(agentStop).toHaveBeenCalledTimes(1);
  runner.dispose();
});

it("文脈だけを変えたときはCLIを起動し直して会話番号を保ち、本文や権限を上書きしない", async () => {
  const { office, lead, runner, event } = setup();
  lead.provider = "claude";
  lead.modelChoice = { model: "claude-sonnet-5-5", effort: "high", contextWindow: "1m" };
  await runner.attach();
  for (const [i, contextWindow] of (["200k", "1m", "1m"] as const).entries()) {
    const text = "本文" + i;
    expect(runner.sendInModel(text, { ...lead.modelChoice, contextWindow })).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(agentStart).toHaveBeenCalledTimes(Math.min(i + 1, 2));
    expect(agentStart).toHaveBeenLastCalledWith(expect.objectContaining({
      model: lead.modelChoice.model, effort: "high", claudeDetails: { contextWindow },
      ...(i ? { resumeCliSessionId: "same" } : {}),
    }));
    expect(agentSend).toHaveBeenCalledTimes(i + 1);
    expect(vi.mocked(agentSend).mock.calls.at(-1)![1]).toContain(text);
    event({ kind: "cli_session_id", cli_session_id: "same" }, lead.id);
    event({ kind: "assistant_text", text: "OK\n[[完了]]" }, lead.id);
    event({ kind: "result", subtype: "success" }, lead.id);
  }
  expect(agentStop).toHaveBeenCalledTimes(1);
  expect(office.staff.find((s) => s.lead)?.modelChoice).toEqual(lead.modelChoice);
  expect(vi.mocked(agentStart).mock.calls[1][0].permissionMode).toBe(vi.mocked(agentStart).mock.calls[0][0].permissionMode);
  runner.dispose();
});

it("Ultrathinkを個別依頼に一度だけ付け、履歴、報告先、次回に持ち越さない", async () => {
  const { runner, member, finish, state, send } = setup();
  member.provider = "claude";
  member.modelChoice = { model: "claude-opus-5-5" };
  vi.mocked(agentModelCatalog).mockResolvedValueOnce({
    version: "2.1.346", models: [{ id: member.modelChoice.model, efforts: ["max"] }],
    claude_details: { one_million: true, thinking: true, ultrathink: true },
  });
  await runner.attach();
  expect(runner.sendInModel("個別の文", { ...member.modelChoice, ultrathink: true }, undefined, undefined, member.id)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(1);
  const first = vi.mocked(agentSend).mock.calls[0][1];
  expect(first.startsWith("Ultrathink:\n")).toBe(true);
  expect(first).toContain("個別の文");
  expect(vi.mocked(agentStart).mock.calls[0][0].effort).toBeUndefined();
  expect(state().threads![member.id].at(-1)?.text).toBe("個別の文");
  finish();
  await vi.advanceTimersByTimeAsync(1);
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).toHaveBeenCalledTimes(3);
  expect(vi.mocked(agentSend).mock.calls.slice(1).every(([, body]) => !body.includes("Ultrathink:"))).toBe(true);
  expect(member.modelChoice).toEqual({ model: "claude-opus-5-5" });
  runner.dispose();
});

it("一覧を開いた後にCLIがUltrathinkを無効にしていたら送信を止める", async () => {
  const { runner, lead } = setup();
  lead.provider = "claude";
  vi.mocked(agentModelCatalog).mockResolvedValueOnce({
    version: "2.1.346", models: [{ id: "claude-fable-5-2", efforts: ["max"] }],
    claude_details: { one_million: true, thinking: true, ultrathink: false },
  });
  await runner.attach();
  expect(runner.sendInModel("依頼", { model: "claude-fable-5-2", ultrathink: true })).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).not.toHaveBeenCalled();
  expect(agentSend).not.toHaveBeenCalled();
  runner.dispose();
});

it.each(["起動", "送信"])("%sが返らないときは、元の接続の終了を確認してから次を許す", async (step) => {
  const { runner, office, member, send, state } = setup();
  await runner.attach();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  if (step === "起動") vi.mocked(agentStart).mockReturnValueOnce(held);
  else vi.mocked(agentSend).mockReturnValueOnce(held);
  send();
  await vi.advanceTimersByTimeAsync(1);
  const first = vi.mocked(agentStart).mock.calls[0][0].sessionId;
  runner.dispatch({ t: "stop", at: Date.now() });
  const stopped = state();
  expect(currentStops()).toEqual([expect.objectContaining({ officeId: office.id, staffId: member.id, phase: "waiting" })]);
  send();
  runner.dispatch({ t: "boss", text: "他の仕事", at: Date.now() });
  expect(state()).toBe(stopped);
  await expect(runner.suspendForBranch()).rejects.toThrow("BRANCH_STOP");
  expect(await runner.reloadSession(office, state(), member.id, () => true)).toBe("blocked");
  await vi.advanceTimersByTimeAsync(STOP_GRACE_MS - 1);
  expect(forceStop(currentStops()[0])).toBe(false);
  expect(agentStop).not.toHaveBeenCalled();
  expect(forceAgentStop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  const ticket = currentStops()[0];
  expect(forceStop(ticket)).toBe(true);
  expect(forceStop(ticket)).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(forceAgentStop).mock.calls).toEqual([[first]]);
  expect(currentStops()).toHaveLength(0);
  send();
  await vi.advanceTimersByTimeAsync(1);
  const last = vi.mocked(agentStart).mock.calls[1][0].sessionId;
  expect(last).not.toBe(first);
  const active = state();
  release();
  await vi.advanceTimersByTimeAsync(1);
  vi.mocked(listenAgentEvents).mock.calls[0][0]({ kind: "error", session_id: first, message: "前の接続" });
  expect(state()).toBe(active);
  expect(forceStop(ticket)).toBe(false);
  expect(agentStop).not.toHaveBeenCalled();
  expect(vi.mocked(agentSend).mock.calls.at(-1)?.[0]).toBe(last);
  runner.dispose();
});

it("通常の停止が失敗した後も新しい会話の受付と停止待ちの対象を分ける", async () => {
  const first = setup();
  const other = setup();
  vi.mocked(agentStop).mockRejectedValueOnce(new Error("stop"));
  first.send();
  await vi.advanceTimersByTimeAsync(1);
  first.runner.dispatch({ t: "stop", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  const ticket = currentStops()[0];
  expect(ticket.phase).toBe("failed");
  first.runner.dispose();
  other.send();
  const reopened = setup(first.office.id);
  reopened.send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledTimes(2);
  expect(vi.mocked(agentStart).mock.calls[1][0].sessionId).toContain(other.office.id);
  expect(forceStop(ticket)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(forceAgentStop).mock.calls).toEqual([[vi.mocked(agentStart).mock.calls[0][0].sessionId]]);
  expect(currentStops()).toHaveLength(0);
  reopened.send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalledTimes(3);
  other.runner.dispose();
  reopened.runner.dispose();
});

it("直接の依頼でも次の一通から新しいスキル設定を使い、同じ会話番号を引き継ぐ", async () => {
  const { runner, send, finish } = setup();
  try {
    await runner.attach();
    send();
    await vi.advanceTimersByTimeAsync(1);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    expect(first.disabledSkills).toBeUndefined();
    finish();
    localStorage.setItem(skillPreferences, '{"internal":true}');
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStop).toHaveBeenCalledWith(first.sessionId);
    const renewed = vi.mocked(agentStart).mock.calls.find(([arg]) => arg.disabledSkills?.length && arg.resumeCliSessionId === "remember");
    expect(renewed?.[0].disabledSkills).toEqual(["internal"]);
    expect(renewed?.[0].permissionMode).toBe(first.permissionMode);
  } finally { localStorage.removeItem(skillPreferences); runner.dispose(); }
});

it("起動途中に隠したスキルが変わったら、一通目を送らない", async () => {
  const { runner, send } = setup();
  try {
    await runner.attach();
    vi.mocked(agentStart).mockImplementationOnce(async () => { localStorage.setItem(skillPreferences, '{"private":true}'); });
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStart).toHaveBeenCalledTimes(1);
    expect(agentStop).toHaveBeenCalled();
    expect(agentSend).not.toHaveBeenCalled();
  } finally { localStorage.removeItem(skillPreferences); runner.dispose(); }
});

it("MCPとスキルの両方を反映し、同じ指定では接続し直さない", async () => {
  const { runner, send, finish, member } = setup();
  member.provider = "codex";
  const key = mcpCommonKey("codex");
  try {
    await runner.attach();
    localStorage.setItem(skillPreferences, '{"test":true}');
    localStorage.setItem(key, '{"docs":true}');
    send();
    await vi.advanceTimersByTimeAsync(5);
    const initial = vi.mocked(agentStart).mock.calls[0][0];
    expect(initial).toMatchObject({ provider: "codex", disabledMcp: ["docs"], disabledSkills: ["test"] });
    finish();
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStop).not.toHaveBeenCalledWith(initial.sessionId);
    finish();
    localStorage.setItem(key, '{"extra":true}');
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStop).toHaveBeenCalledWith(initial.sessionId);
    expect(vi.mocked(agentStart).mock.calls.at(-1)![0]).toMatchObject({
      provider: "codex", disabledMcp: ["extra"], disabledSkills: ["test"], resumeCliSessionId: "remember",
    });
  } finally { localStorage.removeItem(key); localStorage.removeItem(skillPreferences); runner.dispose(); }
});

it("MCP の除外一覧が読めないときは、直接の依頼を別の AI にも送らない", async () => {
  const { runner, send, member } = setup();
  member.provider = "codex";
  const key = mcpCommonKey("codex");
  try {
    await runner.attach();
    localStorage.setItem(key, "{");
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStart).not.toHaveBeenCalled();
    expect(agentSend).not.toHaveBeenCalled();
  } finally { localStorage.removeItem(key); runner.dispose(); }
});

function mockServer(enabled: boolean) {
  return JSON.stringify({ "uc-all-test": { id: crypto.randomUUID(), enabled, kind: "http", value: "https://example.test/mcp" } });
}

it("確認した AI の接続だけに追加登録を渡し、オフにすると再起動して外す", async () => {
  const { runner, send, finish, member, state } = setup();
  member.provider = "codex";
  const key = extraCommonKey("codex");
  try {
    await runner.attach();
    localStorage.setItem(key, mockServer(true));
    send();
    await vi.advanceTimersByTimeAsync(5);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    expect(first).toMatchObject({ provider: "codex", confirmInJapanese: true,
      extraMcp: [{ name:"uc-all-test",kind:"http",value:"https://example.test/mcp" }] });
    expect(JSON.stringify(state())).not.toContain("example.test");
    finish();
    localStorage.setItem(key, mockServer(false));
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStop).toHaveBeenCalledWith(first.sessionId);
    expect(vi.mocked(agentStart).mock.calls.at(-1)![0].extraMcp).toBeUndefined();
  } finally { localStorage.removeItem(key); runner.dispose(); }
});

it.each(["MCP_DECLINED","MCP_NAME_TAKEN","MCP_LOCAL_ONLY","MCP_NAMES_FAILED"])("起動時の確認が通らない場合は本人からの依頼を送らない %s", async (reason) => {
  const { runner, send, member } = setup();
  member.provider = "codex";
  const key = extraCommonKey("codex");
  try {
    await runner.attach();
    localStorage.setItem(key, mockServer(true));
    vi.mocked(agentStart).mockRejectedValueOnce(reason);
    send();
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStart).toHaveBeenCalledTimes(1);
    expect(agentSend).not.toHaveBeenCalled();
  } finally { localStorage.removeItem(key); runner.dispose(); }
});

it.each(["workflow.123", "rt-123"])("無人の予約 %s で追加登録が有効な AI を呼ばない", async (id) => {
  const { runner, lead } = setup();
  lead.provider = "claude";
  const key = extraCommonKey("claude");
  try {
    await runner.attach();
    localStorage.setItem(key, mockServer(true));
    runner.dispatch({ t: "boss", text: "確認", at: Date.now(), routine: { id, label: "1回だけ", manual: false } });
    await vi.advanceTimersByTimeAsync(5);
    expect(agentStart).not.toHaveBeenCalled();
    expect(agentSend).not.toHaveBeenCalled();
  } finally { localStorage.removeItem(key); runner.dispose(); }
});

it.each([true, false])("主会話だけがこの会話の依頼先を確認でき、設定を切ると止まる（主会話 %s）", async (main) => {
  const prefs = { conversationTools: true };
  const { office, member, runner, send } = setup(undefined, "subscription", prefs);
  member.provider = "codex";
  const key = "unicrew.settings.v2";
  const old = localStorage.getItem(key);
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    saveOffices([office]);
    loadRun(office);
    await runner.attach();
    if (main) runner.dispatch({ t: "boss", text: "確認", at: Date.now() });
    else send();
    await vi.advanceTimersByTimeAsync(5);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
    const request = { kind: "conversation_tool" as const, session_id: first.sessionId,
      request_id: "list", action: "orchestrator_capabilities", arguments: { search: "codex" } };
    receive(request);
    expect(answerConversationTool).toHaveBeenLastCalledWith(request, main, main
      ? expect.stringContaining(agentAddress(member)) : expect.not.stringContaining(agentAddress(member)));
    localStorage.setItem(key, "{}");
    receive({ ...request, request_id: "late" });
    expect(answerConversationTool).toHaveBeenLastCalledWith(expect.anything(), false, expect.any(String));
  } finally {
    if (old === null) localStorage.removeItem(key); else localStorage.setItem(key, old);
    runner.dispose();
  }
});

it.each([true, false])("途中報告は元の会話に保存してから成功を返す（移動 %s）", async (away) => {
  const prefs = { conversationTools: true };
  const a = setup("progress", "subscription", prefs);
  const live = new LiveConversations(vi.fn(), vi.fn());
  const key = "unicrew.projects.run.v1.progress";
  a.member.provider = "codex";
  try {
    localStorage.setItem("unicrew.settings.v2", JSON.stringify(prefs));
    saveOffices([a.office]);
    loadRun(a.office);
    await a.runner.attach();
    a.send();
    await vi.advanceTimersByTimeAsync(5);
    expect(saveRun(a.state())).toBe(true);
    if (away) {
      expect(live.leave(a.office, a.state(), a.runner, a.host)).toBe(true);
      loadRun({ ...a.office, id: "elsewhere" });
    }
    const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
    const call = { kind: "conversation_tool" as const, session_id: vi.mocked(agentStart).mock.calls[0][0].sessionId,
      request_id: "sent", action: "send_to_user", arguments: { message: "途中の結果です" } };
    receive(call);
    expect(answerConversationTool).toHaveBeenLastCalledWith(call, true, expect.any(String));
    const raw = localStorage.getItem(key)!;
    expect(raw).toContain(call.arguments.message);
    const original = Storage.prototype.setItem;
    const fail = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, value) {
      if (k === key) throw new Error("容量不足");
      original.call(this, k, value);
    });
    try {
      const second = { ...call, request_id: "failed", arguments: { message: "保存できない報告" } };
      receive(second);
      expect(answerConversationTool).toHaveBeenLastCalledWith(second, false, expect.any(String));
    } finally { fail.mockRestore(); }
    expect(localStorage.getItem(key)).toBe(raw);
    expect(localStorage.getItem("unicrew.projects.run.v1.elsewhere")).toBeNull();
  } finally {
    live.close();
    a.runner.dispose();
    localStorage.clear();
  }
});

it("作業中の相手の窓だけに結果を表示。形式違い、遅れた依頼、設定変更を止める", async () => {
  const prefs = { conversationTools: true, conversationJson: '{"ok":"boolean"}' };
  const { office, runner, send, member, state } = setup(undefined, "subscription", prefs);
  member.provider = "codex";
  const key = "unicrew.settings.v2";
  const old = localStorage.getItem(key);
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    loadRun(office);
    await runner.attach();
    send();
    await vi.advanceTimersByTimeAsync(3);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    expect(first.conversationTools).toBe(true);
    expect(first.systemPrompt).toContain(prefs.conversationJson);
    const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
    const request = { kind:"conversation_tool" as const, session_id:first.sessionId, request_id:"test",
      action:"submit_output", arguments:{ json:'{"ok":true}' } };
    receive({ ...request, session_id: first.sessionId + ".other" });
    expect(answerConversationTool).not.toHaveBeenCalled();
    receive({ ...request, arguments:{json:'{"ok":1}'} });
    expect(answerConversationTool).toHaveBeenLastCalledWith(expect.anything(),false,expect.stringContaining(prefs.conversationJson));
    receive(request);
    expect(answerConversationTool).toHaveBeenLastCalledWith(request,true,expect.any(String));
    const current = state();
    expect(current.threads?.[member.id].at(-1)?.text).toEqual(request.arguments.json);
    expect(current.threads?.[member.id].at(-1)?.publication?.form).toBe("json");
    expect(current.log.some((m) => m.publication)).toBe(false);
    localStorage.setItem(key, "{}");
    receive(request);
    expect(answerConversationTool).toHaveBeenLastCalledWith(request,false,expect.any(String));
    expect(state()).toBe(current);
    expect(agentSend).toHaveBeenCalledTimes(1);
  } finally {
    if (old === null) localStorage.removeItem(key);
    else localStorage.setItem(key, old);
    localStorage.removeItem("unicrew.projects.run.v1." + office.id);
    runner.dispose();
  }
});

it("設定の道具は元の接続と作業中の会話に限り、内容を確認した後で1回だけ使える", async () => {
  const prefs = { conversationTools: true, settingsTools: true };
  const { office, runner, send, member, state, event } = setup(undefined, "subscription", prefs);
  member.provider = "codex";
  const key = "unicrew.settings.v2";
  const runKey = "unicrew.projects.run.v1." + office.id;
  const old = localStorage.getItem(key);
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    loadRun(office);
    await runner.attach();
    send();
    await vi.advanceTimersByTimeAsync(3);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    expect(first.settingsTools).toBe(true);
    const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
    const call = async (ok: boolean, changes?: Record<string, unknown>) => {
      const request = { kind: "conversation_tool" as const, session_id: first.sessionId, request_id: crypto.randomUUID(),
        action: changes ? "settings_change" : "settings_read", arguments: changes ? { changes } : {} };
      receive(request);
      await vi.advanceTimersByTimeAsync(0);
      expect(answerConversationTool).toHaveBeenLastCalledWith(request, ok, expect.any(String));
    };
    const change = { colorMode: "dark" };
    await call(false, change);
    await call(true);
    localStorage.setItem(key, JSON.stringify({ ...prefs, chatWidth: "wide" }));
    await call(false, change);
    await call(true);
    localStorage.setItem(key, JSON.stringify({ ...prefs, chatWidth: "wide", appearance: { preset: "mint" } }));
    await call(false, { textScale: 1.3 });
    localStorage.setItem(key, JSON.stringify({ ...prefs, chatWidth: "wide" }));
    await call(true);
    const save = Storage.prototype.setItem;
    for (const blocked of [runKey, key]) {
      const previous = state();
      const failed = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, data) {
        if (name === blocked) throw new Error("容量不足");
        save.call(this, name, data);
      });
      try { await call(false, change); } finally { failed.mockRestore(); }
      expect(state()).toBe(previous);
      expect(JSON.parse(localStorage.getItem(key)!)).not.toHaveProperty("appearance");
      expect(localStorage.getItem(runKey) ?? "").not.toContain("AI が設定を変えました");
      await call(true);
    }
    await call(true, change);
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ appearance: { preset: "dark" }, chatWidth: "wide" });
    expect(state().threads?.[member.id].at(-1)?.text).toContain("明るい → 暗い");
    expect(state().log.some((item) => item.publication)).toBe(false);
    await call(false, { colorMode: "light" });
    await call(true);
    localStorage.setItem(key, JSON.stringify({ ...prefs, settingsTools: false }));
    await call(false, change);
    await call(false);
    localStorage.setItem(key, JSON.stringify(prefs));
    event({ kind: "result", subtype: "success" });
    await call(false);
  } finally {
    if (old === null) localStorage.removeItem(key);
    else localStorage.setItem(key, old);
    localStorage.removeItem(runKey);
    runner.dispose();
  }
});

it.each(["許可", "拒否", "失効", "設定変更", "停止", "予約"])("端末の情報と配色は今回の同意に限定（%s）", async (mode) => {
  const prefs = { conversationTools: true, settingsTools: true };
  const { office, host, runner, lead, event } = setup(undefined, "subscription", prefs);
  lead.provider = "codex";
  const key = "unicrew.settings.v2";
  const old = localStorage.getItem(key);
  const review = vi.fn(async (request: import("./tool-review").ToolReview) => {
    expect(request.detail).not.toContain("hidden.txt");
    if (mode === "設定変更") localStorage.setItem(key, JSON.stringify({ ...prefs, settingsTools: false }));
    if (mode === "停止") event({ kind: "result", subtype: "success" }, lead.id);
    return mode !== "拒否";
  });
  host.reviewTool = review;
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    loadRun(office);
    await runner.attach();
    runner.dispatch({ t: "boss", text: "色を追加", at: Date.now(),
      ...(mode === "予約" ? { routine: { id: "workflow.629", label: "予約", manual: false } } : {}) });
    await vi.advanceTimersByTimeAsync(4);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    const ask = async (action: string, args: Record<string, unknown>, ok: boolean) => {
      const request = { kind: "conversation_tool" as const, session_id: first.sessionId,
        expires_at: Date.now() + (mode === "失効" ? 0 : 90000), request_id: crypto.randomUUID(), action, arguments: args };
      vi.mocked(listenAgentEvents).mock.calls[0][0](request);
      await vi.advanceTimersByTimeAsync(0);
      expect(answerConversationTool).toHaveBeenLastCalledWith(request, ok, expect.any(String));
      return vi.mocked(answerConversationTool).mock.calls.at(-1)![2];
    };
    const reply = await ask("environment_read", { resources: true }, mode === "許可");
    expect(reply).not.toContain("hidden.txt");
    expect(reply.includes("13%")).toBe(mode === "許可");
    if (mode === "許可" || mode === "拒否") {
      const colors = { name: "晴れ", lightCanvas: "#ffffff", lightAccent: "#225511", darkCanvas: "#111111", darkAccent: "#ddddff" };
      await ask("theme_set", colors, false);
      await ask("theme_read", {}, true);
      await ask("theme_set", colors, mode === "許可");
      await ask("theme_set", colors, false);
      expect(JSON.parse(localStorage.getItem(key)!).colorThemes?.length ?? 0).toBe(mode === "許可" ? 1 : 0);
    }
    expect(review).toHaveBeenCalledTimes(["失効", "予約"].includes(mode) ? 0 : ["許可", "拒否"].includes(mode) ? 2 : 1);
  } finally {
    if (old === null) localStorage.removeItem(key);
    else localStorage.setItem(key, old);
    localStorage.removeItem("unicrew.projects.run.v1." + office.id);
    runner.dispose();
  }
});

it.each(["手動", "予約", "直接", "設定オフ", "取消", "変更"])("会話名の取得と提案は許した主会話だけ（%s）", async (mode) => {
  const prefs = { conversationTools: true, projectTools: mode !== "設定オフ" };
  const { office, runner, offerProject, send } = setup("dest629", "subscription", prefs);
  const key = "unicrew.settings.v2";
  const old = localStorage.getItem(key);
  const projects = localStorage.getItem(PROJECTS_KEY);
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    expect(saveOffices([office])).toBe(true);
    loadRun(office);
    await runner.attach();
    if (mode === "直接") send();
    else runner.dispatch({ t: "boss", text: "会話を追加", at: Date.now(),
      ...(mode === "予約" ? { routine: { id: "workflow.629", label: "予約", manual: false } } : {}) });
    await vi.advanceTimersByTimeAsync(4);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    const call = (action: string, ok: boolean) => {
      const args = action === "project_read" ? {} : { action: "create", title: "地図" };
      const request = { kind: "conversation_tool" as const, session_id: first.sessionId,
        request_id: crypto.randomUUID(), action, arguments: args };
      vi.mocked(listenAgentEvents).mock.calls[0][0](request);
      expect(answerConversationTool).toHaveBeenLastCalledWith(request, ok, expect.any(String));
    };
    call("project_propose", false);
    call("project_read", ["手動", "取消", "変更"].includes(mode));
    if (mode === "取消") localStorage.setItem(key, JSON.stringify({ ...prefs, projectTools: false }));
    if (mode === "変更") saveOffices([{ ...office, name: "他の窓で変更" }]);
    const before = localStorage.getItem(PROJECTS_KEY);
    call("project_propose", mode === "手動");
    call("project_propose", false);
    expect(offerProject).toHaveBeenCalledTimes(mode === "手動" ? 1 : 0);
    expect(localStorage.getItem(PROJECTS_KEY)).toBe(before);
  } finally {
    if (old === null) localStorage.removeItem(key); else localStorage.setItem(key, old);
    if (projects === null) localStorage.removeItem(PROJECTS_KEY); else localStorage.setItem(PROJECTS_KEY, projects);
    localStorage.removeItem("unicrew.projects.run.v1.dest629");
    runner.dispose();
  }
});

it.each(["手動", "予約", "直接", "設定オフ", "取消", "変更"])("MCP の読み取りと変更案は許した主会話だけ（%s）", async (mode) => {
  const prefs = { conversationTools: true, mcpTools: mode !== "設定オフ" };
  const { office, runner, offerMcp, send } = setup("dest630", "subscription", prefs);
  const key = "unicrew.settings.v2";
  const old = localStorage.getItem(key);
  const projects = localStorage.getItem(PROJECTS_KEY);
  const shared = mcpCommonKey("claude");
  const codexShared = mcpCommonKey("codex");
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    expect(saveOffices([office])).toBe(true);
    loadRun(office);
    await runner.attach();
    if (mode === "直接") send();
    else runner.dispatch({ t: "boss", text: "docs を止めて", at: Date.now(),
      ...(mode === "予約" ? { routine: { id: "workflow.630", label: "予約", manual: false } } : {}) });
    await vi.advanceTimersByTimeAsync(4);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    const call = async (action: string, ok: boolean) => {
      const args = action === "mcp_read" ? {} : { name: "docs", use: "off", scope: "shared" };
      const request = { kind: "conversation_tool" as const, session_id: first.sessionId,
        request_id: crypto.randomUUID(), action, arguments: args };
      vi.mocked(listenAgentEvents).mock.calls[0][0](request);
      await vi.advanceTimersByTimeAsync(1);
      expect(answerConversationTool).toHaveBeenLastCalledWith(request, ok, expect.any(String));
    };
    await call("mcp_propose", false);
    await call("mcp_read", ["手動", "取消", "変更"].includes(mode));
    if (mode === "取消") localStorage.setItem(key, JSON.stringify({ ...prefs, mcpTools: false }));
    if (mode === "変更") { localStorage.setItem(shared, JSON.stringify({ other: true })); localStorage.setItem(codexShared, JSON.stringify({ other: true })); }
    const before = [localStorage.getItem(shared), localStorage.getItem(codexShared)];
    await call("mcp_propose", mode === "手動");
    await call("mcp_propose", false);
    expect(offerMcp).toHaveBeenCalledTimes(mode === "手動" ? 1 : 0);
    expect([localStorage.getItem(shared), localStorage.getItem(codexShared)]).toEqual(before);
  } finally {
    if (old === null) localStorage.removeItem(key); else localStorage.setItem(key, old);
    if (projects === null) localStorage.removeItem(PROJECTS_KEY); else localStorage.setItem(PROJECTS_KEY, projects);
    localStorage.removeItem(shared);
    localStorage.removeItem(codexShared);
    localStorage.removeItem("unicrew.projects.run.v1.dest630");
    runner.dispose();
  }
});

it.each(["手動", "別の本文", "予約", "取消", "設定オフ"])("別の会話からの質問の読み取りを限定する（%s）", async (mode) => {
  const prefs = { conversationTools: true, questionTools: true };
  const { office, runner } = setup("dest628", "subscription", prefs);
  const source = { ...office, id: "src628" };
  const question = { kind: "question" as const, text: "どこから？", id: "q", at: 1, staffId: source.staff[0].id };
  const key = "unicrew.settings.v2";
  const sourceKey = "unicrew.projects.run.v1.src628";
  const old = localStorage.getItem(key);
  const projects = localStorage.getItem(PROJECTS_KEY);
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    localStorage.setItem(sourceKey, JSON.stringify({ ...emptyRun(source), log: [question] }));
    expect(saveOffices([source, office])).toBe(true);
    expect(shareQuestion(source, question, office)).toBe(true);
    loadRun(office);
    await runner.attach();
    runner.dispatch({ t: "boss", text: mode === "別の本文" ? "別の仕事" : "共有した質問に答えて", at: Date.now(),
      ...(mode === "予約" ? { routine: { id: "workflow.628", label: "予約", manual: false } } : {}) });
    await vi.advanceTimersByTimeAsync(4);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    if (mode === "取消") stopShare();
    if (mode === "設定オフ") localStorage.setItem(key, JSON.stringify({ ...prefs, questionTools: false }));
    const call = { kind: "conversation_tool" as const, session_id: first.sessionId, request_id: crypto.randomUUID(),
      action: "question_read", arguments: {} };
    vi.mocked(listenAgentEvents).mock.calls[0][0](call);
    expect(answerConversationTool).toHaveBeenLastCalledWith(call, mode === "手動", expect.any(String));
  } finally {
    stopShare();
    if (old === null) localStorage.removeItem(key); else localStorage.setItem(key, old);
    if (projects === null) localStorage.removeItem(PROJECTS_KEY); else localStorage.setItem(PROJECTS_KEY, projects);
    localStorage.removeItem(sourceKey);
    localStorage.removeItem("unicrew.projects.run.v1.dest628");
    runner.dispose();
  }
});

it("予約の実行に設定を変える道具を渡さない", async () => {
  const prefs = { conversationTools: true, settingsTools: true };
  const { office, lead, runner } = setup(undefined, "subscription", prefs);
  lead.provider = "claude";
  const key = "unicrew.settings.v2";
  const old = localStorage.getItem(key);
  try {
    localStorage.setItem(key, JSON.stringify(prefs));
    await runner.attach();
    runner.dispatch({ t: "boss", text: "確認", at: Date.now(), routine: { id: "workflow.123", label: "予約", manual: false } });
    await vi.advanceTimersByTimeAsync(4);
    const first = vi.mocked(agentStart).mock.calls[0][0];
    expect(first.claudeConnection).toBe("sdk");
    expect(first.conversationTools).toBe(true);
    expect(first.settingsTools).toBeUndefined();
    expect(first.systemPrompt).not.toContain("settings_change");
  } finally {
    if (old === null) localStorage.removeItem(key);
    else localStorage.setItem(key, old);
    localStorage.removeItem("unicrew.projects.run.v1." + office.id);
    runner.dispose();
  }
});

it("選んだ WSL は Codex だけに渡し、場所を変えたら前の会話番号を使わずに始める", async () => {
  const prefs: Partial<AppSettings> = { codexWsl: "Ubuntu" };
  const { runner, member, office, lead, send, finish, state } = setup(undefined, "subscription", prefs);
  member.provider = lead.provider = "codex";
  await runner.attach();
  const starts = () => vi.mocked(agentStart).mock.calls.map(([row]) => row).filter((row) => row.sessionId.startsWith(officeSid(office.id, member.id)));
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(starts().at(-1)).toMatchObject({ provider: "codex", wslDistro: "Ubuntu" });
  finish();
  await vi.advanceTimersByTimeAsync(IDLE_STOP_MS);
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(starts().at(-1)).toMatchObject({ wslDistro: "Ubuntu", resumeCliSessionId: "remember" });
  finish();
  await vi.advanceTimersByTimeAsync(1);
  prefs.codexWsl = undefined;
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(starts()).toHaveLength(3);
  expect(starts().at(-1)).not.toHaveProperty("wslDistro");
  expect(starts().at(-1)!.resumeCliSessionId ?? null).toBeNull();
  expect(state().staff[member.id].cliPlace).toBeUndefined();
  expect(state().log.filter((row) => row.text.includes("Codex を動かす場所をこの PC に変えた"))).toHaveLength(1);
  runner.dispose();
});

it.each([["MODEL_UNAVAILABLE", "codexPlace.unread"], ["PROVIDER_STATUS_TIMEOUT", "codexPlace.unread"], ["MODEL_UNSUPPORTED", "model.unavailable"]] as const)(
  "WSL の Codex を送る直前に確かめられないとき（%s）は、原因に合う文を出し、使い回した一覧を捨てる", async (reason, key) => {
  for (const codexWsl of ["Ubuntu", undefined]) {
    const { runner, member, lead, send, state } = setup(undefined, "subscription", { codexWsl });
    member.provider = lead.provider = "codex";
    keepCatalog("Ubuntu", { version: "1.0.0", models: [] }, catalogRound());
    vi.mocked(agentStart).mockRejectedValueOnce(reason);
    await runner.attach();
    send();
    await vi.advanceTimersByTimeAsync(1);
    expect(JSON.stringify(state())).toContain(officeT(codexWsl ? key : "model.unavailable", "ja"));
    expect(keptCatalog("Ubuntu") === undefined).toBe(codexWsl !== undefined);
    runner.dispose();
  }
});

it.each([["MODEL_UNSUPPORTED", "model"], ["MODEL_UNAVAILABLE", "model"], ["PROVIDER_STATUS_TIMEOUT", undefined],
  ['session error: kimi ACP error: Error { data: Some(String("LOGIN_NEEDED")) }', "login"], ["ANTIGRAVITY_LOGIN_NEEDED", "login"], ["なぞの失敗", undefined]] as const)(
  "起動の失敗（%s）は、文に直した後も種類を会話に残す", async (reason, failure) => {
  const { runner, lead, state } = setup();
  lead.provider = "claude";
  vi.mocked(agentStart).mockRejectedValueOnce(reason);
  await runner.attach();
  runner.dispatch({ t: "boss", text: "頼む", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)).toMatchObject({ kind: "system" });
  expect(state().log.at(-1)!.text).toContain("止まりました");
  expect(state().log.at(-1)!.failure).toBe(failure);
  runner.dispose();
});

it("WSL の Codex を読めなかっただけのときは、モデルのせいと言わない", async () => {
  const { runner, lead, state } = setup(undefined, "subscription", { codexWsl: "Ubuntu" });
  lead.provider = "codex";
  vi.mocked(agentStart).mockRejectedValueOnce("MODEL_UNAVAILABLE");
  await runner.attach();
  runner.dispatch({ t: "boss", text: "頼む", at: Date.now() });
  await vi.advanceTimersByTimeAsync(1);
  expect(state().log.at(-1)!.text).toContain(officeT("codexPlace.unread", "ja"));
  expect(state().log.at(-1)).not.toHaveProperty("failure");
  runner.dispose();
});

it("Codex 以外には WSL の名前を渡さない", async () => {
  const { runner, member, lead, send } = setup(undefined, "subscription", { codexWsl: "Ubuntu", conversationTools: false });
  member.provider = lead.provider = "claude";
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).toHaveBeenCalled();
  expect(vi.mocked(agentStart).mock.calls.every(([row]) => !("wslDistro" in row))).toBe(true);
  runner.dispose();
});

it.each([["tools", { codexWsl: "Ubuntu", conversationTools: true }], ["invalid", { codexWsl: "--exec" }]] as const)(
  "WSL で動かせない設定（%s）では、起動も送信もせず理由を出す", async (why, prefs) => {
  const { runner, member, lead, send, state } = setup(undefined, "subscription", prefs);
  member.provider = lead.provider = "codex";
  await runner.attach();
  send();
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).not.toHaveBeenCalled();
  expect(agentSend).not.toHaveBeenCalled();
  expect(JSON.stringify(state())).toContain(officeT(`codexPlace.blocked.${why}`, "ja"));
  expect(JSON.stringify(state())).not.toContain("CODEX_PLACE");
  runner.dispose();
});

it.each(["ask", "tools", "full"] as const)("許可はその1回だけにして、次からも聞く設定を AI に書かせない（%s）", async (level) => {
  const { runner, office, lead, state, event } = setup();
  office.autoLevel = level;
  runner.dispatch({ t: "boss", text: "開始", at: 1 });
  await vi.advanceTimersByTimeAsync(1);
  event({ kind: "permission_request", tool_name: "Write", request_id: "p", input: {} }, lead.id);
  if (level === "ask") runner.dispatch({ t: "permission", askId: state().permissions[0].id, allow: true, at: 2 });
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.mocked(agentPermissionResponse).mock.calls.map((call) => call.slice(1))).toEqual([["p", "allow_once"]]);
  runner.dispose();
});

it("起動中に別の会話へ移り、遅れて届く二つの返事をそれぞれの依頼に戻す", async () => {
  localStorage.clear();
  const a = setup("first", "subscription", { userDisplayName: "Aki" });
  const b = setup("second", "subscription", { userDisplayName: "Ren" });
  const warn = vi.fn();
  const live = new LiveConversations(vi.fn(), warn);
  try {
    saveOffices([a.office, b.office]);
    loadRun(a.office);
    await a.runner.attach();
    a.runner.dispatch({ t: "boss", text: "最初の依頼", at: 1 });
    expect(saveRun(a.state())).toBe(true);
    expect(live.leave(a.office, a.state(), a.runner, a.host)).toBe(true);
    loadRun(b.office);
    await b.runner.attach();
    b.runner.dispatch({ t: "boss", text: "次の依頼", at: 2 });
    await vi.advanceTimersByTimeAsync(1);
    expect(agentStart).toHaveBeenCalledTimes(2);
    expect(agentSend).toHaveBeenCalledTimes(2);
    const sent = vi.mocked(agentStart).mock.calls.map(([args]) => args);
    const first = sent.find((args) => args.sessionId.startsWith(officeSid(a.office.id, a.lead.id) + "."))!;
    const second = sent.find((args) => args.sessionId.startsWith(officeSid(b.office.id, b.lead.id) + "."))!;
    expect(first.systemPrompt).toContain("Aki");
    expect(second.systemPrompt).toContain("Ren");
    expect(agentStop).not.toHaveBeenCalled();
    for (const [receive] of vi.mocked(listenAgentEvents).mock.calls) {
      receive({ session_id: first.sessionId, kind: "assistant_text", text: "最初の返事" });
      receive({ session_id: second.sessionId, kind: "assistant_text", text: "次の返事" });
    }
    expect(b.state().staff[b.lead.id].draft).toBe("次の返事");
    expect(saveRun(b.state())).toBe(true);
    const again = live.take(a.office, a.host)!;
    expect(again.runner).toBe(a.runner);
    expect(again.run.staff[a.lead.id].draft).toBe("最初の返事");
    expect(again.run.busy).toBe(true);
    expect(savedConversation(b.office)).not.toContain("最初の依頼");
    expect(warn).not.toHaveBeenCalled();
  } finally {
    live.close();
    a.runner.dispose();
    b.runner.dispose();
    localStorage.clear();
  }
});

it("退避中の結果は保存され、完了時に未読を付けてから一覧へ戻す", async () => {
  localStorage.clear();
  const a = setup("detached-unread");
  const live = new LiveConversations(vi.fn(), vi.fn());
  try {
    saveOffices([a.office]);
    a.host.setRun(loadRun(a.office));
    await vi.advanceTimersByTimeAsync(1);
    expect(saveRun(a.state())).toBe(true);
    let detachedHost: import("./runner").RunnerHost | undefined;
    vi.spyOn(a.runner, "showIn").mockImplementation((host) => { detachedHost = host; });
    expect(live.leave(a.office, a.state(), a.runner, a.host)).toBe(true);
    const complete: import("./types").OfficeRun = { ...a.state(), busy: false, awaiting: [], permissions: [], approval: null,
      threads: { ...(a.state().threads ?? {}), [a.member.id]: [{ id: "detached-output", role: "out", text: '{"ok":true}', at: Date.now(), publication: { form: "json" } }] },
      staff: Object.fromEntries(Object.entries(a.state().staff).map(([id, agent]) => [id, { ...agent, started: false, status: "done" as const }])) };
    detachedHost!.setRun(complete);
    await Promise.resolve();
    expect(live.has(a.office.id)).toBe(false);
    expect(arrangement(a.office).value.unread).toBe(true);
    expect(loadRun(a.office).threads?.[a.member.id].at(-1)).toMatchObject({ text: '{"ok":true}', publication: { form: "json" } });
  } finally {
    live.close();
    a.runner.dispose();
    localStorage.clear();
  }
});

it("別の窓に書き換えられた会話には、退避中の返答を上書きしない", async () => {
  localStorage.clear();
  const a = setup("first");
  const warn = vi.fn();
  const live = new LiveConversations(vi.fn(), warn);
  try {
    saveOffices([a.office]);
    loadRun(a.office);
    await a.runner.attach();
    a.runner.dispatch({ t: "boss", text: "依頼", at: 1 });
    expect(saveRun(a.state())).toBe(true);
    expect(live.leave(a.office, a.state(), a.runner, a.host)).toBe(true);
    localStorage.setItem("unicrew.projects.run.v1.first", "newer");
    live.check([a.office]);
    expect(live.has(a.office.id)).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    expect(savedConversation(a.office)).toBe("newer");
  } finally {
    live.close();
    a.runner.dispose();
    localStorage.clear();
  }
});

it("添付を確定した直後に移動しても、確認済みの一通だけを元の相手に送る", async () => {
  const a = await withFiles();
  const b = setup("other");
  const live = new LiveConversations(vi.fn(), vi.fn());
  try {
    expect(a.runner.sendAttached("確認", a.member.id, attached)).toBe(true);
    expect(live.leave(a.office, a.state(), a.runner, a.host)).toBe(true);
    loadRun(b.office);
    await vi.advanceTimersByTimeAsync(1);
    const start = vi.mocked(agentStart).mock.calls[0][0];
    expect(start.provider).toBe("codex");
    expect(start.sessionId.startsWith(officeSid(a.office.id, a.member.id) + ".")).toBe(true);
    expect(agentSend).toHaveBeenCalledTimes(1);
    expect(agentSend).toHaveBeenCalledWith(start.sessionId, expect.stringContaining("内容はここだけ"), [],
      [{ mime: "image/png", data: "UE5HREFUQQ==" }]);
    expect(savedConversation(b.office)).toBeNull();
    expect(savedConversation(a.office)).not.toContain("内容はここだけ");
  } finally {
    live.close();
    b.runner.dispose();
    a.runner.dispose();
    localStorage.clear();
  }
});

it("中断の件数は利用者の一通目にだけ渡す。依頼、許可、ほかの担当の報告を再送しない",async()=>{
  const {runner,lead,state,host,event}=setup();
  lead.provider="claude";
  host.setRun({...state(),interruption:{workers:2,approvals:1,awaiting:1,held:1}});
  try {
    await runner.attach();
    runner.dispatch({t:"boss",text:"確認",at:Date.now()});
    await vi.advanceTimersByTimeAsync(5);
    const first=vi.mocked(agentSend).mock.calls[0][1];
    expect(first).toContain('"workers":2');
    expect(first).toContain("未回答の許可");
    expect(state().interruption).toBeUndefined();
    event({kind:"assistant_text",text:"確認しました。[[完了]]"},lead.id);
    event({kind:"result",subtype:"success"},lead.id);
    runner.dispatch({t:"boss",text:"もう一度",at:Date.now()});
    await vi.advanceTimersByTimeAsync(5);
    expect(vi.mocked(agentSend).mock.calls[1][1]).not.toContain("未回答の許可");
  } finally { runner.dispose(); }
});

it("別の会話へ送るとき、元の履歴を変えずに1回だけ保存し、取り出した後の停止依頼は退ける", async () => {
  localStorage.clear();
  const a = setup("home"), b = setup("recipient");
  const live = new LiveConversations(vi.fn(), vi.fn());
  try {
    expect(saveOffices([a.office,b.office])).toBe(true);
    loadRun(a.office);
    expect(live.start(b.office,null,"確認用の依頼",[],a.host,()=>b.runner)).toBe(true);
    live.check([a.office,b.office]);
    await vi.advanceTimersByTimeAsync(1);
    const pending = live.observe(b.office)!;
    expect(pending.run.busy).toBe(true);
    expect(live.start(b.office,null,"重複",[],a.host,()=>b.runner)).toBe(false);
    expect(savedConversation(a.office)).toBeNull();
    expect(savedConversation(b.office)).toContain("確認用の依頼");
    await vi.advanceTimersByTimeAsync(5);
    expect(agentSend).toHaveBeenCalledTimes(1);
    expect(live.take(b.office,b.host)?.runner).toBe(b.runner);
    expect(pending.interrupt()).toBe(false);
    expect(agentStop).not.toHaveBeenCalled();
  } finally {
    live.close(); a.runner.dispose(); b.runner.dispose(); localStorage.clear();
  }
});

it("停止を確認中に次の依頼が始まったら、古い確認では止めない。受信中の文字が増えただけなら止める", async () => {
  localStorage.clear();
  const a = setup("still-running");
  const live = new LiveConversations(vi.fn(), vi.fn());
  try {
    expect(saveOffices([a.office])).toBe(true);
    a.host.setRun(loadRun(a.office));
    await a.runner.attach();
    a.runner.dispatch({t:"boss",text:"最初",at:1});
    await vi.advanceTimersByTimeAsync(1);
    a.runner.dispatch({t:"boss",text:"その次",at:2});
    expect(saveRun(a.state())).toBe(true);
    expect(live.leave(a.office,a.state(),a.runner,a.host)).toBe(true);
    const first=live.observe(a.office)!;
    a.event({kind:"assistant_text",text:"完了しました。[[完了]]"},a.lead.id);
    a.event({kind:"result",subtype:"success"},a.lead.id);
    await vi.advanceTimersByTimeAsync(1);
    expect(agentSend).toHaveBeenCalledTimes(2);
    expect(first.interrupt()).toBe(false);
    const second=live.observe(a.office)!;
    a.event({kind:"assistant_text",text:"途中です"},a.lead.id);
    expect(second.interrupt()).toBe(true);
    expect(second.interrupt()).toBe(false);
  } finally { live.close(); a.runner.dispose(); localStorage.clear(); }
});

it("別の会話を準備中に担当の指示が変われば送らない", async () => {
  localStorage.clear();
  const a = setup("source"), b = setup("awaiting");
  const live = new LiveConversations(vi.fn(), vi.fn());
  try {
    saveOffices([a.office,b.office]);
    loadRun(a.office);
    expect(live.start(b.office,null,"依頼",[],a.host,()=>b.runner)).toBe(true);
    saveOffices([a.office,{...b.office,staff:b.office.staff.map((s)=>({...s,manual:"差し替え"}))}]);
    await vi.advanceTimersByTimeAsync(5);
    expect(agentSend).not.toHaveBeenCalled();
  } finally {
    live.close(); a.runner.dispose(); b.runner.dispose(); localStorage.clear();
  }
});

it("作業中に確認した添付は、先の依頼と後の依頼の間でこの一通にだけ付ける", async () => {
  const {runner,state,event,lead}=await withFiles();
  const send=(text:string)=>runner.dispatch({t:"boss",text,at:Date.now()});
  const finish=async()=>{
    event({kind:"assistant_text",text:"完了しました。[[完了]]"},lead.id);
    event({kind:"result",subtype:"success"},lead.id);
    await vi.advanceTimersByTimeAsync(2);
  };
  send("開始する");
  await vi.advanceTimersByTimeAsync(2);
  send("前の指示");
  expect(runner.queueAttached("この資料だけ",lead.id,attached)).toBe(true);
  expect(runner.queueAttached("重複させない",lead.id,attached)).toBe(false);
  send("次の指示");
  expect(state().waitingFiles).toMatchObject({state:"queued",count:2,before:1});
  expect(JSON.stringify([state(),localStorage])).not.toMatch(/test\.md|内容はここだけ|UE5HREFUQQ/);
  expect(agentSend).toHaveBeenCalledTimes(1);
  await finish();
  expect(agentSend).toHaveBeenCalledTimes(2);
  expect(agentSend).toHaveBeenLastCalledWith(expect.any(String),expect.stringContaining("前の指示"));
  expect(vi.mocked(agentSend).mock.calls[1][1]).not.toContain("次の指示");
  expect(state().waitingFiles?.before).toBe(0);
  await finish();
  expect(agentSend).toHaveBeenCalledTimes(3);
  expect(agentSend).toHaveBeenLastCalledWith(expect.any(String),expect.stringContaining("内容はここだけ"),[],
    [{mime:"image/png",data:"UE5HREFUQQ=="}]);
  expect(vi.mocked(agentSend).mock.calls[2][1]).not.toMatch(/前の指示|次の指示/);
  expect(state().waitingFiles).toBeUndefined();
  expect(JSON.stringify([state(),localStorage])).not.toMatch(/test\.md|内容はここだけ|UE5HREFUQQ/);
  await finish();
  expect(agentSend).toHaveBeenCalledTimes(4);
  expect(agentSend).toHaveBeenLastCalledWith(expect.any(String),expect.stringContaining("次の指示"));
  expect(JSON.stringify(vi.mocked(agentSend).mock.calls[3])).not.toMatch(/test\.md|内容はここだけ|UE5HREFUQQ/);
  runner.dispose();
});

it.each(["確認","停止","別窓","担当変更","失敗","取消","質問","宛先変更"])("%s のあと、待っていた添付は本人の選び直しなしに使わない",async(reason)=>{
  const {office,runner,state,event,lead}=await withFiles();
  runner.dispatch({t:"boss",text:"仕事",at:Date.now()});
  await vi.advanceTimersByTimeAsync(2);
  clearKeptAttachments();
  expect(runner.queueAttached("選び直す文",lead.id,attached)).toBe(true);
  expect(attachmentStates(office.id,lead.id)).toEqual(["sending"]);
  const waiting=state().waitingFiles!;
  if(reason==="確認")event({kind:"permission_request",request_id:"qa",tool_name:"Read",input:{file_path:"note.md"}},lead.id);
  if(reason==="停止")runner.dispatch({t:"stop",at:Date.now()});
  if(reason==="別窓")localStorage.setItem("unicrew.projects.run.v1."+office.id,"別の窓");
  if(reason==="担当変更")lead.manual="変更後の指示";
  if(reason==="宛先変更")saveOffices([{...office,workspace:"D:/new"}]);
  if(reason==="取消")expect(runner.cancelFiles(waiting)).toBe(true);
  if(reason==="失敗")event({kind:"error",message:"停止しました"},lead.id);
  if(reason==="質問")event({kind:"assistant_text",text:"[[質問]]期限は？[[/質問]]"},lead.id);
  else event({kind:"assistant_text",text:"報告しました。[[完了]]"},lead.id);
  event({kind:"result",subtype:"success"},lead.id);
  await vi.advanceTimersByTimeAsync(2);
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(JSON.stringify([state(),localStorage])).not.toMatch(/test\.md|内容はここだけ|UE5HREFUQQ/);
  if(reason==="取消")expect(state().waitingFiles).toBeUndefined();
  else expect(state().waitingFiles?.state).toBe("reselect");
  // 送らなかった添付は手元の控えに残す（本人が取り消したときも見せる。消すのは本人）
  expect(keptAttachment(office.id,lead.id)).toMatchObject({state:"unsent",text:"選び直す文",files:attached});
  expect(attachmentStates(office.id,lead.id)).toEqual(["unsent"]);
  runner.dispose();
});

it("通常の質問には添付して答えられる。待っている別の文や許可の返事とは混ぜない",async()=>{
  const {runner,state,event,lead}=await withFiles();
  // 仕事に番号の無い会話（並行受付オフ）：質問への答えは表示中の質問に渡り、預かった指示はそのあと
  runner.dispatch({t:"boss",text:"日取りを決めて",at:Date.now(),parallel:false});
  await vi.advanceTimersByTimeAsync(2);
  runner.dispatch({t:"boss",text:"あとの指示",at:Date.now(),parallel:false});
  event({kind:"assistant_text",text:"[[質問]]候補日は？[[/質問]]"},lead.id);
  event({kind:"result",subtype:"success"},lead.id);
  expect(state().log.some(m=>m.kind==="question"&&!m.answered)).toBe(true);
  expect(runner.sendAttached("この日程から選ぶ",lead.id,attached)).toBe(true);
  await vi.advanceTimersByTimeAsync(2);
  expect(agentSend).toHaveBeenCalledTimes(2);
  const body=vi.mocked(agentSend).mock.calls[1][1];
  expect(body).toContain("この日程から選ぶ");
  expect(body).toContain("内容はここだけ");
  expect(body).not.toContain("あとの指示");
  expect(state().pending).toHaveLength(1);
  expect(state().log.some(m=>m.kind==="question"&&!m.answered)).toBe(false);
  event({kind:"permission_request",request_id:"ask2",tool_name:"Edit",input:{}},lead.id);
  expect(runner.sendAttached("許可しない",lead.id,attached)).toBe(false);
  expect(runner.queueAttached("許可しない",lead.id,attached)).toBe(false);
  runner.dispatch({t:"permission", askId:state().permissions[0].id, allow:false, at:Date.now()});
  expect(state().staff[lead.id].denied).toBe(true);
  expect(runner.queueAttached("許可を断った直後",lead.id,attached)).toBe(false);
  runner.dispose();
});

for (const provider of ["claude","codex"] as const) {
  it(provider + " は断った操作だけに代案を返す。許可への変更・別の依頼への再送なし", async () => {
    const { runner, lead, office, event, state } = setup();
    lead.provider = provider;
    office.autoLevel = "ask";
    await runner.attach();
    runner.dispatch({t:"boss",text:"最初",at:Date.now()});
    await vi.advanceTimersByTimeAsync(1);
    const wire = vi.mocked(agentSend).mock.calls[0][0];
    if (provider==="codex") event({kind:"steer_ready",turn:"one"},lead.id);
    const request = provider + ".r";
    event({kind:"permission_request",tool_name:"Bash",request_id:request,input:{}},lead.id);
    const id=state().permissions[0].id;
    const answer={ t:"permission" as const, askId:id,allow:false,at:Date.now(),note:"代わりに説明" };
    runner.dispatch({...answer,allow:true});
    runner.dispatch({...answer,note:"API_KEY=stub"});
    runner.dispatch({...answer,askId:id+"-old"});
    expect(state().permissions).toHaveLength(1);
    expect(agentPermissionResponse).not.toHaveBeenCalled();
    runner.dispatch(answer);
    runner.dispatch(answer);
    await vi.advanceTimersByTimeAsync(1);
    expect(state().permissions).toHaveLength(0);
    expect(agentPermissionResponse).toHaveBeenCalledTimes(1);
    expect(agentPermissionResponse).toHaveBeenCalledWith(wire,request,provider==="claude"?"deny_with_note:代わりに説明":"deny");
    if (provider==="codex") {
      expect(steerAgent).toHaveBeenCalledWith(wire,"one","【利用者から】\n代わりに説明");
      expect(steerAgent).toHaveBeenCalledTimes(1);
    } else expect(steerAgent).not.toHaveBeenCalled();
    expect(agentSend).toHaveBeenCalledTimes(1);
    expect(state().log.at(-1)).toMatchObject({steering:"sent",staffId:lead.id});
    runner.dispose();
  });
}
it("Codex の拒否中に終了した指示は次の依頼へ送らない", async () => {
  const {runner,lead,office,event,state}=setup();
  lead.provider="codex";
  office.autoLevel="ask";
  await runner.attach();
  runner.dispatch({t:"boss",text:"最初",at:Date.now()});
  await vi.advanceTimersByTimeAsync(1);
  event({kind:"steer_ready",turn:"one"},lead.id);
  event({kind:"permission_request",tool_name:"Bash",request_id:"codex.test",input:{}},lead.id);
  let settle!:()=>void;
  vi.mocked(agentPermissionResponse).mockImplementationOnce(()=>new Promise<void>(resolve=>{settle=resolve;}));
  runner.dispatch({t:"permission",askId:state().permissions[0].id,allow:false,note:"代わりに説明",at:Date.now()});
  runner.dispatch({t:"stop",at:Date.now()});
  settle();
  await vi.advanceTimersByTimeAsync(1);
  expect(steerAgent).not.toHaveBeenCalled();
  expect(state().log.find(m=>m.text==="代わりに説明")?.steering).toBe("unknown");
  runner.dispose();
});
