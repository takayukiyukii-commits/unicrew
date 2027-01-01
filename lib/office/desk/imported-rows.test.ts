// 取り込んだ履歴（ほかのアプリや AI の会話）も、PC と同じに会話の前に出す。
import { expect, it } from "vitest";
import { ROW_TEXT } from "../../remote/desk/contract";
import { emptyRun } from "../engine";
import { deskFixture, makeOffice } from "./desk.fixture";
import { everyRow, said } from "./reader.fixture";

it("取り込んだ履歴は、PC と同じ数を、会話の前に出す", async () => {
  const office = makeOffice("imported"), state = emptyRun(office), long = "い".repeat(ROW_TEXT + 1);
  state.importedChat = { key: "0".repeat(64), messages: [{ role: "user", text: "前の依頼", createdAt: "2026-12-01T00:00:00Z" }, { role: "assistant", text: long }, { role: "assistant", text: "token: abcdefgh" }] };
  state.log.push({ id: "n", kind: "boss", text: "続き", at: 1, staffId: null });
  const f = deskFixture([office]);
  f.save(office, state);
  const rows = await everyRow(f, office.id, 2);
  expect(rows.map((row) => row.kind)).toEqual(["me", "say", "say", "note", "me"]);
  expect(rows[3]).toMatchObject({ text: expect.stringContaining("3件") });
  expect(said(rows)[0]).toMatchObject({ text: "前の依頼", at: Date.parse("2026-12-01T00:00:00Z") });
  expect(said(rows)[2]).toMatchObject({ hidden: true });
  expect(f.desk.read("chat.text", { id: office.id, row: "import:1" }, () => true)).toEqual({ data: { text: long } });
  expect(await f.desk.read("chat.text", { id: office.id, row: "import:2" }, () => true)).toEqual({ why: "gone" });
});
