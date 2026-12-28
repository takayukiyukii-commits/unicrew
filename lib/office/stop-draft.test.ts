// @vitest-environment node
import { expect, it } from "vitest";
import { androidContext, recentStep, type AndroidQuestion } from "../android-preview";
import { agentAddress, agentSessionKey } from "./agents";
import { nextReading } from "./chat-announcements";
import { forkConversation, shortDraft } from "./conversation-fork";
import { emptyRun, step } from "./engine";
import { failedRequest } from "./failed-request";
import { unfinishedPlain } from "./protocol";
import { repairRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeAgentEvent, OfficeEffect, OfficeInput } from "./types";

/** 出来事を順に流す。時刻は1つずつ進む。 */
function world(budget = 0) {
  const office = buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験", workspace: "D:/sample", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  const member = office.staff.find((s) => !s.lead)!;
  let run = emptyRun(office);
  let at = 10;
  let effects: OfficeEffect[] = [];
  type Loose = OfficeInput extends infer I ? I extends { at: number } ? Omit<I, "at"> : never : never;
  const send = (input: Loose) => {
    const result = step(run, office, { ...input, at: ++at } as OfficeInput, "ja", budget);
    run = result.run;
    effects = result.effects;
  };
  const agent = (ev: OfficeAgentEvent, staffId = lead.id) => send({ t: "agent", staffId, ev });
  const write = (text: string, staffId = lead.id) => agent({ kind: "assistant_text", text }, staffId);
  const finish = (staffId = lead.id) => agent({ kind: "result", subtype: "success" }, staffId);
  const read = () => {
    agent({ kind: "tool_use", tool_use_id: "a", tool_name: "Read", tool_input: { file_path: "D:/sample/memo.md" } });
    agent({ kind: "tool_result", tool_use_id: "a", is_error: false, content: "" });
  };
  const replies = () => run.log.filter((m) => m.kind === "lead");
  return { office, lead, member, send, agent, write, finish, read, replies, run: () => run, effects: () => effects,
    boss: (text = "直して") => send({ t: "boss", text }),
    reload: () => { run = repairRun(JSON.parse(JSON.stringify(run)), office)!; } };
}
const ways = [{ t: "stop" }, { t: "suspend" }, { t: "suspend", moved: true }] as const;

it.each(ways)("止める（%j）と、書きかけの文と道具の記録が印つきで残る。開き直しても残る", (how) => {
  const w = world();
  w.boss();
  w.read();
  w.write("見出しを直しました。次に本文を");
  w.send(how);
  expect(w.replies()).toHaveLength(1);
  expect(w.replies()[0]).toMatchObject({ text: "見出しを直しました。次に本文を", stopped: true, workOnly: false, work: { total: 1 } });
  expect(w.run().staff[w.lead.id]).toMatchObject({ draft: "", tools: {}, status: "idle" });
  w.reload();
  expect(w.replies()[0]).toMatchObject({ stopped: true, text: "見出しを直しました。次に本文を" });
  // 二度目に止めても増えない
  w.send(how);
  expect(w.replies()).toHaveLength(1);
});

it("止めた仕事の知らせは、停止の行か、会話を移ったときの行だけ。移っていない suspend では出さない", () => {
  const notes = (how: typeof ways[number], prepare = (w: ReturnType<typeof world>) => { w.boss(); }) => {
    const w = world();
    prepare(w);
    w.send(how);
    return w.run().log.filter((m) => m.kind === "system").map((m) => m.text);
  };
  expect(notes(ways[0])).toEqual(["仕事の停止を依頼しました。"]);
  expect(notes(ways[1])).toEqual([]);
  expect(notes(ways[2])).toEqual(["別の会話に移ったので、作業を止めました。続きを頼むときは、下の欄から指示してください。"]);
  // 何も動いていない・利用者の返事を待っているだけなら、止めた仕事は無い
  expect(notes(ways[2], () => {})).toEqual([]);
  expect(notes(ways[2], (w) => { w.boss(); w.write("[[質問]]色は？[[/質問]]"); w.finish(); })).toEqual([]);
  // 許可待ちの仕事は止まる
  expect(notes(ways[2], (w) => { w.boss(); w.agent({ kind: "permission_request", request_id: "p", tool_name: "Bash", input: { command: "x" } }); })).toHaveLength(1);
});

