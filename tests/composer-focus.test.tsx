import React, { act } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StaffThread } from "@/components/office/CrewChat";
import { BossDesk, useDeskEdits } from "@/components/office/OfficePanels";
import { emptyRun } from "@/lib/office/engine";
import { registerNoticeWindow } from "@/lib/notice-window";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { officeTheme } from "@/lib/office/themes";
import type { Office, OfficeRun } from "@/lib/office/types";
import { loadSettings } from "@/lib/storage";

vi.mock("@/lib/tauri", async (original) => ({ ...await original<typeof import("@/lib/tauri")>(),
  isTauri: () => true, referenceNames: async () => ({ entries: [], truncated: false }), agentModelCatalog: async () => null }));
vi.mock("@/components/VoiceInputButton", () => ({ VoiceInputButton: () => null }));

const make = (name: string, now: number) => buildOffice({ template: OFFICE_TEMPLATES[0], name, workspace: "D:/sample", now });
const first = make("一つ目", 1);
const second = make("二つ目", 2);
const member = first.staff.find((s) => !s.lead)!;
const noop = () => {};

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
let hidden: Element | null;

function Desk({ office = first, run = emptyRun(office), text = "", staff = false }: { office?: Office; run?: OfficeRun; text?: string; staff?: boolean }) {
  const edits = useDeskEdits(office.id, run.approval);
  return staff ? <StaffThread key="staff" office={office} run={run} staff={member} draft={text} setDraft={noop} settings={loadSettings()}
    picked={null} setPicked={noop} onOrganize={noop} onEdit={noop} onBackToLead={noop} onDirect={() => true} />
    : <BossDesk key={office.id} edits={edits} office={office} run={run} theme={officeTheme(office.theme)} text={text}
      setText={noop} settings={loadSettings()} picked={null} setPicked={noop} onSend={() => true}
      canSteer={false} onSteer={() => false} onRevise={noop} onApprove={noop} onPermission={noop}
      onStop={noop} onOpenFile={noop} onPickWorkspace={noop} />;
}
const draw = (element: React.ReactNode) => act(async () => root.render(element));
const frame = () => act(async () => { await new Promise((done) => setTimeout(done, 40)); });
const box = (owner: ParentNode = host) => owner.querySelector<HTMLTextAreaElement>("[data-chat-composer] > textarea")!;
async function open(element: React.ReactNode) {
  await draw(element);
  await frame();
  return document.activeElement === box();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  hidden = null;
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
    return (hidden?.contains(this) ? [] : [{}]) as unknown as DOMRectList;
  });
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("開いた直後・会話の切り替え・担当への切り替えで1回ずつ、書きかけの文末に入る", async () => {
  const focus = vi.spyOn(HTMLTextAreaElement.prototype, "focus");
  expect(await open(<Desk text="書きかけ" />)).toBe(true);
  expect(box().selectionStart).toBe(4);
  expect(box().selectionEnd).toBe(4);
  expect(await open(<Desk office={second} />)).toBe(true);
  expect(await open(<Desk staff text="担当へ" />)).toBe(true);
  expect(box().selectionStart).toBe(3);
  expect(focus).toHaveBeenCalledTimes(3);
  // 会話の読み位置を動かさない
  for (const call of focus.mock.calls) expect(call).toEqual([{ preventScroll: true }]);
});

it("同じ会話に返事が届いても、書きかけが変わっても、離れたカーソルを戻さない", async () => {
  const run = emptyRun(first);
  expect(await open(<Desk run={run} />)).toBe(true);
  box().blur();
  const reply = { id: "a", kind: "staff" as const, text: "返事", at: 2, staffId: first.staff[0].id };
  expect(await open(<Desk run={{ ...run, busy: true, log: [reply as never] }} />)).toBe(false);
  expect(await open(<Desk run={{ ...run, log: [reply as never] }} text="続き" />)).toBe(false);
});

