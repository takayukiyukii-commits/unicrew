// @vitest-environment node
/**
 * 取りまとめ役の確認・質問を、作った時点の仕事・版に固定して扱う（2026-12-22 作り直し。lib/office/asks.ts）。
 * - 子の報告を待つ間の確認・質問も、その仕事に結び付けて出す。ほかの仕事・ほかの指示は止めない
 * - 答え・OK は、画面が表示していた確認・質問の番号で受け付ける。番号の無い発言は、番号の付いた会話では答えにしない
 * - 宛先の仕事が止まった・取り消された答えは、どの AI にも渡さない（止めた指示に残す）
 * - 渡した番が返事を終えずに閉じた答えは「届いたか分からない」。アプリは自動で送り直さない（完全自動でも）
 * - 画面の確認の枠・質問の行は、正本から導く写し
 */
import { describe, expect, it } from "vitest";
import { agentAddress } from "./agents";
import { answerFate, canDirect, canStartParallelJob, emptyRun, fromUser, reconcileRun, step } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { readAsks, sendingLive, shownAsk, trimAskRecords } from "./asks";
import { lastDelegation, resumeHome } from "./delegated-task";
import { canSeparate } from "./projects";
import { jobViews } from "./job-view";
import { askRecords, attachAskId, questionChanged, sendFromBox, shownApprovalId, shownQuestionId } from "./ask-ui";
import type { OfficeAgentEvent, OfficeEffect, OfficeInput, OfficeRun } from "./types";

const END: OfficeAgentEvent = { kind: "result", subtype: "success", usage: { input_tokens: 5, output_tokens: 2 } };
const ask = (to: string, body: string) => `[[依頼:${to}]]\n${body}\n[[/依頼]]`;
const Q = (text: string) => `[[質問]]${text}[[/質問]]`;
const OK = (title: string, body = "中身") => `[[確認:${title}]]\n${body}\n[[/確認]]`;

function world(parallel = true, autoLevel?: "full") {
  const office = buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験", workspace: "D:/work", now: 1 });
  if (autoLevel) office.autoLevel = autoLevel;
  const lead = office.staff.find((s) => s.lead)!;
  lead.provider = "claude";
  const [a, b] = office.staff.filter((s) => !s.lead);
  let run = emptyRun(office);
  const effects: OfficeEffect[] = [];
  let clock = 100;
  const send = (input: OfficeInput) => {
    const r = step(run, office, input, "ja");
    run = r.run;
    effects.push(...r.effects);
    return r;
  };
  const boss = (text: string, askId?: string) => send({ t: "boss", text, at: clock++, parallel, ...(askId ? { askId } : {}) });
  const reply = (id: string, text: string) => {
    send({ t: "agent", staffId: id, ev: { kind: "assistant_text", text }, at: clock++ });
    return send({ t: "agent", staffId: id, ev: END, at: clock++ });
  };
  const sends = (id: string) => effects.filter((e): e is Extract<OfficeEffect, { t: "send" }> => e.t === "send" && e.staffId === id);
  const sent = (id: string) => sends(id).map((e) => [e.before, e.text, e.after].filter(Boolean).join("\n\n"));
  const logged = (part: string) => run.log.some((m) => m.kind === "system" && m.text.includes(part));
  boss("仕事A：トップページの見出しを考えて");
  send({ t: "started", staffId: lead.id });
  return { office, lead, a, b, send, boss, reply, sends, sent, logged, effects, tick: () => clock++,
    get run() { return run; }, setRun: (r: OfficeRun) => { run = r; } };
}
type W = ReturnType<typeof world>;

/** 仕事 A で a に道具で頼み、同じ番の最後に確認・質問を書いたところ（a の報告はまだ）。 */
function askWhileWaiting(w: W, text: string) {
  w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "assistant_text", text: "a に頼みます。" }, at: w.tick() });
  w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
  w.reply(w.lead.id, text);
  return w.run.jobId!;
}

describe("子の報告を待つ間の確認・質問", () => {
  it("その仕事に結び付けて出し、ほかの指示は止めずに受け付ける", () => {
    const w = world();
    const jobA = askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const shown = shownAsk(w.run)!;
    expect(shown).toMatchObject({ kind: "question", job: jobA, state: "shown", route: "job" });
    expect(w.run.log.find((m) => m.id === shown.id)).toMatchObject({ kind: "question", answered: false });
    expect(w.run.awaiting).toEqual([w.a.id]);
    const before = w.sends(w.lead.id).length;
    w.boss("仕事B：お問い合わせの文を直して");
    // 番号の無い発言は答えにせず、別の仕事の指示として渡す（どの仕事かは取りまとめ役が選ぶ）
    expect(w.sends(w.lead.id)).toHaveLength(before + 1);
    expect(w.sent(w.lead.id).at(-1)).toContain("お問い合わせの文を直して");
    expect(shownAsk(w.run)?.id).toBe(shown.id);
  });

  it("答えは番号で受け付け、その仕事にだけ渡す。報告はそろってから続けて渡す", () => {
    const w = world();
    askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const id = shownAsk(w.run)!.id;
    const before = w.sends(w.lead.id).length;
    w.boss("5つで", id);
    const s = w.sends(w.lead.id).at(-1)!;
    expect(w.sends(w.lead.id)).toHaveLength(before + 1);
    expect(s.text).toBe("【利用者から】\n5つで");
    expect(s.answers).toEqual([id]);
    expect(w.run.asks?.find((a) => a.id === id)?.state).toBe("sending");
    w.reply(w.lead.id, "5つで進めます。");
    // 返事を終えた番の答えは渡し終えた（正本から外す）
    expect(w.run.asks?.some((a) => a.id === id) ?? false).toBe(false);
    w.reply(w.a.id, "案です");
    expect(w.sent(w.lead.id).at(-1)).toContain("案です");
  });

  it("同じ番号の答えを2回送っても、2回目はどの AI にも渡さず止めた指示に残す", () => {
    const w = world();
    askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const id = shownAsk(w.run)!.id;
    w.boss("5つで", id);
    const n = w.sends(w.lead.id).length;
    w.boss("5つで", id);
    expect(w.sends(w.lead.id)).toHaveLength(n);
    expect(w.run.pausedRequests?.at(-1)?.text).toBe("5つで");
    expect(w.logged("もう答えを待っていなかった")).toBe(true);
  });

  it("表示していた質問が替わったら、古い番号の答えを新しい質問に渡さない", () => {
    const w = world(true);
    w.reply(w.lead.id, `${Q("色は？")}\n${Q("文字の大きさは？")}`);
    const [q1, q2] = w.run.asks!;
    expect(q1.state).toBe("shown");
    expect(q2.state).toBe("held");
    w.boss("青", q1.id);
    expect(shownAsk(w.run)?.id).toBe(q2.id);
    // 2つとも答えがそろうまで渡さない（同じ返事の確認・質問は、まとめて1つの番で渡す）
    expect(w.sends(w.lead.id).filter((e) => e.answers)).toHaveLength(0);
    // 古い番号で届いた文は、いま出ている質問の答えにしない
    w.boss("赤", q1.id);
    expect(w.run.asks!.find((a) => a.id === q2.id)?.state).toBe("shown");
    w.boss("大きく", q2.id);
    const s = w.sends(w.lead.id).at(-1)!;
    expect(s.answers).toEqual([q1.id, q2.id]);
    expect(s.text).toContain("青");
    expect(s.text).toContain("大きく");
    expect(s.text).not.toContain("赤");
  });
});

describe("確認（OK）", () => {
  it("番号の付いた会話では、番号の無い OK を受け付けない。二度押しの OK は1回だけ渡す", () => {
    const w = world();
    w.reply(w.lead.id, OK("見出し案"));
    const ap = shownAsk(w.run)!;
    expect(w.run.approval?.id).toBe(ap.id);
    const n = w.sends(w.lead.id).length;
    w.send({ t: "approve", ok: true, comment: "", at: w.tick() });
    expect(w.sends(w.lead.id)).toHaveLength(n);
    w.send({ t: "approve", ok: true, comment: "", at: w.tick(), approvalId: ap.id });
    w.send({ t: "approve", ok: true, comment: "", at: w.tick(), approvalId: ap.id });
    expect(w.sends(w.lead.id)).toHaveLength(n + 1);
    expect(w.sends(w.lead.id).at(-1)!.text).toContain("「見出し案」は OK です");
    expect(w.run.approval).toBeNull();
  });

  it("仕事に番号の無い会話（受け付けを使わない）では、表示中の確認への番号の無い OK を受け付ける", () => {
    const w = world(false);
    w.reply(w.lead.id, OK("見出し案"));
    const n = w.sends(w.lead.id).length;
    w.send({ t: "approve", ok: true, comment: "", at: w.tick() });
    expect(w.sends(w.lead.id)).toHaveLength(n + 1);
  });
});

describe("取り消し・停止・開き直し", () => {
  it("取り消した仕事の表示中の質問は開いたまま残し、番号つきの答えは元の仕事の番号を付けて止めた指示に残す。次の質問はそのあとで出す", () => {
    const w = world();
    const jobA = askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const qa = shownAsk(w.run)!;
    // 別の仕事の質問を待たせておく
    w.boss("仕事B：お問い合わせの文を直して");
    w.reply(w.lead.id, `[[新規]]\n${Q("敬語にしますか？")}`);
    const qb = w.run.asks!.find((a) => a.text === "敬語にしますか？")!;
    expect(qb.state).toBe("held");
    w.send({ t: "job_cancel", job: jobA, at: w.tick() });
    expect(shownAsk(w.run)?.id).toBe(qa.id);
    expect(answerFate(w.run, { askId: qa.id })?.kind).toBe("gone");
    const n = w.sends(w.lead.id).length;
    w.boss("5つで", qa.id);
    expect(w.sends(w.lead.id)).toHaveLength(n);
    expect(w.run.pausedRequests?.at(-1)).toMatchObject({ text: "5つで", job: jobA });
    expect(w.run.asks?.some((a) => a.job === jobA) ?? false).toBe(false);
    expect(shownAsk(w.run)?.id).toBe(qb.id);
  });

  it("取り消した仕事の表示中の確認は取り下げ、次の確認・質問は利用者の次の発言のあとで出す（押しかけた OK を別の確認に入れない）", () => {
    const w = world();
    const jobA = askWhileWaiting(w, OK("見出し案"));
    expect(w.run.approval).toMatchObject({ title: "見出し案" });
    w.boss("仕事B：お問い合わせの文を直して");
    w.reply(w.lead.id, `[[新規]]\n${Q("敬語にしますか？")}`);
    const qb = w.run.asks!.find((a) => a.text === "敬語にしますか？")!;
    w.send({ t: "job_cancel", job: jobA, at: w.tick() });
    expect(w.run.asks?.some((a) => a.job === jobA) ?? false).toBe(false);
    expect(w.run.approval).toBeNull();
    expect(w.run.askPause).toBe(true);
    expect(w.run.asks!.find((a) => a.id === qb.id)?.state).toBe("held");
    w.boss("ところで進み具合は？");
    expect(w.run.askPause).toBeUndefined();
    expect(shownAsk(w.run)?.id).toBe(qb.id);
  });

  it("開き直したあと、止めた仕事の質問への答えはどの AI にも渡さず止めた指示に残す", () => {
    const w = world();
    askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const id = shownAsk(w.run)!.id;
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    expect(answerFate(w.run, { askId: id })?.kind).toBe("gone");
    const n = w.sends(w.lead.id).length;
    w.boss("5つで", id);
    expect(w.sends(w.lead.id)).toHaveLength(n);
    expect(w.run.pausedRequests?.at(-1)).toMatchObject({ text: "5つで" });
  });

  it("開き直したあと、止めた仕事の確認に書いた直しの文は消さず、止めた指示に残す。OK だけなら残さない", () => {
    for (const comment of ["3行に収めて", ""]) {
      const w = world();
      const job = askWhileWaiting(w, OK("この案で進めます"));
      w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
      const shown = shownAsk(w.run)!, before = w.effects.length;
      expect(shown).toMatchObject({ kind: "approval", job });
      w.send({ t: "approve", approvalId: shown.id, ok: !comment, comment, at: w.tick() });
      // どの AI にも渡さない
      expect(w.effects).toHaveLength(before);
      expect(w.run.approval).toBeNull();
      expect(w.run.pausedRequests ?? []).toEqual(comment ? [expect.objectContaining({ text: comment, job })] : []);
      expect(w.logged(comment ? "書いた文は、入力欄の上の「止めた指示」に残しました" : "この返事はどの AI にも渡していません")).toBe(true);
    }
  });

  it("番号を付けずに次の指示を話したら、止まった仕事の確認は「確認」として閉じる", () => {
    const w = world();
    askWhileWaiting(w, OK("この案で進めます"));
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    w.boss("その案で進めて");
    expect(w.sent(w.lead.id).at(-1)).toContain("その案で進めて");
    expect(w.run.approval).toBeNull();
    expect(w.logged("確認「この案で進めます」は、仕事が止まっていたため閉じました")).toBe(true);
    expect(w.logged("の質問は")).toBe(false);
  });

  it("本人の答えだけを待っていた仕事は、何度開き直しても、答えと OK がその仕事の続きになる", () => {
    for (const text of [Q("見出しは3つと5つのどちらに？"), OK("見出し案")]) {
      const w = world();
      w.reply(w.lead.id, text);
      for (let i = 0; i < 3; i++) w.setRun(reconcileRun(JSON.parse(JSON.stringify(w.run)), w.office, { afterRestart: true, locale: "ja" }));
      const shown = shownAsk(w.run)!, n = w.sends(w.lead.id).length;
      expect(w.run.jobs).toHaveLength(1);
      expect(w.run.staff[w.lead.id].status).toBe("waiting");
      if (shown.kind === "question") w.boss("5つで", shown.id);
      else w.send({ t: "approve", approvalId: shown.id, ok: true, comment: "", at: w.tick() });
      expect(w.sends(w.lead.id)).toHaveLength(n + 1);
      expect(w.sent(w.lead.id).at(-1)).toContain(shown.kind === "question" ? "5つで" : "は OK です");
      expect(w.run.pausedRequests ?? []).toEqual([]);
      // 終わったら、開いたままの仕事を残さない
      w.reply(w.lead.id, "できました。[[完了]]");
      expect(w.run.jobs ?? []).toEqual([]);
      expect(w.run.busy).toBe(false);
    }
  });

  it("開き直したとき、答えだけを待つ仕事は残し、担当が動いていたほかの仕事は止めた仕事にする", () => {
    const w = world();
    w.reply(w.lead.id, Q("見出しは3つと5つのどちらに？"));
    const asked = shownAsk(w.run)!;
    w.boss("仕事B：お問い合わせの文を直して");
    w.reply(w.lead.id, `[[新規]]\n${ask(agentAddress(w.b), "お問い合わせの文を直して")}`);
    expect(w.run.awaiting).toEqual([w.b.id]);
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    expect(w.run.jobs?.find((j) => j.id === asked.job)?.state).toBeUndefined();
    expect(w.run.jobs?.find((j) => j.id !== asked.job)).toMatchObject({ state: "stopped", uncertain: true });
    expect(answerFate(w.run, { askId: asked.id })?.kind).toBe("answer");
  });

  it("本人が止めた仕事の質問は、開き直しても答えを渡さない（毒味の対）", () => {
    const w = world();
    w.reply(w.lead.id, Q("見出しは3つと5つのどちらに？"));
    const id = shownAsk(w.run)!.id;
    w.send({ t: "stop", at: w.tick() });
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    expect(answerFate(w.run, { askId: id })?.kind).not.toBe("answer");
  });

  it("答えを渡している途中で開き直したら「届いたか分からない」として残し、送り直さない", () => {
    const w = world();
    askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const id = shownAsk(w.run)!.id;
    w.boss("5つで", id);
    // 保存された形から読み直しても同じ（渡している途中は、読み直した時点で分からない）
    expect(readAsks(JSON.parse(JSON.stringify(w.run.asks)))?.find((a) => a.id === id)?.state).toBe("unknown");
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    expect(w.run.asks?.find((a) => a.id === id)).toMatchObject({ state: "unknown", answer: "【利用者から】\n5つで" });
    expect(w.logged("届いたか分からないため、自動では送り直しません")).toBe(true);
    const n = w.sends(w.lead.id).length;
    w.send({ t: "sync", at: w.tick() });
    w.boss("ほかの話");
    expect(w.sends(w.lead.id).slice(n).some((e) => e.answers?.includes(id))).toBe(false);
  });

  it("取りまとめ役の番が失敗したら、渡した答えは「届いたか分からない」。ほかの仕事は続く", () => {
    const w = world();
    askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const id = shownAsk(w.run)!.id;
    w.boss("5つで", id);
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "result", subtype: "error_during_execution", usage: { input_tokens: 1, output_tokens: 1 } }, at: w.tick() });
    expect(w.run.asks?.find((a) => a.id === id)?.state).toBe("unknown");
    expect(w.run.awaiting).toContain(w.a.id);
  });

  it("送る前の保存ができなかった答えは送らず、「届いたか分からない」として残す（自動では送り直さない）", () => {
    const w = world();
    askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const id = shownAsk(w.run)!.id;
    w.boss("5つで", id);
    w.send({ t: "send_withdrawn", staffId: w.lead.id, asks: [id], reason: "unsaved", at: w.tick() });
    expect(w.run.asks?.find((a) => a.id === id)?.state).toBe("unknown");
    expect(w.run.leadTurn).toBeUndefined();
    expect(w.run.holdDelivery).toBe(true);
    expect(w.logged("会話の記録を保存できませんでした")).toBe(true);
    const n = w.sends(w.lead.id).length;
    w.reply(w.a.id, "案です");
    expect(w.sends(w.lead.id).slice(n).some((e) => e.answers?.includes(id))).toBe(false);
  });

  it("予算で止めたら、まだ渡していない答えは自動で渡さず止めた指示に残す", () => {
    const w = world();
    w.reply(w.lead.id, `${Q("色は？")}\n${Q("大きさは？")}`);
    const [q1] = w.run.asks!;
    w.boss("青", q1.id);
    w.setRun({ ...w.run, usage: { ...w.run.usage, tokenBudget: 10 } });
    w.send({ t: "stop", at: w.tick(), budget: true });
    expect(w.run.asks?.some((a) => a.id === q1.id) ?? false).toBe(false);
    expect(w.run.pausedRequests?.at(-1)).toMatchObject({ text: "青" });
  });
});

