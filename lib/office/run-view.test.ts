// @vitest-environment node
import { describe, expect, it } from "vitest";
import { controlBody, controlPath, controlTempName, latestRunOpen, newControlId, noteOutcome, onRunPane, requestRunPane, RUN_NOTE_MAX, runLogView, runTakesNote, RunStartSeen } from "./run-view";

const J = (o: unknown) => JSON.stringify(o);
const START = (run_id: string, title = "見出しを直す") => J({ type: "run.started", run_id, goal_id: "1a2b3c4d-0000", title, agent: "claude", at: "2026-12-03T10:00:00Z" });
const END = (run_id: string, stopped = false) => J({ type: "run.ended", run_id, stopped, code: stopped ? -1 : 0, at: "2026-12-03T10:05:00Z" });
const CL_TEXT = (text: string) => J({ type: "assistant", message: { content: [{ type: "text", text }] } });
const CL_TOOL = (name: string, input: unknown) => J({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });

describe("runLogView：記録をペインの行と「いま」にする", () => {
  it("始まり → 文と道具 → 作業中（受け箱が読まれている間）", () => {
    const v = runLogView([START("r1"), CL_TEXT("index.html を読みます"), CL_TOOL("Read", { file_path: "site/index.html" })].join("\n"));
    expect(v.title).toBe("見出しを直す");
    expect(v.runId).toBe("r1");
    expect(v.running).toBe(true);
    expect(v.state).toBe("working");
    expect(v.lines.map((l) => l.kind)).toEqual(["start", "text", "tool"]);
    expect(v.lines[2].text).toBe("Read（site/index.html）");
  });

  it("終わり：普通に終わった／止めた／人の返事待ちで止まった、を見分ける", () => {
    expect(runLogView([START("r1"), END("r1")].join("\n"))).toMatchObject({ running: false, state: "done" });
    expect(runLogView([START("r1"), END("r1", true)].join("\n"))).toMatchObject({ running: false, state: "stopped" });
    const waiting = runLogView([START("r1"), CL_TOOL("mcp__run__request_approval", { title: "公開してよいか" }), END("r1")].join("\n"));
    expect(waiting).toMatchObject({ running: false, state: "waiting" });
    expect(waiting.lines.find((l) => l.kind === "tool")?.text).toBe("RUNner：request_approval（公開してよいか）");
  });

  it("同じゴールの次の依頼が始まったら、新しい依頼の題と「作業中」に変わる", () => {
    const v = runLogView([START("r1", "前の依頼"), END("r1"), START("r2", "次の依頼")].join("\n"));
    expect(v).toMatchObject({ runId: "r2", title: "次の依頼", running: true, state: "working" });
  });

  it("Codex の文と道具も読む", () => {
    const v = runLogView([
      START("r1"),
      J({ type: "item.completed", item: { type: "agent_message", text: "直しました" } }),
      J({ type: "item.started", item: { type: "command_execution", command: "npm test" } }),
      J({ type: "item.started", item: { type: "mcp_tool_call", server: "run", tool: "run_checks", arguments: {} } }),
    ].join("\n"));
    expect(v.lines.slice(1).map((l) => l.text)).toEqual(["直しました", "Bash（npm test）", "RUNner：run_checks"]);
  });

  it("ランナー 0.8.3 以前（始まりの行が無い）は「まだ始まっていない」のまま＝ペインを開かない", () => {
    const v = runLogView([CL_TEXT("やります"), CL_TOOL("Read", { file_path: "a" })].join("\n"));
    expect(v.running).toBe(false);
    expect(v.runId).toBeNull();
  });

  it("途中から始まる末尾・壊れた行・JSON でない行は読み飛ばす", () => {
    const v = runLogView(`tle":"x"}\n{broken\nError: x\n${START("r1")}\n`);
    expect(v.runId).toBe("r1");
  });
});

