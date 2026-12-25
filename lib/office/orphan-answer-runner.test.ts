/**
 * 答える前に止まった仕事への答え（画面が表示していた質問の番号つき）を、実行役（runner）が送り手にどう返すか。
 * 前の版で保存した会話（questionJob／questionId）は、番号の合う質問だけその仕事に結び付けて読み直す。
 * - 止めた指示に残せたら「受け取った」（添付つきでも、どの AI にも送らない。添付し直すよう記録で知らせる）
 * - 止めた指示が上限で残せなければ「送れなかった」（入力欄の文と添付を消させない。質問は開いたまま）
 */
import { afterEach, expect, it, vi } from "vitest";
import { agentSend, agentStart } from "../tauri";
import type { Attachment } from "./attachments";
import { numberAgents } from "./agents";
import { attachmentStates, clearKeptAttachments, keptAttachment } from "./attach-hold";
import { BOSS_PREFIX, canTakeInstruction, emptyRun, reconcileRun } from "./engine";
import { queueLimit, requestTarget } from "./paused-requests";
import { OfficeRunner } from "./runner";
import { loadRun, saveOffices, saveRun } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { officeT } from "./i18n";
import type { AppSettings } from "../types";
import type { OfficeRun } from "./types";

vi.mock("../tauri", () => ({ answerConversationTool: vi.fn(async () => {}), agentMcpNames: vi.fn(async () => ({ entries: {}, partial: false })), isTauri: () => true, agentModelCatalog: vi.fn(), currentBranch: vi.fn(async () => "main"), checkWorktree: vi.fn(async () => {}), listenAgentEvents: vi.fn(async () => () => {}), agentStart: vi.fn(), getApiKeyState: vi.fn(async () => "device"), agentSend: vi.fn(async () => {}), steerAgent: vi.fn(async () => {}), agentStop: vi.fn(async () => {}), forceAgentStop: vi.fn(async () => {}), agentPermissionResponse: vi.fn(async () => {}) }));
vi.mock("../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));

const files: Attachment[] = [{ kind: "text", name: "memo.md", body: "資料の中身", size: 15 }];

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); localStorage.clear(); });

/** 取りまとめ役が「仕事A」について質問したまま、仕事A が止まり、いまの仕事は別になったところ。 */
async function orphaned(full: boolean, provider = "claude") {
  vi.useFakeTimers();
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
  const lead = office.staff.find((s) => s.lead)!;
  const member = office.staff.find((s) => !s.lead)!;
  lead.provider = provider as typeof lead.provider;
  member.provider = "codex";
  const assigned = numberAgents(office);
  Object.assign(member, assigned.staff[1]);
  office.agentNumbers = assigned.agentNumbers;
  expect(saveOffices([office])).toBe(true);
  loadRun(office);
  const base = emptyRun(office);
  const paused = full ? Array.from({ length: queueLimit }, (_, i) => ({ text: `前の指示 ${i + 1}`, at: i + 1, target: requestTarget(office) })) : undefined;
  // 前の版の保存（質問と仕事の結び付き）を、読み込むときと同じく確認・質問の正本へ移しておく
  let run: OfficeRun = reconcileRun({
    ...base, jobId: "job-now", questionJob: "job-old", questionId: "q-1",
    staff: { ...base.staff, [lead.id]: { ...base.staff[lead.id], status: "waiting" } },
    log: [{ id: "q-1", kind: "question", staffId: lead.id, text: "見出しをどうしますか？", at: 5, answered: false }],
    ...(paused ? { pausedRequests: paused } : {}),
  }, office, { locale: "ja" });
  expect(run.asks?.find((a) => a.id === "q-1")).toMatchObject({ state: "shown", job: "job-old" });
  expect(saveRun(run)).toBe(true);
  const runner = new OfficeRunner({
    getRun: () => run, setRun: (r) => { run = r; }, getOffice: () => office, getLocale: () => "ja",
    getSettings: () => ({ authMode: "subscription", autoPreview: false } as AppSettings),
  });
  await runner.attach();
  return { runner, office, lead, state: () => run, setRun: (r: OfficeRun) => { run = r; } };
}

