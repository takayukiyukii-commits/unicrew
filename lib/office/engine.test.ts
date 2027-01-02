// @vitest-environment node
import { agentAddress } from "./agents";
import { describe, expect, it } from "vitest";
import { beforeDoing, boardOf, emptyRun, reconcileRun, step, waitingForBoss } from "./engine";
import { findStaffByAddress, leadSystemPrompt, memberSystemPrompt, parseLeadDirectives } from "./protocol";
import { repairRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office, OfficeAgentEvent, OfficeEffect, OfficeInput, OfficeRun } from "./types";

function office(): Office {
  return buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験の会社", workspace: "D:/work", now: 1000 });
}

/** 出来事を順に流して、最後の状態と、途中で出た「外でやること」を返す。 */
function drive(o: Office, run: OfficeRun, inputs: Parameters<typeof step>[2][]): { run: OfficeRun; effects: OfficeEffect[] } {
  const effects: OfficeEffect[] = [];
  for (const i of inputs) {
    const r = step(run, o, i, "ja");
    run = r.run;
    effects.push(...r.effects);
  }
  return { run, effects };
}

const say = (staffId: string, text: string, at: number) => [
  { t: "agent" as const, staffId, ev: { kind: "assistant_text", text } as OfficeAgentEvent, at },
  { t: "agent" as const, staffId, ev: { kind: "result", subtype: "success" } as OfficeAgentEvent, at: at + 1 },
];

describe("合図の読み取り", () => {
  it("依頼を複数・質問・確認・完了を拾い、社長に見せる文から合図を除く", () => {
    const d = parseLeadDirectives(
      "デザインと文章を頼みます。\n[[依頼:小川]]\n方針を design.md に。\n[[/依頼]]\n[[依頼:中野 まひろ]]\n見出しを copy.md に。\n[[/依頼]]",
    );
    expect(d.delegations.map((x) => x.to)).toEqual(["小川", "中野 まひろ"]);
    expect(d.plain).toBe("デザインと文章を頼みます。");
    expect(d.done).toBe(false);

    const q = parseLeadDirectives("[[質問]]\n①安心感 ②来店、どちらですか？\n[[/質問]]");
    expect(q.question).toContain("どちらですか");

    const a = parseLeadDirectives("できました。\n[[確認:ホームページ（第1版）]]\n確認をお願いします。\nファイル: site/index.html\n[[/確認]]");
    expect(a.approval).toEqual({ title: "ホームページ（第1版）", body: "確認をお願いします。", file: "site/index.html" });

    expect(parseLeadDirectives("全部終わりました。\n[[完了]]").done).toBe(true);
  });

  it("全角の括弧とコロンで書かれても拾う", () => {
    const d = parseLeadDirectives("［［依頼：村上］］\n組み立てて。\n［［／依頼］］");
    expect(d.delegations).toEqual([{ to: "村上", text: "組み立てて。" }]);
  });

  it("合図が無い文は、そのまま社長に見せる文になる", () => {
    const d = parseLeadDirectives("承知しました。");
    expect(d).toMatchObject({ plain: "承知しました。", delegations: [], question: null, approval: null, done: false });
  });

  it("氏名・役割・メインの会話には委任しない", () => {
    const o = office();
    expect(findStaffByAddress(o, "小川さん")).toBeNull();
    expect(findStaffByAddress(o, "組み立て担当")).toBeNull();
    expect(findStaffByAddress(o, "森")).toBeNull();
    expect(findStaffByAddress(o, "だれか")).toBeNull();
  });

  it("取りまとめ役への決まりに、宛先IDと合図の書き方が入る（道具の名前は書かない）", () => {
    const o = office();
    const p = leadSystemPrompt(o, o.staff.find((s) => s.lead)!);
    expect(p).toContain(agentAddress(o.staff[1]));
    expect(p).toContain("[[依頼:");
    expect(p).not.toMatch(/\b(Read|Write|Bash|Task)\b/);
  });
});