describe("完全自動", () => {
  it("確認・質問に利用者の代わりに答えて渡す。送る前に自動が切られたら利用者の判断待ちに戻す", () => {
    const w = world(true, "full");
    w.reply(w.lead.id, Q("色は？"));
    const s = w.sends(w.lead.id).at(-1)!;
    const id = s.auto?.ids[0];
    expect(id).toBeDefined();
    expect(s.answers).toEqual([id]);
    expect(w.run.log.find((m) => m.id === id)).toMatchObject({ kind: "question", answered: true });
    w.office.autoLevel = "ask";
    w.send({ t: "send_withdrawn", staffId: w.lead.id, asks: [id!], reason: "auto", at: w.tick() });
    expect(shownAsk(w.run)?.id).toBe(id);
    expect(w.run.asks!.find((a) => a.id === id)?.answer).toBeUndefined();
    expect(w.run.log.find((m) => m.id === id)?.answered).toBe(false);
  });

  it("どの仕事かを確かめる質問には、完全自動でも答えない", () => {
    const w = world(true, "full");
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案"));
    w.boss("仕事B：文を直して");
    w.reply(w.lead.id, ask(agentAddress(w.b), "文を直して") + "\n[[新規]]");
    w.boss("それ直して");
    w.reply(w.lead.id, "どちらのことか分かりません。");
    const triage = w.run.asks?.find((a) => a.route === "triage");
    expect(triage?.state).toBe("shown");
    expect(triage?.choices?.length).toBeGreaterThan(1);
  });
});

describe("どの仕事かを確かめる質問", () => {
  it("答えは、出したときの候補（並びと版）のまま振り分けの番へ渡す", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案"));
    w.boss("仕事B：文を直して");
    w.reply(w.lead.id, ask(agentAddress(w.b), "文を直して") + "\n[[新規]]");
    w.boss("それ直して");
    w.reply(w.lead.id, "どちらのことか分かりません。");
    const triage = shownAsk(w.run)!;
    expect(triage.route).toBe("triage");
    const choices = triage.choices!.map((c) => c.job);
    w.boss("1つめ", triage.id);
    const s = w.sends(w.lead.id).at(-1)!;
    expect(s.answers).toEqual([triage.id]);
    expect(w.run.leadTurn?.choices).toEqual(choices);
  });
});

describe("前の版の記録の引き継ぎ", () => {
  it("番号の無い会話の開いた質問は、提示中の質問として引き継ぎ、番号の無い答えを受け付ける", () => {
    const w = world(false);
    const lead = w.lead.id;
    w.setRun({ ...w.run, staff: { ...w.run.staff, [lead]: { ...w.run.staff[lead], status: "waiting" } },
      log: [...w.run.log, { id: "q-old", kind: "question", staffId: lead, text: "色は？", at: 5, answered: false }] });
    const n = w.sends(lead).length;
    w.boss("青");
    expect(w.sends(lead)).toHaveLength(n + 1);
    expect(w.sends(lead).at(-1)!.answers).toEqual(["q-old"]);
  });

  it("番号の付いた会話：仕事を決めて聞いた質問だけ結び付け、ほかは宛先の決まらない記録にする。後送り・自動の答えも移す", () => {
    const w = world();
    const lead = w.lead.id, job = w.run.jobId ?? "job-a";
    w.setRun({ ...w.run, jobId: job, questionJob: job, questionId: "q-1", autoAnswering: "q-auto",
      deferredAsks: [{ job, staff: [w.a.id], kind: "approval", text: "見出し案", at: 6 }],
      approval: { id: "a-old", staffId: lead, title: "古い確認", body: "", file: null, at: 4 },
      log: [...w.run.log,
        { id: "q-1", kind: "question", staffId: lead, text: "色は？", at: 5, answered: false },
        { id: "q-2", kind: "question", staffId: lead, text: "どれ？", at: 6, answered: false },
        { id: "q-auto", kind: "question", staffId: lead, text: "形は？", at: 7, answered: true }] });
    w.send({ t: "sync", at: w.tick() });
    const asks = w.run.asks!;
    expect(asks.find((a) => a.id === "q-1")).toMatchObject({ job, state: "shown" });
    expect(asks.find((a) => a.id === "q-2")?.state).toBe("unassigned");
    expect(asks.find((a) => a.id === "a-old")?.state).toBe("unassigned");
    expect(asks.find((a) => a.id === "q-auto")?.state).toBe("unknown");
    expect(asks.find((a) => a.text === "見出し案")).toMatchObject({ kind: "approval", job });
    expect(w.run.questionJob).toBeUndefined();
    expect(w.run.deferredAsks).toBeUndefined();
    expect(w.run.autoAnswering).toBeUndefined();
    // もう一度読んでも増やさない
    const again = step(w.run, w.office, { t: "sync", at: w.tick() }, "ja").run;
    expect(again.asks?.length).toBe(w.run.asks?.length);
  });
});

describe("画面の写し", () => {
  it("提示中の質問の行が記録の上限で押し出されても、同じ番号で補う", () => {
    const w = world();
    w.reply(w.lead.id, Q("色は？"));
    const id = shownAsk(w.run)!.id;
    w.setRun({ ...w.run, log: w.run.log.filter((m) => m.id !== id) });
    w.send({ t: "sync", at: w.tick() });
    expect(w.run.log.find((m) => m.id === id)).toMatchObject({ kind: "question", answered: false });
  });
});

describe("取り消した仕事の質問を放っておいても、ほかの仕事を止め続けない", () => {
  it("番号を付けずに次の指示を話したら、止まった仕事の質問を閉じて、ほかの仕事の質問を出す", () => {
    const w = world();
    const jobA = askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const qa = shownAsk(w.run)!;
    w.boss("仕事B：お問い合わせの文を直して");
    w.reply(w.lead.id, `[[新規]]\n${Q("敬語にしますか？")}`);
    const qb = w.run.asks!.find((a) => a.text === "敬語にしますか？")!;
    w.send({ t: "job_cancel", job: jobA, at: w.tick() });
    expect(shownAsk(w.run)?.id).toBe(qa.id);
    w.boss("ところで進み具合は？");
    // 閉じた質問は、本文と宛先（仕事の番号）を記録に残す（あとで見せられる）
    expect(w.run.asks?.find((a) => a.id === qa.id)).toMatchObject({ state: "closed", job: jobA, text: "見出しは3つと5つのどちらに？" });
    expect(w.run.log.find((m) => m.id === qa.id)?.answered).toBe(true);
    expect(w.run.log.some((m) => m.kind === "system" && m.text.includes("見出しは3つと5つのどちらに？") && m.text.includes("閉じました"))).toBe(true);
    expect(shownAsk(w.run)?.id).toBe(qb.id);
    // 閉じた質問の番号で後から答えが届いても、どの AI にも渡さず、元の仕事の番号を付けて止めた指示に残す
    const n = w.sends(w.lead.id).length;
    w.boss("5つで", qa.id);
    expect(w.sends(w.lead.id)).toHaveLength(n);
    expect(w.run.pausedRequests?.at(-1)).toMatchObject({ text: "5つで", job: jobA });
    // 開き直し（保存から読み直し）でも、閉じた記録は前の版の質問として出し直さない
    const again = reconcileRun(JSON.parse(JSON.stringify(w.run)), w.office, { locale: "ja" });
    expect(again.asks?.find((a) => a.id === qa.id)?.state).toBe("closed");
    expect(shownAsk(again)?.id).toBe(qb.id);
  });
});

describe("Codex の確認（d9ce57ef）で見つかった経路", () => {
  const bump = (run: OfficeRun, job: string): OfficeRun => job === run.jobId
    ? { ...run, jobRev: (run.jobRev ?? 0) + 1 }
    : { ...run, jobs: run.jobs?.map((j) => (j.id === job ? { ...j, rev: (j.rev ?? 0) + 1 } : j)) };

  it("答えを渡す前に宛先の仕事の版が進んだら、新しい版へ渡さず、元の仕事の番号を付けて止めた指示に残す", () => {
    const w = world();
    const jobA = askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const qa = shownAsk(w.run)!;
    // 取りまとめ役の番の途中に答える（答えはすぐには渡らない）
    w.setRun({ ...w.run, staff: { ...w.run.staff, [w.lead.id]: { ...w.run.staff[w.lead.id], status: "working" } } });
    w.boss("5つで", qa.id);
    expect(w.run.asks?.find((a) => a.id === qa.id)?.state).toBe("answered");
    // 付け替え・取り消しで仕事 A の版が進んだ
    w.setRun(bump(w.run, jobA));
    const n = w.sent(w.lead.id).length;
    w.reply(w.a.id, "案を5つ出しました");
    w.reply(w.lead.id, "受け取りました。");
    expect(w.sent(w.lead.id).slice(n).join("\n")).not.toContain("5つで");
    expect(w.run.asks?.some((a) => a.id === qa.id) ?? false).toBe(false);
    expect(w.run.pausedRequests?.at(-1)).toMatchObject({ text: "5つで", job: jobA });
  });

  it("依頼と同じ返事の確認・質問も、記録から落とさずその仕事の確認・質問として積む（確認を先に出す）", () => {
    const w = world();
    w.reply(w.lead.id, `${ask(agentAddress(w.a), "見出し案を3つ")}\n${OK("見出しの方針")}\n${Q("何案ほしいですか？")}`);
    expect(w.sent(w.a.id).at(-1)).toContain("見出し案を3つ");
    const job = w.run.jobId;
    expect(w.run.asks?.map((a) => [a.kind, a.text, a.job, a.state])).toEqual([
      ["approval", "見出しの方針", job, "shown"],
      ["question", "何案ほしいですか？", job, "held"],
    ]);
    expect(w.run.approval?.title).toBe("見出しの方針");
  });

  it("確認だけが残っている仕事も候補に入れ、[[新規]] の別件の確認を同じ仕事の番号にしない（一覧にも出す）", () => {
    const w = world();
    w.reply(w.lead.id, OK("A の案"));
    const a = shownAsk(w.run)!;
    w.boss("別件B：フッターの住所を直して");
    expect(w.sent(w.lead.id).at(-1)).toContain("別件B");
    w.reply(w.lead.id, `[[新規]]\n${OK("B の案")}`);
    const b = w.run.asks!.find((x) => x.text === "B の案")!;
    const aJob = w.run.asks!.find((x) => x.id === a.id)!.job;
    expect(aJob).toBeDefined();
    expect(b.job).toBeDefined();
    expect(b.job).not.toBe(aJob);
    expect(jobViews(w.run, w.office).map((v) => v.id)).toEqual(expect.arrayContaining([aJob, b.job]));
  });

  it("長い確認の本文・質問・答えも、保存から読み直して切らない", () => {
    const long = "あ".repeat(20001);
    const asks = readAsks([
      { id: "a-1", staffId: "x", kind: "approval", route: "job", rev: 0, at: 1, state: "held", text: "題", body: long },
      { id: "q-1", staffId: "x", kind: "question", route: "job", rev: 0, at: 2, state: "answered", text: long, answer: long + long },
    ]);
    expect(asks?.find((a) => a.id === "a-1")?.body).toBe(long);
    expect(asks?.find((a) => a.id === "q-1")).toMatchObject({ text: long, answer: long + long });
  });
});

