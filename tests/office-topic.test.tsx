import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { arrangement, keepReceipt, lastReceipt, listKey, markRead, moveFolds, revise, storedActivity } from "@/lib/office/conversation-list";
import { emptyRun, step } from "@/lib/office/engine";
import { loadOffices, loadRun, PROJECTS_KEY, saveActiveOfficeId, saveOffices, saveRun } from "@/lib/office/store";
import { buildOffice, OFFICE_TEMPLATES } from "@/lib/office/templates";
import type { Office } from "@/lib/office/types";
import { loadSettings, saveSettings } from "@/lib/storage";
import { projectProposal } from "@/lib/office/project-tools";
import { worktreeBranch, type WorktreeOptions } from "@/lib/worktree";

const seen = vi.hoisted(() => ({
  host: null as null | import("@/lib/office/runner").RunnerHost,
  desk: null as null | { projectReview?: React.ReactNode; stopKey?: boolean; setText: (text: string) => void; onFork?: (id: string) => Promise<void>;
    onSide?: (original: string, draft: string) => Promise<void> },
  side: null as null | { onSeparate: (name: string, options: WorktreeOptions) => void },
  company: null as null | { office: Office; onChange: (next: Office) => void; onDeleteOffice: () => void },
  setup: null as null | { folder?: string; topic?: string; onCreate: (office: unknown) => void },
}));
vi.mock("@/components/office/OfficePanels", async (original) => ({
  ...await original<typeof import("@/components/office/OfficePanels")>(),
  BossDesk: (props: NonNullable<typeof seen.desk>) => { seen.desk = props; return props.projectReview; },
  OfficeSide: (props: NonNullable<typeof seen.side>) => { seen.side = props; return null; },
}));
vi.mock("@/lib/tauri", async (original) => ({
  ...await original<typeof import("@/lib/tauri")>(),
  createWorktree: async (_folder: string, id: string, options: WorktreeOptions) =>
    ({ path: "D:/trees/" + id, workspace: "D:/trees/" + id, branch: worktreeBranch(id, options) }),
}));
vi.mock("@/components/office/OfficeDialogs", async (original) => ({
  ...await original<typeof import("@/components/office/OfficeDialogs")>(),
  CompanyPanel: (props: NonNullable<typeof seen.company>) => { seen.company = props; return null; },
  OfficeSetup: (props: NonNullable<typeof seen.setup>) => { seen.setup = props; return null; },
}));
vi.mock("@/lib/office/runner", async (original) => {
  const real = await original<typeof import("@/lib/office/runner")>();
  return { ...real, OfficeRunner: class extends real.OfficeRunner {
    constructor(...args: ConstructorParameters<typeof real.OfficeRunner>) { super(...args); seen.host = args[0]; }
  } };
});
vi.mock("@/lib/toast", () => ({ showToast: vi.fn() }));
vi.mock("@/lib/ask-user", () => ({ askUser: vi.fn(async () => true) }));
import OfficeView from "@/components/office/OfficeView";

const source: Office = { ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "元の会話", workspace: "D:/one", now: 1000 }), id: "source" };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const createChat = React.createRef<(folder?: string, topic?: string) => boolean>();

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  localStorage.clear();
  seen.desk = seen.setup = seen.side = seen.host = null;
  saveSettings({ ...loadSettings(), conversationTools: true, projectTools: true });
  expect(saveOffices([source])).toBe(true);
  saveActiveOfficeId(source.id);
  loadRun(source);
  const run = emptyRun(source);
  run.log.push({ id: "ask", kind: "boss", instruction: true, staffId: null, text: "宿を調べて", at: 1001 },
    { id: "reply", kind: "lead", staffId: null, text: "調べました", at: 1002 });
  expect(saveRun(run)).toBe(true);
  revise(arrangement(source), { topic: "旅行", tags: ["宿"], unread: true });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<OfficeView active settings={loadSettings()} createChat={createChat} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const added = () => loadOffices().filter((o) => o.id !== source.id);
const marks = () => added().map((o) => arrangement(o).value);

it.each(["返事", "別のフォルダ"])("%sで分けた会話は、元の話題だけを引き継ぐ", async (from) => {
  await act(async () => {
    if (from === "返事") await seen.desk!.onFork!("reply");
    else seen.side!.onSeparate("分けた会話", { prefix: "unicrew", directory: undefined });
  });
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  expect(marks()).toEqual([{ topic: "旅行" }]);
});