it.each(ways)("止めた文（%j）の合図は見せず、委任も確認も完了もしない", (how) => {
  for (const end of [
    (id: string) => `[[依頼:${id}]]\nやって\n[[/依頼]]\n[[完了]]`, (id: string) => `[[依頼:${id}]]\nやって`, () => "[[確認:見積書]]見てください[[/確認]]", () => "[[質問]]\n色は", () => "[[完",
  ]) {
    const w = world();
    w.boss();
    w.write("ここまで確認しました。\n" + end(agentAddress(w.member)));
    w.send(how);
    expect(w.replies().map((m) => m.text)).toEqual(["ここまで確認しました。"]);
    expect(w.run()).toMatchObject({ awaiting: [], approval: null, busy: false, deliveries: [] });
    expect(w.run().log.some((m) => m.kind === "question")).toBe(false);
    expect(w.run().staff[w.lead.id].status).toBe("idle");
    expect(w.run().staff[w.member.id].status).toBe("idle");
    expect(w.effects()).toEqual([{ t: "stop", staffId: w.lead.id }]);
  }
});

it("書きかけの合図だけを除き、普通の角かっこや、囲みの中の例は残す", () => {
  for (const text of ["一覧は [1]", "- []", "[[wiki]] を見る", "例\n```\n[[依頼:x]]\n```", "配列 [[1, 2", "終わり。"]) expect(unfinishedPlain(text)).toBe(text);
  for (const tail of ["[", "[[", "［［", "[[依", "[[依頼:agent", "[[依頼:agent]", "［［依頼：agent］］\n本文", "[[確認]]\n```\ncode\n```"]) expect(unfinishedPlain("前の文\n" + tail)).toBe("前の文");
});

it("文が無く道具だけなら作業の記録だけ、どちらも無ければ何も足さない", () => {
  const w = world();
  w.boss();
  w.read();
  w.send({ t: "stop" });
  expect(w.replies()).toHaveLength(1);
  expect(w.replies()[0]).toMatchObject({ workOnly: true, stopped: true, text: "作業の記録" });
  const empty = world();
  empty.boss();
  empty.send({ t: "stop" });
  expect(empty.run().log.map((m) => m.kind)).toEqual(["boss", "system"]);
});

it("許可を待っている間に止めても、そこまでの記録が残る。作りかけのファイルは納品に出さない", () => {
  const w = world();
  w.boss();
  w.agent({ kind: "tool_use", tool_use_id: "f", tool_name: "Write", tool_input: { file_path: "D:/sample/a.md" } });
  w.agent({ kind: "tool_result", tool_use_id: "f", is_error: false, content: "" });
  w.agent({ kind: "permission_request", request_id: "p", tool_name: "Bash", input: { command: "x" } });
  w.send({ t: "stop" });
  expect(w.replies()[0]).toMatchObject({ workOnly: true, stopped: true });
  expect(w.run().deliveries).toEqual([]);
});

it.each(ways)("許可していない道具は、止めた（%j）ときの作業の記録に入れない。許可した道具は残す", (how) => {
  const w = world();
  const run = (id: string, command: string) => {
    w.agent({ kind: "tool_use", tool_use_id: id, tool_name: "Bash", tool_input: { command } });
    w.agent({ kind: "permission_request", request_id: id, tool_name: "Bash", input: { command } });
  };
  w.boss();
  run("a", "npm test");
  w.send(how);
  // 動いた物が無ければ、作業の行そのものを足さない
  expect(w.replies()).toEqual([]);
  w.boss();
  run("b", "npm test");
  w.send({ t: "permission", askId: w.run().permissions[0].id, allow: true });
  // 同じ中身をもう一度求められても、先に許可した分は残す
  run("c", "npm test");
  run("d", "npm run build");
  w.send(how);
  expect(w.replies()).toHaveLength(1);
  expect(w.replies()[0].work!.tools.map((x) => x.text)).toEqual(["テストを動かして確かめています"]);
});

