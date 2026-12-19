// メインの会話と、ほかの AI の行のチャット名を変える。保存・開き直し・仕事名との関係・失敗したときに上書きしないか。
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRun } from "@/lib/office/engine";
import { __resetStoreForTest, loadOffices, loadRun, saveActiveOfficeId, saveOffices } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { chatTitle, withChatTitle } from "@/lib/office/job-name";
import type { Office } from "@/lib/office/types";
import { setLocale } from "@/lib/i18n";
import { loadSettings } from "@/lib/storage";

vi.mock("@/lib/project-jobs", async (original) => ({
  ...await original<typeof import("@/lib/project-jobs")>(), refreshProjectJobs: async () => [],
}));
vi.mock("@/components/office/OfficePanels", async (original) => ({
  ...await original<typeof import("@/components/office/OfficePanels")>(), BossDesk: () => null, OfficeSide: () => null,
}));
vi.mock("@/components/office/OfficeDialogs", async (original) => ({
  ...await original<typeof import("@/components/office/OfficeDialogs")>(), OfficeSetup: () => null,
}));
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));
vi.mock("@/lib/ask-user", () => ({ askUser: async () => true }));
import OfficeView from "@/components/office/OfficeView";

const make = (id: string): Office =>
  ({ ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "会話" + id, workspace: "D:/one", now: Date.now() }), id });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot> | null = null;
const wait = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const RUN = "unicrew.projects.run.v1.";

const open = async (office: Office, job?: string) => {
  __resetStoreForTest();
  expect(saveOffices([office])).toBe(true);
  saveActiveOfficeId(office.id);
  loadRun(office);
  const member = office.staff.find((s) => !s.lead)!;
  const run = emptyRun(office);
  if (job) run.staff[member.id] = { ...run.staff[member.id], job };
  localStorage.setItem(RUN + office.id, JSON.stringify(run));
  root = createRoot(host);
  await act(async () => root!.render(<OfficeView active settings={loadSettings()} />));
  await wait(450);
};
const restart = async () => {
  await act(async () => root!.unmount());
  __resetStoreForTest();
  root = createRoot(host);
  await act(async () => root!.render(<OfficeView active settings={loadSettings()} />));
  await wait(450);
};
const items = () => [...host.querySelectorAll<HTMLElement>(".crew-agent-item")];
const titleOf = (el: HTMLElement) => el.querySelector("[data-agent-title]")!.textContent;
const subOf = (el: HTMLElement) => el.querySelector("[data-agent-ai]")?.textContent ?? null;
const dialog = () => document.querySelector<HTMLDialogElement>("[data-list-title]");
const input = () => dialog()!.querySelector("input")!;
const write = (value: string) => act(async () => {
  const el = input();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const submit = () => act(async () => { dialog()!.querySelector("form")!.requestSubmit(); });
const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click(); });
const saved = (office: Office, id: string) => loadOffices().find((o) => o.id === office.id)!.staff.find((s) => s.id === id)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  HTMLFormElement.prototype.requestSubmit ??= function (this: HTMLFormElement) {
    this.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  };
  localStorage.clear();
  setLocale("ja");
  host = document.body.appendChild(document.createElement("div"));
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host.remove();
  document.querySelectorAll("[data-list-title]").forEach((el) => el.remove());
  vi.unstubAllGlobals();
});

