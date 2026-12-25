/**
 * 従量制（Antigravity の設定先つき）の依頼は、確認画面に出した本文と同じ本文だけを送る。
 * 断った・確認中に宛先が変わったときは何も送らない。終了未確認の注意も確認前に本文へ入れる。
 * 停止の記録は窓ごとのモジュール変数なので、会社の id を試験ごとに分けている。
 */
import { afterEach, expect, it, vi } from "vitest";
import { agentSend, agentSendReview, agentSendReviewed, agentStart, agentStop, listenAgentEvents } from "../tauri";
import { emptyRun } from "./engine";
import { setStaffChoice } from "./model-options";
import { OfficeRunner } from "./runner";
import { loadRun, saveOffices } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { ToolReview } from "./tool-review";
import type { Office } from "./types";
import type { AppSettings } from "../types";

vi.mock("../tauri", () => ({
  isTauri: () => true, currentBranch: async () => "main", agentSend: vi.fn(async () => {}), agentSendReview: vi.fn(async () => true), agentSendReviewed: vi.fn(async () => {}), agentStart: vi.fn(async () => {}),
  agentStop: vi.fn(async () => {}), agentPermissionResponse: vi.fn(async () => {}), answerConversationTool: vi.fn(async () => {}),
  listenAgentEvents: vi.fn(async () => () => {}),
}));
vi.mock("../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));

const PROFILE = "a".repeat(64);
let dispose: (() => void) | undefined;
const tick = (ms = 5) => vi.advanceTimersByTimeAsync(ms);
afterEach(async () => {
  dispose?.();
  await tick();
  dispose = undefined;
  vi.useRealTimers();
  vi.clearAllMocks();
  localStorage.clear();
});

/** 取りまとめ役を Antigravity（設定先つき・毎回聞く）にした会社。review は確認画面の代わり。 */
async function setup(id: string, review: (request: ToolReview, w: { replace: (next: Office) => void; settings: AppSettings }) => Promise<boolean>) {
  vi.useFakeTimers();
  const settings = { authMode: "subscription" } as AppSettings;
  localStorage.setItem("unicrew.settings.v2", JSON.stringify(settings));
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "/fixture", now: 1 });
  office.id = id;
  office.autoLevel = "ask";
  const index = office.staff.findIndex((s) => s.lead);
  const lead = setStaffChoice({ ...office.staff[index], provider: "antigravity", cliProfile: PROFILE }, { model: "antigravity:demo-4" });
  office.staff[index] = lead;
  const member = office.staff.find((s) => !s.lead)!;
  member.provider = "claude";
  saveOffices([office]);
  loadRun(office);
  let live: Office = office;
  let run = emptyRun(office);
  const reviews: ToolReview[] = [];
  const control = { replace: (next: Office) => { live = next; }, settings };
  const runner = new OfficeRunner({
    getOffice: () => live, getRun: () => run, setRun: (next) => { run = next; },
    getLocale: () => "ja", getSettings: () => settings,
    reviewTool: async (request) => { reviews.push(request); return review(request, control); },
  });
  dispose = () => runner.dispose();
  await runner.attach();
  /** 取りまとめ役の接続（Antigravity で起動した物）へ送った本文 */
  const leadSends = () => {
    const wires = new Set(vi.mocked(agentStart).mock.calls.filter(([a]) => a.provider === "antigravity").map(([a]) => a.sessionId));
    // 従量制は確かめた本文として書き込む（agentSendReviewed）。成功した書き込みだけを、呼んだ順に並べる
    const written = (m: typeof agentSend | typeof agentSendReviewed) => {
      const mock = vi.mocked(m).mock;
      return mock.calls.flatMap((call, i) => (mock.settledResults[i]?.type === "rejected" || mock.results[i]?.type === "throw" || !wires.has(call[0]) ? [] : [{ order: mock.invocationCallOrder[i], body: call[1] }]));
    };
    return [...written(agentSend), ...written(agentSendReviewed)].sort((a, b) => a.order - b.order).map((x) => x.body);
  };
  const ask = async (text: string) => {
    runner.dispatch({ t: "boss", text, at: Date.now() });
    await tick();
  };
  const receive = () => vi.mocked(listenAgentEvents).mock.calls[0][0];
  return { office, lead, member, runner, reviews, leadSends, ask, receive, getRun: () => run, setRun: (next: typeof run) => { run = next; } };
}

