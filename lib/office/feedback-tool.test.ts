import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { feedbackAction, reportText } from "./feedback-tool";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { saveOffices, __resetStoreForTest } from "./store";
import { newScope, type WorkspaceTool } from "./workspace-scope";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.3" }));
beforeEach(() => { localStorage.clear(); __resetStoreForTest(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("報告できない内容と同じ依頼内の失敗記録がない場合を断る", () => {
  for (const summary of ["", "token: sample", "C:\\private\\docs", "see https://other.example", "person@example.org", "abc\u202e", "a\nb", "a".repeat(170)]) {
    expect(reportText({ summary })).toBeUndefined();
  }
  expect(reportText({ summary: "テスト", private: true })).toBeUndefined();
  expect(reportText({ summary: "テスト", includeFailure: true })).toBeUndefined();
  expect(reportText({ summary: "テスト", includeFailure: true }, { name: "raw text", at: 1 })).toBeUndefined();
  expect(reportText({ summary: "テスト" }, { name: "thread_list", at: 2 })).not.toContain("thread_list");
});

function fixture() {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "private", workspace: "D:/qa", now: 1 });
  expect(saveOffices([office])).toBe(true);
  const send = vi.fn(async () => new Response('{"ok":true}'));
  vi.stubGlobal("fetch", send);
  const state = { enabled: true, current: true, review: true, rate: true, changed: () => {} };
  const tool = {
    office, locale: "ja", call: { action: "feedback", arguments: { summary: "failed", includeFailure: true } },
    current: () => state.current, scope: newScope(), settings: () => ({ feedbackTools: state.enabled }),
    review: vi.fn(async (_purpose, _title, detail, options) => {
      expect(detail).toContain("drop.uni-core.jp");
      expect(detail).toContain("thread_list");
      expect(detail).not.toContain("private");
      if (state.rate) options?.rate?.("good");
      state.changed();
      return state.review;
    }),
  } as unknown as WorkspaceTool;
  tool.scope.lastFailure = { name: "thread_list", at: 1 };
  return { tool, send, state, act: () => feedbackAction(tool, [office]) };
}

it("停止、拒否、未評価、設定の変更、失敗記録の変更があれば取り消す", async () => {
  const { tool, send, state, act } = fixture();
  state.enabled = false;
  expect((await act())[0]).toBe(false);
  expect(tool.review).not.toHaveBeenCalled();
  state.enabled = true;
  state.review = false;
  expect((await act())[0]).toBe(false);
  state.review = true;
  state.rate = false;
  expect((await act())[0]).toBe(false);
  state.rate = true;
  state.changed = () => { state.enabled = false; };
  expect((await act())[0]).toBe(false);
  state.enabled = true;
  state.changed = () => { tool.scope.lastFailure = undefined; };
  expect((await act())[0]).toBe(false);
  expect(send).not.toHaveBeenCalled();
});

it.each([true, false])("送信先と内容を固定し受領の有無にかかわらず一回のみ送る %s", async (ok) => {
  const { act, send } = fixture();
  send.mockResolvedValueOnce(new Response(JSON.stringify({ ok })));
  expect((await act())[0]).toBe(ok);
  expect((await act())[0]).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith("https://drop.uni-core.jp/api/unicrew-feedback", expect.objectContaining({
    method: "POST", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    body: JSON.stringify({ improvement: "[UNICREW]\nfailed\n\nUnsuccessful tool: thread_list\nUTC: 1970-01-01T00:00:00.001Z",
      app_version: "1.0.3", rating: "good" }),
  }));
});
