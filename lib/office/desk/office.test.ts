// 端末（RUNner）に見せる会話の表と、端末からの操作。
import { afterEach, expect, it, vi } from "vitest";
import { chatIdOf, type Answer, type DoCall, type Tables } from "../../remote/desk/contract";
import { patch } from "../../remote/desk/bridge";
import { arrangement } from "../conversation-list";
import { BOSS_PREFIX, emptyRun, leadOf, reconcileRun, step } from "../engine";
import { PROJECT_RUN } from "../store";
import type { Office, OfficeAgentEvent, OfficeEffect, OfficeInput, OfficeRun, PermissionAsk } from "../types";
import { COMMAND, deskFixture, makeOffice } from "./desk.fixture";

vi.mock("../../provider-probe", () => ({ probeForChat: vi.fn(async () => "unknown") }));

type Desk = ReturnType<typeof deskFixture>["desk"];
const chat = (desk: Desk, id: string, limit = 40) => desk.table({ ch: "chat", id, limit }) as Tables["chat"];
const list = (desk: Desk, limit = 20) => desk.table({ ch: "list", limit }) as Tables["list"];
const head = (desk: Desk) => (desk.table({ ch: "desk" }) as Tables["desk"]).head;
const say = (desk: Desk, id: string, text: string, asked?: string | null) => desk.act(COMMAND, { op: "chat.send", args: { id, text, asked } });
const read = (desk: Desk, op: string, args: Record<string, unknown>) => desk.read(op, args, () => true);
const question = (run: OfficeRun, office: Office, id = "q1", text = "どちらにしますか？") => {
  const staffId = leadOf(office)!.id;
  run.log.push({ id, kind: "question", staffId, text, at: 20, answered: false });
  run.asks = [{ id, route: "job", rev: 1, kind: "question", staffId, text, state: "shown" } as NonNullable<OfficeRun["asks"]>[number]];
  run.staff[staffId].status = "waiting";
};
/** 受け取った操作を、画面と同じ決まりで会話に反映する。渡した先（AI への合図）を返す。 */
function applied({ office, live, dispatch }: ReturnType<typeof deskFixture>) {
  const effects: OfficeEffect[] = [];
  dispatch.mockImplementation((input) => {
    const before = live.get(office.id)!, after = step(before, office, input, "ja");
    live.set(office.id, after.run);
    effects.push(...after.effects);
    return after.run !== before;
  });
  return effects;
}
const permission = (office: Office, patch: Partial<PermissionAsk> = {}): PermissionAsk =>
  ({ id: "p1", staffId: leadOf(office)!.id, requestId: "r1", toolName: "Bash", text: "npm test", complete: true, at: 30, ...patch } as PermissionAsk);

afterEach(() => { vi.useRealTimers(); localStorage.clear(); });

it("新しい会話を、選んだ場所に取りまとめ役と担当で作る。PC で何も決めていなければ「毎回聞く」で始める", () => {
  const { desk, start } = deskFixture();
  const args = { project: head(desk).start.project, text: "資料と根拠を集めて\n期限は金曜" };
  expect(desk.act(COMMAND, { op: "chat.start", args })).toBeUndefined();
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ id: chatIdOf(COMMAND), name: "資料と根拠を集めて", workspace: "D:/sample",
    autoLevel: "ask", autoMode: false }), args.text);
  expect(start.mock.calls[0][0].staff.map((staff) => !!staff.lead)).toEqual([true, false, false]);
  expect(desk.act(COMMAND, { op: "chat.start", args: { ...args, team: "one" } })).toBeUndefined();
  expect(start.mock.calls[1][0].staff).toHaveLength(1);
  // 場所を選んでいなければ、PC で開いている会話の場所
  expect(desk.act(COMMAND, { op: "chat.start", args: { project: null, text: "同じ場所で" } })).toBeUndefined();
  expect(start.mock.calls[2][0].workspace).toBe("D:/sample");
});

it("新しい会話を断るときは、本人が直せる理由を返す", () => {
  const { desk, start } = deskFixture();
  const project = head(desk).start.project;
  const go = (args: object) => desk.act(COMMAND, { op: "chat.start", args: { project, text: "集めて", ...args } } as DoCall);
  expect(go({ project: "unknown" })).toBe("gone");
  expect(go({ level: "constructor" })).toBe("bad");
  expect(go({ text: "/clear" })).toBe("bad");
  expect(go({ text: "あ".repeat(4001) })).toBe("too_big");
  expect(go({ text: "password: hunter2-secret-value" })).toBe("secret");
  expect(start).not.toHaveBeenCalled();
  for (const why of ["full", "pc_only", "failed"] as const) {
    start.mockReturnValueOnce(why);
    expect(go({})).toBe(why);
  }
});