it("別の相談は元の話題に入れない", async () => {
  await act(async () => seen.desk!.setText("/side 質問"));
  await act(async () => { await seen.desk!.onSide!("/side 質問", "質問"); });
  expect(marks()).toEqual([{}]);
});

it("話題から作ると、その話題に入る。次に開く画面には前の話題を残さない", async () => {
  const next = { ...source, id: "next", name: "次", createdAt: 2000 };
  await act(async () => { expect(createChat.current!("D:/one", "旅行")).toBe(true); });
  expect(seen.setup).toMatchObject({ folder: "D:/one", topic: "旅行" });
  await act(async () => { createChat.current!("D:/two"); });
  expect(seen.setup).toMatchObject({ folder: "D:/two", topic: undefined });
  await act(async () => { createChat.current!("D:/one", "旅行"); });
  await act(async () => { seen.setup!.onCreate(next); });
  expect(marks()).toEqual([{ topic: "旅行" }]);
});

it("戻るボタンで開いても既読になり、話題を解いた後に別の会話を開いても元に戻せる", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  const press = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click(); });
  const topics = () => loadOffices().map((o) => arrangement(o).value.topic);
  await act(async () => { createChat.current!("D:/one", "旅行"); });
  await act(async () => { seen.setup!.onCreate({ ...source, id: "next", name: "次", createdAt: 2000 }); });
  expect(arrangement(source).value.unread).toBe(true);
  await press(host.querySelector("[data-navigate=back]"));
  expect(arrangement(source).value).toEqual({ topic: "旅行", tags: ["宿"] });
  await press(host.querySelector("[data-topic-head]")!.parentElement!.querySelector(".crew-arrange"));
  await press(document.querySelector("[data-topic-remove]"));
  expect(topics()).toEqual([undefined, undefined]);
  const before = host.querySelector(".crew-projects");
  await press([...host.querySelectorAll(".crew-project")].find((e) => e.querySelector("strong")!.textContent === "次"));
  expect(host.querySelector(".crew-projects")).not.toBe(before);
  await press([...host.querySelectorAll("button")].find((b) => /^(整理を元に戻す|Undo organization)$/.test(b.textContent!)));
  expect(topics()).toEqual(["旅行", "旅行"]);
});

it("今の会話が消えて残りの会話が開いたときも、開いた会話は既読になる", async () => {
  await act(async () => { createChat.current!("D:/one"); });
  await act(async () => { seen.setup!.onCreate({ ...source, id: "next", name: "次", createdAt: 2000 }); });
  expect(arrangement(source).value.unread).toBe(true);
  expect(saveOffices([source])).toBe(true);
  await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: PROJECTS_KEY, newValue: localStorage.getItem(PROJECTS_KEY) })); });
  expect(arrangement(source).value).toEqual({ topic: "旅行", tags: ["宿"] });
});

it("別の窓で消した会話の記録は、一覧から消えたときに忘れる", async () => {
  const gone = { ...source, id: "gone", name: "消す会話", createdAt: 2000 };
  const list = (value: Office[]) => act(async () => {
    expect(saveOffices(value)).toBe(true);
    window.dispatchEvent(new StorageEvent("storage", { key: PROJECTS_KEY, newValue: localStorage.getItem(PROJECTS_KEY) }));
  });
  localStorage.setItem("unicrew.projects.run.v1.gone", JSON.stringify(emptyRun(gone)));
  await list([source, gone]);
  const kept = storedActivity(gone);
  expect(storedActivity(gone)).toBe(kept);
  await list([source]);
  expect(storedActivity(gone)).not.toBe(kept);
});

it("整理で未読が外れた会話を読んでから元に戻しても、未読には戻さない", () => {
  const before = arrangement(source);
  const after = revise(before, { ...before.value, unread: undefined, tags: ["宿", "本"] })!;
  keepReceipt({ changes: [{ before, after }], unfolded: [] });
  expect(markRead(source)).toBe(true);
  expect(lastReceipt()!.changes[0].before.value).toEqual({ topic: "旅行", tags: ["宿"] });
  keepReceipt(undefined);
});

