// @vitest-environment node
/**
 * 道具を使う前に書いた依頼の合図を、黙って捨てない・勝手にも送らない。
 * 2026-12-20 実際の会話で、取りまとめ役が「[[依頼:…]]」を書いた直後に道具（確認のコマンド）を使い、
 * その後の文だけが読まれたため、依頼が相手に届かなかった。取りまとめ役は「いま見てもらっています」と答え、
 * 画面は「完了」のままだった。
 * 送るのは最後の文に書かれた依頼だけ（後で取り消した・宛先を直した依頼を誤って送らない）。
 * 送っていない依頼は、画面と取りまとめ役に知らせ、取りまとめ役に確かめてもらう。
 */
import { describe, expect, it } from "vitest";
import { agentAddress } from "./agents";
import { lastDelegation } from "./delegated-task";
import { emptyRun, step } from "./engine";
import { acknowledgeReport } from "./task-wait";
import { recordRoutineStep } from "./routine-history";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { ProviderTask } from "./provider-tasks";
import type { OfficeAgentEvent, OfficeEffect, OfficeInput } from "./types";

function world() {
  const office = buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験", workspace: "D:/work", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  lead.provider = "claude";
  const [a, b] = office.staff.filter((s) => !s.lead);
  let run = emptyRun(office);
  const effects: OfficeEffect[] = [];
  const send = (input: OfficeInput) => {
    const r = step(run, office, input, "ja");
    run = r.run;
    effects.push(...r.effects);
    return r;
  };
  const say = (...evs: OfficeAgentEvent[]) => evs.forEach((ev, i) => send({ t: "agent", staffId: lead.id, ev, at: 10 + i }));
  const member = (id: string, text: string) => {
    send({ t: "agent", staffId: id, ev: { kind: "assistant_text", text }, at: 50 });
    send({ t: "agent", staffId: id, ev: END, at: 51 });
  };
  send({ t: "boss", text: "頼む", at: 2 });
  send({ t: "started", staffId: lead.id });
  return {
    office, lead, a, b, send, say, member, get run() { return run; }, setRun: (next: typeof run) => { run = next; },
    // 実際に送る文（アプリが添える事実を、送る直前と同じ順につないだもの）
    sentTo: (id: string) => effects.flatMap((e) => (e.t === "send" && e.staffId === id ? [[e.before, e.text, e.after].filter(Boolean).join("\n\n")] : [])),
    raw: (id: string) => effects.flatMap((e) => (e.t === "send" && e.staffId === id ? [e] : [])),
    inbox: (id: string) => (run.threads?.[id] ?? []).filter((t) => t.role === "in").map((t) => t.text),
    notices: () => run.log.filter((m) => m.kind === "system" && m.text.includes("送っていません")).map((m) => m.text),
  };
}

const tool = (id: string): OfficeAgentEvent[] => [
  { kind: "tool_use", tool_use_id: id, tool_name: "Bash", tool_input: { command: "git status" } },
  { kind: "tool_result", tool_use_id: id, content: "clean", is_error: false },
];
const END: OfficeAgentEvent = { kind: "result", subtype: "success", usage: { input_tokens: 5, output_tokens: 2 } };
const ask = (to: string, body: string) => `[[依頼:${to}]]\n${body}\n[[/依頼]]`;
const UNSENT = "誰にも送っていません";

