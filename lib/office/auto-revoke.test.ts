/**
 * 完全自動の返事（利用者の代わりの OK・おすすめで進めて）を、送る直前に自動が切られていたら送らない。
 * 2026-11-22 に直した不具合：取りまとめ役の AI を起動し直す数秒のあいだに自動を切ると、
 * 順番待ちだった自動の返事がそのまま送られ、切ったあとに1回だけ先へ進んでいた。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  sent: [] as { sid: string; text: string }[],
  startGate: null as null | { release: () => void },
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
    calls.sent.push({ sid, text });
  },
}));
vi.mock("../attention", () => ({
  listenAttentionActions: async () => () => {},
  reportWorkDone: async () => {},
}));
vi.mock("../preview-window", () => ({ openPreviewSession: async () => {} }));

import { agentName } from "./agents";
import { emptyRun, step, waitingForBoss } from "./engine";
import { autoReplyAllowed, OfficeRunner } from "./runner";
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

describe("engine：自動の返事には、元の確認・質問を持たせる", () => {
  it("確認の自動 OK は auto（approval）付きで送る", () => {
    const o = office("full");
    const lead = leadId(o);
    const r = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ...say(lead, REVIEW, 20)]);
    const s = sends(r.effects).pop()!;
    expect(s.auto?.kind).toBe("approval");
    expect(s.auto?.kind === "approval" ? s.auto.approval.title : null).toBe("ホームページ（第1版）");
    expect(s.auto?.kind === "approval" ? s.auto.approval.file : null).toBe("site/index.html");
  });

  it("質問への自動の返事は auto（answer）付きで送り、どの質問かを持つ", () => {
    const o = office("full");
    const lead = leadId(o);
    const r = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ...say(lead, QUESTION, 20)]);
    const s = sends(r.effects).pop()!;
    expect(s.auto?.kind).toBe("answer");
    const qid = s.auto?.kind === "answer" ? s.auto.questionId : null;
    expect(r.run.log.find((m) => m.id === qid)?.kind).toBe("question");
  });

  it("利用者が書いた返事・指示には auto を付けない", () => {
    const o = office("full");
    const r = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }]);
    expect(sends(r.effects).every((s) => s.auto === undefined)).toBe(true);
  });
});

describe("engine：auto_revoked で利用者の判断待ちへ戻す", () => {
  it("確認：確認の札が戻り、取りまとめ役は待ちになり、通知に「OKを出す」が付く。そのあと OK で進める", () => {
    const o = office("full");
    const lead = leadId(o);
    const r1 = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ...say(lead, REVIEW, 20)]);
    const auto = sends(r1.effects).pop()!.auto!;
    const off = { ...o, autoLevel: "ask" as AutoLevel };
    const r2 = drive(off, r1.run, [{ t: "auto_revoked", staffId: lead, auto, at: 40 }]);
    expect(r2.run.approval?.title).toBe("ホームページ（第1版）");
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
    const r3 = drive(off, r2.run, [{ t: "approve", ok: true, comment: "", at: 50 }]);
    expect(r3.run.approval).toBeNull();
    expect(sends(r3.effects)).toHaveLength(1);
  });

  it("確認：もう別の確認を待っているときは上書きしない", () => {
    const o = office("full");
    const lead = leadId(o);
    const r1 = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ...say(lead, REVIEW, 20)]);
    const auto = sends(r1.effects).pop()!.auto!;
    const other = { id: "a-other", staffId: lead, title: "別の確認", body: "", file: null, at: 30 };
    const r2 = drive({ ...o, autoLevel: "ask" }, { ...r1.run, approval: other }, [{ t: "auto_revoked", staffId: lead, auto, at: 40 }]);
    expect(r2.run.approval?.id).toBe("a-other");
  });

  it("質問：未回答に戻り、利用者の返事待ちになる", () => {
    const o = office("full");
    const lead = leadId(o);
    const r1 = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10 }, ...say(lead, QUESTION, 20)]);
    const auto = sends(r1.effects).pop()!.auto!;
    const qid = auto.kind === "answer" ? auto.questionId : null;
    const off = { ...o, autoLevel: "ask" as AutoLevel };
    const r2 = drive(off, r1.run, [{ t: "auto_revoked", staffId: lead, auto, at: 40 }]);
    expect(r2.run.log.find((m) => m.id === qid)?.answered).toBe(false);
    expect(r2.run.staff[lead].status).toBe("waiting");
    expect(waitingForBoss(r2.run)).toBe(1);
    expect(sends(r2.effects)).toHaveLength(0);
    // 答えてもらわないと進まないので、窓の外にも知らせる
    expect(r2.effects.some((e) => e.t === "attention")).toBe(true);
  });

  it("定期の仕事の確認・質問でも、止めたあとは「待っています」と記録に残る", () => {
    for (const text of [REVIEW, QUESTION]) {
      const o = office("full");
      const lead = leadId(o);
      const r1 = drive(o, emptyRun(o), [{ t: "boss", text: "作って", at: 10, routine: { id: "r1", label: "朝の確認", manual: false } }, ...say(lead, text, 20)]);
      const auto = sends(r1.effects).pop()!.auto!;
      const r2 = drive({ ...o, autoLevel: "ask" }, r1.run, [{ t: "auto_revoked", staffId: lead, auto, at: 40 }]);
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
    expect(auto.kind).toBe("approval");
    const r3 = drive(o, r2.run, [{ t: "auto_revoked", staffId: lead, auto, at: 40 }]);
    expect(r3.run.approval?.title).toBe("ホームページ（第1版）");
  });
});

describe("runner：AI の起動し直しを待つ間に自動を切ると、自動の返事は送らない（元の不具合の再現）", () => {
  beforeEach(() => {
    calls.sent = [];
    calls.startGate = null;
  });

  async function setup(level: AutoLevel, provider?: string) {
    let o = office(level);
    if (provider) o = { ...o, staff: o.staff.map((x) => (x.lead ? { ...x, provider } : x)) as Office["staff"] };
    let run = emptyRun(o);
    const runner = new OfficeRunner({
      getOffice: () => o,
      getRun: () => run,
      setRun: (r) => { run = r; },
      getSettings: () => ({ authMode: "subscription", notifyOnDone: false, autoPreview: false }) as never,
      getLocale: () => "ja",
    });
    const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
    return { runner, flush, lead: leadId(o), get run() { return run; }, setOffice: (n: Office) => { o = n; }, get office() { return o; } };
  }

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
      s.runner.dispatch({ t: "approve", ok: true, comment: "", at: 50 });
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
});