describe("Codex の確認（e26eb17d）で見つかった経路", () => {
  /** 仕事 A（a が作業中）と仕事 B（b が作業中・いまの仕事）。 */
  const twoJobs = () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    const jobA = w.run.jobId!;
    w.boss("仕事B：お問い合わせの文を直して");
    w.reply(w.lead.id, `${ask(agentAddress(w.b), "文を直して")}\n[[新規]]`);
    return { w, jobA, jobB: w.run.jobId! };
  };

  it("振り分けの答えで [[新規]] を選んだら、出したときの候補の並びと関係なく新しい仕事の番号にする（いまの仕事に混ぜない）", () => {
    const { w, jobA, jobB } = twoJobs();
    w.boss("あれ、直して");
    w.reply(w.lead.id, Q("どれのことですか？"));
    const triage = shownAsk(w.run)!;
    expect(triage.route).toBe("triage");
    // 先に A の報告が届き、いまの仕事が A に替わる（候補の並びは出したときのまま）
    w.reply(w.a.id, "案を3つ出しました");
    w.reply(w.lead.id, "受け取りました。");
    w.boss("新しい仕事Cとして、ロゴを作って", triage.id);
    w.reply(w.lead.id, `[[新規]]\n${OK("C の確認")}`);
    const c = w.run.asks!.find((a) => a.text === "C の確認")!;
    expect(c.job).toBeDefined();
    expect([jobA, jobB]).not.toContain(c.job);
  });

  // 仕様：振り分けの番の質問と同じ返事の [[依頼]] は送らない（DESIGN.md）。[[新規]] で番号は決まるが、依頼は答えを読んでから
  it("[[新規]] と質問と依頼を同じ返事に書いたら、質問は新しい仕事のものにし、依頼は送らずに答えの番で送っていないと伝える", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    const jobA = w.run.jobId;
    w.boss("仕事B：お問い合わせの文を直して");
    const before = w.sent(w.b.id).length;
    w.reply(w.lead.id, `[[新規]]\n${ask(agentAddress(w.b), "文を直して")}\n${Q("敬語にしますか？")}`);
    expect(w.sent(w.b.id)).toHaveLength(before);
    const q = w.run.asks!.find((a) => a.text === "敬語にしますか？")!;
    expect(q).toMatchObject({ route: "job", job: w.run.jobId });
    expect(q.job).not.toBe(jobA);
    w.boss("敬語で", q.id);
    expect(w.sent(w.lead.id).at(-1)).toContain("敬語で");
    expect(w.sent(w.lead.id).at(-1)).toContain("さきほどの質問と同じ返事");
  });

  // 仕様：候補が1件でも、合図の無い質問は振り分けの質問のまま（選ぶ番をもう一度出す）。合図も質問も無い返事だけ、その1件に決める
  it("確認だけが残る仕事への続きで、合図の無い質問は振り分けの質問のまま。合図も質問も無い確認はその仕事のものにする", () => {
    const w = world();
    w.reply(w.lead.id, OK("A の案"));
    const job = w.run.jobId;
    w.boss("A の続きです");
    w.reply(w.lead.id, Q("A の色は？"));
    expect(w.run.asks!.find((a) => a.text === "A の色は？")).toMatchObject({ route: "triage" });
    const w2 = world();
    w2.reply(w2.lead.id, OK("A の案"));
    const job2 = w2.run.jobId;
    w2.boss("A の続きです");
    w2.reply(w2.lead.id, OK("A の色を青に"));
    expect(w2.run.asks!.find((a) => a.text === "A の色を青に")).toMatchObject({ route: "job", job: job2 });
    expect(job).toBeDefined();
  });

  it("振り分けの質問と同じ返事の依頼を送っていない知らせは、ほかの仕事の報告の番ではなく、その答えの番に添える", () => {
    const { w } = twoJobs();
    w.boss("あれ、直して");
    w.reply(w.lead.id, `${ask(agentAddress(w.a), "直して")}\n${Q("どれのことですか？")}`);
    const triage = shownAsk(w.run)!;
    w.reply(w.a.id, "案を3つ出しました");
    expect(w.sent(w.lead.id).at(-1)).toContain("案を3つ出しました");
    expect(w.sent(w.lead.id).at(-1)).not.toContain("さきほどの質問と同じ返事");
    // 会話共通の「送っていない依頼」の知らせ（依頼の本文と頼み直しの案内）も、別の仕事の報告の番に混ぜない
    expect(w.sent(w.lead.id).at(-1)).not.toContain("誰にも送っていません");
    w.reply(w.lead.id, "受け取りました。");
    w.boss("見出しの方", triage.id);
    expect(w.sent(w.lead.id).at(-1)).toContain("見出しの方");
    expect(w.sent(w.lead.id).at(-1)).toContain("さきほどの質問と同じ返事");
    // 本文は利用者の答えのまま（利用者の発言として扱う判定を変えない）。知らせは前に添える
    const last = w.sends(w.lead.id).at(-1)!;
    expect(last.text).toContain("見出しの方");
    expect(last.text).not.toContain("さきほどの質問と同じ返事");
    expect(fromUser(last, false)).toBe(true);
    expect(last.before).toContain("さきほどの質問と同じ返事");
  });

  // Codex の確認（b3d97ad5）：道具の前後に同じ依頼を書いても、会話共通の知らせに残さず質問に結び付ける。利用者の記録にも残す
  it("振り分けの質問の番に道具の前後で書いた依頼は、別の仕事の報告の番に混ぜず、送っていないことを利用者の記録に残す", () => {
    const { w } = twoJobs();
    w.boss("あれ、直して");
    const at = () => w.tick();
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "assistant_text", text: ask(agentAddress(w.b), "直して") }, at: at() });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "tool_use", tool_use_id: "t9", tool_name: "Read", tool_input: { file_path: "README.md" } }, at: at() });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "tool_result", tool_use_id: "t9", content: "中身", is_error: false }, at: at() });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "assistant_text", text: `${ask(agentAddress(w.b), "直して")}\n${Q("どれのことですか？")}` }, at: at() });
    w.send({ t: "agent", staffId: w.lead.id, ev: END, at: at() });
    const triage = shownAsk(w.run)!;
    expect(triage.route).toBe("triage");
    expect(w.run.unsentNote).toBeUndefined();
    expect(w.logged("確かめる間は送っていません")).toBe(true);
    w.reply(w.a.id, "案を3つ出しました");
    expect(w.sent(w.lead.id).at(-1)).toContain("案を3つ出しました");
    expect(w.sent(w.lead.id).at(-1)).not.toContain("誰にも送っていません");
    w.reply(w.lead.id, "受け取りました。");
    w.boss("見出しの方", triage.id);
    expect(w.sent(w.lead.id).at(-1)).toContain("さきほどの質問と同じ返事");
  });

  // Codex の確認（a0ecb7b4）
  for (const cancel of [false, true]) {
    it(cancel ? "振り分けの答えを渡している途中に候補の仕事が取り消されたら、書き込む直前の照合で渡さない"
      : "振り分けの答えを渡している途中で候補が変わらなければ、書き込んでよい（毒味の対）", () => {
      const { w, jobB } = twoJobs();
      w.boss("あれ、直して");
      w.reply(w.lead.id, Q("どれのことですか？"));
      const triage = shownAsk(w.run)!;
      w.boss("B の方", triage.id);
      const sending = w.run.asks!.find((a) => a.id === triage.id)!;
      expect(sending.state).toBe("sending");
      if (cancel) w.send({ t: "job_cancel", job: jobB, at: w.tick() });
      expect(sendingLive(w.run, w.run.asks?.find((a) => a.id === triage.id) ?? sending)).toBe(!cancel);
    });
  }

  it("アプリが補った振り分けの質問の番の依頼は、送っていないことを記録に残し、知らせは別の仕事の報告でなく答えの番に添える", () => {
    const { w } = twoJobs();
    w.boss("あれ、直して");
    w.reply(w.lead.id, ask(agentAddress(w.b), "直して"));
    const triage = shownAsk(w.run)!;
    expect(triage.route).toBe("triage");
    expect(w.logged("確かめる間は送っていません")).toBe(true);
    w.reply(w.a.id, "案を3つ出しました");
    expect(w.sent(w.lead.id).at(-1)).toContain("案を3つ出しました");
    expect(w.sent(w.lead.id).at(-1)).not.toContain("どの仕事への指示か分からなかった");
    w.reply(w.lead.id, "受け取りました。");
    w.boss("見出しの方", triage.id);
    expect(w.sent(w.lead.id).at(-1)).toContain("どの仕事への指示か分からなかった");
  });

  for (const how of ["bad", "cancel"] as const) {
    it(how === "bad" ? "選べない番号を選んだ返事の依頼は、送っていないことを記録に残す" : "取り消しを選んだ返事の依頼は、送っていないことを記録に残す", () => {
      const { w } = twoJobs();
      w.boss("あれ、直して");
      const signal = how === "bad" ? "[[対象:99]]" : "[[取消:1]]";
      w.reply(w.lead.id, `${signal}\n${ask(agentAddress(w.b), "直して")}\n${Q("確認してよいですか？")}`);
      expect(w.logged("への依頼は、送っていません")).toBe(true);
      // 次に別の仕事の報告を渡す番には、送っていない事実だけを添え、依頼の本文や頼み直しの案内は付けない（報告の仕事に書き直させない）
      w.reply(w.a.id, "案を3つ出しました");
      const next = w.sent(w.lead.id).at(-1)!;
      expect(next).toContain("案を3つ出しました");
      expect(next).toContain("書き直さないでください");
      expect(next).not.toContain("まだ頼むなら");
      expect(next).not.toContain("頼み直す");
      expect(next).not.toContain("「直して」");
    });
  }

  // Codex の確認（49457b78）：選べない番号を合図なしと読むと、候補が1件の番ではその仕事の依頼として送ってしまう
  for (const signal of ["[[対象:0]]", "[[取消:0]]", "[[対象:100]]", "[[対象:1]]"]) {
    const bad = signal !== "[[対象:1]]";
    it(bad ? `候補が1件の番でも、選べない番号（${signal}）の返事の依頼は送らない` : "候補が1件の番で選べる番号なら、その仕事の依頼として送る（毒味の対）", () => {
      const w = world();
      w.reply(w.lead.id, OK("A の案"));
      w.boss("A の続きです");
      expect(w.run.leadTurn?.choices).toHaveLength(1);
      const before = w.sent(w.b.id).length;
      w.reply(w.lead.id, `${signal}\n${ask(agentAddress(w.b), "直して")}`);
      expect(w.sent(w.b.id)).toHaveLength(bad ? before : before + 1);
      expect(w.logged("への依頼は、送っていません")).toBe(bad);
    });
  }

  // Codex の確認（49457b78）：知らせを添えた番が送れなかったら、その知らせを失わない
  for (const failed of [true, false]) {
    it(failed ? "送っていない依頼の知らせを添えた番が送れなかったら、次の番にもう一度添える"
      : "知らせを添えた番が返事を終えたら、次の番には添えない（毒味の対）", () => {
      const { w } = twoJobs();
      w.boss("あれ、直して");
      w.reply(w.lead.id, `[[対象:99]]\n${ask(agentAddress(w.b), "直して")}`);
      w.reply(w.a.id, "案を3つ出しました");
      expect(w.sent(w.lead.id).at(-1)).toContain("書き直さないでください");
      if (failed) w.send({ t: "start_failed", staffId: w.lead.id, message: "CLI_PROFILE_PAID", at: w.tick() });
      else w.reply(w.lead.id, "受け取りました。");
      expect(w.run.leadTurn).toBeUndefined();
      const n = w.sends(w.lead.id).length;
      w.boss("仕事C：ロゴを作って");
      expect(w.sends(w.lead.id)).toHaveLength(n + 1);
      expect(w.sent(w.lead.id).at(-1)!.includes("書き直さないでください")).toBe(failed);
    });
  }

  // Codex の確認（c3257ec8）：受け付けを切った会話（仕事・報告を預からない）でも、返事を終えなかった番の知らせは戻す
  for (const how of ["failed", "stop", "restart", "done"] as const) {
    it(how === "done" ? "受け付けを切った会話でも、返事を終えた番の知らせは次の番に添えない（毒味の対）"
      : `受け付けを切った会話で、知らせを添えた番が返事を終えずに外れたら（${how}）、次の番にもう一度添える`, () => {
      const w = world();
      w.reply(w.lead.id, OK("A の案"));
      w.boss("A の続きです");
      w.reply(w.lead.id, `[[対象:100]]\n${ask(agentAddress(w.b), "直して")}`);
      const off = (text: string) => w.send({ t: "boss", text, at: w.tick(), parallel: false });
      off("次の指示です");
      expect(w.sent(w.lead.id).at(-1)).toContain("書き直さないでください");
      if (how === "failed") w.send({ t: "start_failed", staffId: w.lead.id, message: "CLI_PROFILE_PAID", at: w.tick() });
      else if (how === "stop") w.send({ t: "stop", at: w.tick() });
      else if (how === "restart") w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
      else w.reply(w.lead.id, "わかりました。");
      const n = w.sends(w.lead.id).length;
      off("さらに次の指示です");
      expect(w.sends(w.lead.id)).toHaveLength(n + 1);
      expect(w.sent(w.lead.id).at(-1)!.includes("書き直さないでください")).toBe(how !== "done");
    });
  }

  // Codex の確認（fd8aeb43）
  /** 受け付けを切った会話で、送っていない依頼の知らせを添えた番を送ったところ（取りまとめ役は返事の途中） */
  const noteInFlight = () => {
    const w = world();
    w.reply(w.lead.id, OK("A の案"));
    w.boss("A の続きです");
    w.reply(w.lead.id, `[[対象:100]]\n${ask(agentAddress(w.b), "直して")}`);
    const off = (text: string) => w.send({ t: "boss", text, at: w.tick(), parallel: false });
    off("次の指示です");
    expect(w.sent(w.lead.id).at(-1)).toContain("書き直さないでください");
    expect(w.run.leadTurn?.jobNote).toBeDefined();
    return { w, off };
  };

  it("許可を断って止まった取りまとめ役の番に添えた知らせは、次の番にもう一度添える", () => {
    const { w, off } = noteInFlight();
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "permission_request", request_id: "r", tool_name: "Bash", input: { command: "rm -rf old" } }, at: w.tick() });
    w.send({ t: "permission", askId: w.run.permissions[0].id, allow: false, at: w.tick() });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "result", subtype: "interrupted" }, at: w.tick() });
    off("さらに次の指示です");
    expect(w.sent(w.lead.id).at(-1)).toContain("書き直さないでください");
  });

  for (const finished of [true, false]) {
    it(finished ? "返事を終えた番で予算に達して止めたら、その番に添えた知らせは戻さない"
      : "返事の途中で予算で止めたら、その番に添えた知らせは戻す（毒味の対）", () => {
      const { w } = noteInFlight();
      // 予算は決まった値だけ。上限の手前まで使ったことにして、この番の返事（7）で上限に届くようにする
      w.setRun({ ...w.run, usage: { ...w.run.usage, tokenBudget: 10000, inputTokens: 9995, outputTokens: 0 } });
      if (finished) w.reply(w.lead.id, "わかりました。");
      else w.send({ t: "stop", at: w.tick(), budget: true });
      expect(w.run.usage.budgetStopped).toBe(true);
      expect(!!w.run.jobNote?.includes("書き直さないでください")).toBe(!finished);
    });
  }

  // Codex の確認（388615d9）：裏の処理を始めた返事の途中の結果で予算に達しても、番は終わっていない
  const background = (w: W) => w.send({ t: "agent", staffId: w.lead.id, at: w.tick(),
    ev: { kind: "provider_tasks", tasks: [{ id: "bg-1", run: null, command: false, ambient: false }] } });
  const nearBudget = (w: W) => w.setRun({ ...w.run, usage: { ...w.run.usage, tokenBudget: 10000, inputTokens: 9995, outputTokens: 0 } });

  it("裏の処理が続く途中の結果で予算に達したら、その番に添えた知らせは戻す", () => {
    const { w } = noteInFlight();
    background(w);
    nearBudget(w);
    w.reply(w.lead.id, "裏で調べています。");
    expect(w.run.usage.budgetStopped).toBe(true);
    expect(w.run.jobNote).toContain("書き直さないでください");
  });

  for (const how of ["background", "denied"] as const) {
    it(how === "background" ? "裏の処理が続く途中の結果で予算に達したら、渡していた答えは「届いたか分からない」にする"
      : "許可を断って止まった番で渡していた答えは、渡し終えたことにせず「届いたか分からない」にする", () => {
      const w = world();
      w.reply(w.lead.id, Q("色は？"));
      const q = shownAsk(w.run)!;
      w.boss("青", q.id);
      expect(w.run.asks?.find((a) => a.id === q.id)?.state).toBe("sending");
      if (how === "background") {
        background(w);
        nearBudget(w);
        w.reply(w.lead.id, "裏で調べています。");
        expect(w.run.usage.budgetStopped).toBe(true);
      } else {
        w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "permission_request", request_id: "r", tool_name: "Bash", input: { command: "rm -rf old" } }, at: w.tick() });
        w.send({ t: "permission", askId: w.run.permissions[0].id, allow: false, at: w.tick() });
        w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "result", subtype: "interrupted" }, at: w.tick() });
      }
      const kept = w.run.asks?.find((a) => a.id === q.id);
      expect(kept?.state).toBe("unknown");
      expect(kept?.answer).toContain("青");
    });
  }

  // Codex の確認（daa950eb）：許可を断って止まった取りまとめ役の番の片づけ
  const refuse = (w: W, partial?: string) => {
    if (partial) w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "assistant_text", text: partial }, at: w.tick() });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "permission_request", request_id: "r", tool_name: "Bash", input: { command: "rm -rf old" } }, at: w.tick() });
    w.send({ t: "permission", askId: w.run.permissions[0].id, allow: false, at: w.tick() });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "result", subtype: "interrupted" }, at: w.tick() });
  };

  for (const parallel of [true, false]) {
    it(`答えを渡す番で許可を断って止まったら、その間にそろった担当の報告は同じ更新で渡す（受け付け${parallel ? "あり" : "なし"}）`, () => {
      const w = world(parallel);
      askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
      const q = shownAsk(w.run)!;
      w.boss("5つで", q.id);
      w.reply(w.a.id, "案を5つ出しました");
      expect(w.sent(w.lead.id).at(-1)).not.toContain("案を5つ出しました");
      refuse(w);
      expect(w.run.asks?.find((a) => a.id === q.id)?.state).toBe("unknown");
      expect(w.sent(w.lead.id).at(-1)).toContain("案を5つ出しました");
      expect(w.run.log.filter((m) => m.kind === "system" && m.text.includes("届いたか分から")).length).toBeLessThanOrEqual(1);
    });
  }

  it("答えと一緒に渡した報告は、許可を断って止まったら受け取ったか分からない報告として預かり、次の発言で見せ直す", () => {
    const w = world();
    askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const q = shownAsk(w.run)!;
    w.reply(w.a.id, "案を5つ出しました");
    w.boss("5つで", q.id);
    expect(w.sent(w.lead.id).at(-1)).toContain("案を5つ出しました");
    refuse(w);
    expect(w.run.reports.some((r) => r.text.includes("案を5つ出しました") && r.uncertain)).toBe(true);
    expect(w.run.holdDelivery).toBe(true);
    w.boss("どうなりましたか");
    expect(w.sent(w.lead.id).at(-1)).toContain("案を5つ出しました");
  });

  it("許可を断って止まった振り分けの番では、途中の文の取り消しの合図を実行しない", () => {
    const { w } = twoJobs();
    w.boss("あれ、直して");
    expect(w.run.leadTurn?.choices?.length).toBe(2);
    const stops = w.effects.filter((x) => x.t === "stop").length;
    refuse(w, "[[取消:1]]");
    expect(w.run.jobs?.some((j) => j.state === "cancelled") ?? false).toBe(false);
    expect(w.effects.filter((x) => x.t === "stop").length).toBe(stops);
    expect(w.run.log.some((m) => m.kind === "lead" && m.text.includes("[[取消"))).toBe(false);
  });

  // Codex の確認（984aa146）
  it("受け取ったか分からない報告を預かっている間は直接の依頼を受けず、取りまとめ役への次の発言で見せ直す", () => {
    const w = world(false);
    askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const q = shownAsk(w.run)!;
    w.reply(w.a.id, "案を5つ出しました");
    w.boss("5つで", q.id);
    refuse(w);
    expect(canDirect(w.run, w.office, w.b.id)).toBe(false);
    const before = w.sent(w.b.id).length;
    w.send({ t: "direct", staffId: w.b.id, text: "お問い合わせの文を直して", at: w.tick() });
    expect(w.sent(w.b.id)).toHaveLength(before);
    expect(w.run.reports.some((r) => r.text.includes("案を5つ出しました") && r.uncertain)).toBe(true);
    w.boss("どうなりましたか");
    expect(w.sent(w.lead.id).at(-1)).toContain("案を5つ出しました");
  });

  it("預かっている報告が無ければ、直接の依頼を受ける（毒味の対）", () => {
    const w = world(false);
    w.reply(w.lead.id, "わかりました。");
    expect(canDirect(w.run, w.office, w.b.id)).toBe(true);
  });

  it("許可を断って止まった番の途中の文から、合図を外したあとに完了の形が残っても、完了にしない", () => {
    const w = world();
    refuse(w, "途中です\n[[完[[新規]]了]]");
    expect(w.effects.some((x) => x.t === "runner_done")).toBe(false);
    expect(w.run.log.some((m) => m.kind === "lead" && m.text.includes("[[完了]]"))).toBe(false);
  });

  // Codex の確認（05b9646d）
  /** 担当 a に直接頼み、a の報告を読んでいる取りまとめ役の許可を断ったところ（受け付けなし）。 */
  const directThenRefuse = () => {
    const w = world(false);
    w.reply(w.lead.id, "わかりました。");
    w.send({ t: "direct", staffId: w.a.id, text: "見出し案を3つ", at: w.tick() });
    w.reply(w.a.id, "案を3つ出しました");
    expect(w.sent(w.lead.id).at(-1)).toContain("案を3つ出しました");
    refuse(w);
    expect(w.run.reports.some((r) => r.text.includes("案を3つ出しました") && r.uncertain)).toBe(true);
    return w;
  };

  it("開き直して止めた仕事に残った報告は、直接の依頼を止め続けない（報告も消さない）", () => {
    const w = directThenRefuse();
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    w.boss("別件：フッターの文を直して");
    w.reply(w.lead.id, "直しました。");
    expect(canDirect(w.run, w.office, w.b.id)).toBe(true);
    const before = w.sent(w.b.id).length;
    w.send({ t: "direct", staffId: w.b.id, text: "お問い合わせの文を直して", at: w.tick() });
    expect(w.sent(w.b.id)).toHaveLength(before + 1);
    expect(w.run.reports.some((r) => r.text.includes("案を3つ出しました") && r.job)).toBe(true);
  });

  it("定期実行で頼んだ担当の起動が止まっても、止めて置いた仕事の報告と直接の依頼の控えは消さない", () => {
    const w = directThenRefuse();
    w.send({ t: "boss", text: "日次の点検", at: w.tick(), routine: { id: "routine.check", label: "日次点検", manual: false } });
    w.send({ t: "delegate", address: agentAddress(w.b), text: "点検して", at: w.tick() });
    w.reply(w.lead.id, "b に頼みました。");
    expect(w.run.awaiting).toEqual([w.b.id]);
    w.send({ t: "start_failed", staffId: w.b.id, message: "道具の設定を確かめてください", toolSettingsBlocked: true, at: w.tick() });
    expect(w.run.reports.some((r) => r.text.includes("案を3つ出しました") && r.job)).toBe(true);
    expect(w.run.reports.some((r) => r.text.includes("見出し案を3つ") && r.job)).toBe(true);
  });

  it("受け付けなしの会話でも、報告を渡している番が接続の失敗で止まったら、報告を預かって次の発言で見せ直す", () => {
    const w = world(false);
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    w.reply(w.a.id, "案を3つ出しました");
    expect(w.sent(w.lead.id).at(-1)).toContain("案を3つ出しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "Error: disconnected" }, at: w.tick() });
    expect(w.run.reports.some((r) => r.text.includes("案を3つ出しました") && r.uncertain)).toBe(true);
    expect(w.run.holdDelivery).toBe(true);
    w.boss("どうなりましたか");
    expect(w.sent(w.lead.id).at(-1)).toContain("案を3つ出しました");
  });

  it("受け付けなしの会話で、報告を渡していない番が止まったら、今までどおり閉じる（毒味の対）", () => {
    const w = world(false);
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "Error: disconnected" }, at: w.tick() });
    expect(w.run.holdDelivery).toBeFalsy();
    expect(w.run.reports).toEqual([]);
  });

  it("許可を断って止まった番の途中の文は、合図が入れ子でも、外しきるまで外す（完了にしない・書きかけの振り分けも残さない）", () => {
    const w = world();
    refuse(w, "途中です\n[[完[[完了]]了]]\n[[対象:1");
    expect(w.effects.some((x) => x.t === "runner_done")).toBe(false);
    expect(w.run.log.some((m) => m.kind === "lead" && (m.text.includes("[[完了]]") || m.text.includes("[[対象")))).toBe(false);
  });

  // Codex の確認（f5211bcc）
  it("止めた仕事の報告を残したまま別の担当に直接頼み、その起動が設定の確認で止まっても、止めた仕事の報告は残す", () => {
    const w = directThenRefuse();
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    w.boss("別件：フッターの文を直して");
    w.reply(w.lead.id, "直しました。");
    w.send({ t: "direct", staffId: w.b.id, text: "お問い合わせの文を直して", at: w.tick() });
    w.send({ t: "start_failed", staffId: w.b.id, message: "道具の設定を確かめてください", toolSettingsBlocked: true, at: w.tick() });
    expect(w.run.reports.some((r) => r.text.includes("案を3つ出しました") && r.job)).toBe(true);
    expect(w.run.reports.some((r) => r.text.includes("お問い合わせの文を直して"))).toBe(false);
  });

  it("直接の依頼の仕事が別の指示で止めて置かれたあとに起動が設定の確認で止まっても、依頼の原文を取りまとめ役へ送らない", () => {
    const w = world();
    w.reply(w.lead.id, "わかりました。");
    w.send({ t: "direct", staffId: w.a.id, text: "社外秘の見出し案を3つ", at: w.tick() });
    w.boss("別件：フッターの文を直して");
    w.reply(w.lead.id, "[[新規]]\nフッターを直しました。");
    expect(w.run.jobs?.some((j) => j.staff.includes(w.a.id))).toBe(true);
    const before = w.sends(w.lead.id).length;
    w.send({ t: "start_failed", staffId: w.a.id, message: "道具の設定を確かめてください", toolSettingsBlocked: true, at: w.tick() });
    w.send({ t: "sync", at: w.tick() });
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("社外秘の見出し案"))).toBe(false);
    expect(w.run.reports.some((r) => r.text.includes("社外秘の見出し案"))).toBe(false);
    expect(w.run.jobs?.some((j) => j.staff.includes(w.a.id)) ?? false).toBe(false);
  });

  /** 受け付けなし：a の報告を渡した番で b にも頼み、利用者の追加の指示を預かったまま、取りまとめ役の接続が切れ、b が止まったところ。 */
  const failWhileReading = () => {
    const w = world(false);
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    w.reply(w.a.id, "案を3つ出しました");
    w.send({ t: "delegate", address: agentAddress(w.b), text: "本文の下書き", at: w.tick() });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "Error: disconnected" }, at: w.tick() });
    w.send({ t: "stop_confirmed", staffId: w.b.id, at: w.tick() });
    expect(w.run.holdDelivery).toBe(true);
    return w;
  };

  it("受け取ったか分からない報告を預かっている間は、預かった指示だけを先に送らず、完了にもしない", () => {
    const w = world(false);
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    w.reply(w.a.id, "案を3つ出しました");
    w.boss("追加：5つにして");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "Error: disconnected" }, at: w.tick() });
    expect(w.run.holdDelivery).toBe(true);
    const before = w.sends(w.lead.id).length;
    w.send({ t: "sync", at: w.tick() });
    expect(w.sends(w.lead.id)).toHaveLength(before);
    // 預かったまま完了の合図が来ても（遅れて届いた返事など）、完了にしない
    w.setRun({ ...w.run, staff: { ...w.run.staff, [w.lead.id]: { ...w.run.staff[w.lead.id], status: "working" } } });
    w.reply(w.lead.id, "[[完了]]");
    expect(w.effects.some((x) => x.t === "runner_done")).toBe(false);
    w.boss("どうなりましたか");
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("5つにして");
    expect(last).toContain("案を3つ出しました");
  });

  it("受け付けなしの会話では、報告を預かるために仕事へ番号を付けない（番号の無い答えを質問の答えとして受け取る）", () => {
    const w = failWhileReading();
    expect(w.run.jobId).toBeUndefined();
    w.boss("どうなりましたか");
    w.reply(w.lead.id, Q("見出しは3つでよいですか？"));
    const q = shownAsk(w.run)!;
    w.boss("はい");
    expect(w.run.asks?.find((a) => a.id === q.id)?.state).toBe("sending");
  });

  it("番の失敗で止めた依頼は、あとで仕事に番号が付いたら同じ番号を持ち、続きから頼むときにその仕事へ戻る", () => {
    const w = failWhileReading();
    w.send({ t: "boss", text: "日次の点検", at: w.tick(), routine: { id: "routine.check", label: "日次点検", manual: false } });
    const parked = w.run.jobs?.find((j) => w.run.reports.some((r) => r.job === j.id && r.text.includes("案を3つ出しました")));
    expect(parked).toBeDefined();
    const row = lastDelegation(w.run, w.b.id)!;
    expect(row.delegation.job).toBe(parked!.id);
    expect(resumeHome(w.run, row)).toMatchObject({ id: parked!.id });
  });

  // Codex の確認（8e2429bd）
  it("起動が設定の確認で止まった直接の依頼の文を、次の仕事の題・完了の記録に使わない", () => {
    const w = world(false);
    w.reply(w.lead.id, "[[完了]]");
    w.send({ t: "direct", staffId: w.a.id, text: "社外秘の見出し案を3つ", at: w.tick() });
    w.send({ t: "start_failed", staffId: w.a.id, message: "道具の設定を確かめてください", toolSettingsBlocked: true, at: w.tick() });
    w.boss("フッターの文を直して");
    w.reply(w.lead.id, "[[完了]]");
    const done = w.effects.filter((x): x is Extract<OfficeEffect, { t: "runner_done" }> => x.t === "runner_done").at(-1)!;
    expect(done.title).toContain("フッター");
    expect(done.title).not.toContain("社外秘");
  });

  it("止めて置いた直接の依頼の起動が止まって仕事が無くなったら、取りまとめ役を待ちのままにしない", () => {
    const w = world();
    w.reply(w.lead.id, "わかりました。");
    w.send({ t: "direct", staffId: w.a.id, text: "見出し案を3つ", at: w.tick() });
    w.boss("別件：フッターの文を直して");
    w.reply(w.lead.id, "[[新規]]\nフッターを直しました。");
    w.send({ t: "start_failed", staffId: w.a.id, message: "道具の設定を確かめてください", toolSettingsBlocked: true, at: w.tick() });
    expect(w.run.staff[w.lead.id].status).not.toBe("waiting");
    expect(canDirect(w.run, w.office, w.b.id)).toBe(true);
  });

  it("完了した仕事で止めた依頼の記録は、次の仕事に持ち込まない（同じ担当に頼める・戻り先を新しい仕事にしない）", () => {
    const w = failWhileReading();
    w.boss("どうなりましたか");
    w.reply(w.lead.id, "[[完了]]");
    w.send({ t: "boss", text: "新しい仕事：ロゴを作って", at: w.tick(), parallel: true });
    expect(w.run.heldDispatch ?? []).toEqual([]);
    const before = w.sends(w.b.id).length;
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.b), text: "ロゴ案を作って", at: w.tick() });
    expect(w.sends(w.b.id).length).toBeGreaterThan(before);
  });

  it("受け付けありの会話でも、報告を預かっている間は sync で預かった指示だけを先に送らない", () => {
    const { w } = twoJobs();
    w.reply(w.b.id, "文を直しました");
    expect(w.sent(w.lead.id).at(-1)).toContain("文を直しました");
    w.boss("追加：敬語にして");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "Error: disconnected" }, at: w.tick() });
    expect(w.run.holdDelivery).toBe(true);
    const before = w.sends(w.lead.id).length;
    w.send({ t: "sync", at: w.tick() });
    expect(w.sends(w.lead.id)).toHaveLength(before);
  });

  it("前の仕事の報告を預かっていても、定期実行の新しい仕事の報告は渡し、前の報告は利用者が話しかけたあとに渡す", () => {
    const w = world(false);
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    w.reply(w.a.id, "案を3つ出しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "Error: disconnected" }, at: w.tick() });
    w.send({ t: "boss", text: "日次の点検", at: w.tick(), routine: { id: "routine.check", label: "日次点検", manual: false } });
    expect(w.run.holdDelivery).toBeFalsy();
    expect(w.run.jobs?.some((j) => j.held)).toBe(true);
    // 取りまとめ役は失敗のあと起動し直す（道具で頼めるのは、起動している番だけ）
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.b), text: "点検して", at: w.tick() });
    w.reply(w.lead.id, "b に頼みました。");
    w.reply(w.b.id, "点検しました");
    expect(w.sent(w.lead.id).at(-1)).toContain("点検しました");
    expect(w.sent(w.lead.id).at(-1)).not.toContain("案を3つ出しました");
    w.reply(w.lead.id, "点検を終えました。[[完了]]");
    expect(w.sent(w.lead.id).at(-1)).not.toContain("案を3つ出しました");
    w.boss("どうなりましたか");
    w.reply(w.lead.id, "確かめます。");
    expect(w.sent(w.lead.id).some((s) => s.includes("案を3つ出しました") && s.includes("再提示"))).toBe(true);
  });

  it("受け付けなしの会話で、見せ直した報告の番がもう一度失敗しても、仕事に番号を付けない", () => {
    const w = world(false);
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    w.reply(w.a.id, "案を3つ出しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "Error: disconnected" }, at: w.tick() });
    w.boss("どうなりましたか");
    expect(w.sent(w.lead.id).at(-1)).toContain("案を3つ出しました");
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.b), text: "本文の下書き", at: w.tick() });
    expect(w.sent(w.b.id)).toHaveLength(1);
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "Error: disconnected" }, at: w.tick() });
    w.send({ t: "stop_confirmed", staffId: w.b.id, at: w.tick() });
    expect(w.run.jobId).toBeUndefined();
    w.boss("もう一度お願いします");
    w.reply(w.lead.id, Q("見出しは3つでよいですか？"));
    const q = shownAsk(w.run)!;
    w.boss("はい");
    expect(w.run.asks?.find((a) => a.id === q.id)?.state).toBe("sending");
  });

  // 指示役の判断（cd7aeef0）：直接の依頼の文は、担当が受け取って報告するまで取りまとめ役へ渡さない
  it("直接の依頼から付けた題は、取りまとめ役に渡す候補の一覧に出さない（画面の題には残す）", () => {
    const w = world();
    // 前の仕事を終えてから直接頼む（直接の依頼の文が、新しい仕事の題になる）
    w.reply(w.lead.id, "[[完了]]");
    w.send({ t: "direct", staffId: w.a.id, text: "社外秘の見出し案を3つ", at: w.tick() });
    expect(w.run.usage.title).toContain("社外秘");
    w.boss("別件：フッターの文を直して");
    const sent = w.sent(w.lead.id).at(-1)!;
    expect(sent).toContain("フッター");
    expect(sent).not.toContain("社外秘");
    expect(sent).toContain("利用者が担当に直接頼んだ仕事");
    w.reply(w.lead.id, "[[新規]]\nフッターを直しました。");
    // 止めて置いたあとも同じ（次の候補の一覧・画面の題）
    w.boss("さっきのはどうなりましたか");
    expect(w.sent(w.lead.id).at(-1)).not.toContain("社外秘");
    expect(jobViews(w.run, w.office).some((v) => v.title?.includes("社外秘"))).toBe(true);
  });

  it("取りまとめ役に話した指示から付けた題は、今までどおり候補の一覧に出す（毒味の対）", () => {
    const w = world();
    w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
    w.boss("別件：フッターの文を直して");
    expect(w.sent(w.lead.id).at(-1)).toContain("トップページの見出し");
  });

  // Codex の確認（cd7aeef0）
  /** 受け付けなし：a の報告を渡した番が接続の失敗で止まり、報告を預かったところ。 */
  const heldAfterError = () => {
    const w = world(false);
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    w.reply(w.a.id, "案を3つ出しました");
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "Error: disconnected" }, at: w.tick() });
    expect(w.run.holdDelivery).toBe(true);
    return w;
  };
  const routine = (w: W) => w.send({ t: "boss", text: "日次の点検", at: w.tick(), routine: { id: "routine.check", label: "日次点検", manual: false } });
  const dones = (w: W) => w.effects.filter((x): x is Extract<OfficeEffect, { t: "runner_done" }> => x.t === "runner_done");

  it("預かった報告だけが残っているときは、定期実行を受け付け、定期実行を終えたら次の定期実行も受け付ける", () => {
    const w = heldAfterError();
    expect(w.run.staff[w.lead.id].status).not.toBe("waiting");
    expect(canSeparate(w.run)).toBe(true);
    routine(w);
    w.reply(w.lead.id, "点検しました。[[完了]]");
    expect(dones(w).at(-1)?.title).toContain("日次の点検");
    expect(canSeparate(w.run)).toBe(true);
  });

  it("定期実行のあとの別件は、新しい仕事の題と受け付けた時刻で完了を記録する", () => {
    const w = heldAfterError();
    routine(w);
    w.reply(w.lead.id, "点検しました。[[完了]]");
    w.boss("別件：ロゴを作って");
    w.reply(w.lead.id, "[[新規]]\n作りました。[[完了]]");
    const [first, second] = dones(w).slice(-2);
    expect(second.title).toContain("ロゴ");
    expect(second.jobKey).not.toBe(first.jobKey);
  });

  it("番号の無いいまの仕事から [[新規]] を選んだら、新しい仕事の題で完了を記録する（前の定期実行の題にしない）", () => {
    const w = heldAfterError();
    routine(w);
    w.reply(w.lead.id, "点検しました。");
    expect(w.run.jobId).toBeUndefined();
    w.boss("別件：ロゴを作って");
    w.reply(w.lead.id, "[[新規]]\n作りました。[[完了]]");
    expect(dones(w).at(-1)?.title).toContain("ロゴ");
  });

  it("預かりの間は、報告が止めて置いた仕事にしか無くても、sync で預かった指示だけを先に送らない", () => {
    const w = heldAfterError();
    routine(w);
    w.reply(w.lead.id, "点検しました。[[完了]]");
    w.boss("どうなりましたか");
    w.boss("追加：5つにして");
    expect(w.run.pending?.length).toBe(1);
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "Error: disconnected" }, at: w.tick() });
    expect(w.run.holdDelivery).toBe(true);
    const before = w.sends(w.lead.id).length;
    w.send({ t: "sync", at: w.tick() });
    expect(w.sends(w.lead.id)).toHaveLength(before);
  });

  it("預かった仕事の担当を本人が続きから頼んだら、その報告は取りまとめ役に渡す", () => {
    const w = world(false);
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    refuse(w);
    expect(w.run.holdDelivery).toBe(true);
    routine(w);
    w.reply(w.lead.id, "点検しました。[[完了]]");
    expect(w.run.jobs?.some((j) => j.held)).toBe(true);
    const row = lastDelegation(w.run, w.a.id)!;
    w.send({ t: "task_resume", taskId: row.id, by: "user", at: w.tick() });
    expect(w.sent(w.a.id).length).toBeGreaterThan(1);
    w.reply(w.a.id, "続きをやりました");
    expect(w.sent(w.lead.id).at(-1)).toContain("続きをやりました");
  });

  it("返事を終えた番で渡した答えは、渡し終えたものとして外す（毒味の対）", () => {
    const w = world();
    w.reply(w.lead.id, Q("色は？"));
    const q = shownAsk(w.run)!;
    w.boss("青", q.id);
    w.reply(w.lead.id, "青で進めます。");
    expect(w.run.asks?.some((a) => a.id === q.id) ?? false).toBe(false);
  });

  it("受け付けを切った会話で失敗した番は外し、その番で渡していた答えは「届いたか分からない」にする", () => {
    const w = world(false);
    w.reply(w.lead.id, Q("色は？"));
    const q = shownAsk(w.run)!;
    w.boss("青", q.id);
    expect(w.run.asks?.find((a) => a.id === q.id)?.state).toBe("sending");
    w.send({ t: "start_failed", staffId: w.lead.id, message: "CLI_PROFILE_PAID", at: w.tick() });
    expect(w.run.leadTurn).toBeUndefined();
    expect(w.run.asks?.find((a) => a.id === q.id)?.state).toBe("unknown");
  });

  it("番に添えた知らせを戻すとき、同じ文の知らせは1つにまとめる", () => {
    const w = world();
    w.boss("次の指示です");
    expect(w.run.leadTurn).toBeDefined();
    w.setRun({ ...w.run, leadTurn: { ...w.run.leadTurn!, jobNote: "【アプリの記録】知らせX\n【アプリの記録】知らせY" }, jobNote: "【アプリの記録】知らせY" });
    w.send({ t: "start_failed", staffId: w.lead.id, message: "CLI_PROFILE_PAID", at: w.tick() });
    expect(w.run.leadTurn?.jobNote).toBeUndefined();
    w.boss("さらに次の指示です");
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last.split("知らせY").length - 1).toBe(1);
    expect(last).toContain("知らせX");
  });

  it("保存から読むとき、上限で切るのは渡さずに残す記録だけ（出している質問・未提示は切らない）", () => {
    const rec = (i: number, state: string) => ({ id: `r-${i}`, staffId: "x", kind: "question", route: "job", rev: 0, at: i, state, text: `記録${i}` });
    const live = (i: number) => ({ id: `q-${i}`, staffId: "x", kind: "question", route: "job", rev: 0, at: 100 + i, state: i === 0 ? "shown" : "held", text: `質問${i}` });
    const asks = readAsks([...Array.from({ length: 25 }, (_, i) => rec(i, "closed")), ...Array.from({ length: 41 }, (_, i) => live(i))])!;
    expect(asks.filter((a) => a.id.startsWith("q-"))).toHaveLength(41);
    expect(asks.find((a) => a.id === "q-0")?.state).toBe("shown");
    expect(asks.filter((a) => a.state === "closed").map((a) => a.id)).toEqual(Array.from({ length: 20 }, (_, i) => `r-${i + 5}`));
  });

  it("渡す途中で閉じた答え・届いたか分からない答えは、ほかの記録が上限を超えても切らない（読み直し・実行中とも）", () => {
    const rec = (i: number, state: string) => ({ id: `r-${i}`, staffId: "x", kind: "question", route: "job", rev: 0, at: 10 + i, state, text: `記録${i}` });
    const old = { id: "q-old", staffId: "x", kind: "question", route: "triage", rev: 0, at: 1, state: "sending", text: "どれのことですか？", answer: "見出しの方" };
    const asks = readAsks([old, ...Array.from({ length: 25 }, (_, i) => rec(i, "unassigned"))])!;
    expect(asks.find((a) => a.id === "q-old")).toMatchObject({ state: "unknown", answer: "見出しの方" });
    expect(asks.filter((a) => a.state === "unassigned")).toHaveLength(20);
    const run = trimAskRecords({ ...world().run, asks: [{ ...asks[0], state: "unknown" }, ...asks.slice(1),
      ...Array.from({ length: 5 }, (_, i) => ({ ...asks[1], id: `n-${i}`, at: 100 + i, state: "closed" as const }))] });
    expect(run.asks!.find((a) => a.id === "q-old")?.answer).toBe("見出しの方");
    expect(run.asks!.filter((a) => a.state === "unassigned" || a.state === "closed")).toHaveLength(20);
  });
});