describe("仕事の流れ", () => {
  it("会話専用の作業場所を両方の AI に伝え、別の場所のパスを含めない", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const member = o.staff.find((s) => !s.lead)!;
    o.worktree = { root: "D:/sandbox", source: "D:/private-source", branch: "feature/strings" };
    for (const prompt of [leadSystemPrompt(o, lead), memberSystemPrompt(o, member, lead)]) {
      expect(prompt).toContain('{"root":".","branch":"feature/strings"}');
      expect(prompt).not.toContain("private-source");
    }
    delete o.worktree;
    expect(leadSystemPrompt(o, lead)).not.toContain("feature/strings");
  });

  it("依頼先の質問は宛先付きで元の AI へ返し、本文の依頼や確認を実行しない", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const member = o.staff.find((s) => !s.lead)!;
    const asked = drive(o, emptyRun(o), [
      { t: "boss", text: "調査", at: 1 },
      ...say(lead.id, "[[依頼:" + agentAddress(member) + "]]\n調査\n[[/依頼]]", 2),
    ]);
    const question = "[[質問]]\n対象の期間は？\n[[/質問]]";
    const reply = drive(o, asked.run, [...say(member.id, question + "\n[[確認:案]]内容[[/確認]]", 4)]);
    const sent = reply.effects.filter((effect) => effect.t === "send");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ staffId: lead.id, text: expect.stringContaining("返答先ID: " + agentAddress(member)) });
    expect(sent[0]).toMatchObject({ text: expect.stringContaining("対象の期間は？") });
    expect(reply.run.approval).toBeNull();
    expect(reply.run.staff[member.id].status).toBe("idle");
    expect(reply.run.awaiting).toEqual([]);
    const example = drive(o, asked.run, [...say(member.id, "```text\n" + question + "\n```", 4)]);
    expect(example.run.staff[member.id].status).toBe("done");
    expect(JSON.stringify(example.effects)).not.toContain("返答先ID");
  });

  it("指示 → 質問 → 依頼（同時に2人）→ 報告がそろってから取りまとめ役へ → 確認 → OK → 完了", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const ogawa = o.staff.find((s) => s.taskKind === "デザイン設計")!;
    const nakano = o.staff.find((s) => s.taskKind === "執筆")!;
    let run = emptyRun(o);

    // 社長の指示
    let r = drive(o, run, [{ t: "boss", text: "ホームページを作って", at: 10 }]);
    run = r.run;
    expect(r.effects).toEqual([{ t: "send", staffId: lead.id, text: "【利用者から】\nホームページを作って" }]);
    expect(run.busy).toBe(true);
    expect(run.staff[lead.id].status).toBe("working");

    // 取りまとめ役が質問
    r = drive(o, run, say(lead.id, "[[質問]]\n①安心感 ②来店 どちら？\n[[/質問]]", 20));
    run = r.run;
    expect(run.busy).toBe(false);
    expect(waitingForBoss(run)).toBe(1);
    expect(boardOf(run, o).waiting.map((x) => x.staff.id)).toEqual([lead.id]);
    expect(r.effects.some((e) => e.t === "attention")).toBe(true);

    // 社長が答える → 取りまとめ役が2人に依頼
    r = drive(o, run, [{ t: "boss", text: "1で", at: 30 }, ...say(lead.id, "進めます。\n[[依頼:" + agentAddress(o.staff[1]) + "]]\n方針を。\n[[/依頼]]\n[[依頼:" + agentAddress(o.staff[2]) + "]]\n文を。\n[[/依頼]]", 40)]);
    run = r.run;
    expect(waitingForBoss(run)).toBe(0);
    const sends = r.effects.filter((e) => e.t === "send").map((e) => (e as { staffId: string }).staffId);
    expect(sends).toEqual([lead.id, ogawa.id, nakano.id]);
    expect(run.awaiting).toEqual([ogawa.id, nakano.id]);
    expect(boardOf(run, o).working.map((x) => x.staff.id).sort()).toEqual([lead.id, ogawa.id, nakano.id].sort());

    // 小川だけ終わる → まだ取りまとめ役には渡さない
    r = drive(o, run, [
      { t: "agent", staffId: ogawa.id, ev: { kind: "tool_use", tool_use_id: "t1", tool_name: "Write", tool_input: { file_path: "design.md" } }, at: 50 },
    ]);
    run = r.run;
    expect(run.staff[ogawa.id].bubble).toBe("design.md を書いています");
    r = drive(o, run, [
      { t: "agent", staffId: ogawa.id, ev: { kind: "tool_result", tool_use_id: "t1", is_error: false, content: "ok" }, at: 51 },
      ...say(ogawa.id, "design.md を作りました。", 52),
    ]);
    run = r.run;
    expect(r.effects.filter((e) => e.t === "send")).toEqual([]);
    expect(run.staff[ogawa.id].status).toBe("done");
    expect(run.deliveries.map((d) => d.artifact.target)).toEqual(["D:/work/design.md"]);

    // 中野も終わる → 2人分まとめて取りまとめ役へ
    r = drive(o, run, say(nakano.id, "copy.md を作りました。", 60));
    run = r.run;
    const toLead = r.effects.filter((e) => e.t === "send") as { staffId: string; text: string }[];
    expect(toLead).toHaveLength(1);
    expect(toLead[0].staffId).toBe(lead.id);
    expect(toLead[0].text).toContain("Claude 2からの報告");
    expect(toLead[0].text).toContain("Claude 3からの報告");
    expect(toLead[0].text).toContain("D:/work/design.md");

    // 確認 → OK → 完了
    r = drive(o, run, say(lead.id, "[[確認:ホームページ]]\nできました。\nファイル: index.html\n[[/確認]]", 70));
    run = r.run;
    expect(run.approval?.title).toBe("ホームページ");
    expect(run.busy).toBe(false);
    r = drive(o, run, [{ t: "approve", ok: true, comment: "", at: 80 }, ...say(lead.id, "ありがとうございます。\n[[完了]]", 90)]);
    run = r.run;
    expect(run.approval).toBeNull();
    expect(run.staff[lead.id].status).toBe("done");
    expect(run.busy).toBe(false);
    expect(run.usage.leadTurns).toBe(4);
    expect(run.usage.staffTurns).toBe(2);
    expect(run.usage.activeSince).toBeNull();
    expect(run.usage.activeMs).toBeGreaterThan(0);
  });

  it("訂正しても全員不明なら自動再送を止め、本人の回答後は指定した相手にだけ届ける", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const member = o.staff.find((s) => !s.lead)!;
    const unknown = "[[依頼:missing]]\n確認\n[[/依頼]]";
    const blocked = drive(o, emptyRun(o), [
      { t: "boss", text: "確認", at: 1 }, ...say(lead.id, unknown, 2), ...say(lead.id, unknown, 4),
    ]);
    expect(blocked.effects.filter((e) => e.t === "send")).toHaveLength(2);
    expect(waitingForBoss(blocked.run)).toBe(1);
    expect(blocked.run.awaiting).toEqual([]);
    const resumed = drive(o, blocked.run, [
      { t: "boss", text: "宛先を指定", at: 6 },
      ...say(lead.id, "[[依頼:" + agentAddress(member) + "]]\n確認\n[[/依頼]]", 7),
    ]);
    expect(resumed.run.awaiting).toEqual([member.id]);
    expect(waitingForBoss(resumed.run)).toBe(0);
  });

  it("いない名前に頼んだら、取りまとめ役に言い直してもらう（社長には出さない）", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const r = drive(o, emptyRun(o), [{ t: "boss", text: "頼む", at: 1 }, ...say(lead.id, "[[依頼:山田]]\nやって。\n[[/依頼]]", 2)]);
    const last = r.effects[r.effects.length - 1] as { t: string; staffId: string; text: string };
    expect(last.t).toBe("send");
    expect(last.staffId).toBe(lead.id);
    expect(last.text).not.toContain("山田");
    expect(last.text).toContain("宛先IDを確認できない");
    expect(r.run.staff[lead.id].status).toBe("working");
  });

  it("社員が途中で止まったら、止まったことを報告として取りまとめ役に返す", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const murakami = o.staff.find((s) => s.taskKind === "組み立て")!;
    let { run } = drive(o, emptyRun(o), [{ t: "boss", text: "頼む", at: 1 }, ...say(lead.id, "[[依頼:" + agentAddress(o.staff[3]) + "]]\n組み立てて。\n[[/依頼]]", 2)]);
    const r = drive(o, run, [{ t: "agent", staffId: murakami.id, ev: { kind: "error", message: "CLI が落ちた" }, at: 5 }]);
    run = r.run;
    const sent = r.effects.find((e) => e.t === "send") as { staffId: string; text: string };
    expect(sent.staffId).toBe(lead.id);
    expect(sent.text).toContain("途中で止まりました");
    expect(run.staff[murakami.id].status).toBe("idle");
    expect(run.staff[murakami.id].started).toBe(false);
  });

  it("許可を求められたら社長の番になり、答えると続きに戻る", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    let { run } = drive(o, emptyRun(o), [
      { t: "boss", text: "頼む", at: 1 },
      { t: "agent", staffId: lead.id, ev: { kind: "permission_request", request_id: "r1", tool_name: "Bash", input: { command: "npm install" } }, at: 2 },
    ]);
    expect(run.permissions).toHaveLength(1);
    expect(run.permissions[0].text).toContain("インストール");
    expect(run.busy).toBe(false);
    const r = drive(o, run, [{ t: "permission", askId: run.permissions[0].id, allow: true, at: 3 }]);
    run = r.run;
    expect(r.effects).toEqual([{ t: "permission", staffId: lead.id, requestId: "r1", allow: true }]);
    expect(run.staff[lead.id].status).toBe("working");
    expect(run.busy).toBe(true);
  });

  it("止めると、動いている全員に止める合図を出して社長の番に戻る", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const ogawa = o.staff.find((s) => s.taskKind === "デザイン設計")!;
    const { run } = drive(o, emptyRun(o), [{ t: "boss", text: "頼む", at: 1 }, ...say(lead.id, "[[依頼:" + agentAddress(o.staff[1]) + "]]\nやって。\n[[/依頼]]", 2)]);
    const r = step(run, o, { t: "stop", at: 9 }, "ja");
    expect(r.effects.map((e) => (e as { staffId: string }).staffId).sort()).toEqual([lead.id, ogawa.id].sort());
    expect(r.run.busy).toBe(false);
    expect(r.run.awaiting).toEqual([]);
  });

  it("トークンは同じターンの中で増えた分だけ足す（同じ数字が何度届いても二重に数えない）", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const { run } = drive(o, emptyRun(o), [
      { t: "boss", text: "頼む", at: 1 },
      { t: "agent", staffId: lead.id, ev: { kind: "usage_delta", input_tokens: 100, output_tokens: 10 }, at: 2 },
      { t: "agent", staffId: lead.id, ev: { kind: "usage_delta", input_tokens: 100, output_tokens: 40 }, at: 3 },
      { t: "agent", staffId: lead.id, ev: { kind: "usage_delta", input_tokens: 100, output_tokens: 40 }, at: 4 },
      ...say(lead.id, "はい。", 5),
      { t: "boss", text: "続き", at: 6 },
      { t: "agent", staffId: lead.id, ev: { kind: "usage_delta", input_tokens: 50, output_tokens: 5 }, at: 7 },
    ]);
    expect(run.usage.inputTokens).toBe(150);
    expect(run.usage.outputTokens).toBe(45);
  });

  it("道具を使う前のつぶやきは報告に入れない（最後の道具のあとの文だけを報告にする）", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const murakami = o.staff.find((s) => s.taskKind === "組み立て")!;
    const { run } = drive(o, emptyRun(o), [{ t: "boss", text: "頼む", at: 1 }, ...say(lead.id, "[[依頼:" + agentAddress(o.staff[3]) + "]]\n組み立てて。\n[[/依頼]]", 2)]);
    const r = drive(o, run, [
      { t: "agent", staffId: murakami.id, ev: { kind: "assistant_text", text: "まずファイルを見ます。" }, at: 5 },
      { t: "agent", staffId: murakami.id, ev: { kind: "tool_use", tool_use_id: "t9", tool_name: "Read", tool_input: { file_path: "a.md" } }, at: 6 },
      { t: "agent", staffId: murakami.id, ev: { kind: "tool_result", tool_use_id: "t9", is_error: false, content: "ok" }, at: 7 },
      ...say(murakami.id, "①組み立てました。", 8),
    ]);
    const sent = r.effects.find((e) => e.t === "send") as { text: string };
    expect(sent.text).toContain("①組み立てました。");
    expect(sent.text).not.toContain("まずファイルを見ます");
    expect(r.run.threads?.[murakami.id].find(x=>x.role==="tool")?.details?.notes).toEqual(["まずファイルを見ます。"]);
  });

  it("新しい仕事を頼むと、前の仕事の印と使った量を数え直す（会話の記録は残す）", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    let { run } = drive(o, emptyRun(o), [{ t: "boss", text: "1つ目", at: 1 }, ...say(lead.id, "終わりました。\n[[完了]]", 2)]);
    expect(run.usage.leadTurns).toBe(1);
    run = step(run, o, { t: "boss", text: "2つ目", at: 10 }, "ja").run;
    expect(run.usage.leadTurns).toBe(0);
    expect(run.log.filter((m) => m.kind === "boss")).toHaveLength(2);
    expect(run.staff[lead.id].task).toBe("2つ目");
  });

  it("開き直したあとは、動いていた仕事が止まっていることを社長に伝える", () => {
    const o = office();
    const { run } = drive(o, emptyRun(o), [{ t: "boss", text: "頼む", at: 1 }]);
    const after = reconcileRun(run, o, { afterRestart: true, locale: "ja" });
    expect(after.busy).toBe(false);
    expect(Object.values(after.staff).every((s) => s.status !== "working" && !s.started)).toBe(true);
    expect(after.log[after.log.length - 1].kind).toBe("system");
  });
});

