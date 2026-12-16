import { beforeEach, expect, it, vi } from "vitest";
import { emptyRun } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { __resetStoreForTest, changeRegistration, clearRecords, closedProjects, deleteRun, importOlderConversations, loadOffices, loadRun, PROJECTS_KEY, saveOffices, saveRun } from "./store";
import { groupProjects } from "./projects";
import type { BossMessage, Office } from "./types";

const OLD_LIST = "unicrew.offices.v1";
const OLD_RUN = "unicrew.office.run.v1.";
const SEEN = "unicrew.projects.imported.v1";
const make = (id: string, workspace: string): Office =>
  ({ ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "会社" + id, workspace, now: 1 }), id });
const a = make("a", "D:/a");
const b = make("b", "D:/b");
const line = (id: string, at: number, kind: BossMessage["kind"] = "boss"): BossMessage => ({ id, kind, at, text: "話 " + id, staffId: null });

/** 0.9.3 の保存：旧一覧と旧「いま」だけを書く。 */
const oldList = (list: Office[]) => localStorage.setItem(OLD_LIST, JSON.stringify(list));
const oldRun = (office: Office, log: BossMessage[]) =>
  localStorage.setItem(OLD_RUN + office.id, JSON.stringify({ ...emptyRun(office), log }));
/** 0.10.0 の起動。画面は読んだ一覧をすぐ保存する。 */
function start() {
  __resetStoreForTest();
  importOlderConversations((name) => name + "（前の版で進めた分）");
  const list = loadOffices();
  expect(saveOffices(list)).toBe(true);
  return list;
}
const names = () => loadOffices().map((o) => o.name);
const text = (office: Office) => loadRun(office).log.map((m) => m.id);
function talk(office: Office, id: string, at: number) {
  const run = loadRun(office);
  expect(saveRun({ ...run, log: [...run.log, line(id, at)] })).toBe(true);
}
function remove(id: string) {
  clearRecords(id);
  expect(saveOffices(loadOffices().filter((o) => o.id !== id))).toBe(true);
  deleteRun(id);
}
const dump = () => Object.fromEntries(Object.keys(localStorage).sort().map((k) => [k, localStorage.getItem(k)]));

beforeEach(() => { localStorage.clear(); __resetStoreForTest(); });

it("会社が無いまま一度上げた人が、戻して作った会社を次に上げたとき一覧に出す", () => {
  expect(start()).toEqual([]);
  expect(localStorage.getItem(PROJECTS_KEY)).toBe("[]");
  oldList([a]);
  oldRun(a, [line("1", 10)]);
  const [shown] = start();
  expect(shown).toMatchObject({ id: "a", name: "会社a" });
  expect(text(shown)).toEqual(["1"]);
  const before = dump();
  start();
  expect(dump()).toEqual(before);
});

it("両方の版で進めた会話は、どちらも残して別の会話にする。旧記録は変えず、何度起動しても増えない", () => {
  oldList([a, b]);
  oldRun(a, [line("1", 10)]);
  start();
  talk(loadOffices()[0], "new", 20);
  // 前の版に戻して進め、また上げる
  oldRun(a, [line("1", 10), line("old", 30)]);
  const kept = [localStorage.getItem(OLD_LIST), localStorage.getItem(OLD_RUN + "a")];
  const list = start();
  expect(names().sort()).toEqual(["会社a", "会社a（前の版で進めた分）", "会社b"]);
  expect(text(list.find((o) => o.id === "a")!)).toEqual(["1", "new"]);
  const extra = list.find((o) => o.name.endsWith("進めた分）"))!;
  expect(text(extra)).toEqual(["1", "old"]);
  expect(extra.id).toMatch(/^[0-9a-f]{24}$/);
  const before = dump();
  start();
  start();
  expect(dump()).toEqual(before);
  expect([localStorage.getItem(OLD_LIST), localStorage.getItem(OLD_RUN + "a")]).toEqual(kept);
  // 足した会話を消したら戻さない。さらに前の版で進めたら、その分は足す
  remove(extra.id);
  expect(start()).toHaveLength(2);
  oldRun(a, [line("1", 10), line("old", 30), line("old2", 40)]);
  expect(start()).toHaveLength(3);
});

it("新しい側でまだ何もしていない会話は、足さずに続きがそのまま出る", () => {
  oldList([a]);
  oldRun(a, [line("1", 10)]);
  start();
  oldRun(a, [line("1", 10), line("2", 20)]);
  const list = start();
  expect(list).toHaveLength(1);
  expect(text(list[0])).toEqual(["1", "2"]);
});

it("前の版で開いただけ（知らせが増える・先頭が削られる）なら、進んだと読まない", () => {
  const log = Array.from({ length: 40 }, (_, i) => line(String(i), i + 1));
  oldList([a]);
  oldRun(a, log);
  start();
  talk(loadOffices()[0], "new", 100);
  oldRun(a, [...log.slice(1), line("restart", 200, "system")]);
  expect(start()).toHaveLength(1);
});

