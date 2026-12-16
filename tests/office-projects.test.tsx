// プロジェクトの一覧から、会話を始める・絞る・名前や場所を替える・外して戻すまで。ファイルと会話を失わないか。
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyRun } from "@/lib/office/engine";
import { __resetStoreForTest, closedProjects, loadOffices, loadRun, saveActiveOfficeId, saveOffices, saveRun } from "@/lib/office/store";
import { projectStartKey } from "@/lib/office/new-chat";
import { readScope, saveScope } from "@/lib/office/project-list";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import type { Office } from "@/lib/office/types";
import { setLocale } from "@/lib/i18n";
import { nameProject, registerProject, savedProject } from "@/lib/project-catalog";
import { preferenceKey } from "@/lib/project-preferences";
import { PROJECT_JOBS } from "@/lib/project-jobs";
import { loadSettings, SETTINGS_KEY } from "@/lib/storage";

const seen = vi.hoisted(() => ({
  host: null as null | import("@/lib/office/runner").RunnerHost,
  setup: null as null | { folder?: string; onCreate: (office: unknown, name?: string) => void },
  folder: null as string | null,
  yes: true,
  asked: [] as string[],
  refresh: () => {},
}));
vi.mock("@/lib/project-jobs", async (original) => ({
  ...await original<typeof import("@/lib/project-jobs")>(), refreshProjectJobs: async () => { seen.refresh(); return []; },
}));
vi.mock("@/components/office/OfficePanels", async (original) => ({
  ...await original<typeof import("@/components/office/OfficePanels")>(), BossDesk: () => null, OfficeSide: () => null,
}));
vi.mock("@/components/office/OfficeDialogs", async (original) => ({
  ...await original<typeof import("@/components/office/OfficeDialogs")>(),
  OfficeSetup: (props: NonNullable<typeof seen.setup>) => { seen.setup = props; return null; },
}));
vi.mock("@/lib/office/runner", async (original) => {
  const real = await original<typeof import("@/lib/office/runner")>();
  return { ...real, OfficeRunner: class extends real.OfficeRunner {
    constructor(...args: ConstructorParameters<typeof real.OfficeRunner>) { super(...args); seen.host = args[0]; }
  } };
});
vi.mock("@/lib/tauri", async (original) => ({ ...await original<typeof import("@/lib/tauri")>(), pickWorkspace: async () => seen.folder }));
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));
vi.mock("@/lib/ask-user", () => ({ askUser: async (text: string) => { seen.asked.push(text); return seen.yes; } }));
import { showToast } from "@/lib/toast";
import OfficeView from "@/components/office/OfficeView";

const make = (id: string, workspace: string): Office =>
  ({ ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "会話" + id, workspace, now: Date.now() }), id });
const [a, b, c] = [make("a", "D:/one"), make("b", "D:/one"), make("c", "D:/two")];
const key = (folder: string) => "folder:" + folder.toLowerCase();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const createChat = React.createRef<(folder?: string) => boolean>();
const wait = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
let active = "";
const open = async (...offices: Office[]) => {
  __resetStoreForTest();
  expect(saveOffices(offices)).toBe(true);
  saveActiveOfficeId(active || offices[0].id);
  for (const office of offices) {
    loadRun(office);
    localStorage.setItem("unicrew.projects.run.v1." + office.id, JSON.stringify({ ...emptyRun(office),
      log: [{ id: "m-" + office.id, kind: "lead", staffId: null, text: "返事" + office.id, at: Date.now() }] }));
  }
  root = createRoot(host);
  await act(async () => root.render(<OfficeView active settings={loadSettings()} createChat={createChat} />));
  await wait(450);
};
const dialog = () => document.querySelector<HTMLDialogElement>("[data-projects-dialog]");
const row = (folder: string) => dialog()!.querySelector<HTMLElement>(`[data-project="${key(folder)}"]`)!;
const click = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click(); });
const act1 = async (folder: string, name: string) => { await click(row(folder).querySelector(`[data-project-action=${name}]`)); await wait(); };
const manage = () => click(host.querySelector("[data-open-projects]"));
const names = () => [...host.querySelectorAll(".crew-project strong")].map((e) => e.textContent);
const write = (el: HTMLInputElement | HTMLSelectElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  const held: string[] = [];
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
  active = "";
  vi.mocked(showToast).mockClear();
  setLocale("ja");
  Object.assign(seen, { host: null, setup: null, folder: null, yes: true, asked: [], refresh: () => {} });
  host = document.body.appendChild(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  delete (navigator as unknown as { locks?: unknown }).locks;
});

