import { afterEach, beforeEach, expect, it } from "vitest";
import { setLocale } from "../i18n";
import { targetOf } from "../routine-target";
import { saveRoutines, type Routine } from "../routines";
import { beginWorkflow, saveWorkflows, WORKFLOWS_KEY } from "../workflow";
import { setSchedule, workflowTeam } from "../workflow-schedule";
import { officeT, type OfficeKey } from "./i18n";
import { initialAgent, soloOffice } from "./new-chat";
import { modelChangeText, providerChangeText, previousModel, switchProvider } from "./provider-switch";

const office = soloOffice("相談", "D:/work", initialAgent("claude"), "ask");
const lead = office.staff[0];
const settings = { authMode: "subscription", showActivity: true } as const;
const t = (key: OfficeKey, vars?: Record<string, string | number>) => officeT(key, "ja", vars);
const modelPrompt = () => modelChangeText(office, lead, { model: "opus" }, settings, t);
const switchPrompt = () => providerChangeText(office, lead, "codex", undefined, t);

beforeEach(() => {
  localStorage.clear();
  setLocale("ja");
});
afterEach(() => localStorage.clear());

it("この会話の手順に承認済みの予約がある間だけ、モデルと AI の変更前に知らせる", () => {
  const [run] = beginWorkflow([], { title: "確認", version: 1, steps: [
    { kind: "wait", until: "2031-01-01T09:00:00Z" }, { kind: "task", text: "確認して" },
  ] }, targetOf(office)!, "task", 1);
  saveWorkflows([], [run]);
  expect(modelPrompt()).not.toContain("予約");
  expect(switchPrompt()).not.toContain("予約");
  const approved = setSchedule(run, 1, workflowTeam(office, settings.authMode));
  saveWorkflows([run], [approved]);
  expect(modelPrompt()).toContain("以前に承認した予約");
  expect(switchPrompt()).toContain("以前に承認した予約");
  const other = { ...office, id: "other" };
  expect(modelChangeText(other, lead, { model: "opus" }, settings, t)).not.toContain("予約");
  expect(providerChangeText(other, lead, "codex", undefined, t)).not.toContain("予約");
  saveWorkflows([approved], [{ ...approved, stopped: true }]);
  expect(modelPrompt()).not.toContain("予約");
  localStorage.setItem(WORKFLOWS_KEY, "broken");
  expect(switchPrompt()).not.toContain("予約");
});

it("担当の確認がある定期予定だけを対象にし、実行済みの一度限りの予定は除く", () => {
  const routine: Routine = { id: "r", label: "集計", prompt: "集計して", enabled: true, createdAt: 1,
    target: targetOf(office)!, schedule: { type: "daily", hour: 8, minute: 0 } };
  expect(saveRoutines([routine])).toBe(true);
  expect(modelPrompt()).not.toContain("予約");
  const reviewed = { ...routine, reviewedTeam: "a".repeat(64) };
  expect(saveRoutines([reviewed])).toBe(true);
  expect(modelPrompt()).toContain("以前に承認した予約");
  expect(switchPrompt()).toContain("以前に承認した予約");
  expect(saveRoutines([{ ...reviewed, schedule: { ...routine.schedule, type: "once", date: "2031-01-01", lastFiredAt: 1 } }])).toBe(true);
  expect(modelPrompt()).not.toContain("予約");
});

it("上限時の代替モデルを利用する担当と設定の組み合わせだけ、代替モデル名を知らせる", () => {
  const fallback = { ...settings, limitFallbackModel: "haiku" as const };
  expect(modelPrompt()).not.toContain("上限");
  expect(modelChangeText(office, lead, { model: "opus" }, fallback, t)).toContain("上限に達したときは、設定に従って Claude Haiku");
  expect(modelChangeText(office, lead, { model: "haiku" }, fallback, t)).not.toContain("上限");
  expect(modelChangeText(office, { ...lead, lead: false }, { model: "opus" }, fallback, t)).not.toContain("上限");
  expect(modelChangeText(office, { ...lead, provider: "codex" }, { model: "gpt-5.5" }, fallback, t)).not.toContain("上限");
});

it("古い保存の別名からも戻せる。ほかの AI のモデルや今回専用の値は復元しない", () => {
  const old = { ...office, staff: [{ ...lead, model: "opus" as const }] };
  expect(previousModel(old, old.staff[0], "codex")).toBeUndefined();
  const { next } = switchProvider(old, old.staff[0], "codex", undefined, settings)!;
  const codex = next.staff[0];
  expect(previousModel(next, codex, "claude")).toEqual({ model: "opus" });
  expect(providerChangeText(next, codex, "claude", undefined, t)).not.toContain("元の Codex");
  const [key] = Object.keys(next.previousModels!);
  for (const choice of [{ model: "gpt-5.5" }, { model: "claude-opus-5-5", ultrathink: true }] as const) {
    expect(previousModel({ ...next, previousModels: { [key]: choice } }, codex, "claude")).toBeUndefined();
  }
});