it("担当の書きかけは担当の会話に印つきで残す。文が無い担当には何も足さない", () => {
  const w = world();
  const other = w.office.staff.filter((s) => !s.lead)[1];
  w.boss();
  w.write([w.member, other].map((s) => `[[依頼:${agentAddress(s)}]]作業[[/依頼]]`).join("\n"));
  w.finish();
  w.write("途中まで書いた", w.member.id);
  w.send({ t: "stop" });
  w.reload();
  expect(w.run().threads![w.member.id].at(-1)).toMatchObject({ role: "out", text: "途中まで書いた", stopped: true });
  expect(w.run().threads![other.id].map((l) => l.role)).toEqual(["in"]);
  expect(w.run().reports).toEqual([]);
});

it.each([{ t: "stop" }, { t: "suspend" }] as const)("担当が道具だけを使っている間に止めた（%j）ときは、動いた道具を担当の会話に残す。許可待ちの道具は残さない", (how) => {
  const w = world();
  const id = w.member.id;
  w.boss();
  w.write(`[[依頼:${agentAddress(w.member)}]]作業[[/依頼]]`);
  w.finish();
  w.agent({ kind: "tool_use", tool_use_id: "a", tool_name: "Read", tool_input: { file_path: "D:/sample/memo.md" } }, id);
  w.agent({ kind: "tool_result", tool_use_id: "a", is_error: false, content: "" }, id);
  w.agent({ kind: "tool_use", tool_use_id: "b", tool_name: "Bash", tool_input: { command: "npm test" } }, id);
  w.agent({ kind: "permission_request", request_id: "b", tool_name: "Bash", input: { command: "npm test" } }, id);
  expect(w.run().permissions).toHaveLength(1);
  w.send(how);
  const lines = w.run().threads![id];
  expect(lines.map((l) => l.role)).toEqual(["in", "tool", "system"]);
  expect(lines[2].text).toBe("途中で止めました");
  expect(lines[1].text).toContain("memo.md");
  expect(lines[1].text).not.toContain("テスト");
});

it("予算で止まったときは今までどおり1回だけ残し、人が止めた印は付けない", () => {
  const w = world(10000);
  w.boss();
  w.read();
  w.write("途中の文");
  w.agent({ kind: "usage_delta", input_tokens: 10000 });
  expect(w.run().usage.budgetStopped).toBe(true);
  expect(w.replies()).toHaveLength(1);
  expect(w.replies()[0]).toMatchObject({ text: "途中の文", work: { total: 1 } });
  expect(w.replies()[0].stopped).toBeUndefined();
});

it("返事の途中で失敗した・予算に達したときも、書きかけの合図は会話に出さない", () => {
  for (const end of [
    { kind: "usage_delta", input_tokens: 10000 }, { kind: "result", subtype: "claude_error:server_error::API Error: Connection lost mid-response." },
  ] as OfficeAgentEvent[]) {
    const w = world(10000);
    w.boss();
    w.write(`調べました。\n[[依頼:${agentAddress(w.member)}]]\nやって`);
    w.agent(end);
    expect(w.replies().map((m) => m.text)).toEqual(["調べました。"]);
    expect(w.run()).toMatchObject({ awaiting: [], busy: false });
  }
});

it("許可を断って止まった返事にも、書きかけの合図を出さない", () => {
  const w = world();
  w.boss();
  w.write("試験を動かします。\n[[質問]]\n色は");
  w.agent({ kind: "permission_request", request_id: "p", tool_name: "Bash", input: { command: "x" } });
  w.send({ t: "permission", askId: w.run().permissions[0].id, allow: false });
  w.agent({ kind: "result", subtype: "interrupted" });
  expect(w.replies().map((m) => m.text)).toEqual(["試験を動かします。"]);
});