describe("追加の指示の行き先（pc.note）と、起動できなかった終わり", () => {
  const NOTE = (id: string, delivered: boolean) => J({ type: "pc.note", run_id: "r1", id, delivered, at: "x" });
  it("記録の pc.note で、渡した／渡さなかったを見分ける。消えたこと自体は「届いた」の証拠にしない", () => {
    const v = runLogView([START("r1"), NOTE("u1_a", true), NOTE("u2_b", false), END("r1")].join("\n"));
    expect(noteOutcome("u1_a", true, v)).toBe("delivered");
    expect(noteOutcome("u2_b", true, v)).toBe("stopped");
  });
  it("行が無いまま消えた＝届いた（古いランナー・止める）。消える前に終わった＝届けられなかった。動いている間は待ち", () => {
    const running = runLogView(START("r1"));
    const ended = runLogView([START("r1"), END("r1")].join("\n"));
    expect(noteOutcome("u3_c", true, running)).toBe("delivered");
    expect(noteOutcome("u3_c", false, running)).toBe("waiting");
    expect(noteOutcome("u3_c", false, ended)).toBe("missed");
  });
  it("消えたあとで pc.note の行が読めたら、表示が「渡さなかった」に直る", () => {
    expect(noteOutcome("u4_d", true, runLogView(START("r1")))).toBe("delivered");
    expect(noteOutcome("u4_d", true, runLogView([START("r1"), NOTE("u4_d", false)].join("\n")))).toBe("stopped");
  });
  it("渡さなかった理由：refused／not_sent（run_id は null）を見分ける。知らない理由は「止まった・終わった」と同じ", () => {
    const R = (id: string, reason: string, run_id: string | null = "r1") => J({ type: "pc.note", run_id, id, delivered: false, reason, at: "x" });
    const v = runLogView([START("r1"), R("u6_a", "refused"), START("r2"), R("u7_b", "not_sent", null), R("u8_c", "something_new")].join("\n"));
    expect(noteOutcome("u6_a", true, v)).toBe("refused");
    expect(noteOutcome("u7_b", true, v)).toBe("not_sent");
    expect(noteOutcome("u8_c", true, v)).toBe("stopped");
  });
  it("🚨 形の合わない番号の pc.note は読まない", () => {
    const v = runLogView([START("r1"), J({ type: "pc.note", id: "../x", delivered: true }), J({ type: "pc.note", id: "u5", delivered: "yes" })].join("\n"));
    expect(v.notes).toEqual({});
  });
  it("AI を起動できなかった終わり（code -1・reason）は「始められませんでした」で、作業中のまま残らない", () => {
    const v = runLogView([START("r1"), J({ type: "run.ended", run_id: "r1", stopped: false, code: -1, reason: "AI を起動できませんでした：claude が見つかりません", at: "x" })].join("\n"));
    expect(v).toMatchObject({ running: false, state: "failed", reason: "AI を起動できませんでした：claude が見つかりません" });
    expect(runLogView([START("r1"), END("r1"), START("r2")].join("\n")).reason).toBeNull();
  });
});

describe("RunStartSeen：同じ依頼でペインを2回開かない", () => {
  it("動いている依頼を1回だけ返す。終わった依頼・別の依頼は別に扱う", () => {
    const seen = new RunStartSeen();
    const log1 = [START("r1"), CL_TEXT("a")].join("\n");
    expect(seen.check("1a2b3c4d", log1)?.runId).toBe("r1");
    expect(seen.check("1a2b3c4d", `${log1}\n${CL_TEXT("b")}`)).toBeNull();
    expect(seen.check("1a2b3c4d", `${log1}\n${END("r1")}`)).toBeNull();
    expect(seen.check("1a2b3c4d", `${log1}\n${END("r1")}\n${START("r2")}`)?.runId).toBe("r2");
    expect(seen.check("ffff0000", [START("r9"), END("r9")].join("\n"))).toBeNull();
  });
});

