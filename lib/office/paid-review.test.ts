/**
 * 従量制（Antigravity の設定先つき）の依頼は、確認画面に出した本文と同じ本文だけを送る。
 * 断った・確認中に宛先が変わったときは何も送らない。終了未確認の注意も確認前に本文へ入れる。
 * 停止の記録は窓ごとのモジュール変数なので、会社の id を試験ごとに分けている。
 */
import { afterEach, expect, it, vi } from "vitest";
import { agentSend, agentStart, agentStop, listenAgentEvents } from "../tauri";
import { emptyRun } from "./engine";
import { setStaffChoice } from "./model-options";
import { OfficeRunner } from "./runner";
import { loadRun, saveOffices } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { ToolReview } from "./tool-review";
import type { Office } from "./types";
import type { AppSettings } from "../types";

vi.mock("../tauri", () => ({
  isTauri: () => true, currentBranch: async () => "main", agentSend: vi.fn(async () => {}), agentStart: vi.fn(async () => {}),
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
    return vi.mocked(agentSend).mock.calls.filter(([wire]) => wires.has(wire)).map(([, body]) => body);
  };
  const ask = async (text: string) => {
    runner.dispatch({ t: "boss", text, at: Date.now() });
    await tick();
  };
  const receive = () => vi.mocked(listenAgentEvents).mock.calls[0][0];
  return { office, lead, member, runner, reviews, leadSends, ask, receive, getRun: () => run };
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