it("本人が消した会話と、登録を外したプロジェクトは戻さない", () => {
  oldList([a, b]);
  oldRun(a, [line("1", 10)]);
  start();
  remove("a");
  const visible = loadOffices();
  expect(changeRegistration(visible, groupProjects(visible)[0], false)).toEqual([]);
  expect(start()).toEqual([]);
  expect(start()).toEqual([]);
  expect(closedProjects()!.flatMap((p) => p.conversations.map((o) => o.id))).toEqual(["b"]);
  // 外した後に前の版で進めた分は、外した登録を変えずに別の会話として出す
  oldRun(b, [line("b1", 50)]);
  expect(start().map((o) => o.name)).toEqual(["会社b（前の版で進めた分）"]);
  expect(closedProjects()!.flatMap((p) => p.conversations.map((o) => o.id))).toEqual(["b"]);
  expect(start()).toHaveLength(1);
});

it("本人が消した会話は、控えを書けないまま閉じても戻さず、前の版の一覧にも残さない", () => {
  oldList([a, b]);
  oldRun(a, [line("1", 10)]);
  oldRun(b, [line("b1", 10)]);
  start();
  localStorage.removeItem(SEEN);
  const kept = localStorage.getItem(OLD_RUN + "b");
  remove("a");
  expect(localStorage.getItem(OLD_LIST)).toBe(JSON.stringify([b]));
  expect(localStorage.getItem(OLD_RUN + "a")).toBeNull();
  expect(localStorage.getItem(OLD_RUN + "b")).toBe(kept);
  expect(start().map((o) => o.id)).toEqual(["b"]);
  // 前の版の一覧が読めないときは、一覧には触れずに記録だけを消す
  localStorage.setItem(OLD_LIST, "{");
  clearRecords("b");
  expect(localStorage.getItem(OLD_LIST)).toBe("{");
  expect(localStorage.getItem(OLD_RUN + "b")).toBeNull();
});

it("会話を消す途中、一覧から外す前に閉じても、中身の無い会話として開き、続きを話せて、もう一度消せる", () => {
  oldList([a, b]);
  oldRun(a, [line("1", 10)]);
  start();
  talk(loadOffices().find((o) => o.id === "a")!, "new", 20);
  talk(loadOffices().find((o) => o.id === "b")!, "other", 20);
  clearRecords("a");
  expect(start().map((o) => o.id)).toEqual(["a", "b"]);
  const left = loadOffices()[0];
  expect(text(left)).toEqual([]);
  expect(loadRun(left)).toEqual(emptyRun(left));
  talk(left, "again", 30);
  expect(text(left)).toEqual(["again"]);
  remove("a");
  expect(start().map((o) => o.id)).toEqual(["b"]);
  expect(text(loadOffices()[0])).toEqual(["other"]);
});

it("控えの無い保存：一覧に無い会社は一度だけ足し、旧側だけに新しいやり取りがある会話だけを分ける", () => {
  const c = make("c", "D:/c");
  oldList([a, b, c]);
  oldRun(a, [line("1", 10)]);
  oldRun(b, [line("1", 10)]);
  expect(saveOffices([{ ...a, legacy: true }, { ...b, legacy: true }])).toBe(true);
  talk(a, "new", 20);
  talk(b, "new", 20);
  localStorage.setItem("unicrew.projects.run.v1.a", JSON.stringify({ ...emptyRun(a), log: [line("1", 10), line("new", 20)] }));
  oldRun(b, [line("1", 10), line("old", 30)]);
  expect(localStorage.getItem(SEEN)).toBeNull();
  start();
  expect(names().sort()).toEqual(["会社a", "会社b", "会社b（前の版で進めた分）", "会社c"]);
  remove("c");
  expect(start()).toHaveLength(3);
});

it("保存できないときは何も足さず、消した物とも覚えない。空きができたら足す", () => {
  oldList([a]);
  oldRun(a, [line("1", 10)]);
  start();
  talk(loadOffices()[0], "new", 20);
  oldList([a, b]);
  oldRun(a, [line("1", 10), line("old", 30)]);
  const before = dump();
  const original = Storage.prototype.setItem;
  for (const blocked of [PROJECTS_KEY, "unicrew.projects.run.v1."]) {
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
      if (k.startsWith(blocked)) throw new Error("full");
      original.call(this, k, v);
    });
    try {
      __resetStoreForTest();
      importOlderConversations((name) => name + "+");
    } finally { full.mockRestore(); }
    if (blocked === PROJECTS_KEY) expect(dump()).toEqual(before);
    else expect(names()).toEqual(["会社a", "会社b"]);
  }
  expect(start()).toHaveLength(3);
});

it("壊れた新しい一覧には、取り込みでも書かない", () => {
  oldList([a]);
  localStorage.setItem(PROJECTS_KEY, "{");
  __resetStoreForTest();
  expect(importOlderConversations((name) => name)).toBe(false);
  expect(localStorage.getItem(PROJECTS_KEY)).toBe("{");
  expect(localStorage.getItem(SEEN)).toBeNull();
});