describe("受け箱（.run-control）", () => {
  it("場所はゴールの作業フォルダの1つ上の .run-control/<ゴール8桁>/<番号>.json（AI が動く場所の外）", () => {
    expect(controlPath("D:/run-work/1a2b3c4d", "1a2b3c4d", "u1_abc")).toBe("D:/run-work/.run-control/1a2b3c4d/u1_abc.json");
    expect(controlPath("E:\\work\\run-work\\1a2b3c4d\\", "1a2b3c4d", "x")).toBe("E:\\work\\run-work/.run-control/1a2b3c4d/x.json");
  });

  it("🚨 形の合わない番号・フォルダとゴールの食い違いには書かない（ほかの場所に書かない）", () => {
    expect(controlPath("D:/run-work/1a2b3c4d", "1a2b3c4d", "../../evil")).toBeNull();
    expect(controlPath("D:/run-work/1a2b3c4d", "1a2b3c4d", "a b")).toBeNull();
    expect(controlPath("D:/run-work/1a2b3c4d", "1a2b3c4d", "x".repeat(65))).toBeNull();
    expect(controlPath("D:/run-work/ffff0000", "1a2b3c4d", "x")).toBeNull();
    expect(controlPath("D:/run-work/1a2b3c4d", "../x", "x")).toBeNull();
    expect(controlPath("1a2b3c4d", "1a2b3c4d", "x")).toBeNull();
  });

  it("🚨 書いている途中の名前はランナーが読まない形（<番号>.json ではない）", () => {
    const id = newControlId();
    const temp = controlTempName(id)!;
    expect(temp).not.toMatch(/^[A-Za-z0-9_-]{1,64}\.json$/);
    expect(temp.startsWith(id)).toBe(true);
    expect(controlTempName("../x")).toBeNull();
  });

  it("番号はランナーの名前の決まりに合う・重ならない", () => {
    const a = newControlId(1_700_000_000_000, () => 0.1);
    const b = newControlId(1_700_000_000_000, () => 0.2);
    expect(a).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(a).not.toBe(b);
  });

  it("中身：止める／前後の空白を落とした指示。空・長すぎる指示は作らない", () => {
    expect(JSON.parse(controlBody({ stop: true })!)).toEqual({ stop: true });
    expect(JSON.parse(controlBody({ note: "  見出しを短く  " })!)).toEqual({ note: "見出しを短く" });
    expect(controlBody({ note: "   " })).toBeNull();
    expect(JSON.parse(controlBody({ note: "止めて", runId: "run-A" })!)).toEqual({ note: "止めて", run_id: "run-A" });
    expect(JSON.parse(controlBody({ note: "止めて", runId: null })!)).toEqual({ note: "止めて" });
    expect(controlBody({ note: "あ".repeat(RUN_NOTE_MAX + 1) })).toBeNull();
    // 上限ちょうどでも 8KB（ランナーが読む上限）を超えない
    expect(new TextEncoder().encode(controlBody({ note: "あ".repeat(RUN_NOTE_MAX) })!).length).toBeLessThanOrEqual(8192);
  });
});

describe("ペインを開く頼み", () => {
  it("受け取り手がいなければ false で預かり、できたときに渡す。ゴールの番号の形が合わなければ頼まない", () => {
    expect(requestRunPane({ key: "1a2b3c4d", folder: "D:/run-work/1a2b3c4d", title: "t" })).toBe(false);
    const got: string[] = [];
    expect(requestRunPane({ key: "1a2b3c4d", folder: "D:/run-work/1a2b3c4d", title: "新しい題" })).toBe(false);
    const off = onRunPane((r) => got.push(`${r.key}:${r.title}`));
    // 同じ仕事は新しい方だけ。一度渡した物は、次の受け取り手には渡さない
    expect(got).toEqual(["1a2b3c4d:新しい題"]);
    const again: string[] = [];
    onRunPane((r) => again.push(r.key))();
    expect(again).toEqual([]);
    expect(requestRunPane({ key: "../x", folder: "D:/x", title: "t" })).toBe(false);
    expect(requestRunPane({ key: "1a2b3c4d", folder: "D:/run-work/1a2b3c4d", title: "t" })).toBe(true);
    expect(got).toEqual(["1a2b3c4d:新しい題", "1a2b3c4d:t"]);
    off();
  });
});

