// @vitest-environment node
import { describe, expect, it } from "vitest";
import { targetOf, sameTarget } from "../routine-target";
import { emptyRun, step } from "./engine";
import { attachWorktree, handoffNeighbors, handoffPair, moveConversation, relocatedRun } from "./handoff";
import { groupProjects } from "./projects";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office } from "./types";

const work: Office = {
  ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "文書", workspace: "D:/jobs/one/docs", now: 1 }),
  worktree: { source: "D:/original/docs", root: "D:/jobs/one", branch: "ops/one/docs" },
  autoLevel: "full", autoMode: true,
};
const pair = handoffPair(work)!;
const lead = work.staff.find((s) => s.lead)!.id;

describe("会話と変更を別々に渡す", () => {
  it("作成先に既存の会話を移しても番号、設定、相手と本文を引き継ぎ、許可を戻す", () => {
    const source = { ...work, workspace: pair.source, worktree: undefined, tagline: "原文", name: "元の会話" };
    const run = emptyRun(source);
    run.log.push({ kind: "boss", at: 5, id: "source", text: "before", staffId: null });
    const dest = { ...work, id: "new-slot", name: "他の名前", staff: [], worktreeStart: { start: "a".repeat(40), sourceBranch: "task" } };
    const plan = attachWorktree(source, dest, run, [source], [source.id], 8);
    expect(plan.next).toMatchObject({ id: source.id, name: source.name, tagline: source.tagline,
      staff: source.staff, workspace: pair.workspace, worktree: work.worktree,
      worktreeStart: { ...dest.worktreeStart, folderId: dest.id }, autoLevel: "ask", autoMode: false });
    expect(plan.neighbors).toEqual([]);
    expect(handoffPair(plan.next)).toEqual(pair);
    expect(moveConversation(plan.next, 9).workspace).toBe(pair.source);
    expect(source.worktree).toBeUndefined();
    expect(relocatedRun(run).log).toEqual(run.log);
  });

  it("保存後の移動や別窓、作業中、登録済みの別フォルダと重なれば引き継がない", () => {
    const source: Office = { ...work, workspace: pair.source, worktree: undefined };
    const dest = { ...work, id: "new-slot" };
    const check = (o: Office, saved = [o], ids = [o.id]) => attachWorktree(o, dest, emptyRun(o), saved, ids, 5);
    expect(() => check(source, [{ ...source, updatedAt: 3 }])).toThrow("HANDOFF_BUSY");
    expect(() => check(source, [source], [source.id, source.id])).toThrow("HANDOFF_BUSY");
    expect(() => check(source, [source, dest])).toThrow("HANDOFF_BUSY");
    expect(() => check({ ...source, parkedWorktree: pair })).toThrow("HANDOFF_BUSY");
    expect(() => check({ ...source, workspace: "D:/other" })).toThrow("HANDOFF_BUSY");
    expect(() => check(work)).toThrow("HANDOFF_BUSY");
    expect(() => attachWorktree(source, dest, { ...emptyRun(source), busy: true }, [source], [source.id], 5)).toThrow("HANDOFF_BUSY");
  });
  it("同じ会話で往復しても権限は戻さず、固定の予定は指定先でだけ受け取る", () => {
    const fixed = targetOf(work)!;
    const source = moveConversation(work, 2);
    expect(source).toMatchObject({ workspace: pair.source, id: work.id, autoLevel: "ask", autoMode: false });
    expect(source.worktree).toBeUndefined();
    expect(handoffPair(source)).toEqual(pair);
    expect(sameTarget(fixed, targetOf(source))).toBe(false);
    const restored = moveConversation({ ...source, autoMode: true, autoLevel: "full" }, 3);
    expect(restored).toMatchObject({ worktree: work.worktree, id: work.id, autoLevel: "ask", autoMode: false });
    expect(restored.parkedWorktree).toBeUndefined();
    expect(sameTarget(fixed, targetOf(restored))).toBe(true);
    expect(sameTarget(targetOf(source)!, targetOf(moveConversation(restored, 4)))).toBe(false);
    expect(groupProjects([source, { ...work, id: "other" }])).toHaveLength(1);
  });

  it("矛盾した場所の記録、別窓での変更、質問や依頼の待機中は拒否", () => {
    const source = moveConversation(work, 2);
    expect(handoffPair({ ...source, workspace: "D:/different" })).toBeNull();
    expect(handoffPair({ ...source, worktree: work.worktree })).toBeNull();
    expect(() => moveConversation({ ...source, parkedWorktree: undefined }, 3)).toThrow();
    const run = emptyRun(work);
    for (const draft of [{ busy: true }, { pending: ["指示"] }, { awaiting: ["A"] },
      { log: [{ id: "q", kind: "question" as const, at: 3, staffId: lead, text: "待ち" }] }]) {
      expect(() => handoffNeighbors(work, pair, { ...run, ...draft }, [work], [work.id])).toThrow();
    }
    expect(() => handoffNeighbors(work, pair, run, [source], [work.id])).toThrow();
    expect(() => handoffNeighbors(work, { ...pair, root: "D:/elsewhere" }, run, [work], [work.id])).toThrow();
    expect(() => handoffNeighbors(work, pair, run, [work], [work.id, work.id])).toThrow();
    expect(() => handoffNeighbors(work, pair, run, [work])).toThrow();
  });

  it("開いた別窓の上下のフォルダを検出し、閉じた会話や似た名前だけなら通す", () => {
    const run = emptyRun(work);
    const other = { ...work, id: "other", worktree: undefined };
    for (const workspace of ["d:/JOBS/one/new", "D:/jobs", "d:/original/docs", "D:/original/docs/old"]) {
      const list = [work, { ...other, workspace }];
      expect(() => handoffNeighbors(work, pair, run, list, [work.id, other.id])).toThrow();
      expect(handoffNeighbors(work, pair, run, list, [work.id])).toEqual([]);
    }
    const list = [work, { ...other, workspace: "D:/jobs/one-more" }];
    expect(handoffNeighbors(work, pair, run, list, [work.id, other.id])).toEqual(["D:/jobs/one-more"]);
  });

  it("履歴を保ち、古い接続と自動許可の回数を消し、前の仕事の納品を次の完了で開かない", () => {
    const run = emptyRun(work);
    Object.assign(run.staff[lead], { status: "done", started: true, sessionKey: "old", cliSessionId: "old-cli", inputTokens: 40 });
    run.usage.startedAt = 10;
    run.briefed = true;
    run.autoAnswers = 4;
    run.history = [{ at: 10, input: 40, output: 10, usd: null }];
    run.log.push({ id: "m", at: 11, staffId: null, text: "前の仕事", kind: "boss" });
    run.deliveries.push({ id: "d", staffId: lead, at: 12, artifact: { dir: "D:/jobs/one", target: "D:/jobs/one/a.md", kind: "doc", name: "a.md" } });
    const next = relocatedRun(run);
    expect(next.staff[lead]).toMatchObject({ started: false, cliSessionId: null, inputTokens: 0 });
    expect(next.staff[lead].sessionKey).toBeUndefined();
    expect(next.staff[lead].forgot).toBe(true);
    expect(next).toMatchObject({ briefed: false, autoAnswers: 0, history: run.history, log: run.log, deliveries: run.deliveries });
    const office = moveConversation(work, 13);
    const task = step(next, office, { t: "boss", text: "次の仕事", at: 14 }).run;
    const reply = step(task, office, { t: "agent", staffId: lead, ev: { kind: "assistant_text", text: "済み [[完了]]" }, at: 15 }).run;
    const done = step(reply, office, { t: "agent", staffId: lead, ev: { kind: "result", subtype: "success", usage: {}, cost_usd: 0 }, at: 16 });
    expect(done.run.staff[lead].status).toBe("done");
    expect(done.effects.some((e) => e.t === "preview")).toBe(false);
  });
});
