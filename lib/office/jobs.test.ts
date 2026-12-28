// @vitest-environment node
/**
 * 返事待ちの間に別の仕事を受ける（2026-12-21：子の返事待ちでも別件を受領→取りまとめ役の判断→子を起動まで）。
 * - 取りまとめ役の番が終わっていれば、報告を待つ間に届いた指示を預からずに渡す。新しい仕事か・どの仕事への指示か
 *   （直す・続ける・取り消す）は取りまとめ役が選び、アプリは送ったときの一覧の番号とだけ照合する
 * - 取りまとめ役の番は、送ったときの仕事・版に固定する。取り消し・付け替えのあとに届いた返事の合図は実行しない
 * - 先に頼んだ担当は止めない。報告はそれぞれの仕事に分けて、1件ずつ渡す（ある仕事の報告で別の仕事を完了にしない）
 * - 取り消し・停止は、担当が止まったと確かめるまで「確認中」。止めた仕事の報告は捨てず、続きを頼まれたら渡す
 * - 作業中の担当に2本目を同時に頼まない。動かせる仕事は3件まで（超えた分は今までどおり預かる）
 */
import { describe, expect, it } from "vitest";
import { agentAddress } from "./agents";
import { canTakeInstruction, emptyRun, reconcileRun, step } from "./engine";
import { markPaused, mayResumeRequest, queueLimit, requestTarget, restorePaused } from "./paused-requests";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { repairRun } from "./store";
import { canResumeTask, canStopTask, lastDelegation, resumeHome } from "./delegated-task";
import { jobViews } from "./job-view";
import { acknowledgeReport, waitedResult } from "./task-wait";
import { confirmStopped, jobReady, MAX_OPEN_JOBS, parkCurrent, stopUnconfirmed } from "./jobs";
import type { OfficeAgentEvent, OfficeEffect, OfficeInput, OfficeRun } from "./types";

const END: OfficeAgentEvent = { kind: "result", subtype: "success", usage: { input_tokens: 5, output_tokens: 2 } };
const ask = (to: string, body: string) => `[[依頼:${to}]]\n${body}\n[[/依頼]]`;

function world(parallel = true) {
  const office = buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験", workspace: "D:/work", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  lead.provider = "claude";
  const [a, b, c] = office.staff.filter((s) => !s.lead);
  let run = emptyRun(office);
  const effects: OfficeEffect[] = [];
  let clock = 100;
  const send = (input: OfficeInput) => {
    const r = step(run, office, input, "ja");
    run = r.run;
    effects.push(...r.effects);
    return r;
  };
  const boss = (text: string) => send({ t: "boss", text, at: clock++, parallel });
  // 画面の答え欄と同じく、表示中の質問の番号を付けて答える
  const answer = (text: string, extra: Partial<Extract<OfficeInput, { t: "boss" }>> = {}) =>
    send({ t: "boss", text, at: clock++, parallel, askId: run.asks?.find((q) => q.state === "shown" && q.kind === "question")?.id, ...extra });
  const reply = (id: string, text: string) => {
    send({ t: "agent", staffId: id, ev: { kind: "assistant_text", text }, at: clock++ });
    return send({ t: "agent", staffId: id, ev: END, at: clock++ });
  };
  const sent = (id: string) => effects.flatMap((e) => (e.t === "send" && e.staffId === id ? [[e.before, e.text, e.after].filter(Boolean).join("\n\n")] : []));
  const stops = () => effects.flatMap((e) => (e.t === "stop" ? [e.staffId] : []));
  const logged = (part: string) => run.log.some((m) => m.kind === "system" && m.text.includes(part));
  boss("仕事A：トップページの見出しを考えて");
  send({ t: "started", staffId: lead.id });
  return { office, lead, a, b, c, send, boss, answer, reply, sent, stops, logged, effects, tick: () => clock++,
    get run() { return run; }, setRun: (r: typeof run) => { run = r; } };
}

/** A を a に頼み、待っている間に B を受けて、取りまとめ役が B を b に頼んだところ。 */
function twoJobs(parallel = true) {
  const w = world(parallel);
  w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
  w.boss("仕事B：お問い合わせの文を直して");
  w.reply(w.lead.id, `${ask(agentAddress(w.b), "文を直して")}\n[[新規]]`);
  return w;
}