it("一覧を選んだプロジェクトに絞れる。いまの会話は隠さず、次の会話はそのプロジェクトから始まる", async () => {
  nameProject("D:/two", "二つ目");
  await open(a, b, c);
  expect(names()).toHaveLength(3);
  const scope = host.querySelector<HTMLSelectElement>("[data-project-scope]")!;
  expect([...scope.options].map((o) => o.textContent)).toEqual(expect.arrayContaining(["すべてのプロジェクト", "one", "二つ目"]));
  await write(scope, key("D:/two"));
  expect(names().sort()).toEqual(["会話a", "会話c"]);
  await act(async () => { createChat.current!(); });
  expect(seen.setup!.folder).toBe("D:/two");
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(<OfficeView active settings={loadSettings()} createChat={createChat} />));
  expect(host.querySelector<HTMLSelectElement>("[data-project-scope]")!.value).toBe(key("D:/two"));
});

it("絞り込みが無ければ、いまの会話のプロジェクトから始まる。名前を付けて始めると登録される", async () => {
  await open(a, c);
  await act(async () => { createChat.current!(); });
  expect(seen.setup!.folder).toBe("D:/one");
  await act(async () => { seen.setup!.onCreate(make("d", "D:/three"), "三つ目"); });
  expect(savedProject("d:/three")).toMatchObject({ root: "D:/three", name: "三つ目" });
  await manage();
  expect(row("D:/three").textContent).toContain("三つ目");
  await click(dialog()!.querySelector("[data-new-project]"));
  expect(dialog()).toBeNull();
  expect(seen.setup!.folder).toBeUndefined();
});

it("名前を替えると、一覧と会話の行の両方に出る。空にするとフォルダ名に戻る", async () => {
  await open(a, c);
  await manage();
  const name = async (value: string) => {
    await act1("D:/one", "rename");
    await write(row("D:/one").querySelector<HTMLInputElement>("[data-project-name]")!, value);
    await click(row("D:/one").querySelector("[type=submit]"));
  };
  await name("家計簿");
  expect(row("D:/one").querySelector("bdi")!.textContent).toBe("家計簿");
  expect([...host.querySelectorAll(".crew-project")].find((e) => e.textContent!.includes("会話a"))!.textContent).toContain("家計簿");
  await name("a\u202eb");
  expect(row("D:/one").querySelector("[role=alert]")!.textContent).toContain("使えません");
  expect(savedProject("D:/one")?.name).toBe("家計簿");
  await click([...row("D:/one").querySelectorAll("button")].find((e) => e.textContent === "キャンセル"));
  await name("");
  expect(row("D:/one").querySelector("bdi")!.textContent).toBe("one");
});

it("一覧から外しても会話と記録は残り、名前ごと戻せる。開いていないプロジェクトを外しても、いまの会話は変わらない", async () => {
  nameProject("D:/one", "一つ目");
  active = "c";
  await open(make("z", "D:/zero"), c, a, b);
  const run = localStorage.getItem("unicrew.projects.run.v1.a");
  await manage();
  seen.yes = false;
  await act1("D:/one", "remove");
  expect(loadOffices()).toHaveLength(4);
  seen.yes = true;
  await act1("D:/one", "remove");
  expect(seen.asked.at(-1)).toContain("会話2件");
  expect(loadOffices().map((o) => o.id)).toEqual(["z", "c"]);
  expect(seen.host!.getOffice()!.id).toBe("c");
  expect(localStorage.getItem("unicrew.projects.run.v1.a")).toBe(run);
  expect(dialog()!.querySelector(`[data-project="${key("D:/one")}"]`)).toBeNull();
  expect(dialog()!.querySelector("details")!.textContent).toContain("一つ目");
  await click([...dialog()!.querySelectorAll("details button")][0]);
  expect(closedProjects()).toEqual([]);
  expect(loadOffices().map((o) => o.id).sort()).toEqual(["a", "b", "c", "z"]);
  expect(row("D:/one").textContent).toContain("一つ目");
});

it("会話の無いプロジェクトは、名前の記録だけを外す", async () => {
  await open(a);
  registerProject("D:/empty", "空");
  await manage();
  await act1("D:/empty", "remove");
  expect(savedProject("D:/empty")).toBeUndefined();
  expect(closedProjects()).toEqual([]);
});