it("検索・名前の変更・ターミナル・右の欄で作業しているときは奪わない。会話の行を押した後なら入る", async () => {
  const field = (html: string) => {
    const el = document.body.appendChild(document.createElement("div"));
    el.innerHTML = html;
    el.querySelector<HTMLElement>("input, textarea, button, [tabindex]")!.focus();
    return el;
  };
  for (const [html, taken] of [
    ["<input type=search>", true], ["<textarea></textarea>", true], ["<div class=xterm><textarea></textarea></div>", true],
    ["<div contenteditable=true tabindex=0></div>", true], ["<div class=unicrew-side><button></button></div>", true],
    ["<div class=unicrew-review><button></button></div>", true], ["<button></button>", false],
  ] as const) {
    await draw(null);
    const other = field(html);
    const before = document.activeElement;
    expect(await open(<Desk />), html).toBe(!taken);
    if (taken) expect(document.activeElement).toBe(before);
    other.remove();
  }
});

it("窓が開いている・画面に出ていない・欄が使えない・指で触る端末では入らない", async () => {
  const panel = document.body.appendChild(document.createElement("div"));
  panel.setAttribute("role", "dialog");
  expect(await open(<Desk />)).toBe(false);
  panel.remove();
  hidden = host;
  expect(await open(<Desk office={second} />)).toBe(false);
  hidden = null;
  expect(await open(<Desk office={{ ...first, workspace: "" }} />)).toBe(false);
  expect(box().hasAttribute("data-untouched")).toBe(false);
  host.setAttribute("inert", "");
  expect(await open(<Desk office={second} />)).toBe(false);
  host.removeAttribute("inert");
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)", addEventListener: noop, removeEventListener: noop }));
  expect(await open(<Desk />)).toBe(false);
});

it("すぐ次の会話へ移ったら、前の会話には入れない", async () => {
  const focus = vi.spyOn(HTMLTextAreaElement.prototype, "focus");
  // 続けて同期で描く。間で待つと、PC が混んだ時に次の1コマが先に来て、前の会話へ入ってしまう
  act(() => root.render(<Desk />));
  const old = box();
  act(() => root.render(<Desk office={second} />));
  await frame();
  expect(document.activeElement).toBe(box());
  expect(focus).toHaveBeenCalledTimes(1);
  expect(focus.mock.contexts[0]).not.toBe(old);
});

it("同じ会話を別の窓でも開いているときは、使っている窓の欄にだけ入れる", async () => {
  const iframe = document.body.appendChild(document.createElement("iframe"));
  const view = iframe.contentWindow!;
  const place = view.document.body.appendChild(view.document.createElement("div"));
  (view as unknown as typeof globalThis).Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  const both = (office: Office) => <><Desk office={office} />{createPortal(<Desk office={office} />, place)}</>;
  expect(await open(both(first))).toBe(true);
  expect(view.document.activeElement).toBe(view.document.body);
  const stop = registerNoticeWindow(view as unknown as Window);
  try {
    box().blur();
    view.dispatchEvent(new (view as unknown as typeof globalThis).Event("focus"));
    expect(await open(both(second))).toBe(false);
    expect(view.document.activeElement).toBe(box(place));
  } finally { stop(); }
});

it("触っていない印は、修飾キーでは消えず、打つ・押す・離れると消える", async () => {
  const untouched = () => box().hasAttribute("data-untouched");
  const fire = (event: Event) => box().dispatchEvent(event);
  let office = first;
  for (const event of [
    new KeyboardEvent("keydown", { key: "a" }), new KeyboardEvent("keydown", { key: "Process" }),
    new Event("input"), new Event("pointerdown"), null,
  ]) {
    office = office === first ? second : first;
    expect(await open(<Desk office={office} />)).toBe(true);
    for (const key of ["Control", "Shift", "1"]) fire(new KeyboardEvent("keydown", { key, ctrlKey: key !== "Shift" }));
    // ほかのアプリの窓へ移ったときの blur では、カーソルはこの欄に残る
    fire(new FocusEvent("blur"));
    expect(untouched()).toBe(true);
    if (event) fire(event);
    else box().blur();
    expect(untouched(), event?.type ?? "blur").toBe(false);
  }
});