// 第43回の指摘1：担当の報告を待つ間（道具で非同期に頼んだ）の返事の確認・質問を黙って捨てない。
// 2026-12-22〜：その仕事の確認・質問としてすぐ利用者に出し（run.asks）、答えを先に取りまとめ役へ渡す。報告はその番のあとで渡す。完了は報告を待つ
describe("担当の報告を待つ間の返事の確認・質問・完了", () => {
  const begin = (w: ReturnType<typeof world>) => {
    w.say({ kind: "assistant_text", text: "頼みます。" }, ...tool("t1"));
    w.send({ t: "delegate", address: agentAddress(w.a), text: "README の見出しを数えて", at: 30 });
  };
  const openQuestions = (w: ReturnType<typeof world>) => w.run.log.filter((m) => m.kind === "question" && !m.answered);

  for (const parallel of [false, true]) {
    for (const kind of ["確認", "質問"] as const) {
      it(`${parallel ? "受け付けを使う" : "受け付けを使わない"}会話で、${kind}はその仕事の${kind}としてすぐ出し、答えを先に渡して、報告はあとで渡す（同じ返事の依頼は送らない）`, () => {
        const w = world();
        if (parallel) w.setRun({ ...w.run, parallel: true });
        begin(w);
        const body = kind === "質問" ? "[[質問]]見出しは3つと5つのどちらにしますか？[[/質問]]" : "[[確認:見出し案]]見出しを3案にしました（ファイル: README.md）[[/確認]]";
        w.say({ kind: "assistant_text", text: `案Aで進めます。${body}\n${ask(agentAddress(w.b), "見出しを英訳して")}` }, END);
        const shown = w.run.asks?.find((q) => q.state === "shown");
        expect(shown).toMatchObject({ route: "job", kind: kind === "質問" ? "question" : "approval" });
        if (kind === "質問") expect(openQuestions(w)).toHaveLength(1);
        else expect(w.run.approval).toMatchObject({ title: "見出し案" });
        expect(w.run.awaiting).toEqual([w.a.id]);
        expect(w.sentTo(w.b.id)).toHaveLength(0);
        const sent = w.sentTo(w.lead.id).length;
        if (kind === "質問") w.send({ t: "boss", text: "5つにしてください", at: 40, askId: shown!.id });
        else w.send({ t: "approve", ok: true, comment: "", at: 40, approvalId: shown!.id });
        expect(w.sentTo(w.lead.id)).toHaveLength(sent + 1);
        expect(w.sentTo(w.lead.id).at(-1)).toContain(kind === "質問" ? "5つにしてください" : "「見出し案」は OK です");
        expect(openQuestions(w)).toHaveLength(0);
        expect(w.run.approval).toBeNull();
        // 同じ答えを2回目に送っても、もう渡さない
        if (kind === "質問") w.send({ t: "boss", text: "5つにしてください", at: 41, askId: shown!.id });
        else w.send({ t: "approve", ok: true, comment: "", at: 41, approvalId: shown!.id });
        expect(w.sentTo(w.lead.id)).toHaveLength(sent + 1);
        // 担当の報告は、答えを読んだ番が終わってから渡す
        w.say({ kind: "assistant_text", text: "その方針で進めます。" }, END);
        w.member(w.a.id, "見出しは5件です。");
        expect(w.sentTo(w.lead.id).at(-1)).toContain("見出しは5件です。");
        expect(w.sentTo(w.lead.id).filter((s) => s.includes("見出しは5件です。"))).toHaveLength(1);
      });
    }
  }

  it("完了の合図は報告を受け取るまで待つ（確認・質問が無ければ知らせも付けない）", () => {
    const w = world();
    begin(w);
    w.say({ kind: "assistant_text", text: "まとめました。[[完了]]" }, END);
    expect(w.run.approval).toBeNull();
    expect(openQuestions(w)).toHaveLength(0);
    expect(w.run.asks ?? []).toEqual([]);
    expect(w.run.awaiting).toEqual([w.a.id]);
    expect(w.run.staff[w.lead.id].bubble).toContain("報告を待って");
  });
});