it("同じ番号の会話がもうあれば、2つ目を始めずに、始まっていると答える", () => {
  const { desk, start, offices } = deskFixture();
  const project = head(desk).start.project;
  offices.push(makeOffice(chatIdOf(COMMAND)));
  expect(desk.act(COMMAND, { op: "chat.start", args: { project, text: "集めて" } } as DoCall)).toBeUndefined();
  expect(start).not.toHaveBeenCalled();
});

it("専用の作業場所を開いていても、元のプロジェクトを一覧と新しい会話で共有する", () => {
  const { desk, start, office, offices } = deskFixture([makeOffice("parent")]);
  offices[0] = Object.assign(office, { worktree: { root: "D:/wt", source: "D:/sample", branch: "feature" }, workspace: "D:/wt" });
  const { projects, start: first } = head(desk);
  expect(projects).toHaveLength(1);
  expect(first.project).toBe(projects[0].id);
  expect(chat(desk, "open").head.project).toBe(projects[0].id);
  expect(desk.act(COMMAND, { op: "chat.start", args: { project: first.project, text: "資料を作って" } })).toBeUndefined();
  expect(start.mock.calls[0][0].workspace).toBe("D:/sample");
});

it("行は変わった分だけ送り、個別の指示の引用は出さない", async () => {
  const { office, desk, run, lead } = deskFixture();
  lead.manual = "内々の依頼";
  run.log.push({ kind: "boss", staffId: null, id: "x", text: "引用 内々の依頼", at: 10 });
  const first = chat(desk, office.id);
  expect(JSON.stringify(first)).not.toContain("内々の依頼");
  run.log.push({ kind: "lead", staffId: lead.id, id: "y", text: "集計しました", at: 11 });
  const next = chat(desk, office.id);
  expect(patch(first, next)?.set).toEqual({ y: expect.objectContaining({ text: "集計しました" }) });
  expect(next.rows.x).toBe(first.rows.x);
  expect(patch(next, chat(desk, office.id))).toBeUndefined();
  expect(await read(desk, "chat.text", { id: office.id, row: "x" })).toEqual({ why: "gone" });
  expect(read(desk, "chat.text", { id: office.id, row: "y" })).toEqual({ data: { text: "集計しました" } });
  expect(read(desk, "file.read", { id: office.id })).toEqual({ why: "old" });
  expect(read(desk, "chat.text", { id: "none", row: "y" })).toEqual({ why: "gone" });
});

it("担当との受け渡しを時刻順に並べ、子の進捗に道具の入力や結果を含めない", () => {
  const { office, desk, run, lead, member } = deskFixture();
  run.log.push({ kind: "boss", staffId: null, id: "x", text: "集計をお願いします", at: 10 });
  run.log.push({ kind: "lead", staffId: lead.id, id: "y", text: "集計しました", at: 30 });
  run.threads = { [member.id]: [
    { id: "t-1", at: 12, role: "in", text: "会場を調査" },
    { id: "t-2", at: 19, role: "tool", text: "内部出力" },
    { id: "t-3", at: 20, role: "out", text: "個別の内容", privateQuote: true },
  ] };
  run.staff[member.id].status = "working";
  run.staff[member.id].tools = { a: { name: "Agent", input: { prompt: "子の内部指示" }, result: "内部出力", done: false, error: false } };
  const first = chat(desk, office.id);
  expect(first.order).toEqual(["x", "job:t-1", "job:t-3", "y"]);
  expect(first.rows["job:t-1"]).toMatchObject({ kind: "job", phase: "given", staff: member.id, title: "会場を調査" });
  expect(first.rows["job:t-3"]).toMatchObject({ kind: "job", phase: "reported" });
  expect(first.head.team[0].kids).toMatchObject([{ state: "working" }]);
  expect(JSON.stringify(first)).not.toMatch(/内部出力|内部指示|個別の内容/);
  const thread = read(desk, "chat.member", { id: office.id, staff: member.id, limit: 25 }) as { data: { rows: { text: string }[] } };
  expect(thread.data.rows.map((row) => row.text)).toEqual(["会場を調査", "PCでのみ表示"]);
});