describe("返事待ちの間に別の仕事を受ける", () => {
  it("報告を待つ間に送った指示を、預からずに取りまとめ役へ渡す。どの仕事への指示かを選べる一覧を添え、先の担当は止めない", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    expect(w.run.awaiting).toEqual([w.a.id]);
    const before = w.sent(w.lead.id).length;
    w.boss("仕事B：お問い合わせの文を直して");
    expect(w.run.pending ?? []).toEqual([]);
    expect(w.sent(w.lead.id)).toHaveLength(before + 1);
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("仕事B");
    expect(last).toContain("ほかの仕事");
    expect(last).toContain("1. 「仕事A");
    expect(last).toContain("[[対象:番号]]");
    expect(last).toContain("[[取消:番号]]");
    expect(last).toContain("[[新規]]");
    // 先の仕事の依頼の本文は送らない
    expect(last).not.toContain("見出し案を3つ");
    expect(w.logged("判断します")).toBe(true);
    // まだ仕事を分けない（取りまとめ役が選ぶまで）。番は A の版に固定し、候補は A だけ
    expect(w.run.jobs).toBeUndefined();
    expect(w.run.leadTurn?.choices).toEqual([w.run.jobId]);
    expect(w.stops()).toEqual([]);
    expect(w.run.staff[w.a.id].status).toBe("working");
    // [[新規]]＝新しい仕事。A は止めて置き、B で別の担当を動かす
    w.reply(w.lead.id, `${ask(agentAddress(w.b), "お問い合わせの文を直して")}\n[[新規]]`);
    expect(w.logged("新しい仕事「仕事B")).toBe(true);
    expect(w.run.jobs).toHaveLength(1);
    expect(w.run.jobs![0].staff).toEqual([w.a.id]);
    expect(w.run.jobs![0].title).toContain("仕事A");
    expect(w.run.usage.title).toContain("仕事B");
    expect(w.sent(w.b.id)).toHaveLength(1);
    expect(w.run.awaiting.sort()).toEqual([w.a.id, w.b.id].sort());
    expect(w.run.staff[w.a.id].status).toBe("working");
  });

  it("「A を直して」は新しい仕事にしない：取りまとめ役が [[対象:1]] を選べば、A の続きとして扱う", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    const jobA = w.run.jobId;
    w.boss("さっきの見出し、もっと短くして");
    w.reply(w.lead.id, "見出しの仕事への追加ですね。報告が届いたら短くします。[[対象:1]]");
    expect(w.logged("仕事「仕事A")).toBe(true);
    expect(w.logged("新しい仕事「")).toBe(false);
    expect(w.run.jobs).toBeUndefined();
    expect(w.run.jobId).toBe(jobA);
    expect(w.run.usage.title).toContain("仕事A");
    // 合図は画面の文に出さない
    expect(w.run.log.filter((m) => m.kind === "lead").at(-1)?.text).not.toContain("[[対象");
    expect(w.run.staff[w.lead.id].status).toBe("waiting");
    expect(w.run.awaiting).toEqual([w.a.id]);
  });

  it("止めて置いた仕事への指示なら、対象を付け替えてその仕事の続きとして渡す（依頼を書かずに選び直しただけなら版は進めない）", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.boss("見出しの仕事、3案ではなく5案に");
    expect(w.run.leadTurn?.choices).toEqual([w.run.jobId, jobA.id]);
    w.reply(w.lead.id, "見出しの仕事ですね。[[対象:2]]");
    expect(w.run.jobId).toBe(jobA.id);
    expect(w.run.jobRev ?? 0).toBe(jobA.rev ?? 0);
    expect(w.run.leadTurn?.job).toBe(jobA.id);
    expect(w.run.leadTurn?.rev ?? 0).toBe(jobA.rev ?? 0);
    expect(w.sent(w.lead.id).at(-1)).toContain("仕事「仕事A");
    expect(w.run.jobs?.map((j) => j.title)).toEqual([expect.stringContaining("仕事B")]);
    // A の担当はまだ報告していない：この番で「完了」と書いても A を完了にしない
    const done = w.reply(w.lead.id, "5案に増やすよう伝えます。[[完了]]");
    expect(done.effects.some((e) => e.t === "runner_done")).toBe(false);
    expect(w.run.staff[w.lead.id].status).toBe("waiting");
  });

  it("止めた仕事を選び直して再開するとき・担当へ依頼を書いて付け替えるときは、版を進める", () => {
    for (const how of ["stopped", "delegate"] as const) {
      const w = twoJobs();
      const [jobA] = w.run.jobs!;
      if (how === "stopped") w.setRun({ ...w.run, jobs: w.run.jobs!.map((j) => (j.id === jobA.id ? { ...j, state: "stopped" as const } : j)) });
      w.boss("見出しの仕事、3案ではなく5案に");
      const n = (w.run.leadTurn?.choices ?? []).indexOf(jobA.id) + 1;
      expect(n).toBeGreaterThan(0);
      w.reply(w.lead.id, how === "stopped" ? `見出しの仕事ですね。[[対象:${n}]]` : `[[対象:${n}]]\n${ask(agentAddress(w.a), "見出し案を5つ")}`);
      expect(w.run.jobId).toBe(jobA.id);
      expect(w.run.jobRev).toBe((jobA.rev ?? 0) + 1);
    }
  });

  it("[[取消:番号]] はその仕事だけを取り消す。担当が止まったと確かめるまで「確認中」、遅れて届いた報告は渡さない", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.boss("見出しの仕事はやめて");
    w.reply(w.lead.id, "見出しの仕事を取り消します。[[取消:2]]");
    expect(w.stops()).toEqual([w.a.id]);
    expect(w.run.stopping).toEqual([w.a.id]);
    expect(w.run.jobs?.find((j) => j.id === jobA.id)?.state).toBe("cancelled");
    expect(w.logged("取り消しています")).toBe(true);
    expect(w.run.awaiting).toEqual([w.b.id]);
    // B は止めない
    expect(w.run.staff[w.b.id].status).toBe("working");
    // 停止の前に書き終えていた A の担当の返事が届いても、取りまとめ役へは渡さない
    const count = w.sent(w.lead.id).length;
    w.reply(w.a.id, "案を3つ出しました");
    expect(w.sent(w.lead.id)).toHaveLength(count);
    // 止まったと確かめられたら一覧から消す
    w.send({ t: "stop_confirmed", staffId: w.a.id, at: w.tick() });
    expect(w.run.stopping).toBeUndefined();
    expect(w.run.jobs).toBeUndefined();
    expect(w.logged("取り消しました")).toBe(true);
    // 取り消した担当にも、確かめたあとは頼める
    w.reply(w.b.id, "直しました");
    expect(w.sent(w.lead.id).at(-1)).toContain("直しました");
  });

  it("番号が一覧に無ければ、その返事の指示は実行しない", () => {
    const w = twoJobs();
    w.boss("あれを続けて");
    w.reply(w.lead.id, `${ask(agentAddress(w.c), "続き")}\n[[対象:7]]`);
    expect(w.logged("見つからなかった")).toBe(true);
    expect(w.sent(w.c.id)).toEqual([]);
    expect(w.run.jobs).toHaveLength(1);
  });

  it("利用者が一覧から取り消せる。ほかの仕事は続き、取り消したことを次の番で1回だけ取りまとめ役に伝える", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.send({ t: "job_cancel", job: jobA.id, at: w.tick() });
    expect(w.stops()).toEqual([w.a.id]);
    expect(w.run.staff[w.b.id].status).toBe("working");
    expect(w.run.staff[w.lead.id].status).toBe("waiting");
    w.reply(w.b.id, "直しました");
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("利用者が取り消しました");
    expect(last).toContain("直しました");
    expect(w.run.jobNote).toBeUndefined();
  });

  it("取りまとめ役が書いている間にその仕事を取り消したら、取りまとめ役の番も止め、途中の文の合図は実行しない", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案です");
    // A の報告を取りまとめ役がまとめている最中
    expect(w.run.staff[w.lead.id].status).toBe("working");
    const jobA = w.run.leadTurn!.job!;
    expect(w.run.leadTurn?.results).toHaveLength(1);
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "assistant_text", text: `仕上げを頼みます。\n${ask(agentAddress(w.c), "仕上げて")}\n[[完了]]` }, at: w.tick() });
    // この番に添えて渡していた知らせ（取り消したので届いたか分からない）は、次の番へ戻す
    w.setRun({ ...w.run, leadTurn: { ...w.run.leadTurn!, jobNote: "【アプリの記録】知らせZ" } });
    w.send({ t: "job_cancel", job: jobA, at: w.tick() });
    expect(w.run.jobNote).toContain("知らせZ");
    expect(w.stops()).toContain(w.lead.id);
    expect(w.run.staff[w.lead.id]).toMatchObject({ started: false });
    expect(w.run.staff[w.lead.id].status).not.toBe("working");
    expect(w.run.leadTurn).toBeUndefined();
    // 取り消しは失敗ではない：ほかの報告を預からない
    expect(w.run.holdDelivery).toBeUndefined();
    // 取りまとめ役が止まったと確かめるまでは「取り消し中」
    expect(w.run.jobs?.find((j) => j.id === jobA)).toMatchObject({ state: "cancelled", halted: [w.lead.id] });
    expect(w.run.stopping).toContain(w.lead.id);
    // 止めたあとに遅れて届いた返事の終わりは受け取らない（合図を実行しない）
    const r = w.send({ t: "agent", staffId: w.lead.id, ev: END, at: w.tick() });
    expect(w.sent(w.c.id)).toEqual([]);
    expect(r.effects.some((e) => e.t === "runner_done")).toBe(false);
    // 途中の文は記録に残す（合図は外す）
    expect(w.run.log.some((m) => m.kind === "lead" && m.stopped && m.text.includes("仕上げを頼みます。") && !m.text.includes("[[依頼"))).toBe(true);
    w.send({ t: "stop_confirmed", staffId: w.lead.id, at: w.tick() });
    expect(w.run.jobs?.some((j) => j.id === jobA) ?? false).toBe(false);
    expect(w.run.stopping).toBeUndefined();
    expect(w.logged("を取り消しました")).toBe(true);
  });

  it("取りまとめ役が道具の許可を待っている間にその仕事を取り消したら、番を止めて許可の札を閉じ、残った札で許可しても渡さない", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案です");
    const jobA = w.run.leadTurn!.job!;
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "permission_request", request_id: "r", tool_name: "Write", input: { file_path: "a.txt" } }, at: w.tick() });
    const perm = w.run.permissions.find((p) => p.staffId === w.lead.id)!;
    expect(perm).toBeDefined();
    expect(w.run.staff[w.lead.id].status).toBe("waiting");
    w.send({ t: "job_cancel", job: jobA, at: w.tick() });
    expect(w.stops()).toContain(w.lead.id);
    expect(w.run.permissions.some((p) => p.staffId === w.lead.id)).toBe(false);
    expect(w.run.jobs?.find((j) => j.id === jobA)).toMatchObject({ state: "cancelled", halted: [w.lead.id] });
    const r = w.send({ t: "permission", askId: perm.id, allow: true, at: w.tick() });
    expect(r.effects.some((e) => e.t === "permission" && e.allow)).toBe(false);
  });

  it("取りまとめ役が止まったと確かめられなければ、その仕事は「止まったか分からない」として残す", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案です");
    const jobA = w.run.leadTurn!.job!;
    w.send({ t: "job_cancel", job: jobA, at: w.tick() });
    w.send({ t: "stop_failed", staffId: w.lead.id, at: w.tick() });
    expect(w.run.jobs?.find((j) => j.id === jobA)).toMatchObject({ state: "cancelled", uncertain: true });
    expect(w.run.stopping).toBeUndefined();
  });

  it("取りまとめ役が別の仕事の番を書いている間に取り消しても、取りまとめ役は止めない", () => {
    const w = twoJobs();
    const jobB = w.run.jobId!;
    const jobA = w.run.jobs!.find((j) => j.id !== jobB)!.id;
    w.reply(w.a.id, "案です");
    expect(w.run.staff[w.lead.id].status).toBe("working");
    expect(w.run.leadTurn?.job).toBe(jobA);
    w.send({ t: "job_cancel", job: jobB, at: w.tick() });
    expect(w.stops()).toEqual([w.b.id]);
    expect(w.run.staff[w.lead.id].status).toBe("working");
    expect(w.run.leadTurn?.job).toBe(jobA);
  });

  it("どの仕事への指示かを選んでもらっている番は、候補の仕事を取り消しても止めない（返事は版の照合で扱う）", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.boss("あれを直して");
    expect(w.run.leadTurn?.choices?.length).toBeGreaterThan(0);
    const n = w.stops().length;
    w.send({ t: "job_cancel", job: jobA.id, at: w.tick() });
    expect(w.stops().slice(n)).not.toContain(w.lead.id);
    expect(w.run.staff[w.lead.id].status).toBe("working");
  });

  it("取りまとめ役を止めたあと、ほかの仕事のそろった報告は預からずに渡す", () => {
    const w = twoJobs();
    const jobB = w.run.jobId!;
    const jobA = w.run.jobs!.find((j) => j.id !== jobB)!.id;
    w.reply(w.a.id, "案です");
    expect(w.run.leadTurn?.job).toBe(jobA);
    w.reply(w.b.id, "直しました");
    const before = w.sent(w.lead.id).length;
    w.send({ t: "job_cancel", job: jobA, at: w.tick() });
    expect(w.stops()).toContain(w.lead.id);
    expect(w.run.holdDelivery).toBeUndefined();
    const after = w.sent(w.lead.id).slice(before);
    expect(after.some((s) => s.includes("直しました"))).toBe(true);
    expect(after.some((s) => s.includes("案です"))).toBe(false);
    // 停止の頼みが先、そのあとに次の番（同じ担当の順番待ちで、止めてから送る）
    const order = w.effects.flatMap((e) => ((e.t === "stop" || e.t === "send") && e.staffId === w.lead.id ? [e.t] : [])).slice(-2);
    expect(order).toEqual(["stop", "send"]);
  });

  it("報告はそれぞれの仕事に分けて1件ずつ渡す。取りまとめ役が書いている間は待ち、B の完了で A を完了にしない", () => {
    const w = twoJobs();
    w.reply(w.b.id, "直しました");
    const bReport = w.sent(w.lead.id).at(-1)!;
    expect(bReport).toContain("直しました");
    expect(bReport).toContain("仕事「仕事B");
    expect(bReport).not.toContain("見出し");
    expect(w.run.leadTurn?.results).toHaveLength(1);
    const count = w.sent(w.lead.id).length;
    w.reply(w.a.id, "案を3つ出しました");
    expect(w.sent(w.lead.id)).toHaveLength(count);
    const done = w.reply(w.lead.id, "B は済みました。[[完了]]");
    expect(done.effects.filter((e) => e.t === "runner_done")).toHaveLength(1);
    const aReport = w.sent(w.lead.id).at(-1)!;
    expect(aReport).toContain("案を3つ出しました");
    expect(aReport).toContain("仕事「仕事A");
    expect(aReport).not.toContain("直しました");
    expect(w.run.jobs).toBeUndefined();
    w.reply(w.lead.id, "A も済みました。[[完了]]");
    expect(w.run.staff[w.lead.id].status).toBe("done");
    const keys = w.effects.flatMap((e) => (e.t === "runner_done" ? [e.jobKey] : []));
    expect(new Set(keys).size).toBe(2);
    const titles = w.effects.flatMap((e) => (e.t === "runner_done" ? [e.title] : []));
    expect(titles[0]).toContain("仕事B");
    expect(titles[1]).toContain("仕事A");
  });

  it("新しい指示と A の最後の報告が続けて届いても、どちらの順でも B の完了を A の題で記録しない", () => {
    // A の報告が先：A をまとめている間に B を預かり、渡すときに A を候補にして選んでもらう
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案です");
    w.boss("仕事B：挨拶を一言");
    expect(w.run.pending).toHaveLength(1);
    w.reply(w.lead.id, "見出し案がそろいました。");
    expect(w.run.leadTurn?.choices).toHaveLength(1);
    expect(w.sent(w.lead.id).at(-1)).toContain("仕事B");
    w.reply(w.lead.id, "こんにちは、でどうでしょう。[[新規]][[完了]]");
    const first = w.effects.flatMap((e) => (e.t === "runner_done" ? [e.title] : []));
    expect(first).toEqual([expect.stringContaining("仕事B")]);
    // B が先：B を判断している間に A の報告が届いても、B の番には混ぜない
    const v = world();
    v.reply(v.lead.id, ask(agentAddress(v.a), "見出し案を3つ"));
    v.boss("仕事B：挨拶を一言");
    const count = v.sent(v.lead.id).length;
    v.reply(v.a.id, "案です");
    expect(v.sent(v.lead.id)).toHaveLength(count);
    v.reply(v.lead.id, "こんにちは、でどうでしょう。[[新規]][[完了]]");
    const second = v.effects.flatMap((e) => (e.t === "runner_done" ? [e.title] : []));
    expect(second).toEqual([expect.stringContaining("仕事B")]);
    expect(v.sent(v.lead.id).at(-1)).toContain("仕事「仕事A");
  });

  it("A の報告が先にそろえば、取りまとめ役がほかの仕事を待っていても A を渡す", () => {
    const w = twoJobs();
    expect(w.run.staff[w.lead.id].status).toBe("waiting");
    w.reply(w.a.id, "案を3つ出しました");
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("仕事「仕事A");
    expect(w.run.awaiting).toEqual([w.b.id]);
    expect(w.run.jobs?.[0].staff).toEqual([w.b.id]);
    expect(w.run.staff[w.b.id].status).toBe("working");
  });

  it("作業中の担当には別の仕事を同時に頼まない。画面と取りまとめ役に伝える", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.boss("仕事B：別の見出しも");
    w.reply(w.lead.id, `${ask(agentAddress(w.a), "別の見出しも考えて")}\n[[新規]]`);
    expect(w.sent(w.a.id)).toHaveLength(1);
    expect(w.logged("別の仕事の作業中なので")).toBe(true);
    expect(w.run.busyNote).toContain("別の見出しも考えて");
    w.reply(w.a.id, "案です");
    expect(w.sent(w.lead.id).at(-1)).toContain("渡していません");
    expect(w.run.busyNote).toBeUndefined();
  });

  it("設定で切っていれば今までどおり預かる", () => {
    const w = world(false);
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    const count = w.sent(w.lead.id).length;
    w.boss("仕事B：お問い合わせの文を直して");
    expect(w.sent(w.lead.id)).toHaveLength(count);
    expect(w.run.pending).toHaveLength(1);
    expect(w.run.jobs).toBeUndefined();
    expect(w.run.pendingTriage).toBeUndefined();
  });

  it("ふだんの会話（だれも待っていない）は、設定のオン・オフで取りまとめ役へ送る文が変わらない", () => {
    const run = (parallel: boolean) => {
      const w = world(parallel);
      w.reply(w.lead.id, "どんな雰囲気にしますか？");
      w.boss("落ち着いた感じで");
      w.reply(w.lead.id, "では落ち着いた見出しを3つ。");
      w.boss("続けて");
      return { sent: w.sent(w.lead.id), turn: w.run.leadTurn };
    };
    const on = run(true);
    const off = run(false);
    expect(on.sent).toEqual(off.sent);
    expect(on.turn?.choices).toBeUndefined();
  });

  it("取りまとめ役が書いている間は預かり、番が終わったら渡して、どの仕事への指示かを選んでもらう", () => {
    const w = world();
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "assistant_text", text: ask(agentAddress(w.a), "見出し案を3つ") }, at: 300 });
    w.boss("仕事B：お問い合わせの文を直して");
    expect(w.run.pending).toHaveLength(1);
    const count = w.sent(w.lead.id).length;
    w.send({ t: "agent", staffId: w.lead.id, ev: END, at: 301 });
    expect(w.sent(w.a.id)).toHaveLength(1);
    expect(w.sent(w.lead.id)).toHaveLength(count + 1);
    expect(w.sent(w.lead.id).at(-1)).toContain("仕事B");
    expect(w.sent(w.lead.id).at(-1)).toContain("[[対象:番号]]");
    expect(w.run.pending ?? []).toEqual([]);
    expect(w.run.pendingTriage).toBeUndefined();
  });

  it("取りまとめ役が別の仕事を考えている間に届いた指示は預かる（同じ AI に2本同時に送らない）", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.boss("仕事B");
    expect(w.run.staff[w.lead.id].status).toBe("working");
    const count = w.sent(w.lead.id).length;
    w.boss("仕事C");
    expect(w.sent(w.lead.id)).toHaveLength(count);
    expect(w.run.pending).toHaveLength(1);
  });

  it("ほかの仕事の報告を待っている間に1つの仕事が終わっても、会話全体は終わりにしない", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.boss("仕事B：挨拶を一言");
    w.reply(w.lead.id, "こんにちは、でどうでしょう。[[新規]][[完了]]");
    expect(w.run.staff[w.lead.id].status).toBe("waiting");
    expect(w.run.staff[w.a.id].status).toBe("working");
    expect(w.run.busy).toBe(true);
    expect(w.run.jobs).toHaveLength(1);
  });

  it("取りまとめ役の質問に答える文は、別の仕事にしない", () => {
    const w = world();
    w.reply(w.lead.id, `${ask(agentAddress(w.a), "見出し案を3つ")}`);
    w.setRun({ ...w.run, log: [...w.run.log, { id: "q1", kind: "question", staffId: w.lead.id, text: "色は？", at: 400, answered: false }] });
    const count = w.sent(w.lead.id).length;
    w.boss("青で");
    expect(w.run.jobs).toBeUndefined();
    // 報告を待つ間に出る質問は、どの仕事のことかを確かめる質問。答えは預からずに渡す
    expect(w.run.pending ?? []).toEqual([]);
    expect(w.sent(w.lead.id)).toHaveLength(count + 1);
    expect(w.sent(w.lead.id).at(-1)).toContain("青で");
  });

  it("新しい仕事で出た質問への答えは、ほかの仕事を待っていてもすぐ渡す", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.boss("仕事B：色を決めて");
    w.reply(w.lead.id, "[[質問]]\n何色にしますか？\n理由: 配色に必要\n1. 青\n2. 緑\n[[/質問]]\n[[新規]]");
    expect(w.run.jobs).toHaveLength(1);
    const count = w.sent(w.lead.id).length;
    w.boss("青で");
    expect(w.sent(w.lead.id)).toHaveLength(count + 1);
    expect(w.run.pending ?? []).toEqual([]);
  });

  it(`動かせる仕事は ${MAX_OPEN_JOBS} 件まで（技術上の保護の値）。超えた指示は預かる`, () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "A"));
    w.boss("仕事B");
    w.reply(w.lead.id, `${ask(agentAddress(w.b), "B")}\n[[新規]]`);
    w.boss("仕事C");
    w.reply(w.lead.id, `${ask(agentAddress(w.c), "C")}\n[[新規]]`);
    expect(w.run.jobs).toHaveLength(2);
    const count = w.sent(w.lead.id).length;
    w.boss("仕事D");
    expect(w.sent(w.lead.id)).toHaveLength(count);
    expect(w.run.pending).toHaveLength(1);
  });

  it("止めても仕事の記録と受け取った報告は残す。止まったと確かめるまでは確認中、続きを頼めば報告を渡す", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.reply(w.a.id, "案を3つ出しました");
    // A の報告を取りまとめ役がまとめている最中に全体を止める → 渡した報告も A の記録に戻す
    expect(w.run.staff[w.lead.id].status).toBe("working");
    w.send({ t: "stop", at: w.tick() });
    expect(w.run.awaiting).toEqual([]);
    expect(w.stops()).toEqual(expect.arrayContaining([w.b.id]));
    expect(w.run.stopping).toEqual([w.b.id]);
    const stoppedA = w.run.jobs?.find((j) => j.id === jobA.id);
    expect(stoppedA?.state).toBe("stopped");
    expect(w.run.reports.filter((r) => r.job === jobA.id).map((r) => r.text)).toEqual(["案を3つ出しました"]);
    expect(w.logged("残しています")).toBe(true);
    // B（報告なし）は、止まったと確かめるまで残し、確かめたら消す
    expect(w.run.jobs).toHaveLength(2);
    w.send({ t: "stop_confirmed", staffId: w.b.id, at: w.tick() });
    expect(w.run.jobs?.map((j) => j.id)).toEqual([jobA.id]);
    // 続きを頼む：止めた仕事を候補に出し、取りまとめ役が選んだら、預かっていた報告を渡す
    w.boss("見出しの続きをお願い");
    const note = w.sent(w.lead.id).at(-1)!;
    expect(note).toContain("止めた仕事です（受け取った報告 1 件");
    w.reply(w.lead.id, "見出しの続きですね。[[対象:1]]");
    expect(w.run.jobId).toBe(jobA.id);
    const resumed = w.sent(w.lead.id).at(-1)!;
    expect(resumed).toContain("仕事「仕事A");
    expect(resumed).toContain("案を3つ出しました");
    expect(w.run.leadTurn?.results).toHaveLength(1);
  });

  it("取りまとめ役の1回の番が失敗しても、渡していた報告を失わず、ほかの仕事の担当は止めない", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.reply(w.b.id, "直しました");
    expect(w.run.leadTurn?.delivered).toHaveLength(1);
    const stopsBefore = w.stops().length;
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    // 渡していた B の報告は、受け取りが確かめられない印を付けて、いまの仕事（B）の報告に戻す
    expect(w.run.reports.filter((r) => !r.job).map((r) => [r.text, r.uncertain])).toEqual([["直しました", true]]);
    expect(w.run.holdDelivery).toBe(true);
    expect(w.logged("自動では渡し直しません")).toBe(true);
    expect(w.run.leadTurn).toBeUndefined();
    // A の担当は止めない。A の仕事も動いたまま
    expect(w.stops().slice(stopsBefore)).toEqual([]);
    expect(w.run.staff[w.a.id].status).toBe("working");
    expect(w.run.jobs?.find((j) => j.id === jobA.id)?.state).toBeUndefined();
    expect(w.run.awaiting).toContain(w.a.id);
    expect(w.run.staff[w.lead.id].status).toBe("waiting");
    // ほかの報告が届いても、利用者が話しかけるまで渡さない（受け取り不明の報告を勝手に渡し直さない）
    const count = w.sent(w.lead.id).length;
    w.reply(w.a.id, "案を3つ出しました");
    expect(w.sent(w.lead.id)).toHaveLength(count);
    // 利用者が話しかけたら渡せる。渡し直す報告には「繰り返さない」断りを付ける
    w.boss("続けて");
    expect(w.run.holdDelivery).toBeUndefined();
    expect(w.sent(w.lead.id)).toHaveLength(count + 1);
    const again = w.sent(w.lead.id).at(-1)!;
    expect(again).toContain("直しました");
    expect(again).toContain("受け取ったかを確かめられませんでした");
    // 「続けて」は、その番が終わったら渡す。A の報告は別の番で1件ずつ。戻した報告は二度渡さない
    w.reply(w.lead.id, "B を読み直しました。");
    const after = w.sent(w.lead.id).slice(count);
    expect(after.filter((x) => x.includes("直しました"))).toHaveLength(1);
    expect(after.some((x) => x.includes("案を3つ出しました"))).toBe(true);
  });

  it("開き直したら、動いていた仕事は「止まったか確かめられない」止めた仕事として残し、動いていた扱いで戻さない", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.reply(w.a.id, "案を3つ出しました");
    w.reply(w.lead.id, "A をまとめました。");
    const opened = reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" });
    expect(opened.awaiting).toEqual([]);
    expect(opened.jobId).toBeUndefined();
    expect(opened.leadTurn).toBeUndefined();
    expect(opened.stopping).toBeUndefined();
    const b = opened.jobs?.find((j) => j.title?.includes("仕事B"));
    expect(b?.state).toBe("stopped");
    expect(b?.uncertain).toBe(true);
    expect(opened.jobs?.some((j) => j.id === jobA.id)).toBe(false);
  });

  it("停止を確かめていない担当には、新しい依頼を渡さない（古い宛先へ送らない）", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.send({ t: "job_cancel", job: jobA.id, at: w.tick() });
    w.reply(w.b.id, "直しました");
    w.reply(w.lead.id, "B をまとめました。");
    // 利用者が話したあと（止めた依頼の頼み直しが許される）でも、停止を確かめていない担当には渡さない
    w.boss("見出しをもう一度作って");
    w.reply(w.lead.id, ask(agentAddress(w.a), "もう一度見出しを"));
    expect(w.sent(w.a.id)).toHaveLength(1);
    expect(w.logged("別の仕事の作業中なので")).toBe(true);
  });

  it("保存して読み直しても仕事の区別・番・停止の確認待ちが残る。形の違う記録は捨てる", () => {
    const w = twoJobs();
    w.reply(w.b.id, "直しました");
    w.send({ t: "job_cancel", job: w.run.jobs![0].id, at: w.tick() });
    const back = repairRun(JSON.parse(JSON.stringify(w.run)), w.office)!;
    expect(back.jobs).toEqual(w.run.jobs);
    expect(back.jobId).toBe(w.run.jobId);
    expect(back.jobAt).toBe(w.run.jobAt);
    expect(back.parallel).toBe(true);
    expect(back.leadTurn).toEqual(w.run.leadTurn);
    expect(back.stopping).toEqual(w.run.stopping);
    expect(back.ctx).toBe(w.run.ctx);
    expect(back.reports.map((r) => [r.job, r.id])).toEqual(w.run.reports.map((r) => [r.job, r.id]));
    const broken = repairRun({ ...JSON.parse(JSON.stringify(w.run)), jobs: [{ id: 3 }, "x"], jobId: 5, leadTurn: { id: 1 }, stopping: "a",
      reports: [{ staffId: w.a.id, text: "t", files: [], failed: false, job: 9, id: 4 }] }, w.office)!;
    expect(broken.jobs).toBeUndefined();
    expect(broken.jobId).toBeUndefined();
    expect(broken.leadTurn).toBeUndefined();
    expect(broken.stopping).toBeUndefined();
    expect(broken.reports[0].job).toBeUndefined();
    expect(broken.reports[0].id).toBeUndefined();
  });
});

