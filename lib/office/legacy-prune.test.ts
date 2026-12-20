// 「AIオフィスの記録」の片付け。いまの会話へ全部写った前の版の記録だけを消し、確かめられない分は残す。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRun } from "./engine";
import { __resetStoreForTest, OFFICES_KEY, PROJECT_RUN, PROJECTS_KEY, RUN_PREFIX, pruneLegacyRecords, saveOffices } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office, OfficeRun } from "./types";

const make = (id: string): Office => ({ ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "会話" + id, workspace: "D:/one", now: 1 }), id });
const [a, b, c] = [make("a"), make("b"), make("c")];
const member = (o: Office) => o.staff.find((s) => !s.lead)!.id;
// 前の版の「いま」。本人とのやり取り・AI とのやり取り・相談・成果物を1つずつ持つ
const older = (o: Office, extra: Partial<OfficeRun> = {}): OfficeRun => ({
  ...emptyRun(o),
  log: [{ id: "m1", kind: "boss", staffId: null, text: "依頼", at: 1 }, { id: "m2", kind: "lead", staffId: null, text: "返事", at: 2 }],
  threads: { [member(o)]: [{ id: "t1", role: "out", text: "担当の返事", at: 3 } as never] },
  inbox: [{ id: "q1", text: "相談" } as never],
  deliveries: [{ id: "d1", artifact: { target: "out.md" } } as never],
  ...extra,
});
const put = (key: string, value: unknown) => localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
const legacyRows = () => JSON.parse(localStorage.getItem(OFFICES_KEY)!) as { id?: string }[];