describe("RUNner に「済んだタスク」として書き込む合図", () => {
  it("取りまとめ役が完了にしたら、社長の最初の指示を題にして1回出す。完了でない返事では出さない", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const notDone = drive(o, emptyRun(o), [{ t: "boss", text: "LPの見出しを直して", at: 1 }, ...say(lead.id, "途中です。", 2)]);
    expect(notDone.effects.some((e) => e.t === "runner_done")).toBe(false);
    const { effects } = drive(o, emptyRun(o), [{ t: "boss", text: "LPの\n見出しを直して", at: 1 }, ...say(lead.id, "直しました。\n[[完了]]", 2)]);
    const done = effects.filter((e) => e.t === "runner_done");
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ t: "runner_done", title: "LPの 見出しを直して", summary: "直しました。" });
  });

  it("最初の指示に鍵らしい文字が貼られていたら、題には出さない（会話の発言はそのまま）。値は作り物", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const said = "この鍵で API を呼んで Bearer SYNTHETIC_TEST_VALUE_0001";
    const { run, effects } = drive(o, emptyRun(o), [{ t: "boss", text: said, at: 1 }, ...say(lead.id, "呼びました。\n[[完了]]", 2)]);
    const done = effects.filter((e) => e.t === "runner_done");
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ title: "入力の内容を伏せた作業", summary: "呼びました。" });
    expect(run.log.find((m) => m.kind === "boss")!.text).toBe(said);
  });

  it("題の200字の切れ目に鍵がかかっても、切る前の指示の全体で確かめて題に出さない", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    for (const said of [`${"あ".repeat(190)} Bearer SYNTHETIC_TEST_VALUE_0001`, `${"あ".repeat(250)} Bearer SYNTHETIC_TEST_VALUE_0001`]) {
      const { effects } = drive(o, emptyRun(o), [{ t: "boss", text: said, at: 1 }, ...say(lead.id, "済みました。\n[[完了]]", 2)]);
      expect(effects.filter((e) => e.t === "runner_done").map((e) => (e as { title: string }).title)).toEqual(["入力の内容を伏せた作業"]);
    }
  });

  it("作業中に預けた指示が次の仕事になったときも、切る前の全体で確かめる", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    // 鍵を200字の切れ目より後ろに置く（切った題だけを見ても見つからない）
    const said = `${"あ".repeat(250)} Bearer SYNTHETIC_TEST_VALUE_0001`;
    const r = drive(o, emptyRun(o), [
      { t: "boss", text: "一つ目", at: 10 },
      { t: "boss", text: said, at: 15 },
      ...say(lead.id, "[[完了]]", 20),
      ...say(lead.id, "済みました。\n[[完了]]", 30),
    ]);
    const all = r.effects.filter((e) => e.t === "runner_done").map((e) => (e as { title: string }).title);
    expect(all.at(-1)).toBe("入力の内容を伏せた作業");
    expect(all.every((x) => !x.includes("Bearer"))).toBe(true);
  });

  // 値はすべて作り物
  it.each([
    "次のテスト環境を確認して。\nAPIキー\nabc12345",
    "管理画面に入って直して。\n\n| 項目 | 値 |\n|---|---|\n| パスワード | BlueMoon! |",
    "次のテスト環境を確認して。\r\nパスワード\r\n\r\nbluemoonriver",
  ])("行を分けて書いた鍵も、改行を詰める前の文で見つけて題に出さない（すぐ始めた仕事・預けた仕事）：%s", (said) => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const titles = (inputs: OfficeInput[]) => drive(o, emptyRun(o), inputs).effects.flatMap((e) => (e.t === "runner_done" ? [e.title] : []));
    expect(titles([{ t: "boss", text: said, at: 10 }, ...say(lead.id, "済みました。\n[[完了]]", 20)])).toEqual(["入力の内容を伏せた作業"]);
    expect(titles([{ t: "boss", text: "一つ目", at: 10 }, { t: "boss", text: said, at: 15 }, ...say(lead.id, "[[完了]]", 20), ...say(lead.id, "済みました。\n[[完了]]", 30)]).at(-1)).toBe("入力の内容を伏せた作業");
    // 改行や、Web から写した空白が入っていても、鍵の無い指示の題は今までどおり
    expect(titles([{ t: "boss", text: "パスワードの画面を\u00a0直して。\n\n- 見出し\n- 説明の文", at: 10 }, ...say(lead.id, "済みました。\n[[完了]]", 20)])).toEqual(["パスワードの画面を 直して。 - 見出し - 説明の文"]);
  });

  it("預けた指示で始めた仕事の題は、その仕事のあとに預けた別の指示では伏せない", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const r = drive(o, emptyRun(o), [
      { t: "boss", text: "一つ目", at: 10 },
      { t: "boss", text: "見出しを直して", at: 15 },
      ...say(lead.id, "[[完了]]", 20),
      { t: "boss", text: "https://example.com/check?code=demo を確かめて", at: 25 },
      ...say(lead.id, "直しました。\n[[完了]]", 30),
    ]);
    const all = r.effects.filter((e) => e.t === "runner_done").map((e) => (e as { title: string }).title);
    expect(all.slice(0, 2)).toEqual(["一つ目", "見出しを直して"]);
  });

  it("同じ書き出しの別の指示をあとから預けても、いまの仕事の題は判定し直さない", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const r = drive(o, emptyRun(o), [
      { t: "boss", text: "一つ目", at: 10 },
      { t: "boss", text: "見出しを直して", at: 15 },
      ...say(lead.id, "[[完了]]", 20),
      { t: "boss", text: "見出しを直して https://example.com/check?code=demo も", at: 25 },
      ...say(lead.id, "直しました。\n[[完了]]", 30),
    ]);
    const all = r.effects.filter((e) => e.t === "runner_done").map((e) => (e as { title: string }).title);
    expect(all.slice(0, 2)).toEqual(["一つ目", "見出しを直して"]);
  });

  it("前の版の保存（判定の結果を持たない題）は、会話の記録全体から題のもとを探す。見つからず上限の長さなら出さない", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const titleOf = (title: string, log: { text: string; at: number }[]) => {
      const started = drive(o, emptyRun(o), [{ t: "boss", text: "いまの仕事", at: 50 }]).run;
      const { titlePrivate: _, ...usage } = started.usage;
      const legacy = { ...started, usage: { ...usage, title }, log: [...log.map((m) => ({ id: `legacy-${m.at}`, kind: "boss" as const, staffId: null, ...m })), ...started.log.filter((m) => m.kind !== "boss")] };
      const r = drive(o, legacy, say(lead.id, "済みました。\n[[完了]]", 60));
      return r.effects.filter((e) => e.t === "runner_done").map((e) => (e as { title: string }).title);
    };
    const long = `${"あ".repeat(250)} Bearer SYNTHETIC_TEST_VALUE_0001`;
    // 作業の開始より前に預けた指示（目印つき）でも、題のもとだと分かれば全体で確かめる
    expect(titleOf("あ".repeat(200), [{ text: `【利用者から】\n${long}`, at: 5 }])).toEqual(["入力の内容を伏せた作業"]);
    // もとが見つからず、題が上限の長さ（切られたかもしれない）なら出さない。短い題はそのまま
    expect(titleOf("い".repeat(200), [])).toEqual(["入力の内容を伏せた作業"]);
    expect(titleOf("見出しを直して", [])).toEqual(["見出しを直して"]);
    // 短い題は指示の全体そのもの。同じ書き出しで鍵を含む別の（過去の）指示があっても伏せない
    expect(titleOf("見出しを直して", [{ text: "【利用者から】\n見出しを直して Bearer SYNTHETIC_TEST_VALUE_0001", at: 5 }, { text: "見出しを直して", at: 6 }])).toEqual(["見出しを直して"]);
    // 上限の長さの題は、目印を外して照合する。もとが見つかって鍵が無ければ出す
    expect(titleOf("う".repeat(200), [{ text: `【利用者から】\n${"う".repeat(250)}`, at: 5 }])).toEqual(["う".repeat(200)]);
    // 同じ書き出しの指示が複数あり、1つでも鍵らしい文字があれば出さない
    expect(titleOf("え".repeat(200), [{ text: "え".repeat(230), at: 5 }, { text: `${"え".repeat(220)} Bearer SYNTHETIC_TEST_VALUE_0001`, at: 6 }])).toEqual(["入力の内容を伏せた作業"]);
    expect(titleOf("見出しを直して", [{ text: "見出しを直して", at: 5 }, { text: "見出しを直して ?key=SYNTHETIC_TEST_VALUE_0001", at: 55 }])).toEqual(["見出しを直して"]);
  });

  it("題を決めたときの結果は、保存から開き直しても保たれる", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    const started = drive(o, emptyRun(o), [{ t: "boss", text: "見出しを直して", at: 50 }]).run;
    // もとの指示が記録に無くても、決めたときの結果（伏せる）を使う
    const saved = { ...started, usage: { ...started.usage, titlePrivate: true }, log: started.log.filter((m) => m.kind !== "boss") };
    const reopened = repairRun(JSON.parse(JSON.stringify(saved)), o)!;
    expect(reopened.usage.titlePrivate).toBe(true);
    const r = drive(o, reopened, say(lead.id, "済みました。\n[[完了]]", 60));
    expect(r.effects.filter((e) => e.t === "runner_done").map((e) => (e as { title: string }).title)).toEqual(["入力の内容を伏せた作業"]);
  });

  it("UNI の製品名で始まる普通の名前は伏せない（テーブル名・変数名・URL）", () => {
    const o = office();
    const lead = o.staff.find((s) => s.lead)!;
    for (const said of ["ureach_contact_tags の列を足して", "ureach_contactPreferences_v2 を調べて", "https://example.com/ucore_settingsPanelLayout を開いて"]) {
      const r = drive(o, emptyRun(o), [{ t: "boss", text: said, at: 1 }, ...say(lead.id, "[[完了]]", 2)]);
      expect(r.effects.filter((e) => e.t === "runner_done").map((e) => (e as { title: string }).title)).toEqual([said]);
    }
  });
});