it("確認して送る：確認画面に出した本文と同じ本文を1回だけ送る", async () => {
  const w = await setup("paid-ok", async () => true);
  await w.ask("調べてください");
  expect(w.reviews).toHaveLength(1);
  expect(w.reviews[0]).toMatchObject({ provider: "antigravity", purpose: "send", action: "demo-4" });
  expect(w.reviews[0].detail).toContain("調べてください");
  expect(w.leadSends()).toEqual([w.reviews[0].detail]);
  // 確認画面に出したモデルと、実際に起動したモデルが同じ（第42回の指摘＝起動側だけ差し替えても通っていた）
  const started = vi.mocked(agentStart).mock.calls.filter(([a]) => a.provider === "antigravity").map(([a]) => a.model);
  expect(started).toEqual(["uc-acp:" + w.reviews[0].action]);
});

it("断る：何も送らない", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const w = await setup("paid-no", async () => false);
    await w.ask("調べてください");
    expect(w.reviews).toHaveLength(1);
    expect(w.leadSends()).toHaveLength(0);
  } finally { warn.mockRestore(); }
});

it.each(["作業フォルダ", "担当の手順"])("確認中に宛先が変わったら、あとで OK しても送らない（%s）", async (change) => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const w = await setup("paid-moved-" + change, async (_request, c) => {
      // 確認画面を開いている間に、同じ会社のまま中身が変わった
      if (change === "作業フォルダ") c.replace({ ...w.office, workspace: "/other" });
      else c.replace({ ...w.office, staff: w.office.staff.map((s) => s.lead ? s : { ...s, manual: "別の手順" }) });
      return true;
    });
    await w.ask("調べてください");
    expect(w.reviews).toHaveLength(1);
    expect(w.reviews[0].current()).toBe(false);
    expect(w.leadSends()).toHaveLength(0);
  } finally { warn.mockRestore(); }
});

it("確認中に本文の材料が変わっても、送るのは確認画面に出した本文", async () => {
  const w = await setup("paid-body", async (_request, c) => {
    // 本文の頭に入る呼び名を確認中に変える（宛先は同じ）
    c.settings.userDisplayName = "別の名前";
    return true;
  });
  await w.ask("調べてください");
  expect(w.reviews).toHaveLength(1);
  expect(w.leadSends()).toEqual([w.reviews[0].detail]);
  // 確認したときの材料（呼び名なし）のまま送る。作り直した本文に差し替えない
  expect(w.reviews[0].detail).toContain("利用者を肩書で呼ばないでください。");
  expect(w.reviews[0].detail).not.toContain("別の名前");
});

it("終了を確かめられなかった接続がある会話：注意は確認画面の本文に入っていて、その本文を送る", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const w = await setup("paid-unconfirmed", async () => true);
    // 担当に直接頼み、その接続がエラーで止まる。停止は確かめられない
    w.runner.dispatch({ t: "direct", staffId: w.member.id, text: "点検する", at: Date.now() });
    await tick();
    const memberWire = vi.mocked(agentStart).mock.calls.find(([a]) => a.provider === "claude")![0].sessionId;
    vi.mocked(agentStop).mockRejectedValueOnce(new Error("停止を確認できない"));
    w.receive()({ kind: "error", session_id: memberWire, message: "試験用の接続エラー" });
    await tick();
    expect(vi.mocked(agentStop)).toHaveBeenCalledWith(memberWire);
    expect(w.reviews).toHaveLength(0);
    await w.ask("今も動いていますか");
    expect(w.reviews).toHaveLength(1);
    const review = w.reviews[0];
    expect(review.detail).toContain("今も動いていますか");
    expect(review.detail).toContain("終了を確かめられなかった");
    expect(w.leadSends().at(-1)).toBe(review.detail);
    expect(w.leadSends().filter((body) => body === review.detail)).toHaveLength(1);
  } finally { warn.mockRestore(); }
});

