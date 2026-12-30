// 画面に出していない会話の、取りまとめ役の AI を替える。会話の記録と名簿は、両方書けたときだけ替わる。
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadSettings, saveSettings } from "../../storage";
import { agentSessionKey } from "../agents";
import { emptyRun, leadOf } from "../engine";
import { staffChoice } from "../model-options";
import type { StartAgent } from "../new-chat";
import { __resetStoreForTest, loadOffices, loadRun, PROJECT_RUN, savedConversation, saveOffices } from "../store";
import type { Office, OfficeRun } from "../types";
import { assignClosed } from "./assign";
import { makeOffice } from "./desk.fixture";

const open = makeOffice("open"), closed = makeOffice("closed"), list = [open, closed], lead = leadOf(closed)!;
/** Claude と一往復した後の記録。 */
function talked(patch: Partial<OfficeRun> = {}): OfficeRun {
  const run = emptyRun(closed);
  run.log.push({ id: "x", kind: "boss", staffId: null, text: "調べて", at: 10 }, { id: "y", kind: "lead", staffId: lead.id, text: "調べました", at: 11 });
  run.staff[lead.id] = { ...run.staff[lead.id], cliSessionId: "s-1", sessionKey: agentSessionKey(closed, lead) };
  return { ...run, ...patch };
}
const keep = (run: OfficeRun) => localStorage.setItem(PROJECT_RUN + closed.id, JSON.stringify(run));
const saved = () => JSON.parse(localStorage.getItem(PROJECT_RUN + closed.id)!) as OfficeRun;
const swap = (agent: StartAgent, office: Office = closed, offices = list) => assignClosed(office, savedConversation(office) ?? null, offices, loadSettings(), agent, "ja");

beforeEach(() => {
  localStorage.clear();
  __resetStoreForTest();
  saveSettings({ ...loadSettings(), authMode: "subscription" });
  expect(saveOffices(list)).toBe(true);
  loadRun(open);
});
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

it("同じ AI のモデルだけなら、会話の記録には触れずに名簿を替える", () => {
  keep(talked());
  const before = localStorage.getItem(PROJECT_RUN + closed.id);
  const next = swap({ provider: "claude", choice: { model: "opus" } })!;
  expect(next.map((office) => staffChoice(leadOf(office)!))).toEqual([{ model: "sonnet" }, { model: "opus" }]);
  expect(loadOffices()).toEqual(next);
  expect(localStorage.getItem(PROJECT_RUN + closed.id)).toBe(before);
});

it("別の会社の AI に替えると、前の AI の続きを控えて新しく始め、戻せば続きから話せる", () => {
  keep(talked());
  const next = swap({ provider: "codex", choice: { model: "codex-default" } })!;
  expect(next[1].staff.map((staff) => staff.provider)).toEqual(["codex", "claude"]);
  expect(loadOffices()).toEqual(next);
  expect(saved().staff[lead.id]).toMatchObject({ cliSessionId: null, forgot: true, memories: [{ provider: "claude", cliSessionId: "s-1", through: "y" }] });
  // これまでの話は、画面にそのまま残る
  expect(saved().log.map((line) => line.text)).toEqual(["調べて", "調べました"]);
  const back = swap({ provider: "claude", choice: { model: "sonnet" } }, next[1], next)!;
  expect(leadOf(back[1])!.provider).toBe("claude");
  expect(saved().staff[lead.id]).toMatchObject({ cliSessionId: "s-1" });
});

it("まだ何も話していない会話では、名簿だけを替える", () => {
  const next = swap({ provider: "codex", choice: { model: "codex-default" } })!;
  expect(leadOf(next[1])!.provider).toBe("codex");
  expect(localStorage.getItem(PROJECT_RUN + closed.id)).toBeNull();
});

it.each(["名簿", "記録"])("%sを保存できなければ、記録も名簿も元のまま", (what) => {
  keep(talked());
  const before = localStorage.getItem(PROJECT_RUN + closed.id), write = Storage.prototype.setItem;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (what === "記録" ? key === PROJECT_RUN + closed.id && value !== before : key.startsWith("unicrew.projects.v1")) throw new Error("full");
    write.call(this, key, value);
  });
  expect(swap({ provider: "codex", choice: { model: "codex-default" } })).toBeUndefined();
  vi.restoreAllMocks();
  expect(localStorage.getItem(PROJECT_RUN + closed.id)).toBe(before);
  expect(loadOffices()).toEqual(list);
});

it("動いている・待っている会話と、読んだ後に別の窓が進めた会話は替えない", () => {
  const agents: StartAgent[] = [{ provider: "codex", choice: { model: "codex-default" } }, { provider: "claude", choice: { model: "opus" } }];
  const busy: Partial<OfficeRun>[] = [{ busy: true }, { pending: ["【利用者から】\n次"] }, { limitWait: { source: "claude", id: "w", at: 1, until: 2 } },
    { routineResults: [{ id: "r", label: "朝の調べ物", manual: false, startedAt: 1, updatedAt: 1, state: "running" }] }];
  for (const patch of busy) {
    keep(talked(patch));
    for (const agent of agents) expect(swap(agent)).toBeUndefined();
  }
  const read = JSON.stringify(talked());
  keep(talked({ briefed: true }));
  expect(assignClosed(closed, read, list, loadSettings(), { provider: "claude", choice: { model: "opus" } }, "ja")).toBeUndefined();
  // 別の窓が一覧を書き換えた後も
  keep(talked());
  expect(saveOffices([{ ...open, name: "別の窓で替えた名前" }, closed])).toBe(true);
  for (const agent of agents) expect(swap(agent)).toBeUndefined();
  expect(leadOf(loadOffices()[1])!).toMatchObject({ provider: "claude", model: "sonnet" });
});
