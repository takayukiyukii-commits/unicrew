// @vitest-environment node
import { describe, expect, it } from "vitest";
import { targetOf, sameTarget } from "../routine-target";
import { agentAddress } from "./agents";
import { emptyRun, step } from "./engine";
import { attachWorktree, handoffNeighbors, handoffPair, moveConversation, relocatedRun } from "./handoff";
import { jobViews } from "./job-view";
import { confirmStopped } from "./jobs";
import { canSeparate, groupProjects } from "./projects";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office, OfficeInput } from "./types";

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

describe("止めた仕事の、受け取っていた報告", () => {
  // 2人に頼み、1人の報告が届いたところで全体を止めた会話。
  function halted() {
    const office = buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験", workspace: "D:/work", now: 1 });
    const boss = office.staff.find((s) => s.lead)!;
    const [a, b] = office.staff.filter((s) => !s.lead);
    const given: string[] = [];
    let run = emptyRun(office);
    let at = 1000;
    const send = (input: OfficeInput) => {
      const r = step(run, office, input, "ja");
      run = r.run;
      for (const e of r.effects) if (e.t === "send" && e.staffId === boss.id) given.push([e.before, e.text, e.after].join(""));
    };
    const reply = (staffId: string, text: string) => {
      send({ t: "agent", staffId, ev: { kind: "assistant_text", text }, at: at += 10 });
      send({ t: "agent", staffId, ev: { kind: "result", subtype: "success", usage: { input_tokens: 5, output_tokens: 2 } }, at: at += 10 });
    };
    const ask = (staff: typeof a, text: string) => `[[依頼:${agentAddress(staff)}]]\n${text}\n[[/依頼]]`;
    send({ t: "boss", text: "トップページの見出しと本文を考えて", at: at += 10, parallel: true });
    reply(boss.id, `${ask(a, "見出し案")}\n${ask(b, "本文案")}`);
    reply(a.id, "見出しの報告：案1・案2・案3");
    send({ t: "stop", at: at += 10 });
    for (const id of run.stopping ?? []) run = confirmStopped(run, id);
    return {
      office, boss,
      get run() { return run; },
      /** 続きを頼み、取りまとめ役が前の仕事を選んだときに、取りまとめ役へ渡る文 */
      resume() {
        given.length = 0;
        send({ t: "boss", text: "さっきの続きを進めて", at: at += 10, parallel: true });
        reply(boss.id, "続きを進めます。[[対象:1]]");
        return given.join("\n");
      },
      move(keep: boolean) {
        send({ t: "suspend", at: at += 10 });
        run = relocatedRun(run, keep);
      },
    };
  }

  it("止めただけなら残り、続きを頼むと渡る（元からの動き）", () => {
    const w = halted();
    expect(w.run.log.some((m) => m.text.includes("受け取っていた報告は残しています"))).toBe(true);
    expect(w.resume()).toContain("案1・案2・案3");
  });

  it.each([["ブランチ・作業場所の切り替え", false], ["フォルダの選び直し", true]])("%sのあとも残り、続きを頼むと渡る", (_name, keep) => {
    const w = halted();
    expect(canSeparate(w.run)).toBe(true);
    w.move(keep);
    expect(w.run.reports).toHaveLength(1);
    expect(jobViews(w.run, w.office).map((job) => [job.state, job.reports])).toEqual([["stopped", 1]]);
    expect(w.run.staff[w.boss.id].started).toBe(false);
    expect(w.resume()).toContain("案1・案2・案3");
  });

  it("止めた仕事の物でない報告は、次の場所の仕事に混ぜない", () => {
    const run = emptyRun(work);
    run.jobs = [{ id: "halted", staff: [], at: 1, state: "stopped" }, { id: "open", staff: [lead], at: 2 }];
    run.reports = ["halted", "open", undefined].map((job) => ({ staffId: lead, text: job ?? "番号なし", files: [], failed: false, ...(job ? { job } : {}) }));
    expect(relocatedRun(run).reports.map((r) => r.text)).toEqual(["halted"]);
  });
});