// Codex の確認（e26eb17d）：確認画面を待つ間に答えの宛先の仕事の版が進んだら（取り消し・付け替え）、確認を通しても答えを送らない
for (const moved of [false, true]) {
  it(moved ? "答えを運ぶ依頼の確認中に宛先の版が進んだら、確認を通しても答えを送らず、止めた指示に残す"
    : "答えを運ぶ依頼は、確認を通せば送る（毒味の対）", async () => {
    let onReview: (() => void) | undefined;
    const w = await setup("paid-answer-" + moved, async () => { onReview?.(); return true; });
    await w.ask("見出しを作って");
    const wire = vi.mocked(agentStart).mock.calls.find(([a]) => a.provider === "antigravity")![0].sessionId;
    w.receive()({ kind: "assistant_text", session_id: wire, text: "[[質問]]何文字までにしますか？[[/質問]]" });
    w.receive()({ kind: "result", session_id: wire, subtype: "success", cost_usd: null, usage: null });
    await tick();
    const q = w.getRun().asks?.find((a) => a.state === "shown")!;
    expect(q).toBeDefined();
    if (moved) onReview = () => w.setRun({ ...w.getRun(), jobRev: (w.getRun().jobRev ?? 0) + 1 });
    expect(w.runner.sendAnswer("42字で", q.id)).toBe(true);
    await tick();
    expect(w.reviews).toHaveLength(2);
    // 通した側はちょうど1回（二重に送らない）、版が進んだ側は0回
    expect(w.leadSends().filter((body) => body.includes("42字で"))).toHaveLength(moved ? 0 : 1);
    if (moved) {
      expect(w.getRun().asks?.some((a) => a.id === q.id) ?? false).toBe(false);
      expect(w.getRun().pausedRequests?.at(-1)?.text).toContain("42字で");
    }
  });
}

// 取りまとめ役の指摘（b3d97ad5）：Rust 側の確認の窓（従量制・文字数つき）を待つ間に宛先の仕事が取り消し・付け替えられたら、
// 書き込む直前の照合で止め、答えは失わない。Rust・外部の API は呼ばない（確認の窓は agentSendReview の模擬）
for (const change of ["none", "rev", "cancel"] as const) {
  it(change === "none" ? "Rust 側の確認を通したら、確かめた本文と同じ本文をちょうど1回送る（毒味の対）"
    : `Rust 側の確認の窓を待つ間に宛先の仕事が${change === "rev" ? "付け替えられ" : "取り消され"}たら、答えを書き込まずに残す`, async () => {
    const w = await setup("paid-native-" + change, async () => true);
    await w.ask("見出しを作って");
    const wire = vi.mocked(agentStart).mock.calls.find(([a]) => a.provider === "antigravity")![0].sessionId;
    w.receive()({ kind: "assistant_text", session_id: wire, text: "[[質問]]何文字までにしますか？[[/質問]]" });
    w.receive()({ kind: "result", session_id: wire, subtype: "success", cost_usd: null, usage: null });
    await tick();
    const q = w.getRun().asks?.find((a) => a.state === "shown")!;
    expect(q).toBeDefined();
    const job = w.getRun().jobId;
    vi.mocked(agentSendReview).mockImplementationOnce(async () => {
      if (change === "rev") w.setRun({ ...w.getRun(), jobRev: (w.getRun().jobRev ?? 0) + 1 });
      if (change === "cancel" && job) w.runner.dispatch({ t: "job_cancel", job, at: Date.now() });
      return true;
    });
    const before = vi.mocked(agentSendReview).mock.calls.length;
    expect(w.runner.sendAnswer("42字で", q.id)).toBe(true);
    await tick();
    const reviewed = vi.mocked(agentSendReview).mock.calls.slice(before);
    expect(reviewed).toHaveLength(1);
    expect(reviewed[0][1]).toContain("42字で");
    const sent = w.leadSends().filter((body) => body.includes("42字で"));
    if (change === "none") {
      expect(sent).toEqual([reviewed[0][1]]);
    } else {
      expect(sent).toHaveLength(0);
      // 答えは黙って消さない（止めた指示・確認の記録のどちらかに残る）
      const kept = [...(w.getRun().pausedRequests ?? []).map((p) => p.text), ...(w.getRun().asks ?? []).map((a) => a.answer ?? "")];
      expect(kept.some((text) => text.includes("42字で"))).toBe(true);
    }
  });
}