describe("直接の依頼の文を取りまとめ役へ渡す時点（担当が受け取ったあとだけ）", () => {
  it.each([true, false])("直接の依頼の担当が起動できなかったときは、依頼の文を取りまとめ役へ送らない（受け付けあり=%s）", (parallel) => {
    const w = world(parallel);
    w.reply(w.lead.id, "[[完了]]\n終わりました。");
    const before = w.sends(w.lead.id).length;
    w.send({ t: "direct", staffId: w.a.id, text: "社外秘の見出し案を3つ", at: w.tick() });
    w.send({ t: "start_failed", staffId: w.a.id, message: "spawn failed: program not found", at: w.tick() });
    w.send({ t: "sync", at: w.tick() });
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("社外秘の見出し案"))).toBe(false);
    expect(w.run.reports.some((r) => r.text.includes("社外秘の見出し案"))).toBe(false);
    // 利用者には、担当の会話に起動できなかったことを見せる
    expect(w.run.threads?.[w.a.id]?.at(-1)?.role).toBe("system");
    expect(w.run.staff[w.lead.id]?.status).not.toBe("working");
    expect(canDirect(w.run, w.office, w.b.id)).toBe(true);
  });

  it("直接の依頼を受け取った担当が作業の途中で止まったときは、今までどおり依頼と失敗をまとめて渡す", () => {
    const w = world(false);
    w.reply(w.lead.id, "[[完了]]\n終わりました。");
    w.send({ t: "direct", staffId: w.a.id, text: "社外秘の見出し案を3つ", at: w.tick() });
    const before = w.sends(w.lead.id).length;
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("社外秘の見出し案") && s.includes("落ちました"))).toBe(true);
  });

  it("開き直しで止まった直接の依頼の仕事に付け替えても、担当の報告が無ければ依頼の文を送らない", () => {
    const w = world();
    w.reply(w.lead.id, "[[完了]]\n終わりました。");
    w.send({ t: "direct", staffId: w.a.id, text: "社外秘の見出し案を3つ", at: w.tick() });
    const before = w.sends(w.lead.id).length;
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    w.send({ t: "started", staffId: w.lead.id });
    w.boss("さっきのはどうなりましたか");
    expect(w.run.leadTurn?.choices?.length).toBe(1);
    w.reply(w.lead.id, "[[対象:1]]\n確かめます。");
    w.send({ t: "sync", at: w.tick() });
    w.reply(w.lead.id, "はい。");
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("社外秘の見出し案"))).toBe(false);
    expect(w.run.reports.some((r) => r.text.includes("社外秘の見出し案"))).toBe(false);
    expect(canDirect(w.run, w.office, w.b.id)).toBe(true);
  });
});

