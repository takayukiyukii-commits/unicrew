// 右の欄「相談の受け箱」：下書きがまだ無い相談は、作成中・順番待ち・届いていない、を分けて出す。
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OfficeSide } from "@/components/office/OfficePanels";
import { setLocale } from "@/lib/i18n";
import { emptyRun, step } from "@/lib/office/engine";
import { __resetStoreForTest, loadRun, saveOffices, saveRun } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { officeTheme } from "@/lib/office/themes";
import type { OfficeInput, OfficeRun } from "@/lib/office/types";
import { loadSettings } from "@/lib/storage";

const office = { ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "旅", workspace: "D:/work", now: Date.now() }), id: "a" };
const lead = office.staff.find((s) => s.lead)!.id;
const play = (run: OfficeRun, ...inputs: OfficeInput[]) => inputs.reduce((now, input) => step(now, office, input, "ja").run, run);
const ask = (text: string, at: number): OfficeInput => ({ t: "inquiry", text, at });
const reply = (text: string, at: number): OfficeInput[] => [
  { t: "agent", staffId: lead, ev: { kind: "assistant_text", text: `[[返事]]\n${text}\n[[/返事]]` }, at },
  { t: "agent", staffId: lead, ev: { kind: "result", subtype: "success" }, at: at + 1 },
];
let host: HTMLDivElement, root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  localStorage.clear();
  setLocale("ja");
  __resetStoreForTest();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const noop = () => {};
async function draw(run: OfficeRun) {
  await act(async () => root.render(<OfficeSide office={office} run={run} theme={officeTheme(office.theme)} shown settings={loadSettings()} direct={null}
    threadNavigation={{ offices: [office], active: false, remember: noop, open: undefined } as never} reviewKey="place" earlierMemos={[]}
    onForget={noop} onMemo={noop} autoAllowed={false} creating={false} fill onOpenFile={noop} onReveal={noop} onSeparate={noop}
    onHandoff={async () => {}} onBranch={async () => {}} onDraft={() => true} onInquiry={() => true} onOpenStaff={noop} />));
  await act(async () => tab().click());
}
const tab = () => host.querySelector<HTMLButtonElement>('[role=tab][data-side-tab="inbox"]')!;
const cards = () => [...host.querySelectorAll("li")].map((li) => li.textContent ?? "");

it("作成中と順番待ちの相談を分けて出し、その2件だけを数える。止めると「届いていません」になり、数は消える", async () => {
  const run = play(emptyRun(office), ask("相談A", 1000), ask("相談B", 1010));
  await draw(run);
  expect(cards()[1]).toContain("返事を書いています…");
  expect(cards()[0]).toContain("順番を待っています");
  expect(tab().textContent).toContain("2");
  await draw(play(run, { t: "stop", at: 1020 }));
  for (const card of cards()) {
    expect(card).toContain("下書きは届いていません。");
    expect(card).not.toContain("返事を書いています");
  }
  expect(tab().textContent).not.toMatch(/\d/);
});

it("止めた相談の欄に、次のお客さんへの返事と「写す」を出さない", async () => {
  await draw(play(emptyRun(office), ask("相談A", 1000), { t: "stop", at: 1010 }, ask("相談B", 1020), ...reply("Bへの返事", 1030)));
  expect(cards()).toHaveLength(2);
  expect(cards()[0]).toMatch(/相談B.*Bへの返事.*写す/s);
  expect(cards()[1]).toContain("相談A");
  expect(cards()[1]).not.toMatch(/Bへの返事|写す/);
});

it("会話の中で書いた下書きは、相談の欄に入れず別の1件で出し、どのお客さんへの返事かを確かめる注意を付ける", async () => {
  await draw(play(emptyRun(office), ask("相談A", 1000), { t: "agent", staffId: lead, ev: { kind: "result", subtype: "claude_error:server_error::API Error: Connection refused (ECONNREFUSED)" }, at: 1010 },
    { t: "boss", text: "もう一度", at: 1020, parallel: true }, ...reply("どちらかへの返事", 1030)));
  expect(cards()).toHaveLength(2);
  expect(cards()[0]).toMatch(/会話の中で書いた下書きです。どのお客さんへの返事か、確かめてから使ってください。.*どちらかへの返事.*写す/s);
  expect(cards()[0]).not.toContain("相談A");
  expect(cards()[1]).toMatch(/相談A.*下書きは届いていません。/s);
  expect(cards()[1]).not.toMatch(/どちらかへの返事|写す/);
});

it("どの相談の下書きかの記録は、保存に書かない。開き直すと、下書きの無い相談は「届いていません」になる", async () => {
  expect(saveOffices([office])).toBe(true);
  const run = play(loadRun(office), ask("相談A", 1000));
  expect(saveRun(run)).toBe(true);
  const raw = Object.entries({ ...localStorage }).find(([, value]) => value.includes("相談A"))![1];
  expect(raw).not.toContain("inquiries");
  await draw(loadRun(office));
  expect(cards()[0]).toContain("下書きは届いていません。");
});
