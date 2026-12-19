/** チャットで終えた仕事を RUNner へ書くのは、設定で選んだ人だけ（題と要約が PC の外へ出るため）。 */
import { beforeEach, expect, it, vi } from "vitest";

const record = vi.hoisted(() => vi.fn());
vi.mock("./run-done", async (real) => ({ ...(await real<typeof import("./run-done")>()), recordTaskDone: record }));
vi.mock("../tauri", () => ({
  isTauri: () => true,
  getApiKeyState: async () => null,
  agentMcpNames: async () => ({ entries: {}, partial: false }),
  agentModelCatalog: async () => ({}),
  answerConversationTool: async () => {},
  checkWorktree: async () => {},
  currentBranch: async () => "main",
  forceAgentStop: async () => {},
  listenAgentEvents: async () => () => {},
  agentPermissionResponse: async () => {},
  agentStop: async () => {},
  agentStart: async () => {},
  agentSend: async () => {},
}));
vi.mock("../attention", () => ({ listenAttentionActions: async () => () => {}, reportWorkDone: async () => {} }));
vi.mock("../preview-window", () => ({ openPreviewSession: async () => {} }));

import { loadSettings } from "../storage";
import { emptyRun } from "./engine";
import { OfficeRunner } from "./runner";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeAgentEvent } from "./types";

beforeEach(() => {
  record.mockReset();
  localStorage.clear();
});
const choose = (recordDoneWork?: boolean) => localStorage.setItem("unicrew.settings.v2", JSON.stringify({ ...loadSettings(), recordDoneWork }));

async function finish(recordDoneWork?: boolean, opened = recordDoneWork) {
  choose(recordDoneWork);
  const office = buildOffice({ template: OFFICE_TEMPLATES.find((t) => t.id === "site")!, name: "試験", workspace: "D:/work", now: 1000 });
  const lead = office.staff.find((s) => s.lead)!.id;
  let run = emptyRun(office);
  const runner = new OfficeRunner({
    getOffice: () => office,
    getRun: () => run,
    setRun: (next) => { run = next; },
    getSettings: () => ({ authMode: "subscription", notifyOnDone: false, autoPreview: false, recordDoneWork: opened }) as never,
    getLocale: () => "ja",
  });
  runner.dispatch({ t: "boss", text: "見出しを直して", at: 10 });
  for (let i = 0; i < 80; i++) await Promise.resolve();
  for (const ev of [{ kind: "assistant_text", text: "直しました。\n[[完了]]" }, { kind: "result", subtype: "success" }])
    runner.dispatch({ t: "agent", staffId: lead, ev: ev as OfficeAgentEvent, at: 20 });
}

it("はじめは書かない。オフでも書かない", async () => {
  await finish();
  await finish(false);
  // 裏で動く仕事や別の窓が、始めたときの設定を持ったままでも、いまの設定で決める
  await finish(false, true);
  expect(record).not.toHaveBeenCalled();
});

it("オンにしたときだけ、題と要約を1回書く", async () => {
  await finish(true, false);
  expect(record).toHaveBeenCalledTimes(1);
  expect(record.mock.calls[0].slice(2)).toEqual(["見出しを直して", "直しました。"]);
});
