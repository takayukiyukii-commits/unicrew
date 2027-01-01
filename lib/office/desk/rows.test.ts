// 端末の一覧と会話の行。PC の画面と同じ順・同じ題・同じ区分で、出してよい文だけを出す。
import { afterEach, expect, it } from "vitest";
import type { Tables } from "../../remote/desk/contract";
import { setLocale } from "../../i18n";
import { arrangement, orderChats, revise, storedActivity } from "../conversation-list";
import { projectPreferences } from "../../project-preferences";
import { loadSettings } from "../../storage";
import { emptyRun, leadOf } from "../engine";
import type { BossMessage, Office, OfficeRun } from "../types";
import { deskFixture, makeOffice } from "./desk.fixture";
import { chatRows, titleOf } from "./rows";

const KEY = "sk-ant-api03-" + "x".repeat(40);
const line = (id: string, kind: BossMessage["kind"], text: string, patch: Partial<BossMessage> = {}): BossMessage =>
  ({ id, kind, staffId: null, text, at: 10, ...patch });
const rows = (office: Office, run: OfficeRun) => Object.fromEntries(chatRows(office, run));
const table = ({ desk }: ReturnType<typeof deskFixture>, limit = 50, extra: object = {}) =>
  desk.table({ ch: "list", limit, ...extra }) as Tables["list"];

afterEach(() => { setLocale("ja"); localStorage.clear(); });

it("PC の一覧と同じ順・同じ区分で、全部の会話を出す", () => {
  const others = Array.from({ length: 300 }, (_, i) => makeOffice("c" + i, { name: "会話" + i, updatedAt: 1000 + (i * 7919) % 300,
    ...(i % 5 ? {} : { workspace: null }) }));
  const box = deskFixture(others);
  revise(arrangement(others[3]), { position: { mode: "pinned", at: 5 } });
  revise(arrangement(others[4]), { position: { mode: "archived", at: 5 } });
  revise(arrangement(others[6]), { position: { mode: "stored", at: 5 } });
  const waiting = emptyRun(others[8]);
  waiting.approval = { id: "a", staffId: leadOf(others[8])!.id, title: "確認", body: "", file: null, at: 9 };
  box.save(others[8], waiting);
  const expected = orderChats(box.offices, (office) => ({ activity: storedActivity(office), revision: arrangement(office),
    overrides: projectPreferences(office) }), loadSettings(), Date.now(), "ja");
  const { head, order, rows: shown } = table(box, 1000);
  expect(order).toEqual(expected.filter((row) => !["stored", "hidden"].includes(row.section)).map((row) => row.office.id));
  expect(order).toHaveLength(300);
  for (const row of expected) if (shown[row.office.id]) expect(shown[row.office.id].section).toBe(row.section);
  expect(order.slice(0, 2)).toEqual(["c8", "c3"]);
  expect(head).toMatchObject({ waiting: 1, more: false, counts: { waiting: 1, pinned: 1, archived: 1, stored: 1 } });
  expect(shown.c8).toMatchObject({ state: "waiting", asks: 1 });
  const first = table(box, 25);
  expect(first.order).toEqual(order.slice(0, 25));
  expect(first.head).toMatchObject({ more: true, counts: head.counts });
  expect(table(box, 50, { sections: ["stored", "hidden"] }).order).toEqual(["c6"]);
});

it("題は、本人が付けた題・いまの仕事・元の名前の順。鍵に見える題は伏せる", () => {
  const named = makeOffice("n", { name: "元の名前", userTitle: "本人の題" }), plain = makeOffice("p", { name: "元の名前" });
  const secret = makeOffice("s", { name: KEY }), empty = makeOffice("e", { name: "" });
  expect(titleOf(named, { job: "仕事の題" })).toBe("本人の題");
  expect(titleOf(plain, { job: "仕事の題" })).toBe("仕事の題");
  expect(titleOf(plain, {})).toBe("元の名前");
  expect(titleOf(secret, {})).toBe("PCでのみ表示");
  expect(titleOf(empty, {})).toBe("新しい会話");
  setLocale("en");
  expect(titleOf(secret, {})).toBe("Visible on PC only");
});