describe("監査 54c0485d の指摘と、ふだんの言い方の受け入れ", () => {
  it("止めて置いた A への指示の番に B の報告が届いても、A の知らせに B の報告を混ぜず、B を完了にしない", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    const jobB = w.run.jobId;
    w.boss("見出しの仕事、5案にして");
    expect(w.run.leadTurn?.choices).toEqual([jobB, jobA.id]);
    w.reply(w.b.id, "直しました");
    w.reply(w.lead.id, "見出しの仕事ですね。[[対象:2]]");
    expect(w.run.jobId).toBe(jobA.id);
    const routed = w.sent(w.lead.id).at(-1)!;
    expect(routed).toContain("仕事「仕事A");
    expect(routed).not.toContain("直しました");
    expect(w.run.leadTurn?.job).toBe(jobA.id);
    expect(w.run.reports.find((r) => r.text === "直しました")?.job).toBe(jobB);
    // A の番の [[完了]] で B を完了にしない。B の報告は B の仕事として次の番で渡す
    w.reply(w.lead.id, "伝えました。[[完了]]");
    expect(w.effects.some((e) => e.t === "runner_done")).toBe(false);
    const next = w.sent(w.lead.id).at(-1)!;
    expect(next).toContain("直しました");
    expect(next).toContain("仕事「仕事B");
  });

  it("どの仕事か決める前の番では道具で頼めない。[[新規]] と同じ返事の [[依頼]] で頼んだ担当は、新しい仕事の担当にする", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.boss("仕事B：お問い合わせの文を直して");
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.b), text: "文を直して", at: w.tick() });
    expect(w.sent(w.b.id)).toHaveLength(0);
    w.reply(w.lead.id, `${ask(agentAddress(w.b), "文を直して")}\n[[新規]]`);
    expect(w.sent(w.b.id)).toHaveLength(1);
    expect(w.run.jobs).toHaveLength(1);
    expect(w.run.jobs![0].staff).toEqual([w.a.id]);
    expect(w.run.usage.title).toContain("仕事B");
    w.reply(w.b.id, "直しました");
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("直しました");
    expect(last).toContain("仕事「仕事B");
    expect(last).not.toContain("仕事「仕事A");
  });

  it("B を完了にしたとき、ほかの仕事（A）の担当が作ったファイルはプレビューに出さない", () => {
    const w = twoJobs();
    const art = (name: string) => ({ target: `D:/work/${name}`, name, kind: "file" }) as never;
    w.setRun({ ...w.run, deliveries: [
      { id: "d1", staffId: w.a.id, artifact: art("A.html"), at: w.tick() },
      { id: "d2", staffId: w.b.id, artifact: art("B.html"), at: w.tick() },
      ...w.run.deliveries] });
    w.reply(w.b.id, "直しました");
    w.reply(w.lead.id, "B が済みました。[[完了]]");
    const shown = w.effects.flatMap((e) => (e.t === "preview" ? e.artifacts.map((x) => (x as { name: string }).name) : []));
    expect(shown).toContain("B.html");
    expect(shown).not.toContain("A.html");
  });

  it("停止を確かめていない担当の依頼は、利用者からも再開できない", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.send({ t: "job_cancel", job: jobA.id, at: w.tick() });
    expect(w.run.stopping).toEqual([w.a.id]);
    const row = lastDelegation(w.run, w.a.id)!;
    const idle = { ...w.run, busy: false };
    expect(canResumeTask(w.office, idle, w.a, row, "user")).toBe(false);
    // 止まったと確かめたあとも、取り消した仕事の依頼は戻さない（いまの仕事の報告・完了に混ぜない）
    expect(canResumeTask(w.office, { ...idle, stopping: undefined }, w.a, row, "user")).toBe(false);
    expect(row.delegation.cancelled).toBe(true);
    // 取り消していない（止めた）仕事なら、止まったと確かめたあとに続きから頼める
    const stopped = { ...idle, stopping: undefined, jobs: idle.jobs!.map((j) => j.id === jobA.id ? { ...j, state: "stopped" as const } : j) };
    const unmarked = { ...row, delegation: (({ cancelled: _c, ...rest }) => rest)(row.delegation) };
    expect(canResumeTask(w.office, stopped, w.a, unmarked, "user")).toBe(true);
  });

  it("止まったと確かめられなかったら、確認中から外して「止まったか分からない」として残す（止めた扱いにしない）", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.send({ t: "job_cancel", job: jobA.id, at: w.tick() });
    w.send({ t: "stop_failed", staffId: w.a.id, at: w.tick() });
    expect(w.run.stopping).toBeUndefined();
    const kept = w.run.jobs?.find((j) => j.id === jobA.id);
    expect(kept?.state).toBe("cancelled");
    expect(kept?.uncertain).toBe(true);
    expect(jobViews(w.run, w.office).find((v) => v.id === jobA.id)?.state).toBe("uncertain");
    expect(w.logged("確かめられませんでした")).toBe(true);
  });

  it("止めた仕事に同じ担当の報告が残っていても、新しい仕事でのその担当の失敗は取りまとめ役へ届ける", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案です");
    w.send({ t: "stop", at: w.tick() });
    expect(w.run.reports.some((r) => r.staffId === w.a.id && r.job)).toBe(true);
    w.boss("仕事B：説明文を書いて");
    w.reply(w.lead.id, `${ask(agentAddress(w.a), "説明文を書いて")}\n[[新規]]`);
    expect(w.sent(w.a.id)).toHaveLength(2);
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    expect(w.sent(w.lead.id).at(-1)).toContain("作業の途中で止まりました");
  });

  it("保存された報告の files が壊れていても、読み込みで並びに直す（続きを渡すときに落ちない）", () => {
    const w = twoJobs();
    const raw = JSON.parse(JSON.stringify(w.run));
    raw.reports = [{ staffId: w.a.id, text: "案です", files: null, failed: false, job: w.run.jobs![0].id },
      { staffId: w.b.id, text: "直しました", files: ["D:/work/x.html", 3], failed: false }];
    const back = repairRun(raw, w.office)!;
    expect(back.reports.length).toBeGreaterThan(0);
    expect(back.reports.map((r) => r.files)).toEqual([[], ["D:/work/x.html"]]);
  });

  it("取りまとめ役だけで進めていた仕事も、開き直したら「止まったか分からない」として残す", () => {
    const w = world();
    expect(w.run.staff[w.lead.id].status).toBe("working");
    expect(w.run.jobId).toBeDefined();
    const opened = reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" });
    const kept = opened.jobs?.find((j) => j.title?.includes("仕事A"));
    expect(kept?.state).toBe("stopped");
    expect(kept?.uncertain).toBe(true);
    expect(opened.staff[w.lead.id].status).toBe("idle");
  });

  it("まとめている間に預かった指示は、まとめた仕事が完了したら、自分自身を候補に出さずに渡す", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案です");
    expect(w.run.staff[w.lead.id].status).toBe("working");
    w.boss("仕事B：挨拶を一言");
    expect(w.run.pending).toHaveLength(1);
    w.reply(w.lead.id, "見出しはこれで決まりです。[[完了]]");
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("仕事B");
    expect(last).not.toContain("ほかの仕事");
    expect(w.run.leadTurn?.choices).toBeUndefined();
  });

  it("書いている間に同じ仕事の報告が届いたら、[[完了]] と書かれても完了にせず、その報告を渡す", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案です");
    w.send({ t: "delegate", address: agentAddress(w.b), text: "見出しの英訳も", at: w.tick() });
    w.reply(w.b.id, "英訳です");
    w.reply(w.lead.id, "まとめました。[[完了]]");
    expect(w.effects.some((e) => e.t === "runner_done")).toBe(false);
    expect(w.sent(w.lead.id).at(-1)).toContain("英訳です");
    // 同じ報告を二度は渡さない
    expect(w.sent(w.lead.id).filter((x) => x.includes("案です"))).toHaveLength(1);
  });

  describe("ふだんの言い方（取りまとめ役の合図ごと）", () => {
    it("「それ止めて」→ [[取消:1]]：その仕事だけを取り消し、担当に停止を頼む。新しい仕事は作らない", () => {
      const w = world();
      w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
      const jobA = w.run.jobId;
      w.boss("それ止めて");
      w.reply(w.lead.id, "見出しの仕事を取り消します。[[取消:1]]");
      expect(w.stops()).toEqual([w.a.id]);
      expect(w.run.jobs?.find((j) => j.id === jobA)?.state).toBe("cancelled");
      expect(w.logged("新しい仕事「")).toBe(false);
      expect(w.run.jobId).toBeUndefined();
    });

    it("「それ直して」で合図を書き忘れても、新しい仕事にしない（いまの仕事の続き）。担当は止めない", () => {
      const w = world();
      w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
      const jobA = w.run.jobId;
      w.boss("それ直して");
      w.reply(w.lead.id, "報告が届いたら直します。");
      expect(w.run.jobs).toBeUndefined();
      expect(w.run.jobId).toBe(jobA);
      expect(w.logged("新しい仕事「")).toBe(false);
      expect(w.logged("続きとして扱いました")).toBe(true);
      expect(w.stops()).toEqual([]);
      expect(w.run.staff[w.a.id].status).toBe("working");
    });

    it("仕事が2つ以上あるとき「止めて」で合図を書き忘れたら、どれかに黙って当てず利用者に確かめる。答えを候補つきで渡す", () => {
      const w = twoJobs();
      const [jobA] = w.run.jobs!;
      const before = w.run.jobs!.map((j) => j.id);
      w.boss("止めて");
      w.reply(w.lead.id, `わかりました、止めます。${ask(agentAddress(w.c), "止めて")}\n[[完了]]`);
      // 新しい仕事にも取り消しにもせず、依頼も完了も実行しない
      expect(w.run.jobs?.map((j) => j.id)).toEqual(before);
      expect(w.stops()).toEqual([]);
      expect(w.sent(w.c.id)).toEqual([]);
      expect(w.effects.some((e) => e.t === "runner_done")).toBe(false);
      const q = w.run.log.filter((m) => m.kind === "question" && !m.answered).at(-1);
      expect(q?.text).toContain("どの仕事への指示か分かりませんでした");
      expect(q?.text).toContain("1. 仕事B");
      expect(q?.text).toContain("2. 仕事A");
      // 利用者の答えは、確かめた事情と候補を添えて取りまとめ役へ渡す
      w.answer("見出しの方");
      const sent = w.sent(w.lead.id).at(-1)!;
      expect(sent).toContain("アプリが利用者に確かめました");
      expect(sent).toContain("見出しの方");
      expect(sent).toContain("[[取消:番号]]");
      w.reply(w.lead.id, "見出しの仕事を取り消します。[[取消:2]]");
      expect(w.stops()).toEqual([w.a.id]);
      expect(w.run.jobs?.find((j) => j.id === jobA.id)?.state).toBe("cancelled");
    });

    it("仕事を選ばずに書いた確認は、どの仕事のものか決まらないので受け付けず、記録には残す（Codex d9ce57ef）", () => {
      const w = twoJobs();
      w.boss("あれ、確認して");
      w.reply(w.lead.id, "[[確認:方針]]\n中身です\n[[/確認]]");
      expect(w.run.asks?.find((a) => a.kind === "approval")).toMatchObject({ text: "方針", state: "unassigned" });
      expect(w.run.approval).toBeNull();
      expect(w.run.asks?.find((a) => a.state === "shown")).toMatchObject({ route: "triage", kind: "question" });
    });

    it("終わった仕事のあと、ほかの仕事だけが残っているときの合図漏れも、黙っていまの会話に当てず確かめる", () => {
      const w = twoJobs();
      w.reply(w.b.id, "直しました");
      w.reply(w.lead.id, "B は済みました。[[完了]]");
      expect(w.run.jobs?.some((j) => !j.state)).toBe(true);
      w.boss("それ止めて");
      w.reply(w.lead.id, "止めました。");
      expect(w.stops()).toEqual([]);
      expect(w.run.log.some((m) => m.kind === "question" && !m.answered && m.text.includes("どの仕事への指示か"))).toBe(true);
    });

    it("どれのことか分からない指示は、取りまとめ役が [[質問]] で確かめる。新しい仕事にせず、何も止めない", () => {
      const w = twoJobs();
      const before = w.run.jobs!.map((j) => j.id);
      w.boss("それ直して");
      expect(w.sent(w.lead.id).at(-1)).toContain("[[質問]]");
      w.reply(w.lead.id, "[[質問]]\nどの仕事のことですか？\n理由: 仕事が2つあるため\n1. 見出し\n2. お問い合わせの文\n[[/質問]]");
      expect(w.run.jobs?.map((j) => j.id)).toEqual(before);
      expect(w.stops()).toEqual([]);
      expect(w.logged("新しい仕事「")).toBe(true); // twoJobs で B を作ったときの記録だけ
      expect(w.run.log.filter((m) => m.kind === "system" && m.text.includes("新しい仕事「"))).toHaveLength(1);
      expect(w.logged("続きとして扱いました")).toBe(false);
      expect(w.run.log.some((m) => m.kind === "question" && !m.answered)).toBe(true);
    });

    it("[[新規]] なら新しい仕事として受け、先の仕事の担当は止めない", () => {
      const w = world();
      w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
      w.boss("ついでにロゴの色も決めて");
      w.reply(w.lead.id, `${ask(agentAddress(w.b), "ロゴの色を3案")}\n[[新規]]`);
      expect(w.logged("新しい仕事「")).toBe(true);
      expect(w.run.jobs).toHaveLength(1);
      expect(w.stops()).toEqual([]);
    });
  });
});

