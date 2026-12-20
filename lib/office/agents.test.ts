import { describe, expect, it } from "vitest";
import ja from "../messages/ja/common.json";
import en from "../messages/en/common.json";
import chatJa from "../messages/ja/chat.json";
import chatEn from "../messages/en/chat.json";
import { agentAddress, agentName, agentSessionKey, agentTitle, numberAgents, stampedName, taskKind, taskLabel } from "./agents";
import { findStaffByAddress, leadSystemPrompt, memberSystemPrompt } from "./protocol";
import { buildOffice, newStaff, OFFICE_TEMPLATES } from "./templates";
import { emptyRun, reconcileRun, step } from "./engine";
import { isOffice, repairRun } from "./store";
import { planSend } from "./runner";
import { workflowTeam } from "../workflow-schedule";
import { loadSettings, saveSettings, SETTINGS_KEY } from "../storage";
import { memberAt, requestSender } from "./assigned-work";

function project(id = "site") {
  return buildOffice({ name: "実験", workspace: "D:/sample", provider: "codex", template: OFFICE_TEMPLATES.find((t) => t.id === id)! });
}

describe("宛先IDと表示名", () => {
  it("同名10件を並べ替え・削除・再割り当てしても、古い宛先や略称を別の相手に送らない", () => {
    const start = project("company");
    const first = start.staff[1];
    const tenth = start.staff[9];
    const old = agentAddress(first);
    expect(agentName(start, tenth)).toBe("Codex 10");
    const reduced = numberAgents({ ...start, staff: [tenth, start.staff[0]] });
    for (const invalid of ["Codex 1", "Codex", "Codex 10", tenth.id, old, agentAddress(start.staff[0])]) {
      expect(findStaffByAddress(reduced, invalid)).toBeNull();
    }
    expect(findStaffByAddress(reduced, agentAddress(tenth))?.id).toBe(tenth.id);
    const extra = newStaff(reduced, null);
    expect(numberAgents({ ...reduced, staff: [...reduced.staff, extra] }).staff[2].assignment?.number).toBe(12);
    const assigned = numberAgents({ ...start, staff: [start.staff[0], { ...first, provider: "claude" }] });
    expect(findStaffByAddress(assigned, old)).toBeNull();
    const again = numberAgents({ ...assigned, staff: [start.staff[0], { ...assigned.staff[1], provider: "codex" }] });
    expect(findStaffByAddress(again, old)).toBeNull();
    expect(agentTitle("claude")).toBe("Claude");
    expect(agentAddress(assigned.staff[1])).toBe(encodeURIComponent(first.id) + "@claude." + assigned.staff[1].assignment?.number);
    expect(agentTitle("codex-acp")).toBe("Codex-ACP");
    expect(agentTitle("missing")).toBe("—");
    expect(agentTitle("__proto__")).toBe("—");
  });

  it("名簿に固定の業務区分だけを載せ、個別手順・旧人格はほかの AI に渡さない", () => {
    const o = project();
    const [lead, worker] = o.staff;
    Object.assign(worker, { name: "以前の名前", role: "旧口調", personalityId: "旧人格", manual: "非公開の確認項目" });
    Object.assign(o.staff[4], { taskKind: "未知の業務" });
    expect(taskLabel(worker, "ja")).toBe("デザイン設計");
    expect(taskLabel(worker, "en")).toBe("Design");
    expect(taskLabel(o.staff[2], "en")).toBe("Writing");
    expect(taskKind(o.staff[4])).toBe("");
    expect(taskLabel(o.staff[4], "en")).toBe("");
    const prompt = leadSystemPrompt(o, lead);
    for (const word of ["デザイン設計", "執筆", "組み立て", agentAddress(worker)]) expect(prompt).toContain(word);
    expect(prompt).not.toMatch(/非公開|以前の名前|旧口調|旧人格|未知の業務|社長|社員/);
    expect(memberSystemPrompt(o, worker, lead)).toContain(worker.manual);
    expect(memberSystemPrompt(o, worker, lead)).not.toMatch(/以前の名前|旧口調|旧人格/);
  });

  it("旧式の一覧・会話・権限・設定を読み、役割の名前や絵を適用しない", () => {
    const o = project("solo");
    const [lead, member] = o.staff;
    expect(isOffice(o)).toBe(true);
    Object.assign(member, { name: "旧名", look: { kind: "image", path: "旧画像" } });
    const line = { id: "before", at: 1, role: "in", text: "旧名と書いた原文", fromLead: "旧名", memberName: "旧名" };
    const repaired = repairRun({ ...emptyRun(o), threads: { [member.id]: [line] },
      autoLog: [{ id: "tool", at: 3, staffId: member.id, text: "作業" }] }, o)!;
    const previous = repaired.threads![member.id][0];
    lead.provider = "gemini";
    member.provider = "claude";
    expect(requestSender(previous)).toBe("Orchestrator(Codex)");
    expect(memberAt(previous, "Claude")).toBe("Codex 2");
    expect(previous.text).toBe(line.text);
    expect(stampedName(repaired.autoLog?.[0].agent)).toBe("Codex 2");
    const old = { defaultCharacterId: "旧名", personalityId: "旧口調", userAvatarPath: "本人画像", userDisplayName: "本人", authMode: "subscription" };
    const before = localStorage.getItem(SETTINGS_KEY);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(old));
      const settings = loadSettings();
      expect(settings).toMatchObject({ userAvatarPath: "本人画像", userDisplayName: "本人" });
      // 既定のキャラクターは「前のチャット」だけが使う。設定には残し、会話の AI の名前には使わない
      expect(settings.defaultCharacterId).toBe("旧名");
      expect(agentName(o, member)).not.toContain("旧名");
      expect(settings).not.toHaveProperty("personalityId");
      saveSettings(settings);
      expect(localStorage.getItem(SETTINGS_KEY)).not.toContain("旧口調");
    } finally {
      if (before === null) localStorage.removeItem(SETTINGS_KEY);
      else localStorage.setItem(SETTINGS_KEY, before);
    }
  });

  it("旧通知の宛名だけを読み替え、原文・操作・ファイル名と当時の割当を保つ", () => {
    const o = project("solo");
    const [lead, member] = o.staff;
    Object.assign(lead, { name: "旧A" });
    Object.assign(member, { name: "旧B" });
    const text = ["旧Aさんが旧Bさんに仕事を渡しました", "旧B reported to 旧A",
      "旧Bさんが 旧B.md を納品しました", "Automatically allowed 旧B's action: Read 旧B.txt", "原文に旧Bさんが 書いた内容"];
    const notices = text.map((value, i) => ({ id: String(i), staffId: member.id, text: value, at: i }));
    const saved = repairRun({ ...emptyRun(o), notices }, o)!;
    member.provider = "claude";
    const restored = repairRun(JSON.parse(JSON.stringify(saved)), o)!;
    expect(restored.notices.map((n) => n.text)).toEqual(text);
    expect(restored.notices.map((n) => n.display)).toEqual([
      "Orchestrator(Codex) が Codex 2 に仕事を渡しました", "Codex 2 reported to Orchestrator(Codex)",
      "Codex 2 が 旧B.md を納品しました", "Automatically allowed Codex 2's action: Read 旧B.txt", undefined,
    ]);
    expect(restored.notices.map((n) => n.agent?.number)).toEqual([1, 2, 2, 2, 2]);
  });

  it("人格を含み得る旧接続と番号だけの接続を再開せず、新しい接続だけを再開", () => {
    const o = project();
    const key = agentSessionKey(o, o.staff[0]);
    const setup = { started: true, running: null, key, rules: "作業手順", provider: "codex", hasResume: true };
    for (const savedKey of [undefined, "codex|D:/sample", ""]) expect(planSend({ ...setup, savedKey }).resume).toBe(false);
    expect(planSend({ ...setup, savedKey: key }).resume).toBe(true);
    Object.assign(o.staff[1], { provider: "unknown" });
    expect(workflowTeam(o, "subscription")).toBe("");
  });

  it.each(["[[質問]]確認の原文[[/質問]]", "[[確認:結果]]確認の原文[[/確認]]"])("別窓での割当変更を越えて承認や返答を送らない %s", (text) => {
    const o = project();
    const staffId = o.staff[0].id;
    let r = step(emptyRun(o), o, { t: "boss", text: "依頼", at: 1 }).run;
    r = step(r, o, { t: "agent", staffId, at: 2, ev: { kind: "assistant_text", text } }).run;
    r = step(r, o, { t: "agent", staffId, at: 3, ev: { kind: "result", subtype: "success" } }).run;
    const changed = numberAgents({ ...o, staff: o.staff.map((s) => s.lead ? { ...s, provider: "claude" as const } : s) });
    expect(step(r, changed, { t: "boss", text: "はい", at: 4 }).effects).toEqual([]);
    const restored = reconcileRun(repairRun(JSON.parse(JSON.stringify(r)), changed)!, changed, { afterRestart: true });
    expect(restored.approval).toBeNull();
    expect(restored.log.some((m) => m.kind === "question" && !m.answered)).toBe(false);
    expect(restored.log.some((m) => m.text.includes("確認の原文"))).toBe(true);
    expect(step(restored, changed, { t: "approve", ok: true, comment: "", at: 5 }).effects).toEqual([]);
  });
});

it("アプリが用意する日英の表示には Claude と書き、実際の宛先や番号は変えない", () => {
  for (const dictionary of [ja, en, chatJa, chatEn]) {
    expect(Object.values(dictionary).filter((text) => text.includes("Claude Code"))).toEqual([]);
  }
  expect(stampedName({ provider: "claude", number: 10 })).toBe("Claude 10");
});