describe("道具の前に書いた依頼", () => {
  it("最後の文で書き直されなければ送らず、画面に出し、取りまとめ役に確かめてもらう（完了にしない）", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: `監査を頼みます。\n\n${ask(agentAddress(w.a), "続きの3回分を見てください")}` },
      ...tool("t1"),
      { kind: "assistant_text", text: "続きの3回分を、いま見てもらっています。[[完了]]" }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(0);
    expect(w.inbox(w.a.id)).toHaveLength(0);
    expect(w.run.awaiting).toEqual([]);
    expect(w.notices()).toHaveLength(1);
    expect(w.notices()[0]).toContain(w.run.staff[w.a.id] ? "Claude" : "");
    // 完了にせず、取りまとめ役に送っていないことを伝える
    expect(w.run.staff[w.lead.id].status).toBe("working");
    expect(w.run.busy).toBe(true);
    expect(w.sentTo(w.lead.id).at(-1)).toContain(UNSENT);
    // 取りまとめ役が返事の最後に書き直せば、1回だけ届く
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "続きの3回分を見てください") }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(1);
    expect(w.run.awaiting).toEqual([w.a.id]);
  });

  it("書いた後で取りやめた依頼は送らない（同じ返事の中で計画を変えた）", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "全部作り直してください") }, ...tool("t1"),
      { kind: "assistant_text", text: "確認したところ作り直しは不要でした。依頼はしません。" }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(0);
    // 取りまとめ役に確かめてもらい、取りまとめ役が頼まないと答えれば、そのまま利用者の番になる
    w.say({ kind: "assistant_text", text: "送っていません。作り直しは不要なので頼みません。" }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(0);
    expect(w.run.staff[w.lead.id].status).toBe("idle");
  });

  it("別の宛先へ直した依頼は、直した先にだけ届く", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "表を作る") }, ...tool("t1"),
      { kind: "assistant_text", text: ask(agentAddress(w.b), "表を作る") }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(0);
    expect(w.sentTo(w.b.id)).toHaveLength(1);
    expect(w.run.awaiting).toEqual([w.b.id]);
    // 送っていない A への依頼は、B の報告と一緒に取りまとめ役へ知らせる（1回だけ）
    expect(w.notices()).toHaveLength(1);
    w.member(w.b.id, "表を作りました。");
    const back = w.sentTo(w.lead.id).at(-1)!;
    expect(back).toContain(UNSENT);
    expect(back).toContain("表を作りました。");
    expect(w.run.unsentNote).toBeUndefined();
  });

  it("同じ依頼を道具の後にもう一度書いたら、1回だけ届き、知らせは出さない", () => {
    const w = world();
    const same = ask(agentAddress(w.a), "F5とF9を直してください");
    w.say({ kind: "assistant_text", text: same }, ...tool("t1"), { kind: "assistant_text", text: same }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(1);
    expect(w.notices()).toHaveLength(0);
    expect(w.run.unsentNote).toBeUndefined();
  });

  it("同じ相手へ書き直した依頼は後のほうだけ届き、前のほうは送っていないと知らせる", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "古い頼み") }, ...tool("t1"),
      { kind: "assistant_text", text: ask(agentAddress(w.a), "新しい頼み") }, END);
    const sent = w.sentTo(w.a.id).join("\n");
    expect(sent).toContain("新しい頼み");
    expect(sent).not.toContain("古い頼み");
    expect(w.notices()).toHaveLength(1);
    w.member(w.a.id, "やりました。");
    expect(w.sentTo(w.lead.id).at(-1)).toContain("「古い頼み」");
  });

  it("同じ相手への別の依頼を最後の文に書いても、前の依頼を黙って捨てない", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "README.md の誤字を探す") }, ...tool("t1"),
      { kind: "assistant_text", text: ask(agentAddress(w.a), "CHANGELOG.md の日付を照合する") }, END);
    expect(w.sentTo(w.a.id).join("\n")).not.toContain("README.md");
    expect(w.notices()).toHaveLength(1);
    w.member(w.a.id, "照合しました。");
    expect(w.sentTo(w.lead.id).at(-1)).toContain("README.md の誤字を探す");
  });

  it("最後の文で利用者に確認を求めたら、先に書いた依頼は送らず確認を出す", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "docs/guide.md の見出しを直す") }, ...tool("t1"),
      { kind: "assistant_text", text: "[[確認:先に対象を確認]]\n対象が docs/guide.md で良いですか？\n[[/確認]]" }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(0);
    expect(w.run.approval?.title).toBe("先に対象を確認");
    // 利用者の答えと一緒に、送っていないことを取りまとめ役へ伝える
    w.send({ t: "approve", ok: true, comment: "", at: 30 });
    const back = w.sentTo(w.lead.id).at(-1)!;
    expect(back).toContain(UNSENT);
    expect(back).toContain("OK");
    expect(w.sentTo(w.a.id)).toHaveLength(0);
  });

  it("囲みの中に例として書いた依頼は控えない", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: "書き方の例：\n```\n" + ask(agentAddress(w.a), "例です") + "\n```" }, ...tool("t1"),
      { kind: "assistant_text", text: "以上です。" }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(0);
    expect(w.notices()).toHaveLength(0);
    expect(w.run.staff[w.lead.id].status).toBe("idle");
  });

  it("失敗で終わった・止めた・許可を断って止まった返事では、送らず、聞き直しもしない", () => {
    for (const end of ["failed", "stop", "denied"] as const) {
      const w = world();
      w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "頼み") }, ...tool("t1"));
      if (end === "failed") w.say({ kind: "result", subtype: "error_during_execution" });
      else if (end === "stop") w.send({ t: "stop", at: 30 });
      else {
        w.say({ kind: "permission_request", request_id: "r", tool_name: "Bash", input: { command: "rm -rf old" } });
        w.send({ t: "permission", askId: w.run.permissions[0].id, allow: false, at: 20 });
        w.say({ kind: "result", subtype: "interrupted" });
      }
      expect(w.run.staff[w.lead.id].carried, end).toBeUndefined();
      expect(w.sentTo(w.a.id), end).toHaveLength(0);
      expect(w.sentTo(w.lead.id).some((x) => x.includes(UNSENT)), end).toBe(false);
      // 次の返事に持ち越さない
      w.send({ t: "boss", text: "次の話", at: 40 });
      w.send({ t: "started", staffId: w.lead.id });
      w.say({ kind: "assistant_text", text: "わかりました。" }, END);
      expect(w.sentTo(w.a.id), end).toHaveLength(0);
      expect(w.notices(), end).toHaveLength(0);
    }
  });

  it("聞き直すのは1回だけ。また道具の前に書いたら、画面に残して利用者の番にする", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "頼み") }, ...tool("t1"), { kind: "assistant_text", text: "頼みました。" }, END);
    const asked = w.sentTo(w.lead.id).length;
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "頼み") }, ...tool("t2"), { kind: "assistant_text", text: "頼みました。" }, END);
    expect(w.sentTo(w.lead.id)).toHaveLength(asked);
    expect(w.sentTo(w.a.id)).toHaveLength(0);
    expect(w.notices()).toHaveLength(2);
    expect(w.run.staff[w.lead.id].status).toBe("idle");
    // 利用者が話せば、また確かめてもらえる
    w.send({ t: "boss", text: "頼んで", at: 60 });
    w.send({ t: "started", staffId: w.lead.id });
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "頼み") }, ...tool("t3"), { kind: "assistant_text", text: "頼みました。" }, END);
    expect(w.sentTo(w.lead.id).at(-1)).toContain(UNSENT);
  });

  it("裏の処理を始めた返事の依頼も控え、結果が届いた返事で書き直されなければ知らせる", () => {
    const w = world();
    const task: ProviderTask = { id: "b1", run: "current", command: true, ambient: false };
    w.say({ kind: "provider_tasks", tasks: [task] },
      { kind: "assistant_text", text: ask(agentAddress(w.a), "結果を待ってから見てください") }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(0);
    expect(w.run.staff[w.lead.id].carried).toHaveLength(1);
    w.say({ kind: "provider_tasks", tasks: [] }, { kind: "assistant_text", text: "処理が終わりました。" }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(0);
    expect(w.sentTo(w.lead.id).at(-1)).toContain(UNSENT);
  });

  it("利用者の発言には、ほかの AI への依頼の状態を添える（記録に無い仕事を作業中と答えないため）", () => {
    const w = world();
    // 依頼が1件も無いうちは何も添えない
    expect(w.sentTo(w.lead.id).at(-1)).toBe("【利用者から】\n頼む");
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "見てください") }, END);
    w.member(w.a.id, "見ました。");
    w.say({ kind: "assistant_text", text: "まとめました。[[完了]]" }, END);
    w.send({ t: "boss", text: "完了になってるけど今なにが動いてるの？", at: 80 });
    const text = w.sentTo(w.lead.id).at(-1)!;
    expect(text.startsWith("【利用者から】\n完了になってるけど今なにが動いてるの？")).toBe(true);
    expect(text).toContain("【アプリの記録");
    expect(text).toContain("報告済み");
    expect(text).toContain("いま作業中の依頼はありません。");
    // 画面の記録には添えない
    expect(w.run.log.filter((m) => m.kind === "boss").at(-1)?.text).toBe("完了になってるけど今なにが動いてるの？");
    // 本文そのものは変えない（添付・共有・再開の照合は利用者の原文で行うため。2026-12-20 第37回の指摘）
    const last = w.raw(w.lead.id).at(-1)!;
    expect(last.t === "send" && last.text).toBe("【利用者から】\n完了になってるけど今なにが動いてるの？");
  });

  it("書いた後に道具（delegate_task）で同じ依頼を始めていれば、送っていないとは言わない", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "README の見出しを数えて") }, ...tool("t1"));
    w.send({ t: "delegate", address: agentAddress(w.a), text: "README の見出しを数えて", at: 30 });
    expect(w.inbox(w.a.id)).toEqual(["README の見出しを数えて"]);
    w.say({ kind: "assistant_text", text: "頼みました。" }, END);
    expect(w.notices()).toHaveLength(0);
    w.member(w.a.id, "見出しは5件です。");
    expect(w.sentTo(w.lead.id).at(-1)).not.toContain(UNSENT);
    expect(w.inbox(w.a.id)).toHaveLength(1);
  });

  it("道具の出来事より先に依頼の受け付けが届いても（届く順が前後しても）、送っていないとは言わない（第38回の指摘）", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "README の目次を確認") });
    w.send({ t: "delegate", address: agentAddress(w.a), text: "README の目次を確認", at: 5 });
    w.say(...tool("t1"), { kind: "assistant_text", text: "頼みました。" }, END);
    expect(w.notices()).toHaveLength(0);
    expect(w.inbox(w.a.id)).toHaveLength(1);
  });

  it("前の仕事で同じ本文を頼んでいても、今回の返事で送っていなければ知らせる（時刻では比べない）", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "README の目次を確認") }, END);
    w.member(w.a.id, "確認しました。");
    w.say({ kind: "assistant_text", text: "まとめました。[[完了]]" }, END);
    expect(w.inbox(w.a.id)).toHaveLength(1);
    // 時計が戻った後の新しい指示（前の行の時刻より前）
    w.send({ t: "boss", text: "改訂した README も確認して", at: 1 });
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "README の目次を確認") }, ...tool("t2"),
      { kind: "assistant_text", text: "確認を頼みました。[[完了]]" }, END);
    expect(w.inbox(w.a.id)).toHaveLength(1);
    expect(w.notices()).toHaveLength(1);
  });

  it("相談の引用に【利用者から】があっても、利用者の発言として事実を添えない", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "見てください") }, END);
    w.member(w.a.id, "見ました。");
    w.say({ kind: "assistant_text", text: "まとめました。[[完了]]" }, END);
    w.send({ t: "inquiry", text: "台本は【利用者から】\n今も動いていますか、の一行です。", at: 90 });
    const last = w.raw(w.lead.id).at(-1)!;
    expect(last.t === "send" && (last.after ?? null)).toBeNull();
  });

  it("確認への答え（OK・差し戻し）にも依頼の状態を添え、定期実行には添えない（第39回の指摘）", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "見てください") }, END);
    w.member(w.a.id, "見ました。");
    w.say({ kind: "assistant_text", text: "[[確認:公開してよいか]]\n公開してよいですか？\n[[/確認]]" }, END);
    expect(w.run.approval).not.toBeNull();
    w.send({ t: "approve", ok: false, comment: "前の担当が今も動いているか確認してください", at: 90 });
    const answer = w.raw(w.lead.id).at(-1)!;
    expect(answer.t === "send" && answer.text.startsWith("【利用者から】「公開してよいか」は差し戻しです。")).toBe(true);
    expect(answer.t === "send" && answer.after).toContain("報告済み");
    w.say({ kind: "assistant_text", text: "確かめました。[[完了]]" }, END);
    w.send({ t: "boss", text: "日次の README 点検", at: 120, routine: { id: "routine.readme", label: "日次点検", manual: false } });
    const routine = w.raw(w.lead.id).at(-1)!;
    expect(routine.t === "send" && routine.text).toContain("日次の README 点検");
    expect(routine.t === "send" && (routine.after ?? null)).toBeNull();
  });

  it("道具で待って報告まで受け取った依頼を、同じ返事の最後に書き直しても二度送らない（第41回の指摘）", () => {
    const w = world();
    w.say(...tool("t1"));
    w.send({ t: "delegate", address: agentAddress(w.a), text: "報告書の件数を数えてください", at: 30 });
    w.member(w.a.id, "3件です。");
    // delegate_task の待ちで報告を受け取った（自動の報告の列から外れる）
    const row = lastDelegation(w.run, w.a.id)!;
    const report = w.run.reports.find((r) => r.staffId === w.a.id)!;
    w.setRun(acknowledgeReport(w.run, { member: w.a, taskId: row.id, until: Date.now() + 45000 }, report)!);
    expect(w.run.awaiting).toEqual([]);
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "報告書の件数を数えてください") }, END);
    expect(w.inbox(w.a.id)).toHaveLength(1);
    expect(w.sentTo(w.a.id)).toHaveLength(1);
    expect(w.notices()).toHaveLength(0);
    // 黙って捨てない：もう一度頼みたかった場合に気づけるよう、送らなかったことを画面に残す（第42回の指摘）
    expect(w.run.log.filter((m) => m.kind === "system" && m.text.includes("重ねては送りませんでした"))).toHaveLength(1);
    // 知らせは返事の前に入れ、会話の最後は取りまとめ役の返事のまま（「直前の返事」を使う機能を壊さない・第43回の指摘）
    expect(w.run.log.at(-1)).toMatchObject({ kind: "lead", staffId: w.lead.id });
  });

  it("目標で、送り済みの依頼を書き直して [[完了]] と書いたら、目標を完了にする（第43回の指摘）", () => {
    const w = world();
    w.office.autoLevel = "ask";
    w.say({ kind: "assistant_text", text: "了解しました。" }, END);
    w.send({ t: "goal", change: { action: "set", objective: "件数を数えて確定する。", budget: 25000 }, at: 20 });
    w.send({ t: "started", staffId: w.lead.id });
    w.say(...tool("t1"));
    w.send({ t: "delegate", address: agentAddress(w.a), text: "報告書の件数を数えてください", at: 30 });
    w.member(w.a.id, "3件です。");
    const row = lastDelegation(w.run, w.a.id)!;
    const report = w.run.reports.find((r) => r.staffId === w.a.id)!;
    w.setRun(acknowledgeReport(w.run, { member: w.a, taskId: row.id, until: Date.now() + 45000 }, report)!);
    w.say({ kind: "assistant_text", text: "3件と確認した。表の3件と一致。\n" + ask(agentAddress(w.a), "報告書の件数を数えてください") + "\n[[完了]]" }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(1);
    expect(w.run.localGoal?.status).toBe("complete");
  });

  it("送り済みの依頼の書き直しだけなら、同じ返事の確認を出す（止まらない・第42回の指摘）", () => {
    const w = world();
    w.say(...tool("t1"));
    w.send({ t: "delegate", address: agentAddress(w.a), text: "報告書の件数を数えてください", at: 30 });
    w.member(w.a.id, "3件です。");
    const row = lastDelegation(w.run, w.a.id)!;
    const report = w.run.reports.find((r) => r.staffId === w.a.id)!;
    w.setRun(acknowledgeReport(w.run, { member: w.a, taskId: row.id, until: Date.now() + 45000 }, report)!);
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "報告書の件数を数えてください") + "\n[[確認:集計結果]]\nこの結果で確定しますか？\n[[/確認]]" }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(1);
    expect(w.run.approval?.title).toBe("集計結果");
    expect(w.run.staff[w.lead.id].status).toBe("waiting");
  });

  it("確認に答えた後の、新しい送っていない依頼はもう一度聞き直す（第41回の指摘）", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "報告書の件数を数えてください") }, ...tool("t1"),
      { kind: "assistant_text", text: "[[確認:集計範囲]]\n今月分だけでよいですか？\n[[/確認]]" }, END);
    expect(w.run.approval).not.toBeNull();
    // 確認の答えと一緒に、送っていない知らせが取りまとめ役へ渡る（1回目）
    w.send({ t: "approve", ok: true, comment: "今月分だけ", at: 60 });
    expect(w.sentTo(w.lead.id).at(-1)).toContain(UNSENT);
    // 利用者の新しい発言を挟まず、次の確認に答える
    w.say({ kind: "assistant_text", text: "送っていませんでした。[[確認:対象]]\n報告書フォルダでよいですか？\n[[/確認]]" }, END);
    expect(w.run.approval).not.toBeNull();
    w.send({ t: "approve", ok: true, comment: "", at: 90 });
    const before = w.sentTo(w.lead.id).length;
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "報告書の今月分の件数を数えてください") }, ...tool("t2"),
      { kind: "assistant_text", text: "担当に依頼しました。[[完了]]" }, END);
    // 完了にせず、取りまとめ役に聞き直す
    expect(w.sentTo(w.lead.id).length).toBe(before + 1);
    expect(w.sentTo(w.lead.id).at(-1)).toContain("報告書の今月分");
    expect(w.run.staff[w.lead.id].status).toBe("working");
  });

  it("定期実行の返事の後に「送っていません」が続いても、結果は返事を指す（第41回の指摘）", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: "了解です。" }, END);
    const before = w.run;
    const input = { t: "agent" as const, staffId: w.lead.id, ev: END, at: 99 };
    const started = { ...before, routineResults: [{ id: "routine.morning", label: "朝の集計", manual: false, startedAt: 1, updatedAt: 1, state: "running" as const }],
      staff: { ...before.staff, [w.lead.id]: { ...before.staff[w.lead.id], status: "working" as const } } };
    const reply = { id: "m-reply", kind: "lead" as const, staffId: w.lead.id, text: "集計結果は3件です。", at: 98 };
    const notice = { id: "m-notice", kind: "system" as const, staffId: null, text: "送っていません", at: 99 };
    const after = { ...started, log: [...started.log, reply, notice],
      staff: { ...started.staff, [w.lead.id]: { ...started.staff[w.lead.id], status: "idle" as const } } };
    const out = recordRoutineStep(started, after, input, w.lead.id, false);
    expect(out.routineResults?.[0]).toMatchObject({ state: "replied", messageId: "m-reply" });
  });

  it("ほかの AI の報告を待っている間に最後の文で書いた依頼は送られないので、送っていないと知らせる", () => {
    const w = world();
    w.say(...tool("t1"));
    w.send({ t: "delegate", address: agentAddress(w.b), text: "CHANGELOG の日付を確認", at: 30 });
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "目次を確認") }, END);
    expect(w.inbox(w.a.id)).toHaveLength(0);
    expect(w.notices()).toHaveLength(1);
    // 待っている報告と一緒に、取りまとめ役へ伝える
    w.member(w.b.id, "日付は正しいです。");
    const told = w.sentTo(w.lead.id).at(-1)!;
    expect(told).toContain(UNSENT);
    expect(told).toContain("目次を確認");
  });

  it("全体を止めたら、止めた仕事の「送っていない依頼」を次の別の指示へ持ち越さない", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "旧資料を確認") }, ...tool("t1"),
      { kind: "assistant_text", text: ask(agentAddress(w.b), "台帳を見て") }, END);
    expect(w.run.unsentNote).toBeDefined();
    w.send({ t: "stop", at: 60 });
    expect(w.run.unsentNote).toBeUndefined();
    w.send({ t: "boss", text: "別件です。明日の予定を整理して", at: 70 });
    expect(w.sentTo(w.lead.id).at(-1)).not.toContain("旧資料を確認");
  });
});