it.each([
  ["外部の道具（x）を使っています", "外部の道具（x）を使おうとしています"], ["a.md を読んでいます", "a.md を読もうとしています"],
  ["a.md を書いています", "a.md を書こうとしています"], ["a.md を直しています", "a.md を直そうとしています"],
  ["「x」を含むファイルを探しています", "「x」を含むファイルを探そうとしています"], ["「x」を Web で調べています", "「x」を Web で調べようとしています"],
  ["コマンドを実行しています（git x）", "コマンドを実行しようとしています（git x）"], ["変更を送っています", "変更を送ろうとしています"],
  ["フォルダを作っています", "フォルダを作ろうとしています"], ["画像を縮小する", "画像を縮小する"],
])("許可を求める札は、まだしていない言い方にする：%s", (doing, ask) => expect(beforeDoing(doing)).toBe(ask));

describe("RUNner に書く仕事の題", () => {
  const titles = (effects: OfficeEffect[]) => effects.flatMap((e) => (e.t === "runner_done" ? [e.title] : []));
  const leadOf = (o: Office) => o.staff.find((s) => s.lead)!.id;

  it("途中で足した指示や OK ではなく、最初に頼んだことを題にする", () => {
    const o = office();
    const lead = leadOf(o);
    const r = drive(o, emptyRun(o), [
      { t: "boss", text: "LPの\n見出しを直して", at: 10 },
      ...say(lead, "直しています。", 20),
      { t: "boss", text: "色も変えて", at: 30 },
      ...say(lead, "終わりました。\n[[完了]]", 40),
    ]);
    expect(titles(r.effects)).toEqual(["LPの 見出しを直して"]);
  });

  it("完了のあとの次の仕事は、次の指示が題になる", () => {
    const o = office();
    const lead = leadOf(o);
    const first = drive(o, emptyRun(o), [{ t: "boss", text: "一つ目", at: 10 }, ...say(lead, "[[完了]]", 20)]);
    const second = drive(o, first.run, [{ t: "boss", text: "二つ目", at: 100 }, ...say(lead, "[[完了]]", 110)]);
    expect(titles(first.effects)).toEqual(["一つ目"]);
    expect(titles(second.effects)).toEqual(["二つ目"]);
  });

  it("担当に直接頼んだ仕事の題には、宛先や内部の目印を入れない", () => {
    const o = office();
    const member = o.staff.find((s) => !s.lead)!;
    const r = drive(o, emptyRun(o), [
      { t: "direct", staffId: member.id, text: "競合の料金を調べて", at: 10 },
      ...say(member.id, "調べました。", 20),
      ...say(leadOf(o), "[[完了]]", 30),
    ]);
    expect(titles(r.effects)).toEqual(["競合の料金を調べて"]);
  });

  it("手が空くまで預かった指示も、頼んだ言葉のまま題になる", () => {
    const o = office();
    const lead = leadOf(o);
    const member = o.staff.find((s) => !s.lead)!;
    const a = drive(o, emptyRun(o), [
      { t: "direct", staffId: member.id, text: "調査して", at: 10 },
      { t: "boss", text: "一覧にまとめて", at: 12 },
    ]);
    const b = drive(o, a.run, [...say(lead, "了解です。", 20), ...say(member.id, "調べました。", 30), ...say(lead, "[[完了]]", 40)]);
    const all = titles(b.effects);
    expect(all.every((x) => !x.includes("【"))).toBe(true);
    expect(all[0]).toBe("調査して");
  });
});