it("添付つきの答えは、どの AI にも送らずに受け取り、本文を止めた指示に残す", async () => {
  const { runner, lead, state, office } = await orphaned(false);
  clearKeptAttachments();
  expect(runner.sendAttached("はい", lead.id, files, undefined, "q-1")).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  // 送らなかった添付は、手元の控えに「送らなかった」として残す（見えないまま残さない）
  expect(attachmentStates(office.id, lead.id)).toEqual(["unsent"]);
  expect(keptAttachment(office.id, lead.id)).toMatchObject({ state: "unsent", text: "はい", files, ask: { id: "q-1", text: "見出しをどうしますか？" } });
  expect(agentStart).not.toHaveBeenCalled();
  expect(agentSend).not.toHaveBeenCalled();
  expect(state().pausedRequests?.at(-1)).toMatchObject({ job: "job-old", text: expect.stringContaining("はい") });
  expect(state().log.some((m) => m.kind === "system" && m.text.includes("もう一度添付してください"))).toBe(true);
  expect(JSON.stringify(state())).not.toContain("資料の中身");
  runner.dispose();
});

it("預かった指示があっても、添付つきの答えで上限を数え漏らさない（31件目を受け取らない）", async () => {
  // 支払い方法は変わっていない（この会話は定額で動いている）。照合で預かった指示が先に止めた指示へ移らないようにする
  localStorage.setItem("unicrew.settings.v2", JSON.stringify({ authMode: "subscription" }));
  const { runner, office, lead, state, setRun } = await orphaned(true);
  (runner as unknown as { jobAuth: { office: string; mode: string } }).jobAuth = { office: office.id, mode: "subscription" };
  // 止めた指示 29 件＋預かった指示 1 件（合わせて上限）
  setRun({ ...state(), pausedRequests: state().pausedRequests!.slice(1), pending: [BOSS_PREFIX + "預かった指示"] });
  expect(saveRun(state())).toBe(true);
  expect(canTakeInstruction(state(), office)).toBe(false);
  expect(runner.sendAttached("それを消して", lead.id, files, undefined, "q-1")).toBe(false);
  // 預かった指示は全文のまま残り（止めた指示へ移っても）、答えは受け取らない
  const kept = [...(state().pausedRequests ?? []).map((p) => p.text), ...(state().pending ?? [])];
  expect(kept).toHaveLength(queueLimit);
  expect(kept.some((t) => t.includes("預かった指示"))).toBe(true);
  expect(kept.some((t) => t.includes("それを消して"))).toBe(false);
  expect(state().log.some((m) => m.kind === "boss" && m.text.includes("それを消して"))).toBe(false);
  expect(state().log.find((m) => m.id === "q-1")?.answered).toBe(false);
  // 入口で断ったのではなく、受け取らなかったことを記録で知らせた
  expect(state().log.at(-1)?.text).toContain("受け取っていません");
  expect(agentSend).not.toHaveBeenCalled();
  runner.dispose();
});

it("止めた仕事の報告が残っていても、添付つきの答えを受け取って止めた指示に残す", async () => {
  const { runner, lead, state, setRun } = await orphaned(false);
  setRun({ ...state(), jobs: [{ id: "job-old", state: "stopped", staff: [], at: 1 } as never],
    reports: [{ staffId: "x", text: "止める前の報告", files: [], failed: false, job: "job-old" }] });
  expect(saveRun(state())).toBe(true);
  expect(runner.sendAttached("それを消して", lead.id, files, undefined, "q-1")).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentSend).not.toHaveBeenCalled();
  expect(state().pausedRequests?.at(-1)).toMatchObject({ job: "job-old", text: expect.stringContaining("それを消して") });
  runner.dispose();
});

for (const quoted of [false, true]) it(`別の仕事の報告がそろっていても${quoted ? "（報告が利用者の同じ言葉を引用していても）" : ""}、添付つきの答えを止めた指示に残し、その報告は添付を付けずに渡す`, async () => {
  const { runner, office, lead, state, setRun } = await orphaned(false);
  const member = office.staff.find((s) => !s.lead)!;
  // 引用は、取りまとめ役へ送る答えの本文（利用者の言葉＋添付の件数の行）と同じ文字の並びにする
  const report = quoted ? "Bの報告です。\n" + BOSS_PREFIX + "それを消して\n" + officeT("attach.count", "ja", { n: 1 }) : "Bの報告です";
  setRun({ ...state(), jobs: [{ id: "job-b", staff: [member.id], at: 2 }],
    reports: [{ staffId: member.id, text: report, files: [], failed: false, job: "job-b" }] });
  expect(saveRun(state())).toBe(true);
  expect(runner.sendAttached("それを消して", lead.id, files, undefined, "q-1")).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(state().pausedRequests?.at(-1)).toMatchObject({ job: "job-old", text: expect.stringContaining("それを消して") });
  const calls = vi.mocked(agentSend).mock.calls;
  expect(calls.some((c) => String(c[1]).includes("Bの報告です"))).toBe(true);
  expect(calls.some((c) => String(c[1]).startsWith(BOSS_PREFIX + "それを消して"))).toBe(false);
  if (!quoted) expect(calls.some((c) => String(c[1]).includes("それを消して"))).toBe(false);
  expect(JSON.stringify(calls)).not.toContain("資料の中身");
  expect(calls.every((c) => !c[2] || (c[2] as unknown[]).length === 0)).toBe(true);
  runner.dispose();
});

