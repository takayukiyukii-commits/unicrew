// メインの会話と、ほかの AI の行のチャット名を変える。保存・開き直し・仕事名との関係・失敗したときに上書きしないか。
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRun } from "@/lib/office/engine";
import { __resetStoreForTest, loadRun, saveActiveOfficeId, saveOffices } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { chatTitle, chatTitlesKey, readChatTitles } from "@/lib/office/chat-titles";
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

const setJob = (office: Office, job?: string) => {
  const member = office.staff.find((s) => !s.lead)!;
  const run = emptyRun(office);
  if (job) run.staff[member.id] = { ...run.staff[member.id], job };
  localStorage.setItem(RUN + office.id, JSON.stringify(run));
};
const open = async (office: Office, job?: string, more: Office[] = []) => {
  __resetStoreForTest();
  expect(saveOffices([office, ...more])).toBe(true);
  saveActiveOfficeId(office.id);
  for (const o of [office, ...more]) { loadRun(o); setJob(o, o === office ? job : undefined); }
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
const named = (office: Office, id: string) => chatTitle(readChatTitles(office.id), id);
const rows = () => localStorage.getItem("unicrew.projects.v1");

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
  it("メインの会話の名前を鉛筆から変え、保存して、開き直しても残る。会話の保存は書き換えない。元の名前に戻せる", async () => {
    const office = make("a");
    const lead = office.staff.find((s) => s.lead)!;
    await open(office);
    const before = rows();
    const first = items()[0];
    expect(titleOf(first)).toBe("Orchestrator(Claude)");
    await click(first.querySelector("[data-rename-chat]"));
    expect(dialog()?.open).toBe(true);
    expect(input().value).toBe("Orchestrator(Claude)");
    await write("  企画の相談  ");
    await submit();
    await wait();
    expect(dialog()).toBeNull();
    expect(named(office, lead.id)).toBe("企画の相談");
    // 会話（名簿・宛先・仕事のやり方）の保存には触らない＝作業中の AI の待ち合わせを切らない
    expect(rows()).toBe(before);
    expect(titleOf(items()[0])).toBe("企画の相談");
    expect(subOf(items()[0])).toBe("Orchestrator(Claude)");
    expect(host.querySelector(".crew-recipient")!.textContent).toContain("企画の相談");
    expect(items()[0].querySelector("[data-rename-chat]")!.getAttribute("aria-label")).toContain("Orchestrator(Claude)");

    await restart();
    expect(titleOf(items()[0])).toBe("企画の相談");
    await click(items()[0].querySelector("[data-rename-chat]"));
    await click(dialog()!.querySelector("[data-title-reset]"));
    await wait();
    expect(dialog()).toBeNull();
    expect(named(office, lead.id)).toBeNull();
    expect(localStorage.getItem(chatTitlesKey(office.id))).toBeNull();
    expect(titleOf(items()[0])).toBe("Orchestrator(Claude)");
  });

  it("担当の行は F2 でも開ける。付けた名前は、あとで仕事名が変わっても書き換えず、新しい仕事名と AI の名前は下に出す", async () => {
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
    expect(named(office, member.id)).toBe("LPの文章");
    expect(subOf(items().find((el) => titleOf(el) === "LPの文章")!)).toMatch(/^コピーライティング担当（Claude.*）$/);
    // 取りまとめ役が別の仕事を頼んだ（仕事名が変わった）
    await act(async () => root!.unmount());
    setJob(office, "画像づくり");
    await restart();
    const renamed = items().find((el) => titleOf(el) === "LPの文章")!;
    expect(renamed).toBeTruthy();
    expect(subOf(renamed)).toMatch(/^画像づくり担当（Claude.*）$/);
  });

  it("2行に同じ名前を付けても、行ごとに別に保存し、片方を変えてももう片方は変わらない", async () => {
    const office = make("g");
    await open(office);
    const [x, y] = office.staff;
    for (const n of [0, 1]) {
      await click(items()[n].querySelector("[data-rename-chat]"));
      await write("調査");
      await submit();
      await wait();
    }
    expect([named(office, x.id), named(office, y.id)]).toEqual(["調査", "調査"]);
    const second = items().findIndex((el, i) => i > 0 && titleOf(el) === "調査");
    await click(items()[second].querySelector("[data-rename-chat]"));
    await write("調査2");
    await submit();
    await wait();
    expect([named(office, x.id), named(office, y.id)]).toEqual(["調査", "調査2"]);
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
    expect(named(office, lead.id)).toBeNull();
  });

  it("開いている間に別の窓が名前を変えたら、保存せずに知らせる（別の窓の変更を上書きしない）", async () => {
    const office = make("d");
    const lead = office.staff.find((s) => s.lead)!;
    await open(office);
    await click(items()[0].querySelector("[data-rename-chat]"));
    await write("こちらの名前");
    localStorage.setItem(chatTitlesKey(office.id), JSON.stringify({ [lead.id]: "別の窓の名前" }));
    await submit();
    await wait();
    expect(dialog()?.querySelector("[role=alert]")).toBeTruthy();
    expect(named(office, lead.id)).toBe("別の窓の名前");
  });

  it("開いている間に別の会話へ移ったら（通知のボタンなど）、窓を閉じてどちらの会話にも保存しない", async () => {
    const office = make("h");
    const other = make("i");
    await open(office, undefined, [other]);
    await click(items()[0].querySelector("[data-rename-chat]"));
    await write("移る前の名前");
    const target = [...host.querySelectorAll<HTMLElement>(".crew-project")].find((el) => el.textContent?.includes("会話i"))!;
    await click(target);
    await wait(100);
    expect(host.querySelector(".crew-project[aria-current=page]")?.textContent).toContain("会話i");
    expect(dialog()).toBeNull();
    expect(localStorage.getItem(chatTitlesKey(office.id))).toBeNull();
    expect(localStorage.getItem(chatTitlesKey(other.id))).toBeNull();
  });

  it("保存に失敗したら閉じずに知らせ、名前は変えない", async () => {
    const office = make("e");
    const lead = office.staff.find((s) => s.lead)!;
    await open(office);
    await click(items()[0].querySelector("[data-rename-chat]"));
    await write("保存できない名前");
    const real = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === chatTitlesKey(office.id)) throw new DOMException("full", "QuotaExceededError");
      return real.call(this, key, value);
    });
    try {
      await submit();
      await wait();
    } finally { spy.mockRestore(); }
    expect(dialog()?.open).toBe(true);
    expect(dialog()!.querySelector("[role=alert]")).toBeTruthy();
    expect(named(office, lead.id)).toBeNull();
  });
});

describe("チャット名の値", () => {
  it("使えない保存値は無いものとして扱う", () => {
    expect(chatTitle(JSON.stringify({ a: "a\nb" }), "a")).toBeNull();
    expect(chatTitle(JSON.stringify({ a: 3 }), "a")).toBeNull();
    expect(chatTitle(JSON.stringify({ a: "あ".repeat(41) }), "a")).toBeNull();
    expect(chatTitle("{", "a")).toBeNull();
    expect(chatTitle(JSON.stringify({ a: "調査" }), "a")).toBe("調査");
    expect(chatTitle(null, "a")).toBeNull();
  });
});
