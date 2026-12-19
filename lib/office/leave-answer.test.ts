/**
 * OpenCode の「PC の外へ送ってよいか」に答えている途中で AI が終わったとき、1回の切断を2件の失敗にしない。
 * AI が終わった知らせと、答えを届けられなかった知らせは、同じ切断から別々に届く。
 * 先に届いた知らせで、その接続の宛先を外す（失敗の知らせは advance、届けられなかった答えは答えの後始末）。
 * あとから届いたほうは、宛先がもう違うので受け取らない。この動きを、実物のエンジンと実行役で確かめる。
 */
import { beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  sent: [] as { sid: string; text: string }[],
  answers: [] as { resolve: () => void; reject: (error: Error) => void }[],
  receive: null as null | ((event: unknown) => void),
}));

vi.mock("../tauri", () => ({
  isTauri: () => true,
  getApiKeyState: async () => null,
  agentMcpNames: async () => ({ entries: {}, partial: false }),
  agentModelCatalog: async () => ({}),
  answerConversationTool: async () => {},
  checkWorktree: async () => {},
  currentBranch: async () => "main",
  forceAgentStop: async () => {},
  listenAgentEvents: async (receive: (event: unknown) => void) => {
    calls.receive = receive;
    return () => {};
  },
  agentPermissionResponse: () => new Promise<void>((resolve, reject) => { calls.answers.push({ resolve, reject }); }),
  agentStop: async () => {},
  agentStart: async () => {},
  agentSend: async (sid: string, text: string) => {
    calls.sent.push({ sid, text });
  },
}));
vi.mock("../attention", () => ({
  listenAttentionActions: async () => () => {},
  reportWorkDone: async () => {},
}));
vi.mock("../preview-window", () => ({ openPreviewSession: async () => {} }));

import { emptyRun } from "./engine";
import { OfficeRunner } from "./runner";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office, OfficeInput, OfficeRun } from "./types";

beforeEach(() => {
  calls.sent = [];
  calls.answers = [];
  calls.receive = null;
});

/** 取りまとめ役の OpenCode が「外へ送ってよいか」を聞き、利用者が許した答えを届けている途中まで進める。 */
async function asking() {
  const built = buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験の会社", workspace: "D:/work", now: 1000 });
  const office: Office = { ...built, autoLevel: "ask", staff: built.staff.map((x) => (x.lead ? { ...x, provider: "opencode" } : x)) as Office["staff"] };
  let run: OfficeRun = emptyRun(office);
  const runner = new OfficeRunner({
    getOffice: () => office,
    getRun: () => run,
    setRun: (next) => { run = next; },
    getSettings: () => ({ authMode: "subscription", notifyOnDone: false, autoPreview: false }) as never,
    getLocale: () => "ja",
  });
  const seen: OfficeInput[] = [];
  const dispatch = runner.dispatch.bind(runner);
  runner.dispatch = (input: OfficeInput) => { seen.push(input); return dispatch(input); };
  const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
  await runner.attach();
  runner.dispatch({ t: "boss", text: "見本を表にして", at: 10 });
  await flush();
  const wire = calls.sent.at(-1)!.sid;
  calls.receive!({ kind: "permission_request", session_id: wire, request_id: "send-outside-perm-0", tool_name: "OPENCODE_ONLINE", input: {} });
  await flush();
  expect(run.permissions).toHaveLength(1);
  runner.dispatch({ t: "permission", askId: run.permissions[0].id, allow: true, at: 30 });
  await flush();
  expect(calls.answers).toHaveLength(1);
  const failures = () => seen.filter((input) => input.t === "agent" && input.ev.kind === "error");
  return { wire, flush, failures, get run() { return run; } };
}

it("AI が終わった知らせのあとに「答えを届けられなかった」が届いても、失敗は1件だけ", async () => {
  const s = await asking();
  calls.receive!({ kind: "error", session_id: s.wire, message: "opencode ACP error (-32603)" });
  await s.flush();
  calls.answers[0].reject(new Error("答えを AI に届けられませんでした。"));
  await s.flush();
  expect(s.failures()).toHaveLength(1);
  expect(s.run.permissions).toHaveLength(0);
});

it("「答えを届けられなかった」が先に届いたときも、失敗は1件だけ（あとから届いた AI の知らせは受け取らない）", async () => {
  const s = await asking();
  calls.answers[0].reject(new Error("答えを AI に届けられませんでした。"));
  await s.flush();
  calls.receive!({ kind: "error", session_id: s.wire, message: "opencode ACP error (-32603)" });
  await s.flush();
  expect(s.failures()).toHaveLength(1);
});

it("AI が終わっていなければ、届けられなかった答えを失敗として知らせる", async () => {
  const s = await asking();
  calls.answers[0].reject(new Error("答えを AI に届けられませんでした。"));
  await s.flush();
  expect(s.failures()).toHaveLength(1);
});
