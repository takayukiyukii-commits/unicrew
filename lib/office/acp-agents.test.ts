// @vitest-environment node
/** ACP で話す AI（Kimi・Qwen ほか）の、許可・道具の記録・失敗の扱い。Rust 側は src-tauri/src/providers/acp_transport/tests.rs。 */
import { describe, expect, it } from "vitest";
import { agentFailure, failureKind } from "./agent-failure";
import { leaveText } from "../agent-marks";
import { agentAddress } from "./agents";
import { emptyRun, step } from "./engine";
import { leadSystemPrompt, memberSystemPrompt } from "./protocol";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { AutoLevel, OfficeAgentEvent, OfficeEffect, OfficeInput } from "./types";

function world(autoLevel: AutoLevel = "ask") {
  const o = { ...buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験", workspace: "D:/work", now: 1 }), autoLevel };
  let run = emptyRun(o);
  const effects: OfficeEffect[] = [];
  const lead = o.staff.find((s) => s.lead)!;
  const member = o.staff.find((s) => !s.lead)!;
  const send = (input: OfficeInput) => {
    const r = step(run, o, input, "ja");
    run = r.run;
    effects.push(...r.effects);
    return r.effects;
  };
  const agent = (staffId: string, ...evs: OfficeAgentEvent[]) => evs.flatMap((ev) => send({ t: "agent", staffId, ev, at: 10 }));
  send({ t: "boss", text: "頼む", at: 2 });
  return { o, lead, member, send, agent, effects, get run() { return run; },
    handOver() {
      agent(lead.id, { kind: "assistant_text", text: `[[依頼:${agentAddress(member)}]]やって[[/依頼]]` }, { kind: "result", subtype: "success" });
    },
    deny() { return send({ t: "permission", askId: run.permissions[0].id, allow: false, at: 11 }); },
    report: () => effects.flatMap((e) => e.t === "send" && e.staffId === lead.id ? [e.text] : []).at(-1)! };
}
const ask = (input: Record<string, unknown> | null, tool_name = "Bash"): OfficeAgentEvent => ({ kind: "permission_request", request_id: "r", tool_name, input });
const END: OfficeAgentEvent = { kind: "result", subtype: "success" };
const buttons = (effects: OfficeEffect[]) => effects.flatMap((e) => e.t === "attention" ? e.ask?.actions.map((a) => a.id) ?? [] : []);

describe("許可の札", () => {
  it("中身が届いていない求めは、そう書き、通知から直接は許可させない", () => {
    const w = world();
    expect(buttons(w.agent(w.lead.id, ask(null)))).toEqual(["open"]);
    expect(w.run.permissions[0].text).toContain("中身が届いていません");
  });

  it("説明だけが届いた求めは、説明を全部出す", () => {
    const w = world();
    expect(buttons(w.agent(w.lead.id, ask({ text: "rm -rf old" })))).toEqual(["allow", "deny"]);
    expect(w.run.permissions[0].text).toContain("rm -rf old");
  });

  it("入力の要らない道具は、これまでどおり", () => {
    const w = world();
    expect(buttons(w.agent(w.lead.id, ask({}, "Read")))).toEqual(["allow", "deny"]);
    expect(w.run.permissions[0].text).not.toContain("届いていません");
  });

  it("自動で通したときの記録にも、届いていないことを残す", () => {
    const w = world("tools");
    w.agent(w.lead.id, ask(null));
    expect(w.run.autoLog?.[0].text).toContain("中身が届いていません");
  });
});

describe("道具の記録", () => {
  const start = (id: string, tool_input: Record<string, unknown>): OfficeAgentEvent => ({ kind: "tool_use", tool_use_id: id, tool_name: "Edit", tool_input });

  it("後から届いた入力で同じ記録を埋め、作ったファイルを成果物と報告に入れる。失敗した物は入れない", () => {
    const w = world();
    w.handOver();
    w.agent(w.member.id, { kind: "assistant_text", text: "これから書きます" }, start("a", {}), start("a", { file_path: "D:/work/index.html" }),
      start("b", { path: "D:/work/ng.html" }), { kind: "tool_result", tool_use_id: "b", is_error: true, content: "" },
      { kind: "assistant_text", text: "書きました" });
    expect(Object.keys(w.run.staff[w.member.id].tools)).toEqual(["a", "b"]);
    w.agent(w.member.id, END);
    expect(w.run.deliveries.map((d) => d.artifact.target)).toEqual(["D:/work/index.html"]);
    expect(w.report()).toContain("作った・直したファイル:\n- D:/work/index.html");
    expect(w.report()).not.toMatch(/ng\.html|これから書きます/);
  });
});

describe("許可を断った後", () => {
  it("返事の文が無いまま終わった担当は、途中で終えたと画面と報告に出す", () => {
    const w = world();
    w.handOver();
    w.agent(w.member.id, ask({ command: "npm test" }));
    w.deny();
    w.agent(w.member.id, END);
    expect(w.run.threads?.[w.member.id]?.at(-1)).toMatchObject({ role: "system", text: expect.stringContaining("許可が断られたので、途中で終えました") });
    expect(w.run.staff[w.member.id].status).toBe("idle");
    expect(w.report()).toMatch(/は途中で止まりました】\n利用者が許可を断ったので、途中で終えました。/);
  });

  it("直接頼んだ AI でも、途中で終えたと出す", () => {
    const w = world();
    w.agent(w.lead.id, ask({ command: "npm test" }));
    w.deny();
    w.agent(w.lead.id, END);
    expect(w.run.log.at(-1)).toMatchObject({ kind: "system", text: expect.stringContaining("途中で終えました") });
    // 次の返事には持ち越さない
    w.send({ t: "boss", text: "別の方法で", at: 12 });
    w.agent(w.lead.id, END);
    expect(w.run.log.filter((m) => m.text.includes("途中で終えました"))).toHaveLength(1);
  });

  // 断ると、止まったという知らせで番を終える AI がある（Qwen・Kimi など）
  const STOPPED: OfficeAgentEvent = { kind: "result", subtype: "interrupted" };
  it("断られて止まった依頼先は、失敗とは言わず、途中の文を残して1行だけで終える", () => {
    const w = world();
    w.agent(w.lead.id, { kind: "assistant_text", text: `直します。\n[[依頼:${agentAddress(w.member)}]]消して[[/依頼]]` }, ask({ command: "npm test" }));
    w.send({ t: "boss", text: "次もお願い", at: 11 });
    w.deny();
    const sent = w.agent(w.lead.id, STOPPED).filter((e) => e.t === "send");
    expect(w.run.log.map((m) => m.text).filter((text) => /止まりました|途中で終えました/.test(text))).toEqual([expect.stringContaining("許可が断られたので、途中で終えました")]);
    expect(w.run.log.some((m) => m.kind === "lead" && m.text === "直します。")).toBe(true);
    // 途中の文に書かれた依頼は渡さない。預かっていた次の指示は渡す
    expect(sent).toEqual([expect.objectContaining({ staffId: w.lead.id, text: expect.stringContaining("次もお願い") })]);
  });

  it("OpenCode は、断ったあとの依頼を起動からやり直す。ほかの AI はつないだまま続ける", () => {
    for (const provider of ["opencode", "qwen"] as const) {
      const w = world();
      w.lead.provider = provider;
      w.agent(w.lead.id, ask({ command: "npm test" }));
      w.send({ t: "boss", text: "次もお願い", at: 11 });
      w.deny();
      const order = w.agent(w.lead.id, STOPPED).filter((e) => e.t === "stop" || e.t === "send").map((e) => e.t);
      expect(order).toEqual(provider === "opencode" ? ["stop", "send"] : ["send"]);
    }
  });

  it("断られて止まった担当は、断られたことを報告に書く", () => {
    const w = world();
    w.handOver();
    w.agent(w.member.id, ask({ command: "npm test" }));
    w.deny();
    w.agent(w.member.id, STOPPED);
    const thread = w.run.threads![w.member.id].filter((m) => m.role === "system");
    expect(thread.map((m) => m.text)).toEqual([expect.stringContaining("許可が断られたので、途中で終えました")]);
    expect(w.report()).toMatch(/は途中で止まりました】\n利用者が許可を断ったので、途中で終えました。/);
    expect(w.report()).not.toContain("起きたこと");
  });

  it("断っていないのに止まったときは、これまでどおり失敗として出す", () => {
    const w = world();
    w.agent(w.lead.id, STOPPED);
    expect(w.run.log.at(-1)?.text).toContain("作業が止まりました");
  });

  it("断った後に返事を書いた AI は、ふつうの報告として扱う", () => {
    const w = world();
    w.handOver();
    w.agent(w.member.id, ask({ command: "npm test" }));
    w.deny();
    w.agent(w.member.id, { kind: "assistant_text", text: "試験をせずに直しました" }, END);
    expect(w.report()).toContain("からの報告】\n試験をせずに直しました");
    expect(w.report()).not.toContain("断った");
    expect(w.run.staff[w.member.id].status).toBe("done");
  });
});

it("ネットの AI で動くというお知らせを、会話に出す", () => {
  const w = world();
  w.agent(w.lead.id, { kind: "notice", code: "OPENCODE_ONLINE" });
  expect(w.run.log.at(-1)).toMatchObject({ kind: "system", text: expect.stringContaining("会話は PC の外へ送られます") });
  // 担当に任せたときは、担当の会話と中心の会話の両方に出す
  const told = (list: { text: string }[] = []) => list.filter((m) => m.text.includes("会話は PC の外へ送られます")).length;
  const team = world();
  team.handOver();
  team.agent(team.member.id, { kind: "notice", code: "OPENCODE_ONLINE" });
  expect([told(team.run.log), told(team.run.threads?.[team.member.id])]).toEqual([1, 1]);
});

it("会話を PC の外へ送る許しは、完全自動でも計画中でも本人に聞く", () => {
  const leave: OfficeAgentEvent = { kind: "permission_request", request_id: "send-outside-perm-0", tool_name: "OPENCODE_ONLINE", input: {} };
  for (const planning of [false, true]) {
    const w = world("full");
    if (planning) w.run.staff[w.lead.id].planning = true;
    const effects = w.agent(w.lead.id, leave);
    expect(effects.some((e) => e.t === "permission")).toBe(false);
    expect(w.run.permissions).toEqual([expect.objectContaining({ complete: true, text: expect.stringContaining("PC の外へ送ってよいですか") })]);
    expect(w.send({ t: "auto", at: 40 }).some((e) => e.t === "permission")).toBe(false);
    expect(w.run.permissions).toHaveLength(1);
  }
});

it("外へ送る確認の文は、送り先の種類に合わせる（ネットの AI／設定に書かれた別の PC／確かめられない・R8-1）", () => {
  const ask = (tool_name: string, input: Record<string, unknown>) => {
    const w = world("full");
    w.agent(w.lead.id, { kind: "permission_request", request_id: "send-outside-perm-0", tool_name, input });
    expect(w.run.permissions).toHaveLength(1);
    return w.run.permissions[0].text;
  };
  const online = ask("OPENCODE_ONLINE", {});
  expect(online).toContain("ネットの無料の AI");
  expect(online).toContain("Ollama を起動");
  const remote = ask("OPENCODE_REMOTE", { host: "192.168.1.50" });
  expect(remote).toBe("この依頼とこの会話は、OpenCode の設定に書かれた別のパソコン（192.168.1.50）へ送られます。送ってよいですか？ 許可すると、次にこの PC の AI で動くまでは聞きません。この PC の中だけで動かすには、断ってから OpenCode の設定の送り先を見直してください。");
  for (const input of [{}, { host: "" }, { host: 5 }]) expect(ask("OPENCODE_REMOTE", input)).toContain("設定に書かれた別のパソコンへ送られます");
  const unsure = ask("OPENCODE_UNSURE", {});
  expect(unsure).toContain("送り先を確かめられませんでした");
  // ネットの無料の AI や Ollama の起動は、別の PC・確かめられないときの文に出さない
  for (const text of [remote, unsure]) expect(text).not.toMatch(/ネットの無料|Ollama を起動/);
  expect(leaveText("en", "OPENCODE_REMOTE", { host: "gpu-box" })).toContain("another computer (gpu-box)");
  expect(leaveText("en", "OPENCODE_UNSURE")).not.toContain("free online AI");
  // お知らせも、種類ごとに中心の会話に出す
  for (const [code, shown] of [["OPENCODE_REMOTE", "別のパソコンの AI で動きます"], ["OPENCODE_UNSURE", "送り先を確かめられない"]]) {
    const team = world();
    team.handOver();
    team.agent(team.member.id, { kind: "notice", code });
    expect(team.run.log.some(m => m.text.includes(shown))).toBe(true);
  }
});

it("上限に達した失敗は待つことを、ほかの失敗は相手の文を案内する", () => {
  expect(failureKind("ACP_LIMIT_FAILED")).toBe("limit");
  expect(failureKind("acp_error:429 ACP_LIMIT_FAILED の説明")).toBeUndefined();
  expect(agentFailure("acp_error:connect ECONNREFUSED", "ja")).toBe("AI が失敗を返して止まりました（connect ECONNREFUSED）");
  for (const [subtype, shown] of [["ACP_LIMIT_FAILED", "上限に達したか"], ["acp_error:401 Incorrect API key provided: ***", "401 Incorrect API key"]]) {
    const w = world();
    w.handOver();
    w.agent(w.member.id, { kind: "result", subtype });
    expect(w.run.threads?.[w.member.id]?.at(-1)?.text).toContain(shown);
    expect(w.report()).toContain(shown);
    const direct = world();
    direct.agent(direct.lead.id, { kind: "result", subtype });
    expect(direct.run.log.at(-1)?.text).toContain(shown);
    expect(JSON.stringify([w.run, direct.run])).not.toMatch(/ACP_LIMIT_FAILED|acp_error/);
  }
});

it("取り消した質問は、1行で知らせて仕事は続ける", () => {
  const w = world();
  w.agent(w.lead.id, { kind: "notice", code: "ACP_QUESTION" });
  expect(w.run.log.at(-1)).toMatchObject({ kind: "system", text: expect.stringContaining("選択肢つきの質問") });
  expect(w.run.staff[w.lead.id].status).toBe("working");
});

it("画面に出せない動きをさせない決まりは、その AI だけに渡す", () => {
  const { o, lead, member } = world();
  const rules = (provider: string) => [leadSystemPrompt(o, { ...lead, provider } as typeof lead), memberSystemPrompt(o, { ...member, provider } as typeof member, lead)];
  const plain = rules("claude");
  const noPrompt = "版や設定によってファイル変更やコマンド実行の前に確認が出ない場合があります。";
  for (const [i, text] of rules("codex").entries()) {
    expect(text).toContain(noPrompt);
    expect(text.replace(noPrompt, "")).toBe(plain[i]);
  }
  for (const [provider, words] of [["kimi", "返事の文に書いて"], ["qwen", "裏で動かさず"]]) {
    for (const [i, text] of rules(provider).entries()) {
      expect(text).toContain(words);
      expect(plain[i]).not.toContain(words);
    }
  }
});