describe("再監査（771a8c78）で見つかった経路", () => {
  it("止めた仕事へ付け替えた番で同じ担当に新しく頼んだら、前の報告はその場で渡し、新しい報告も届いたら渡す", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "前の案です");
    w.send({ t: "stop", at: w.tick() });
    const jobA = w.run.jobs!.find((j) => j.title?.includes("仕事A"))!;
    w.boss("見出しをもっと短くして");
    w.send({ t: "started", staffId: w.lead.id });
    const n = w.run.leadTurn!.choices!.indexOf(jobA.id) + 1;
    expect(n).toBeGreaterThan(0);
    // 止めた仕事を選んだ返事の [[依頼]] は送らず、続きの番で頼むよう伝える
    w.reply(w.lead.id, `${ask(agentAddress(w.a), "短くして")}\n見出しの続きですね。[[対象:${n}]]`);
    expect(w.run.jobId).toBe(jobA.id);
    expect(w.sent(w.lead.id).at(-1)).toContain("前の案です");
    expect(w.sent(w.lead.id).at(-1)).toContain("[[依頼]] は送っていません");
    expect(w.sent(w.a.id)).toHaveLength(1);
    // 続きの番で道具で頼む
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.a), text: "短くして", at: w.tick() });
    expect(w.sent(w.a.id)).toHaveLength(2);
    expect(w.run.awaiting).toContain(w.a.id);
    w.reply(w.lead.id, "前の案を読みました。");
    w.reply(w.a.id, "短くしました");
    expect(w.sent(w.lead.id).at(-1)).toContain("短くしました");
  });

  it("仕事が1件でも、報告がそろったあとに出た確かめの質問への答えは預からずに渡し、そのあと報告も渡す", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.boss("さっきのやつ、あれ直して");
    w.reply(w.a.id, "案を3つ出しました");
    w.reply(w.lead.id, "[[質問]]\nどれのことですか？\n理由: 対象が分からない\n1. 見出し\n2. 新しい仕事\n[[/質問]]");
    expect(w.run.log.some((m) => m.kind === "question" && !m.answered)).toBe(true);
    const count = w.sent(w.lead.id).length;
    w.answer("見出しの方");
    expect(w.run.pending ?? []).toEqual([]);
    expect(w.sent(w.lead.id)).toHaveLength(count + 1);
    expect(w.sent(w.lead.id).at(-1)).toContain("見出しの方");
    w.reply(w.lead.id, "見出しですね。[[対象:1]]");
    expect(w.sent(w.lead.id).at(-1)).toContain("案を3つ出しました");
  });

  // 2026-12-22〜：答えは質問の番号で受け取るので、待たせるのはどの仕事か分からない元の指示だけ（ほかの報告は止めない）
  it("確かめの質問を出したあとに届いた報告は止めずに渡し、答えはその番に混ぜず、あとで答えだけを渡す", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.boss("さっきのやつ、あれ直して");
    w.reply(w.lead.id, "[[質問]]\nどれのことですか？\n理由: 対象が分からない\n1. 見出し\n2. 新しい仕事\n[[/質問]]");
    expect(w.run.asks?.find((q) => q.state === "shown")?.route).toBe("triage");
    const count = w.sent(w.lead.id).length;
    w.reply(w.a.id, "案を3つ出しました");
    expect(w.sent(w.lead.id)).toHaveLength(count + 1);
    expect(w.sent(w.lead.id).at(-1)).toContain("案を3つ出しました");
    // 報告の番の途中に答えても、その番には混ぜない
    w.answer("見出しの方");
    expect(w.sent(w.lead.id)).toHaveLength(count + 1);
    w.reply(w.lead.id, "案を受け取りました。");
    expect(w.sent(w.lead.id)).toHaveLength(count + 2);
    expect(w.sent(w.lead.id).at(-1)).toContain("見出しの方");
    expect(w.sent(w.lead.id).at(-1)).not.toContain("案を3つ出しました");
    expect(w.run.asks?.some((q) => q.state === "shown")).toBe(false);
  });

  it("仕事が1件のとき、取りまとめ役の番が失敗したあと「続けて」と言えば、戻した報告を断りつきで一緒に渡す", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案を3つ出しました");
    expect(w.run.staff[w.lead.id].status).toBe("working");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    expect(w.run.holdDelivery).toBe(true);
    w.boss("続けて");
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("続けて");
    expect(last).toContain("案を3つ出しました");
    expect(last).toContain("受け取ったかを確かめられませんでした");
    expect(w.run.reports.filter((r) => !r.job)).toEqual([]);
  });

  it("ほかの仕事の報告と同じ場所のファイルでも、別の担当が作ったものはプレビューに出す", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    const art = { target: "D:/work/index.html", name: "index.html", kind: "file" } as never;
    w.setRun({ ...w.run,
      // A の仕事に、c が index.html を作ったという報告が残っている（A はまだ a を待っている）
      reports: [...w.run.reports, { staffId: w.c.id, text: "A の下書き", files: ["D:/work/index.html"], failed: false, job: jobA.id }],
      deliveries: [{ id: "d1", staffId: w.c.id, artifact: art, at: w.tick() }, { id: "d2", staffId: w.b.id, artifact: art, at: w.tick() }, ...w.run.deliveries] });
    w.reply(w.b.id, "直しました");
    expect(w.sent(w.lead.id).at(-1)).toContain("仕事「仕事B");
    w.reply(w.lead.id, "B が済みました。[[完了]]");
    const shown = w.effects.flatMap((e) => (e.t === "preview" ? e.artifacts : [])) as unknown as { name: string }[];
    // b が作った分だけを出す（c の分は A の仕事の物なので出さない）
    expect(shown.filter((x) => x.name === "index.html")).toHaveLength(1);
  });

  it("取り消して停止を確かめている間に開き直したら「止まったか分からない」として残し、遅れて確かめが届いたら片づける", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.send({ t: "job_cancel", job: jobA.id, at: w.tick() });
    expect(w.run.stopping).toEqual([w.a.id]);
    const opened = reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" });
    expect(opened.stopping).toBeUndefined();
    expect(opened.jobs?.find((j) => j.id === jobA.id)).toMatchObject({ state: "cancelled", uncertain: true });
    const late = step(opened, w.office, { t: "stop_confirmed", staffId: w.a.id, at: w.tick() }, "ja").run;
    expect(late.jobs?.some((j) => j.id === jobA.id) ?? false).toBe(false);
    expect(late.log.some((m) => m.kind === "system" && m.text.includes("取り消しました"))).toBe(true);
  });

  it("止まったと確かめた仕事は、あとで同じ担当の別の停止が失敗しても「分からない」にしない", () => {
    const report = (job: string) => ({ staffId: "keep", text: "報告", files: [], failed: false, job });
    let run: OfficeRun = { ...emptyRun(world().office), stopping: ["s1"],
      jobs: [{ id: "j1", staff: [], at: 1, state: "stopped" as const, halted: ["s1"] }], reports: [report("j1")] };
    run = confirmStopped(run, "s1");
    expect(run.jobs?.[0].halted).toBeUndefined();
    run = { ...run, stopping: ["s1"], jobs: [...run.jobs!, { id: "j2", staff: [], at: 2, state: "stopped" as const, halted: ["s1"] }],
      reports: [...run.reports, report("j2")] };
    run = stopUnconfirmed(run, "s1");
    expect(run.jobs?.find((j) => j.id === "j1")?.uncertain).toBeUndefined();
    expect(run.jobs?.find((j) => j.id === "j2")?.uncertain).toBe(true);
  });
});

describe("受け取りが分からない報告の再提示と、頼み直し", () => {
  /** a の報告を取りまとめ役に渡した番のうちに、道具で b に頼み、そのまま番が失敗したところ。 */
  function failedMidTurn() {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案を3つ出しました");
    const id = w.run.leadTurn!.results[0];
    expect(id).toBeDefined();
    w.send({ t: "delegate", address: agentAddress(w.b), text: "仕上げて", at: w.tick() });
    expect(w.sent(w.b.id)).toHaveLength(1);
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    expect(w.stops()).toContain(w.b.id);
    w.send({ t: "stop_confirmed", staffId: w.b.id, at: w.tick() });
    return { w, id };
  }

  it("ふだんの次の発言（進捗は？）では、結果のデータだけを同じ番号で見せ直し、止めた依頼は頼み直さない", () => {
    const { w, id } = failedMidTurn();
    w.boss("進捗は？");
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("案を3つ出しました");
    expect(last).toContain("新しい指示ではありません");
    // 同じ結果の番号のまま（新しい結果として数え直さない）
    expect(w.run.leadTurn?.results).toEqual([id]);
    // 取りまとめ役が同じ担当へ頼み直しても送らない（文面の注意だけに頼らない）
    w.reply(w.lead.id, ask(agentAddress(w.b), "仕上げて"));
    expect(w.sent(w.b.id)).toHaveLength(1);
    expect(w.logged("自動で頼み直しません")).toBe(true);
  });

  it("道具で頼み直そうとしても送らない", () => {
    const { w } = failedMidTurn();
    w.boss("続けて");
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.b), text: "仕上げて", at: w.tick() });
    expect(w.sent(w.b.id)).toHaveLength(1);
    expect(w.run.awaiting).not.toContain(w.b.id);
  });

  it("無関係な新しい仕事（[[新規]]）では、その担当に頼める", () => {
    const { w } = failedMidTurn();
    w.boss("別件です：ロゴを作って");
    w.reply(w.lead.id, `${ask(agentAddress(w.b), "ロゴを作って")}\n[[新規]]`);
    expect(w.sent(w.b.id)).toHaveLength(2);
    expect(w.sent(w.b.id).at(-1)).toContain("ロゴを作って");
  });

  it("利用者がその依頼を「続きから頼む」と、はっきり頼み直せる", () => {
    const { w } = failedMidTurn();
    const row = lastDelegation(w.run, w.b.id)!;
    expect(row.delegation.state).toBe("interrupted");
    w.send({ t: "task_resume", taskId: row.id, by: "user", at: w.tick() });
    expect(w.sent(w.b.id)).toHaveLength(2);
    expect(w.run.heldDispatch).toBeUndefined();
  });

  it("失敗した番の遅れた知らせが届いても、預かった報告を渡さず、頼み直しもしない", () => {
    const { w } = failedMidTurn();
    const count = w.sent(w.lead.id).length;
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "usage_delta", input_tokens: 3 }, at: w.tick() });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "assistant_text", text: ask(agentAddress(w.b), "仕上げて") }, at: w.tick() });
    w.send({ t: "agent", staffId: w.lead.id, ev: END, at: w.tick() });
    expect(w.run.holdDelivery).toBe(true);
    expect(w.sent(w.lead.id)).toHaveLength(count);
    expect(w.sent(w.b.id)).toHaveLength(1);
  });
});

describe("監査（170971c8）で見つかった経路", () => {
  it("確かめの質問と送っていない依頼が同じ返事にあっても、答えはすぐ渡し、そのあと報告も渡す", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.boss("あれを直して");
    w.reply(w.lead.id, `${ask(agentAddress(w.b), "直して")}\n[[質問]]\nどれのことですか？\n理由: 対象が分からない\n1. 見出し\n2. 新しい仕事\n[[/質問]]`);
    // 送っていない知らせは会話共通でなく、その質問の記録に持たせる（別の仕事の報告の番に混ぜない）
    expect(w.run.unsentNote).toBeUndefined();
    expect(w.run.asks?.find((a) => a.state === "shown")?.note).toContain("送っていません");
    // 確かめの番の依頼は実行しない（「送っていません」と知らせたものを送らない）
    expect(w.sent(w.b.id)).toHaveLength(0);
    expect(w.run.log.some((m) => m.kind === "question" && !m.answered)).toBe(true);
    const count = w.sent(w.lead.id).length;
    w.answer("見出しです");
    expect(w.run.pending ?? []).toEqual([]);
    expect(w.sent(w.lead.id)).toHaveLength(count + 1);
    expect(w.sent(w.lead.id).at(-1)).toContain("見出しです");
    expect(w.sent(w.lead.id).at(-1)).toContain("送っていません");
    w.reply(w.a.id, "案を3つ出しました");
    w.reply(w.lead.id, "見出しですね。[[対象:1]]");
    expect(w.sent(w.lead.id).at(-1)).toContain("案を3つ出しました");
  });

  it("受け取りが分からず預かった報告は、定期実行では渡さず、利用者が話しかけたときに渡す", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案を3つ出しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    expect(w.run.holdDelivery).toBe(true);
    w.send({ t: "boss", text: "日次の点検", at: w.tick(), parallel: true, routine: { id: "routine.check", label: "日次点検", manual: false } });
    expect(w.sent(w.lead.id).at(-1)).toContain("日次の点検");
    expect(w.sent(w.lead.id).at(-1)).not.toContain("案を3つ出しました");
    // 預かりは止めて置いた仕事に移す（定期実行の新しい仕事の報告は渡せるように）
    expect(w.run.holdDelivery || w.run.jobs?.some((j) => j.held)).toBe(true);
    w.reply(w.lead.id, "点検しました");
    expect(w.sent(w.lead.id).at(-1)).not.toContain("案を3つ出しました");
    // 預かった報告の仕事は止めて置いてある（定期実行の仕事に混ぜない）。利用者が話しかけたら、どの仕事かを選んで渡す
    const parked = w.run.jobs?.find((j) => w.run.reports.some((r) => r.job === j.id && r.uncertain));
    expect(parked).toBeDefined();
    w.boss("続けて");
    const k = w.run.leadTurn!.choices!.indexOf(parked!.id) + 1;
    expect(k).toBeGreaterThan(0);
    w.reply(w.lead.id, `続けます。[[対象:${k}]]`);
    expect(w.sent(w.lead.id).at(-1)).toContain("案を3つ出しました");
    expect(w.sent(w.lead.id).at(-1)).toContain("再提示");
  });

  it("同じ担当が前の仕事で作ったファイルを書き直しても、いまの仕事のプレビューから消さない", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "トップページを作って"));
    const art = { target: "D:/work/index.html", name: "index.html", kind: "file" } as never;
    // 前の仕事で a が同じファイルを作った記録（報告と成果物）が残っている
    w.setRun({ ...w.run,
      reports: [...w.run.reports, { staffId: w.a.id, text: "前の下書き", files: ["D:/work/index.html"], failed: false, job: "job-old" }],
      deliveries: [{ id: "d0", staffId: w.a.id, artifact: art, at: w.tick(), job: "job-old" }, ...w.run.deliveries] });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "tool_use", tool_use_id: "w1", tool_name: "Write", tool_input: { file_path: "index.html" } }, at: w.tick() });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "tool_result", tool_use_id: "w1", is_error: false, content: "ok" }, at: w.tick() });
    w.reply(w.a.id, "作りました");
    expect(w.run.deliveries[0].job).toBe(w.run.jobId);
    w.reply(w.lead.id, "できました。[[完了]]");
    const shown = w.effects.flatMap((e) => (e.t === "preview" ? e.artifacts : [])) as unknown as { name: string }[];
    expect(shown.filter((x) => x.name === "index.html")).toHaveLength(1);
  });
});

describe("受け取り不明の前の報告と、同じ担当への新しい依頼", () => {
  it("同じ担当の前の報告（受け取り不明）が残っていても、新しい報告を待ってから一緒に渡す", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    // 前の番が途中で止まって戻した a の報告（受け取ったか分からない）
    w.setRun({ ...w.run, reports: [{ id: "res-old", staffId: w.a.id, text: "前の案です", files: [], failed: false, uncertain: true }, ...w.run.reports] });
    w.boss("進捗は？");
    // 前の報告だけでは「渡せる」と数えず、預からずに取りまとめ役へ渡す
    expect(w.sent(w.lead.id).at(-1)).toContain("進捗は？");
    w.reply(w.lead.id, "まだ作業中です。[[対象:1]]");
    // a の新しい報告を待っている（前の報告だけで待ちを消さない）
    expect(w.run.awaiting).toContain(w.a.id);
    expect(w.sent(w.lead.id).some((x) => x.includes("前の案です"))).toBe(false);
    w.reply(w.a.id, "新しい案を3つ出しました");
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("新しい案を3つ出しました");
    expect(last).toContain("前の案です");
  });

  it("仕事が2件でも、受け取り不明の前の報告だけでは、いまの仕事も止めて置いた仕事も「そろった」と数えない", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.setRun({ ...w.run, reports: [
      { id: "res-b", staffId: w.b.id, text: "B の前の文です", files: [], failed: false, uncertain: true },
      { id: "res-a", staffId: w.a.id, text: "A の前の案です", files: [], failed: false, uncertain: true, job: jobA.id },
      ...w.run.reports] });
    w.boss("進捗は？");
    expect(w.sent(w.lead.id).at(-1)).toContain("進捗は？");
    w.reply(w.lead.id, "まだ作業中です。[[対象:1]]");
    const all = w.sent(w.lead.id).join("\n");
    expect(all).not.toContain("B の前の文です");
    expect(all).not.toContain("A の前の案です");
    expect(w.run.awaiting).toEqual(expect.arrayContaining([w.a.id, w.b.id]));
    w.reply(w.b.id, "B を直しました");
    expect(w.sent(w.lead.id).at(-1)).toContain("B を直しました");
    expect(w.sent(w.lead.id).at(-1)).toContain("B の前の文です");
  });
});

