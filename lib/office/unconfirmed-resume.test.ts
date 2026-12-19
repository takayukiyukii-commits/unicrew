/**
 * 前の接続の終了を確かめられないとき、取りまとめ役の判断で同じ仕事を頼み直さない（二重に動くのを防ぐ）。
 * 停止の記録は窓ごとのモジュール変数なので、この試験は別ファイルに分けている。
 */
import { afterEach, expect, it, vi } from "vitest";
import { agentPermissionResponse, agentSend, agentStart, agentStop, answerConversationTool, listenAgentEvents } from "../tauri";
import { agentAddress } from "./agents";
import { emptyRun } from "./engine";
import { OfficeRunner } from "./runner";
import { loadRun, saveOffices } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { AppSettings } from "../types";

vi.mock("../tauri", () => ({
  isTauri: () => true, currentBranch: async () => "main", agentSend: vi.fn(), agentStart: vi.fn(), agentStop: vi.fn(), agentPermissionResponse: vi.fn(),
  answerConversationTool: vi.fn(), listenAgentEvents: vi.fn(async () => () => {}),
}));
vi.mock("../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));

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

async function setup() {
  vi.useFakeTimers();
  const settings = { conversationTools: true, authMode: "subscription" } as AppSettings;
  localStorage.setItem("unicrew.settings.v2", JSON.stringify(settings));
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "/fixture", now: 1 });
  const member = office.staff.find((s) => !s.lead)!;
  office.staff.find((s) => s.lead)!.provider = "claude";
  saveOffices([office]);
  loadRun(office);
  let run = emptyRun(office);
  const runner = new OfficeRunner({
    getOffice: () => office, getRun: () => run, setRun: (next) => { run = next; },
    getLocale: () => "ja", getSettings: () => settings,
  });
  dispose = () => runner.dispose();
  await runner.attach();
  runner.dispatch({ t: "boss", text: "一人に確認を頼む", at: Date.now() });
  await tick();
  const receive = vi.mocked(listenAgentEvents).mock.calls[0][0];
  const wire = (i: number) => vi.mocked(agentStart).mock.calls[i][0].sessionId;
  let count = 0;
  const tool = (action: string, args: Record<string, unknown>) => receive({
    kind: "conversation_tool", session_id: wire(0), request_id: String(++count), action, arguments: args,
  });
  const reply = (i: number, text: string) => {
    receive({ kind: "assistant_text", session_id: wire(i), text });
    receive({ kind: "result", session_id: wire(i), subtype: "success", cost_usd: null, usage: null });
  };
  const fail = () => receive({ kind: "error", session_id: wire(1), message: "試験用の接続エラー" });
  const answer = () => vi.mocked(answerConversationTool).mock.calls.at(-1)!;
  return { member, tool, reply, fail, answer, receive, wire, getRun: () => run,
    dispatch: (input: Parameters<typeof runner.dispatch>[0]) => runner.dispatch(input) };
}

it.each([false, true])("担当が接続エラーで止まったあとの頼み直し（終了を確かめられない %s）", async (unconfirmed) => {
  const w = await setup();
  w.tool("delegate_task", { address: agentAddress(w.member), task: "点検する" });
  const id = JSON.parse(w.answer()[2]).taskId;
  await tick();
  if (unconfirmed) vi.mocked(agentStop).mockRejectedValueOnce(new Error("停止を確認できない"));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    w.fail();
    w.reply(0, "状況を見ます。");
    await tick();
    const before = vi.mocked(agentSend).mock.calls.length;
    w.tool("task_resume", { taskId: id });
    await tick();
    const [, ok, body] = w.answer();
    expect(ok).toBe(!unconfirmed);
    if (unconfirmed) {
      expect(body).toContain("may still be running");
      expect(body).toContain("from the screen");
      expect(vi.mocked(agentSend).mock.calls.length).toBe(before);
      // 利用者に聞かれたとき、記録の「止まった」を断定させない（止まった知らせへの返事が終わってから渡る）
      w.dispatch({ t: "boss", text: "今も動いていますか", at: Date.now() });
      await tick();
      w.reply(0, "止まった仕事は頼み直しません。");
      await tick();
      const sent = String(vi.mocked(agentSend).mock.calls.at(-1)?.[1] ?? "");
      expect(sent.startsWith("【利用者から】\n今も動いていますか")).toBe(true);
      expect(sent).toContain("終了を確かめられなかった");
      // 依頼の状態（after）も実際に送る文に届く
      expect(sent).toContain("【アプリの記録：ほかの AI への最後の依頼の状態");
      // 許可を断るときの代わりの指示にも注意を付ける。Claude 側の上限（2000字）を超えるなら本人の文だけを送る
      for (const [i, note] of [["1", "前の担当が今も動いているか確認してください"], ["2", "あ".repeat(1990)]] as const) {
        w.receive({ kind: "permission_request", session_id: w.wire(0), tool_name: "Bash", request_id: "p" + i, input: {} } as never);
        await tick();
        const ask = w.getRun().permissions.at(-1)!;
        w.dispatch({ t: "permission", askId: ask.id, allow: false, at: Date.now(), note });
        await tick();
        const decision = String(vi.mocked(agentPermissionResponse).mock.calls.at(-1)?.[2] ?? "");
        if (i === "1") {
          expect(decision.startsWith("deny_with_note:" + note)).toBe(true);
          expect(decision).toContain("終了を確かめられなかった");
        } else expect(decision).toBe("deny_with_note:" + note);
      }
    } else {
      expect(vi.mocked(agentSend).mock.calls.length).toBe(before + 1);
    }
  } finally { warn.mockRestore(); }
});