describe("Codex の確認（r17・7a9079ff）で見つかった経路", () => {
  const routineOf = (w: W) => w.send({ t: "boss", text: "日次の点検", at: w.tick(), routine: { id: "routine.check", label: "日次点検", manual: false } });
  const leadFails = (w: W) => w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "Error: disconnected" }, at: w.tick() });
  const directOnNewJob = (w: W, attached = false) => {
    w.reply(w.lead.id, "[[完了]]\n終わりました。");
    w.send({ t: "direct", staffId: w.a.id, text: "社外秘の見出し案を3つ", at: w.tick(), ...(attached ? { attached: true } : {}) });
  };

  it("添付つきの直接の依頼の担当が起動できず、同じ仕事の質問に答えても、依頼の文を取りまとめ役へ送らない", () => {
    const w = world();
    directOnNewJob(w, true);
    const before = w.sends(w.lead.id).length;
    w.boss("さっきの見出しの件、色も決めたい");
    w.reply(w.lead.id, `[[対象:1]]\n${Q("青と赤のどちら？")}`);
    w.send({ t: "start_failed", staffId: w.a.id, message: "spawn failed", attached: true, at: w.tick() });
    const q = shownAsk(w.run);
    expect(q).toBeDefined();
    w.boss("青で", q!.id);
    w.send({ t: "sync", at: w.tick() });
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("社外秘の見出し案"))).toBe(false);
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("青で"))).toBe(true);
  });

  it("直接の依頼の担当が起動できず、同じ仕事にほかの担当がいても、依頼の文を取りまとめ役へ送らない", () => {
    const w = world();
    directOnNewJob(w);
    const before = w.sends(w.lead.id).length;
    w.boss("さっきの見出しの件、色も決めたい");
    w.reply(w.lead.id, `[[対象:1]]\n${Q("青と赤のどちら？")}`);
    const q = shownAsk(w.run)!;
    w.boss("青で", q.id);
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.b), text: "色の候補を調べて", at: w.tick() });
    w.send({ t: "start_failed", staffId: w.a.id, message: "spawn failed: program not found", at: w.tick() });
    w.reply(w.b.id, "青の候補を3つ");
    w.reply(w.lead.id, "b に頼みました。");
    w.send({ t: "sync", at: w.tick() });
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("社外秘の見出し案"))).toBe(false);
    // b の報告はそのまま渡す（外したのは a あての控えだけ）
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("青の候補を3つ"))).toBe(true);
  });

  it("前の版の保存（直接の依頼の題に印が無い）を開き直しても、担当の報告の前に依頼の文を候補として送らない", () => {
    const w = world();
    directOnNewJob(w);
    expect(w.run.usage.titleDirect).toBe(true);
    const usage = { ...w.run.usage };
    delete usage.titleDirect;
    w.setRun({ ...w.run, usage });
    const before = w.sends(w.lead.id).length;
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    w.send({ t: "started", staffId: w.lead.id });
    w.boss("さっきのはどうなりましたか");
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("社外秘の見出し案"))).toBe(false);
    // 画面の題は文のまま
    expect(JSON.stringify(jobViews(w.run, w.office))).toContain("社外秘の見出し案");
  });

  it("前の版の保存でも、取りまとめ役に話した指示から付けた題は今までどおり候補に出す", () => {
    const w = world();
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    const before = w.sends(w.lead.id).length;
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    w.send({ t: "started", staffId: w.lead.id });
    w.boss("さっきのはどうなりましたか");
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("仕事A：トップページの見出し"))).toBe(true);
  });

  it("別の担当の起動の失敗で、受け取り不明で戻した報告を消さない", () => {
    const w = world(false);
    directOnNewJob(w);
    w.reply(w.a.id, "案を3つ出しました");
    w.send({ t: "delegate", address: agentAddress(w.b), text: "本文の下書き", at: w.tick() });
    leadFails(w);
    w.send({ t: "stop_confirmed", staffId: w.b.id, at: w.tick() });
    const row = lastDelegation(w.run, w.b.id);
    if (row) w.send({ t: "task_resume", taskId: row.id, by: "user", at: w.tick() });
    w.send({ t: "start_failed", staffId: w.b.id, message: "spawn failed: program not found", at: w.tick() });
    const kept = [...w.run.reports, ...(w.run.leadTurn?.delivered ?? [])];
    expect(kept.some((r) => r.text.includes("案を3つ出しました"))).toBe(true);
  });

  it("受け付けなしの会話を報告の途中で開き直しても、担当の報告は担当の会話に残る（開き直しは今までどおり閉じる）", () => {
    const w = world(false);
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    w.reply(w.a.id, "案を3つ出しました");
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    expect(w.run.threads?.[w.a.id]?.some((l) => l.text.includes("案を3つ出しました"))).toBe(true);
  });

  it("計画の番で読み終えた報告を、開き直したあとに受け取り不明として渡し直さない", () => {
    const w = world();
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    w.reply(w.a.id, "案を3つ出しました");
    leadFails(w);
    w.send({ t: "boss", text: "計画を立てて", at: w.tick(), parallel: true, planning: true });
    w.send({ t: "started", staffId: w.lead.id });
    w.reply(w.lead.id, "計画です。");
    const read = w.sent(w.lead.id).filter((s) => s.includes("案を3つ出しました")).length;
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    w.send({ t: "started", staffId: w.lead.id });
    w.boss("さっきのはどうなりましたか");
    if (w.run.leadTurn?.choices?.length) w.reply(w.lead.id, "[[対象:1]]\n確かめます。");
    w.send({ t: "sync", at: w.tick() });
    expect(w.sent(w.lead.id).filter((s) => s.includes("案を3つ出しました")).length).toBe(read);
  });

  it("預かりの間に別件の確認へ OK を出したら、預かりを解いて答えを渡す", () => {
    const w = world();
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    w.boss("別件：フッターの方針を決めて");
    w.reply(w.lead.id, `[[新規]]\n${OK("フッターの方針")}`);
    w.reply(w.a.id, "案を3つ出しました");
    leadFails(w);
    const ap = shownAsk(w.run);
    expect(ap?.kind).toBe("approval");
    const before = w.sends(w.lead.id).length;
    w.send({ t: "approve", ok: true, comment: "", at: w.tick(), approvalId: ap!.id });
    expect(w.sends(w.lead.id).length).toBeGreaterThan(before);
  });

  it("預かりの間に担当の最後の報告が届いたら、取りまとめ役を待ちにせず定期実行を受け付ける", () => {
    const w = world();
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    w.boss("あわせて色も見て");
    leadFails(w);
    w.reply(w.a.id, "案を3つ出しました");
    expect(w.run.staff[w.lead.id].status).not.toBe("waiting");
    expect(canSeparate(w.run)).toBe(true);
    // 受け付けた定期実行は、新しい仕事として取りまとめ役へ実際に送る
    const before = w.sends(w.lead.id).length;
    routineOf(w);
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("日次の点検"))).toBe(true);
  });

  it("定期実行の番も失敗したあとに本人が続きから頼んだら、その仕事の報告を渡す", () => {
    const w = world(false);
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    leadFails(w);
    expect(w.run.holdDelivery).toBe(true);
    routineOf(w);
    leadFails(w);
    const row = lastDelegation(w.run, w.a.id)!;
    w.send({ t: "task_resume", taskId: row.id, by: "user", at: w.tick() });
    w.reply(w.a.id, "続きをやりました");
    w.send({ t: "sync", at: w.tick() });
    expect(w.sent(w.lead.id).some((s) => s.includes("続きをやりました"))).toBe(true);
  });

  it("開き直したら、止めた仕事に仕事ごとの預かりの印を残さない", () => {
    const w = world(false);
    w.send({ t: "delegate", address: agentAddress(w.a), text: "見出し案を3つ", at: w.tick() });
    w.reply(w.lead.id, "a に頼みました。");
    w.reply(w.a.id, "案を3つ出しました");
    leadFails(w);
    routineOf(w);
    w.reply(w.lead.id, "点検しました。[[完了]]");
    expect(w.run.jobs?.some((j) => j.held)).toBe(true);
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    expect(w.run.jobs?.some((j) => j.held) ?? false).toBe(false);
    expect(w.run.reports.some((r) => r.text.includes("案を3つ出しました"))).toBe(true);
  });
});

