import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StaffThread } from "@/components/office/CrewChat";
import { BossDesk, useDeskEdits } from "@/components/office/OfficePanels";
import { emptyRun } from "@/lib/office/engine";
import { officeMessages } from "@/lib/office/i18n";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { officeTheme } from "@/lib/office/themes";
import type { BossMessage, Office, OfficeRun } from "@/lib/office/types";
import { loadSettings } from "@/lib/storage";

vi.mock("@/lib/tauri", async (original) => ({ ...await original<typeof import("@/lib/tauri")>(),
  isTauri: () => true, referenceNames: async () => ({ entries: [], truncated: false }), agentModelCatalog: async () => null }));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: () => null }));

const make = (name: string, now: number) => {
  const base = buildOffice({ template: OFFICE_TEMPLATES[0], name, workspace: "D:/sample", now });
  return { ...base, staff: base.staff.map((s) => ({ ...s, provider: "claude" as const })) };
};
const first = make("一つ目", 1);
const second = make("二つ目", 2);
const noop = () => {};
const onSend = vi.fn((_text: string) => true);

function withPrompts(office: Office, ...texts: string[]): OfficeRun {
  const member = office.staff.find((s) => !s.lead)!;
  return { ...emptyRun(office),
    log: texts.map((text, i) => ({ id: "m" + i, kind: "boss", staffId: null, text, at: i, instruction: true }) as BossMessage),
    threads: { [member.id]: texts.map((text, i) => ({ id: "t" + i, role: "direct" as const, text, at: i })) } };
}
function Desk({ office = first, run, staff }: { office?: Office; run: OfficeRun; staff?: boolean }) {
  const [text, setText] = useState("");
  const member = office.staff.find((s) => !s.lead)!;
  const edits = useDeskEdits(office.id, run.approval);
  return staff ? <StaffThread office={office} run={run} staff={member} draft={text} setDraft={setText} settings={loadSettings()}
    picked={null} setPicked={noop} onOrganize={noop} onEdit={noop} onBackToLead={noop} onDirect={onSend} />
    : <BossDesk edits={edits} office={office} run={run} theme={officeTheme(office.theme)} text={text}
      setText={setText} settings={loadSettings()} picked={null} setPicked={noop} onSend={onSend}
      canSteer={false} onSteer={() => false} onRevise={noop} onApprove={noop} onPermission={noop}
      onStop={noop} onOpenFile={noop} onPickWorkspace={noop} />;
}

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const draw = (element: React.ReactNode) => act(async () => root.render(element));
const box = () => host.querySelector<HTMLTextAreaElement>("[data-chat-composer] > textarea")!;
/** キーを押す。画面が受け取ったら true（カーソルの普通の移動は起きない）。 */
async function press(key: string, more: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true, ...more });
  await act(async () => { box().dispatchEvent(event); });
  return event.defaultPrevented;
}
const type = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), text);
  box().dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  localStorage.clear();
  onSend.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it.each([["主会話", false], ["担当", true]])("%sの空の欄で ↑↓ を押すと前の依頼をたどり、自動では送らない", async (_, staff) => {
  await draw(<Desk staff={staff} run={withPrompts(first, "一", "二行の\n依頼")} />);
  Object.defineProperty(box(), "scrollHeight", { value: 90 });
  expect(await press("ArrowDown")).toBe(false);
  expect(await press("ArrowUp")).toBe(true);
  expect(box().scrollTop).toBe(90);
  expect(box().value).toBe("二行の\n依頼");
  expect(box().selectionStart).toBe(6);
  // 文の先頭に着くまでは行の移動に任せ、着いてから前の依頼へ進む
  expect(await press("ArrowUp")).toBe(false);
  expect(box().value).toBe("二行の\n依頼");
  box().setSelectionRange(2, 2);
  expect(await press("ArrowUp")).toBe(false);
  box().setSelectionRange(0, 0);
  expect(await press("ArrowDown")).toBe(false);
  await press("ArrowUp");
  expect(box().value).toBe("一");
  // いちばん古い所では、文もカーソルも変えない
  expect(await press("ArrowUp")).toBe(true);
  expect(box().value).toBe("一");
  await press("ArrowDown");
  expect(box().value).toBe("二行の\n依頼");
  await press("ArrowDown");
  expect(box().value).toBe("");
  expect(await press("ArrowDown")).toBe(false);
  expect(onSend).not.toHaveBeenCalled();
});

it("書きかけ・変えた文・文の途中のカーソルでは、普通の行の移動に任せる", async () => {
  await draw(<Desk run={withPrompts(first, "一", "一行目\n二行目")} />);
  await type("書きかけ\n続き");
  expect(await press("ArrowUp")).toBe(false);
  expect(box().value).toBe("書きかけ\n続き");
  await type("");
  await press("ArrowUp");
  box().setSelectionRange(5, 5);
  expect(await press("ArrowUp")).toBe(false);
  expect(await press("ArrowDown")).toBe(false);
  box().setSelectionRange(0, 7);
  expect(await press("ArrowUp")).toBe(false);
  await type("一行目\n二行目。");
  expect(await press("ArrowUp")).toBe(false);
  // 打ち直して同じ文に戻っても、呼び戻した文とは扱わない
  await type("一行目\n二行目");
  expect(await press("ArrowUp")).toBe(false);
  expect(box().value).toBe("一行目\n二行目");
});

it("呼び戻した1行の文の途中では、奪わない", async () => {
  await draw(<Desk run={withPrompts(first, "一", "折り返すくらい長い文")} />);
  await press("ArrowUp");
  box().setSelectionRange(3, 3);
  expect(await press("ArrowUp")).toBe(false);
  expect(box().value).toBe("折り返すくらい長い文");
});

it("変換中・修飾キーと一緒・候補が出ている間は動かない", async () => {
  await draw(<Desk run={withPrompts(first, "一")} />);
  for (const more of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
    expect(await press("ArrowUp", more), JSON.stringify(more)).toBe(false);
    expect(box().value).toBe("");
  }
  await type("/");
  expect(host.querySelectorAll('[role="option"]').length).toBeGreaterThan(0);
  expect(await press("ArrowUp")).toBe(true);
  expect(box().value).toBe("/");
});

it("送った後と会話を移った後は、またいちばん新しい依頼から始まる", async () => {
  const run = withPrompts(first, "一", "二", "三");
  await draw(<Desk key="a" run={run} />);
  await press("ArrowUp");
  await press("ArrowUp");
  expect(box().value).toBe("二");
  await press("Enter");
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onSend.mock.calls[0][0]).toBe("二");
  expect(box().value).toBe("");
  await press("ArrowUp");
  expect(box().value).toBe("三");
  await draw(<Desk key="b" office={second} run={withPrompts(second, "別の会話")} />);
  await press("ArrowUp");
  expect(box().value).toBe("別の会話");
  await draw(<Desk key="a" run={run} />);
  await press("ArrowUp");
  expect(box().value).toBe("三");
});

it("入力のヒントに、戻し方を出す", async () => {
  await draw(<Desk run={emptyRun(first)} />);
  expect(host.querySelector("[data-input-tips]")!.textContent).toMatch(
    new RegExp([officeMessages.ja["boss.historyHint"], officeMessages.en["boss.historyHint"]].join("|")));
  expect(await press("ArrowUp")).toBe(false);
});
