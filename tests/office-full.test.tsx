import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyRun } from "@/lib/office/engine";
import { __resetStoreForTest, loadOffices, loadRun, saveActiveOfficeId, saveOffices } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import { isolatedConversation } from "@/lib/office/projects";
import { listReleased } from "@/lib/worktree-cleanup";
import { loadSettings, saveSettings } from "@/lib/storage";
import type { Office, OfficeRun } from "@/lib/office/types";

const seen = vi.hoisted(() => ({
  host: null as null | import("@/lib/office/runner").RunnerHost,
  company: null as null | { onDeleteOffice: () => void },
}));
vi.mock("@/components/office/OfficePanels", async (original) => ({
  ...await original<typeof import("@/components/office/OfficePanels")>(),
  BossDesk: () => null,
  OfficeSide: () => null,
}));
vi.mock("@/components/office/OfficeDialogs", async (original) => ({
  ...await original<typeof import("@/components/office/OfficeDialogs")>(),
  CompanyPanel: (props: NonNullable<typeof seen.company>) => { seen.company = props; return null; },
}));
vi.mock("@/lib/office/runner", async (original) => {
  const real = await original<typeof import("@/lib/office/runner")>();
  return { ...real, OfficeRunner: class extends real.OfficeRunner {
    constructor(...args: ConstructorParameters<typeof real.OfficeRunner>) { super(...args); seen.host = args[0]; }
  } };
});
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));
vi.mock("@/lib/ask-user", () => ({ askUser: vi.fn(async () => true) }));
const forget = vi.hoisted(() => vi.fn());
vi.mock("@/lib/mcp-apps/screen", async (original) => ({ ...await original<typeof import("@/lib/mcp-apps/screen")>(), forgetScreens: forget }));
import OfficeView from "@/components/office/OfficeView";

const make = (id: string): Office =>
  ({ ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "会話" + id, workspace: "D:/one", now: Date.now() }), id });
const [a, b, c] = ["a", "b", "c"].map(make);
const OLD = "unicrew.office.run.v1.";
const NEW = "unicrew.projects.run.v1.";
const talk = (office: Office, text: string, patch: Partial<OfficeRun> = {}): OfficeRun =>
  ({ ...emptyRun(office), log: [{ id: "m-" + office.id, kind: "lead", staffId: null, text, at: Date.now() }], ...patch });
const size = () => Object.keys(localStorage).reduce((sum, key) => sum + key.length + localStorage.getItem(key)!.length, 0);
/** 実物と同じく、入る量に上限のある保存場所にする。 */
const limit = (free: number) => {
  const cap = size() + free;
  const save = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (size() - (this.getItem(key)?.length ?? -key.length) + value.length > cap) throw new DOMException("full", "QuotaExceededError");
    save.call(this, key, value);
  });
};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let held: string[];
const wait = (ms = 450) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const open = async (first = loadSettings()) => {
  __resetStoreForTest();
  root = createRoot(host);
  await act(async () => root.render(<OfficeView active settings={first} />));
  await act(async () => root.render(<OfficeView active settings={loadSettings()} />));
  await wait();
};
const opened = () => seen.host!.getRun()!.officeId;
const FAILED = /保存できませんでした。保存できる量|Could not save\. If storage/;
const alert = () => FAILED.test(host.querySelector(".office-save-alert")?.textContent ?? "");
const press = (text: RegExp) => act(async () => {
  ([...host.querySelectorAll("button")].find((el) => text.test(el.textContent! + (el.getAttribute("aria-label") ?? ""))) as HTMLElement).click();
});
const pick = (office: Office) => act(async () => {
  ([...host.querySelectorAll(".crew-project")].find((el) => el.querySelector("strong")!.textContent === office.name) as HTMLElement).click();
});
const SETTINGS = /会話とプロジェクトの設定|Conversation and project settings/;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  held = [];
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    query: async () => ({ held: held.map((id) => ({ name: "unicrew.open-conversation." + id })) }),
    request: async (name: string, options: unknown, run?: (lock: unknown) => unknown) => {
      const id = name.startsWith("unicrew.open-conversation.") ? name.slice(26) : "";
      const job = () => ((run ?? options) as (lock: unknown) => unknown)({ name });
      if (!id) return job();
      held.push(id);
      try { return await job(); } finally { held.splice(held.indexOf(id), 1); }
    },
  } });
  localStorage.clear();
  seen.host = seen.company = null;
  host = document.body.appendChild(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (navigator as unknown as { locks?: unknown }).locks;
});

const list = (...offices: Office[]) => { __resetStoreForTest(); expect(saveOffices(offices)).toBe(true); saveActiveOfficeId(offices[0].id); };
const grow = (text: string) => act(async () => {
  const run = seen.host!.getRun()!;
  seen.host!.setRun({ ...run, log: [...run.log, { id: "big", kind: "lead", staffId: null, text, at: Date.now() }] });
});
const remove = async () => {
  await press(SETTINGS);
  await act(async () => { seen.company!.onDeleteOffice(); });
  await wait(20);
};