describe("Codex の確認（r18・2b32f3a0）で見つかった経路", () => {
  const stripTo = (w: W) => w.setRun({ ...w.run, reports: w.run.reports.map(({ directTo: _to, ...r }) => r) });
  const directOnNewJob = (w: W, attached = false) => {
    w.reply(w.lead.id, "[[完了]]\n終わりました。");
    w.send({ t: "direct", staffId: w.a.id, text: "社外秘の見出し案を3つ", at: w.tick(), ...(attached ? { attached: true } : {}) });
  };

  it.each([false, true])("宛先の無い前の版の控えは、別の担当の報告と一緒に取りまとめ役へ送らない（添付=%s）", (attached) => {
    const w = world();
    directOnNewJob(w, attached);
    stripTo(w);
    const before = w.sends(w.lead.id).length;
    w.boss("さっきの見出しの件、色も決めたい");
    w.reply(w.lead.id, `[[対象:1]]\n${Q("青と赤のどちら？")}`);
    w.boss("青で", shownAsk(w.run)!.id);
    w.send({ t: "started", staffId: w.lead.id });
    w.send({ t: "delegate", address: agentAddress(w.b), text: "色の候補を調べて", at: w.tick() });
    w.send({ t: "start_failed", staffId: w.a.id, message: "spawn failed: program not found", attached, at: w.tick() });
    w.reply(w.b.id, "青の候補を3つ");
    w.reply(w.lead.id, "b に頼みました。");
    w.send({ t: "sync", at: w.tick() });
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("社外秘の見出し案"))).toBe(false);
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("青の候補を3つ"))).toBe(true);
  });

  it("前の版の控えは、見出しの担当名が1人とだけ合えば、読み込むときに宛先を補う", () => {
    const w = world();
    directOnNewJob(w);
    stripTo(w);
    w.setRun(reconcileRun(w.run, w.office, { locale: "ja" }));
    expect(w.run.reports.find((r) => r.staffId === "__note__")?.directTo).toBe(w.a.id);
  });

  it("受け取り不明で戻した控え（宛先の無い前の版）は、別の担当の起動の失敗で消さない", () => {
    const w = world(false);
    directOnNewJob(w);
    stripTo(w);
    // 読み込み（開き直しではない）で、見出しの担当名から宛先を補う
    w.setRun(reconcileRun(w.run, w.office, { locale: "ja" }));
    const before = w.sends(w.lead.id).length;
    w.reply(w.a.id, "案を3つ出しました");
    w.send({ t: "delegate", address: agentAddress(w.b), text: "本文の下書き", at: w.tick() });
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "Error: disconnected" }, at: w.tick() });
    w.send({ t: "stop_confirmed", staffId: w.b.id, at: w.tick() });
    const row = lastDelegation(w.run, w.b.id);
    if (row) w.send({ t: "task_resume", taskId: row.id, by: "user", at: w.tick() });
    w.send({ t: "start_failed", staffId: w.b.id, message: "spawn failed: program not found", at: w.tick() });
    // 控えと a の報告は、残っているか、一緒に渡したかのどちらか（控えだけを消して報告だけを渡さない）
    const kept = w.run.reports.map((r) => r.text);
    const sent = w.sent(w.lead.id).slice(before + 1);
    const together = (xs: string[]) => xs.some((s) => s.includes("社外秘の見出し案") && s.includes("案を3つ出しました"));
    const both = kept.some((s) => s.includes("社外秘の見出し案")) && kept.some((s) => s.includes("案を3つ出しました"));
    expect(both || together(sent)).toBe(true);
  });

  it("宛先の担当が報告する前の控えは、開き直して付け替えても、別の担当の報告と一緒に送らない", () => {
    const w = world();
    directOnNewJob(w);
    const before = w.sends(w.lead.id).length;
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    // 同じ仕事で、a が受け取る前に b の報告が届いていた形（止めた仕事に、a あての控えと b の報告が残る）
    const job = w.run.jobs!.find((j) => w.run.reports.some((r) => r.job === j.id))!;
    w.setRun({ ...w.run, reports: [...w.run.reports, { staffId: w.b.id, text: "本文を書きました", files: [], failed: false, job: job.id }] });
    w.send({ t: "started", staffId: w.lead.id });
    w.boss("さっきのはどうなりましたか");
    if (w.run.leadTurn?.choices?.length) w.reply(w.lead.id, "[[対象:1]]\n確かめます。");
    w.send({ t: "sync", at: w.tick() });
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("社外秘の見出し案"))).toBe(false);
  });

  it("止めて置いた直接の依頼の仕事で担当が起動できなくても、表示した質問への答えは元の仕事に届く", () => {
    const w = world();
    directOnNewJob(w, true);
    w.boss("さっきの見出しの件、色も決めたい");
    w.reply(w.lead.id, `[[対象:1]]\n${Q("青と赤のどちら？")}`);
    const q = shownAsk(w.run)!;
    expect(q).toBeDefined();
    const job = q.job;
    w.boss("別件：フッターの文を直して");
    if (w.run.leadTurn?.choices?.length || w.run.staff[w.lead.id].status === "working") w.reply(w.lead.id, "[[新規]]\nフッターを直しました。");
    w.send({ t: "start_failed", staffId: w.a.id, message: "spawn failed", attached: true, at: w.tick() });
    const shown = shownAsk(w.run);
    expect(shown?.id).toBe(q.id);
    expect(shown?.job).toBe(job);
    const before = w.sends(w.lead.id).length;
    w.boss("青で", q.id);
    w.send({ t: "sync", at: w.tick() });
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("青で"))).toBe(true);
  });
});