it("付けた資料は、置き場での名前を依頼の最後に足して渡す。名前がまだ無ければ何も入れない", () => {
  const { office, desk, run, dispatch, answer, start, resume, offices, save } = deskFixture();
  const files = ["one", "two"], names = ["見積書.pdf", "image (2).jpg"], note = "\n\n（添付：見積書.pdf、image (2).jpg）";
  expect(chat(desk, office.id).head.files).toEqual({ count: 8, bytes: 30 * 1024 * 1024 });
  const send = { op: "chat.send", args: { id: office.id, text: " 比べて ", files } } satisfies DoCall;
  expect(desk.papers(COMMAND, send)).toEqual({ chat: office.id, ids: files });
  expect(desk.act(COMMAND, send)).toBe("files");
  expect(desk.act(COMMAND, send, undefined, ["見積書.pdf"])).toBe("files");
  expect(dispatch).not.toHaveBeenCalled();
  expect(desk.act(COMMAND, send, undefined, names)).toBeUndefined();
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ t: "boss", text: "比べて" + note }));
  // 質問への答え
  question(run, office);
  const { asked } = chat(desk, office.id).head;
  expect(desk.act(COMMAND, { ...send, args: { ...send.args, asked } }, undefined, names)).toBeUndefined();
  expect(answer).toHaveBeenCalledWith("比べて" + note, "q1");
  // 閉じている会話
  const other = makeOffice("closed");
  offices.push(other);
  save(other, emptyRun(other));
  chat(desk, other.id);
  expect(desk.act(COMMAND, { op: "chat.send", args: { ...send.args, id: other.id } }, undefined, names)).toBeUndefined();
  expect(resume).toHaveBeenCalledWith(other, expect.any(String), expect.objectContaining({ text: "比べて" + note }));
  // 新しい会話。題は本人の文から付ける
  const fresh = { op: "chat.start", args: { project: null, text: "比べて", files } } satisfies DoCall;
  expect(desk.papers(COMMAND, fresh)).toEqual({ chat: chatIdOf(COMMAND), ids: files });
  expect(desk.act(COMMAND, fresh)).toBe("files");
  expect(start).not.toHaveBeenCalled();
  expect(desk.act(COMMAND, fresh, undefined, names)).toBeUndefined();
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ name: "比べて" }), "比べて" + note);
});

it("資料を受け取れない会話・形の違う資料は、ほかの理由と同じように断る", () => {
  const { office, desk, dispatch, start, state, lead } = deskFixture();
  const send = (args: object) => desk.act(COMMAND, { op: "chat.send", args: { id: office.id, text: "比べて", ...args } } as DoCall, undefined, ["a"]);
  chat(desk, office.id);
  expect(send({ files: Array(9).fill("one") })).toBe("bad");
  expect(send({ files: "one" })).toBe("bad");
  expect(send({ files: ["one"], text: "/clear" })).toBe("bad");
  expect(send({ files: [] })).toBeUndefined();
  expect(desk.papers(COMMAND, { op: "chat.send", args: { id: office.id, text: "比べて", files: [] } })).toBeUndefined();
  expect(desk.papers(COMMAND, { op: "chat.stop", args: { id: office.id, turn: "x" } })).toBeUndefined();
  expect(dispatch).toHaveBeenCalledTimes(1);
  lead.provider = "grok";
  expect(chat(desk, office.id).head.files).toBeNull();
  expect(send({ files: ["one"] })).toBe("changed");
  expect(desk.act(COMMAND, { op: "chat.start", args: { project: null, text: "比べて", files: ["one"] } }, undefined, ["a"])).toBe("changed");
  expect(start).not.toHaveBeenCalled();
  // 資料を受け取るのは、操作を許した端末からだけ
  expect(head(desk).reads).toContain("file.put");
  state.control = false;
  expect(head(desk).reads).not.toContain("file.put");
  expect(read(desk, "file.put", { id: "x" })).toEqual({ why: "view_only" });
});

it("見せたあとに名簿や道具の設定が変わった会話には、何も入れない", () => {
  const { office, desk, dispatch, lead, state } = deskFixture();
  chat(desk, office.id);
  expect(say(desk, office.id, "続きをお願い")).toBeUndefined();
  lead.manual = "作業変更";
  expect(say(desk, office.id, "続きをお願い")).toBe("changed");
  expect(dispatch).toHaveBeenCalledTimes(1);
  chat(desk, office.id);
  state.control = false;
  expect(say(desk, office.id, "続きをお願い")).toBe("view_only");
  expect(head(desk)).toMatchObject({ control: false, dos: [] });
  expect(chat(desk, office.id).head).toMatchObject({ send: "no", hold: "view_only", can: [] });
});

