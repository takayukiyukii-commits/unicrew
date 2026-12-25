/**
 * 完全自動の返事（利用者の代わりの OK・おすすめで進めて）を、送る直前に自動が切られていたら送らない。
 * 2026-11-22 に直した不具合：取りまとめ役の AI を起動し直す数秒のあいだに自動を切ると、
 * 順番待ちだった自動の返事がそのまま送られ、切ったあとに1回だけ先へ進んでいた。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  sent: [] as { sid: string; text: string }[],
  startGate: null as null | { release: () => void },
  failSend: false,
  sendGate: null as null | Promise<void>,
  wire: "",
}));

vi.mock("../tauri", () => ({
  isTauri: () => true,
  getApiKeyState: async () => null,
  agentMcpNames: async () => ({ entries: {}, partial: false }),
  agentModelCatalog: async () => ({}),
  answerConversationTool: async () => {},
  checkWorktree: async () => {},
  currentBranch: async () => "main",
  forceAgentStop: async () => {},
  listenAgentEvents: async () => () => {},
  agentPermissionResponse: async () => {},
  agentStop: async () => {},
  agentStart: () =>
    new Promise<void>((resolve) => {
      calls.startGate = { release: resolve };
    }),
  agentSend: async (sid: string, text: string) => {
    if (calls.failSend) throw new Error("書き込みに失敗");
    calls.wire = sid;
    if (calls.sendGate) await calls.sendGate;
    calls.sent.push({ sid, text });
  },
}));
vi.mock("../attention", () => ({
  listenAttentionActions: async () => () => {},
  reportWorkDone: async () => {},
}));
vi.mock("../preview-window", () => ({ openPreviewSession: async () => {} }));

import { agentName } from "./agents";
import { removeAsks } from "./asks";
import { emptyRun, step, waitingForBoss } from "./engine";
import { autoReplyAllowed, OfficeRunner } from "./runner";
import { loadRun, saveOffices } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { AutoLevel, Office, OfficeAgentEvent, OfficeEffect, OfficeInput, OfficeRun } from "./types";

function office(level: AutoLevel): Office {
  return { ...buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験の会社", workspace: "D:/work", now: 1000 }), autoLevel: level };
}
function drive(o: Office, run: OfficeRun, inputs: OfficeInput[]): { run: OfficeRun; effects: OfficeEffect[] } {
  const effects: OfficeEffect[] = [];
  for (const i of inputs) {
    const r = step(run, o, i, "ja");
    run = r.run;
    effects.push(...r.effects);
  }
  return { run, effects };
}
const say = (staffId: string, text: string, at: number): OfficeInput[] => [
  { t: "agent", staffId, ev: { kind: "assistant_text", text } as OfficeAgentEvent, at },
  { t: "agent", staffId, ev: { kind: "result", subtype: "success" } as OfficeAgentEvent, at: at + 1 },
];
const leadId = (o: Office) => o.staff.find((s) => s.lead)!.id;
const REVIEW = "できました。\n[[確認:ホームページ（第1版）]]\n確認をお願いします。\nファイル: site/index.html\n[[/確認]]";
const QUESTION = "[[質問]]\n①安心感 ②手軽さ、どちらですか？\n[[/質問]]";
const sends = (effects: OfficeEffect[]) => effects.filter((e): e is Extract<OfficeEffect, { t: "send" }> => e.t === "send");

describe("autoReplyAllowed：送る直前に、まだ完全自動か", () => {
  it("完全自動で同じ会社なら送ってよい", () => {
    const o = office("full");
    expect(autoReplyAllowed(o, o.id)).toBe(true);
  });
  it("切った・道具だけ自動に下げた・別の会社に切り替えた・会社が無い、なら送らない", () => {
    const o = office("full");
    expect(autoReplyAllowed({ ...o, autoLevel: "ask" }, o.id)).toBe(false);
    expect(autoReplyAllowed({ ...o, autoLevel: "tools" }, o.id)).toBe(false);
    expect(autoReplyAllowed({ ...o, id: "other" }, o.id)).toBe(false);
    expect(autoReplyAllowed(null, o.id)).toBe(false);
  });
});

describe("engine：自動の返事には、元の確認・質問の番号を持たせる", () => {
  it("確認の自動 OK は、その確認の番号（asks）付きで送り、送っている間は sending にする", () => {
    const o = office("full");
    const lead = leadId(o);
    const r = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ...say(lead, REVIEW, 20)]);
    const s = sends(r.effects).pop()!;
    expect(s.auto?.kind).toBe("asks");
    const id = s.auto!.ids[0];
    expect(s.answers).toContain(id);
    expect(r.run.asks?.find((a) => a.id === id)).toMatchObject({ kind: "approval", text: "ホームページ（第1版）", file: "site/index.html", state: "sending", auto: true });
    expect(s.text).toContain("OK です");
  });

  it("質問への自動の返事も、その質問の番号付きで送り、質問の行は答えた扱いになる", () => {
    const o = office("full");
    const lead = leadId(o);
    const r = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ...say(lead, QUESTION, 20)]);
    const s = sends(r.effects).pop()!;
    const id = s.auto!.ids[0];
    expect(r.run.asks?.find((a) => a.id === id)).toMatchObject({ kind: "question", state: "sending", auto: true });
    expect(r.run.log.find((m) => m.id === id)).toMatchObject({ kind: "question", answered: true });
  });

  it("利用者が書いた返事・指示には auto を付けない", () => {
    const o = office("full");
    const r = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }]);
    expect(sends(r.effects).every((s) => s.auto === undefined)).toBe(true);
  });
});

describe("engine：send_withdrawn（auto）で利用者の判断待ちへ戻す", () => {
  it("確認：確認の札が戻り、取りまとめ役は待ちになり、通知に「OKを出す」が付く。そのあと OK で進める", () => {
    const o = office("full");
    const lead = leadId(o);
    const r1 = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ...say(lead, REVIEW, 20)]);
    const auto = sends(r1.effects).pop()!.auto!;
    const off = { ...o, autoLevel: "ask" as AutoLevel };
    const r2 = drive(off, r1.run, [{ t: "send_withdrawn", staffId: lead, asks: auto.ids, reason: "auto", at: 40 }]);
    expect(r2.run.approval?.title).toBe("ホームページ（第1版）");
    expect(r2.run.approval?.id).toBe(auto.ids[0]);
    expect(r2.run.staff[lead].status).toBe("waiting");
    expect(r2.run.log.some((m) => m.text.includes("OK を送らずに止めました"))).toBe(true);
    const att = r2.effects.find((e) => e.t === "attention");
    expect(att && att.t === "attention" ? att.ask?.tag : null).toBe(`approval:${r2.run.approval!.id}`);
    // 画面の知らせも通知も、AI の表示名で出る
    const name = agentName(off, off.staff.find((s) => s.id === lead)!);
    expect(att && att.t === "attention" ? att.title : "").toContain(name);
    expect(r2.run.notices[0].text).toContain(name);
    // 待っている間は、作業中の時間を数え続けない
    expect(r2.run.staff[lead].turnAt ?? null).toBeNull();
    expect(sends(r2.effects)).toHaveLength(0);
    const r3 = drive(off, r2.run, [{ t: "approve", ok: true, comment: "", at: 50, approvalId: auto.ids[0] }]);
    expect(r3.run.approval).toBeNull();
    expect(sends(r3.effects)).toHaveLength(1);
    // 同じ確認への2回目の OK は、もう渡さない
    const r4 = drive(off, r3.run, [{ t: "approve", ok: true, comment: "", at: 51, approvalId: auto.ids[0] }]);
    expect(sends(r4.effects)).toHaveLength(0);
  });

  it("確認：もう別の確認を出しているときは上書きせず、取り下げた確認はその後ろに並ぶ", () => {
    const o = office("full");
    const lead = leadId(o);
    const r1 = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ...say(lead, REVIEW, 20)]);
    const auto = sends(r1.effects).pop()!.auto!;
    const other = { id: "a-other", route: "job" as const, kind: "approval" as const, staffId: lead, text: "別の確認", rev: r1.run.jobRev ?? 0, state: "shown" as const, at: 30 };
    const r2 = drive({ ...o, autoLevel: "ask" }, { ...r1.run, asks: [...(r1.run.asks ?? []), other] }, [{ t: "send_withdrawn", staffId: lead, asks: auto.ids, reason: "auto", at: 40 }]);
    expect(r2.run.approval?.id).toBe("a-other");
    expect(r2.run.asks?.find((a) => a.id === auto.ids[0])?.state).toBe("held");
  });

  it("質問：未回答に戻り、利用者の返事待ちになる", () => {
    const o = office("full");
    const lead = leadId(o);
    const r1 = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ...say(lead, QUESTION, 20)]);
    const auto = sends(r1.effects).pop()!.auto!;
    const qid = auto.ids[0];
    const off = { ...o, autoLevel: "ask" as AutoLevel };
    const r2 = drive(off, r1.run, [{ t: "send_withdrawn", staffId: lead, asks: auto.ids, reason: "auto", at: 40 }]);
    expect(r2.run.log.find((m) => m.id === qid)?.answered).toBe(false);
    expect(r2.run.asks?.find((a) => a.id === qid)).toMatchObject({ state: "shown" });
    expect(r2.run.asks?.find((a) => a.id === qid)?.answer).toBeUndefined();
    expect(r2.run.staff[lead].status).toBe("waiting");
    expect(waitingForBoss(r2.run)).toBe(1);
    expect(sends(r2.effects)).toHaveLength(0);
    // 答えてもらわないと進まないので、窓の外にも知らせる
    expect(r2.effects.some((e) => e.t === "attention")).toBe(true);
  });

  it("取り下げる前にその確認・質問が外れていたら（取り消し・停止）、何も戻さず「自動を切った」とも書かない", () => {
    const o = office("full");
    const lead = leadId(o);
    const r1 = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ...say(lead, QUESTION, 20)]);
    const auto = sends(r1.effects).pop()!.auto!;
    const removed = removeAsks(r1.run, new Set(auto.ids));
    const r2 = drive({ ...o, autoLevel: "ask" }, removed, [{ t: "send_withdrawn", staffId: lead, asks: auto.ids, reason: "auto", at: 40 }]);
    expect(r2.run.asks?.some((a) => auto.ids.includes(a.id)) ?? false).toBe(false);
    expect(r2.run.log.find((m) => m.id === auto.ids[0])?.answered).toBe(true);
    expect(r2.run.log.some((m) => m.text.includes("自動を切った"))).toBe(false);
    expect(sends(r2.effects)).toHaveLength(0);
  });

  it("定期の仕事の確認・質問でも、止めたあとは「待っています」と記録に残る", () => {
    for (const text of [REVIEW, QUESTION]) {
      const o = office("full");
      const lead = leadId(o);
      const r1 = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10, routine: { id: "r1", label: "朝の確認", manual: false } }, ...say(lead, text, 20)]);
      const auto = sends(r1.effects).pop()!.auto!;
      const r2 = drive({ ...o, autoLevel: "ask" }, r1.run, [{ t: "send_withdrawn", staffId: lead, asks: auto.ids, reason: "auto", at: 40 }]);
      expect(r2.run.routineResults?.[0]).toMatchObject({ id: "r1", state: "waiting" });
    }
  });

  it("切り替えで自動にした直後の OK も、取り消せる", () => {
    const o = office("ask");
    const lead = leadId(o);
    const r1 = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ...say(lead, REVIEW, 20)]);
    expect(r1.run.approval).not.toBeNull();
    const full = { ...o, autoLevel: "full" as AutoLevel };
    const r2 = drive(full, r1.run, [{ t: "auto", at: 30 }]);
    const auto = sends(r2.effects).pop()!.auto!;
    expect(auto.ids).toEqual([r1.run.approval!.id]);
    const r3 = drive(o, r2.run, [{ t: "send_withdrawn", staffId: lead, asks: auto.ids, reason: "auto", at: 40 }]);
    expect(r3.run.approval?.title).toBe("ホームページ（第1版）");
  });
});

describe("runner：AI の起動し直しを待つ間に自動を切ると、自動の返事は送らない（元の不具合の再現）", () => {
  beforeEach(() => {
    calls.sent = [];
    calls.startGate = null;
    calls.failSend = false;
    calls.sendGate = null;
    localStorage.clear();
  });

  async function setup(level: AutoLevel, provider?: string) {
    let o = office(level);
    if (provider) o = { ...o, staff: o.staff.map((x) => (x.lead ? { ...x, provider } : x)) as Office["staff"] };
    // 答えを渡す送信は、送る前に保存できたときだけ送る（この窓の会話として読み込んでおく）
    expect(saveOffices([o])).toBe(true);
    loadRun(o);
    let run = emptyRun(o);
    const runner = new OfficeRunner({
      getOffice: () => o,
      getRun: () => run,
      setRun: (r) => { run = r; },
      getSettings: () => ({ authMode: "subscription", notifyOnDone: false, autoPreview: false }) as never,
      getLocale: () => "ja",
    });
    const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
    return { runner, flush, lead: leadId(o), get run() { return run; }, setRun: (n: OfficeRun) => { run = n; }, setOffice: (n: Office) => { o = n; }, get office() { return o; } };
  }
  const autoAsk = (run: OfficeRun) => run.asks?.find((a) => a.auto);

  it("切った場合：送らず、確認の札が戻る", async () => {
    const s = await setup("full");
    // 起動していない取りまとめ役に、確認のお願いが届く → 自動の OK を送るために起動し直しを待つ
    s.runner.dispatch({ t: "boss", text: "作って", at: 10 });
    await s.flush();
    calls.startGate?.release();
    await s.flush();
    calls.sent = [];
    for (const i of say(s.lead, REVIEW, 20)) s.runner.dispatch(i);
    // 起動し直しを待っている間（ここでは既に起動済みなので送信の直前）に、自動を切る
    s.setOffice({ ...s.office, autoLevel: "ask" });
    calls.startGate?.release();
    await s.flush();
    expect(calls.sent.some((c) => c.text.includes("OK です"))).toBe(false);
    expect(s.run.approval?.title).toBe("ホームページ（第1版）");
  });

  it("送る直前にその質問が外れていたら（取り消し・停止）、自動の答えを送らず、質問も開き直さない", async () => {
    const s = await setup("full");
    s.runner.dispatch({ t: "boss", text: "作って", at: 10 });
    await s.flush();
    calls.startGate?.release();
    await s.flush();
    calls.sent = [];
    for (const i of say(s.lead, QUESTION, 20)) s.runner.dispatch(i);
    const q = autoAsk(s.run)!;
    expect(q.state).toBe("sending");
    s.setRun(removeAsks(s.run, new Set([q.id])));
    calls.startGate?.release();
    await s.flush();
    expect(calls.sent).toHaveLength(0);
    expect(s.run.log.find((m) => m.id === q.id)?.answered).toBe(true);
    expect(s.run.asks?.some((a) => a.id === q.id) ?? false).toBe(false);
  });

  for (const fail of [false, true]) {
    it(fail ? "完全自動の答えの書き込みに失敗したら、届いたか分からない扱いにして、自動では送り直さない"
      : "完全自動の答えを書き込み終えたら、取りまとめ役の返事で渡し終える", async () => {
      const s = await setup("full");
      s.runner.dispatch({ t: "boss", text: "作って", at: 10 });
      await s.flush();
      calls.startGate?.release();
      await s.flush();
      calls.sent = [];
      calls.failSend = fail;
      for (const i of say(s.lead, QUESTION, 20)) s.runner.dispatch(i);
      const q = autoAsk(s.run)!;
      calls.startGate?.release();
      await s.flush();
      expect(calls.sent.length > 0).toBe(!fail);
      if (fail) {
        expect(s.run.asks?.find((a) => a.id === q.id)?.state).toBe("unknown");
        calls.failSend = false;
        calls.startGate?.release();
        await s.flush();
        expect(calls.sent).toHaveLength(0);
      } else {
        for (const i of say(s.lead, "おすすめの案で進めます。", 30)) s.runner.dispatch(i);
        await s.flush();
        expect(s.run.asks?.some((a) => a.id === q.id) ?? false).toBe(false);
      }
    });
  }

  /** 完全自動の答えを書き込んでいる最中で止めておく（書き込みは始まっていて、まだ終わっていない） */
  async function writing() {
    const s = await setup("full");
    s.runner.dispatch({ t: "boss", text: "作って", at: 10 });
    await s.flush();
    calls.startGate?.release();
    await s.flush();
    calls.sent = [];
    let release = () => {}, reject = (_: Error) => {};
    calls.sendGate = new Promise<void>((r, j) => { release = r; reject = j; });
    for (const i of say(s.lead, QUESTION, 20)) s.runner.dispatch(i);
    const q = autoAsk(s.run)!;
    calls.startGate?.release();
    await s.flush();
    expect(s.run.asks?.find((a) => a.id === q.id)?.state).toBe("sending");
    expect(calls.sent).toHaveLength(0);
    return { s, q, release: async () => { calls.sendGate = null; release(); await s.flush(); },
      fail: async () => { calls.sendGate = null; reject(new Error("書き込みに失敗")); await s.flush(); } };
  }

  it("取り下げていない自動の答えの書き込みが失敗したら、取りまとめ役の失敗として扱い、答えは届いたか分からない扱いで残す", async () => {
    const { s, q, fail } = await writing();
    await fail();
    expect(s.run.staff[s.lead].status).not.toBe("working");
    expect(s.run.asks?.find((a) => a.id === q.id)?.state).toBe("unknown");
    expect(s.run.log.find((m) => m.id === q.id)?.answered).toBe(true);
  });

  it("書き込みの最中にその質問が外れても、書き込み完了の知らせは何も変えない（送り直さない）", async () => {
    const { s, q, release } = await writing();
    s.setRun(removeAsks(s.run, new Set([q.id])));
    await release();
    // 書き込みは既に始まっていたので1回だけ届く（取り消せない）。2回目は無い
    expect(calls.sent).toHaveLength(1);
    expect(s.run.asks?.some((a) => a.id === q.id) ?? false).toBe(false);
    expect(s.run.log.find((m) => m.id === q.id)?.answered).toBe(true);
  });

  it("書き込みの最中に止めたら、答えは届いたか分からない扱いにし、古い書き込みが終わっても送り直さない", async () => {
    const { s, q, release } = await writing();
    s.runner.dispatch({ t: "stop", at: 40 });
    await s.flush();
    expect(s.run.asks?.find((a) => a.id === q.id)?.state).toBe("unknown");
    await release();
    calls.startGate?.release();
    await s.flush();
    expect(calls.sent.filter((c) => c.text.includes("あなたのおすすめの案で進めてください")).length).toBeLessThanOrEqual(1);
    expect(s.run.asks?.find((a) => a.id === q.id)?.state).toBe("unknown");
  });

  it("切らなかった場合：自動の OK を送る（毒味の対＝直しで普段の動きを壊していない）", async () => {
    const s = await setup("full");
    s.runner.dispatch({ t: "boss", text: "作って", at: 10 });
    await s.flush();
    calls.startGate?.release();
    await s.flush();
    calls.sent = [];
    for (const i of say(s.lead, REVIEW, 20)) s.runner.dispatch(i);
    await s.flush();
    expect(calls.sent.some((c) => c.text.includes("OK です"))).toBe(true);
    expect(s.run.approval).toBeNull();
  });

  it("起動し直しを待っている最中に切った場合も、送らない", async () => {
    const s = await setup("full");
    s.runner.dispatch({ t: "boss", text: "作って", at: 10 });
    await s.flush();
    calls.startGate?.release();
    await s.flush();
    // 取りまとめ役の仕事のやり方を変えた＝次の送信で起動し直しになる
    s.setOffice({ ...s.office, staff: s.office.staff.map((x) => (x.lead ? { ...x, manual: `${x.manual}（変更）` } : x)) });
    calls.sent = [];
    calls.startGate = null;
    for (const i of say(s.lead, REVIEW, 20)) s.runner.dispatch(i);
    await s.flush();
    expect(calls.startGate).not.toBeNull(); // 起動し直しを待っている
    s.setOffice({ ...s.office, autoLevel: "ask" });
    calls.startGate!.release();
    await s.flush();
    expect(calls.sent.some((c) => c.text.includes("OK です"))).toBe(false);
    expect(s.run.approval?.title).toBe("ホームページ（第1版）");
  });

  it("決まりを伝言で受け取る AI：送らなかった返事と一緒に決まりを失わず、次の伝言で1回だけ渡す", async () => {
    for (const provider of ["goose", "opencode"]) {
      const s = await setup("full", provider);
      s.runner.dispatch({ t: "boss", text: "作って", at: 10 });
      await s.flush();
      calls.startGate?.release();
      await s.flush();
      s.setOffice({ ...s.office, staff: s.office.staff.map((x) => (x.lead ? { ...x, manual: "新しいやり方で進める" } : x)) });
      calls.sent = [];
      calls.startGate = null;
      for (const i of say(s.lead, REVIEW, 20)) s.runner.dispatch(i);
      await s.flush();
      s.setOffice({ ...s.office, autoLevel: "ask" });
      calls.startGate!.release();
      await s.flush();
      expect(calls.sent, provider).toHaveLength(0);
      expect(s.run.approval, provider).not.toBeNull();
      const rules = (from: number) => calls.sent.slice(from).filter((c) => c.text.includes("新しいやり方で進める")).length;
      const previous = calls.startGate;
      s.runner.dispatch({ t: "approve", ok: true, comment: "", at: 50, approvalId: s.run.approval!.id });
      await s.flush();
      // 許可範囲を変更したので、前の許可を持つ実行先は再利用しない。
      expect(calls.startGate, provider).not.toBe(previous);
      expect(calls.sent, provider).toHaveLength(0);
      calls.startGate!.release();
      await s.flush();
      expect(calls.sent, provider).toHaveLength(1);
      expect(rules(0), provider).toBe(1);
      for (const i of say(s.lead, "進めました。", 60)) s.runner.dispatch(i);
      s.runner.dispatch({ t: "boss", text: "続けて", at: 70 });
      await s.flush();
      expect(calls.sent, provider).toHaveLength(2);
      expect(rules(1), provider).toBe(0);
    }
  });
  // Codex の確認（d9ce57ef）：起動し直しを待つ間に宛先の仕事の版が進んだら（取り消し・付け替え）、利用者の OK も送らない
  for (const moved of [false, true]) {
    it(moved ? "利用者の OK も、起動し直しを待つ間に宛先の仕事の版が進んだら送らず、どの AI にも渡さない"
      : "利用者の OK を、起動し直しのあとに送る（毒味の対）", async () => {
      const s = await setup("ask");
      s.runner.dispatch({ t: "boss", text: "作って", at: 10 });
      await s.flush();
      calls.startGate?.release();
      await s.flush();
      for (const i of say(s.lead, REVIEW, 20)) s.runner.dispatch(i);
      await s.flush();
      const id = s.run.approval!.id;
      // 取りまとめ役の仕事のやり方を変えた＝次の送信で起動し直しになる
      s.setOffice({ ...s.office, staff: s.office.staff.map((x) => (x.lead ? { ...x, manual: `${x.manual}（変更）` } : x)) });
      calls.sent = [];
      calls.startGate = null;
      expect(s.runner.answerApproval(id, true, "")).toBe(true);
      await s.flush();
      expect(calls.startGate).not.toBeNull();
      if (moved) s.setRun({ ...s.run, jobRev: (s.run.jobRev ?? 0) + 1 });
      calls.startGate!.release();
      await s.flush();
      expect(calls.sent.some((c) => c.text.includes("OK です"))).toBe(!moved);
      if (moved) {
        expect(s.run.asks?.some((a) => a.id === id) ?? false).toBe(false);
        expect(s.run.approval).toBeNull();
      }
    });
  }

  // Codex の確認（d9ce57ef）：同じ仕事のほかの答えを待つ（その場では渡さない）OK も、保存できてから受け付ける
  for (const saved of [true, false]) {
    it(saved ? "その場で渡さない OK も、保存できれば受け付けて、開き直しても残る（毒味の対）"
      : "その場で渡さない OK は、保存できなければ受け付けず（false）、確認は開いたまま", async () => {
      const s = await setup("ask");
      s.runner.dispatch({ t: "boss", text: "作って", at: 10 });
      await s.flush();
      calls.startGate?.release();
      await s.flush();
      for (const i of say(s.lead, `${REVIEW}\n${QUESTION}`, 20)) s.runner.dispatch(i);
      await s.flush();
      const id = s.run.approval!.id;
      expect(s.run.asks?.some((a) => a.kind === "question" && a.state === "held")).toBe(true);
      if (!saved) localStorage.setItem("unicrew.projects.run.v1." + s.office.id, "別の窓が書いた会話");
      calls.sent = [];
      const before = s.run;
      expect(s.runner.answerApproval(id, true, "")).toBe(saved);
      await s.flush();
      expect(calls.sent).toHaveLength(0);
      if (saved) {
        expect(s.run.asks?.find((a) => a.id === id)?.state).toBe("answered");
        expect(loadRun(s.office).asks?.find((a) => a.id === id)?.state).toBe("answered");
      } else {
        expect(s.run).toBe(before);
        expect(s.run.approval?.id).toBe(id);
      }
    });
  }
});