it("畳んだ話題を改名しながら別の話題の会話も入れたとき、元の畳んだ印を控えに残す", () => {
  const row = (key: string, topic: string) => ({ revision: { key, raw: null, value: { topic } } });
  const rows = [row("a", "旅行"), row("b", "仕事")];
  const changes = rows.map(({ revision }) => ({ before: revision, value: { topic: "夏の旅" } }));
  expect(moveFolds(["旅行"], rows, changes)).toEqual({ folded: ["夏の旅"], unfolded: ["旅行"] });
});

it("会話を登録できなければ、話題も書かない", async () => {
  const next = { ...source, id: "next", name: "次", createdAt: 2000 };
  await act(async () => { createChat.current!("D:/one", "旅行"); });
  const save = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === "unicrew.projects.v1") throw new Error("quota");
    save.call(this, key, value);
  });
  await act(async () => { seen.setup!.onCreate(next); });
  expect(added()).toEqual([]);
  expect(localStorage.getItem(listKey(next))).toBeNull();
});

it("AI の話題の案は、本人が保存したときだけ付く。ほかの整理は残る", async () => {
  const office = seen.host!.getOffice()!;
  const offer = async (title: string) => {
    await act(async () => { expect(seen.host!.offerProject!(projectProposal(office, [office], { action: "topic", title })!)).toBe(true); });
  };
  const press = (text: RegExp) => act(async () => { [...host.querySelectorAll("button")].find((b) => text.test(b.textContent!))!.click(); });
  await offer("北海道");
  expect(host.textContent).toMatch(/北海道/);
  expect(host.textContent).toMatch(/(いまの話題：|Current topic: )旅行/);
  expect(arrangement(source).value.topic).toBe("旅行");
  // 案の後に整理が変われば、保存せずに知らせる。
  revise(arrangement(source), { topic: "家計", tags: ["宿"] });
  await press(/^(変更を保存|Save change)$/);
  expect(arrangement(source).value.topic).toBe("家計");
  expect(host.querySelector("[role=alert]")).toBeTruthy();
  await press(/^(見送る|Dismiss)$/);
  await offer("北海道");
  await press(/^(変更を保存|Save change)$/);
  expect(arrangement(source).value).toEqual({ topic: "北海道", tags: ["宿"] });
});