it("まだ見せていない会話へは、毎回聞く会話だけに入れる", () => {
  const { office, desk, dispatch } = deskFixture();
  office.autoLevel = "full";
  expect(say(desk, office.id, "続き")).toBe("changed");
  office.autoLevel = "ask";
  expect(say(desk, office.id, "続き")).toBeUndefined();
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ t: "boss", text: "続き" }));
});

it("表示中の質問があれば、その印を付けて送った文を答えとして渡す。印の無い文は、質問を見せた後でも答えにしない", () => {
  const { office, desk, run, dispatch, answer } = deskFixture();
  question(run, office);
  const { head, rows } = chat(desk, office.id);
  expect(head).toMatchObject({ send: "now", asked: expect.any(String) });
  expect(rows.q1).toMatchObject({ kind: "say", text: "どちらにしますか？" });
  // 印を送らない版の画面は、預かっていた指示を渡す前に会話を読む。本人が質問を見たかは分からない
  for (const unseen of [undefined, null, ""]) expect(say(desk, office.id, "表も作って", unseen)).toBe("asking");
  expect(answer).not.toHaveBeenCalled();
  expect(say(desk, office.id, " 右の案で ", head.asked)).toBeUndefined();
  expect(answer.mock.calls).toEqual([["右の案で", "q1"]]);
  expect(dispatch).not.toHaveBeenCalled();
  answer.mockReturnValueOnce(false);
  expect(say(desk, office.id, "右の案で", head.asked)).toBe("changed");
});

it("預かっていた指示は、預けた時に出ていた質問で比べる。あとから出た質問の答えにも、終わった質問の代わりの指示にもしない", () => {
  const { office, desk, run, dispatch, answer } = deskFixture();
  const send = (asked: string | null | undefined, text = "表も作って") => desk.act(COMMAND, { op: "chat.send", args: { id: office.id, text, asked } });
  expect(chat(desk, office.id).head.asked).toBeNull();
  expect(send(null)).toBeUndefined();
  question(run, office);
  // 預かりを渡す前に、端末は会話を読み直す。それで「見た」ことにはしない
  const { asked } = chat(desk, office.id).head;
  expect(asked).toBe("q1");
  expect(send(null)).toBe("asking");
  expect(send("q0")).toBe("changed");
  expect(answer).not.toHaveBeenCalled();
  expect(send(asked, "右の案で")).toBeUndefined();
  expect(answer).toHaveBeenCalledWith("右の案で", "q1");
  run.asks = [];
  run.log = [];
  chat(desk, office.id);
  expect(send(asked, "右の案で")).toBe("changed");
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it("見せていない線から、質問のある会話へは入れない", () => {
  const { office, desk, run, answer, dispatch } = deskFixture();
  question(run, office);
  expect(say(desk, office.id, "続きをお願い")).toBe("asking");
  expect(answer).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
});

it("許可の返事を待つ間は指示を受けず、札の番号が同じときだけ答えを渡す", () => {
  const { office, desk, run, dispatch } = deskFixture();
  run.permissions.push(permission(office));
  const { head: shown } = chat(desk, office.id);
  expect(shown).toMatchObject({ send: "no", hold: "asking", asks: [{ type: "permission", text: "npm test", can: true }] });
  expect(say(desk, office.id, "続き")).toBe("asking");
  const reply = (ask: string, answer: Answer) => desk.act(COMMAND, { op: "chat.answer", args: { id: office.id, ask, answer } });
  expect(reply("other", { kind: "allow" })).toBe("changed");
  expect(reply(shown.asks[0].id, { kind: "allow" })).toBeUndefined();
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ t: "permission", askId: "p1", allow: true }));
  // 中身が替わった札には、前に見た札では答えられない
  run.permissions[0] = permission(office, { text: "npm publish" });
  expect(reply(shown.asks[0].id, { kind: "allow" })).toBe("changed");
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it("成果物の確認は、表示した番号を付けて渡し、直しを頼むときは一言が要る", () => {
  const show = () => {
    const made = deskFixture(), { office, desk, run, lead } = made;
    run.approval = { id: "answer1", staffId: lead.id, title: "確認", body: "確認してください", file: null, at: 1 };
    const [{ id: ask }] = chat(desk, office.id).head.asks;
    return { ...made, reply: (answer: Answer) => desk.act(COMMAND, { op: "chat.answer", args: { id: office.id, ask, answer } }) };
  };
  const deny = show();
  expect(deny.reply({ kind: "deny" })).toBe("bad");
  expect(deny.reply({ kind: "deny", note: "表を足して" })).toBeUndefined();
  expect(deny.dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ t: "approve", approvalId: "answer1", ok: false, comment: "表を足して" }));
  const ok = show();
  expect(ok.reply({ kind: "allow" })).toBeUndefined();
  expect(ok.dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ t: "approve", approvalId: "answer1", ok: true }));
  const moved = show();
  moved.run.approval!.id = "answer2";
  expect(moved.reply({ kind: "allow" })).toBe("changed");
  expect(moved.dispatch).not.toHaveBeenCalled();
});

