// @vitest-environment node
// 相談の返事の下書きは、その相談だけを扱った番の返事にだけ付く。「いちばん古い未回答」・同じ仕事・本文の一致から当てると、
// 止めた・失敗した・合図が無かった相談の欄に、ほかのお客さんへの返事が入る（2027-01-01 の二重監査）。
import { describe, expect, it } from "vitest";
import { agentAddress } from "./agents";
import { lastDelegation } from "./delegated-task";
import { emptyRun, step } from "./engine";
import { inquiryState, openInquiries } from "./inquiries";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeAgentEvent, OfficeInput, OfficeRun, Staff } from "./types";

const REFUSED = "claude_error:server_error::API Error: Connection refused (ECONNREFUSED)";
const draft = (text: string) => `下書きです\n[[返事]]\n${text}\n[[/返事]]`;
const ask = (text: string) => `[[質問]]\n${text}\n[[/質問]]`;
const order = (to: Staff, text: string) => `[[依頼:${agentAddress(to)}]]\n${text}\n[[/依頼]]`;

function world(solo: boolean, parallel = true) {
  const office = buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験", workspace: "D:/work", now: 1 });
  if (solo) office.staff = office.staff.filter((s) => s.lead);
  const lead = office.staff.find((s) => s.lead)!;
  lead.provider = "claude";
  const [a, b] = office.staff.filter((s) => !s.lead);
  let run = emptyRun(office);
  let clock = 1000;
  let sent: string[] = [];
  const send = (input: OfficeInput) => {
    const r = step(run, office, input, "ja");
    run = r.run;
    sent = [...sent, ...r.effects.flatMap((e) => (e.t === "send" && e.staffId === lead.id ? [e.text] : []))];
    return r;
  };
  const agent = (staffId: string, ev: OfficeAgentEvent) => send({ t: "agent", staffId, ev, at: clock += 10 });
  return {
    office, lead, a, b,
    get run() { return run; },
    setRun: (next: OfficeRun) => { run = next; },
    /** 取りまとめ役へ送った番（渡した文）を取り出して空にする */
    turns: () => { const all = sent; sent = []; return all; },
    ask: (text: string) => send({ t: "inquiry", text, at: clock += 10 }),
    boss: (text: string) => send({ t: "boss", text, at: clock += 10, parallel }),
    /** 画面に出ている質問に答える */
    answer: (text: string) => send({ t: "boss", text, at: clock += 10, parallel, askId: run.asks?.find((a) => a.state === "shown")?.id }),
    stop: () => send({ t: "stop", at: clock += 10 }),
    fail: (id = lead.id) => agent(id, { kind: "result", subtype: REFUSED }),
    /** 取りまとめ役が、返事の途中で道具を使って頼む */
    tool: (to: Staff, text: string) => {
      send({ t: "started", staffId: lead.id });
      return send({ t: "delegate", address: agentAddress(to), text, at: clock += 10 });
    },
    /** 利用者が、担当に直接頼む */
    direct: (to: Staff, text: string) => send({ t: "direct", staffId: to.id, text, at: clock += 10 }),
    /** 担当の最後の依頼を、止める・続きから頼む */
    halt: (who: Staff) => send({ t: "task_stop", taskId: lastDelegation(run, who.id)!.id, by: "user", at: clock += 10 }),
    resume: (who: Staff, by: "user" | "lead" = "user") => {
      if (by === "lead") send({ t: "started", staffId: lead.id });
      return send({ t: "task_resume", taskId: lastDelegation(run, who.id)!.id, by, at: clock += 10 });
    },
    stopped: (who: Staff) => send({ t: "stop_confirmed", staffId: who.id, at: clock += 10 }),
    /** 仕事の一覧から、その仕事を取り消す */
    cancel: (job: string) => send({ t: "job_cancel", job, at: clock += 10 }),
    /** 返事の途中の文（道具の前に書いた文は、道具のあとの文と分けて届く） */
    says: (text: string) => agent(lead.id, { kind: "assistant_text", text }),
    uses: () => agent(lead.id, { kind: "tool_use", tool_use_id: `tool-${clock}`, tool_name: "Read", tool_input: { file_path: "D:/work/a.md" } }),
    reply: (text: string, id = lead.id) => {
      agent(id, { kind: "assistant_text", text });
      return agent(id, { kind: "result", subtype: "success", usage: { input_tokens: 5, output_tokens: 2 } });
    },
    /** 受け箱の中身：相談＝下書き／順番待ち／作成中／届いていない */
    box: () => Object.fromEntries([...run.inbox].reverse().map((q) => [q.text || "（相談なし）", q.reply ?? inquiryState(run, q)])),
    /** 同じ文の相談もまとめずに、届いた順に */
    list: () => [...run.inbox].reverse().map((q) => `${q.text || "（相談なし）"}＝${q.reply ?? inquiryState(run, q)}`),
  };
}