it("作業中に閉じた会話は、復旧保存の直後に親の再描画を待たず確認画面から会話に戻る", async () => {
  list(a, b);
  const working = talk(a, "再開する会話", { busy: true });
  const lead = a.staff[0].id;
  working.staff[lead] = { ...working.staff[lead], status: "working", started: true };
  localStorage.setItem(NEW + a.id, JSON.stringify(working));
  await open();
  expect(JSON.parse(localStorage.getItem(NEW + a.id)!).busy).toBe(false);
  expect(opened()).toBe(a.id);
  expect(host.querySelector("main.crew-main")).not.toBeNull();
});

it("RUNner への記録がオフなら、前の版が残した送り待ちを開いたときに捨てる。オンなら残す", async () => {
  const KEY = "unicrew.run.taskdone.v2";
  const waiting = JSON.stringify([{ key: "a:1", id: "u1_a", title: "前の仕事", summary: "前の返事", at: Date.now() }]);
  for (const on of [true, false]) {
    if (!on) await act(async () => root.unmount());
    saveSettings({ ...loadSettings(), recordDoneWork: on });
    localStorage.setItem(KEY, waiting);
    list(a);
    // 親の画面は、保存されている設定を読み込む前に1回描く
    await open({ authMode: "subscription" } as ReturnType<typeof loadSettings>);
    expect(localStorage.getItem(KEY)!.includes("前の返事")).toBe(on);
  }
});

it.each([["新しい一覧も保存できない", 0], ["新しい一覧だけは保存できる", 9000]])(
  "前の版の記録で場所がいっぱいでも、会話を消すと空きができ、次の会話を保存できる（%s）", async (_, free) => {
  const broken = { id: "x", name: "形の違う行" };
  localStorage.setItem("unicrew.offices.v1", JSON.stringify([a, broken, b, c]));
  for (const office of [a, b, c]) localStorage.setItem(OLD + office.id, JSON.stringify(talk(office, "あ".repeat(office === a ? 30000 : 20000))));
  const others = [b, c].map((office) => localStorage.getItem(OLD + office.id));
  localStorage.setItem("unicrew.offices.v1.broken", "控え");
  limit(free);
  await open();
  await pick(a);
  await wait();
  expect(opened()).toBe("a");
  await grow("い".repeat(100));
  await wait();
  expect(alert()).toBe(true);

  await remove();
  expect(opened()).not.toBe("a");
  expect(loadOffices().map((o) => o.id).sort()).toEqual(["b", "c"]);
  expect(localStorage.getItem(OLD + "a")).toBeNull();
  // 消していない会話の記録と、読めない行はそのまま残す
  expect(JSON.parse(localStorage.getItem("unicrew.offices.v1")!)).toEqual(JSON.parse(JSON.stringify([broken, b, c])));
  expect([b, c].map((office) => localStorage.getItem(OLD + office.id))).toEqual(others);
  // 「AIオフィスの記録」の画面は 0.10.2 で外した（記録そのものは上のとおり残す）
  expect(document.querySelector("select:is([aria-label='移行前の会社'],[aria-label='Original company'])")).toBeNull();

  if (free) {
    const next = opened();
    await grow("う".repeat(100));
    await wait();
    expect(alert()).toBe(false);
    expect(localStorage.getItem(NEW + next)).toContain("う".repeat(100));
  }
});

it("消した会話を一覧から外せなかったときは、前の版の記録を元に戻す", async () => {
  localStorage.setItem("unicrew.offices.v1", JSON.stringify([a, b]));
  for (const office of [a, b]) localStorage.setItem(OLD + office.id, JSON.stringify(talk(office, "話")));
  await open();
  await pick(a);
  const old = [localStorage.getItem("unicrew.offices.v1"), localStorage.getItem(OLD + "a")];
  const save = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === "unicrew.projects.v1") throw new DOMException("full", "QuotaExceededError");
    save.call(this, key, value);
  });
  await remove();
  expect(opened()).toBe("a");
  expect(loadOffices()).toHaveLength(2);
  expect([localStorage.getItem("unicrew.offices.v1"), localStorage.getItem(OLD + "a")]).toEqual(old);
});

const REASON = /保存できる量がいっぱい|Storage is full/;
const DELETE = /この会話を削除|Delete this conversation/;
const reopenFull = async () => {
  list(a, b);
  const working = talk(a, "あ".repeat(3000), { busy: true });
  working.staff[a.staff[0].id] = { ...working.staff[a.staff[0].id], status: "working", started: true, cliSessionId: "before" };
  localStorage.setItem(NEW + "a", JSON.stringify(working));
  localStorage.setItem(NEW + "b", JSON.stringify(talk(b, "b")));
  limit(150);
};