it("同じ札・同じ順番待ちを2回押しても、入るのは1回だけ", () => {
  // 許可
  const allow = deskFixture(), effects = applied(allow);
  allow.run.permissions.push(permission(allow.office));
  allow.run.staff[allow.lead.id] = { ...allow.run.staff[allow.lead.id], started: true, status: "waiting" };
  const answer = (made: typeof allow, value: Answer) => {
    const [{ id: ask }] = chat(made.desk, made.office.id).head.asks;
    return () => made.desk.act(COMMAND, { op: "chat.answer", args: { id: made.office.id, ask, answer: value } });
  };
  const press = answer(allow, { kind: "allow" });
  expect([press(), press()]).toEqual([undefined, "changed"]);
  expect(effects.filter((effect) => effect.t === "permission")).toHaveLength(1);
  // 確認
  const review = deskFixture(), sends = applied(review);
  let run = emptyRun(review.office), at = 10;
  for (const input of [{ t: "boss", text: "作って", at: at++ }, { t: "started", staffId: review.lead.id, sessionKey: "s" },
    ...[{ kind: "assistant_text", text: "[[確認:この案で進めます]]\n1. 見出し\n[[/確認]]" }, { kind: "result", subtype: "success" }]
      .map((ev) => ({ t: "agent", staffId: review.lead.id, ev, at: at++ }))] as OfficeInput[]) run = step(run, review.office, input, "ja").run;
  review.live.set(review.office.id, run);
  const reject = answer(review, { kind: "deny", note: "3行に収めて" });
  expect([reject(), reject()]).toEqual([undefined, "changed"]);
  expect(sends.filter((effect) => effect.t === "send")).toEqual([expect.objectContaining({ text: expect.stringContaining("3行に収めて") })]);
  // 順番待ちの取り消し
  const queued = deskFixture();
  applied(queued);
  queued.run.busy = true;
  queued.run.pending = [BOSS_PREFIX + "表も作って", BOSS_PREFIX + "グラフも"];
  const item = chat(queued.desk, queued.office.id).head.queue![0].id;
  const drop = () => queued.desk.act(COMMAND, { op: "queue.drop", args: { id: queued.office.id, item } });
  expect([drop(), drop()]).toEqual([undefined, "changed"]);
  expect(queued.live.get(queued.office.id)!.pending).toEqual([BOSS_PREFIX + "グラフも"]);
});

it("順番待ちの指示を見せ、選んだ1件だけを取り消す", () => {
  const { office, desk, run, dispatch } = deskFixture();
  run.busy = true;
  run.pending = [BOSS_PREFIX + "表も作って", "【担当の報告】", BOSS_PREFIX + "グラフも", BOSS_PREFIX + "表も作って"];
  const { queue, can, send } = chat(desk, office.id).head;
  expect(send).toBe("queue");
  expect(can).toEqual(expect.arrayContaining(["chat.stop", "queue.drop"]));
  expect(queue!.map((item) => item.text)).toEqual(["表も作って", "グラフも", "表も作って"]);
  expect(new Set(queue!.map((item) => item.id)).size).toBe(3);
  const drop = (item: string) => desk.act(COMMAND, { op: "queue.drop", args: { id: office.id, item } });
  expect(drop("none")).toBe("changed");
  // 前の行が先に進んでも、選んだ文は変わらない
  const before = run.pending;
  run.pending = before.slice(1);
  expect(drop(queue![1].id)).toBeUndefined();
  expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ t: "revise_queue", queue: run.pending, index: 1, change: "remove" }));
  run.pending = before;
  expect(drop(queue![2].id)).toBeUndefined();
  expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ index: 3 }));
  expect(dispatch).toHaveBeenCalledTimes(2);
});