beforeEach(() => { localStorage.clear(); __resetStoreForTest(); });
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe("前の版の記録の片付け", () => {
  it("新しい一覧がまだ無い（前の版の一覧を直接読んでいる）ときは何も消さない", () => {
    put(OFFICES_KEY, [a]);
    put(RUN_PREFIX + "a", older(a));
    expect(pruneLegacyRecords()).toBeNull();
    expect(localStorage.getItem(RUN_PREFIX + "a")).not.toBeNull();
  });

  it("全部写った記録と、その一覧の行だけを消す。まだ写していない・自分の保存が無い会話・読めない行・控えは残す。2回目は0件", () => {
    const broken = { id: "x", staff: null };
    put(OFFICES_KEY, [a, b, c, broken]);
    // a: 新しい保存に全部ある（その後のやり取りも足されている）→ 消す
    put(RUN_PREFIX + "a", older(a));
    expect(saveOffices([a, b])).toBe(true);
    put(PROJECT_RUN + "a", older(a, { log: [...older(a).log, { id: "m3", kind: "boss", staffId: null, text: "続き", at: 4 }] }));
    // b: 新しい一覧にあるが、自分の保存がまだ無い（前の版の記録を読んでいる）→ 残す
    put(RUN_PREFIX + "b", older(b));
    // c: 新しい一覧にまだ無い（取り込み前）→ 残す
    put(RUN_PREFIX + "c", older(c));
    put(RUN_PREFIX + "a.broken", "{");
    put("unicrew.projects.imported.v1", { a: "", b: "", c: "" });
    const result = pruneLegacyRecords();
    expect(result).toEqual({ removed: ["a"], kept: 2 });
    expect(localStorage.getItem(RUN_PREFIX + "a")).toBeNull();
    expect(localStorage.getItem(RUN_PREFIX + "b")).not.toBeNull();
    expect(localStorage.getItem(RUN_PREFIX + "c")).not.toBeNull();
    expect(localStorage.getItem(RUN_PREFIX + "a.broken")).toBe("{");
    expect(localStorage.getItem("unicrew.projects.imported.v1")).not.toBeNull();
    expect(legacyRows()).toEqual(JSON.parse(JSON.stringify([b, c, broken])));
    expect(localStorage.getItem(PROJECT_RUN + "a")).toContain("続き");
    expect(pruneLegacyRecords()).toEqual({ removed: [], kept: 2 });
  });

  it.each([
    ["新しい保存が {}", "{}"],
    ["新しい保存が null", "null"],
    ["新しい保存が読めない", "{"],
  ])("%s のときは残す", (_name, raw) => {
    put(OFFICES_KEY, [a]);
    put(RUN_PREFIX + "a", older(a));
    expect(saveOffices([a])).toBe(true);
    put(PROJECT_RUN + "a", raw);
    expect(pruneLegacyRecords()?.removed).toEqual([]);
    expect(localStorage.getItem(RUN_PREFIX + "a")).not.toBeNull();
  });

  it.each([
    ["本人とのやり取り", (r: OfficeRun) => ({ ...r, log: [...r.log, { id: "m9", kind: "boss" as const, staffId: null, text: "前の版で進めた", at: 9 }] })],
    ["AI とのやり取りだけ", (r: OfficeRun) => ({ ...r, threads: { ...r.threads, x: [{ id: "t9", role: "out", text: "前の版の返事", at: 9 } as never] } })],
    ["相談", (r: OfficeRun) => ({ ...r, inbox: [...r.inbox, { id: "q9", text: "前の版の相談" } as never] })],
    ["成果物", (r: OfficeRun) => ({ ...r, deliveries: [...r.deliveries, { id: "d9", artifact: { target: "b.md" } } as never] })],
    ["下書き", (r: OfficeRun) => ({ ...r, staff: { ...r.staff, [member(a)]: { ...r.staff[member(a)], draft: "送っていない下書き" } } })],
    // 新しい側の本人の発言に同じ語があっても、下書きが写った証拠にはしない
    ["下書き（同じ語が新しい側の発言にある）", (r: OfficeRun) => ({ ...r, staff: { ...r.staff, [member(a)]: { ...r.staff[member(a)], draft: "依頼" } } })],
    ["確認の依頼", (r: OfficeRun) => ({ ...r, approval: { id: "a7", staffId: member(a), title: "公開前チェック", body: "公開日は1月15日でよいですか？", file: null, at: 9 } })],
    ["相談への返事（同じ番号で返事だけ後から付いた）", (r: OfficeRun) => ({ ...r, inbox: [{ id: "q1", text: "相談", reply: "公表は1月15日です", replyAt: 9 } as never] })],
    ["預かっている指示", (r: OfficeRun) => ({ ...r, pending: ["【利用者から】\n前の版で預けた指示"] })],
    ["止めた後に再開できる指示（第41回の指摘）", (r: OfficeRun) => ({ ...r, pausedRequests: [{ text: "日報を直してから送ってください", target: "t", at: 9 }] })],
    ["返事に付いた作業の記録（第38回の指摘）", (r: OfficeRun) => ({ ...r, log: r.log.map((m) => m.id === "m2" ? { ...m, work: { ms: 5, tools: [{ text: "Read README.md", error: false }] } } as never : m) })],
  ])("取り込んだ後に前の版で進めた分（%s）があれば残す", (_name, grow) => {
    put(OFFICES_KEY, [a]);
    put(RUN_PREFIX + "a", grow(older(a)));
    expect(saveOffices([a])).toBe(true);
    put(PROJECT_RUN + "a", older(a));
    expect(pruneLegacyRecords()?.removed).toEqual([]);
    expect(localStorage.getItem(RUN_PREFIX + "a")).not.toBeNull();
  });

  it("確認の依頼の見せるファイル・相談の返事の時刻まで同じときだけ写ったとみなす（第37回の指摘）", () => {
    const card = { id: "a1", staffId: member(a), title: "原稿確認", body: "ご確認ください", file: "draft.html", at: 9 };
    const q = { id: "q1", text: "相談", reply: "同じ返事", replyAt: 4 } as never;
    put(OFFICES_KEY, [a]);
    put(RUN_PREFIX + "a", { ...older(a), approval: card, inbox: [q] });
    expect(saveOffices([a])).toBe(true);
    // ファイルだけ違う
    put(PROJECT_RUN + "a", { ...older(a), approval: { ...card, file: null }, inbox: [q] });
    expect(pruneLegacyRecords()?.removed).toEqual([]);
    // 返事の時刻だけ違う
    put(PROJECT_RUN + "a", { ...older(a), approval: card, inbox: [{ ...(q as object), replyAt: 5 }] });
    expect(pruneLegacyRecords()?.removed).toEqual([]);
    // 全部同じなら消す
    put(PROJECT_RUN + "a", { ...older(a), approval: card, inbox: [q] });
    expect(pruneLegacyRecords()?.removed).toEqual(["a"]);
  });

  it("前の版が開いただけで足した知らせは数えない。読み戻せる巻き戻しの控えにある分は写っているとみなす", () => {
    put(OFFICES_KEY, [a]);
    const base = older(a);
    put(RUN_PREFIX + "a", { ...base, log: [...base.log, { id: "s1", kind: "system", staffId: null, text: "開き直しました", at: 5 }] });
    expect(saveOffices([a])).toBe(true);
    put(PROJECT_RUN + "a", { ...base, log: base.log.slice(0, 1), rewind: { at: 6, files: "unchanged", before: { log: base.log } } });
    expect(pruneLegacyRecords()?.removed).toEqual(["a"]);
  });

  it("読み戻せない巻き戻しの控え（時刻やファイルの状態が無い）を根拠にしない", () => {
    put(OFFICES_KEY, [a]);
    const base = older(a);
    put(RUN_PREFIX + "a", base);
    expect(saveOffices([a])).toBe(true);
    put(PROJECT_RUN + "a", { ...base, log: base.log.slice(0, 1), rewind: { before: { log: base.log } } });
    expect(pruneLegacyRecords()?.removed).toEqual([]);
    expect(localStorage.getItem(RUN_PREFIX + "a")).not.toBeNull();
  });

  it("同じ番号でも発言の中身が違えば残す", () => {
    put(OFFICES_KEY, [a]);
    const base = older(a);
    put(RUN_PREFIX + "a", { ...base, log: [base.log[0], { ...base.log[1], text: "前の版で書き換わった返事" }] });
    expect(saveOffices([a])).toBe(true);
    put(PROJECT_RUN + "a", base);
    expect(pruneLegacyRecords()?.removed).toEqual([]);
  });

  it("前の版の一覧に無い記録は残す", () => {
    put(OFFICES_KEY, []);
    expect(saveOffices([a])).toBe(true);
    put(RUN_PREFIX + "a", older(a));
    put(PROJECT_RUN + "a", older(a));
    expect(pruneLegacyRecords()?.removed).toEqual([]);
    expect(localStorage.getItem(RUN_PREFIX + "a")).not.toBeNull();
  });

  it("記録を消せなかったら一覧は書き換えない", () => {
    put(OFFICES_KEY, [a]);
    put(RUN_PREFIX + "a", older(a));
    expect(saveOffices([a])).toBe(true);
    put(PROJECT_RUN + "a", older(a));
    const list = localStorage.getItem(OFFICES_KEY);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {});
    expect(pruneLegacyRecords()).toBeNull();
    expect(localStorage.getItem(OFFICES_KEY)).toBe(list);
    expect(localStorage.getItem(RUN_PREFIX + "a")).not.toBeNull();
  });

  it("読み出しで例外が出ても投げずに null を返し、何も消さない", () => {
    put(OFFICES_KEY, [a]);
    put(RUN_PREFIX + "a", older(a));
    expect(saveOffices([a])).toBe(true);
    put(PROJECT_RUN + "a", older(a));
    const real = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key: string) {
      if (key === OFFICES_KEY) throw new DOMException("denied", "SecurityError");
      return real.call(this, key);
    });
    expect(() => pruneLegacyRecords()).not.toThrow();
    vi.restoreAllMocks();
    expect(localStorage.getItem(RUN_PREFIX + "a")).not.toBeNull();
    expect(localStorage.getItem(PROJECTS_KEY)).not.toBeNull();
  });
});