it.each(ways)("定期の仕事を止めた（%j）とき、結果は「停止」のまま。書きかけを結果として指さない", (how) => {
  const w = world();
  w.send({ t: "boss", text: "朝のまとめ", routine: { id: "daily", label: "朝", manual: false } });
  w.write("今日の予定は");
  w.send(how);
  expect(w.replies()).toHaveLength(1);
  expect(w.run().routineResults![0]).toMatchObject({ state: "stopped" });
  expect(w.run().routineResults![0].messageId).toBeUndefined();
});

it.each(ways)("止めた文（%j）からは会話を分けない。前の返事から分けた履歴と、短くする案内も変えない", (how) => {
  const w = world();
  w.lead.provider = "claude";
  w.send({ t: "started", staffId: w.lead.id, sessionKey: agentSessionKey(w.office, w.lead) } as never);
  w.agent({ kind: "cli_session_id", cli_session_id: "s" });
  const ask = (reply: string) => { w.boss("長い依頼"); w.write(reply); w.agent({ kind: "usage_delta", input_tokens: 200000 }); };
  ask("終わった返事");
  w.finish();
  expect(shortDraft(w.office, w.run(), "ja")).not.toBeNull();
  ask("書きかけ");
  w.send(how);
  const [done, partial] = w.replies();
  expect(shortDraft(w.office, w.run(), "ja")).toBeNull();
  expect(forkConversation(w.office, w.run(), partial.id, "n", 900, "ja")).toBeNull();
  expect(forkConversation(w.office, w.run(), done.id, "n", 900, "ja")!.draft).toContain("終わった返事");
  ask("次の返事");
  w.finish();
  expect(shortDraft(w.office, w.run(), "ja")).toMatchObject({ count: 1 });
  // 後の返事から分けても、途中で止めた文だと分かる
  const later = forkConversation(w.office, w.run(), w.replies().at(-1)!.id, "n", 900, "ja")!;
  expect(later.state.log.filter((m) => m.kind === "lead").map((m) => [m.text, m.stopped])).toEqual([["終わった返事", undefined], ["書きかけ", true], ["次の返事", undefined]]);
});

it("失敗の後に会話を移っても、送り直す相手は変わらない", () => {
  const w = world();
  w.boss("前の指示");
  w.write("途中");
  w.send({ t: "stop" });
  w.boss("失敗した指示");
  w.write("途中");
  w.agent({ kind: "error", message: "connect ECONNREFUSED" });
  const restored = () => failedRequest(w.run(), w.run().log.findLastIndex((m) => m.failure));
  expect(restored()).toBe("失敗した指示");
  const before = w.run().log;
  w.send({ t: "suspend", moved: true });
  expect(w.run().log).toEqual(before);
  expect(restored()).toBe("失敗した指示");
});

it("止めた文を、届いた返事として読み上げない。端末の操作の案としても使わない", () => {
  for (const main of [true, false]) {
    const w = world();
    const staff = main ? w.lead : w.member;
    const view = () => ({ office: w.office, run: w.run(), direct: main ? null : staff, locale: "ja" as const, level: "messages" as const });
    const code = "12a34b5678ab9012";
    const instruction = "ANDROID " + code + " の形で答えてください";
    const ask: AndroidQuestion = { context: androidContext(w.office, staff), code, instruction, issued: 5, target: { name: "p", session: "s", version: 1 } };
    w.send(main ? { t: "boss", text: instruction } : { t: "direct", staffId: staff.id, text: instruction });
    const start = nextReading(view(), null);
    w.write(`ANDROID ${code} tap 39 111`, staff.id);
    w.send({ t: "suspend" });
    expect(main ? w.replies() : w.run().threads![staff.id].filter((l) => l.role === "out")).toHaveLength(1);
    expect(nextReading(view(), start.current).message).toBe("");
    expect(recentStep(w.office, staff, w.run(), ask, 100)).toBeUndefined();
  }
});