describe("監査（60b82a3b）で見つかった経路", () => {
  it("どの仕事か決める前の番に道具で頼んでも、候補の仕事で止めた依頼は頼み直さない", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    // A の中で c への依頼が、取りまとめ役の番の失敗で止まった（実行されたか分からない）記録
    w.setRun({ ...w.run, heldDispatch: [{ staff: w.c.id, job: jobA.id, at: w.tick() }] });
    w.boss("A を続けて");
    expect(w.run.leadTurn?.choices).toContain(jobA.id);
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.c), text: "続きを作って", at: w.tick() });
    // どの仕事か決める前の番では、道具で頼まない
    expect(w.sent(w.c.id)).toHaveLength(0);
  });

  it("同じ担当でも、別の仕事で止めた記録を上書きしない（仕事と担当の組で残す）", () => {
    const w = world();
    w.setRun({ ...w.run, jobs: [{ id: "job-x", staff: [], at: 1, state: "stopped", title: "前の仕事" }],
      reports: [...w.run.reports, { staffId: w.b.id, text: "前の報告", files: [], failed: false, job: "job-x" }],
      heldDispatch: [{ staff: w.c.id, job: "job-x", at: 1 }] });
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.c), text: "作って", at: w.tick() });
    expect(w.sent(w.c.id)).toHaveLength(1);
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    const held = (w.run.heldDispatch ?? []).filter((h) => h.staff === w.c.id).map((h) => h.job);
    expect(held).toContain("job-x");
    expect(held).toContain(w.run.jobId);
  });

  it("番号の無い仕事の番の失敗で止めた依頼も、仕事の番号付きで覚える（別の新しい仕事の依頼まで止めない）", () => {
    const w = world();
    // 番号の付いていない仕事（古い保存など）
    const { jobId: _j, ...rest } = w.run;
    const { job: _t, ...turn } = w.run.leadTurn!;
    w.setRun({ ...rest, leadTurn: turn } as typeof w.run);
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.b), text: "作って", at: w.tick() });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    w.send({ t: "stop_confirmed", staffId: w.b.id, at: w.tick() });
    const held = w.run.heldDispatch?.find((h) => h.staff === w.b.id);
    expect(held?.job).toBeDefined();
    expect(held?.job).toBe(w.run.jobId);
  });

  it("別の仕事だけを待っているとき、確かめの質問と同じ返事の依頼は送らず、質問を出す", () => {
    const w = twoJobs();
    w.reply(w.b.id, "直しました");
    w.reply(w.lead.id, "B が済みました。[[完了]]");
    expect(w.run.awaiting).toContain(w.a.id);
    w.boss("それ直して");
    expect(w.run.leadTurn?.choices?.length).toBeGreaterThan(0);
    w.reply(w.lead.id, `${ask(agentAddress(w.b), "直して")}\n[[質問]]\nどれのことですか？\n理由: 対象が分からない\n1. A\n2. 新しい仕事\n[[/質問]]`);
    expect(w.sent(w.b.id)).toHaveLength(1);
    expect(w.run.log.some((m) => m.kind === "question" && !m.answered)).toBe(true);
  });

  it("別の仕事だけを待っているとき、確かめの質問と同じ返事の確認は出さない", () => {
    const w = twoJobs();
    w.reply(w.b.id, "直しました");
    w.reply(w.lead.id, "B が済みました。[[完了]]");
    w.boss("それ直して");
    w.reply(w.lead.id, `[[確認:公開してよいか]]\n公開します\n[[/確認]]\n[[質問]]\nどれのことですか？\n理由: 対象が分からない\n1. A\n2. 新しい仕事\n[[/質問]]`);
    expect(w.run.approval).toBeFalsy();
    expect(w.run.log.some((m) => m.kind === "question" && !m.answered)).toBe(true);
  });

  /** a の報告を取りまとめ役に渡した番が失敗し、a の報告が受け取り不明のまま戻ったところ（仕事は A の1件）。 */
  function uncertainA() {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案を3つ出しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    expect(w.run.reports.some((r) => r.staffId === w.a.id && r.uncertain)).toBe(true);
    return w;
  }

  /**
   * A の担当が作業中に、B の報告を渡した番が失敗し（b の報告は受け取り不明のまま B に戻る）、
   * 「B を直して」の番のうちに道具で b に新しく頼んだところ。b の前の報告はまだ取りまとめ役へ渡っていない。
   */
  function uncertainB() {
    const w = twoJobs();
    w.reply(w.b.id, "直しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    w.boss("B を直して");
    // どの仕事か決める番ではない番（担当の報告を受けた番など）で道具で頼んだ場面にする
    w.setRun({ ...w.run, leadTurn: { ...w.run.leadTurn!, choices: undefined } });
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.b), text: "見出しを直して", at: w.tick() });
    // 場面の確かめ：b に新しく頼んでいて、b の前の報告（受け取り不明）はまだ残っている
    expect(w.sent(w.b.id)).toHaveLength(2);
    expect(w.run.awaiting).toContain(w.b.id);
    expect(w.run.reports.some((r) => r.staffId === w.b.id && r.uncertain && !r.job)).toBe(true);
    return w;
  }

  it("受け取り不明の前の報告が残っていても、同じ担当の新しい依頼は止められ、一覧でも報告待ちに見える", () => {
    const w = uncertainB();
    const row = lastDelegation(w.run, w.b.id)!;
    expect(canStopTask(w.run, w.b, row)).toBe(true);
    expect(jobViews(w.run, w.office).find((v) => v.current)?.waitingFor).toContain(w.b.id);
    const before = w.stops().length;
    w.send({ t: "task_stop", taskId: row.id, by: "user", at: w.tick() });
    expect(w.stops().slice(before)).toContain(w.b.id);
  });

  it("受け取り不明の前の報告が残っていても、同じ担当の新しい依頼の失敗を報告として届ける", () => {
    const w = uncertainB();
    w.reply(w.lead.id, "b に頼みました。[[対象:1]]");
    expect(w.run.staff[w.lead.id].status).toBe("waiting");
    w.send({ t: "agent", staffId: w.b.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("途中で止まりました");
    expect(last).toContain("再提示");
  });

  it("受け取り不明の前の報告が残っていても、その仕事を取り消せば、同じ担当の新しい依頼を止める", () => {
    const w = uncertainB();
    w.reply(w.lead.id, "b に頼みました。[[対象:1]]");
    const job = w.run.jobId!;
    const before = w.stops().length;
    w.send({ t: "job_cancel", job, at: w.tick() });
    expect(w.stops().slice(before)).toContain(w.b.id);
  });

  it("受け取り不明の前の報告が残っていても、その番のうちに頼んだ依頼は、番の失敗で止める", () => {
    const w = uncertainB();
    const before = w.stops().length;
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    expect(w.stops().slice(before)).toContain(w.b.id);
  });

  it("報告を待つ道具は、受け取り不明の前の報告を新しい依頼の結果として返さない", () => {
    const w = uncertainB();
    w.reply(w.b.id, "新しい文です");
    const row = lastDelegation(w.run, w.b.id)!;
    const got = waitedResult(w.office, w.run, { member: w.b, taskId: row.id, until: Date.now() + 60_000 });
    expect(got?.message).toContain("新しい文です");
    expect(got?.message).not.toContain("直しました");
  });

  it("利用者が「続きから頼む」と頼み直しても、受け取り不明の前の報告は消さない", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案を3つ出しました");
    w.send({ t: "delegate", address: agentAddress(w.b), text: "仕上げて", at: w.tick() });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    w.send({ t: "stop_confirmed", staffId: w.b.id, at: w.tick() });
    w.setRun({ ...w.run, reports: [{ id: "res-old", staffId: w.b.id, text: "前の文です", files: [], failed: false, uncertain: true }, ...w.run.reports] });
    const row = lastDelegation(w.run, w.b.id)!;
    w.send({ t: "task_resume", taskId: row.id, by: "user", at: w.tick() });
    expect(w.sent(w.b.id)).toHaveLength(2);
    expect(w.run.reports.some((r) => r.id === "res-old")).toBe(true);
  });

  it("受け取り不明で預かった報告は、定期実行が担当に頼んでも消えず、利用者が話しかけたら見せ直す", () => {
    const w = uncertainA();
    const start = w.sent(w.lead.id).length;
    w.send({ t: "boss", text: "日次の点検", at: w.tick(), parallel: true, routine: { id: "routine.check", label: "日次点検", manual: false } });
    w.reply(w.lead.id, ask(agentAddress(w.b), "点検して"));
    expect(w.sent(w.b.id)).toHaveLength(1);
    expect(w.run.reports.some((r) => r.text === "案を3つ出しました")).toBe(true);
    w.reply(w.b.id, "点検しました");
    // 定期実行の番に、前の仕事の受け取り不明の報告を混ぜない
    expect(w.sent(w.lead.id).slice(start).some((x) => x.includes("案を3つ出しました"))).toBe(false);
    const count = w.sent(w.lead.id).length;
    const parked = w.run.jobs?.find((j) => w.run.reports.some((r) => r.job === j.id && r.uncertain));
    w.boss("続けて");
    // 利用者が話しかけたので、預かっていた定期実行の報告を先に渡す（前の仕事の報告は混ぜない）。発言はその次の番で渡す
    expect(w.sent(w.lead.id).at(-1)).toContain("点検しました");
    expect(w.sent(w.lead.id).at(-1)).not.toContain("案を3つ出しました");
    w.reply(w.lead.id, "点検の結果を確かめました。");
    // 手が空いたら、止めて置いた前の仕事の報告を、その仕事の報告として渡す
    expect(w.sent(w.lead.id).at(-1)).toContain(`仕事「${parked!.title}`);
    // 利用者が話しかけたあと、前の報告を「再提示」として見せ直す（定期実行の依頼で消していない）
    const after = w.sent(w.lead.id).slice(count).join("\n");
    expect(after).toContain("案を3つ出しました");
    expect(after).toContain("再提示");
  });

  it("受け取り不明の報告だけが残った仕事は、別件に移っても待ち続けず、手が空いたら渡す", () => {
    const w = twoJobs();
    w.reply(w.b.id, "直しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    w.boss("仕事C：ロゴを作って");
    const count = w.sent(w.lead.id).length;
    w.reply(w.lead.id, `${ask(agentAddress(w.c), "ロゴを作って")}\n[[新規]]`);
    // 報告だけ残った B を「b の報告待ち」にしない。手が空いた番で再提示として渡す
    expect(w.run.jobs?.some((j) => j.staff.includes(w.b.id))).toBe(false);
    expect(w.sent(w.lead.id).slice(count).some((x) => x.includes("直しました") && x.includes("再提示"))).toBe(true);
  });

  it("止めて置くとき、受け取り不明の報告だけの担当は待ちに入れず、報告があればそろった扱いにする", () => {
    const w = world();
    const run = { ...w.run, awaiting: [], jobId: "job-b",
      reports: [{ id: "r1", staffId: w.b.id, text: "直しました", files: [], failed: false, uncertain: true as const }] };
    const parked = parkCurrent(run, 1, () => "job-new");
    const job = parked.jobs!.find((j) => j.id === "job-b")!;
    expect(job.staff).toEqual([]);
    expect(jobReady(parked, job)).toBe(true);
    // 待つ担当も報告も無い仕事は、そろった扱いにしない
    expect(jobReady({ ...parked, reports: [] }, job)).toBe(false);
  });


  it("前の報告（受け取り不明）と新しい報告を一緒に渡すときは、前の報告にだけ「再提示」を付ける", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.setRun({ ...w.run, reports: [{ id: "res-old", staffId: w.a.id, text: "前の案です", files: [], failed: false, uncertain: true }, ...w.run.reports] });
    w.boss("進捗は？");
    w.reply(w.lead.id, "まだ作業中です。[[対象:1]]");
    w.reply(w.a.id, "新しい案を3つ出しました");
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toMatch(/からの報告・再提示】\n前の案です/);
    expect(last).toMatch(/からの報告】\n新しい案を3つ出しました/);
  });

  it("止めた仕事を選び直したときに渡す前の報告にも、「再提示」の断りを付ける", () => {
    const w = twoJobs();
    w.reply(w.b.id, "直しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    w.send({ t: "stop", at: w.tick() });
    const stopped = w.run.jobs!.find((j) => w.run.reports.some((r) => r.job === j.id && r.text === "直しました"))!;
    expect(stopped).toBeDefined();
    w.boss("B を続けて");
    const n = (w.run.leadTurn?.choices ?? []).indexOf(stopped.id) + 1;
    expect(n).toBeGreaterThan(0);
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.b), text: "仕上げて", at: w.tick() });
    w.reply(w.lead.id, `B の続きです。[[対象:${n}]]`);
    const withOld = w.sent(w.lead.id).filter((x) => x.includes("直しました"));
    expect(withOld.length).toBeGreaterThan(0);
    expect(withOld.at(-1)).toContain("再提示");
  });

  it("再提示する報告が残ったまま完了の合図が来たら、完了の確認と RUNner の記録より先に報告を渡す", () => {
    const w = twoJobs();
    w.reply(w.b.id, "直しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    w.boss("B を続けて");
    const from = w.effects.length;
    w.reply(w.lead.id, "B は済んでいます。[[対象:1]][[完了]]");
    const later = w.effects.slice(from);
    // 場面の確かめ：「B を続けて」の番では、まだ前の報告を渡していない
    expect(w.effects.slice(0, from).some((e) => e.t === "send" && e.staffId === w.lead.id && e.text.includes("B を続けて") && e.text.includes("直しました"))).toBe(false);
    expect(later.some((e) => e.t === "send" && e.staffId === w.lead.id && e.text.includes("直しました") && e.text.includes("再提示"))).toBe(true);
    expect(later.some((e) => e.t === "runner_done" || e.t === "preview")).toBe(false);
  });
});