it("会話の知らせも行にする。失敗の細かい中身は出さず、次の一手だけを伝える", () => {
  const { office, run } = deskFixture();
  run.log.push(
    line("s1", "system", "担当を1人足しました"),
    line("s2", "system", "Error: ENOENT C:\\Users\\alice\\secret", { failure: "network" } as Partial<BossMessage>),
    line("s3", "system", "Invalid API key", { failure: "login" } as Partial<BossMessage>),
    line("s4", "system", "raw stop", { agentStopped: true } as Partial<BossMessage>),
    line("s5", "system", KEY),
    line("s6", "system", "巻き戻しました\n元の会話の写し", { rewindDraft: "元の文" } as Partial<BossMessage>),
  );
  const shown = rows(office, run);
  expect(shown.s1).toEqual({ kind: "note", text: "担当を1人足しました", at: 10 });
  expect(shown.s2).toMatchObject({ kind: "note", problem: true, next: "retry" });
  expect(shown.s3).toMatchObject({ kind: "note", problem: true, next: "pc", text: "AIのログインが切れています。" });
  expect(shown.s4).toMatchObject({ kind: "note", problem: true, next: "retry" });
  expect(shown.s5).toMatchObject({ kind: "note", text: "PCでのみ表示" });
  expect(shown.s6).toMatchObject({ text: "巻き戻しました" });
  expect(JSON.stringify(shown)).not.toMatch(/ENOENT|someone|Invalid API key|raw stop|sk-ant|写し/);
});

it("使用量の上限を待つ間と、途中で止まった会話を知らせる", () => {
  const { office, run } = deskFixture();
  run.log.push(line("m", "boss", "集めて"));
  expect(rows(office, { ...run, limitWait: { at: 5 } } as unknown as OfficeRun)["note:limit"]).toMatchObject({ kind: "note", text: expect.stringContaining("上限") });
  const stopped = { ...run, interruption: { workers: 0, approvals: 0, awaiting: 0, held: 0 } };
  expect(rows(office, stopped)["note:stopped"]).toMatchObject({ problem: true, next: "resume" });
  expect(rows(office, { ...stopped, busy: true })["note:stopped"]).toBeUndefined();
});

it("書いている途中の返事は、書き終えた行までを出し、鍵の断片を出さない", () => {
  const { office, run, lead } = deskFixture();
  run.busy = true;
  run.staff[lead.id].draft = "1行目です\n2行目の途中";
  expect(rows(office, run)["open:" + lead.id]).toMatchObject({ kind: "say", text: "1行目です", open: true });
  run.staff[lead.id].draft = "まだ1行目";
  expect(rows(office, run)["open:" + lead.id]).toBeUndefined();
  run.staff[lead.id].draft = "手順です\n" + KEY;
  expect(rows(office, run)["open:" + lead.id]).toBeUndefined();
});

it("長い返事は頭だけを渡し、全文は求められたときだけ渡す。絵文字の途中では切らない", () => {
  const { office, run, desk } = deskFixture();
  const text = "あ".repeat(11_999) + "😀" + "続き";
  run.log.push(line("m", "lead", text, { work: { ms: 2000, tools: [{ text: "Read a.ts" }, { text: KEY, error: true }] } } as unknown as Partial<BossMessage>));
  const row = rows(office, run).m;
  expect(row).toMatchObject({ kind: "say", cut: true, work: { ms: 2000, tools: 2, failed: 1 } });
  expect((row as { text: string }).text).toBe("あ".repeat(11_999));
  expect(desk.read("chat.text", { id: office.id, row: "m" }, () => true)).toEqual({ data: { text } });
  expect(desk.read("chat.work", { id: office.id, row: "m" }, () => true)).toEqual({ data: { lines: [{ text: "Read a.ts" }, { text: "PCでのみ表示", error: true }] } });
});

it("前の行は、見ている行より前だけを、続きの有無と一緒に渡す", async () => {
  const { office, run, desk } = deskFixture();
  for (let i = 0; i < 60; i++) run.log.push(line("m" + i, "boss", "文" + i, { at: 100 + i }));
  const shown = desk.table({ ch: "chat", id: office.id, limit: 40 }) as Tables["chat"];
  expect(shown.order[0]).toBe("m20");
  expect(shown.head.older).toBe(true);
  const older = desk.read("chat.older", { id: office.id, before: "m20", limit: 15 }, () => true) as { data: { order: string[]; older: boolean } };
  expect(older.data.order).toEqual(Array.from({ length: 15 }, (_, i) => "m" + (5 + i)));
  expect(older.data.older).toBe(true);
  expect(await desk.read("chat.older", { id: office.id, before: "none", limit: 15 }, () => true)).toEqual({ why: "gone" });
});