it.each(["会話の中身", "会話の一覧"])("%sを保存できない間も、開いている会話を削除できる。空いたら次の会話を保存できる", async (what) => {
  const next = { ...source, id: "next", name: "次", createdAt: 2000 };
  const wait = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
  const opened = () => seen.host!.getRun()!.officeId;
  const alert = () => host.querySelector(".office-save-alert");
  await act(async () => { createChat.current!("D:/one"); });
  await act(async () => { seen.setup!.onCreate(next); });
  await act(async () => { ([...host.querySelectorAll(".crew-project")].find((e) => e.querySelector("strong")!.textContent === "元の会話") as HTMLElement).click(); });
  expect(opened()).toBe("source");
  const grow = (text: string) => act(async () => { const run = seen.host!.getRun()!;
    seen.host!.setRun({ ...run, log: [...run.log, { id: "big" + text.length, kind: "lead", staffId: null, text, at: 2000 }] }); });
  // 実物と同じく、入る量に上限のある保存場所にする
  await grow("あ".repeat(3000));
  await wait(450);
  const size = () => Object.keys(localStorage).reduce((sum, key) => sum + key.length + localStorage.getItem(key)!.length, 0);
  const cap = size() + (what === "会話の中身" ? 500 : 0);
  const save = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (size() - (this.getItem(key)?.length ?? -key.length) + value.length > cap) throw new DOMException("full", "QuotaExceededError");
    save.call(this, key, value);
  });
  await act(async () => { host.querySelector<HTMLElement>("button:is([aria-label='会話とプロジェクトの設定'],[aria-label='Conversation and project settings'])")!.click(); });
  if (what === "会話の中身") await grow("い".repeat(4000));
  else await act(async () => { seen.company!.onChange({ ...seen.company!.office, name: "長い名前".repeat(400) }); });
  await wait(450);
  expect(alert()).toBeTruthy();
  if (what === "会話の中身") {
    // 保存できていない内容を失わないよう、別の会話には切り替えない
    await act(async () => { ([...host.querySelectorAll(".crew-project")].find((e) => e.querySelector("strong")!.textContent === "次") as HTMLElement).click(); });
    expect(opened()).toBe("source");
  }
  expect(loadOffices().map((o) => o.name).sort()).toEqual(["元の会話", "次"].sort());

  await act(async () => { seen.company!.onDeleteOffice(); });
  await wait(20);
  expect(opened()).toBe("next");
  expect(loadOffices().map((o) => o.id)).toEqual(["next"]);
  expect(localStorage.getItem("unicrew.projects.run.v1.source")).toBeNull();
  expect(alert()).toBeNull();
  await grow("う".repeat(2000));
  await wait(450);
  expect(alert()).toBeNull();
  expect(localStorage.getItem("unicrew.projects.run.v1.next")).toContain("う".repeat(2000));
});
it("担当に直接頼んだ会話でも、その担当が許可を待つ間に止められる", async () => {
  const office = seen.host!.getOffice()!;
  const member = office.staff.find((s) => !s.lead)!;
  const working = step(emptyRun(office), office, { t: "direct", staffId: member.id, text: "頼む", at: 2000 }).run;
  const asking = step(working, office, { t: "agent", staffId: member.id, at: 2001,
    ev: { kind: "permission_request", request_id: "r", tool_name: "Bash", input: { command: "del a" } } }).run;
  const stop = () => host.querySelector<HTMLElement>("[data-stop]")!;
  const escape = () => act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  const hint = async () => {
    const rects = vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    await act(async () => { stop().dispatchEvent(new MouseEvent("pointerover", { bubbles: true })); await new Promise((done) => setTimeout(done, 650)); });
    const text = document.querySelector("[role=tooltip]")!.textContent;
    await act(async () => { stop().dispatchEvent(new MouseEvent("pointerout", { bubbles: true })); });
    rects.mockRestore();
    return text;
  };
  // 主の会話でも、作業中だけ Esc と案内する
  await act(async () => { seen.host!.setRun(working); });
  expect(seen.desk!.stopKey).toBe(true);
  await act(async () => { seen.host!.setRun(asking); });
  expect(seen.desk!.stopKey).toBe(false);
  await act(async () => { host.querySelectorAll<HTMLElement>(".crew-agent-row")[1].click(); });
  // 許可を待つ間は Esc では止まらないので、Esc と案内しない
  expect(stop().hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(await hint()).not.toContain("Esc");
  await escape();
  expect(seen.host!.getRun()).toBe(asking);
  await act(async () => { stop().click(); });
  expect(seen.host!.getRun()).toMatchObject({ permissions: [], awaiting: [] });
  // 作業中は Esc で止まり、そう案内する
  await act(async () => { seen.host!.setRun(working); });
  expect(stop().getAttribute("aria-keyshortcuts")).toBe("Escape");
  expect(await hint()).toContain("Esc");
  await escape();
  expect(seen.host!.getRun()).toMatchObject({ busy: false, awaiting: [] });
});

it("返事の文が届いて、まだ描いていない間に押した Esc でも止まる。許可の求めが届いた後なら止めない", async () => {
  const office = seen.host!.getOffice()!;
  const lead = office.staff.find((s) => s.lead)!;
  const working = step(emptyRun(office), office, { t: "boss", text: "頼む", at: 2000 }).run;
  const then = (ev: Parameters<typeof step>[2] extends infer I ? I extends { ev: infer E } ? E : never : never) =>
    step(working, office, { t: "agent", staffId: lead.id, at: 2001, ev }).run;
  // 届いてから描くまでの間に押す
  const press = (run: typeof working) => act(async () => {
    seen.host!.setRun(run);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  await act(async () => { seen.host!.setRun(working); });
  const asking = then({ kind: "permission_request", request_id: "r", tool_name: "Bash", input: { command: "del a" } });
  await press(asking);
  expect(seen.host!.getRun()).toBe(asking);
  await act(async () => { seen.host!.setRun(working); });
  await press(then({ kind: "assistant_text", text: "途中の文" }));
  expect(seen.host!.getRun()).toMatchObject({ busy: false });
  expect(seen.host!.getRun()!.log.find((m) => m.kind === "lead")).toMatchObject({ text: "途中の文", stopped: true });
});