describe("監査（e5d5278e）で見つかった経路", () => {
  /** 取りまとめ役の番のうちに道具で b に頼み、その番が失敗して b を止めたところ（b の依頼は実行されたか分からない）。 */
  function heldB() {
    const w = world();
    w.send({ t: "delegate", address: agentAddress(w.b), text: "仕上げて", at: w.tick() });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    w.send({ t: "stop_confirmed", staffId: w.b.id, at: w.tick() });
    expect(w.run.heldDispatch?.some((h) => h.staff === w.b.id && h.job === w.run.jobId)).toBe(true);
    return w;
  }

  it("利用者が「続きから頼む」で外すのは、その依頼の記録だけ（同じ担当の別の仕事の記録は残す）", () => {
    const w = heldB();
    const row = lastDelegation(w.run, w.b.id)!;
    expect(w.run.heldDispatch?.find((h) => h.staff === w.b.id)?.task).toBe(row.id);
    w.setRun({ ...w.run, jobs: [{ id: "job-x", staff: [], at: 1, state: "stopped", title: "前の仕事" }],
      heldDispatch: [...w.run.heldDispatch!, { staff: w.b.id, job: "job-x", task: "task-x", at: 1 }] });
    w.send({ t: "task_resume", taskId: row.id, by: "user", at: w.tick() });
    expect(w.sent(w.b.id)).toHaveLength(2);
    expect(w.run.heldDispatch?.map((h) => h.job)).toEqual(["job-x"]);
  });

  it("利用者が直接話しかけて外すのは、いまの仕事の記録だけ", () => {
    const w = heldB();
    w.setRun({ ...w.run, jobs: [{ id: "job-x", staff: [], at: 1, state: "stopped", title: "前の仕事" }],
      heldDispatch: [...w.run.heldDispatch!, { staff: w.b.id, job: "job-x", at: 1 }] });
    w.send({ t: "direct", staffId: w.b.id, text: "続けて", at: w.tick() });
    // 場面の確かめ：直接の依頼は届いている
    expect(w.sent(w.b.id).at(-1)).toContain("続けて");
    expect(w.run.heldDispatch?.map((h) => h.job)).toEqual(["job-x"]);
  });

  it("どの仕事か決める前の番では、道具で頼む・頼み直すことができず、確かめの質問のあと合図と一緒に頼める", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.boss("それも直して");
    expect(w.sent(w.lead.id).at(-1)).toContain("道具で担当に頼む・頼み直す・止めることはできません");
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.c), text: "直して", at: w.tick() });
    expect(w.sent(w.c.id)).toHaveLength(0);
    expect(w.run.awaiting).not.toContain(w.c.id);
    w.reply(w.lead.id, "[[質問]]\nどの仕事のことですか？\n理由: 仕事が2つあるため\n1. 見出し\n2. 新しい仕事\n[[/質問]]");
    expect(w.run.log.some((m) => m.kind === "question" && !m.answered)).toBe(true);
    // 先に頼んでいた a は止めない
    expect(w.stops()).not.toContain(w.a.id);
    expect(w.run.awaiting).toContain(w.a.id);
    w.answer("新しい仕事です");
    w.reply(w.lead.id, `${ask(agentAddress(w.c), "直して")}\n[[新規]]`);
    expect(w.sent(w.c.id)).toHaveLength(1);
  });


  it("受け取り不明の前の報告は、同じ担当を新しい仕事で使っても、元の仕事に残す", () => {
    const w = twoJobs();
    const jobB = w.run.jobId;
    w.reply(w.b.id, "直しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    expect(w.run.reports.some((r) => r.staffId === w.b.id && r.uncertain && !r.job)).toBe(true);
    w.boss("仕事C：ロゴを作って");
    w.reply(w.lead.id, `${ask(agentAddress(w.b), "ロゴを作って")}\n[[新規]]`);
    expect(w.logged("新しい仕事「仕事C")).toBe(true);
    expect(w.sent(w.b.id).at(-1)).toContain("ロゴを作って");
    // 前の報告は B の報告として（再提示の印つきで）渡す。C の報告にしない
    const old = w.sent(w.lead.id).filter((x) => x.includes("直しました"));
    expect(old.length).toBeGreaterThan(0);
    expect(old.at(-1)).toContain("仕事「仕事B");
    expect(old.at(-1)).toContain("再提示");
    expect(old.at(-1)).not.toContain("仕事「仕事C");
    w.reply(w.b.id, "ロゴができました");
    w.reply(w.lead.id, "B の報告を確かめました。");
    const logo = w.sent(w.lead.id).filter((x) => x.includes("ロゴができました"));
    expect(logo.length).toBeGreaterThan(0);
    expect(logo.at(-1)).toContain("仕事「仕事C");
    expect(w.sent(w.lead.id).some((x) => x.includes("ロゴができました") && x.includes("直しました"))).toBe(false);
    void jobB;
  });

  it("定期実行の完了で、前の仕事の受け取り不明の報告を RUNner の記録に入れない", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案を3つ出しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    const jobA = w.run.jobId;
    w.send({ t: "boss", text: "日次の点検", at: w.tick(), parallel: true, routine: { id: "routine.check", label: "日次点検", manual: false } });
    expect(w.run.jobId).not.toBe(jobA);
    expect(w.run.reports.find((r) => r.text === "案を3つ出しました")?.job).toBe(jobA);
    const from = w.effects.length;
    w.reply(w.lead.id, "点検しました。[[完了]]");
    const later = JSON.stringify(w.effects.slice(from));
    expect(later).not.toContain("案を3つ出しました");
  });

  it("「続きから頼む」で、同じ担当のほかの仕事の報告を消さない", () => {
    const w = heldB();
    const row = lastDelegation(w.run, w.b.id)!;
    w.setRun({ ...w.run, jobs: [{ id: "job-x", staff: [], at: 1, state: "stopped", title: "前の仕事" }],
      reports: [...w.run.reports, { staffId: w.b.id, text: "前の仕事の報告", files: [], failed: false, job: "job-x" }] });
    w.send({ t: "task_resume", taskId: row.id, by: "user", at: w.tick() });
    expect(w.sent(w.b.id)).toHaveLength(2);
    expect(w.run.reports.some((r) => r.text === "前の仕事の報告" && r.job === "job-x")).toBe(true);
  });

  it("道具で待つ結果に、同じ担当のほかの仕事の報告を返さない", () => {
    const w = world();
    w.send({ t: "delegate", address: agentAddress(w.b), text: "仕上げて", at: w.tick() });
    w.reply(w.b.id, "いまの結果");
    const row = lastDelegation(w.run, w.b.id)!;
    expect(row.delegation.state).toBe("reported");
    w.setRun({ ...w.run, reports: [{ staffId: w.b.id, text: "前の仕事の報告", files: [], failed: false, job: "job-x" }, ...w.run.reports] });
    const task = { member: w.b, taskId: row.id, until: Date.now() + 60_000 };
    const got = waitedResult(w.office, w.run, task)!;
    expect(got.message).toContain("いまの結果");
    expect(got.message).not.toContain("前の仕事の報告");
    const other = w.run.reports[0];
    expect(acknowledgeReport(w.run, task, other)).toBeUndefined();
  });


  it("返事待ちの受け付けを切っても、受け取り不明の報告を渡し直した番の2回目の失敗で報告を失わない", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "案を3つ出しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    w.send({ t: "boss", text: "続けて", at: w.tick(), parallel: false });
    expect(w.sent(w.lead.id).at(-1)).toContain("案を3つ出しました");
    expect(w.run.parallel).toBeUndefined();
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "また落ちました" }, at: w.tick() });
    expect(w.run.reports.some((r) => r.text === "案を3つ出しました")).toBe(true);
  });

  it("ほかの仕事が無いとき、預かりを解いた発言は、そろった報告と一緒に渡す（発言だけ預かって止まらない）", () => {
    const w = world();
    w.reply(w.lead.id, `${ask(agentAddress(w.a), "見出し案を3つ")}\n${ask(agentAddress(w.b), "本文を直して")}`);
    w.reply(w.b.id, "本文を直しました");
    // 場面：前の番の失敗で a の報告は受け取り不明のまま預かり、b の報告も届いているが、まだ渡していない
    w.setRun({ ...w.run, holdDelivery: true, awaiting: w.run.awaiting.filter((id) => id !== w.a.id),
      reports: [{ id: "r-a", staffId: w.a.id, text: "案を3つ出しました", files: [], failed: false, uncertain: true }, ...w.run.reports],
      staff: { ...w.run.staff, [w.a.id]: { ...w.run.staff[w.a.id], status: "done" }, [w.lead.id]: { ...w.run.staff[w.lead.id], status: "waiting" } } });
    expect(w.run.awaiting).toContain(w.b.id);
    w.boss("続けて");
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("続けて");
    expect(last).toContain("本文を直しました");
    expect(last).toContain("案を3つ出しました");
    expect(w.run.pending ?? []).toEqual([]);
  });

  it("取りまとめ役が最後の文で頼んでも、まだ渡していない受け取り不明の報告は消さない", () => {
    const w = twoJobs();
    w.reply(w.b.id, "直しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    w.boss("B に図も付けて");
    // 場面の確かめ：この番では前の報告をまだ渡していない
    expect(w.sent(w.lead.id).at(-1)).not.toContain("直しました");
    expect(w.run.leadTurn?.choices?.[0]).toBe(w.run.jobId);
    w.reply(w.lead.id, `${ask(agentAddress(w.c), "図を作って")}\n[[対象:1]]`);
    expect(w.sent(w.c.id)).toHaveLength(1);
    expect(w.run.reports.some((r) => r.text === "直しました" && r.uncertain)).toBe(true);
  });

  it("取りまとめ役だけで進めていた仕事を開き直しで止めても、次の発言で「どの仕事か」の候補にせず、元の指示の題も送らない", () => {
    const w = world();
    // 場面：取りまとめ役が「仕事A」の番の途中（担当への依頼も報告も無い）で開き直した
    const opened = reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" });
    expect(opened.jobs?.some((j) => j.title?.includes("仕事A"))).toBe(true);
    w.setRun(opened);
    w.boss("別の話です");
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("別の話です");
    expect(last).not.toContain("仕事A");
    expect(w.run.leadTurn?.choices ?? []).toEqual([]);
    w.reply(w.lead.id, "分かりました");
    expect(w.run.log.some((m) => m.kind === "question" && !m.answered)).toBe(false);
  });

  it("全体を止めたあと別の仕事を終えてから、止めた仕事の依頼を「続きから頼む」と、結果と完了は元の仕事のものになる", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "前の案です");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    w.boss("続けて");
    // 報告を受けた番（どの仕事か決める番ではない）で、道具で a にもう一度頼み、その番も失敗した
    w.setRun({ ...w.run, leadTurn: { ...w.run.leadTurn!, choices: undefined } });
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.a), text: "もう3つ出して", at: w.tick() });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "また落ちました" }, at: w.tick() });
    w.send({ t: "stop_confirmed", staffId: w.a.id, at: w.tick() });
    w.send({ t: "stop", at: w.tick() });
    const jobA = w.run.jobs!.find((j) => j.title?.includes("仕事A"))!;
    expect(jobA.state).toBe("stopped");
    w.boss("仕事B：ロゴを作って");
    w.reply(w.lead.id, "ロゴを作りました。[[新規]]\n[[完了]]");
    // 場面の確かめ：B は完了している
    expect(w.effects.some((e) => e.t === "runner_done" && e.title.includes("仕事B"))).toBe(true);
    const row = lastDelegation(w.run, w.a.id)!;
    expect(row.text).toContain("もう3つ出して");
    w.send({ t: "task_resume", taskId: row.id, by: "user", at: w.tick() });
    expect(w.sent(w.a.id)).toHaveLength(3);
    w.reply(w.a.id, "案を3つ出しました");
    const delivered = w.sent(w.lead.id).filter((x) => x.includes("案を3つ出しました")).at(-1)!;
    expect(delivered).toBeDefined();
    expect(delivered).not.toContain("仕事「仕事B");
    const from = w.effects.length;
    w.reply(w.lead.id, "見出し案がそろいました。[[完了]]");
    const done = w.effects.slice(from).filter((e) => e.t === "runner_done") as { title: string }[];
    expect(done.length).toBe(1);
    expect(done[0].title).toContain("仕事A");
  });

  it("止めて置いた仕事を選んで利用者に質問した返事では、付け替えたうえで質問を出す（質問を消さない）", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.boss("A の見出しの件です");
    const n = w.run.leadTurn!.choices!.indexOf(jobA.id) + 1;
    expect(n).toBeGreaterThan(0);
    w.reply(w.lead.id, `[[質問]]\n見出しは何文字までにしますか？\n理由: 長さの指定が無い\n1. 20字\n2. 30字\n[[/質問]]\n[[対象:${n}]]`);
    expect(w.run.jobId).toBe(jobA.id);
    expect(w.run.log.some((m) => m.kind === "question" && !m.answered && m.text.includes("何文字"))).toBe(true);
    w.answer("20字で");
    expect(w.sent(w.lead.id).at(-1)).toContain("20字で");
    expect(w.sent(w.lead.id).at(-1)).toContain("仕事「仕事A");
  });
});


describe("監査（21965ab9）で見つかった経路", () => {
  it("止まったと確かめたあとでも、止めた仕事の依頼を「続きから頼む」と、結果と完了は元の仕事のものになる（依頼の記録の仕事番号で戻す）", () => {
    const w = world();
    w.reply(w.lead.id, `${ask(agentAddress(w.a), "見出し案を3つ")}\n${ask(agentAddress(w.b), "見出しの英訳")}`);
    w.reply(w.a.id, "見出し案です");
    w.send({ t: "stop", at: w.tick() });
    w.send({ t: "stop_confirmed", staffId: w.b.id, at: w.tick() });
    const jobA = w.run.jobs!.find((j) => j.title?.includes("仕事A"))!;
    expect(jobA.halted ?? []).not.toContain(w.b.id);
    w.boss("仕事B：ロゴを作って");
    w.reply(w.lead.id, "ロゴを作りました。[[新規]]\n[[完了]]");
    expect(w.effects.some((e) => e.t === "runner_done" && e.title.includes("仕事B"))).toBe(true);
    const row = lastDelegation(w.run, w.b.id)!;
    expect(row.delegation.job).toBe(jobA.id);
    w.send({ t: "task_resume", taskId: row.id, by: "user", at: w.tick() });
    expect(w.sent(w.b.id)).toHaveLength(2);
    expect(lastDelegation(w.run, w.b.id)!.delegation.job).toBe(jobA.id);
    w.reply(w.b.id, "英訳しました");
    const from = w.effects.length;
    w.reply(w.lead.id, "そろいました。[[完了]]");
    const done = w.effects.slice(from).filter((e) => e.t === "runner_done") as { title: string }[];
    expect(done.map((d) => d.title).join()).not.toContain("仕事B");
    expect(done.length).toBe(1);
    expect(done[0].title).toContain("仕事A");
  });

  it("いまの仕事で頼んだ依頼の「続きから頼む」は、同じ担当が別の止めた仕事に残っていても、いまの仕事のまま", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    // A を止めて置いたまま、a が止まったか確かめられなかった形（halted に a が残る）
    w.setRun({ ...w.run, jobs: w.run.jobs!.map((j) => j.id === jobA.id ? { ...j, state: "stopped", staff: [], halted: [w.a.id], uncertain: true } : j),
      awaiting: w.run.awaiting.filter((id) => id !== w.a.id), staff: { ...w.run.staff, [w.a.id]: { ...w.run.staff[w.a.id], status: "idle", started: false } } });
    const jobB = w.run.jobId!;
    // B の担当の報告を受けた番（振り分けの番ではない）で、道具で a に B の依頼をする
    w.send({ t: "agent", staffId: w.b.id, ev: { kind: "assistant_text", text: "直しました" }, at: w.tick() });
    w.send({ t: "agent", staffId: w.b.id, ev: END, at: w.tick() });
    expect(w.run.leadTurn?.choices).toBeUndefined();
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.a), text: "B の文を読み直して", at: w.tick() });
    expect(lastDelegation(w.run, w.a.id)!.delegation.job).toBe(jobB);
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    w.reply(w.lead.id, "状況を見ます。");
    const row = lastDelegation(w.run, w.a.id)!;
    w.send({ t: "task_resume", taskId: row.id, by: "user", at: w.tick() });
    expect(w.run.jobs!.find((j) => j.id === jobA.id)!.state).toBe("stopped");
    expect(w.run.jobId).toBe(jobB);
    expect(lastDelegation(w.run, w.a.id)!.delegation.job).toBe(jobB);
  });

  it("止めた仕事に戻すと動かせる仕事が上限を超えるとき・取り消した仕事・戻り先が分からない古い記録は、「続きから頼む」を出さない", () => {
    const w = twoJobs();
    const row = lastDelegation(w.run, w.a.id)!;
    const home = w.run.jobs!.find((j) => j.id === row.delegation.job)!;
    expect(home).toBeDefined();
    expect(home.id).not.toBe(w.run.jobId);
    const stopped = { ...home, state: "stopped" as const, staff: [] };
    const base = { ...w.run, busy: false, awaiting: w.run.awaiting.filter((id) => id !== w.a.id), reports: [],
      staff: { ...w.run.staff, [w.a.id]: { ...w.run.staff[w.a.id], status: "idle" as const } } };
    const other = (id: string) => ({ id, staff: ["x"], at: 1 });
    const failed = { ...row, delegation: { ...row.delegation, state: "failed" as const } };
    const withRow = (run: OfficeRun) => ({ ...run, threads: { ...run.threads, [w.a.id]: [...(run.threads?.[w.a.id] ?? []).slice(0, -1), failed] } });
    // 止めた仕事へ戻せる
    expect(canResumeTask(w.office, withRow({ ...base, jobs: [stopped] }), w.a, failed, "user")).toBe(true);
    // 上限（いまの仕事 B と、動いている仕事2件）
    expect(canResumeTask(w.office, withRow({ ...base, jobs: [stopped, other("j2"), other("j3")] }), w.a, failed, "user")).toBe(false);
    // 取り消した仕事
    expect(canResumeTask(w.office, withRow({ ...base, jobs: [{ ...stopped, state: "cancelled" }] }), w.a, failed, "user")).toBe(false);
    // 仕事の番号が無い古い記録：ほかに動いている仕事があれば出さない・無ければいまの仕事で続ける
    const legacy = { ...failed, delegation: (({ job: _j, ...rest }) => rest)(failed.delegation) };
    const legacyRun = (jobs: OfficeRun["jobs"]) => ({ ...base, jobs, threads: { ...base.threads, [w.a.id]: [...(base.threads?.[w.a.id] ?? []).slice(0, -1), legacy] } });
    expect(canResumeTask(w.office, legacyRun([other("j2")]), w.a, legacy, "user")).toBe(false);
    expect(canResumeTask(w.office, legacyRun([stopped]), w.a, legacy, "user")).toBe(true);
  });

  it("止めて置いた仕事を選んで質問した答えは、その仕事の続きとして渡す（どの仕事かを選び直させない）。同じ返事の依頼は送らず、答えの番で知らせる", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.boss("A の見出しの件です");
    const n = w.run.leadTurn!.choices!.indexOf(jobA.id) + 1;
    w.reply(w.lead.id, `[[質問]]\n何文字までにしますか？\n理由: 長さの指定が無い\n1. 20字\n2. 30字\n[[/質問]]\n[[対象:${n}]]\n${ask(agentAddress(w.c), "見出しを数える")}`);
    expect(w.sent(w.c.id)).toHaveLength(0);
    expect(w.run.asks?.find((q) => q.state === "shown")?.job).toBe(jobA.id);
    w.answer("20字で");
    expect(w.run.leadTurn?.choices).toBeUndefined();
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("20字で");
    expect(last).toContain("[[依頼]] は送っていません");
    expect(last).not.toContain("[[新規]]");
    // 合図を書かずに返しても、聞き返さない（その仕事の続き）
    const questions = w.run.log.filter((m) => m.kind === "question").length;
    w.reply(w.lead.id, "20字で進めます。");
    expect(w.run.log.filter((m) => m.kind === "question").length).toBe(questions);
    expect(w.logged("どの仕事のことか")).toBe(false);
    expect(w.run.jobId).toBe(jobA.id);
  });

  it("どれのことか決めずに聞いた質問への答えは、今までどおり候補を付けて渡す", () => {
    const w = twoJobs();
    w.boss("それ直して");
    w.reply(w.lead.id, "[[質問]]\nどの仕事のことですか？\n理由: 仕事が2つある\n1. 見出し\n2. 文\n[[/質問]]");
    expect(w.run.asks?.find((q) => q.state === "shown")?.route).toBe("triage");
    w.answer("見出しのほう");
    expect(w.run.leadTurn?.choices?.length).toBeGreaterThan(0);
  });

  it("並行受付を途中でオフにしても、止めて置いた仕事が動いている間は、どの仕事かの質問への答えに候補を付ける（いまの仕事に黙って入れない）", () => {
    const w = twoJobs();
    w.boss("それ直して");
    w.reply(w.lead.id, "[[質問]]\nどの仕事のことですか？\n理由: 仕事が2つある\n1. 見出し\n2. 文\n[[/質問]]");
    expect(w.run.asks?.find((q) => q.state === "shown")?.route).toBe("triage");
    w.answer("見出しのほう", { parallel: false });
    expect(w.run.parallel).toBeUndefined();
    expect(w.run.leadTurn?.choices?.length).toBeGreaterThan(0);
  });

  it("並行受付を途中でオフにしても、止めて置いた仕事が動いている間は、前に預かった指示の「仕事を選ぶ」印を残す", () => {
    const w = twoJobs();
    w.boss("A の見出しの件です");
    w.boss("別件：フッターの住所を直して");
    expect(w.run.pendingTriage).toBe(true);
    w.send({ t: "boss", text: "さらに別件：ロゴの色", at: w.tick(), parallel: false });
    expect(w.run.parallel).toBeUndefined();
    expect(w.run.pending?.join()).toContain("フッター");
    expect(w.run.pendingTriage).toBe(true);
  });

  it("並行受付がオフで、止めて置いた仕事が無ければ、質問への答えに候補を付けない（今までどおり）", () => {
    const w = world(false);
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "見出し案です");
    w.reply(w.lead.id, "[[質問]]\nどれにしますか？\n理由: 3案ある\n1. 案1\n2. 案2\n[[/質問]]");
    w.answer("案1で");
    expect(w.run.jobs ?? []).toEqual([]);
    expect(w.run.leadTurn?.choices).toBeUndefined();
  });

  it("どの仕事か決める前の番では、取りまとめ役の道具で担当を止めない", () => {
    const w = twoJobs();
    const row = lastDelegation(w.run, w.a.id)!;
    w.boss("それの直し方を教えて");
    expect(w.run.leadTurn?.choices?.length).toBeGreaterThan(0);
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "task_stop", taskId: row.id, by: "lead", at: w.tick() });
    expect(w.stops()).toEqual([]);
    expect(lastDelegation(w.run, w.a.id)!.delegation.state).toBe("working");
  });
});