describe("監査 2026-12-03：末尾から押し出された行・0 以外の終わり・入る前の確かめ", () => {
  const MANY = Array.from({ length: 70 }, () => CL_TEXT("x".repeat(1024))).join("\n");
  it("🚨 始まりの行が末尾の外に出ても、前の回を引き継いで「動いている」のまま（［止める］が消えない）", () => {
    const first = runLogView([START("r1"), CL_TEXT("a")].join("\n"));
    const later = runLogView(MANY, first);
    expect(later).toMatchObject({ runId: "r1", running: true, state: "working", title: "見出しを直す" });
    // 引き継ぎが無ければ（前の回を渡さなければ）判定できない＝この試験が引き継ぎを見ている
    expect(runLogView(MANY).running).toBe(false);
    // 終わりの行が来たら、引き継がずに終わる
    expect(runLogView(`${MANY}\n${END("r1")}`, later)).toMatchObject({ running: false, state: "done" });
  });
  it("🚨 一度読めた「渡さなかった」は、その行が押し出されたあとも「届けました」に戻らない", () => {
    const seen = runLogView([START("r1"), J({ type: "pc.note", run_id: "r1", id: "u1_a", delivered: false, reason: "refused", at: "x" })].join("\n"));
    const later = runLogView(MANY, seen);
    expect(noteOutcome("u1_a", true, later)).toBe("refused");
    expect(noteOutcome("u1_a", true, runLogView(MANY))).toBe("delivered");
  });
  it("🚨 理由が無くても 0 以外で終わったら「うまく終わらなかった」。止めたときは「止めた」", () => {
    const v = runLogView([START("r1"), J({ type: "run.ended", run_id: "r1", stopped: false, code: 1, at: "x" })].join("\n"));
    expect(v).toMatchObject({ state: "failed", code: 1, reason: null });
    expect(v.lines.at(-1)).toEqual({ kind: "end", text: "code:1" });
    expect(runLogView([START("r1"), J({ type: "run.ended", run_id: "r1", stopped: true, code: -1, at: "x" })].join("\n"))).toMatchObject({ state: "stopped", code: null });
  });
  it("🚨 前の依頼の終わりの理由・終了コードを、次の依頼に残さない", () => {
    const v = runLogView([START("r1"), J({ type: "run.ended", run_id: "r1", stopped: false, code: -1, reason: "AI を起動できませんでした", at: "x" }), START("r2")].join("\n"));
    expect(v).toMatchObject({ runId: "r2", state: "working", reason: null, code: null });
  });
  it("latestRunOpen：いちばん新しい依頼が動いているか（区切りの行が無ければ判定しない）", () => {
    expect(latestRunOpen([START("r1"), END("r1")].join("\n"))).toBe(false);
    expect(latestRunOpen([START("r1"), END("r1"), START("r2"), CL_TEXT("a")].join("\n"))).toBe(true);
    expect(latestRunOpen(CL_TEXT("a"))).toBeNull();
  });
});

describe("runLogView：RUNner 側で起きたこと・会話の AI の依頼（ランナー 0.8.8〜・段4）", () => {
  it("画面からの指示・受け取った時刻・承認・検査を info の行にする", () => {
    const v = runLogView([
      START("r1"),
      J({ type: "note.web", run_id: "r1", id: "w1", text: "見出しも直して", at: "2026-12-06T10:00:00Z" }),
      J({ type: "note.given", run_id: "r1", id: "w1", from: "web", at: "2026-12-06T10:02:00Z" }),
      J({ type: "note.given", run_id: "r1", id: "n-123", from: "pc", at: "2026-12-06T10:03:00Z" }),
      J({ type: "approval", run_id: "r1", id: "a1", state: "pending", what: "メールを送る", at: "2026-12-06T10:04:00Z" }),
      J({ type: "checks", run_id: "r1", total: 3, ok: 3, ng: 0, unknown: 0, at: "2026-12-06T10:05:00Z" }),
    ].join("\n"));
    const info = v.lines.filter((l) => l.kind === "info").map((l) => l.text);
    expect(info).toEqual(["webNote", "givenWeb", "givenPc", "approval.pending", "checksPass"]);
    expect(v.lines.find((l) => l.text === "webNote")?.params?.text).toBe("見出しも直して");
    expect(v.given["n-123"]).toBe("2026-12-06T10:03:00Z");
    expect(v.target).toBe("pc");
  });
  it("承認待ちのまま終わったら「返事を待っています」", () => {
    const v = runLogView([START("r1"), J({ type: "approval", id: "a1", state: "pending", what: "送る" }), END("r1")].join("\n"));
    expect(v.state).toBe("waiting");
  });
  it("検査が全部は通っていなければ checks（件数つき）", () => {
    const v = runLogView([START("r1"), J({ type: "checks", total: 3, ok: 1, ng: 1, unknown: 1, at: "x" })].join("\n"));
    expect(v.lines.at(-1)).toEqual({ kind: "info", text: "checks", params: { ok: "1", total: "3", ng: "1", unknown: "1" } });
  });
  it("形の違う行（番号の形・知らない状態・時刻なし）は出さない", () => {
    const v = runLogView([START("r1"), J({ type: "note.given", id: "../x", from: "pc", at: "2026-12-06T10:00:00Z" }), J({ type: "note.given", id: "ok1", from: "pc" }), J({ type: "approval", id: "a", state: "maybe", what: "x" })].join("\n"));
    expect(v.lines.filter((l) => l.kind === "info")).toEqual([]);
    expect(v.given).toEqual({});
  });
  it("会話の AI の依頼（target: chat）は印を付け、run.status の一言と状態を出す", () => {
    const v = runLogView([
      J({ type: "run.started", run_id: "c1", goal_id: "1a2b3c4d-0000", title: "LPを直す", agent: "chat", target: "chat", at: "2026-12-06T10:00:00Z" }),
      J({ type: "run.status", run_id: "c1", target: "chat", status: "running", message: "見出しを直しています" }),
      J({ type: "run.status", run_id: "c1", target: "chat", status: "waiting_human", message: "どちらの案にしますか" }),
    ].join("\n"));
    expect(v.target).toBe("chat");
    expect(v.running).toBe(true);
    expect(v.state).toBe("waiting");
    expect(v.lines.map((l) => l.kind)).toEqual(["start", "info", "text", "text"]);
  });
  it("始まりの行が押し出されても、会話の AI の依頼だったことを引き継ぐ", () => {
    const first = runLogView(J({ type: "run.started", run_id: "c1", title: "LP", target: "chat" }));
    const next = runLogView(J({ type: "run.status", status: "running", message: "続き" }), first);
    expect(next.target).toBe("chat");
  });
  it("古いランナー（target が無い run.started）は pc", () => {
    expect(runLogView(START("r1")).target).toBe("pc");
  });
});

