import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectTarget, preferenceKey } from "../project-preferences";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { autoLevelOf } from "./engine";
import { cliSelection, modelRows, type ModelRow } from "./model-options";
import { changeStart, initialAgent, newConversation, projectStartKey, repairStart, sharedStartKey, startDefaults,
  startSelection, startSnapshot } from "./new-chat";
import { searchSettings } from "../settings-search";
import { plannedResets } from "../settings-registry";

const src = buildOffice({ template: OFFICE_TEMPLATES[0], workspace: "D:/one", name: "元の会話", now: 1 });
const target = projectTarget(src)!;
const scope = { target, offices: [src] };
const common = { shared: true as const };
const astra = { provider: "codex", choice: { model: "gpt-6.3-astra", effort: "persistent" } } as const;
const opus = { provider: "claude", choice: { model: "claude-opus-5-5", effort: "max" } } as const;
const codex: ModelRow[] = [{ id: "gpt-6.3-astra", efforts: ["low", "persistent"] }];
const snapshot = () => startSnapshot(target.root);
const path = projectStartKey(target.root)!;
const level = (value: "ask" | "mostlyAuto" | "fullAuto") => ({ key: "permission" as const, value });
const create = () => ({ name: "新しい会話", snapshot: snapshot(), rows: modelRows("claude"), confirm: vi.fn(() => true) });