describe("監査（a82ac026）で見つかった経路", () => {
  it("取り消した仕事の依頼は、停止を確かめて一覧から消えたあとも「続きから頼む」を出さず、いまの仕事にも入れない", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.send({ t: "job_cancel", job: jobA.id, at: w.tick() });
    expect(w.stops()).toContain(w.a.id);
    w.send({ t: "stop_confirmed", staffId: w.a.id, at: w.tick() });
    expect(w.run.jobs?.some((j) => j.id === jobA.id) ?? false).toBe(false);
    // B を終えて、ほかに動いている仕事が無い形にする（戻り先が分からない記録なら、いまの仕事で続けられる形）
    w.reply(w.b.id, "文を直しました");
    w.reply(w.lead.id, "直しました。[[完了]]");
    expect(w.run.busy).toBe(false);
    const row = lastDelegation(w.run, w.a.id)!;
    expect(row.delegation.cancelled).toBe(true);
    expect(row.delegation.state).toBe("stopped");
    expect(canResumeTask(w.office, w.run, w.a, row, "user")).toBe(false);
    expect(resumeHome(w.run, row)).toBeNull();
    const before = w.sent(w.a.id).length;
    w.send({ t: "task_resume", taskId: row.id, by: "user", at: w.tick() });
    expect(w.sent(w.a.id)).toHaveLength(before);
    expect(w.run.awaiting).not.toContain(w.a.id);
    // 保存して読み直しても印は残る
    expect(lastDelegation(repairRun(JSON.parse(JSON.stringify(w.run)), w.office)!, w.a.id)!.delegation.cancelled).toBe(true);
  });

  it("仕事を決めた質問への答えには、預かっていた別の指示を混ぜない（答えだけをその仕事へ渡し、預かった指示は次の番で仕事を選んでもらう）", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.boss("A の見出しの件です");
    const n = w.run.leadTurn!.choices!.indexOf(jobA.id) + 1;
    // 取りまとめ役が考えている間に届いた別の指示は預かる
    w.boss("別件：フッターの住所を直して");
    expect(w.run.pending?.join()).toContain("フッター");
    w.reply(w.lead.id, `[[質問]]\n何文字までにしますか？\n理由: 長さの指定が無い\n1. 20字\n2. 30字\n[[/質問]]\n[[対象:${n}]]`);
    expect(w.run.asks?.find((q) => q.state === "shown")?.job).toBe(jobA.id);
    // 2026-12-22〜：質問は仕事 A だけを待たせる。預かった指示は質問の番のあとすぐ渡し、どの仕事への指示かを選んでもらう
    const triage = w.sent(w.lead.id).at(-1)!;
    expect(triage).toContain("フッター");
    expect(triage).not.toContain("何文字まで");
    expect(w.run.leadTurn?.choices?.length).toBeGreaterThan(0);
    // 取りまとめ役の番の途中に答えても、その番には混ぜない（番が終わってから答えだけを渡す）
    w.answer("20字で");
    expect(w.sent(w.lead.id).at(-1)).toBe(triage);
    w.reply(w.lead.id, "フッターは新しい仕事として進めます。[[新規]]");
    const answer = w.sent(w.lead.id).at(-1)!;
    expect(answer).toContain("20字で");
    expect(answer).not.toContain("フッター");
    expect(answer).toContain("への指示として受け付けました");
    expect(w.run.jobId).toBe(jobA.id);
  });

  it("途中で並行受付をオンにしたとき、前から頼んでいた依頼の記録にも仕事の番号を付ける（続きから頼むと元の仕事に戻る）", () => {
    const w = world(false);
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    expect(lastDelegation(w.run, w.a.id)!.delegation.job).toBeUndefined();
    w.send({ t: "boss", text: "仕事B：お問い合わせの文を直して", at: w.tick(), parallel: true });
    const stamped = lastDelegation(w.run, w.a.id)!.delegation.job;
    expect(stamped).toBeDefined();
    w.reply(w.lead.id, `${ask(agentAddress(w.b), "文を直して")}\n[[新規]]`);
    const jobA = w.run.jobs!.find((j) => j.staff.includes(w.a.id))!;
    expect(jobA.id).toBe(stamped);
    expect(w.run.jobId).not.toBe(jobA.id);
    // a の依頼を続きから頼むときの戻り先は A（B に入れない。番号が無いと、ほかに動いている仕事があるので断るしかない）
    const row = lastDelegation(w.run, w.a.id)!;
    const home = resumeHome(w.run, { ...row, delegation: { ...row.delegation, state: "failed" } });
    expect(home && home !== "current" ? home.id : home).toBe(jobA.id);
  });

  it("止めて置いた仕事へ付け替えた質問の知らせは、答える前にその仕事を取り消したら渡さない", () => {
    const w = twoJobs();
    const [jobA] = w.run.jobs!;
    w.boss("A の見出しの件です");
    expect(w.sent(w.lead.id).at(-1)).toContain("いまの仕事（取りまとめ役が進めている仕事）以外");
    const n = w.run.leadTurn!.choices!.indexOf(jobA.id) + 1;
    w.reply(w.lead.id, `[[質問]]\n何文字までにしますか？\n理由: 長さの指定が無い\n1. 20字\n2. 30字\n[[/質問]]\n[[対象:${n}]]`);
    expect(w.run.jobNote ?? "").not.toContain("への指示として受け付けました");
    expect(w.run.asks?.find((q) => q.state === "shown")?.note).toContain("への指示として受け付けました");
    w.send({ t: "job_cancel", job: jobA.id, at: w.tick() });
    w.send({ t: "stop_confirmed", staffId: w.a.id, at: w.tick() });
    // 質問は開いたまま（3ae02c0c 監査）：その質問への答えは、どの AI にも渡さず止めた指示に残す
    const count = w.sent(w.lead.id).length;
    w.answer("別件：フッターの住所を直して");
    expect(w.sent(w.lead.id)).toHaveLength(count);
    const item = w.run.pausedRequests!.at(-1)!;
    expect(item).toMatchObject({ text: "別件：フッターの住所を直して", job: jobA.id });
    // 付け替えの知らせは質問と一緒に消え、取り消した仕事の知らせを後で渡すことはない
    expect(w.run.asks?.some((q) => q.job === jobA.id) ?? false).toBe(false);
    expect(w.run.jobNote ?? "").not.toContain("への指示として受け付けました");
  });

  for (const answer of ["はい", "それを消して"]) {
    it(`質問した仕事が答えの前に止まって一覧から消えたら、答え「${answer}」はどの AI にも渡さず、残っている別の仕事にも新しい仕事にも流さない（本人が送り直すまで止めておく）`, () => {
      const w = twoJobs();
      const [jobA] = w.run.jobs!;
      w.boss("A の見出しの件です");
      const n = w.run.leadTurn!.choices!.indexOf(jobA.id) + 1;
      w.reply(w.lead.id, `[[質問]]\n見出しをどうしますか？\n理由: 方針が決まっていない\n1. 残す\n2. 消す\n[[/質問]]\n[[対象:${n}]]`);
      expect(w.run.asks?.find((q) => q.state === "shown")?.job).toBe(jobA.id);
      // 全体を止めて、担当が止まったと確かめた（報告の無い仕事は一覧から消える）
      w.send({ t: "stop", at: w.tick() });
      w.send({ t: "stop_confirmed", staffId: w.a.id, at: w.tick() });
      w.send({ t: "stop_confirmed", staffId: w.b.id, at: w.tick() });
      expect(w.run.jobs?.some((j) => j.id === jobA.id) ?? false).toBe(false);
      // 報告を預かったまま止めた別の仕事 C が残っている
      const jobC = { id: "job-c", staff: [], at: 1, title: "仕事C：ロゴ", state: "stopped" as const };
      w.setRun({ ...w.run, jobs: [...(w.run.jobs ?? []), jobC], reports: [...w.run.reports, { staffId: w.c.id, text: "ロゴを作りました", files: [], failed: false, job: "job-c" }] });
      expect(w.run.log.some((m) => m.kind === "question" && !m.answered)).toBe(true);
      const sent = w.effects.filter((e) => e.t === "send").length;
      const stops = w.stops().length;
      const jobId = w.run.jobId;
      w.answer(answer);
      // どの AI にも送らない・止めない・仕事を作らない・取り消さない
      expect(w.effects.filter((e) => e.t === "send").length).toBe(sent);
      expect(w.stops().length).toBe(stops);
      expect(w.run.jobId).toBe(jobId);
      expect(w.run.jobs!.find((j) => j.id === "job-c")!.state).toBe("stopped");
      expect(w.run.leadTurn).toBeUndefined();
      // 答えは元の仕事の番号を付けて「止めた指示」に残し、本人に知らせる
      expect(w.run.pausedRequests?.at(-1)).toMatchObject({ text: answer, job: jobA.id });
      expect(w.run.log.findLast((m) => m.kind === "boss")).toMatchObject({ text: answer, instruction: false });
      expect(w.logged("どの AI にも渡していません")).toBe(true);
      expect(w.run.log.some((m) => m.kind === "question" && !m.answered)).toBe(false);
      expect(w.run.asks?.some((q) => q.job === jobA.id) ?? false).toBe(false);
      // 次に取りまとめ役へ送る番の頭で、答えを渡していないことだけを伝える
      expect(w.run.jobNote).toContain("答えはあなたに渡していません");
      // 保存して読み直しても、止めた指示と元の仕事の番号は残る
      expect(repairRun(JSON.parse(JSON.stringify(w.run)), w.office)!.pausedRequests?.at(-1)).toMatchObject({ text: answer, job: jobA.id });
    });
  }
});

describe("監査（acf1f7b6）で見つかった経路", () => {
  const routedQuestion = (w: ReturnType<typeof twoJobs>, extra?: () => void) => {
    const [jobA] = w.run.jobs!;
    w.boss("A の見出しの件です");
    extra?.();
    const n = w.run.leadTurn!.choices!.indexOf(jobA.id) + 1;
    w.reply(w.lead.id, `[[質問]]\n何文字までにしますか？\n理由: 長さの指定が無い\n1. 20字\n2. 30字\n[[/質問]]\n[[対象:${n}]]`);
    return jobA;
  };

  it("並行受付オフで頼んで失敗した依頼も、オンにして取り消したら「続きから頼む」を出さない（渡し終えた報告の依頼にも番号を付ける）", () => {
    const w = world(false);
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    // 取りまとめ役が失敗の報告を読んでいる間に、オンにして取り消しを頼む
    expect(w.run.staff[w.lead.id].status).toBe("working");
    w.send({ t: "boss", text: "A は取り消して", at: w.tick(), parallel: true });
    w.reply(w.lead.id, "失敗を確かめました。");
    expect(w.run.leadTurn?.choices?.length).toBeGreaterThan(0);
    expect(lastDelegation(w.run, w.a.id)!.delegation.job).toBe(w.run.jobId);
    w.reply(w.lead.id, "取り消します。[[取消:1]]");
    const row = lastDelegation(w.run, w.a.id)!;
    expect(row.delegation.cancelled).toBe(true);
    expect(canResumeTask(w.office, { ...w.run, busy: false }, w.a, row, "user")).toBe(false);
  });

  it("並行受付をオフにしても、オンのときに預かった指示は、渡すときに仕事を選んでもらう（いまの仕事に黙って入れない）", () => {
    const w = twoJobs();
    w.boss("A の見出しの件です");
    w.boss("別件：フッターの住所を直して");
    w.send({ t: "boss", text: "さらに別件：ロゴの色", at: w.tick(), parallel: false });
    // ほかの仕事を全部終えて、取りまとめ役の手が空いた形にする
    w.setRun({ ...w.run, jobs: undefined, awaiting: [], reports: [], busy: false,
      staff: { ...w.run.staff, [w.lead.id]: { ...w.run.staff[w.lead.id], status: "idle" } } });
    w.send({ t: "sync", at: w.tick() });
    expect(w.sent(w.lead.id).at(-1)).toContain("フッター");
    expect(w.run.leadTurn?.choices?.length).toBeGreaterThan(0);
  });

  it("答えの番が失敗で終わったら、預かった別の指示を続けて送らない（失敗が続いても失わない）", () => {
    const w = twoJobs();
    routedQuestion(w);
    w.answer("20字で");
    // 答えの番の途中に届いた別の指示は預かる
    w.boss("別件：フッターの住所を直して");
    expect(w.run.pending?.join()).toContain("フッター");
    const sent = w.sent(w.lead.id).length;
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "result", subtype: "error_during_execution" }, at: w.tick() });
    expect(w.sent(w.lead.id)).toHaveLength(sent);
    expect([...(w.run.pending ?? []), ...(w.run.pausedRequests ?? []).map((p) => p.text)].join()).toContain("フッター");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "result", subtype: "error_during_execution" }, at: w.tick() });
    expect([...(w.run.pending ?? []), ...(w.run.pausedRequests ?? []).map((p) => p.text)].join()).toContain("フッター");
  });

  it("質問を出したあとで完全自動にしたら、付け替えの知らせはその自動の答えと一緒に渡す", () => {
    const w = twoJobs();
    routedQuestion(w);
    expect(w.run.asks?.find((q) => q.state === "shown")?.note).toContain("への指示として受け付けました");
    w.office.autoLevel = "full";
    w.send({ t: "auto", at: w.tick() });
    expect(w.sent(w.lead.id).at(-1)).toContain("への指示として受け付けました");
  });

  it("完全自動の答えが送る前に取り消されて手で答えたら、その仕事の続きとして答えだけを渡す（預かった別件を混ぜない）", () => {
    const w = twoJobs();
    w.office.autoLevel = "full";
    routedQuestion(w, () => w.boss("別件：フッターの住所を直して"));
    const auto = w.effects.findLast((e) => e.t === "send" && e.staffId === w.lead.id) as Extract<OfficeEffect, { t: "send" }>;
    expect(auto.auto?.kind).toBe("asks");
    w.office.autoLevel = "ask";
    w.send({ t: "send_withdrawn", staffId: w.lead.id, asks: auto.auto!.ids, reason: "auto", at: w.tick() });
    expect(w.run.log.some((m) => m.kind === "question" && !m.answered)).toBe(true);
    w.answer("20字で");
    const answer = w.sent(w.lead.id).at(-1)!;
    expect(answer).toContain("20字で");
    expect(answer).not.toContain("フッター");
    expect(w.run.leadTurn?.choices).toBeUndefined();
  });

  it("質問した仕事を取り消しても質問は開いたまま残し、次の「それを消して」はどの AI にも渡さず止めた指示に残す", () => {
    const w = twoJobs();
    const jobA = routedQuestion(w);
    expect(w.run.asks?.find((q) => q.state === "shown")?.job).toBe(jobA.id);
    w.send({ t: "job_cancel", job: jobA.id, at: w.tick() });
    expect(w.run.asks?.find((q) => q.state === "shown")?.job).toBe(jobA.id);
    expect(w.run.log.some((m) => m.kind === "question" && !m.answered)).toBe(true);
    const sent = w.effects.filter((e) => e.t === "send").length;
    const stops = w.stops().length;
    w.answer("それを消して");
    expect(w.effects.filter((e) => e.t === "send").length).toBe(sent);
    expect(w.stops().length).toBe(stops);
    expect(w.run.leadTurn).toBeUndefined();
    expect(w.run.pausedRequests?.at(-1)).toMatchObject({ text: "それを消して", job: jobA.id });
  });

  it("ほかの経路の質問への答えに、前の質問の結び付きを使わない（番号が違えば止めずに渡す）", () => {
    const w = twoJobs();
    const jobA = routedQuestion(w);
    w.answer("20字で");
    w.reply(w.lead.id, "20字で進めます。");
    w.setRun({ ...w.run, questionJob: "job-gone", questionId: "q-old", staff: { ...w.run.staff, [w.lead.id]: { ...w.run.staff[w.lead.id], status: "waiting" } },
      log: [...w.run.log, { id: "q-new", kind: "question", staffId: w.lead.id, text: "宛先はどなたですか？", at: w.tick(), answered: false }] });
    expect(w.run.jobId).toBe(jobA.id);
    w.boss("見出しの担当に");
    expect(w.logged("どの AI にも渡していません")).toBe(false);
    expect(w.sent(w.lead.id).at(-1)).toContain("見出しの担当に");
  });
});