// 取りまとめ役の指摘（a0ecb7b4）：Rust 側で許しが揃わない（期限切れ・使い済み・本文や接続先の違い）ときは書き込まれない。
// そのときは確かめと照合からやり直し、窓を待ったあと照合せずに書き込む経路を作らない。2回揃わなければ止める（費用0の模擬）
for (const kind of ["retry", "moved", "twice"] as const) {
  it({ retry: "許しが揃わなかったら、確かめと照合からやり直し、確かめた本文をちょうど1回書き込む",
    moved: "やり直しの確かめを待つ間に宛先の版が進んだら、書き込まずに答えを残す",
    twice: "2回続けて許しが揃わなければ、書き込まずに止め、答えを残す" }[kind], async () => {
    const w = await setup("paid-stale-" + kind, async () => true);
    await w.ask("見出しを作って");
    const wire = vi.mocked(agentStart).mock.calls.find(([a]) => a.provider === "antigravity")![0].sessionId;
    w.receive()({ kind: "assistant_text", session_id: wire, text: "[[質問]]何文字までにしますか？[[/質問]]" });
    w.receive()({ kind: "result", session_id: wire, subtype: "success", cost_usd: null, usage: null });
    await tick();
    const q = w.getRun().asks?.find((a) => a.state === "shown")!;
    expect(q).toBeDefined();
    const stale = async () => { throw "CLI_PROFILE_REVIEW_STALE"; };
    vi.mocked(agentSendReviewed).mockImplementationOnce(stale);
    if (kind === "twice") vi.mocked(agentSendReviewed).mockImplementationOnce(stale);
    const reviewsBefore = vi.mocked(agentSendReview).mock.calls.length;
    vi.mocked(agentSendReview).mockImplementationOnce(async () => true);
    vi.mocked(agentSendReview).mockImplementationOnce(async () => {
      if (kind === "moved") w.setRun({ ...w.getRun(), jobRev: (w.getRun().jobRev ?? 0) + 1 });
      return true;
    });
    expect(w.runner.sendAnswer("42字で", q.id)).toBe(true);
    await tick();
    // 窓は毎回 agentSendReview（確かめだけ）で出す。書き込みは確かめた本文として送る経路だけ
    expect(vi.mocked(agentSendReview).mock.calls.length - reviewsBefore).toBe(2);
    expect(vi.mocked(agentSend).mock.calls.filter(([, body]) => body.includes("42字で"))).toHaveLength(0);
    const sent = w.leadSends().filter((body) => body.includes("42字で"));
    if (kind === "retry") {
      expect(sent).toHaveLength(1);
      expect(vi.mocked(agentSendReview).mock.calls.at(-1)![1]).toBe(sent[0]);
    } else {
      expect(sent).toHaveLength(0);
      const kept = [...(w.getRun().pausedRequests ?? []).map((p) => p.text), ...(w.getRun().asks ?? []).map((a) => a.answer ?? "")];
      expect(kept.some((text) => text.includes("42字で"))).toBe(true);
    }
  });
}

// Codex の確認（964b7d8c）：本人の OK は、入力欄の発言でなくても本人の操作として従量制で渡す（確認画面と Rust の窓は毎回通す）
for (const accept of [true, false]) {
  it(accept ? "本人が確認に OK したら、確認画面と Rust の窓を通して1回だけ渡す" : "本人の OK でも、確認画面で断ったら渡さない（毒味の対）", async () => {
    let calls = 0;
    const w = await setup("paid-approve-" + accept, async () => (++calls === 1 ? true : accept));
    await w.ask("見出しを作って");
    const wire = vi.mocked(agentStart).mock.calls.find(([a]) => a.provider === "antigravity")![0].sessionId;
    w.receive()({ kind: "assistant_text", session_id: wire, text: "[[確認:見出しの案]]見出しを3案にしました[[/確認]]" });
    w.receive()({ kind: "result", session_id: wire, subtype: "success", cost_usd: null, usage: null });
    await tick();
    const ap = w.getRun().asks?.find((a) => a.state === "shown" && a.kind === "approval")!;
    expect(ap).toBeDefined();
    const before = w.leadSends().length;
    const native = vi.mocked(agentSendReview).mock.calls.length;
    expect(w.runner.answerApproval(ap.id, true, "")).toBe(true);
    await tick();
    expect(w.reviews).toHaveLength(2);
    expect(w.leadSends().length - before).toBe(accept ? 1 : 0);
    expect(vi.mocked(agentSendReview).mock.calls.length - native).toBe(accept ? 1 : 0);
  });
}