beforeEach(() => { localStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("新しい会話の設定", () => {
  it("アプリの既定は従来のAIと毎回聞く。作成時に共有・別の作業・送信を始めない", async () => {
    const start = create();
    const chat = await newConversation(start);
    if (typeof chat === "string") throw Error(chat);
    expect(autoLevelOf(chat)).toBe("ask");
    expect(chat.autoMode).toBe(false);
    expect(chat.staff.length).toBe(1);
    expect(chat.staff[0].provider).toBe("claude");
    expect(cliSelection(chat.staff[0])).toEqual({ model: "sonnet" });
    expect(start.confirm).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });
  it("確認しなければ任せる範囲を広げない。共通に戻す操作、作成時、親の上限でも守る", async () => {
    expect(changeStart(snapshot(), common, level("fullAuto"))).toBe("confirm");
    expect(changeStart(snapshot(), common, level("fullAuto"), "tools")).toBe("confirm");
    expect(startSelection(snapshot())?.level).toBe("ask");
    expect(changeStart(snapshot(), common, level("fullAuto"), "full")).toBe("saved");
    expect(changeStart(snapshot(), scope, level("ask"))).toBe("saved");
    expect(changeStart(snapshot(), scope, { key: "permission" })).toBe("confirm");
    expect(startSelection(snapshot())?.level).toBe("ask");
    expect(changeStart(snapshot(), scope, { key: "permission" }, "full")).toBe("saved");
    const start = create();
    expect(await newConversation({ ...start, confirm: () => false })).toBe("cancelled");
    const plain = await newConversation({ ...start, ceiling: "ask" });
    expect(plain).toMatchObject({ autoLevel: "ask", autoMode: false });
    expect(start.confirm).not.toHaveBeenCalled();
    const limited = await newConversation({ ...start, ceiling: "mostlyAuto" });
    expect(limited).toMatchObject({ autoLevel: "tools", autoMode: false });
    expect(start.confirm).toHaveBeenCalledWith("tools", initialAgent("claude"));
    expect(await newConversation(start)).toMatchObject({ autoLevel: "full", autoMode: true });
    expect(start.confirm).toHaveBeenCalledWith("full", initialAgent("claude"));
  });
  it("今回→プロジェクト→共通の順。担当の割り当て・既存の権限は変えない", async () => {
    const keep = JSON.stringify(src);
    expect(changeStart(snapshot(), common, { key: "agent", value: opus })).toBe("saved");
    expect(changeStart(snapshot(), scope, { key: "agent", value: astra })).toBe("saved");
    expect(changeStart(snapshot(), scope, level("mostlyAuto"), "tools")).toBe("saved");
    expect(startSelection(startSnapshot("d:\\ONE\\"))).toEqual({ agent: astra, level: "tools" });
    expect(startSelection(startSnapshot("D:/two"))).toEqual({ agent: opus, level: "ask" });
    const one = await newConversation({ ...create(), rows: codex });
    if (typeof one === "string") throw Error(one);
    expect(cliSelection(one.staff[0])).toEqual(astra.choice);
    expect(one.staff[0].assignment).toEqual({ provider: "codex", number: 1 });
    const other = await newConversation({ ...create(), once: initialAgent("gemini"), rows: [] });
    expect(other).toMatchObject({ staff: [{ provider: "gemini" }] });
    expect(startSelection(snapshot())?.agent).toEqual(astra);
    expect(changeStart(snapshot(), scope, { key: "agent" })).toBe("saved");
    expect(startSelection(snapshot())).toEqual({ agent: opus, level: "tools" });
    expect(JSON.stringify(src)).toBe(keep);
  });
  it("CLIにないモデル・推論の強さや提供元違いを勝手に別のものにしない", async () => {
    expect(changeStart(snapshot(), scope, { key: "agent", value: astra })).toBe("saved");
    expect(await newConversation(create())).toBe("model");
    expect(await newConversation({ ...create(), rows: [{ ...codex[0], efforts: ["low"] }] })).toBe("model");
    expect(startDefaults(JSON.stringify({ agent: { ...astra, provider: "claude" } }))).toBeNull();
    for (const invalid of [{ permission: "full" }, { agent: { provider: "unknown" } }, { agent: { ...astra, next: 1 } },
      { agent: { ...astra, choice: { ...astra.choice, text: "free" } } }, { permission: "fullAuto", id: "xx" }]) {
      localStorage.setItem(path, JSON.stringify(invalid));
      expect(await newConversation({ ...create(), rows: codex })).toBe("invalid");
    }
  });
  it("作業場所の消失、別窓での変更、作成確認中の変更、容量不足で書き直さない", async () => {
    expect(changeStart(snapshot(), { ...scope, offices: [] }, level("ask"))).toBe("missing");
    expect(changeStart(startSnapshot("D:/other"), scope, level("ask"))).toBe("missing");
    const older = snapshot();
    expect(changeStart(snapshot(), scope, level("fullAuto"), "full")).toBe("saved");
    expect(changeStart(older, scope, level("ask"))).toBe("conflict");
    expect(await newConversation({ ...create(), snapshot: older })).toBe("conflict");
    expect(await newConversation({ ...create(), confirm: () => {
      changeStart(snapshot(), scope, level("ask"));
      return true;
    } })).toBe("conflict");
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("full"); });
    expect(changeStart(snapshot(), common, { key: "agent", value: opus })).toBe("failed");
    expect(localStorage.getItem(sharedStartKey)).toBeNull();
  });
  it("読み取れない設定を退避できたときだけ初期化し、共通の全自動は引き継がない", async () => {
    const broken = "{";
    changeStart(snapshot(), common, level("fullAuto"), "full");
    localStorage.setItem(path, broken);
    expect(changeStart(snapshot(), scope, level("ask"))).toBe("invalid");
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw Error("full"); });
    expect(repairStart(snapshot(), scope)).toBe("repairFailed");
    expect(localStorage.getItem(path)).toBe(broken);
    expect(repairStart(snapshot(), scope)).toBe("saved");
    expect(Object.values(localStorage)).toContain(broken);
    expect(startSelection(snapshot())?.level).toBe("ask");
    expect(repairStart(snapshot(), scope)).toBe("invalid");
    expect(projectStartKey("/tmp/a")).not.toBe(preferenceKey("/tmp/a:newChat"));
  });
  it("日英で検索でき、共通の一括初期化には含めない", async () => {
    for (const [q, id] of [["プロジェクト 強さ", "startAgent"], ["project effort", "startAgent"],
      ["プロジェクト ほぼ全自動", "startPermission"], ["new chat permission", "startPermission"]]) {
      expect(searchSettings(q, () => []).map((h) => h.def.id)).toContain(id);
    }
    expect(plannedResets({ authMode: "subscription", advancedMode: false, showActivity: true }, undefined, () => false)
      .map((r) => r.id)).not.toContain("startPermission");
  });
});