it.each(["窓を確かめられる", "窓を確かめられない"])("空きが足りず作業中の会話を開き直せないときも、理由が出て、切り替えと削除ができる（%s）", async (kind) => {
  await reopenFull();
  if (kind === "窓を確かめられない") delete (navigator as unknown as { locks?: unknown }).locks;
  const saved = localStorage.getItem(NEW + "a");
  await open();
  if (kind === "窓を確かめられない") await press(/復元する|Restore it/);
  const main = () => host.querySelector("main")!.textContent!;
  expect(main()).toMatch(REASON);
  expect(main()).not.toMatch(/別の窓|ほかの窓|another window|other windows/);
  expect(alert()).toBe(false);
  // ほかの会話へ移れる。元の記録には触れない
  await pick(b);
  await wait();
  expect(opened()).toBe("b");
  expect(main()).not.toMatch(REASON);
  expect(localStorage.getItem(NEW + "a")).toBe(saved);
  await pick(a);
  await wait();
  if (kind === "窓を確かめられない") await press(/復元する|Restore it/);
  expect(main()).toMatch(REASON);

  await press(DELETE);
  await wait(20);
  expect(opened()).toBe("b");
  expect(loadOffices().map((o) => o.id)).toEqual(["b"]);
  expect(localStorage.getItem(NEW + "a")).toBeNull();
  await grow("う".repeat(2000));
  await wait();
  expect(alert()).toBe(false);
  expect(localStorage.getItem(NEW + "b")).toContain("う".repeat(2000));
});

it("開き直せない会話を消せなかったときは、同じ画面に戻り、もう一度選べる", async () => {
  await reopenFull();
  await open();
  // 上限つきの保存（limit）はそのまま残し、一覧の保存だけを失敗させる。
  const storage = vi.mocked(Storage.prototype.setItem);
  const limited = storage.getMockImplementation()!;
  storage.mockImplementation(function (this: Storage, key, value) {
    if (key === "unicrew.projects.v1") throw new DOMException("full", "QuotaExceededError");
    limited.call(this, key, value);
  });
  await press(DELETE);
  await wait();
  expect(host.querySelector("main")!.textContent).toMatch(REASON);
  expect(loadOffices()).toHaveLength(2);
  storage.mockImplementation(limited);
  await press(DELETE);
  await wait(20);
  expect(loadOffices().map((o) => o.id)).toEqual(["b"]);
});

it("空きができたら、もう一度保存するだけで元の会話が開く", async () => {
  await reopenFull();
  await open();
  vi.restoreAllMocks();
  await press(/もう一度保存|Save again/);
  await wait();
  expect(host.querySelector("main")!.textContent).not.toMatch(REASON);
  expect(JSON.parse(localStorage.getItem(NEW + "a")!).busy).toBe(false);
});

it("別の窓でも開いている会話は、いっぱいとは言わず、削除もさせない", async () => {
  await reopenFull();
  held.push("a");
  await open();
  const main = host.querySelector("main")!.textContent!;
  expect(main).toMatch(/別の窓|another window/);
  expect(main).not.toMatch(REASON);
  expect(main).not.toMatch(DELETE);
});

it("使い終えた別フォルダの片付けを使う人も、場所がいっぱいのまま別フォルダの会話を消せる。一覧を保存できなければ、記録も片付けの控えも元に戻す", async () => {
  saveSettings({ ...loadSettings(), worktreeCleanup: { removed: true } });
  const apart = isolatedConversation(a, "abc", "別フォルダ", { path: "D:/out", workspace: "D:/out", branch: "unicrew/abc/chat", start: "a".repeat(40), sourceBranch: "main" }, 1);
  const screen = "0123456789abcdef".repeat(2);
  list(apart, b);
  const saved = JSON.stringify(talk(apart, "あ".repeat(5000), { screens: [{ id: screen }] }));
  localStorage.setItem(NEW + apart.id, saved);
  localStorage.setItem(NEW + "b", JSON.stringify(talk(b, "b")));
  await open();
  expect(opened()).toBe(apart.id);
  forget.mockClear();

  const save = Storage.prototype.setItem;
  const broken = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === "unicrew.projects.v1") throw new DOMException("full", "QuotaExceededError");
    save.call(this, key, value);
  });
  await remove();
  expect(broken.mock.calls.map(([key]) => key)).toEqual(expect.arrayContaining([expect.stringMatching(/worktreeCleanup/), "unicrew.projects.v1"]));
  expect(opened()).toBe(apart.id);
  expect(loadOffices()).toHaveLength(2);
  expect(localStorage.getItem(NEW + apart.id)).toBe(saved);
  expect(listReleased()).toEqual([]);
  expect(forget).not.toHaveBeenCalled();
  broken.mockRestore();

  limit(150);
  await act(async () => { seen.company!.onDeleteOffice(); });
  await wait(20);
  expect(opened()).toBe("b");
  expect(loadOffices().map((o) => o.id)).toEqual(["b"]);
  expect(localStorage.getItem(NEW + apart.id)).toBeNull();
  expect(listReleased()).toMatchObject([{ removed: true, target: { id: apart.id } }]);
  expect(forget.mock.calls).toEqual([[[screen]]]);
});