describe.each([["AI が何人もいる会話", false], ["AI が1人の会話", true]])("相談の返事の付け先（%s）", (_name, solo) => {
  // 返事待ちの間も受け付ける設定（既定はオン）は、ふつうの指示を送った時に会話へ入る。どちらでも同じに付ける
  describe.each([["初めての依頼が相談", false], ["ふつうの依頼のあとの相談", true]])("%s", (_case, after) => {
    const begin = () => {
      const w = world(solo);
      if (after) { w.boss("見出しを考えて"); w.reply("考えました [[完了]]"); w.turns(); }
      return w;
    };

    it("返事が届いてから次を頼めば、それぞれの欄に付く", () => {
      const w = begin();
      w.ask("相談A");
      expect(w.box()).toEqual({ 相談A: "writing" });
      w.reply(draft("Aへの返事"));
      w.ask("相談B");
      w.reply(draft("Bへの返事"));
      expect(w.box()).toEqual({ 相談A: "Aへの返事", 相談B: "Bへの返事" });
    });

    it.each([
      ["止めた", (w: ReturnType<typeof world>) => { w.stop(); }],
      ["通信の失敗で終わった", (w: ReturnType<typeof world>) => { w.fail(); }],
      ["合図の無い返事で終わった", (w: ReturnType<typeof world>) => { w.reply("下書きは要確認です"); }],
    ])("前の相談が%sら「作成中」のままにせず、次の返事は次の相談にだけ付く", (_how, end) => {
      const w = begin();
      w.ask("相談A");
      end(w);
      expect(w.box()).toEqual({ 相談A: "missing" });
      w.ask("相談B");
      expect(w.box()).toEqual({ 相談A: "missing", 相談B: "writing" });
      expect(openInquiries(w.run)).toBe(1);
      w.reply(draft("Bへの返事"));
      expect(w.box()).toEqual({ 相談A: "missing", 相談B: "Bへの返事" });
      expect(openInquiries(w.run)).toBe(0);
    });

    it("止めたあとの、相談ではない依頼の返事を、前の相談に付けない", () => {
      const w = begin();
      w.ask("相談A");
      w.stop();
      w.boss("別件");
      expect(w.box()).toEqual({ 相談A: "missing" });
      w.reply(draft("別件の返事"));
      expect(w.box()).toEqual({ 相談A: "missing", "（相談なし）": "別件の返事" });
    });

    it.each([
      ["AI が文で聞き返したあと", (w: ReturnType<typeof world>) => { w.reply("料金はいくらにしますか？"); }],
      ["失敗で止まったあと", (w: ReturnType<typeof world>) => { w.fail(); }],
      ["下書きが届いたあと", (w: ReturnType<typeof world>) => { w.reply(draft("Aへの返事")); }],
    ])("%sに会話で頼んだ下書きは、どのお客さんの話か決められないので、相談の欄に付けずに別の1件にする", (_when, end) => {
      const w = begin();
      w.ask("相談A");
      end(w);
      const before = w.box();
      w.boss("Bさんへの返事も書いて");
      expect(w.box()).toEqual(before);
      w.reply(draft("Bさんへの返事"));
      expect(w.box()).toEqual({ ...before, "（相談なし）": "Bさんへの返事" });
    });

    it("質問の合図で聞いてきたときは、答えのあとの下書きがその相談に付く", () => {
      const w = begin();
      w.ask("相談A");
      w.reply(ask("料金はいくらにしますか？"));
      expect(w.box()).toEqual({ 相談A: "writing" });
      w.answer("5万円で");
      expect(w.box()).toEqual({ 相談A: "writing" });
      w.reply(draft("5万円です"));
      expect(w.box()).toEqual({ 相談A: "5万円です" });
    });

    it("続けて届いた相談は、1件ずつ渡して、それぞれに付ける", () => {
      const w = begin();
      w.ask("相談A");
      w.ask("相談B");
      w.ask("相談C");
      expect(w.box()).toEqual({ 相談A: "writing", 相談B: "queued", 相談C: "queued" });
      w.reply(draft("Aへの返事"));
      expect(w.box()).toEqual({ 相談A: "Aへの返事", 相談B: "writing", 相談C: "queued" });
      w.reply(draft("Bへの返事"));
      expect(w.box()).toEqual({ 相談A: "Aへの返事", 相談B: "Bへの返事", 相談C: "writing" });
      w.reply(draft("Cへの返事"));
      expect(w.box()).toEqual({ 相談A: "Aへの返事", 相談B: "Bへの返事", 相談C: "Cへの返事" });
      const turns = w.turns();
      expect(turns.map((text) => ["相談A", "相談B", "相談C"].filter((q) => text.includes(q)))).toEqual([["相談A"], ["相談B"], ["相談C"]]);
    });

    it("順番を待っている相談は、止めると「届いていません」になる", () => {
      const w = begin();
      w.ask("相談A");
      w.ask("相談B");
      w.stop();
      expect(w.box()).toEqual({ 相談A: "missing", 相談B: "missing" });
    });

    it("止めたのと同じ文をもう一度頼んでも、新しいほうに付く", () => {
      const w = begin();
      w.ask("相談A");
      w.stop();
      w.ask("相談A");
      w.reply(draft("Aへの返事"));
      expect(w.run.inbox.map((q) => q.reply)).toEqual(["Aへの返事", null]);
      expect(w.run.inbox.map((q) => q.reply ?? inquiryState(w.run, q))).toEqual(["Aへの返事", "missing"]);
    });

    it("別のお客さんから同じ文の相談が続けて届いても、渡した順に、それぞれの欄に付く", () => {
      const w = begin();
      w.ask("納期は？");
      w.ask("料金は？");
      w.ask("納期は？");
      expect(w.list()).toEqual(["納期は？＝writing", "料金は？＝queued", "納期は？＝queued"]);
      w.reply(draft("1人目の納期"));
      expect(w.list()).toEqual(["納期は？＝1人目の納期", "料金は？＝writing", "納期は？＝queued"]);
      w.reply(draft("2人目の料金"));
      w.reply(draft("3人目の納期"));
      expect(w.list()).toEqual(["納期は？＝1人目の納期", "料金は？＝2人目の料金", "納期は？＝3人目の納期"]);
    });

    it("失敗で止まったあとの「もう一度」は先に渡し、次のお客さんの相談と混ぜない。その下書きも、順番待ちの相談に付けない", () => {
      const w = begin();
      w.ask("相談A");
      w.ask("相談B");
      w.ask("相談C");
      w.fail();
      expect(w.box()).toEqual({ 相談A: "missing", 相談B: "queued", 相談C: "queued" });
      w.turns();
      w.boss("もう一度やって");
      expect(w.turns().map((text) => ["相談B", "相談C", "もう一度やって"].filter((q) => text.includes(q)))).toEqual([["もう一度やって"]]);
      expect(w.box()).toEqual({ 相談A: "missing", 相談B: "queued", 相談C: "queued" });
      w.reply(draft("Aへの返事"));
      w.reply(draft("Bへの返事"));
      w.reply(draft("Cへの返事"));
      expect(w.turns().map((text) => ["相談B", "相談C"].filter((q) => text.includes(q)))).toEqual([["相談B"], ["相談C"]]);
      expect(w.box()).toEqual({ 相談A: "missing", "（相談なし）": "Aへの返事", 相談B: "Bへの返事", 相談C: "Cへの返事" });
    });

    it("相談の前に預かったふつうの指示は、失敗のあとの「もう一度」と一緒に渡す。相談は、そのあとに1件だけで渡す", () => {
      const w = begin();
      w.ask("相談A");
      w.boss("来週の予定もまとめて");
      w.ask("相談B");
      w.fail();
      w.turns();
      w.boss("もう一度やって");
      w.reply("まとめました");
      const words = ["来週の予定", "もう一度やって", "相談B"];
      expect(w.turns().map((text) => words.filter((q) => text.includes(q)))).toEqual([["来週の予定", "もう一度やって"], ["相談B"]]);
      w.reply(draft("Bへの返事"));
      expect(w.box()).toEqual({ 相談A: "missing", 相談B: "Bへの返事" });
    });

    it("1つの返事に下書きが2つあっても、片方を捨てない。ほかに下書きの無い相談があれば、どちらのものか決めずに別の1件にする", () => {
      const two = (a: string, b: string) => `${draft(a)}\n${draft(b)}`;
      const w = begin();
      w.ask("相談A");
      w.ask("相談B");
      w.reply(two("A案1", "A案2"));
      expect(w.list()).toEqual(["相談A＝A案1", "相談B＝writing", "相談A＝A案2"]);

      const both = begin();
      both.ask("相談A");
      both.reply("あとで書きます");
      both.ask("相談B");
      both.reply(two("Aへの返事", "Bへの返事"));
      expect(both.list()).toEqual(["相談A＝missing", "相談B＝missing", "（相談なし）＝Bへの返事", "（相談なし）＝Aへの返事"]);
    });

    it("30件を超えて預けても、順番を待つ相談は受け箱から消えず、下書きがそれぞれの欄に付く", () => {
      const w = begin();
      const all = Array.from({ length: 31 }, (_, i) => `相談${i + 1}番`);
      for (const text of all) w.ask(text);
      expect(w.list()).toEqual(all.map((text, i) => `${text}＝${i ? "queued" : "writing"}`));
      for (const text of all) w.reply(draft(`${text}への返事`));
      expect(w.list()).toEqual(all.map((text) => `${text}＝${text}への返事`));
    });
  });
});