describe("監査（3ae02c0c）で見つかった経路", () => {
  const routedQuestion = (w: ReturnType<typeof twoJobs>) => {
    const [jobA] = w.run.jobs!;
    w.boss("A の見出しの件です");
    const n = w.run.leadTurn!.choices!.indexOf(jobA.id) + 1;
    w.reply(w.lead.id, `[[質問]]\n見出しをどうしますか？\n理由: 方針が決まっていない\n1. 残す\n2. 消す\n[[/質問]]\n[[対象:${n}]]`);
    return jobA;
  };
  const stopAll = (w: ReturnType<typeof twoJobs>) => {
    w.send({ t: "stop", at: w.tick() });
    for (const id of [...(w.run.stopping ?? [])]) w.send({ t: "stop_confirmed", staffId: id, at: w.tick() });
  };

  // 2026-12-22〜：前の版の保存は、質問の番号（questionId）が記録と合う質問だけ元の仕事に結び付ける。
  // 番号が無い・合わない質問は、開いている質問が1件でも推し量って結び付けず、宛先の決まらない記録として残す
  it("前の版の保存で質問の番号が合えば元の仕事に結び付け、消えた仕事への答えを止める。番号が無ければ結び付けない", () => {
    const w = twoJobs();
    const jobA = routedQuestion(w);
    const qid = w.run.asks!.find((q) => q.state === "shown")!.id;
    stopAll(w);
    const before = JSON.stringify(w.run);
    const legacy = (questionId?: string) => {
      const raw = JSON.parse(before);
      delete raw.asks;
      raw.questionJob = jobA.id;
      if (questionId) raw.questionId = questionId;
      return repairRun(raw, w.office)!;
    };
    w.setRun(reconcileRun(legacy(qid), w.office, { locale: "ja" }));
    expect(w.run.asks?.find((q) => q.id === qid)).toMatchObject({ state: "shown", job: jobA.id });
    const sent = w.effects.filter((e) => e.t === "send").length;
    w.answer("それを消して");
    expect(w.effects.filter((e) => e.t === "send").length).toBe(sent);
    expect(w.run.pausedRequests?.at(-1)).toMatchObject({ text: "それを消して", job: jobA.id });
    // 番号の無い古い保存では、結び付きを使わず、答えを受け付ける質問として出さない
    const loose = reconcileRun(legacy(), w.office, { locale: "ja" });
    expect(loose.asks?.find((q) => q.id === qid)).toMatchObject({ state: "unassigned" });
    expect(loose.asks?.find((q) => q.id === qid)?.job).toBeUndefined();
    expect(loose.log.some((m) => m.kind === "question" && !m.answered)).toBe(false);
    expect(loose.log.some((m) => m.kind === "system" && m.text.includes("どの仕事のものか記録から分からない"))).toBe(true);
  });

  it("報告を預かって一覧に残った止めた仕事への答えも、並行受付をオフにしていても送らずに止める", () => {
    const w = twoJobs();
    const jobA = routedQuestion(w);
    // A の担当の報告が届いてから全体を止める（A は報告つきで一覧に残る）
    w.reply(w.a.id, "見出し案です");
    stopAll(w);
    expect(w.run.jobs!.find((j) => j.id === jobA.id)?.state).toBe("stopped");
    const sent = w.effects.filter((e) => e.t === "send").length;
    w.answer("それを消して", { parallel: false });
    expect(w.effects.filter((e) => e.t === "send").length).toBe(sent);
    expect(w.run.pausedRequests?.at(-1)).toMatchObject({ text: "それを消して", job: jobA.id });
  });

  it("止めた指示に残した答えを送り直すと、新しい仕事（新しい番号・開始時刻）として渡す", () => {
    const w = twoJobs();
    const jobA = routedQuestion(w);
    stopAll(w);
    w.answer("はい");
    const item = w.run.pausedRequests!.at(-1)!;
    expect(item.job).toBe(jobA.id);
    const before = w.run.jobId;
    const at = w.tick();
    w.send({ t: "boss", text: item.text, at, resume: item, parallel: true });
    expect(w.sent(w.lead.id).at(-1)).toContain("はい");
    expect(w.run.jobId).not.toBe(before);
    expect(w.run.jobId).not.toBe(jobA.id);
    expect(w.run.jobAt).toBe(at);
    expect(w.run.pausedRequests ?? []).not.toContain(item);
  });

  it("並行受付オフで終えた仕事の依頼に、停止のあとで始めた別の仕事の番号を付けない", () => {
    const w = world(false);
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.reply(w.a.id, "見出し案です");
    w.reply(w.lead.id, "見出しをまとめました。");
    w.send({ t: "stop", at: w.tick() });
    w.boss("仕事B：お問い合わせの文を直して");
    w.reply(w.lead.id, ask(agentAddress(w.b), "文を直して"));
    w.send({ t: "boss", text: "別件：フッターの住所", at: w.tick(), parallel: true });
    expect(w.run.jobId).toBeDefined();
    expect(lastDelegation(w.run, w.b.id)!.delegation.job).toBe(w.run.jobs?.find((j) => j.staff.includes(w.b.id))?.id ?? w.run.jobId);
    expect(lastDelegation(w.run, w.a.id)!.delegation.job).toBeUndefined();
  });

  it("消えた仕事への質問は、完全自動に切り替えても自動で答えない", () => {
    const w = twoJobs();
    routedQuestion(w);
    stopAll(w);
    const sent = w.effects.filter((e) => e.t === "send").length;
    w.office.autoLevel = "full";
    w.send({ t: "auto", at: w.tick() });
    expect(w.effects.filter((e) => e.t === "send").length).toBe(sent);
    expect(w.run.log.some((m) => m.kind === "question" && !m.answered)).toBe(true);
  });

  it("消えた仕事への添付つきの答えは、送らずに本文を止めた指示に残し、添付し直すよう知らせる（送らずに受け付けたと分かる）", () => {
    const w = twoJobs();
    routedQuestion(w);
    stopAll(w);
    const at = w.tick();
    const sent = w.effects.filter((e) => e.t === "send").length;
    w.answer("この資料のとおりに\n添付 1 件", { at, attached: true });
    expect(w.effects.filter((e) => e.t === "send").length).toBe(sent);
    expect(w.logged("もう一度添付してください")).toBe(true);
    expect(w.run.pausedRequests?.at(-1)).toMatchObject({ text: "この資料のとおりに\n添付 1 件" });
    expect(w.run.log.findLast((m) => m.kind === "boss")).toMatchObject({ at, instruction: false });
  });
});

/**
 * 不変条件（既出の監査 a82ac026・acf1f7b6・3ae02c0c の再現をここに積み上げる）：
 * 質問した仕事が「いまの仕事」でなくなったあとの答えは、どの経路でも
 * ① どの AI にも渡さない ② だれも止めない ③ いまの仕事の番号と、ほかの仕事の状態を変えない
 * ④ 元の仕事の番号を付けて止めた指示に残す（残せないときは受け取らず、入力欄の文を消させない）。
 */
describe("不変条件：質問した仕事がいまの仕事でなくなったら、答えはどの AI にも渡さない", () => {
  type W = ReturnType<typeof twoJobs>;
  const routed = (w: W) => {
    const [jobA] = w.run.jobs!;
    w.boss("A の見出しの件です");
    const n = w.run.leadTurn!.choices!.indexOf(jobA.id) + 1;
    w.reply(w.lead.id, `[[質問]]\n見出しをどうしますか？\n理由: 方針が決まっていない\n1. 残す\n2. 消す\n[[/質問]]\n[[対象:${n}]]`);
    return jobA.id;
  };
  const stopAll = (w: W) => {
    w.send({ t: "stop", at: w.tick() });
    for (const id of [...(w.run.stopping ?? [])]) w.send({ t: "stop_confirmed", staffId: id, at: w.tick() });
  };
  const sends = (w: W) => w.effects.filter((e) => e.t === "send").length;
  const states = (run: OfficeRun) => Object.fromEntries((run.jobs ?? []).map((j) => [j.id, j.state]));
  const open = (run: OfficeRun) => run.log.some((m) => m.kind === "question" && !m.answered);

  const routes: { name: string; setup: (w: W, job: string) => void; parallel?: boolean; attached?: boolean }[] = [
    { name: "全部止めた", setup: stopAll },
    { name: "報告つきで一覧に残った止めた仕事（並行受付オフ）", setup: (w) => { w.reply(w.a.id, "見出し案です"); stopAll(w); }, parallel: false },
    { name: "質問した仕事だけ取り消した", setup: (w, job) => w.send({ t: "job_cancel", job, at: w.tick() }) },
    { name: "前の版の形（質問と仕事の結び付き）で保存したものを読み直した", setup: (w, job) => {
      stopAll(w);
      const raw = JSON.parse(JSON.stringify(w.run));
      const shown = raw.asks.find((q: { state: string }) => q.state === "shown");
      delete raw.asks;
      raw.questionJob = job;
      raw.questionId = shown.id;
      w.setRun(reconcileRun(repairRun(raw, w.office)!, w.office, { locale: "ja" }));
    } },
    { name: "アプリを開き直した", setup: (w) => w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" })) },
    { name: "完全自動に切り替えた（自動では答えない）", setup: (w) => {
      stopAll(w);
      const before = sends(w);
      w.office.autoLevel = "full";
      w.send({ t: "auto", at: w.tick() });
      expect(sends(w)).toBe(before);
      expect(open(w.run)).toBe(true);
    } },
    { name: "添付つきで答えた", setup: stopAll, attached: true },
    { name: "質問した仕事だけ取り消して、完全自動に切り替えた（取りまとめ役が待っていても自動では答えない）", setup: (w, job) => {
      w.send({ t: "job_cancel", job, at: w.tick() });
      expect(w.run.staff[w.lead.id].status).toBe("waiting");
      const before = sends(w);
      w.office.autoLevel = "full";
      w.send({ t: "auto", at: w.tick() });
      expect(sends(w)).toBe(before);
      expect(open(w.run)).toBe(true);
    } },
  ];

  for (const route of routes) {
    for (const answer of ["はい", "それを消して"]) {
      it(`${route.name}：「${answer}」`, () => {
        const w = twoJobs();
        const job = routed(w);
        route.setup(w, job);
        expect(open(w.run)).toBe(true);
        const before = w.run, sent = sends(w), stops = w.stops().length, at = w.tick();
        w.answer(answer, { at, parallel: route.parallel ?? true, ...(route.attached ? { attached: true } : {}) });
        expect(sends(w)).toBe(sent);
        expect(w.stops().length).toBe(stops);
        expect(w.run.jobId).toBe(before.jobId);
        expect(states(w.run)).toEqual(states(before));
        expect(w.run.pausedRequests?.at(-1)).toMatchObject({ text: answer, job });
        expect(w.run.log.findLast((m) => m.kind === "boss")).toMatchObject({ text: answer, at, instruction: false });
        expect(w.run.jobNote).toBeTruthy();
        expect(open(w.run)).toBe(false);
        expect(w.logged("もう一度添付してください")).toBe(!!route.attached);
      });
    }
  }

  it("止めた指示を古い保存の印から戻しても、元の仕事の番号を残す（送り直しで新しい仕事にするため）", () => {
    const w = twoJobs();
    const job = routed(w);
    stopAll(w);
    w.answer("それを消して");
    expect(w.run.pausedRequests?.at(-1)).toMatchObject({ text: "それを消して", job });
    const restored = restorePaused(w.run.officeId, markPaused(w.run), undefined);
    expect(restored.pausedRequests?.at(-1)).toMatchObject({ text: "それを消して", job });
  });

  it("止めた仕事の報告が残っていても、止めた答えは新しい仕事として送り直せる", () => {
    const w = twoJobs();
    const job = routed(w);
    w.reply(w.a.id, "見出し案です");
    stopAll(w);
    w.answer("はい");
    const item = w.run.pausedRequests!.at(-1)!;
    expect(item.job).toBe(job);
    expect(w.run.reports.length).toBeGreaterThan(0);
    expect(mayResumeRequest(w.office, w.run, item)).toBe(true);
    // 番号の無い、いまの仕事の報告が残っているあいだは今までどおり送り直さない
    expect(mayResumeRequest(w.office, { ...w.run, reports: [...w.run.reports, { staffId: w.c.id, text: "報告", files: [], failed: false }] }, item)).toBe(false);
  });

  // 完全自動の答えの取り下げ（前の版の autoAnswering／auto_sent の印）は、確認・質問の番号で扱う：auto-revoke.test.ts・asks.test.ts。
  // 取り消した仕事に向けた取りまとめ役の番は job_cancel で止める（このファイルの「取りまとめ役が書いている間にその仕事を取り消したら」）。

  const fill = (w: W) => {
    const room = queueLimit - (w.run.pending?.length ?? 0) - (w.run.pausedRequests?.length ?? 0);
    const items = Array.from({ length: room }, (_, i) => ({ text: `前の指示 ${i + 1}`, at: i + 1, target: requestTarget(w.office) }));
    w.setRun({ ...w.run, pausedRequests: [...(w.run.pausedRequests ?? []), ...items] });
  };

  for (const answer of ["はい", "それを消して"]) {
    it(`止めた指示が上限のときは受け取らない（送る前に止め、届いても質問・一覧・仕事を変えない）：「${answer}」`, () => {
      const w = twoJobs();
      routed(w);
      stopAll(w);
      fill(w);
      // ふつうの送信は、画面が送る前に止める（入力欄の文と添付が残る）
      expect(canTakeInstruction(w.run, w.office)).toBe(false);
      const before = w.run, sent = sends(w), stops = w.stops().length, at = w.tick();
      w.answer(answer, { at, attached: true });
      expect(sends(w)).toBe(sent);
      expect(w.stops().length).toBe(stops);
      expect(w.run.log.some((m) => m.kind === "boss" && m.at === at)).toBe(false);
      expect(w.run.log).toHaveLength(before.log.length + 1);
      expect({ ...w.run, log: before.log }).toEqual(before);
      expect(w.logged("受け取っていません")).toBe(true);
      expect(open(w.run)).toBe(true);
    });
  }

  it("止めた指示に空きがあれば、ふつうの送信は止めない（上限のときだけ止める）", () => {
    const w = twoJobs();
    routed(w);
    stopAll(w);
    expect(canTakeInstruction(w.run, w.office)).toBe(true);
    fill(w);
    expect(canTakeInstruction(w.run, w.office)).toBe(false);
  });

  it("長すぎて止めた指示に残せない答えは、どの AI にも渡さず会話の記録に全文を残す", () => {
    const w = twoJobs();
    routed(w);
    stopAll(w);
    const long = "あ".repeat(4001);
    const before = w.run, sent = sends(w), at = w.tick();
    w.answer(long, { at });
    expect(sends(w)).toBe(sent);
    expect(w.run.pausedRequests ?? []).toEqual(before.pausedRequests ?? []);
    expect(w.run.log.findLast((m) => m.kind === "boss")).toMatchObject({ text: long, instruction: false });
    expect(w.logged("会話の記録にだけ残しました")).toBe(true);
  });
});

// 報告を待つ間に取りまとめ役が書いた確認・質問（第43回の指摘1・r16 の後送りを 2026-12-22 に置き換え）：
// その仕事の確認・質問（run.asks）としてすぐ利用者に出す。待つのはその仕事だけで、ほかの仕事・新しい指示は受け付ける。
// 答えはその仕事の続きとして先に渡し、報告は答えを読んだ番のあとで渡す。詳しい経路は asks.test.ts・carried-delegation.test.ts
describe("報告を待つ間の確認・質問", () => {
  type WW = ReturnType<typeof world>;
  const Q = "見出しは3つと5つのどちらにしますか？";
  /** 仕事 A で a に道具で非同期に頼み、同じ番の最後に確認・質問を書いたところ。 */
  const askedA = (w: WW, text = `[[質問]]${Q}[[/質問]]`) => {
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "assistant_text", text: "a に頼みます。" }, at: w.tick() });
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, text);
    return w.run.jobId;
  };

  it("待っている担当はそのままに、その仕事の質問として出す（判断待ちに見える）", () => {
    const w = world();
    const job = askedA(w);
    expect(w.run.awaiting).toEqual([w.a.id]);
    expect(w.run.asks?.find((q) => q.state === "shown")).toMatchObject({ kind: "question", text: Q, job });
    expect(w.run.log.some((m) => m.kind === "question" && !m.answered && m.text === Q)).toBe(true);
  });

  it("同じ返事の確認と質問は両方残し、1件ずつ出す（確認を先に）", () => {
    const w = world();
    askedA(w, `[[確認:公開してよいですか]]\n本番に出します\n[[/確認]]\n[[質問]]${Q}[[/質問]]`);
    expect(w.run.asks?.filter((q) => q.state === "shown" || q.state === "held").map((q) => q.kind)).toEqual(["approval", "question"]);
    expect(w.run.approval).toMatchObject({ title: "公開してよいですか" });
    w.send({ t: "approve", ok: true, comment: "", at: w.tick(), approvalId: w.run.approval!.id });
    expect(w.run.asks?.find((q) => q.state === "shown")).toMatchObject({ kind: "question", text: Q });
  });

  it("待っている担当の許可の札は、確認・質問と関係なく利用者に開く", () => {
    const w = world();
    askedA(w);
    w.send({ t: "started", staffId: w.a.id });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "permission_request", request_id: "r1", tool_name: "Bash", input: { command: "npm install" } }, at: w.tick() });
    expect(w.run.permissions.some((p) => p.staffId === w.a.id)).toBe(true);
  });

  it("保存して読み直しても、出している質問と仕事の結び付きは残る", () => {
    const w = world();
    const job = askedA(w);
    const id = w.run.asks!.find((q) => q.state === "shown")!.id;
    const again = repairRun(JSON.parse(JSON.stringify(w.run)), w.office)!;
    expect(again.asks?.find((q) => q.id === id)).toMatchObject({ state: "shown", job });
  });
});