it("場所を替えると、中の会話が全部ついて行き、許可は毎回聞くに戻り、設定と名前は残る", async () => {
  nameProject("D:/one", "一つ目");
  const { id } = savedProject("D:/one")!;
  localStorage.setItem(preferenceKey("D:/one")!, '{"prWriting":true}');
  localStorage.setItem(projectStartKey("D:/one")!, '{"permission":"fullAuto"}');
  await open({ ...a, autoLevel: "full", autoMode: true }, { ...b, autoLevel: "tools" }, c);
  saveScope(key("D:/one"));
  await manage();
  seen.folder = "E:/moved";
  await act1("D:/one", "move");
  expect(seen.asked.at(-1)).toMatch(/D:\/one[\s\S]*E:\/moved/);
  expect(loadOffices().map((o) => [o.id, o.workspace, o.autoLevel])).toEqual([
    ["a", "E:/moved", "ask"], ["b", "E:/moved", "ask"], ["c", "D:/two", c.autoLevel]]);
  expect(seen.host!.getOffice()!.workspace).toBe("E:/moved");
  expect(seen.host!.getRun()!.log[0].text).toBe("返事a");
  expect(savedProject("E:/moved")).toMatchObject({ id, name: "一つ目" });
  expect(readScope()).toBe(key("E:/moved"));
  expect(localStorage.getItem(preferenceKey("E:/moved")!)).toBe('{"prWriting":true}');
  expect(localStorage.getItem(projectStartKey("E:/moved")!)).toBe('{"permission":"ask"}');
  // もう使われている場所には替えない。
  seen.folder = "D:/TWO";
  await act1("E:/moved", "move");
  expect(row("E:/moved").querySelector("[role=alert]")!.textContent).toContain("別のプロジェクト");
  expect(loadOffices()[0].workspace).toBe("E:/moved");
});

it("会話の無いプロジェクトに絞った記録が残っていても、新しい会話はいまのプロジェクトから始まる", async () => {
  registerProject("D:/empty", "空");
  saveScope(key("D:/empty"));
  await open(a, c);
  expect(host.querySelector<HTMLSelectElement>("[data-project-scope]")!.value).toBe("");
  await act(async () => { createChat.current!(); });
  expect(seen.setup!.folder).toBe("D:/one");
});

it("外した場所で名前を付けて始めると、その名前で並ぶ。戻した会話は、絞り込みに隠れない", async () => {
  nameProject("D:/one", "一つ目");
  active = "c";
  await open(c, a, make("z", "D:/zero"));
  await manage();
  await act1("D:/one", "remove");
  await write(host.querySelector<HTMLSelectElement>("[data-project-scope]")!, key("D:/two"));
  await click(dialog()!.querySelector("details button"));
  expect(readScope()).toBe("");
  expect(names()).toContain("会話a");
  await act1("D:/one", "remove");
  await act(async () => { createChat.current!(); });
  await act(async () => { seen.setup!.onCreate(make("n", "D:/one"), "新しい名前"); });
  expect(savedProject("D:/one")?.name).toBe("新しい名前");
});

it("外したままの前の会話があるプロジェクトは、先に戻すまで場所を替えない", async () => {
  await open(c, a);
  await manage();
  await act1("D:/one", "remove");
  expect(saveOffices([...loadOffices(), b])).toBe(true);
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(<OfficeView active settings={loadSettings()} createChat={createChat} />));
  await wait(450);
  await manage();
  seen.folder = "E:/moved";
  await act1("D:/one", "move");
  expect(row("D:/one").querySelector("[role=alert]")!.textContent).toContain("一覧から外したまま");
  expect(loadOffices().map((o) => o.workspace)).toEqual(["D:/two", "D:/one"]);
});

it("別フォルダから戻した会話があっても、つながりを外すと伝えて場所を替えられる。使用中の別フォルダがあるときは、会話の名前を出して止める", async () => {
  const pair = { root: "D:/trees/x", workspace: "D:/trees/x", source: "D:/one", branch: "unicrew/x" };
  await open(c, { ...a, parkedWorktree: pair } as Office);
  await manage();
  seen.folder = "E:/moved";
  await act1("D:/one", "move");
  expect(seen.asked.at(-1)).toContain("別フォルダへ戻るボタン");
  expect(loadOffices()[1]).toMatchObject({ id: "a", workspace: "E:/moved" });
  expect(loadOffices()[1].parkedWorktree).toBeUndefined();
  await act(async () => root.unmount());
  localStorage.clear();
  await open(c, { ...a, workspace: "D:/trees/x", worktree: { root: "D:/trees/x", source: "D:/one", branch: "unicrew/x" } } as Office);
  await manage();
  await act1("D:/one", "move");
  expect(row("D:/one").querySelector("[role=alert]")!.textContent).toContain("会話a");
});