describe("届いたか分からない答えの送り直し・記録の一覧（画面の操作から）", () => {
  /** 答えを渡した番が失敗して「届いたか分からない」になったところ（仕事は続いている） */
  function unknownAnswer() {
    const w = world();
    askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const id = shownAsk(w.run)!.id;
    w.boss("5つで", id);
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "result", subtype: "error_during_execution", usage: { input_tokens: 1, output_tokens: 1 } }, at: w.tick() });
    expect(w.run.asks?.find((a) => a.id === id)?.state).toBe("unknown");
    return { w, id };
  }

  it("利用者が選ぶまで送り直さない。選んだら、その仕事の続きとして答えを1回だけ渡す", () => {
    const { w, id } = unknownAnswer();
    const before = w.sends(w.lead.id).length;
    w.send({ t: "sync", at: w.tick() });
    expect(w.sends(w.lead.id).slice(before).some((e) => e.answers?.includes(id))).toBe(false);
    const view = askRecords(w.run, w.office).find((r) => r.id === id)!;
    expect(view).toMatchObject({ state: "unknown", canResend: true, note: "unknown", answer: "5つで" });
    w.send({ t: "ask_resend", askId: id, at: w.tick() });
    const resent = w.sends(w.lead.id).slice(before).filter((e) => e.answers?.includes(id));
    expect(resent).toHaveLength(1);
    expect(resent[0].text).toContain("5つで");
    expect(w.logged("答えを送り直します")).toBe(true);
    // 押し直しても二重に渡さない（渡している途中の記録は送り直しの対象ではない）
    w.send({ t: "ask_resend", askId: id, at: w.tick() });
    expect(w.sends(w.lead.id).filter((e) => e.answers?.includes(id))).toHaveLength(2);
  });

  it("返事待ちの受け付けを使っていない会話で、仕事が完了したあとは、前の仕事の答えを次の仕事へ送り直さない（止めた指示に残す）", () => {
    const w = world(false);
    w.reply(w.lead.id, Q("色は？"));
    const q = shownAsk(w.run)!;
    w.boss("青で", q.id);
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "result", subtype: "error_during_execution", usage: { input_tokens: 1, output_tokens: 1 } }, at: w.tick() });
    expect(w.run.asks?.find((a) => a.id === q.id)?.state).toBe("unknown");
    // 完了する前なら、同じ仕事の続きとして送り直せる
    expect(askRecords(w.run, w.office).find((r) => r.id === q.id)).toMatchObject({ canResend: true });
    w.boss("仕事B：フッターを直して");
    w.reply(w.lead.id, "直しました。\n[[完了]]");
    expect(askRecords(w.run, w.office).find((r) => r.id === q.id)).toMatchObject({ canResend: false, note: "unknownGone", answer: "青で" });
    const before = w.sends(w.lead.id).length;
    w.send({ t: "ask_resend", askId: q.id, at: w.tick() });
    w.send({ t: "sync", at: w.tick() });
    w.boss("次の仕事C");
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("青で"))).toBe(false);
    expect(w.run.pausedRequests?.some((p) => p.text === "青で")).toBe(true);
  });

  it.each(["stop", "suspend", "reopen"] as const)("返事待ちの受け付けを使っていない会話で、答えを渡している番の途中に仕事を閉じたら（%s）、その答えを次の仕事へ送り直さない", (how) => {
    const w = world(false);
    w.reply(w.lead.id, Q("色は？"));
    const q = shownAsk(w.run)!;
    w.boss("青で", q.id);
    expect(w.run.asks?.find((a) => a.id === q.id)?.state).toBe("sending");
    if (how === "stop") w.send({ t: "stop", at: w.tick() });
    else if (how === "suspend") w.send({ t: "suspend", at: w.tick() });
    else w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    expect(w.run.asks?.find((a) => a.id === q.id)).toMatchObject({ state: "unknown", ended: true });
    expect(askRecords(w.run, w.office).find((r) => r.id === q.id)).toMatchObject({ canResend: false, note: "unknownGone" });
    if (how === "reopen") w.send({ t: "started", staffId: w.lead.id });
    w.boss("仕事B：フッターを直して");
    w.reply(w.lead.id, "直しました。\n[[完了]]");
    const before = w.sends(w.lead.id).length;
    w.send({ t: "ask_resend", askId: q.id, at: w.tick() });
    w.send({ t: "sync", at: w.tick() });
    w.boss("次の仕事C");
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("青で"))).toBe(false);
  });

  it("返事待ちの受け付けを使っていない会話で、届いたか分からない答えを残したまま定期実行が始まったら、その答えを定期実行の番へ送り直さない", () => {
    const w = world(false);
    w.reply(w.lead.id, Q("色は？"));
    const q = shownAsk(w.run)!;
    w.boss("青で", q.id);
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "result", subtype: "error_during_execution", usage: { input_tokens: 1, output_tokens: 1 } }, at: w.tick() });
    expect(w.run.asks?.find((a) => a.id === q.id)?.state).toBe("unknown");
    w.send({ t: "boss", text: "定期点検", at: w.tick(), routine: { id: "daily", label: "点検", manual: false } });
    expect(w.run.asks?.find((a) => a.id === q.id)).toMatchObject({ state: "unknown", ended: true });
    expect(askRecords(w.run, w.office).find((a) => a.id === q.id)?.canResend).toBe(false);
    const before = w.sends(w.lead.id).length;
    w.send({ t: "ask_resend", askId: q.id, at: w.tick() });
    w.reply(w.lead.id, "点検が済みました");
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("青で"))).toBe(false);
  });

  it("閉じた番号の無い仕事の答え（ended）は、保存して読み直しても印が残り、あとで並行受付をオンにして番号が付いても送り直さない", () => {
    const w = world(false);
    w.reply(w.lead.id, Q("色は？"));
    const q = shownAsk(w.run)!;
    w.boss("青で", q.id);
    w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "result", subtype: "error_during_execution", usage: { input_tokens: 1, output_tokens: 1 } }, at: w.tick() });
    w.boss("仕事B：フッターを直して");
    w.reply(w.lead.id, "直しました。\n[[完了]]");
    const back = readAsks(JSON.parse(JSON.stringify(w.run.asks)));
    expect(back?.find((a) => a.id === q.id)).toMatchObject({ state: "unknown", ended: true });
    w.setRun({ ...w.run, asks: back });
    // 並行受付をオンにして別件を始める（番号の無い仕事に番号が付く）
    w.send({ t: "boss", text: "仕事C：ヘッダーを直して", at: w.tick(), parallel: true });
    w.reply(w.lead.id, ask(agentAddress(w.a), "ヘッダーを直して"));
    expect(w.run.asks?.find((a) => a.id === q.id)?.job).toBeUndefined();
    const before = w.sends(w.lead.id).length;
    w.send({ t: "ask_resend", askId: q.id, at: w.tick() });
    w.reply(w.a.id, "直しました");
    w.send({ t: "sync", at: w.tick() });
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("青で"))).toBe(false);
  });

  it("宛先の仕事が止まった答えは送り直さない（質問への答えは止めた指示に残す）", () => {
    const { w, id } = unknownAnswer();
    const job = w.run.asks!.find((a) => a.id === id)!.job!;
    w.send({ t: "job_cancel", job, at: w.tick() });
    expect(w.run.asks?.find((a) => a.id === id)?.state).toBe("unknown");
    expect(askRecords(w.run, w.office).find((r) => r.id === id)).toMatchObject({ canResend: false, note: "unknownGone" });
    const before = w.sends(w.lead.id).length;
    w.send({ t: "ask_resend", askId: id, at: w.tick() });
    expect(w.sends(w.lead.id).slice(before).some((e) => e.answers?.includes(id) || e.text.includes("5つで"))).toBe(false);
    expect(w.run.pausedRequests?.at(-1)).toMatchObject({ text: "5つで", job });
    expect(w.run.asks?.some((a) => a.id === id) ?? false).toBe(false);
  });

  it("答えを渡している番の仕事を取り消したら、取りまとめ役を止め、答えは「届いたか分からない」として残す（送り直せない）", () => {
    const w = world();
    askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const id = shownAsk(w.run)!.id;
    w.boss("5つで", id);
    expect(w.run.leadTurn?.answers).toEqual([id]);
    const job = w.run.leadTurn!.job!;
    w.send({ t: "job_cancel", job, at: w.tick() });
    expect(w.effects.some((e) => e.t === "stop" && e.staffId === w.lead.id)).toBe(true);
    expect(w.run.asks?.find((a) => a.id === id)?.state).toBe("unknown");
    expect(w.logged("届いたか分からないため、自動では送り直しません")).toBe(true);
    expect(askRecords(w.run, w.office).find((r) => r.id === id)).toMatchObject({ canResend: false, note: "unknownGone" });
  });

  it("送り直せるのは「届いたか分からない」答えだけ（提示中・宛先の決まらない記録・答えの無い記録は変えない）", () => {
    const w = world();
    askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const shown = shownAsk(w.run)!;
    const run0 = w.run;
    w.send({ t: "ask_resend", askId: shown.id, at: w.tick() });
    expect(w.run).toBe(run0);
    const records: OfficeRun["asks"] = [
      { id: "q-un", route: "job", kind: "question", staffId: w.lead.id, text: "どれ？", rev: 0, state: "unassigned", at: 1 },
      { id: "q-tri", route: "triage", kind: "question", staffId: w.lead.id, text: "どの仕事？", rev: 0, state: "unknown", answer: "【利用者から】\n1", at: 2 },
      { id: "q-none", route: "job", kind: "question", staffId: w.lead.id, text: "色は？", rev: 0, job: w.run.jobId, state: "unknown", at: 3 },
    ];
    w.setRun({ ...w.run, asks: [...(w.run.asks ?? []), ...records] });
    const run1 = w.run;
    for (const askId of ["q-un", "q-tri", "q-none", "no-such"]) w.send({ t: "ask_resend", askId, at: w.tick() });
    expect(w.run).toBe(run1);
    const views = askRecords(w.run, w.office);
    expect(views.find((r) => r.id === "q-un")).toMatchObject({ canResend: false, note: "unassigned" });
    expect(views.find((r) => r.id === "q-tri")).toMatchObject({ canResend: false, note: "unknownTriage" });
    expect(views.find((r) => r.id === "q-none")).toMatchObject({ canResend: false, note: "unknownNoAnswer" });
    expect(views.some((r) => r.id === shown.id)).toBe(false);
  });

  it("完全自動の答えでも、利用者が選んで送り直したら利用者の答えとして渡す（完全自動を切っても取り下げない）", () => {
    const { w, id } = unknownAnswer();
    w.setRun({ ...w.run, asks: w.run.asks!.map((a) => (a.id === id ? { ...a, auto: true as const } : a)) });
    w.send({ t: "ask_resend", askId: id, at: w.tick() });
    const ask = w.run.asks?.find((a) => a.id === id);
    expect(ask?.auto).toBeUndefined();
    const s = w.sends(w.lead.id).at(-1)!;
    expect(s.answers).toEqual([id]);
    expect(s.auto).toBeUndefined();
  });

  it("記録を消せるのは、どの AI にも渡していない記録だけ", () => {
    const v = world();
    askWhileWaiting(v, Q("色は？"));
    const shown = shownAsk(v.run)!;
    expect(shown).toBeDefined();
    const run0 = v.run;
    v.send({ t: "ask_dismiss", askId: shown.id, at: v.tick() });
    expect(v.run).toBe(run0);
    expect(v.run.asks?.find((a) => a.id === shown.id)?.state).toBe("shown");
    const { w, id } = unknownAnswer();
    w.send({ t: "ask_dismiss", askId: id, at: w.tick() });
    expect(w.run.asks?.some((a) => a.id === id) ?? false).toBe(false);
    expect(askRecords(w.run, w.office).some((r) => r.id === id)).toBe(false);
  });

  it("画面が表示している質問・確認の番号（答え・OK に添える番号）", () => {
    const w = world();
    expect(shownQuestionId(w.run)).toBeUndefined();
    askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    expect(shownQuestionId(w.run)).toBe(shownAsk(w.run)!.id);
    expect(shownApprovalId(w.run)).toBeUndefined();
    const v = world();
    v.reply(v.lead.id, OK("公開してよいですか"));
    expect(shownApprovalId(v.run)).toBe(v.run.approval?.id);
    expect(shownQuestionId(v.run)).toBeUndefined();
    // 正本に無い確認の枠（写しだけ）には番号を添えない
    expect(shownApprovalId({ ...v.run, asks: [] })).toBeUndefined();
  });
});

describe("入力欄の文の渡し先（画面の部品から runner へ）", () => {
  it("質問を表示していれば、その番号を添えて答えとして渡し、無ければ新しい指示にする。添付は取りまとめ役あてだけ番号を添える", () => {
    const calls: unknown[][] = [];
    const to = {
      inModel: (text: string, pick: string, ask: string | undefined) => { calls.push(["inModel", text, pick, ask]); return true; },
      answer: (text: string, ask: string) => { calls.push(["answer", text, ask]); return false; },
      instruction: (text: string) => { calls.push(["instruction", text]); },
    };
    const w = world();
    askWhileWaiting(w, Q("見出しは3つと5つのどちらに？"));
    const id = shownAsk(w.run)!.id;
    expect(sendFromBox(w.run, w.run, "5つで", null, to)).toBe("answerNotTaken");
    expect(sendFromBox(w.run, w.run, "5つで", "model-x", to)).toBe(true);
    const idle = world();
    expect(sendFromBox(idle.run, idle.run, "次の指示", null, to)).toBe(true);
    expect(calls).toEqual([["answer", "5つで", id], ["inModel", "5つで", "model-x", id], ["instruction", "次の指示"]]);
    // 画面が描いていた会話と最新の会話で、表示する質問が違えば送らない（画面に出る前の質問の答えにしない）
    const late = world(false);
    const before = late.run;
    late.reply(late.lead.id, Q("色は？"));
    expect(sendFromBox(before, late.run, "フッターも直して", null, to)).toBe("questionMoved");
    expect(sendFromBox(w.run, { ...w.run, asks: [] }, "5つで", null, to)).toBe("questionMoved");
    expect(calls).toHaveLength(3);
    expect(attachAskId(w.run, true)).toBe(id);
    expect(attachAskId(w.run, false)).toBeUndefined();
    expect(attachAskId(idle.run, true)).toBeUndefined();
  });
});

describe("入力欄の文を書き始めたあとに表示している質問が替わったら、1回だけ送らずに知らせる（questionChanged）", () => {
  it("書き始めと送るときの質問が同じなら送る。替わった・現れた・消えたときは止める。書き始めを覚えていなければ止めない", () => {
    expect(questionChanged("q-a", "q-a")).toBe(false);
    expect(questionChanged(null, undefined)).toBe(false);
    expect(questionChanged(undefined, "q-b")).toBe(false);
    expect(questionChanged("q-a", "q-b")).toBe(true);
    expect(questionChanged(null, "q-b")).toBe(true);
    expect(questionChanged("q-a", undefined)).toBe(true);
  });
});