describe("監査 2026-12-06 第10回：別の依頼の終わり・始まりの行が無い会話の依頼", () => {
  const J = (o: unknown) => JSON.stringify(o);
  it("前の依頼の終わりが新しい依頼の後ろに来ても、新しい依頼は動いたまま（r10-3）", () => {
    const v = runLogView([
      J({ type: "run.started", run_id: "c2", title: "2つ目", target: "chat" }),
      J({ type: "run.status", run_id: "c2", target: "chat", status: "running", message: "調査中" }),
      J({ type: "run.ended", run_id: "c1", target: "chat", stopped: true, code: 0 }),
    ].join("\n"));
    expect(v.runId).toBe("c2");
    expect(v.running).toBe(true);
    expect(v.state).toBe("working");
  });
  it("始まりの行が無くても、状態の行から会話の依頼と分かる（r10-4）", () => {
    const v = runLogView(J({ type: "run.status", run_id: "c1", target: "chat", status: "running", message: "調査中" }));
    expect(v.target).toBe("chat");
    expect(v.runId).toBe("c1");
    expect(v.running).toBe(true);
  });
  it("始まりの行が無くても、終わりの行から会話の依頼と分かる（r10-4）", () => {
    const v = runLogView(J({ type: "run.ended", run_id: "c1", target: "chat", stopped: false, code: 0 }));
    expect(v.target).toBe("chat");
    expect(v.running).toBe(false);
  });
  it("前の回が PC の依頼でも、会話の依頼の状態の行が来たら会話の依頼に切り替える", () => {
    const prev = runLogView([J({ type: "run.started", run_id: "p1", title: "PC" }), J({ type: "run.ended", run_id: "p1", stopped: false, code: 0 })].join("\n"));
    const v = runLogView(J({ type: "run.status", run_id: "c9", target: "chat", status: "running", message: "x" }), prev);
    expect(v.target).toBe("chat");
    expect(v.runId).toBe("c9");
  });
});

describe("監査 2026-12-07 第15回：0.9.1 の上に載せた段4", () => {
  const J = (o: unknown) => JSON.stringify(o);
  it("会話の依頼には、音声でも追加の指示を送らない（r15-1）", () => {
    const chat = runLogView(J({ type: "run.started", run_id: "c1", target: "chat" }));
    expect(chat.running).toBe(true);
    expect(runTakesNote(chat)).toBe(false);
    expect(runTakesNote(runLogView(J({ type: "run.started", run_id: "p1" })))).toBe(true);
    expect(runTakesNote(null)).toBe(false);
  });
  it("会話の依頼は、途中で返事待ちになっても終われば「終わりました」（r15-2）", () => {
    const v = runLogView([
      J({ type: "run.started", run_id: "c1", target: "chat" }),
      J({ type: "run.status", run_id: "c1", target: "chat", status: "waiting_human" }),
      J({ type: "run.ended", run_id: "c1", target: "chat", stopped: false, code: 0 }),
    ].join("\n"));
    expect(v.state).toBe("done");
  });
  it("返事の済んだ承認は、終わりに待ちとして残らない（r15-3）", () => {
    const v = runLogView([
      J({ type: "run.started", run_id: "p1" }),
      J({ type: "approval", run_id: "p1", id: "a1", state: "pending", what: "投稿" }),
      J({ type: "approval", run_id: "p1", id: "a1", state: "approved", what: "投稿" }),
      J({ type: "run.ended", run_id: "p1", stopped: false, code: 0 }),
    ].join("\n"));
    expect(v.state).toBe("done");
  });
  it("返事の無い承認が残ったまま終われば待ち・前の依頼の承認は持ち越さない（r15-3）", () => {
    const pend = runLogView([
      J({ type: "run.started", run_id: "p1" }),
      J({ type: "approval", run_id: "p1", id: "a1", state: "pending", what: "投稿" }),
      J({ type: "run.ended", run_id: "p1", stopped: false, code: 0 }),
    ].join("\n"));
    expect(pend.state).toBe("waiting");
    const next = runLogView([
      J({ type: "run.started", run_id: "p1" }),
      J({ type: "approval", run_id: "p1", id: "a1", state: "pending", what: "投稿" }),
      J({ type: "run.started", run_id: "p2" }),
      J({ type: "run.ended", run_id: "p2", stopped: false, code: 0 }),
    ].join("\n"));
    expect(next.state).toBe("done");
  });
});

