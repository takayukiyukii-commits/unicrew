import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StaffThread } from "@/components/office/CrewChat";
import { BossDesk, useDeskEdits } from "@/components/office/OfficePanels";
import { emptyRun } from "@/lib/office/engine";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { officeTheme } from "@/lib/office/themes";
import { setLocale } from "@/lib/i18n";
import { loadSettings } from "@/lib/storage";
import type { OfficeRun } from "@/lib/office/types";

// 本物のデスクトップ版と同じく、window.confirm は答えを待てない物として置く。
const ask = vi.hoisted(() => ({ answer: (_: boolean) => {}, user: vi.fn() }));
vi.mock("@/lib/ask-user", () => ({ askUser: ask.user }));
vi.mock("@/lib/tauri", () => ({ isTauri: () => true, referenceNames: async () => ({ entries: [], truncated: false }) }));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: () => null }));

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "制作", workspace: "D:/sample", now: 1 });
const noop = () => {};
let box: HTMLDivElement, root: ReturnType<typeof createRoot>, put: (value: string) => void;
const calls = { send: vi.fn(() => true as const), stop: vi.fn(), record: vi.fn(async () => {}), fresh: vi.fn(async () => {}), prepare: vi.fn() };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("confirm", () => Promise.reject(new Error("使わない")));
  setLocale("ja");
  ask.user.mockReset().mockImplementation(() => new Promise<boolean>((done) => { ask.answer = done; }));
  for (const call of Object.values(calls)) call.mockClear();
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); vi.unstubAllGlobals(); });

async function show(run: OfficeRun, first: string, stopKey = true) {
  function Desk() {
    const [text, setText] = useState(first);
    put = setText;
    const edits = useDeskEdits(office.id, run.approval);
    return <BossDesk edits={edits} office={office} run={run} theme={officeTheme(office.theme)} text={text}
      setText={setText} settings={loadSettings()} picked={null} setPicked={noop} onSend={calls.send}
      canSteer={false} onSteer={() => true} onRevise={noop} onApprove={noop} onPermission={noop}
      onStop={calls.stop} stopKey={stopKey} onPrepareAi={calls.prepare} onOpenFile={noop} onPickWorkspace={noop} onSide={noop}
      rewind={{ ready: true, record: calls.record, fresh: calls.fresh, acknowledge: async () => {} } as never} />;
  }
  await act(async () => root.render(<Desk />));
}
const field = () => box.querySelector<HTMLTextAreaElement>("[data-boss-composer]")!;
const enter = () => act(async () => { field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true })); });
const reply = (yes: boolean) => act(async () => { ask.answer(yes); });
const busy = (): OfficeRun => ({ ...emptyRun(office), busy: true, log: [{ id: "b", kind: "boss", text: "作って", at: Date.now(), instruction: true } as never] });

it("動いている間に同じ依頼をもう一度送るときは、答えを待ってから送る", async () => {
  await show(busy(), "作って");
  await enter();
  expect(ask.user).toHaveBeenCalledTimes(1);
  expect(calls.send).not.toHaveBeenCalled();
  await reply(false);
  expect(calls.send).not.toHaveBeenCalled();
  expect(field().value).toBe("作って");
  await enter();
  await reply(true);
  expect(calls.send).toHaveBeenCalledTimes(1);
  expect(field().value).toBe("");
});
it("答えを待つ間に文が変わったら、前の答えでは送らない", async () => {
  await show(busy(), "作って");
  await enter();
  await act(async () => put("別の文"));
  await reply(true);
  expect(calls.send).not.toHaveBeenCalled();
  expect(field().value).toBe("別の文");
});
it("止めるボタンは、確かめる役の所へ1回だけ渡す", async () => {
  await show(busy(), "");
  const stop = box.querySelector<HTMLButtonElement>(".crew-send[aria-keyshortcuts=Escape]")!;
  await act(async () => stop.click());
  expect(calls.stop).toHaveBeenCalledTimes(1);
});
it("Esc で止められない間は、止めるボタンに Esc と案内しない", async () => {
  await show(busy(), "", false);
  expect(box.querySelector("[data-stop]")!.hasAttribute("aria-keyshortcuts")).toBe(false);
});
it("動いている間に書きかけがあっても、止めるは消えず、送るも横に並ぶ", async () => {
  await show(busy(), "次の指示");
  const stop = box.querySelector<HTMLButtonElement>("[data-stop]")!;
  const send = box.querySelector<HTMLButtonElement>(".crew-send")!;
  expect(send.getAttribute("aria-label")).toBe("送る");
  await act(async () => stop.click());
  expect([calls.stop.mock.calls.length, calls.send.mock.calls.length]).toEqual([1, 0]);
  await act(async () => send.click());
  expect(calls.send).toHaveBeenCalledTimes(1);
});
it("担当に直接頼んだ会話でも、書きかけがあっても止められる", async () => {
  await act(async () => root.render(<StaffThread office={office} run={busy()} staff={office.staff[0]} draft="次の指示" setDraft={noop} onStop={calls.stop}
    onEdit={noop} onBackToLead={noop} onOrganize={noop} settings={loadSettings()} picked={null} setPicked={noop} onDirect={() => true} />));
  await act(async () => box.querySelector<HTMLButtonElement>("[data-stop]")!.click());
  expect(calls.stop).toHaveBeenCalledTimes(1);
  expect(box.querySelector(".crew-send")).not.toBeNull();
});
it("許可を待っている間も、許可の札から仕事を止められる", async () => {
  await show({ ...emptyRun(office), permissions: [{ id: "p", staffId: office.staff[0].id, text: "消していいですか" }] } as OfficeRun, "");
  await act(async () => box.querySelector<HTMLButtonElement>("[data-decision=permission] [data-stop-job]")!.click());
  expect(calls.stop).toHaveBeenCalledTimes(1);
});