describe("Codex の確認（r19・cbff955e）で見つかった経路", () => {
  const NOTE = "__note__";
  const routineOf = (w: W) => w.send({ t: "boss", text: "日次の点検", at: w.tick(), routine: { id: "routine.check", label: "日次点検", manual: false } });
  const leadFails = (w: W) => w.send({ t: "agent", staffId: w.lead.id, ev: { kind: "error", message: "Error: disconnected" }, at: w.tick() });
  const directDone = (w: W, attached = false) => {
    w.reply(w.lead.id, "[[完了]]\n終わりました。");
    w.send({ t: "direct", staffId: w.a.id, text: "社外秘の見出し案を3つ", at: w.tick(), ...(attached ? { attached: true } : {}) });
  };

  it.each([true, false])("外へ送る前の確認を断った直接の依頼は、依頼の文を取りまとめ役へ送らない（受け付けあり=%s）", (parallel) => {
    const w = world(parallel);
    w.reply(w.lead.id, "[[完了]]\n終わりました。");
    const before = w.sends(w.lead.id).length;
    w.send({ t: "direct", staffId: w.a.id, text: "社外秘の見出し案を3つ", at: w.tick() });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "permission_request", request_id: "send-outside-perm-1", tool_name: "AWAY", input: {} }, at: w.tick() });
    const p = w.run.permissions.find((x) => x.staffId === w.a.id)!;
    expect(p).toBeDefined();
    w.send({ t: "permission", askId: p.id, allow: false, at: w.tick() });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "result", subtype: "interrupted" }, at: w.tick() });
    w.send({ t: "sync", at: w.tick() });
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("社外秘の見出し案"))).toBe(false);
    expect(w.run.reports.some((r) => r.text.includes("社外秘の見出し案"))).toBe(false);
  });

  it("担当が受け取ったあとの許可を断って止まった直接の依頼は、今までどおり依頼と結果を渡す", () => {
    const w = world(false);
    directDone(w);
    const before = w.sends(w.lead.id).length;
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "assistant_text", text: "見出しを考えます。" }, at: w.tick() });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "permission_request", request_id: "perm-1", tool_name: "Write", input: {} }, at: w.tick() });
    const p = w.run.permissions.find((x) => x.staffId === w.a.id)!;
    w.send({ t: "permission", askId: p.id, allow: false, at: w.tick() });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "result", subtype: "interrupted" }, at: w.tick() });
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("社外秘の見出し案"))).toBe(true);
  });

  it("添付つきの直接の依頼で、担当が受け取ったあとに失敗した報告は取りまとめ役へ届ける", () => {
    const w = world(false);
    directDone(w, true);
    const before = w.sends(w.lead.id).length;
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "assistant_text", text: "添付を読みました。" }, at: w.tick() });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("落ちました"))).toBe(true);
    expect(w.logged("転送")).toBe(false);
  });

  it("添付つきの直接の依頼で、担当が受け取ったあとに道具の許可を断って止まった報告も、控えと一緒に取りまとめ役へ届ける", () => {
    const w = world(false);
    directDone(w, true);
    const before = w.sends(w.lead.id).length;
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "assistant_text", text: "添付を読みました。" }, at: w.tick() });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "permission_request", request_id: "perm-1", tool_name: "Write", input: {} }, at: w.tick() });
    const p = w.run.permissions.find((x) => x.staffId === w.a.id)!;
    w.send({ t: "permission", askId: p.id, allow: false, at: w.tick() });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "result", subtype: "interrupted" }, at: w.tick() });
    const got = w.sent(w.lead.id).slice(before);
    expect(got.some((s) => s.includes("添付を読みました。"))).toBe(true);
    expect(got.some((s) => s.includes("社外秘の見出し案"))).toBe(true);
    expect(w.logged("転送")).toBe(false);
  });

  it("外へ送る前の確認を断っても、同じ担当あてで別の仕事に残した控えは消さない", () => {
    const w = world();
    w.reply(w.lead.id, "[[完了]]\n終わりました。");
    w.send({ t: "direct", staffId: w.a.id, text: "社外秘の見出し案を3つ", at: w.tick() });
    const kept = { staffId: NOTE, text: "前の仕事の控え", files: [], failed: false, directTo: w.a.id, job: "job-x" };
    w.setRun({ ...w.run, jobs: [...(w.run.jobs ?? []), { id: "job-x", staff: [], at: 1, state: "stopped" as const, title: "前の仕事" }],
      reports: [...w.run.reports, kept] });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "permission_request", request_id: "send-outside-perm-1", tool_name: "AWAY", input: {} }, at: w.tick() });
    const p = w.run.permissions.find((x) => x.staffId === w.a.id)!;
    w.send({ t: "permission", askId: p.id, allow: false, at: w.tick() });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "result", subtype: "interrupted" }, at: w.tick() });
    expect(w.run.reports.some((r) => r.text === "前の仕事の控え")).toBe(true);
    expect(w.run.reports.some((r) => r.text.includes("社外秘の見出し案"))).toBe(false);
  });

  it("外へ送る前の確認を断っても、受け取り不明で戻した同じ担当あての控えは消さない", () => {
    const w = world();
    w.reply(w.lead.id, "[[完了]]\n終わりました。");
    w.send({ t: "direct", staffId: w.a.id, text: "社外秘の見出し案を3つ", at: w.tick() });
    const kept = { staffId: NOTE, text: "受け取り不明の控え", files: [], failed: false, directTo: w.a.id, uncertain: true as const };
    w.setRun({ ...w.run, reports: [...w.run.reports, kept] });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "permission_request", request_id: "send-outside-perm-1", tool_name: "AWAY", input: {} }, at: w.tick() });
    const p = w.run.permissions.find((x) => x.staffId === w.a.id)!;
    w.send({ t: "permission", askId: p.id, allow: false, at: w.tick() });
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "result", subtype: "interrupted" }, at: w.tick() });
    // 外さずに残す（未配信に残っているか、担当の報告と一緒に取りまとめ役へ渡した）
    const left = [...w.run.reports, ...(w.run.leadTurn?.delivered ?? [])];
    expect(left.some((r) => r.text === "受け取り不明の控え")).toBe(true);
    expect(left.some((r) => r.text.includes("社外秘の見出し案"))).toBe(false);
  });

  it("添付つきの直接の依頼で、担当が何も受け取らずに失敗したら、今までどおり渡さない", () => {
    const w = world(false);
    directDone(w, true);
    const before = w.sends(w.lead.id).length;
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "error", message: "落ちました" }, at: w.tick() });
    expect(w.sent(w.lead.id).slice(before)).toEqual([]);
  });

  it("前の版で取りまとめ役に渡していた控えも、開き直したときに宛先を補う", () => {
    const w = world();
    directDone(w);
    w.reply(w.a.id, "案です");
    const turn = w.run.leadTurn!;
    expect(turn.delivered?.some((r) => r.staffId === NOTE)).toBe(true);
    // 0.10.4 までの保存（控えに宛先が無い）
    w.setRun({ ...w.run, leadTurn: { ...turn, delivered: turn.delivered!.map(({ directTo: _d, ...r }) => r) } });
    w.setRun(reconcileRun(w.run, w.office, { afterRestart: true, locale: "ja" }));
    const note = w.run.reports.find((r) => r.staffId === NOTE);
    expect(note?.directTo).toBe(w.a.id);
  });

  it("前の版で計画の番（TurnPlan）に渡していた控えも、開き直したときに宛先を補う", () => {
    const w = world();
    directDone(w);
    w.reply(w.a.id, "案です");
    const turn = w.run.leadTurn!;
    const stripped = turn.delivered!.map(({ directTo: _d, ...r }) => r);
    // 0.10.4 までの保存で、渡していた報告を計画の番の記録に持っていたもの（控えに宛先が無い）
    const { delivered: _gone, ...rest } = turn;
    w.setRun({ ...w.run, leadTurn: rest, turnPlan: { ...(w.run.turnPlan ?? {}), delivered: stripped } });
    // 読み込み（開き直しではない）でも、計画の番の記録の控えに宛先を補う
    w.setRun(reconcileRun(w.run, w.office, { locale: "ja" }));
    const notes = (w.run.turnPlan?.delivered ?? []).filter((r) => r.staffId === NOTE);
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.every((r) => r.directTo === w.a.id)).toBe(true);
  });

  it("答えのある仕事でも、利用者が話しかけるまで預かっている仕事（held）は「いま渡せる仕事」に数えず、新しい指示を別の仕事として渡せる", () => {
    for (const held of [true, false]) {
      const w = world();
      w.reply(w.lead.id, ask(agentAddress(w.a), "見出し案を3つ"));
      expect(w.run.awaiting).toEqual([w.a.id]);
      w.setRun({ ...w.run, jobs: [{ id: "job-h", staff: [], at: 1, ...(held ? { held: true as const } : {}) }],
        asks: [{ id: "q-h", staffId: w.lead.id, text: "色は？", kind: "question", route: "job", job: "job-h", rev: 0, at: 1, state: "answered", answer: "青で" }] });
      // held なら、答えがあっても先に渡す仕事として扱わない（預かりは利用者が話しかけるまで解かない）。held でなければ先に答えを渡す
      expect(canStartParallelJob(w.run, w.office)).toBe(held);
    }
  });

  it("渡さなかった控えは、渡した報告の記録に入れない（番が失敗しても未配信へ戻さない）", () => {
    const w = world();
    w.reply(w.lead.id, "[[完了]]\n終わりました。");
    // 止めて置いた仕事：A は受け取る前（報告なし・待ちでもない）で、B の報告だけがある
    w.setRun({ ...w.run, awaiting: [], jobs: [{ id: "job-x", staff: [w.b.id], at: 1 }], reports: [
      { staffId: w.b.id, text: "本文を書きました", files: [], failed: false, job: "job-x" },
      { staffId: NOTE, text: "【利用者からAへの直接の依頼】\n社外秘の見出し案", files: [], failed: false, directTo: w.a.id, job: "job-x" },
    ] });
    w.send({ t: "sync", at: w.tick() });
    const delivered = [...(w.run.leadTurn?.delivered ?? []), ...(w.run.turnPlan?.delivered ?? [])];
    expect(delivered.some((r) => r.staffId === w.b.id)).toBe(true);
    expect(delivered.some((r) => r.staffId === NOTE)).toBe(false);
    expect(w.sent(w.lead.id).at(-1)).not.toContain("社外秘の見出し案");
    leadFails(w);
    expect(w.run.reports.some((r) => r.text.includes("社外秘の見出し案"))).toBe(false);
  });

  it("正しい宛先と分からない宛先が混ざった依頼でも、「その依頼は送っていません」の知らせを渡す", () => {
    const w = world(false);
    w.reply(w.lead.id, `${ask(agentAddress(w.a), "見出し案を3つ")}\n${ask("no-such-staff", "本文も")}`);
    expect(w.run.awaiting).toEqual([w.a.id]);
    w.reply(w.a.id, "案です");
    const last = w.sent(w.lead.id).at(-1)!;
    expect(last).toContain("案です");
    expect(last).toContain("その依頼は送っていません");
  });

  it("担当の起動の失敗で外すのは、その担当あての控えだけ（宛先の分からない控え・受け取り不明の控えは残す）", () => {
    const w = world(false);
    w.reply(w.lead.id, ask(agentAddress(w.b), "本文を書いて"));
    const legacy = { staffId: NOTE, text: "【利用者から誰かへの直接の依頼】\n前の版の依頼", files: [], failed: false };
    const unsure = { staffId: NOTE, text: "【利用者からAへの直接の依頼】\n前に渡した依頼", files: [], failed: false, directTo: w.a.id, uncertain: true as const };
    const own = { staffId: NOTE, text: "【利用者からAへの直接の依頼】\n社外秘の見出し案", files: [], failed: false, directTo: w.a.id };
    w.setRun({ ...w.run, awaiting: [w.b.id, w.a.id], reports: [legacy, unsure, own] });
    w.send({ t: "start_failed", staffId: w.a.id, message: "spawn failed: program not found", at: w.tick() });
    const texts = w.run.reports.filter((r) => r.staffId === NOTE).map((r) => r.text);
    expect(texts).toContain(legacy.text);
    expect(texts).toContain(unsure.text);
    expect(texts).not.toContain(own.text);
  });

  it("定期実行が終わっても、利用者が話しかけるまで預かっている仕事の答えと報告は渡さない", () => {
    const w = world();
    askWhileWaiting(w, Q("色は？"));
    const q = shownAsk(w.run)!;
    w.boss("仕事B：フッターの文を直して");
    expect(w.run.staff[w.lead.id].status).toBe("working");
    w.boss("青で", q.id);
    expect(w.run.asks?.find((a) => a.id === q.id)?.state).toBe("answered");
    leadFails(w);
    w.reply(w.a.id, "見出し案です");
    w.send({ t: "started", staffId: w.lead.id });
    routineOf(w);
    const before = w.sends(w.lead.id).length;
    if (w.run.staff[w.lead.id].status === "working") w.reply(w.lead.id, "点検しました。\n[[完了]]");
    w.send({ t: "sync", at: w.tick() });
    const after = w.sent(w.lead.id).slice(before);
    expect(after.some((s) => s.includes("青で") || s.includes("見出し案です"))).toBe(false);
    // 一覧では「渡す順番待ち」ではなく、利用者が話しかけるまで預かっていると見せる
    expect(jobViews(w.run, w.office).find((v) => v.id === q.job)?.state).toBe("held");
    // 利用者が話しかけ、取りまとめ役が同じ仕事を選び直しただけなら、版は進めず、答えは元の仕事へ一度だけ渡す（止めた指示へ落とさない）
    w.boss("さっきのはどうなりましたか");
    const n = (w.run.leadTurn?.choices ?? []).indexOf(q.job!) + 1;
    expect(n).toBeGreaterThan(0);
    const rev = w.run.jobs?.find((j) => j.id === q.job)?.rev ?? 0;
    w.reply(w.lead.id, `[[対象:${n}]]\n確かめます。`);
    w.send({ t: "sync", at: w.tick() });
    expect(w.run.jobId).toBe(q.job);
    expect(w.run.jobRev ?? 0).toBe(rev);
    expect(w.sent(w.lead.id).slice(before).filter((s) => s.includes("青で"))).toHaveLength(1);
    expect(w.run.pausedRequests?.some((p) => p.text === "青で") ?? false).toBe(false);
    w.send({ t: "sync", at: w.tick() });
    expect(w.sent(w.lead.id).slice(before).filter((s) => s.includes("青で"))).toHaveLength(1);
  });

  it("同じ仕事を選び直しても、担当や依頼を変える付け替えなら版を進め、前の版への答えは送らずに残す", () => {
    const w = world();
    askWhileWaiting(w, Q("色は？"));
    const q = shownAsk(w.run)!;
    w.boss("仕事B：フッターの文を直して");
    w.boss("青で", q.id);
    leadFails(w);
    w.reply(w.a.id, "見出し案です");
    w.send({ t: "started", staffId: w.lead.id });
    routineOf(w);
    if (w.run.staff[w.lead.id].status === "working") w.reply(w.lead.id, "点検しました。\n[[完了]]");
    w.send({ t: "sync", at: w.tick() });
    const before = w.sends(w.lead.id).length;
    w.boss("さっきのはどうなりましたか");
    const n = (w.run.leadTurn?.choices ?? []).indexOf(q.job!) + 1;
    expect(n).toBeGreaterThan(0);
    const rev = w.run.jobs?.find((j) => j.id === q.job)?.rev ?? 0;
    w.reply(w.lead.id, `[[対象:${n}]]\n${ask(agentAddress(w.b), "見出しを別の案で作り直して")}`);
    w.send({ t: "sync", at: w.tick() });
    expect(w.run.jobId).toBe(q.job);
    expect(w.run.jobRev ?? 0).toBe(rev + 1);
    expect(w.sent(w.lead.id).slice(before).some((s) => s.includes("青で"))).toBe(false);
    const kept = w.run.pausedRequests?.some((p) => p.text === "青で") || w.run.asks?.some((a) => a.id === q.id);
    expect(kept).toBe(true);
  });
});
