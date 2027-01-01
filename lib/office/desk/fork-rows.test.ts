// 分けた会話・別の相談も、PC に出ている行を RUNner に出す。行の番号が「会話の番号.順番」なので、点で落としていた。
import { expect, it } from "vitest";
import { beforeFirstRequest, forkConversation, sideConversation } from "../conversation-fork";
import { emptyRun } from "../engine";
import type { Office, OfficeRun } from "../types";
import { deskFixture, makeOffice } from "./desk.fixture";
import { everyRow, said } from "./reader.fixture";

/** 保存して読み直した形で、端末に出す。 */
function shown(office: Office, state: OfficeRun) {
  const f = deskFixture([office]);
  f.save(office, state);
  return everyRow(f, office.id);
}

it("分けた会話と別の相談は、分けた時点までのやり取りも出す", async () => {
  const source = makeOffice("source"), lead = source.staff[0].id, run = emptyRun(source);
  run.log.push({ id: "a", kind: "boss", instruction: true, text: "依頼の本文", at: 3, staffId: null }, { id: "b", kind: "lead", text: "答えの本文", at: 4, staffId: lead });
  const fork = forkConversation(source, run, "b", "fork", 100, "ja")!, side = sideConversation(source, run, "", "side", 101, "ja", [source])!;
  expect(fork.state.log.map((line) => line.id)).toEqual(["fork.0", "fork.1", "fork.origin"]);
  expect(said(await shown(fork.office, fork.state)).map((row) => row.text)).toEqual(["依頼の本文", "答えの本文"]);
  expect(await shown(fork.office, fork.state)).toHaveLength(fork.state.log.length);
  expect(await shown(side.office, side.state)).toHaveLength(side.state.log.length);
  expect(beforeFirstRequest(fork.state)).toBe(true);
});