const failed = (failure?: string, after: object[] = []): OfficeRun => ({ ...emptyRun(office), log: [
  { id: "b", kind: "boss", text: "作って", at: 1, instruction: true, staffId: null },
  { id: "f", kind: "system", text: "止まりました", at: 2, staffId: null, ...(failure ? { failure } : {}) }, ...after,
] } as OfficeRun);
const row = () => box.querySelector("[data-failure]");
const labels = () => [...row()!.querySelectorAll("button")].map((b) => b.textContent);

it.each(["login", "missing"])("AI の準備が要る失敗（%s）は、設定へ行くボタンを出し、送り直すだけでは直らないと伝える", async (kind) => {
  await show(failed(kind), "");
  expect(labels()).toEqual(["AI の設定を開く"]);
  expect(row()!.textContent).toContain("準備してから送り直してください");
  await act(async () => row()!.querySelector("button")!.click());
  expect(calls.prepare).toHaveBeenCalledWith(office.staff[0].provider);
});
it.each([["network", []], ["limit", ["モデルを選び直す"]], ["model", ["モデルを選び直す"]]])("%s の失敗は、同じ指示を入力欄に戻せる。送るのは本人", async (kind, more) => {
  await show(failed(kind), "");
  expect(labels()).toEqual([...more, "同じ指示を入力欄に戻す"]);
  await act(async () => [...row()!.querySelectorAll("button")].at(-1)!.click());
  expect(field().value).toBe("作って");
  expect(calls.send).not.toHaveBeenCalled();
});
it("種類の分からない失敗と、その後にやり取りが進んだ失敗には、ボタンを出さない", async () => {
  await show(failed(), "");
  expect(row()).toBeNull();
  await show(failed("login", [{ id: "n", kind: "boss", text: "続けて", at: 3, instruction: true, staffId: null }]), "");
  expect(row()).toBeNull();
});
it("ファイルを記録してから送るときと、つなぎ直すときも、「はい」の後にだけ動く", async () => {
  await show(emptyRun(office), "作って");
  const camera = box.querySelector(".lucide-camera")!.closest("button")!;
  await act(async () => camera.click());
  expect(calls.record).not.toHaveBeenCalled();
  await reply(false);
  expect(calls.record).not.toHaveBeenCalled();
  await act(async () => camera.click());
  await reply(true);
  expect(calls.record).toHaveBeenCalledTimes(1);
});
it("添付つきの指示が止まったときは、前の指示を戻すボタンを出さない。順番待ちだった指示は、その本文を戻す", async () => {
  const then = (ask: object) => ({ ...failed(), log: [...failed().log.slice(0, 1), { id: "d", kind: "lead", text: "できました", at: 2, staffId: office.staff[0].id },
    { id: "b2", kind: "boss", text: "次の指示", at: 3, instruction: false, staffId: null, ...ask },
    { id: "f2", kind: "system", text: "止まりました", at: 4, staffId: null, failure: "network" }] }) as OfficeRun;
  await show(then({ manualAttachment: true }), "");
  expect(row()).toBeNull();
  await show(then({}), "");
  await act(async () => row()!.querySelector("button")!.click());
  expect(field().value).toBe("次の指示");
});

it("途中で止めた返事は、名前の横の印で分かる。そこから会話は分けられない。担当の会話にも同じ印が出る", async () => {
  const [lead, member] = office.staff;
  const line = { id: "x", staffId: lead.id, text: "途中の文", at: 2 };
  const run = (stopped?: true): OfficeRun => ({ ...emptyRun(office), log: [{ ...line, kind: "lead", stopped }],
    threads: { [member.id]: [{ ...line, role: "out", stopped }] } });
  const mark = () => box.querySelector("[data-stopped]")?.textContent;
  await show(run(), "");
  expect(mark()).toBeUndefined();
  const buttons = box.querySelectorAll("[data-timeline-row=x] button").length;
  await show(run(true), "");
  expect(mark()).toBe("途中で止めました");
  expect(box.querySelector("[data-timeline-row=x]")!.textContent).toContain("途中の文");
  expect(box.querySelectorAll("[data-timeline-row=x] button")).toHaveLength(buttons - 1);
  await act(async () => root.render(<StaffThread office={office} run={run(true)} staff={member} draft="" setDraft={noop}
    onEdit={noop} onBackToLead={noop} onOrganize={noop} settings={loadSettings()} picked={null} setPicked={noop} onDirect={() => true} />));
  expect(mark()).toBe("途中で止めました");
});
