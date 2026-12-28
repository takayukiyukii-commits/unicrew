// @vitest-environment node
import { expect, it } from "vitest";
import {
  cliSelection, extraId, isExtraModel, isModelChoice, modelLabel, modelRows, readCatalog,
  selectable, setStaffChoice, staffChoice, type ChatModel,
} from "./model-options";
import { editModelList, initialList, parseModelList, withoutExtra } from "./model-preferences";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { usageDetail } from "./usage";

const raw = "my-gateway/claude-opus-5-5";
const id = extraId(raw)!;
const option = { model: id };
const payload = { version: "2.1.346", models: [
  { id: "claude-opus-5-5", efforts: ["high"] },
  { id: raw, efforts: ["high"], default_effort: "high" },
] };

it("モデルの識別子は一つだけ。別名、組み込み、長すぎる指定や無効な文字を受け付けない", () => {
  for (const value of [raw, "claude-dev-1", "a.b/c-2/d_3/claude-opus-5-5", "claude-" + "a".repeat(93)]) {
    expect(extraId(value)).toBe("custom:" + value);
  }
  for (const value of ["", "opus", "claude-fable-5-2", "claude-opus-5-5", "gpt-x", "Claude-X", "claude-", "claude-.v",
    "team/claude-a b", "x/claude-x--effort", "x/claude-foo&x", "d/claude-x[1m]", "sk-a/claude-x",
    "../claude-a", "/claude-x", "a/b/c/d/claude-x", "a//claude-b", "https://ai/claude-s", "test@org/claude-s",
    "a/claude-x\n", "x/claude-⚑", "claude-" + "b".repeat(94)]) {
    expect(extraId(value)).toBeNull();
    expect(isExtraModel("custom:" + value)).toBe(false);
  }
  expect(isExtraModel(raw)).toBe(false);
  expect(isExtraModel(id)).toBe(true);
});

it("確認したIDだけを候補に追加。別のID、他のAI、勝手な推論設定、重複は採用しない", () => {
  expect(readCatalog("claude", payload)?.models).toHaveLength(1);
  expect(readCatalog("claude", payload, extraId("claude-other")!)?.models).toHaveLength(1);
  expect(readCatalog("claude", { ...payload, models: [{ id, efforts: [] }] }, id)?.models).toHaveLength(0);
  expect(readCatalog("codex", payload, id)?.models).toHaveLength(0);
  expect(readCatalog("claude", { ...payload, models: [...payload.models, payload.models[1]] }, id)).toBeNull();
  const catalog = readCatalog("claude", payload, id);
  expect(catalog?.models[1]).toEqual({ id, efforts: [] });
  expect(selectable(modelRows("claude", catalog), option)).toBe(true);
  expect(selectable(modelRows("claude", catalog), { ...option, effort: "high" })).toBe(false);
  expect(selectable(modelRows("claude", readCatalog("claude", payload)), option)).toBe(false);
});

it("会話の指定を保ったままCLIには照合したIDだけを渡す。互換用の旧モデルで使用量を集計しない", () => {
  const old = buildOffice({ name: "A", template: OFFICE_TEMPLATES[0], workspace: "D:/work", now: 1 }).staff[0];
  const actor = { ...old, provider: "claude" as const, model: "haiku" as const };
  const chosen = setStaffChoice(actor, option);
  expect(chosen.model).toBe("haiku");
  expect(staffChoice(chosen)).toEqual(option);
  expect(modelLabel(option)).toBe(raw);
  expect(cliSelection(chosen)).toEqual({ model: raw });
  expect(usageDetail(chosen, null, 10, 20)).toEqual({ provider: "claude" });
  expect(usageDetail(actor, null, 10, 20)).toEqual({ provider: "claude", model: "haiku" });
  expect(isModelChoice(option, "codex")).toBe(false);
  expect(() => cliSelection({ ...chosen, modelChoice: { ...option, effort: "low" } })).toThrow("MODEL_UNSUPPORTED");
  expect(() => cliSelection({ ...chosen, modelChoice: { model: raw as ChatModel } })).toThrow("MODEL_UNSUPPORTED");
});

it("追加した一件を外しても組み込みの表示、並べ替え、お気に入りは残る", () => {
  const prefs = { extra: id, favorites: [id, "sonnet" as const], hidden: ["opus" as const, id], order: [id, "haiku" as const] };
  expect(parseModelList("claude", JSON.stringify(prefs))).toEqual(prefs);
  expect(parseModelList("codex", JSON.stringify({ ...initialList(), extra: id }))).toBeNull();
  expect(parseModelList("claude", JSON.stringify({ ...prefs, extra: extraId("claude-other") }))).toBeNull();
  expect(parseModelList("claude", JSON.stringify({ ...initialList(), extra: raw }))).toBeNull();
  expect(withoutExtra(prefs)).toEqual({ favorites: ["sonnet"], hidden: ["opus"], order: ["haiku"] });
  const rows = modelRows("claude", readCatalog("claude", payload, id));
  expect(editModelList(rows, { ...initialList(), extra: id, hidden: ["opus", "haiku", "claude-opus-5-5"] }, "sonnet", "hide")).toBeNull();
});
