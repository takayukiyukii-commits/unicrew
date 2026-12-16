import { expect, it } from "vitest";
import { setLocale } from "../i18n";
import {
  cliSelection, isModelChoice, modelLabel, modelRows, modelTitle, readCatalog, selectable,
  setStaffChoice, staffChoice,
} from "./model-options";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { parseStash, pushStash, stashChoice } from "./stash";

const astra = { model: "gpt-6.3-astra", effort: "persistent" } as const;
const opus = { model: "claude-opus-5-5", effort: "max" } as const;
const data = { version: "0.177.3", models: [
  { id: astra.model, efforts: ["persistent", "unknown", "low", "low"], default_effort: "low" },
  { id: "gpt-5.5", efforts: ["low", "xhigh"], default_effort: "high" },
  { id: "claude-opus-5-5", efforts: ["low"] },
  { id: "not-a-model", efforts: ["low"] },
] };

it("端末の一覧をモデル別に絞る。別の版の強さや別の AI の指定を混ぜない", () => {
  const catalog = readCatalog("codex", data);
  expect(catalog?.models).toEqual([
    { id: astra.model, efforts: ["low", "persistent"], defaultEffort: "low" },
    { id: "gpt-5.5", efforts: ["low", "xhigh"] },
  ]);
  const rows = modelRows("codex", catalog);
  expect(selectable(rows, astra)).toBe(true);
  expect(selectable(rows, { model: "gpt-5.5", effort: "persistent" })).toBe(false);
  expect(selectable(rows, opus)).toBe(false);
  expect(selectable(rows, { model: "codex-default" })).toBe(true);
  expect(selectable(modelRows("codex"), astra)).toBe(false);
  expect(readCatalog("codex", { ...data, version: "unknown" })).toBeNull();
  expect(readCatalog("codex", { ...data, models: [...data.models, data.models[0]] })).toBeNull();
});

it("固定版・いつも最新・おまかせを区別して表示言語の言葉で出し、別名に推論の強さを付けない", () => {
  expect(modelLabel(astra)).toBe("GPT-6.3 Astra · Persistent");
  expect(modelLabel(opus)).toBe("Claude Opus 5.5 · Max");
  expect(modelTitle("gpt-5.5")).toBe("GPT-5.5");
  expect(modelTitle("claude-fable-5-2")).toBe("Claude Fable 5.2");
  setLocale("ja");
  expect([modelTitle("sonnet"), modelTitle("codex-default")]).toEqual(["Claude Sonnet（いつも最新）", "Codex（おまかせ）"]);
  setLocale("en");
  expect([modelTitle("sonnet"), modelTitle("codex-default")]).toEqual(["Claude Sonnet (latest)", "Codex (default)"]);
  for (const model of ["haiku", "codex-default", "unknown", "constructor", "gpt-5.5 test"]) {
    expect(isModelChoice({ model, effort: "low" })).toBe(false);
  }
  expect(isModelChoice({ ...opus, effort: "ultra" })).toBe(false);
  expect(isModelChoice({ ...opus, effort: "persistent" })).toBe(false);
  expect(isModelChoice(astra, "claude")).toBe(false);
  expect(isModelChoice(opus, "codex")).toBe(false);
});

it("旧 Codex の記録にある別名を送らない。読み取れない固定版を他のモデルに変えない", () => {
  const base = buildOffice({ template: OFFICE_TEMPLATES[0], name: "作業", workspace: "D:/work", now: 1 }).staff[0];
  const codex = { ...base, provider: "codex" as const, model: "sonnet" as const };
  expect(cliSelection(codex)).toEqual({ model: "" });
  const chosen = setStaffChoice(codex, { ...astra, ...{ address: "一時情報" } });
  expect(chosen.modelChoice).toEqual(astra);
  expect(cliSelection(chosen)).toEqual(astra);
  expect(setStaffChoice(chosen, { model: "codex-default" })).toEqual(codex);
  expect(cliSelection({ ...chosen, provider: "gemini" })).toEqual({ model: "" });
  const broken = { ...chosen, provider: "claude" as const };
  expect(staffChoice(broken)).toBeNull();
  expect(() => cliSelection(broken)).toThrow("MODEL_UNSUPPORTED");
  expect(() => setStaffChoice(codex, opus)).toThrow("MODEL_UNSUPPORTED");
  expect(setStaffChoice(broken, opus).model).toBe("opus");
  expect(staffChoice(setStaffChoice(broken, { model: "haiku" }))).toEqual({ model: "haiku" });
});

it("退避した原稿には同じモデルでも異なる推論の強さを別々に保存する", () => {
  const other = { ...astra, effort: "low" } as const;
  const list = pushStash(pushStash([], "下書き", 1, astra), "下書き", 2, other);
  const roundTrip = parseStash(JSON.stringify(pushStash(list, "下書き", 3, astra)));
  expect(roundTrip.map(stashChoice)).toEqual([astra, other]);
});