it("止めるのは、画面に出ていたその仕事だけ", () => {
  const { office, desk, run, dispatch } = deskFixture();
  run.busy = true;
  run.jobId = "one";
  const stop = (turn: string | undefined) => desk.act(COMMAND, { op: "chat.stop", args: { id: office.id, turn: turn! } });
  const { turn } = chat(desk, office.id).head;
  run.jobId = "two";
  expect(stop(turn)).toBe("changed");
  expect(stop(chat(desk, office.id).head.turn)).toBeUndefined();
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ t: "stop" }));
});

it.each([true, false])("止めるか確かめている間に次の指示へ進んだら、次の指示までは止めない（並行で受ける %s）", (parallel) => {
  const { office, desk, live, lead, dispatch } = deskFixture();
  let run = emptyRun(office), at = 10;
  const go = (input: OfficeInput) => { live.set(office.id, run = step(run, office, input, "ja").run); };
  const reply = (ev: OfficeAgentEvent) => go({ t: "agent", staffId: lead.id, ev, at: at++ });
  const stop = (turn: string | undefined) => desk.act(COMMAND, { op: "chat.stop", args: { id: office.id, turn: turn! } });
  go({ t: "boss", text: "調べて", at: at++, parallel });
  go({ t: "started", staffId: lead.id, sessionKey: "s" });
  const first = chat(desk, office.id).head;
  expect(first.busy).toBe(true);
  // 返事の文が増えても、順番待ちに足しても、そこから取り消しても、止めたい仕事は同じ
  reply({ kind: "assistant_text", text: "調べています。" });
  go({ t: "boss", text: "図も作って", at: at++, parallel });
  go({ t: "boss", text: "表も作って", at: at++, parallel });
  const { queue } = chat(desk, office.id).head;
  dispatch.mockImplementationOnce((input) => { go(input); return true; });
  expect(desk.act(COMMAND, { op: "queue.drop", args: { id: office.id, item: queue![0].id } })).toBeUndefined();
  dispatch.mockClear();
  expect(chat(desk, office.id).head).toMatchObject({ turn: first.turn, queue: [{ text: "表も作って" }] });
  reply({ kind: "result", subtype: "success" });
  const next = chat(desk, office.id).head;
  expect(next).toMatchObject({ busy: true });
  expect(next.queue).toBeUndefined();
  expect(stop(first.turn)).toBe("changed");
  expect(dispatch).not.toHaveBeenCalled();
  expect(stop(next.turn)).toBeUndefined();
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ t: "stop" }));
});

it("保存などの短い間は送れるまま見せ、続くときだけ止める。呼ぶ側には待つよう伝える", () => {
  vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
  const { office, desk, state } = deskFixture();
  state.ready = false;
  expect(chat(desk, office.id).head.send).toBe("now");
  const call = { op: "chat.send" as const, args: { id: office.id, text: "続き" } };
  expect(desk.pausing(call)).toBe(true);
  expect(desk.act(COMMAND, call)).toBe("pc_only");
  vi.setSystemTime(1_006_000);
  expect(chat(desk, office.id).head).toMatchObject({ send: "no", hold: "pc_only" });
  state.ready = true;
  expect(chat(desk, office.id).head.send).toBe("now");
  expect(desk.pausing(call)).toBe(false);
  state.settled = false;
  expect(desk.pausing({ op: "chat.start", args: { project: null, text: "新しい仕事" } })).toBe(true);
  expect(desk.pausing(call)).toBe(false);
});

it("一覧の置き場所を端末から変える。返事を待つ会話は片付けない", () => {
  const { office, desk, run, state, live } = deskFixture([makeOffice("b"), makeOffice("c")]);
  const place = (args: object) => desk.act(COMMAND, { op: "chat.place", args } as DoCall);
  const at = (id: string) => list(desk).rows[id];
  expect(place({ ids: ["b"], to: "pin" })).toBeUndefined();
  expect(at("b")).toMatchObject({ section: "pinned", pin: true });
  expect(place({ ids: ["b", "c"], to: "done" })).toBeUndefined();
  expect([at("b").section, at("c").section]).toEqual(["archived", "archived"]);
  expect(place({ ids: ["b"], to: "open" })).toBeUndefined();
  expect(at("b").section).toBe("active");
  const until = Date.now() + 86_400_000;
  expect(place({ ids: ["b"], to: "later", until })).toBeUndefined();
  expect(at("b")).toMatchObject({ section: "later", until });
  expect(place({ ids: ["b"], to: "unread" })).toBeUndefined();
  expect(at("b")).toMatchObject({ unread: true });
  expect(place({ ids: ["b"], to: "read" })).toBeUndefined();
  expect(at("b").unread).toBeUndefined();
  expect(place({ ids: ["b"], to: "hide" })).toBeUndefined();
  expect(at("b")).toBeUndefined();
  expect((desk.table({ ch: "list", limit: 20, sections: ["stored", "hidden"] }) as Tables["list"]).order).toEqual(["b"]);
  question(run, office);
  live.set(office.id, { ...run });
  expect(place({ ids: ["open"], to: "done" })).toBe("asking");
  expect(place({ ids: ["open"], to: "pin" })).toBeUndefined();
  expect(place({ ids: ["none"], to: "pin" })).toBe("gone");
  for (const args of [{ ids: [], to: "pin" }, { ids: ["b", "b"], to: "pin" }, { ids: ["b"], to: "delete" }, { ids: ["b"], to: "constructor" },
    { ids: ["b"], to: "later", until: 1 }]) expect(place(args)).toBe("bad");
  state.control = false;
  expect(place({ ids: ["b"], to: "pin" })).toBe("view_only");
  expect(arrangement(office).value.position?.mode).toBe("pinned");
});

