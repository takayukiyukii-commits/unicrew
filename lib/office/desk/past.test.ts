// 前の版で作った会話（読むだけ）も、PC に残っている分を、RUNner から最初の1通まで同じ数だけ読める。
import { expect, it } from "vitest";
import type { ListRow, Table } from "../../remote/desk/contract";
import { ROW_TEXT } from "../../remote/desk/contract";
import type { Message, Thread } from "../../types";
import { COMMAND, deskFixture } from "./desk.fixture";
import { chat, everyRow, said } from "./reader.fixture";

const thread = (id: string, patch: Partial<Thread> = {}, messages: Partial<Message>[] = []): Thread => ({
  id, title: "前の相談", characterId: "c", model: "sonnet", workspace: "D:/sample", createdAt: 10, updatedAt: 20, splitMode: false, conferenceMode: false,
  conferenceMaxRounds: 3, ...patch,
  messages: messages.map((message, i) => ({ id: "n" + i, role: i % 2 ? "assistant" : "user", content: "文" + i, createdAt: 100 + i, ...message })),
} as Thread);
type Fixture = ReturnType<typeof deskFixture>;
const list = ({ desk }: Fixture, limit = 25) => desk.table({ ch: "list", limit, sections: ["past"] }) as Table<{ counts: { past?: number }; more: boolean }, ListRow>;

it("ふだんの一覧には混ぜず、数だけを知らせる。頼まれたときに、しまった会話・場所の無い会話も出す", () => {
  const f = deskFixture();
  f.past.push(thread("old", { updatedAt: 1 }), thread("none", { workspace: null, updatedAt: 9 }), thread("kept", { archived: true, updatedAt: 5 }));
  const usual = f.desk.table({ ch: "list", limit: 25 }) as Table<{ counts: { past?: number } }, ListRow>;
  expect(usual.head.counts.past).toBe(3);
  expect(usual.order).toEqual(["open"]);
  const found = list(f);
  expect(found.order).toEqual(["past-none", "past-kept", "past-old"]);
  expect(Object.values(found.rows).every((row) => row.section === "past" && row.state === "idle")).toBe(true);
  expect(list(f, 2)).toMatchObject({ order: ["past-none", "past-kept"], head: { counts: { past: 3 }, more: true } });
});

it("1つも無ければ、入口の数も出さない", () => {
  const f = deskFixture();
  expect((f.desk.table({ ch: "list", limit: 25 }) as Table<{ counts: object }, ListRow>).head.counts).not.toHaveProperty("past");
  expect(list(f).order).toEqual([]);
});

it("長い会話も、最初の1通まで PC と同じ数・同じ順で読める", async () => {
  const f = deskFixture();
  f.past.push(thread("long", {}, Array.from({ length: 231 }, () => ({}))));
  const rows = await everyRow(f, "past-long");
  expect(rows.map((row) => "text" in row && row.text)).toEqual(Array.from({ length: 231 }, (_, i) => "文" + i));
  expect(rows[0]).toMatchObject({ kind: "me", at: 100 });
});

it("番号が重なった古い記録・文の無い発言・添付だけの発言も、1件ずつ出す", async () => {
  const f = deskFixture();
  f.past.push(thread("odd", {}, [{ id: "x" }, { id: "x", provider: "codex" }, { content: "", blocks: [] },
    { content: "", blocks: [{ kind: "text", text: "前半" }, { kind: "text", text: "後半" }] as Message["blocks"] },
    { content: "", attachments: [{ id: "f", kind: "file", name: "見積.pdf", path: "D:/secret/見積.pdf" }] as Message["attachments"] }]));
  const rows = said(await everyRow(f, "past-odd"));
  expect(rows.map((row) => row.text)).toEqual(["文0", "文1", "（文はありません）", "前半\n\n後半", "添付: 見積.pdf"]);
  expect(rows[1]).toMatchObject({ kind: "say", by: "Codex" });
  expect(JSON.stringify(rows)).not.toContain("D:/secret");
});

it("鍵に見える文・非公開の印の付いた文は伏せ、全文も渡さない。題も同じ", async () => {
  const f = deskFixture();
  f.past.push(thread("key", { title: "token: abcdefgh" }, [{ content: "password: hunter2hunter2" }, { content: "社内の手順", privateQuote: true }]));
  const text = JSON.stringify([list(f), chat(f, "past-key"), f.desk.read("chat.text", { id: "past-key", row: "m0" }, () => true), f.desk.read("chat.text", { id: "past-key", row: "m1" }, () => true)]);
  expect(text).not.toMatch(/hunter2|abcdefgh|社内の手順/);
  expect(said(await everyRow(f, "past-key")).every((row) => row.hidden)).toBe(true);
});

it("長い発言は切って出し、全文は押したときに渡す", async () => {
  const f = deskFixture(), text = "あ".repeat(ROW_TEXT + 5);
  f.past.push(thread("big", {}, [{ content: text }]));
  expect(said(await everyRow(f, "past-big"))[0]).toMatchObject({ cut: true });
  expect(f.desk.read("chat.text", { id: "past-big", row: "m0" }, () => true)).toEqual({ data: { text } });
});

it("読むだけ。送る・止める・置き場所を変える、は何も起こさない", () => {
  const f = deskFixture();
  f.past.push(thread("old", {}, [{}]));
  expect(chat(f, "past-old").head).toMatchObject({ send: "no", hold: "past", can: [], files: null });
  expect(f.desk.act(COMMAND, { op: "chat.send", args: { id: "past-old", text: "続き" } })).toBe("gone");
  expect(f.desk.act(COMMAND, { op: "chat.place", args: { ids: ["past-old"], to: "hide" } })).toBe("gone");
  expect([f.start, f.resume, f.dispatch].every((fn) => !fn.mock.calls.length)).toBe(true);
});

it("PC で消した会話は、もう読めない", () => {
  const f = deskFixture();
  f.past.push(thread("old", {}, [{}]));
  expect(chat(f, "past-old").order).toEqual(["m0"]);
  f.past.pop();
  expect(chat(f, "past-old")).toBeUndefined();
  expect(f.desk.read("chat.older", { id: "past-old", before: "m0", limit: 40 }, () => true)).toEqual({ why: "gone" });
});