describe("ほかの AI に頼んでいる間の相談", () => {
  it("報告を待ってから書いた下書きも、その相談に付く", () => {
    const w = world(false);
    w.ask("相談A");
    w.reply(order(w.a, "料金を調べて"));
    expect(w.box()).toEqual({ 相談A: "writing" });
    w.reply("5万円です", w.a.id);
    expect(w.box()).toEqual({ 相談A: "writing" });
    w.reply(draft("5万円です"));
    expect(w.box()).toEqual({ 相談A: "5万円です" });
  });

  it("別の仕事として受けた相談も、2件の下書きがそれぞれの欄に付く", () => {
    const w = world(false);
    w.boss("見出しを考えて");
    w.reply("考えました [[完了]]");
    w.ask("相談A");
    w.reply(`[[依頼:${agentAddress(w.a)}]]\n料金を調べて\n[[/依頼]]\n[[依頼:${agentAddress(w.b)}]]\n日程を調べて\n[[/依頼]]`);
    w.ask("相談B");
    expect(w.box()).toEqual({ 相談A: "writing", 相談B: "queued" });
    // 1人目の報告で手が空き、相談B を別の仕事として渡す。取りまとめ役が新しい仕事と決め、すぐ下書きを書く
    w.reply("5万円です", w.a.id);
    expect(w.box()).toEqual({ 相談A: "writing", 相談B: "writing" });
    w.reply(`[[新規]]\n${draft("Bへの返事")}`);
    expect(w.box()).toEqual({ 相談A: "writing", 相談B: "Bへの返事" });
    w.reply("来週です", w.b.id);
    w.reply(draft("Aへの返事"));
    expect(w.box()).toEqual({ 相談A: "Aへの返事", 相談B: "Bへの返事" });
  });

  // 相談A の調べ物を2人に頼み、1人目の報告で手が空いて、相談B を「どの仕事か」を選ぶ番で渡した所まで
  const twoAsks = () => {
    const w = world(false);
    w.boss("見出しを考えて");
    w.reply("考えました [[完了]]");
    w.ask("相談A");
    w.reply(`[[依頼:${agentAddress(w.a)}]]\n料金を調べて\n[[/依頼]]\n[[依頼:${agentAddress(w.b)}]]\n日程を調べて\n[[/依頼]]`);
    w.ask("相談B");
    w.reply("5万円です", w.a.id);
    expect(w.box()).toEqual({ 相談A: "writing", 相談B: "writing" });
    return w;
  };

  it.each([
    // 選べない番号：相談B はどの仕事にも入らない。いまの仕事の返事は、相談A への返事
    ["選べない番号を書いた", "[[対象:9]]", { 相談A: "Aへの返事", 相談B: "missing" }],
    // いまの仕事に2件の相談が入った：報告は、相談A の番で頼んだ調べ物のものだけ
    ["合図を書かなかった", "補足として受け取りました", { 相談A: "Aへの返事", 相談B: "missing" }],
    ["前の相談の仕事を選んだ", "[[対象:1]]", { 相談A: "Aへの返事", 相談B: "missing" }],
  ])("相談B の番に AI が%s。あとの返事を、相談B の欄に入れない", (_how, said, box) => {
    const w = twoAsks();
    w.reply(said);
    w.reply("来週です", w.b.id);
    w.reply(draft("Aへの返事"));
    expect(w.box()).toEqual(box);
  });

  it.each([["選べない番号", "[[対象:9]]\n"], ["合図なし", ""], ["前の相談の仕事", "[[対象:1]]\n"]])(
    "相談B の番に書いた下書きは、仕事の選び方（%s）にかかわらず相談B に付き、あとの返事は相談A に付く", (_how, head) => {
      const w = twoAsks();
      w.reply(`${head}${draft("Bへの返事")}`);
      expect(w.box()).toEqual({ 相談A: "writing", 相談B: "Bへの返事" });
      w.reply("来週です", w.b.id);
      w.reply(draft("Aへの返事"));
      expect(w.box()).toEqual({ 相談A: "Aへの返事", 相談B: "Bへの返事" });
    });

  it("どの仕事かを利用者に聞いた相談も、答えのあとの返事が付く。聞いた返事に書いた下書きを、ほかの相談に付けない", () => {
    const w = twoAsks();
    w.reply("[[質問]]\n新しいお客さんですか？\n[[/質問]]");
    expect(w.box()).toEqual({ 相談A: "writing", 相談B: "writing" });
    w.answer("はい、新しいお客さんです");
    w.reply(`[[新規]]\n${draft("Bへの返事")}`);
    expect(w.box()).toEqual({ 相談A: "writing", 相談B: "Bへの返事" });

    const both = twoAsks();
    both.reply(`${draft("Bへの返事")}\n[[質問]]\n新しいお客さんですか？\n[[/質問]]`);
    expect(both.box()).toEqual({ 相談A: "writing", 相談B: "Bへの返事" });
  });

  it.each([["選べない番号", "[[対象:9]]"], ["新しい仕事", "[[新規]]"], ["前の相談の仕事", "[[対象:1]]"]])(
    "相談B の番に書いた質問が2つあっても、2つ目の答えのあとの下書きは相談B に付く（1つ目のあと：%s）", (_how, first) => {
      const w = twoAsks();
      w.reply(`${ask("新しいお客さんですか？")}\n${ask("急ぎですか？")}`);
      w.answer("はい");
      w.reply(first);
      w.answer("急ぎです");
      w.reply(`[[対象:1]]\n${draft("Bへの返事")}`);
      expect(w.box()).toEqual({ 相談A: "writing", 相談B: "Bへの返事" });
      // 仕事を移したときは、そのことを知らせる番が先に入る
      if (w.run.leadTurn) w.reply("承知しました");
      w.reply("来週です", w.b.id);
      w.reply(draft("Aへの返事"));
      expect(w.box()).toEqual({ 相談A: "Aへの返事", 相談B: "Bへの返事" });
    });

  // 仕事に番号の付いた会話（返事待ちの間も受け付ける）で、相談A の質問が答えを待つ間に、相談B も同じ仕事で渡した所まで
  const waitingAnswer = (reply: string) => {
    const w = world(false);
    w.boss("見出しを考えて");
    w.reply("考えました [[完了]]");
    w.ask("相談A");
    w.ask("相談B");
    w.reply(ask("納期は？"));
    expect(w.box()).toEqual({ 相談A: "writing", 相談B: "writing" });
    w.turns();
    w.reply(reply);
    return w;
  };

  it.each([["受け取っただけ", "受け取りました"], ["完了と書いた", "終わりました [[完了]]"]])(
    "相談A の質問に答えるまでに相談B も渡した（%s）。答えのあとの下書きは相談A に付く", (_how, said) => {
      const w = waitingAnswer(said);
      expect(w.box()).toEqual({ 相談A: "writing", 相談B: "missing" });
      w.answer("明日");
      w.reply(draft("Aへの返事"));
      expect(w.box()).toEqual({ 相談A: "Aへの返事", 相談B: "missing" });
    });

  it("相談A と相談B の質問にまとめて答えても、答えは別の番で渡し、下書きはそれぞれに付く", () => {
    const w = waitingAnswer(ask("料金は？"));
    w.answer("明日");
    w.answer("5万円");
    const words = ["明日", "5万円"];
    w.reply(draft("Aへの返事"));
    w.reply(draft("Bへの返事"));
    expect(w.turns().map((text) => words.filter((q) => text.includes(q)))).toEqual([["明日"], ["5万円"]]);
    expect(w.box()).toEqual({ 相談A: "Aへの返事", 相談B: "Bへの返事" });
  });

  it("質問への答えと、別の相談のための報告は、1つの番に混ぜない", () => {
    const w = twoAsks();
    // 相談B を、相談A の仕事として受けて質問した
    w.reply(`[[対象:1]]\n${ask("急ぎですか？")}`);
    w.reply("来週です", w.b.id);
    w.turns();
    w.answer("急ぎです");
    w.reply(draft("Bへの返事"));
    w.reply(draft("Aへの返事"));
    expect(w.turns().map((text) => ["急ぎです", "来週です"].filter((q) => text.includes(q)))).toEqual([["急ぎです"], ["来週です"]]);
    expect(w.box()).toEqual({ 相談A: "Aへの返事", 相談B: "Bへの返事" });
  });

  it("2件の相談のための報告を一緒に読む番の下書きは、どちらの欄にも付けない", () => {
    const w = world(false);
    w.boss("見出しを考えて");
    w.reply("考えました [[完了]]");
    w.ask("相談A");
    w.reply(ask("納期は？"));
    w.ask("相談B");
    w.reply(order(w.b, "相談B の日程を調べて"));
    w.answer("明日");
    w.says("調べます");
    w.tool(w.a, "相談A の料金を調べて");
    w.reply("調べてもらっています");
    w.reply("来週です", w.b.id);
    w.reply("5万円です", w.a.id);
    expect(w.box()).toEqual({ 相談A: "writing", 相談B: "writing" });
    w.reply(draft("どちらかへの返事"));
    expect(w.box()).toEqual({ 相談A: "missing", 相談B: "missing", "（相談なし）": "どちらかへの返事" });
  });

  it("担当を待つ間に書いた下書きも捨てない。報告のあとの下書きは、同じ相談の文を付けた別の1件にする", () => {
    const w = world(false);
    w.ask("相談A");
    w.says("先に調べてもらいます");
    w.tool(w.a, "料金を調べて");
    w.reply(draft("確認して折り返します"));
    expect(w.list()).toEqual(["相談A＝確認して折り返します"]);
    w.reply("5万円です", w.a.id);
    w.reply(draft("5万円です"));
    expect(w.list()).toEqual(["相談A＝確認して折り返します", "相談A＝5万円です"]);
  });

  it("止めた担当に続きから頼んでも、失敗した担当に取りまとめ役が頼み直しても、報告のあとの下書きはその相談に付く", () => {
    const w = world(false);
    w.boss("見出しを考えて");
    w.reply("考えました [[完了]]");
    w.ask("相談A");
    w.reply(`${order(w.a, "料金を調べて")}\n${order(w.b, "日程を調べて")}`);
    w.halt(w.a);
    w.stopped(w.a);
    w.resume(w.a);
    w.reply("来週です", w.b.id);
    w.reply("5万円です", w.a.id);
    w.reply(draft("Aへの返事"));
    expect(w.box()).toEqual({ 相談A: "Aへの返事" });

    const again = world(false);
    again.ask("相談A");
    again.reply(order(again.a, "料金を調べて"));
    again.fail(again.a.id);
    again.says("もう一度頼みます");
    again.resume(again.a, "lead");
    again.reply("頼み直しました");
    expect(again.box()).toEqual({ 相談A: "writing" });
    again.reply("5万円です", again.a.id);
    again.reply(draft("Aへの返事"));
    expect(again.box()).toEqual({ 相談A: "Aへの返事" });
  });

  it.each([["仕事に番号がある会話", true], ["仕事に番号が無い会話", false]])("止めた・失敗したあとに担当へ続きから頼んでも、その報告のあとの下書きはその相談に付く（%s）", (_case, parallel) => {
    const begin = () => {
      const w = world(false, parallel);
      w.boss("見出しを考えて");
      w.reply("考えました [[完了]]");
      w.ask("相談A");
      w.reply(`${order(w.a, "料金を調べて")}\n${order(w.b, "日程を調べて")}`);
      return w;
    };
    // 会話を止めたあと
    const w = begin();
    w.reply("来週です", w.b.id);
    w.stop();
    w.stopped(w.a);
    expect(w.box()).toEqual({ 相談A: "missing" });
    w.resume(w.a);
    expect(w.box()).toEqual({ 相談A: "writing" });
    w.reply("5万円です", w.a.id);
    w.reply(draft("Aへの返事"));
    expect(w.box()).toEqual({ 相談A: "Aへの返事" });

    // 報告を読む番が失敗したあと：戻した前の報告と、担当の新しい報告を一緒に読む
    const again = begin();
    again.reply("来週です", again.b.id);
    again.fail(again.a.id);
    again.fail();
    expect(again.box()).toEqual({ 相談A: "missing" });
    again.turns();
    again.resume(again.a);
    again.reply("5万円です", again.a.id);
    expect(again.turns().map((text) => ["来週です", "5万円です"].filter((q) => text.includes(q)))).toEqual([["来週です", "5万円です"]]);
    again.reply(draft("Aへの返事"));
    expect(again.box()).toEqual({ 相談A: "Aへの返事" });
  });

  it("仕事に番号が無い会話は、質問に答えずに止めても質問が残る。あとから答えれば、そのあとの下書きはその相談に付く", () => {
    const w = world(false, false);
    w.boss("見出しを考えて");
    w.reply("考えました [[完了]]");
    w.ask("相談A");
    w.reply(`${ask("日程は？")}\n${ask("予算は？")}`);
    w.answer("3月です");
    w.stop();
    expect(w.box()).toEqual({ 相談A: "writing" });
    w.answer("5万円です");
    w.reply(draft("Aへの返事"));
    expect(w.box()).toEqual({ 相談A: "Aへの返事" });
  });

  it("宛先の分からない依頼を、担当への依頼と一緒に書いた相談も、報告のあとの下書きが付く", () => {
    const w = world(false);
    w.ask("相談A");
    w.reply(`${order(w.a, "料金を調べて")}\n[[依頼:いない人]]\n日程を調べて\n[[/依頼]]`);
    w.turns();
    w.reply("5万円です", w.a.id);
    expect(w.turns().map((text) => text.includes("5万円です") && text.includes("宛先"))).toEqual([true]);
    w.reply(draft("Aへの返事"));
    expect(w.box()).toEqual({ 相談A: "Aへの返事" });
  });

  it("前の仕事へ戻ったあとで、その仕事の前の質問に答えても、そろった報告と次の指示は止まらない", () => {
    const w = world(false);
    w.boss("料金表を作って");
    w.reply(`${order(w.a, "料金を調べて")}\n${ask("締切はいつですか？")}`);
    w.boss("別の仕事：看板の案も出して");
    w.reply("[[新規]]\n進めます");
    w.boss("料金表には送料も足して");
    w.reply(`[[対象:2]]\n${order(w.b, "送料を調べて")}`);
    w.reply("5万円です", w.a.id);
    w.reply("承知しました");
    w.turns();
    // 質問は、仕事へ戻る前の版のもの：答えは「止めた指示」に残り、どの AI にも渡さない
    w.answer("明日です");
    expect(w.run.pausedRequests?.map((x) => x.text)).toEqual(["明日です"]);
    w.reply("まとめました");
    w.boss("色は青で");
    expect(w.turns().map((text) => ["5万円です", "色は青で", "明日です"].filter((q) => text.includes(q)))).toEqual([["5万円です"], ["色は青で"]]);
  });

  it("相談の調べ物をした担当に、利用者が別のことを直接頼んだ。その報告のあとの下書きは、相談に付けない", () => {
    const w = world(false);
    w.ask("相談A");
    w.reply(order(w.a, "料金を調べて"));
    w.reply("5万円です", w.a.id);
    w.reply("分かりました");
    w.direct(w.a, "Bさんの納期を調べて");
    w.reply("来週です", w.a.id);
    w.reply(draft("Bさんへの返事"));
    expect(w.box()).toEqual({ 相談A: "missing", "（相談なし）": "Bさんへの返事" });
  });

  it("送っていない依頼の知らせを添えて次の相談を渡した番の下書きは、どちらの欄にも付けない", () => {
    const w = world(false);
    w.ask("相談A");
    w.ask("相談B");
    w.says(order(w.a, "料金を調べて"));
    w.uses();
    w.reply("頼みました");
    expect(w.box()).toEqual({ 相談A: "writing", 相談B: "writing" });
    w.reply(draft("どちらかへの返事"));
    expect(w.box()).toEqual({ 相談A: "missing", 相談B: "missing", "（相談なし）": "どちらかへの返事" });
  });

  it("送っていない依頼を聞き直した番・宛先を聞き直した番の下書きは、その相談に付く", () => {
    const w = world(false);
    w.ask("相談A");
    w.says(order(w.a, "料金を調べて"));
    w.uses();
    w.reply("頼みました");
    expect(w.box()).toEqual({ 相談A: "writing" });
    w.reply(draft("Aへの返事"));
    expect(w.box()).toEqual({ 相談A: "Aへの返事" });

    const unknown = world(false);
    unknown.ask("相談A");
    unknown.reply("[[依頼:いない人]]\n料金を調べて\n[[/依頼]]");
    expect(unknown.box()).toEqual({ 相談A: "writing" });
    unknown.reply(draft("Aへの返事"));
    expect(unknown.box()).toEqual({ 相談A: "Aへの返事" });
  });

  it("相談B の仕事を決める番の間に、先の仕事を取り消しても、書いた下書きは相談B に付く", () => {
    const w = twoAsks();
    w.cancel(w.run.jobId!);
    expect(w.box()).toEqual({ 相談A: "missing", 相談B: "writing" });
    w.reply(draft("Bへの返事"));
    expect(w.box()).toEqual({ 相談A: "missing", 相談B: "Bへの返事" });
  });

  it("担当が作業中に取りまとめ役が止まっても「書いています」のまま。報告を預かって利用者を待つ間は「届いていません」になる", () => {
    const w = twoAsks();
    w.fail();
    expect(w.box()).toEqual({ 相談A: "writing", 相談B: "missing" });
    w.reply("来週です", w.b.id);
    expect(w.box()).toEqual({ 相談A: "missing", 相談B: "missing" });
  });

  it("報告を読む番が失敗したら、次の相談は報告と混ぜずに渡し、その返事だけを付ける", () => {
    const w = world(false);
    w.boss("見出しを考えて");
    w.reply("考えました [[完了]]");
    w.ask("相談A");
    w.reply(`[[依頼:${agentAddress(w.a)}]]\n料金を調べて\n[[/依頼]]`);
    w.reply("5万円です", w.a.id);
    w.fail();
    w.turns();
    w.ask("相談B");
    expect(w.turns().map((text) => ["相談B", "5万円です"].filter((q) => text.includes(q)))).toEqual([["相談B"]]);
    w.reply(draft("Bへの返事"));
    expect(w.box()).toEqual({ 相談A: "missing", 相談B: "Bへの返事" });
    w.boss("続けて");
    w.reply(draft("Aへの返事"));
    expect(w.box()).toEqual({ 相談A: "missing", 相談B: "Bへの返事", "（相談なし）": "Aへの返事" });
  });

  it("待っている仕事を取り消すと、その相談は「届いていません」になる", () => {
    const w = world(false);
    w.boss("見出しを考えて");
    w.reply("考えました [[完了]]");
    w.ask("相談A");
    w.reply(`[[依頼:${agentAddress(w.a)}]]\n料金を調べて\n[[/依頼]]`);
    w.boss("もうやめて");
    w.reply("[[取消:1]]\nやめました");
    w.boss("別の仕事");
    expect(w.box()).toEqual({ 相談A: "missing" });
    w.reply(draft("別の返事"));
    expect(w.box()).toEqual({ 相談A: "missing", "（相談なし）": "別の返事" });
  });
});

it("順番を待つ間に送ったふつうの指示は、先の相談を追い越さず、次の相談を待たせもしない", () => {
  const w = world(true);
  w.ask("相談A");
  w.ask("相談B");
  w.boss("Bは丁寧に");
  w.ask("相談C");
  w.turns();
  w.reply(draft("Aへの返事"));
  w.reply(draft("Bへの返事"));
  w.reply("承知しました");
  expect(w.turns().map((text) => ["相談B", "Bは丁寧に", "相談C"].filter((q) => text.includes(q)))).toEqual([["相談B"], ["Bは丁寧に"], ["相談C"]]);
  w.reply(draft("Cへの返事"));
  expect(w.box()).toEqual({ 相談A: "Aへの返事", 相談B: "Bへの返事", 相談C: "Cへの返事" });
});
