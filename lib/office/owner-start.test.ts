/**
 * 本人の端末から送った一通で、PC の画面で開いていない会話を動かす。
 * 受け付け方は画面の入力欄と同じ。受け付けたことを保存できてから AI を動かし、受け付けなければ何も変えない。
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentSend, agentStart, listenAgentEvents } from "../tauri";
import type { AppSettings } from "../types";
import { agentAddress, agentSessionKey } from "./agents";
import { emptyRun, leadOf, reconcileRun, step } from "./engine";
import { LiveConversations } from "./live-conversations";
import { approvalId, askedId, type OwnerInput } from "./owner-ready";
import { OfficeRunner, type RunnerHost } from "./runner";
import { __resetStoreForTest, loadRun, PROJECT_RUN, savedConversation, saveOffices } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office, OfficeAgentEvent, OfficeInput, OfficeRun } from "./types";

vi.mock("../tauri", () => ({ answerConversationTool: vi.fn(async () => {}), agentMcpNames: vi.fn(async () => ({ entries: {}, partial: false })), isTauri: () => true, agentModelCatalog: vi.fn(), currentBranch: vi.fn(async () => "main"), checkWorktree: vi.fn(async () => {}), listenAgentEvents: vi.fn(async () => () => {}), agentStart: vi.fn(), getApiKeyState: vi.fn(async () => "device"), agentSend: vi.fn(async () => {}), steerAgent: vi.fn(async () => {}), agentStop: vi.fn(async () => {}), forceAgentStop: vi.fn(async () => {}), agentPermissionResponse: vi.fn(async () => {}) }));
vi.mock("../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));

const SETTINGS = "unicrew.settings.v2", LEGACY = "unicrew.office.run.v1.";
let close: (() => void) | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  __resetStoreForTest();
  localStorage.setItem(SETTINGS, JSON.stringify({ authMode: "subscription" }));
});
afterEach(() => { close?.(); close = undefined; vi.useRealTimers(); vi.clearAllMocks(); localStorage.clear(); });

/** PC の画面には open を開いたまま、closed に端末から一通送る。 */
function setup(make?: (office: Office) => OfficeRun, patch: Partial<Office> = {}) {
  const base = { template: OFFICE_TEMPLATES[0], workspace: "D:/work", now: 1 };
  const open: Office = { ...buildOffice({ ...base, name: "画面の会話" }), id: "open" };
  const closed: Office = { ...buildOffice({ ...base, name: "閉じた会話" }), id: "closed", ...patch };
  expect(saveOffices([open, closed])).toBe(true);
  let shown = loadRun(open);
  const before = shown;
  if (make) localStorage.setItem(PROJECT_RUN + closed.id, JSON.stringify(make(closed)));
  const host: RunnerHost = { getRun: () => shown, setRun: (run) => { shown = run; }, getOffice: () => open, getLocale: () => "ja",
    getSettings: () => ({ authMode: "subscription", autoPreview: false }) as AppSettings };
  const live = new LiveConversations(vi.fn(), vi.fn());
  close = () => live.close();
  const send = (input: OwnerInput, expected = savedConversation(closed) ?? null) =>
    live.startForOwner(closed, expected, input, host, () => new OfficeRunner(host));
  const saved = () => JSON.parse(localStorage.getItem(PROJECT_RUN + closed.id)!) as OfficeRun;
  const lead = leadOf(closed)!;
  const emit = (event: Record<string, unknown>) => {
    const { sessionId } = vi.mocked(agentStart).mock.calls.at(-1)![0];
    for (const [receive] of vi.mocked(listenAgentEvents).mock.calls) receive({ session_id: sessionId, ...event } as never);
  };
  return { open, closed, lead, live, host, send, saved, emit, untouched: () => shown === before };
}
const tick = () => vi.advanceTimersByTimeAsync(5);
const sentText = (at = 0) => String(vi.mocked(agentSend).mock.calls.at(at)?.[1]);
const say = (text: string, askId?: string): OwnerInput => ({ t: "boss", text, ...(askId ? { askId } : {}), at: 50 });
/** 本人の依頼に、取りまとめ役が text で返したところまでの記録。working なら、担当1人がまだ動いている。 */
function play(text: string, working = false) {
  return (office: Office): OfficeRun => {
    let run = emptyRun(office), at = 10;
    const lead = leadOf(office)!, member = office.staff.find((staff) => !staff.lead)!;
    const go = (input: OfficeInput) => { run = step(run, office, input, "ja").run; };
    const reply = (ev: OfficeAgentEvent) => go({ t: "agent", staffId: lead.id, ev, at: at++ });
    go({ t: "boss", text: "作って", at: at++, parallel: true });
    go({ t: "started", staffId: lead.id, sessionKey: agentSessionKey(office, lead) });
    reply({ kind: "cli_session_id", cli_session_id: "s-1" });
    if (working) {
      reply({ kind: "assistant_text", text: "担当に頼みます。" });
      go({ t: "delegate", address: agentAddress(member), text: "調べて", at: at++ });
      expect(run.staff[member.id].status).toBe("working");
    }
    reply({ kind: "assistant_text", text });
    reply({ kind: "result", subtype: "success" });
    return run;
  };
}
const QUESTION = "[[質問]]見出しをどうしますか？[[/質問]]", APPROVAL = "[[確認:この案で進めます]]\n1. 見出し\n[[/確認]]";