it("閉じている会話は、読んだ時点の記録に一通だけ入れて続ける", () => {
  const other = makeOffice("closed"), { desk, resume, save } = deskFixture([other]);
  const saved = emptyRun(other);
  saved.log.push({ id: "m1", kind: "boss", staffId: null, text: "前の依頼", at: 5 });
  save(other, saved);
  const shown = chat(desk, other.id);
  expect(shown.head).toMatchObject({ send: "now", busy: false, can: expect.arrayContaining(["chat.send"]) });
  expect(shown.order).toEqual(["m1"]);
  const raw = localStorage.getItem(PROJECT_RUN + other.id);
  expect(say(desk, other.id, "続きをお願い")).toBeUndefined();
  expect(resume).toHaveBeenCalledWith(other, raw, { t: "boss", text: "続きをお願い", at: expect.any(Number) });
  resume.mockReturnValueOnce("full");
  expect(say(desk, other.id, "続きをお願い")).toBe("full");
});

it("閉じている会話の質問と確認にも、端末から答えられる", () => {
  const asked = makeOffice("asked"), wants = makeOffice("wants"), { desk, resume, save } = deskFixture([asked, wants]);
  const first = emptyRun(asked);
  question(first, asked);
  save(asked, reconcileRun(first, asked, { locale: "ja" }));
  expect(say(desk, asked.id, "右の案で", chat(desk, asked.id).head.asked)).toBeUndefined();
  expect(resume).toHaveBeenLastCalledWith(asked, expect.any(String), { t: "boss", text: "右の案で", askId: "q1", at: expect.any(Number) });
  const second = emptyRun(wants);
  second.approval = { id: "a1", staffId: leadOf(wants)!.id, title: "案", body: "この案で進めます", file: null, at: 9 };
  save(wants, second);
  const [ask] = chat(desk, wants.id).head.asks;
  expect(ask).toMatchObject({ type: "approval", can: true });
  expect(desk.act(COMMAND, { op: "chat.answer", args: { id: wants.id, ask: ask.id, answer: { kind: "allow" } } })).toBeUndefined();
  expect(resume).toHaveBeenLastCalledWith(wants, expect.any(String), { t: "approve", approvalId: "a1", ok: true, comment: "", at: expect.any(Number) });
});

it("閉じたときに途中だった会話は、止まっていることを知らせて続けられる", () => {
  const other = makeOffice("closed"), { desk, save, resume } = deskFixture([other]);
  save(other, { ...emptyRun(other), interruption: { workers: 1, approvals: 0, awaiting: 0, held: 0 } });
  const shown = chat(desk, other.id);
  expect(shown.head.send).toBe("now");
  expect(shown.rows["note:stopped"]).toMatchObject({ kind: "note", problem: true, next: "resume" });
  expect(say(desk, other.id, "続けて")).toBeUndefined();
  expect(resume).toHaveBeenCalledOnce();
});

it("ほかの窓が動かしている会話と、場所の無い会話には入れない", () => {
  const busy = makeOffice("busy"), loose = makeOffice("loose", { workspace: null }), { desk, save, resume } = deskFixture([busy, loose]);
  save(busy, { ...emptyRun(busy), busy: true });
  expect(chat(desk, busy.id).head).toMatchObject({ send: "no", hold: "pc_only", busy: true });
  expect(say(desk, busy.id, "続き")).toBe("pc_only");
  expect(chat(desk, loose.id).head).toMatchObject({ send: "no", hold: "pc_only" });
  expect(say(desk, loose.id, "続き")).toBe("pc_only");
  expect(resume).not.toHaveBeenCalled();
});