it("止めた指示が上限なら、送れなかった扱いにする（入力欄の文と添付を残す）。質問も一覧も変えない", async () => {
  const { runner, office, lead, state } = await orphaned(true);
  const before = state();
  expect(canTakeInstruction(before, office)).toBe(false);
  expect(runner.sendAttached("それを消して", lead.id, files, undefined, "q-1")).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(agentStart).not.toHaveBeenCalled();
  expect(agentSend).not.toHaveBeenCalled();
  expect(state().pausedRequests).toBe(before.pausedRequests);
  expect(state().asks?.find((a) => a.id === "q-1")?.state).toBe("shown");
  expect(state().log.find((m) => m.id === "q-1")?.answered).toBe(false);
  expect(state().log.at(-1)).toMatchObject({ kind: "system", text: expect.stringContaining("受け取っていません") });
  expect(state().log.some((m) => m.kind === "boss")).toBe(false);
  expect(loadRun(office).log.at(-1)?.text).toContain("受け取っていません");
  runner.dispose();
});

// 裏で動かす会話は送る前の保存の手順を通らないので、答えを運ぶ送信をしない（受け付けず false。質問は開いたまま）
it("裏で動かす会話では、答えを受け付けず、どの AI にも送らない", async () => {
  const { runner, office, state, setRun } = await orphaned(false);
  setRun({ ...state(), jobs: [{ id: "job-old", staff: [], at: 1, title: "仕事A" }] });
  const background = new OfficeRunner({
    background: true, getRun: () => state(), setRun, getOffice: () => office, getLocale: () => "ja",
    getSettings: () => ({ authMode: "subscription", autoPreview: false } as AppSettings),
  });
  const before = state();
  expect(background.sendAnswer("20字で", "q-1")).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(state()).toBe(before);
  expect(agentSend).not.toHaveBeenCalled();
  expect(state().asks?.find((a) => a.id === "q-1")?.state).toBe("shown");
  // 毒味：同じ答えを表の会話で送れば受け付ける（試験の組み立てが答えを渡せる形であることを確かめる）
  expect(saveRun(state())).toBe(true);
  expect(runner.sendAnswer("20字で", "q-1")).toBe(true);
  background.dispose();
  runner.dispose();
});

// 答えを渡す送信は、送る前に保存できたときだけ送る（2026-12-22。保存より先に AI へ書くと、OK の重複で削除・公開を繰り返しうる）
for (const saved of [true, false]) {
  it(`答えを渡す前に会話を${saved ? "保存できれば受け付けて渡す（毒味の対）" : "保存できなければ受け付けず（false）、どの AI にも送らない。質問は開いたまま"}`, async () => {
    const { runner, office, state, setRun } = await orphaned(false);
    // 質問した仕事 job-old を止めて置いた仕事として残す（答えはその仕事の続きとして渡せる）
    setRun({ ...state(), jobs: [{ id: "job-old", staff: [], at: 1, title: "仕事A" }] });
    expect(saveRun(state())).toBe(true);
    if (!saved) localStorage.setItem("unicrew.projects.run.v1." + office.id, "別の窓が書いた会話");
    const before = state();
    expect(runner.sendAnswer("20字で", "q-1")).toBe(saved);
    if (saved) {
      expect(state().asks?.find((a) => a.id === "q-1")?.state).toBe("sending");
      expect(state().log.some((m) => m.kind === "boss" && m.text.includes("20字で"))).toBe(true);
      // 渡す前の形が保存されている（読み直しても、渡している途中＝届いたか分からない、として残る）
      expect(loadRun(office).asks?.find((a) => a.id === "q-1")?.state).toBe("unknown");
    } else {
      await vi.advanceTimersByTimeAsync(1);
      expect(state()).toBe(before);
      expect(agentSend).not.toHaveBeenCalled();
      expect(state().asks?.find((a) => a.id === "q-1")?.state).toBe("shown");
      // 同じ番号の OK・答えを、あとで保存できたときに二重に渡さない（受け付けていないので、答えは1回も記録されていない）
      expect(state().log.some((m) => m.kind === "boss")).toBe(false);
    }
    runner.dispose();
  });
}
