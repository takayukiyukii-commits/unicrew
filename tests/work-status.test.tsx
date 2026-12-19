import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StaffThread } from "@/components/office/CrewChat";
import { BossDesk, useDeskEdits } from "@/components/office/OfficePanels";
import { agentAddress } from "@/lib/office/agents";
import { emptyRun, step } from "@/lib/office/engine";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { officeTheme } from "@/lib/office/themes";
import { setLocale, type Locale } from "@/lib/i18n";
import { loadSettings } from "@/lib/storage";
import type { OfficeAgentEvent, OfficeInput } from "@/lib/office/types";

const drawn = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/components/Markdown", () => ({ Markdown: ({ children }: { children?: string }) => { drawn.count++; return <p>{children}</p>; } }));
vi.mock("@/lib/ask-user", () => ({ askUser: vi.fn() }));
vi.mock("@/lib/tauri", () => ({ isTauri: () => true, referenceNames: async () => ({ entries: [], truncated: false }) }));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: () => null }));

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/sample", now: 1 });
const [lead, member] = office.staff;
const START = 1_700_000_000_000;
const noop = () => {};
let box: HTMLDivElement, root: ReturnType<typeof createRoot>, run = emptyRun(office), locale: Locale = "ja";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: START, toFake: ["setInterval", "clearInterval", "Date"] });
  // jsdom は「次の描画を待つ」も setInterval で動かす。入力欄へのカーソル（useComposerFocus）の分を、時計の数に入れない。
  vi.spyOn(document.defaultView!, "requestAnimationFrame").mockReturnValue(0);
  setLocale(locale = "ja");
  run = emptyRun(office);
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function Desk() {
  const edits = useDeskEdits(office.id, run.approval);
  return <BossDesk edits={edits} office={office} run={run} theme={officeTheme(office.theme)} text="" setText={noop}
    settings={loadSettings()} picked={null} setPicked={noop} onSend={() => true} canSteer={false} onSteer={() => true} onRevise={noop}
    onApprove={noop} onPermission={noop} onStop={noop} onOpenFile={noop} onPickWorkspace={noop} onSide={noop} />;
}
const draw = () => act(async () => root.render(<Desk />));
const drawMember = () => act(async () => root.render(<StaffThread office={office} run={run} staff={member} draft="" setDraft={noop}
  onEdit={noop} onBackToLead={noop} onOrganize={noop} settings={loadSettings()} picked={null} setPicked={noop} onDirect={() => true} />));
/** after 秒たってから、出来事を1つ流す。 */
function at(after: number, input: object) {
  vi.setSystemTime(START + after * 1000);
  run = step(run, office, { ...input, at: Date.now() } as OfficeInput, locale).run;
}
const agent = (after: number, ev: OfficeAgentEvent, staffId = lead.id) => at(after, { t: "agent", staffId, ev });
const tool = (after: number, id: string, name: string, input: Record<string, unknown>) =>
  agent(after, { kind: "tool_use", tool_use_id: id, tool_name: name, tool_input: input });
const todos = (...status: string[]) => ({ todos: status.map((s, i) => ({ content: "手順" + i, activeForm: "手順" + i, status: s })) });
const status = () => box.querySelector("[data-work-status]")?.textContent ?? "";
const time = () => box.querySelector("[data-work-time]")?.textContent;
const pass = (seconds: number) => act(async () => { vi.advanceTimersByTime(seconds * 1000); });

it("いまの作業と、頼んでからの時間を出す。最初の動きが届いても、時計は戻らない", async () => {
  at(0, { t: "boss", text: "直して" });
  vi.setSystemTime(START + 5000);
  await draw();
  expect(status()).toContain("考えています");
  expect(time()).toBe(" · 5秒");
  await pass(75);
  expect(time()).toBe(" · 1分20秒");
  tool(90, "a", "Read", { file_path: "D:/sample/memo.md" });
  await draw();
  expect(status()).toContain("memo.md を読んでいます");
  await pass(1);
  expect(time()).toBe(" · 1分31秒");
  tool(100, "b", "Edit", { file_path: "D:/sample/index.html" });
  await draw();
  expect(status()).toContain("index.html を直しています");
  await pass(1);
  expect(time()).toBe(" · 1分41秒");
  expect(status()).not.toContain("段取り");
  // 読み上げには、毎秒変わる時間を渡さない
  expect(box.querySelector("[data-work-time]")!.getAttribute("aria-hidden")).toBe("true");
});

it("長い無表示を知らせ、道具の結果で解除。許可待ちでは警告しない", async () => {
  at(0, { t: "boss", text: "確認" });
  await draw();
  await pass(299);
  expect(box.querySelector("[data-quiet]")).toBeNull();
  await pass(1);
  expect(status()).toContain("5分以上");
  tool(302, "a", "Read", {});
  await draw();
  expect(box.querySelector("[data-quiet]")).toBeNull();
  await pass(302);
  expect(status()).toContain("5分以上");
  agent(605, { kind: "tool_result", tool_use_id: "a", content: "ok", is_error: false });
  await draw();
  expect(box.querySelector("[data-quiet]")).toBeNull();
  agent(606, { kind: "permission_request", request_id: "p", tool_name: "Write", input: {} });
  await draw();
  await pass(301);
  expect(run.staff[lead.id].status).toBe("waiting");
  expect(box.querySelector("[data-quiet]")).toBeNull();
});