it("止まっている会話に渡す。保存してから AI を動かし、PC の画面の会話には触れない", async () => {
  const { send, saved, live, closed, untouched } = setup();
  expect(send(say("続きを進めて"))).toBe(true);
  // AI を起動する前に、受け取ったことが残っている
  expect(agentStart).not.toHaveBeenCalled();
  expect(saved().log.at(-1)).toMatchObject({ kind: "boss", text: "続きを進めて" });
  await tick();
  expect(agentStart).toHaveBeenCalledTimes(1);
  expect(sentText()).toContain("続きを進めて");
  expect(live.has(closed.id)).toBe(true);
  expect(untouched()).toBe(true);
});

it("質問が出たまま開き直した会話でも、答えはその質問をした仕事の続きになる", async () => {
  const { send, saved, closed } = setup(play(QUESTION));
  const id = askedId(closed, saved())!;
  expect(id).toBeTruthy();
  expect(send(say("短くして", id))).toBe(true);
  await tick();
  expect(saved().log.find((line) => line.id === id)).toMatchObject({ answered: true });
  expect(saved().log.map((line) => line.text)).toContain("短くして");
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(sentText()).toContain("短くして");
  expect(sentText()).toContain("仕事「作って」への利用者の答え");
  // 渡さずに「止めた指示」へ回していない
  expect(saved().pausedRequests ?? []).toEqual([]);
  // 前に話していた AI の会話を続ける
  expect(vi.mocked(agentStart).mock.calls[0][0]).toMatchObject({ resumeCliSessionId: "s-1" });
});

it("担当が動いている途中で止まった会話では、何への答えかを添えて続きを頼む", async () => {
  const { send, saved, closed } = setup(play(QUESTION, true));
  const run = saved();
  // 担当がまだ動いている記録は、別の窓が動かしている途中かもしれない
  expect(send(say("短くして", askedId(closed, run)!))).toBe(false);
  localStorage.setItem(PROJECT_RUN + closed.id, JSON.stringify(reconcileRun(run, closed, { afterRestart: true, locale: "ja" })));
  const id = askedId(closed, saved())!;
  expect(id).toBeTruthy();
  expect(send(say("短くして", id))).toBe(true);
  await tick();
  expect(sentText()).toContain("「見出しをどうしますか？」への答えです。\n短くして");
  expect(askedId(closed, saved())).toBeUndefined();
  expect(saved().pausedRequests ?? []).toEqual([]);
});

it.each([true, false])("確認への返事を渡す（OK %s）", async (ok) => {
  const { send, saved, closed } = setup(play(APPROVAL));
  const id = approvalId(saved())!;
  expect(id).toBeTruthy();
  // 確認が出ている間は、ふつうの文を入れない（返事として読まれてしまう）
  expect(send(say("別の話"))).toBe(false);
  expect(send({ t: "approve", approvalId: "other", ok, comment: "", at: 50 })).toBe(false);
  expect(send({ t: "approve", approvalId: id, ok, comment: ok ? "" : "見出しを短く", at: 50 })).toBe(true);
  await tick();
  expect(approvalId(saved())).toBeUndefined();
  expect(agentSend).toHaveBeenCalledTimes(1);
  expect(sentText()).toContain(ok ? "「この案で進めます」は OK です" : "見出しを短く");
  expect(closed.id).toBe(saved().officeId);
});

it("途中で止まった会話では、止まったことを AI にも伝える", async () => {
  const { send, saved } = setup((office) => {
    const run = emptyRun(office);
    return { ...run, interruption: { workers: 1, approvals: 0, awaiting: 0, held: 0 },
      log: [{ id: "b-1", kind: "boss", staffId: null, text: "作って", at: 1 }] } as unknown as OfficeRun;
  });
  expect(send(say("続けて"))).toBe(true);
  await tick();
  const text = sentText();
  expect(text).toContain("続けて");
  expect(text.length).toBeGreaterThan("続けて".length + 60);
  expect(saved().log.at(-1)).toMatchObject({ text: "続けて" });
});

