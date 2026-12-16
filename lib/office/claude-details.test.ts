import { afterEach, expect, it } from "vitest";
import { workflowTeam } from "../workflow-schedule";
import { applyUltrathink } from "./claude-details";
import { loadWindowDrafts, modelKey, saveWindowDrafts } from "./composer-drafts";
import { cliSelection, isModelChoice, modelLabel, readCatalog, sameModel, selectable, setStaffChoice, staffChoice } from "./model-options";
import { validStartAgent } from "./new-chat";
import { parseStash, pushStash, stashChoice } from "./stash";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";

const capabilities = { one_million: true, thinking: true, ultrathink: true };
const current = { model: "claude-opus-5-5", contextWindow: "1m", effort: "max" } as const;
const one = { model: current.model, contextWindow: "200k", ultrathink: true } as const;
const legacy = { model: "custom:claude-sonnet-5", contextWindow: "200k", thinking: false } as const;
const raw = { version: "2.1.346", models: [{ id: current.model, efforts: ["max"] }, { id: "claude-sonnet-5", efforts: [] }], claude_details: capabilities };
const rows = readCatalog("claude", raw, legacy.model)!.models;
const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
const lead = { ...office.staff.find((s) => s.lead)!, provider: "claude" as const };

afterEach(() => sessionStorage.clear());

it("CLIの版、表示するモデル、利用制限の全てが一致した詳細だけを選べる", () => {
  for (const value of [current, one, legacy, { ...legacy, thinking: true }]) {
    expect(selectable(rows, value)).toBe(true);
    expect(isModelChoice(value, "codex")).toBe(false);
    for (const bad of [{ ...raw, version: "2.1.345" }, { ...raw, claude_details: null }]) {
      expect(selectable(readCatalog("claude", bad, legacy.model)!.models, value)).toBe(false);
    }
  }
  expect(selectable(readCatalog("claude", raw)!.models, legacy)).toBe(false);
  const restricted = readCatalog("claude", { ...raw, claude_details: {
    one_million: false, thinking: false, ultrathink: false,
  } }, legacy.model)!.models;
  for (const item of [current, legacy, one]) expect(selectable(restricted, item)).toBe(false);
  expect(selectable(restricted, { ...current, contextWindow: "200k" })).toBe(true);
  expect(modelLabel(current)).toBe("Claude Opus 5.5 · Max · 1M");
  expect(modelLabel(one)).toContain("Ultrathink");
  expect(modelLabel(legacy)).toContain("Thinking Off");
  expect(sameModel(current, { ...current, contextWindow: "200k" })).toBe(false);
  expect(sameModel(legacy, { ...legacy, thinking: undefined })).toBe(false);
  expect(sameModel(one, { ...one, ultrathink: undefined })).toBe(false);
});

it("常時思考する版や他社のAI、別名、未確認の追加モデルには指定を流さない", () => {
  for (const bad of [{ ...one, ultrathink: false }, { ...one, effort: "xhigh" }, { ...current, thinking: false },
    { ...legacy, thinking: "false" }, { ...current, contextWindow: "500k" }, { ...legacy, contextWindow: null },
    { ...legacy, model: "custom:claude-haiku-4-5" }, { ...legacy, model: "custom:other/claude-sonnet-5" },
    ...["opus", "claude-sonnet-5", "codex-default", "gpt-5.5", "custom:claude-unknown"].flatMap((model) =>
      [{ model, contextWindow: "1m" }, { model, thinking: true }, { model, ultrathink: true }])]) {
    expect(isModelChoice(bad)).toBe(false);
  }
  expect(isModelChoice({ model: "custom:claude-haiku-4-5", thinking: false })).toBe(true);
  expect(isModelChoice({ ...legacy, model: "custom:claude-opus-5", contextWindow: "1m" })).toBe(true);
});

it("新規と既存の会話で文脈とThinkingを保存し、予約の確認にも含める", () => {
  const team = (member: typeof lead | ReturnType<typeof setStaffChoice>) =>
    workflowTeam({ ...office, staff: [member] }, "subscription");
  for (const selection of [current, legacy]) {
    expect(validStartAgent({ provider: "claude", choice: selection })).toBe(true);
    const saved = setStaffChoice(lead, selection);
    expect(staffChoice(saved)).toEqual(selection);
    expect(cliSelection(saved)).toEqual({ ...selection, model: selection.model.replace(/^custom:/, "") });
    expect(team(saved)).not.toBe(team(setStaffChoice(lead, { ...selection, contextWindow: undefined })));
  }
  expect(team(setStaffChoice(lead, legacy))).not.toBe(team(setStaffChoice(lead, { ...legacy, thinking: true })));
  expect(validStartAgent({ provider: "claude", choice: one })).toBe(false);
  expect(() => setStaffChoice(lead, one)).toThrow("MODEL_UNSUPPORTED");
  expect(staffChoice({ ...lead, modelChoice: one })).toBeNull();
});

it("退避した原稿と窓の再読み込みで、オフの値と今回だけの指定を失わない", () => {
  const key = modelKey(office, lead);
  const choices = [current, legacy, one];
  const stash = choices.reduce((list, value, i) => pushStash(list, "本文", i, value), parseStash(null));
  expect(parseStash(JSON.stringify(stash)).map(stashChoice)).toEqual([...choices].reverse());
  for (const selection of choices) {
    expect(saveWindowDrafts({ texts: {}, choices: { [key]: { ...selection, ...{ address: "別の宛先" } } } })).toBe(true);
    expect(loadWindowDrafts().choices).toEqual({ [key]: selection });
  }
});

it("Ultrathinkは本文を変更せず一度だけ付ける。コマンドには付けない", () => {
  for (const text of ["", "   ", "/command 1", "\n /plan\nxyz", "Ultrathink:\nnext", "before ULTRATHINK after"]) {
    expect(applyUltrathink(text)).toBe(text);
  }
  expect(applyUltrathink("  本文\n")).toBe("Ultrathink:\n  本文\n");
});