describe("チャット名を変える", () => {
  it("メインの会話の名前を鉛筆から変え、保存して、開き直しても残る。元の名前に戻せる", async () => {
    const office = make("a");
    const lead = office.staff.find((s) => s.lead)!;
    await open(office);
    const first = items()[0];
    expect(titleOf(first)).toBe("Orchestrator(Claude)");
    await click(first.querySelector("[data-rename-chat]"));
    expect(dialog()?.open).toBe(true);
    expect(input().value).toBe("Orchestrator(Claude)");
    await write("  企画の相談  ");
    await submit();
    await wait();
    expect(dialog()).toBeNull();
    expect(saved(office, lead.id).title).toBe("企画の相談");
    // 宛先の番号・取りまとめ役の印・仕事のやり方はそのまま
    expect({ ...saved(office, lead.id), title: undefined }).toEqual({ ...lead, title: undefined });
    expect(titleOf(items()[0])).toBe("企画の相談");
    expect(subOf(items()[0])).toBe("Orchestrator(Claude)");
    expect(host.querySelector(".crew-recipient")!.textContent).toContain("企画の相談");

    await restart();
    expect(titleOf(items()[0])).toBe("企画の相談");
    await click(items()[0].querySelector("[data-rename-chat]"));
    await click(dialog()!.querySelector("[data-title-reset]"));
    await wait();
    expect(dialog()).toBeNull();
    expect("title" in saved(office, lead.id)).toBe(false);
    expect(titleOf(items()[0])).toBe("Orchestrator(Claude)");
  });

  it("担当の行は F2 でも開ける。付けた名前は仕事名より先に出し、仕事名と AI の名前は下に残す", async () => {
    const office = make("b");
    const member = office.staff.find((s) => !s.lead)!;
    await open(office, "コピーライティング");
    const row = items().find((el) => titleOf(el)?.includes("コピーライティング担当"))!;
    expect(row).toBeTruthy();
    await act(async () => {
      row.querySelector<HTMLButtonElement>(".crew-agent-row")!.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
    });
    expect(input().value).toBe("コピーライティング担当");
    await write("LPの文章");
    await submit();
    await wait();
    expect(saved(office, member.id).title).toBe("LPの文章");
    const renamed = items().find((el) => titleOf(el) === "LPの文章")!;
    expect(subOf(renamed)).toMatch(/^コピーライティング担当（Claude.*）$/);
    // 本人の名前は AI の仕事名で書き換えない（開き直しても同じ）
    await restart();
    expect(items().some((el) => titleOf(el) === "LPの文章")).toBe(true);
  });

  it("Esc（取り消し）では保存しない。空・制御文字・41文字は保存できない", async () => {
    const office = make("c");
    const lead = office.staff.find((s) => s.lead)!;
    await open(office);
    await click(items()[0].querySelector("[data-rename-chat]"));
    const save = () => dialog()!.querySelector<HTMLButtonElement>("button[type=submit]")!;
    expect(save().disabled).toBe(true);
    for (const bad of ["   ", "一行目\t二行目", "あ".repeat(41)]) {
      await write(bad);
      expect(save().disabled).toBe(true);
    }
    await write("あ".repeat(40));
    expect(save().disabled).toBe(false);
    await act(async () => { dialog()!.dispatchEvent(new Event("cancel", { cancelable: true })); });
    expect(dialog()).toBeNull();
    expect("title" in saved(office, lead.id)).toBe(false);
  });

  it("開いている間に別の窓が会話を変えたら、保存せずに知らせる（別の窓の変更を上書きしない）", async () => {
    const office = make("d");
    const lead = office.staff.find((s) => s.lead)!;
    await open(office);
    await click(items()[0].querySelector("[data-rename-chat]"));
    await write("こちらの名前");
    // 別の窓が同じ会話の名前を変えた
    const other = loadOffices().map((o) => ({ ...o, staff: o.staff.map((s) => s.lead ? withChatTitle(s, "別の窓の名前") : s) }));
    expect(saveOffices(other)).toBe(true);
    await submit();
    await wait();
    expect(dialog()?.querySelector("[role=alert]")).toBeTruthy();
    expect(saved(office, lead.id).title).toBe("別の窓の名前");
  });

  it("保存に失敗したら閉じずに知らせ、名前は変えない", async () => {
    const office = make("e");
    const lead = office.staff.find((s) => s.lead)!;
    await open(office);
    await click(items()[0].querySelector("[data-rename-chat]"));
    await write("保存できない名前");
    const real = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === "unicrew.projects.v1") throw new DOMException("full", "QuotaExceededError");
      return real.call(this, key, value);
    });
    try {
      await submit();
      await wait();
    } finally { spy.mockRestore(); }
    expect(dialog()?.open).toBe(true);
    expect(dialog()!.querySelector("[role=alert]")).toBeTruthy();
    expect("title" in saved(office, lead.id)).toBe(false);
  });
});

describe("チャット名の値", () => {
  it("同じ名前を2行に付けても、行ごとの番号で別に保存する。使えない保存値は無いものとして扱う", () => {
    const office = make("f");
    const [x, y] = office.staff;
    const both = { ...office, staff: [withChatTitle(x, "調査"), withChatTitle(y, "調査")] };
    expect(saveOffices([both])).toBe(true);
    const loaded = loadOffices()[0].staff;
    expect(loaded.map((s) => [s.id, s.title])).toEqual([[x.id, "調査"], [y.id, "調査"]]);
    expect(chatTitle({ ...x, title: "a\nb" })).toBeNull();
    expect(chatTitle({ ...x, title: 3 as unknown as string })).toBeNull();
    expect(chatTitle({ ...x, title: "あ".repeat(41) })).toBeNull();
    expect("title" in withChatTitle(withChatTitle(x, "調査"), "")).toBe(false);
  });
});
