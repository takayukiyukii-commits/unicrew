import { beforeEach, describe, expect, it } from "vitest";
import { characterChoices, characterForSeat, getAllCharacters, getCharacter, hadPersona, loadUserCharacters, plainCharacterIdFor, saveUserCharacters, TEMPLATE_CHARACTERS } from "./characters";
import { TEMPLATE_TEAMS } from "./teams";
import { PROVIDER_LABELS, SELECTABLE_PROVIDERS } from "./types";
import { CONFERENCE_PRESETS } from "@/components/ConferencePresets";

// キャラクター・人格の撤去（2026-12-14 の決定）。選べるのは素の AI だけ、どこから引いても人格は付かない。
describe("キャラクター・人格の撤去", () => {
  beforeEach(() => localStorage.clear());

  const own = () => saveUserCharacters([{ ...getCharacter("tmpl-claude-normal")!, id: "u-1", name: "調査役", roleTag: "調べもの", description: "丁寧に調べる",
    emoji: "🦊", avatarPath: "C:/pictures/fox.png", accentColor: "#ff00ff", systemPrompt: "あなたは調査役です", personalityId: "polite", provider: "goose", defaultModel: "opus", isTemplate: false }]);

  it("選べるのは、役割も口調も無い素の AI だけ", () => {
    own();
    const all = getAllCharacters();
    expect(all.length).toBeGreaterThan(0);
    for (const c of all) expect([c.systemPrompt, c.personalityId]).toEqual(["", null]);
    expect(all.some((c) => c.id === "u-1" || c.id === "tmpl-ceo")).toBe(false);
  });

  it("自作のキャラクターは、番号・AI・モデルを残して、名前・絵・指示・口調を外した姿で返す。保存は消さない", () => {
    own();
    const c = getCharacter("u-1")!;
    expect(c).toMatchObject({ id: "u-1", provider: "goose", defaultModel: "opus", systemPrompt: "", personalityId: null, avatarPath: null });
    expect([c.name, c.roleTag, c.description, c.emoji]).not.toContain("調査役");
    expect(c.name).toBe("Goose");
    expect(loadUserCharacters()[0]).toMatchObject({ id: "u-1", systemPrompt: "あなたは調査役です", avatarPath: "C:/pictures/fox.png" });
  });

  it("組み込みの役割（取りまとめ役など）も、指示を外した素の AI の姿で返す", () => {
    const c = getCharacter("tmpl-ceo")!;
    expect(TEMPLATE_CHARACTERS.find((x) => x.id === "tmpl-ceo")!.systemPrompt).not.toBe("");
    expect(c).toMatchObject({ id: "tmpl-ceo", provider: "claude", systemPrompt: "", personalityId: null });
    expect(c.name).toBe(getCharacter("tmpl-claude-normal")!.name);
  });

  it("人格が付いていた番号を見分ける（CLI の会話の続きを使わない判定に使う）", () => {
    own();
    expect([hadPersona("u-1"), hadPersona("tmpl-ceo"), hadPersona("tmpl-claude-normal"), hadPersona("tmpl-codex-normal"), hadPersona("unknown")]).toEqual([true, true, false, false, false]);
  });

  it("いまの選択が素の AI でなければ、人格を外した姿で選択肢の先頭に出す（選択が消えて見えないように）", () => {
    own();
    expect(characterChoices("u-1")[0]).toMatchObject({ id: "u-1", name: "Goose" });
    // 同じ AI（Goose）の素の姿は並べない（同じ名前が2つ出ないように）
    expect(characterChoices("u-1").filter((c) => c.provider === "goose").map((c) => c.id)).toEqual(["u-1"]);
    expect(characterChoices("u-1")).toHaveLength(getAllCharacters().length);
    expect(characterChoices("tmpl-codex-normal")).toEqual(getAllCharacters());
  });

  it("新しい枠には、その AI の素の番号を入れる", () => {
    expect([plainCharacterIdFor("codex"), plainCharacterIdFor("kimi"), plainCharacterIdFor("gemini")]).toEqual(["tmpl-codex-normal", "tmpl-kimi-normal", "tmpl-gemini-normal"]);
  });

  it("選べる AI は全部、素の姿で1つずつ選べる（前の版で自作のキャラクターでしか選べなかった Gemini・Goose なども）", () => {
    const all = getAllCharacters();
    for (const p of SELECTABLE_PROVIDERS) expect(all.filter((c) => c.provider === p).map((c) => c.provider), p).toEqual([p]);
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
    expect(getCharacter("tmpl-gemini-normal")).toMatchObject({ provider: "gemini", name: "Gemini", systemPrompt: "", personalityId: null });
    expect(getCharacter("tmpl-goose-normal")).toMatchObject({ provider: "goose", name: PROVIDER_LABELS.goose });
    expect(hadPersona("tmpl-gemini-normal")).toBe(false);
  });

  it("席に見せる AI は、送り先の席の AI（保存した番号のキャラクターが別の AI のものでも）", () => {
    own();
    expect(characterForSeat({ provider: "codex", characterId: "tmpl-cdo" })).toMatchObject({ provider: "codex", name: "Codex" });
    expect(characterForSeat({ provider: "claude", characterId: "u-1" })).toMatchObject({ provider: "claude", id: "tmpl-claude-normal" });
    expect(characterForSeat({ provider: "goose", characterId: "u-1" })).toMatchObject({ provider: "goose", id: "u-1", name: "Goose" });
  });

  it("組み込みのチームとプリセットは、人格の付いた番号を使わない", () => {
    const slots = [...TEMPLATE_TEAMS.flatMap((t) => [...t.participants, ...(t.moderator ? [t.moderator] : [])]), ...CONFERENCE_PRESETS.flatMap((p) => p.participants)];
    expect(slots.length).toBeGreaterThan(0);
    for (const slot of slots) expect(hadPersona(slot.characterId), slot.characterId).toBe(false);
  });
});