it("段取り表があるときだけ、進み具合を出す", async () => {
  at(0, { t: "boss", text: "直して" });
  tool(1, "a", "TodoWrite", todos("completed", "in_progress", "pending"));
  await draw();
  expect(status()).toContain("段取り 1/3");
  tool(2, "b", "TodoWrite", todos("completed", "completed", "in_progress"));
  await draw();
  expect(status()).toContain("段取り 2/3");
  expect(status()).not.toContain("手順");
});

it("ほかの AI の返事を待っている間は、そう伝える。時間は頼んだ時から", async () => {
  at(0, { t: "boss", text: "作って" });
  agent(3, { kind: "assistant_text", text: `[[依頼:${agentAddress(member)}]]本文[[/依頼]]` });
  agent(4, { kind: "result", subtype: "success" });
  vi.setSystemTime(START + 30_000);
  await draw();
  expect(status()).toContain("ほかの AI の返事を待っています");
  expect(time()).toBe(" · 30秒");
  // 担当の会話では、仕事を渡した時からの時間だけを足す
  await drawMember();
  expect(time()).toBe(" · 26秒");
  agent(40, { kind: "assistant_text", text: "途中" }, member.id);
  vi.setSystemTime(START + 47_000);
  await drawMember();
  await pass(1);
  expect(time()).toBe(" · 44秒");
  await pass(300);
  expect(box.querySelector("[data-quiet]")).not.toBeNull();
  await draw();
  expect(status()).toContain("5分以上");
  agent(350, { kind: "assistant_text", text: "続き" }, member.id);
  await draw();
  expect(status()).not.toContain("5分以上");
});

it("返事をした後に続けて動いたときは、前の依頼からでなく、その続きが始まった時から数える", async () => {
  const again = (id: string) => { run = { ...run, busy: true, staff: { ...run.staff, [id]: { ...run.staff[id], status: "working", turnAt: START + 60_000 } } }; };
  at(0, { t: "boss", text: "直して" });
  agent(4, { kind: "assistant_text", text: "できました" });
  agent(5, { kind: "result", subtype: "success" });
  again(lead.id);
  vi.setSystemTime(START + 65_000);
  await draw();
  expect(time()).toBe(" · 5秒");
  run = { ...emptyRun(office), threads: { [member.id]: [
    { id: "q", role: "direct", text: "直して", at: START }, { id: "a", role: "out", text: "できました", at: START + 5000 }] } };
  again(member.id);
  await drawMember();
  expect(time()).toBe(" · 5秒");
});

it.each(["result", "stop"])("終わったら（%s）時計を止めて消す。画面を閉じても残さない", async (how) => {
  at(0, { t: "boss", text: "直して" });
  await draw();
  expect(vi.getTimerCount()).toBe(1);
  if (how === "stop") at(2, { t: "stop" });
  else { agent(1, { kind: "assistant_text", text: "できました" }); agent(2, { kind: "result", subtype: "success" }); }
  await draw();
  expect(box.querySelector("[data-work-status],[data-work-time]")).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it("毎秒の更新では、会話の行を描き直さず、時間の文字だけが変わる", async () => {
  at(0, { t: "boss", text: "前の依頼" });
  agent(1, { kind: "assistant_text", text: "前の返事" });
  agent(2, { kind: "result", subtype: "success" });
  at(3, { t: "boss", text: "次の依頼" });
  await draw();
  const rows = drawn.count;
  expect(rows).toBeGreaterThan(0);
  const changed: Node[] = [];
  const watch = new MutationObserver((list) => changed.push(...list.map((m) => m.target)));
  watch.observe(box, { subtree: true, childList: true, characterData: true, attributes: true });
  await pass(10);
  watch.disconnect();
  expect(time()).toBe(" · 10秒");
  expect(drawn.count).toBe(rows);
  expect(changed.length).toBeGreaterThan(0);
  expect(changed.every((node) => node.parentElement?.closest("[data-work-time]"))).toBe(true);
});

it("英語の画面に日本語を混ぜない", async () => {
  setLocale(locale = "en");
  const japanese = /[\u3040-\u30ff\u4e00-\u9fff]/;
  at(0, { t: "boss", text: "Fix it" });
  for (const prepare of [noop, () => tool(1, "a", "Bash", { command: "npm test" }), () => tool(2, "b", "TodoWrite", todos("completed", "pending")),
    () => { agent(3, { kind: "assistant_text", text: `[[依頼:${agentAddress(member)}]]work[[/依頼]]` }); agent(4, { kind: "result", subtype: "success" }); }]) {
    prepare();
    await draw();
    expect(status()).toMatch(/ · \d+s/);
    expect(status()).not.toMatch(japanese);
  }
  expect(status()).toContain("Waiting for the other AI agents to reply");
});

it("いまの作業も時刻も分からないときは、前と同じ文だけを出す", async () => {
  run = { ...emptyRun(office), busy: true };
  await draw();
  expect(status()).toMatch(/ が作業中です$/);
  expect(vi.getTimerCount()).toBe(0);
});