it("前の版で保存した会話も続けられる。前の記録は書き換えない", async () => {
  const { send, saved, closed } = setup(undefined, { legacy: true });
  const old = { ...emptyRun(closed), log: [{ id: "b-1", kind: "boss", staffId: null, text: "前の依頼", at: 1 }] };
  localStorage.setItem(LEGACY + closed.id, JSON.stringify(old));
  const raw = savedConversation(closed);
  expect(raw).toContain("前の依頼");
  expect(send(say("続けて"))).toBe(true);
  await tick();
  expect(saved().log.map((line) => line.text)).toEqual(expect.arrayContaining(["前の依頼", "続けて"]));
  expect(localStorage.getItem(LEGACY + closed.id)).toBe(JSON.stringify(old));
});

it("別の窓で動いている・読んだあとに変わった・答える質問が無い一通は、何も変えずに断る", async () => {
  const busy = setup((office) => {
    const run = emptyRun(office), lead = leadOf(office)!;
    return { ...run, busy: true, staff: { ...run.staff, [lead.id]: { ...run.staff[lead.id], status: "working", started: true } } };
  });
  const raw = localStorage.getItem(PROJECT_RUN + "closed");
  expect(busy.send(say("続けて"))).toBe(false);
  expect(localStorage.getItem(PROJECT_RUN + "closed")).toBe(raw);
  close?.();
  const asked = setup(play(QUESTION)), old = localStorage.getItem(PROJECT_RUN + "closed"), id = askedId(asked.closed, asked.saved())!;
  expect(asked.send(say("短くして"))).toBe(false);
  expect(asked.send(say("短くして", "q-0"))).toBe(false);
  expect(asked.send(say("短くして", id), "古い記録")).toBe(false);
  expect(asked.send({ t: "approve", approvalId: "a-1", ok: true, comment: "", at: 50 })).toBe(false);
  expect(asked.send(say("/compact", id))).toBe(false);
  expect(asked.send(say("短く\u200bして", id))).toBe(false);
  expect(localStorage.getItem(PROJECT_RUN + "closed")).toBe(old);
  await tick();
  expect(agentStart).not.toHaveBeenCalled();
});

it("保存できない・支払い方法が違うときは、AI に渡さず断る", async () => {
  const { send, live, closed, saved } = setup(play(QUESTION)), id = askedId(closed, saved())!;
  const raw = localStorage.getItem(PROJECT_RUN + closed.id), original = Storage.prototype.setItem;
  const fail = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === PROJECT_RUN + closed.id) throw new Error("容量不足");
    original.call(this, key, value);
  });
  try { expect(send(say("短くして", id))).toBe(false); } finally { fail.mockRestore(); }
  localStorage.setItem(SETTINGS, JSON.stringify({ authMode: "apikey" }));
  expect(send(say("短くして", id))).toBe(false);
  await tick();
  expect(localStorage.getItem(PROJECT_RUN + closed.id)).toBe(raw);
  expect(live.has(closed.id)).toBe(false);
  expect(agentStart).not.toHaveBeenCalled();
  expect(agentSend).not.toHaveBeenCalled();
});

it("裏で動いている会話の質問にも答えられる。古い表示からの答えは受け付けない", async () => {
  const { send, live, closed, saved, emit } = setup();
  expect(send(say("作って"))).toBe(true);
  await tick();
  const stale = live.deskChat(closed)!;
  emit({ kind: "assistant_text", text: QUESTION });
  emit({ kind: "result", subtype: "success" });
  await tick();
  const chat = live.deskChat(closed)!, id = askedId(closed, chat.run)!;
  expect(id).toBeTruthy();
  expect(stale.ready()).toBe(false);
  expect(stale.dispatch({ t: "boss", text: "古い表示からの指示", at: 60 })).toBe(false);
  expect(stale.answer("古い答え", id)).toBe(false);
  expect(chat.answer("短くして", id)).toBe(true);
  // 渡したことを保存してから AI に送る
  expect(saved().log.at(-1)).toMatchObject({ kind: "boss", text: "短くして" });
  await tick();
  expect(saved().log.filter((line) => line.kind === "boss").map((line) => line.text)).toEqual(["作って", "短くして"]);
  expect(sentText(-1)).toContain("短くして");
});