it("片付けの控えを残す設定なら、別フォルダを先に会話から外すよう、会話の名前を出して案内する", async () => {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({ worktreeCleanup: { removed: true } }));
  await open(c, { ...a, parkedWorktree: { root: "D:/trees/x", workspace: "D:/trees/x", source: "D:/one", branch: "unicrew/x" } } as Office);
  await manage();
  seen.folder = "E:/moved";
  await act1("D:/one", "move");
  expect(row("D:/one").querySelector("[role=alert]")!.textContent).toMatch(/会話a.*元に戻した別フォルダを会話から外す/);
  // 変えられないと分かっているときは、場所を選ばせたり確かめたりしない
  expect(seen.asked).toEqual([]);
  expect(loadOffices()[1]).toMatchObject({ workspace: "D:/one", parkedWorktree: { branch: "unicrew/x" } });
});

it("終わった「作業場所のコマンド」の記録が残っていても、状態を確かめ直してから場所を替える", async () => {
  await open(c, a);
  localStorage.setItem(PROJECT_JOBS, JSON.stringify([{ target: { id: "a", name: "会話a", workspace: "D:/one", root: null, branch: null },
    record: { jobId: "cccccccc-cccc-cccc-cccc-cccccccccccc", scriptId: "list", revision: "b".repeat(64), startedAt: 1, phase: "running", exitCode: null } }]));
  await manage();
  seen.folder = "E:/moved";
  await act1("D:/one", "move");
  expect(row("D:/one").querySelector("[role=alert]")!.textContent).toContain("作業場所のコマンド");
  expect(loadOffices()[1].workspace).toBe("D:/one");
  seen.refresh = () => localStorage.removeItem(PROJECT_JOBS);
  await act1("D:/one", "move");
  expect(loadOffices()[1].workspace).toBe("E:/moved");
});

it("記録を保存できないときは、場所を変えたとは言わない", async () => {
  await open(a);
  registerProject("D:/empty", "空");
  await manage();
  seen.folder = "E:/moved";
  const real = Storage.prototype.setItem;
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
    if (k.endsWith("v1.projects")) throw new Error("full");
    real.call(this, k, v);
  });
  await act1("D:/empty", "move");
  spy.mockRestore();
  expect(row("D:/empty").querySelector("[role=alert]")!.textContent).toContain("保存できません");
  expect(vi.mocked(showToast).mock.calls.some(([text]) => text.includes("場所を変えました"))).toBe(false);
});

it("ボタンはどのプロジェクトの物か分かり、名前を変えている間は出さない。ドライブの直下には名前を付けられない", async () => {
  await open(a, make("r", "E:/"));
  await manage();
  const button = row("D:/one").querySelector("[data-project-action=rename]")!;
  expect(button.getAttribute("aria-label")).toContain("one");
  await click(button);
  expect(row("D:/one").querySelector("[data-project-action]")).toBeNull();
  const drive = dialog()!.querySelectorAll<HTMLElement>("[data-project]");
  const top = [...drive].find((e) => e.textContent!.includes("E:/"))!;
  expect(top.querySelector<HTMLButtonElement>("[data-project-action=rename]")!.disabled).toBe(true);
  expect(top.textContent).toContain("ドライブの直下");
});

it("作業中の会話があるときは、場所を替えず、外しもしない", async () => {
  await open(c, a, b);
  const busy = { ...emptyRun(b), busy: true };
  localStorage.setItem("unicrew.projects.run.v1.b", JSON.stringify(busy));
  await manage();
  seen.folder = "E:/moved";
  await act1("D:/one", "move");
  expect(row("D:/one").querySelector("[role=alert]")!.textContent).toContain("作業中の会話");
  await act1("D:/one", "remove");
  expect(row("D:/one").querySelector("[role=alert]")!.textContent).toContain("作業中の会話");
  expect(loadOffices().map((o) => o.workspace)).toEqual(["D:/two", "D:/one", "D:/one"]);
  expect(closedProjects()).toEqual([]);
});