describe("監査 2026-12-07 第16回：承認の直しの直し", () => {
  const J = (o: unknown) => JSON.stringify(o);
  it("承認の行が末尾から押し出されても、返事の無い承認を覚えている（r16-2）", () => {
    const first = runLogView([J({ type: "run.started", run_id: "p1" }), J({ type: "approval", run_id: "p1", id: "a1", state: "pending", what: "投稿" })].join("\n"));
    const mid = runLogView(J({ type: "assistant", message: { content: [{ type: "text", text: "作業中" }] } }), first);
    const end = runLogView(J({ type: "run.ended", run_id: "p1", stopped: false, code: 0 }), mid);
    expect(end.state).toBe("waiting");
  });
  it("承認のお願いの道具で立った待ちは、返事が来れば下りる（r16-3）", () => {
    const v = runLogView([
      J({ type: "run.started", run_id: "p1" }),
      J({ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__run__request_approval", input: { title: "投稿" } }] } }),
      J({ type: "approval", run_id: "p1", id: "a1", state: "pending", what: "投稿" }),
      J({ type: "approval", run_id: "p1", id: "a1", state: "rejected", what: "投稿" }),
      J({ type: "run.ended", run_id: "p1", stopped: false, code: 0 }),
    ].join("\n"));
    expect(v.state).toBe("done");
  });
  it("新しい依頼が始まったら、前の依頼の承認は引き継がない", () => {
    const first = runLogView([J({ type: "run.started", run_id: "p1" }), J({ type: "approval", run_id: "p1", id: "a1", state: "pending", what: "投稿" })].join("\n"));
    const v = runLogView([J({ type: "run.started", run_id: "p2" }), J({ type: "run.ended", run_id: "p2", stopped: false, code: 0 })].join("\n"), first);
    expect(v.state).toBe("done");
  });
});

describe("監査 2026-12-07 第17回：待ちの出どころと別の依頼の承認", () => {
  const J = (o: unknown) => JSON.stringify(o);
  const tool = (name: string, input: unknown) => J({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
  it("承認の返事では、人への質問の待ちは下ろさない（r17-1）", () => {
    const v = runLogView([
      J({ type: "run.started", run_id: "p1" }),
      J({ type: "approval", run_id: "p1", id: "a1", state: "pending", what: "投稿" }),
      tool("mcp__run__report_run_status", { status: "waiting_human", question: "予算は？" }),
      J({ type: "approval", run_id: "p1", id: "a1", state: "approved", what: "投稿" }),
      J({ type: "run.ended", run_id: "p1", stopped: false, code: 0 }),
    ].join("\n"));
    expect(v.state).toBe("waiting");
  });
  it("遅れて届いた前の依頼の承認は、新しい依頼に数えない（r17-2）", () => {
    const v = runLogView([
      J({ type: "run.started", run_id: "p1" }),
      J({ type: "run.ended", run_id: "p1", stopped: false, code: 0 }),
      J({ type: "run.started", run_id: "p2" }),
      J({ type: "approval", run_id: "p1", id: "a1", state: "pending", what: "投稿" }),
      tool("Read", { file_path: "index.html" }),
      J({ type: "run.ended", run_id: "p2", stopped: false, code: 0 }),
    ].join("\n"));
    expect(v.state).toBe("done");
    expect(v.approvals).toEqual([]);
  });
});