it("読めない記録の会話も一覧に残し、PC で開くよう伝える", () => {
  const other = makeOffice("broken"), { desk } = deskFixture([other]);
  localStorage.setItem(PROJECT_RUN + other.id, "{");
  expect(list(desk).rows[other.id].state).toBe("problem");
  expect(chat(desk, other.id)).toMatchObject({ head: { send: "no", hold: "pc_only", can: [] },
    rows: { "note:unread": { kind: "note", problem: true, next: "pc" } } });
  expect(say(desk, other.id, "続き")).toBe("gone");
});

it("停止中の会話の行は使い回し、別の窓の保存・再開・破損は、その場で出す", () => {
  const other = makeOffice("another"), { desk, live, save } = deskFixture([other]);
  const saved = emptyRun(other), row = () => list(desk).rows[other.id];
  save(other, saved);
  const first = row();
  expect(first.state).toBe("idle");
  expect(row()).toEqual(first);
  saved.log.push({ id: "msg", kind: "boss", staffId: null, text: "確認したい", at: 45 });
  save(other, saved);
  expect(row().at).toBe(45);
  live.set(other.id, { ...saved, busy: true });
  expect(row().state).toBe("working");
  live.delete(other.id);
  expect(row().state).toBe("idle");
  localStorage.setItem(PROJECT_RUN + other.id, "{");
  expect(row().state).toBe("problem");
});

it("取りまとめ役の AI を、出している候補の中から選んだ物に替える", () => {
  const closed = makeOffice("closed");
  const { office, desk, assign, state } = deskFixture([closed]);
  expect(head(desk).dos).toContain("chat.agent");
  for (const id of [office.id, closed.id]) expect(chat(desk, id).head.can).toContain("chat.agent");
  const swap = (id: string, agent: object, windows?: string[]) => desk.act(COMMAND, { op: "chat.agent", args: { id, agent } } as DoCall, windows);
  expect(swap(office.id, { provider: "claude", model: "opus" }, ["open"])).toBeUndefined();
  expect(assign).toHaveBeenLastCalledWith(office, null, { provider: "claude", choice: { model: "opus" } }, ["open"]);
  expect(swap(closed.id, { provider: "claude", model: "haiku" }, ["open"])).toBeUndefined();
  expect(assign).toHaveBeenLastCalledWith(closed, null, { provider: "claude", choice: { model: "haiku" } }, ["open"]);
  assign.mockClear();
  // いまと同じ物なら、何も書かずに済ませる
  expect(swap(office.id, chat(desk, office.id).head.agent)).toBeUndefined();
  expect(swap(office.id, { provider: "claude", model: "no-such-model" })).toBe("changed");
  expect(swap(office.id, { provider: "claude", account: "other" })).toBe("bad");
  expect(swap(office.id, { provider: "codex" })).toBe("not_ready");
  expect(desk.act(COMMAND, { op: "chat.agent", args: { id: office.id } } as unknown as DoCall)).toBe("bad");
  expect(swap("none", { provider: "claude", model: "opus" })).toBe("gone");
  state.control = false;
  expect(swap(office.id, { provider: "claude", model: "opus" })).toBe("view_only");
  expect(chat(desk, office.id).head.can).toEqual([]);
  expect(assign).not.toHaveBeenCalled();
});

it.each(["作業中", "質問", "許可", "預かった指示", "上限の待ち", "名簿の変更"])("%sの間は、取りまとめ役の AI を替えない", (when) => {
  const { office, desk, run, lead, assign } = deskFixture();
  if (when === "名簿の変更") {
    chat(desk, office.id);
    lead.manual = "作業変更";
  } else {
    if (when === "作業中") run.busy = true;
    if (when === "質問") question(run, office);
    if (when === "許可") run.permissions = [permission(office)];
    if (when === "預かった指示") run.pending = [BOSS_PREFIX + "次はこれ"];
    if (when === "上限の待ち") run.limitWait = { until: 1, source: "claude" } as unknown as OfficeRun["limitWait"];
    expect(chat(desk, office.id).head.can).not.toContain("chat.agent");
  }
  expect(desk.act(COMMAND, { op: "chat.agent", args: { id: office.id, agent: { provider: "claude", model: "opus" } } }))
    .toBe(when === "質問" || when === "許可" ? "asking" : "changed");
  expect(assign).not.toHaveBeenCalled();
});
