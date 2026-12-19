/**
 * 道具を使う前に書いた依頼の合図を、返事の終わりで捨てない。
 * 2026-12-20 実際の会話で、取りまとめ役が「[[依頼:…]]」を書いた直後に道具（確認のコマンド）を使い、
 * その後の文だけが読まれたため、依頼が相手に届かなかった。取りまとめ役は「いま見てもらっています」と答え、
 * 画面は「完了」のままだった。
 */
import { describe, expect, it } from "vitest";
import { agentAddress } from "./agents";
import { emptyRun, step } from "./engine";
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
  send({ t: "boss", text: "頼む", at: 2 });
  send({ t: "started", staffId: lead.id });
  return {
    office, lead, a, b, send, say, get run() { return run; },
    sentTo: (id: string) => effects.flatMap((e) => (e.t === "send" && e.staffId === id ? [e.text] : [])),
    inbox: (id: string) => (run.threads?.[id] ?? []).filter((t) => t.role === "in").map((t) => t.text),
  };
}

const tool = (id: string): OfficeAgentEvent[] => [
  { kind: "tool_use", tool_use_id: id, tool_name: "Bash", tool_input: { command: "git status" } },
  { kind: "tool_result", tool_use_id: id, content: "clean", is_error: false },
];
const END: OfficeAgentEvent = { kind: "result", subtype: "success", usage: { input_tokens: 5, output_tokens: 2 } };
const ask = (to: string, body: string) => `[[依頼:${to}]]\n${body}\n[[/依頼]]`;

describe("道具の前に書いた依頼", () => {
  it("道具の後の文に依頼が無くても、前に書いた依頼を相手に届ける", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: `監査を頼みます。\n\n${ask(agentAddress(w.a), "続きの3回分を見てください")}` },
      ...tool("t1"),
      { kind: "assistant_text", text: "続きの3回分を、いま見てもらっています。" }, END);
    expect(w.sentTo(w.a.id).join("\n")).toContain("続きの3回分を見てください");
    expect(w.inbox(w.a.id)).toHaveLength(1);
    expect(w.run.awaiting).toEqual([w.a.id]);
    expect(w.run.staff[w.lead.id].status).toBe("waiting");
    // 画面に出す返事は、最後の文だけ（合図は出さない）
    expect(w.run.log.at(-1)?.text).toBe("続きの3回分を、いま見てもらっています。");
  });

  it("同じ依頼を道具の後でもう一度書いても、1回だけ届ける", () => {
    const w = world();
    const same = ask(agentAddress(w.a), "F5とF9を直してください");
    w.say({ kind: "assistant_text", text: same }, ...tool("t1"), { kind: "assistant_text", text: same }, END);
    const sent = w.sentTo(w.a.id);
    expect(sent).toHaveLength(1);
    expect(sent[0].split("F5とF9を直してください")).toHaveLength(2);
  });

  it("同じ相手へ道具の後で書き直した依頼があれば、後のほうを届ける", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "古い頼み") }, ...tool("t1"),
      { kind: "assistant_text", text: ask(agentAddress(w.a), "新しい頼み") }, END);
    const sent = w.sentTo(w.a.id).join("\n");
    expect(sent).toContain("新しい頼み");
    expect(sent).not.toContain("古い頼み");
  });

  it("道具の前と後で別の相手に書いた依頼は、両方に届ける", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "Aの仕事") }, ...tool("t1"),
      { kind: "assistant_text", text: ask(agentAddress(w.b), "Bの仕事") }, END);
    expect(w.sentTo(w.a.id).join("\n")).toContain("Aの仕事");
    expect(w.sentTo(w.b.id).join("\n")).toContain("Bの仕事");
    expect([...w.run.awaiting].sort()).toEqual([w.a.id, w.b.id].sort());
  });

  it("囲みの中に例として書いた依頼は、道具の前でも届けない", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: "書き方の例：\n```\n" + ask(agentAddress(w.a), "例です") + "\n```" }, ...tool("t1"),
      { kind: "assistant_text", text: "以上です。" }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(0);
    expect(w.run.awaiting).toEqual([]);
  });

  it("失敗で終わった返事・止めた返事では、道具の前の依頼も届けない", () => {
    for (const end of ["failed", "stop", "denied"] as const) {
      const w = world();
      w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "頼み") }, ...tool("t1"));
      if (end === "failed") w.say({ kind: "result", subtype: "error_during_execution" });
      else if (end === "stop") w.send({ t: "stop", at: 30 });
      else {
        // 許可を断られて、そこで返事を終えた
        w.say({ kind: "permission_request", request_id: "r", tool_name: "Bash", input: { command: "rm -rf old" } });
        w.send({ t: "permission", askId: w.run.permissions[0].id, allow: false, at: 20 });
        w.say({ kind: "result", subtype: "interrupted" });
      }
      expect(w.run.staff[w.lead.id].carried, end).toBeUndefined();
      expect(w.sentTo(w.a.id)).toHaveLength(0);
      expect(w.run.awaiting).toEqual([]);
      // 次の返事に持ち越さない
      w.send({ t: "boss", text: "次の話", at: 40 });
      w.send({ t: "started", staffId: w.lead.id });
      w.say({ kind: "assistant_text", text: "わかりました。" }, END);
      expect(w.sentTo(w.a.id)).toHaveLength(0);
    }
  });

  it("返事が終わったら持ち越さない（次の返事で同じ依頼を重ねて送らない）", () => {
    const w = world();
    w.say({ kind: "assistant_text", text: ask(agentAddress(w.a), "一度だけ") }, ...tool("t1"), { kind: "assistant_text", text: "頼みました。" }, END);
    w.send({ t: "agent", staffId: w.a.id, ev: { kind: "assistant_text", text: "終わりました。" }, at: 50 });
    w.send({ t: "agent", staffId: w.a.id, ev: END, at: 51 });
    w.say({ kind: "assistant_text", text: "受け取りました。" }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(1);
  });

  it("裏の処理を始めた返事の依頼は、その処理の結果が届いた返事の終わりで届ける", () => {
    const w = world();
    const task: ProviderTask = { id: "b1", run: "current", command: true, ambient: false };
    w.say({ kind: "provider_tasks", tasks: [task] },
      { kind: "assistant_text", text: ask(agentAddress(w.a), "結果を待ってから見てください") }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(0);
    w.say({ kind: "provider_tasks", tasks: [] }, { kind: "assistant_text", text: "処理が終わりました。" }, END);
    expect(w.sentTo(w.a.id)).toHaveLength(1);
    expect(w.run.awaiting).toEqual([w.a.id]);
  });
});
