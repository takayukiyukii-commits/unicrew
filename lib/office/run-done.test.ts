import { describe, expect, it } from "vitest";
import { acceptDoneNote, runStartedSince, loadTaskQueue, markTaskSent, queueTaskDone, loadEntered, markEntered, DONE_HOWTO_NAME, DONE_NOTE_NAME, doneHowto, doneHowtoArgs, donePath, doneResults, goalDoneBody, parseDoneNote, runBaseOf, settleDone, taskDoneBody, trackDone, DONE_WAIT_MS } from "./run-done";
import { resumeCommand } from "./run-resume";

const CL = "6f1c2a9e-1b2c-4d3e-8f90-0a1b2c3d4e5f";

describe("UNICREW だけで終わった仕事を RUNner に書き込む（run-done）", () => {
  it("受け箱の場所：<作業の置き場>/.run-control/_done/<番号>.json。形の合わない番号には書かない", () => {
    expect(donePath("D:/run-work", "u1_abc")).toBe("D:/run-work/.run-control/_done/u1_abc.json");
    expect(donePath("D:/run-work/", "../x")).toBeNull();
    expect(donePath("", "u1")).toBeNull();
    expect(runBaseOf("D:/run-work/1a2b3c4d", "1a2b3c4d")).toBe("D:/run-work");
    expect(runBaseOf("D:/run-work/ffff0000", "1a2b3c4d")).toBeNull();
  });

  it("A（ゴールを完了に）・B（済んだタスク）の中身。空・形違いは作らない。8KB に収める", () => {
    expect(JSON.parse(goalDoneBody("1A2B3C4D", "  見出しを直した ")!)).toEqual({ kind: "goal_done", goal_key: "1a2b3c4d", summary: "見出しを直した" });
    expect(goalDoneBody("../x", "a")).toBeNull();
    expect(goalDoneBody("1a2b3c4d", "  ")).toBeNull();
    const b = JSON.parse(taskDoneBody(" LPの\n見出しを直して ", "直しました", Date.UTC(2026, 11, 3))!);
    expect(b).toEqual({ kind: "task_done", title: "LPの 見出しを直して", summary: "直しました", at: "2026-12-03T00:00:00.000Z" });
    expect(taskDoneBody("  ", "x", 0)).toBeNull();
    expect(new TextEncoder().encode(goalDoneBody("1a2b3c4d", "あ".repeat(5000))!).length).toBeLessThanOrEqual(8192);
  });

  it("AI のメモ：summary が無い・JSON でない物は送らない", () => {
    expect(parseDoneNote('{"summary":"終えました"}')).toEqual({ summary: "終えました" });
    expect(parseDoneNote("\uFEFF{\"summary\":\"BOM 付き\"}")).toEqual({ summary: "BOM 付き" });
    expect(parseDoneNote('{"summary":""}')).toBeNull();
    expect(parseDoneNote("終わりました")).toBeNull();
    expect(parseDoneNote("[1]")).toBeNull();
  });

  it("🚨 受けるのは「この仕事に入る」を押した後に書かれ、ランナーが動かしていないときだけ（RUNner の AI が書いた物を送らない）", () => {
    expect(acceptDoneNote(1000, 2000, false)).toBe(true);
    expect(acceptDoneNote(1000, 2000, null)).toBe(true);
    expect(acceptDoneNote(undefined, 2000, false)).toBe(false);
    expect(acceptDoneNote(3000, 2000, false)).toBe(false);
    expect(acceptDoneNote(1000, 2000, true)).toBe(false);
  });

  it("続きを開くコマンドに、終わり方の指示を引用符なしで足す（どのシェルでも通る）", () => {
    expect(resumeCommand({ agent: "claude", id: CL }, true)).toBe(`claude --resume ${CL} --append-system-prompt-file ${DONE_HOWTO_NAME}`);
    const codex = resumeCommand({ agent: "codex", id: CL }, true)!;
    expect(codex.startsWith(`codex resume ${CL} -c developer_instructions=`)).toBe(true);
    expect(doneHowtoArgs("codex")).not.toMatch(/["'`$;&|<>]/);
    expect(doneHowtoArgs("codex").split(" ").length).toBe(2);
    expect(resumeCommand({ agent: "claude", id: CL })).toBe(`claude --resume ${CL}`);
    // 指示の本文は、メモの名前と形を教える（CLI 固有の道具名は書かない）
    expect(doneHowto()).toContain(DONE_NOTE_NAME);
    expect(doneHowto()).toContain('"summary"');
    expect(doneHowto()).not.toMatch(/\b(Read|Write|Edit|Bash)\b/);
  });

  it("ランナーの結果（_done.log）を番号ごとに読み、結果が出た物・待ちすぎた物を知らせる", () => {
    const log = [
      JSON.stringify({ type: "pc.done", id: "u1_a", ok: true, goal_id: "g", at: "x" }),
      JSON.stringify({ type: "pc.done", id: "u2_b", ok: false, reason: "refused", at: "x" }),
      JSON.stringify({ type: "pc.done", id: "../x", ok: true }),
      "{broken",
    ].join("\n");
    const r = doneResults(log);
    expect(r).toEqual({ u1_a: { ok: true, reason: null }, u2_b: { ok: false, reason: "refused" } });
    trackDone("u1_a", "見出し", 0);
    trackDone("u3_c", "待ち", 0);
    trackDone("u4_d", "まだ", DONE_WAIT_MS);
    const got = settleDone(r, DONE_WAIT_MS + 1);
    expect(got.map((d) => [d.id, d.result?.ok ?? null])).toEqual([["u1_a", true], ["u3_c", null]]);
    // 取り出した物は二度知らせない
    expect(settleDone(r, DONE_WAIT_MS + 1)).toEqual([]);
  });

  it("🚨 入った後に RUNner の依頼が始まっていたら受けない。時刻ではなく、入ったときの記録の大きさから後ろで見る", () => {
    const before = JSON.stringify({ type: "run.started", run_id: "r1", at: "2099-01-01T00:00:00Z" }) + "\n" + JSON.stringify({ type: "run.ended", run_id: "r1", code: 0 }) + "\n";
    const size0 = new TextEncoder().encode(before).length;
    // 入った後に何も足されていない（入る前の依頼の時刻が未来でも＝時計がずれていても、無効にしない）
    expect(runStartedSince(before, size0, size0)).toBe(false);
    // 入った後に、依頼の始まり以外（受け取りの結果など）だけが足された
    const note = JSON.stringify({ type: "pc.note", id: "u1_a", delivered: true }) + "\n";
    expect(runStartedSince(before + note, size0 + new TextEncoder().encode(note).length, size0)).toBe(false);
    // 入った後に依頼が始まった
    const next = JSON.stringify({ type: "run.started", run_id: "r2" }) + "\n" + "あ".repeat(10) + "\n";
    expect(runStartedSince(before + next, size0 + new TextEncoder().encode(next).length, size0)).toBe(true);
    // 入った後の分を全部は読めていない（記録が大きくなって先頭が切れた）・記録が作り直された＝確かめられないので送らない
    expect(runStartedSince(note, size0 + 10_000_000, size0)).toBe(true);
    expect(runStartedSince(before, size0 - 1, size0)).toBe(true);
  });

  it("入った記録は、端末に覚えられなくてもこの起動の間は持つ（大きさが分からなければ覚えない）", () => {
    markEntered("abcdef01", 1234, 5000);
    expect(loadEntered(6000)["abcdef01"]).toEqual({ at: 5000, size: 1234 });
    markEntered("abcdef02", Number.NaN, 5000);
    expect(loadEntered(6000)["abcdef02"]).toBeUndefined();
  });

  it("B の送り待ち：同じ仕事は2回足さない。番号は足したときに決まる。置けた印が付くまで残り、送っていない物は期限で消さない", () => {
    expect(queueTaskDone("office1:1000", "u1_task", "LPの見出しを直して", "直しました", 10_000)).toBe(true);
    expect(queueTaskDone("office1:1000", "u2_task", "LPの見出しを直して", "直しました", 10_001)).toBe(false);
    expect(queueTaskDone("office1:2000", "../x", "a", "b", 10_001)).toBe(false);
    const waiting = loadTaskQueue(10_002).filter((x) => !x.sent);
    expect(waiting.find((x) => x.key === "office1:1000")?.id).toBe("u1_task");
    // 送っていない物は、何日たっても残る
    expect(loadTaskQueue(10_000 + 400 * 24 * 60 * 60_000).some((x) => x.key === "office1:1000" && !x.sent)).toBe(true);
    markTaskSent("office1:1000", 10_003);
    expect(loadTaskQueue(10_004).find((x) => x.key === "office1:1000")?.sent).toBe(true);
    // 送った後に同じ仕事の完了がもう一度来ても足さない（開き直し後の相談でも同じ）
    expect(queueTaskDone("office1:1000", "u3_task", "LPの見出しを直して", "説明しました", 10_005)).toBe(false);
  });
});
