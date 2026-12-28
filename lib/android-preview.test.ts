// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  androidContext, androidKeys, deviceError, parseStep, readReply, recentStep, sameTarget,
  type AndroidQuestion,
} from "./android-preview";
import { publish } from "./office/conversation-tools";
import { emptyRun, step } from "./office/engine";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import type { OfficeInput } from "./office/types";
import { applyResets, plannedResets, SETTINGS } from "./settings-registry";
import { searchSettings } from "./settings-search";
import { syncLiveSettings } from "./settings-store";
import ja from "./messages/ja/common.json";
import en from "./messages/en/common.json";

const code = "12a34b5678ab9012";
const mark = "ANDROID " + code + " ";
const target = { name: "Pixel_API_34", session: "uc62db851209", version: 3 };

describe("端末の見本", () => {
  it("見本を開く操作とAIから提案を受ける操作は別の設定。初期化も分ける", () => {
    const base = { advancedMode: false, authMode: "subscription" as const, showActivity: true };
    const enabled = { ...base, androidPreview: true, androidProposals: true };
    expect(syncLiveSettings(base, enabled)).toEqual(enabled);
    expect(syncLiveSettings(enabled, base)).toEqual(base);
    expect(applyResets(enabled, plannedResets(enabled, "permissions"))).toEqual({ ...base, androidPreview: true });
    expect(applyResets(enabled, plannedResets(enabled))).toEqual(base);
    expect(SETTINGS.find((d) => d.id === "automation")).toMatchObject({ section: "permissions", bulkResettable: false });
    for (const [q, key] of [["Android 見本", "androidPreview"], ["virtual device", "androidPreview"], ["AI 端末の見本", "androidProposals"], ["android suggestion", "androidProposals"]])
      expect(searchSettings(q, () => []).map((v) => v.def.id)).toContain(key);
  });

  it("一覧や操作の答えが別の見本なら使わない", () => {
    const reply = { devices: [target.name], current: target };
    expect(readReply(reply, { op: "check", session: target.session })).toBe(reply);
    expect(() => readReply({ ...reply, devices: ["-list"] }, { op: "list" })).toThrow("ANDROID_FAILED");
    expect(() => readReply(reply, { op: "open", name: "other" })).toThrow("ANDROID_CHANGED");
    expect(() => readReply(reply, { op: "check", session: "uc2345" })).toThrow("ANDROID_CHANGED");
    expect(() => readReply(reply, { op: "apply", ...target, action: { kind: "home" } })).toThrow("ANDROID_CHANGED");
    expect(readReply(reply, { op: "apply", ...target, version: 2, action: { kind: "home" } })).toBe(reply);
    expect(sameTarget(target, target)).toBe(true);
    expect(sameTarget(target, { ...target, version: 4 })).toBe(false);
    expect(sameTarget(target, { ...target, session: "uc1234" })).toBe(false);
    expect(sameTarget(target, { ...target, name: target.name + "0" })).toBe(false);
    expect(deviceError("ANDROID_MISSING")).toBe("android.missing");
    expect(deviceError(Error("ANDROID_BUSY"))).toBe("android.busy");
    expect(deviceError("test")).toBe("android.failed");
  });

  it("指定の操作1つだけ。普通の発言・複数の操作・別の依頼と文字入力は対象外", () => {
    for (const kind of androidKeys) expect(parseStep(mark + kind, code)).toEqual({ kind });
    expect(parseStep(mark + "tap 137 300", code)).toEqual({ kind: "tap", x: 137, y: 300 });
    expect(parseStep(mark + "swipe 0 0 8191 140", code)).toEqual({ kind: "swipe", x: 0, y: 0, to_x: 8191, to_y: 140 });
    for (const bad of ["tap", "home again", "tap 0 -1", "tap 0 01", "tap 0 45.2", "tap 2 8192", "swipe 1 1 1 1",
      "swipe 1 2 3 4 5", "tap 1 2\n" + mark + "tap 3 4", "home; tap 1 2", "tap 0 9\nmore", "text xyz", "HOME"]) {
      expect(parseStep(mark + bad, code)).toBeUndefined();
    }
    expect(parseStep("example " + mark + "home", code)).toBeUndefined();
    expect(parseStep(mark + "back", code.slice(1))).toBeUndefined();
    expect(parseStep(mark + "back", code.replace("a", "b"))).toBeUndefined();
  });

  for (const main of [true, false]) for (const locale of ["ja", "en"] as const) {
    it.each([true, false])((main ? "主会話" : "直接依頼") + "。送り先と実際に送った本文・返事を照合 " + locale + " 添付=%s", (attached) => {
      const office = buildOffice({ name: "見本", workspace: "D:/sample", provider: "codex",
        template: OFFICE_TEMPLATES.find((x) => x.id === "site")! });
      const lead = office.staff.find((s) => s.lead)!;
      const staff = main ? lead : office.staff[1];
      const instruction = (locale === "ja" ? ja : en)["android.request"].replace("{code}", code);
      const ask: AndroidQuestion = { context: androidContext(office, staff), code, instruction, issued: 101, target };
      let run = emptyRun(office);
      const dispatch = (input: OfficeInput) => { run = step(run, office, input, locale).run; };
      const text = "Test\n\n" + instruction;
      dispatch(main ? { t: "boss", text, attached, at: 120 } : { t: "direct", staffId: staff.id, text, attached, at: 120 });
      if (main && attached) expect(run.log.at(-1)).toMatchObject({ instruction: false, manualAttachment: true });
      // 頼んでから返事までの間に AI が札（道具の画面や見本）を出しても、返事を見失わない。
      run.staff[staff.id] = { ...run.staff[staff.id], status: "working", started: true };
      run = publish(run, office, staff, { text: "graph · show", publication: { form: "app", id: "a".repeat(32), server: "graph", tool: "show" } }, 120)!;
      expect([...run.log, ...Object.values(run.threads ?? {}).flat()].filter((l) => l.publication)).toHaveLength(1);
      dispatch({ t: "agent", staffId: staff.id, ev: { kind: "assistant_text", text: mark + "tap 39 111" }, at: 121 });
      expect(recentStep(office, staff, run, ask, 122)).toBeUndefined();
      dispatch({ t: "agent", staffId: staff.id, ev: { kind: "result", subtype: "success" }, at: 123 });
      if (!main) {
        dispatch({ t: "agent", staffId: lead.id, ev: { kind: "assistant_text", text: "OK" }, at: 124 });
        dispatch({ t: "agent", staffId: lead.id, ev: { kind: "result", subtype: "success" }, at: 125 });
      }
      const answer = { kind: "tap", x: 39, y: 111 };
      expect(recentStep(office, staff, run, ask, 126)).toEqual(answer);
      expect(recentStep(office, staff, run, { ...ask, instruction: instruction + "!" }, 127)).toBeUndefined();
      expect(recentStep(office, staff, run, { ...ask, issued: 122 }, 127)).toBeUndefined();
      expect(recentStep(office, staff, run, ask, 600_102)).toBeUndefined();
      expect(recentStep(office, staff, { ...run, busy: true }, ask, 127)).toBeUndefined();
      expect(recentStep({ ...office, workspace: "D:/other" }, staff, run, ask, 127)).toBeUndefined();
      expect(recentStep({ ...office, id: "other" }, staff, run, ask, 127)).toBeUndefined();
      expect(recentStep(office, office.staff[2], run, ask, 127)).toBeUndefined();
      expect(recentStep(office, { ...staff, provider: "claude" }, run, ask, 127)).toBeUndefined();
      expect(recentStep(office, staff, run, ask, 111)).toBeUndefined();
      const waiting = { ...run.staff[staff.id], status: "waiting" as const };
      expect(recentStep(office, staff, { ...run, staff: { ...run.staff, [staff.id]: waiting } }, ask, 128)).toBeUndefined();
      if (main) {
        const automatic = run.log.map((m) => ({ ...m, instruction: false, manualAttachment: undefined }));
        expect(recentStep(office, staff, { ...run, log: automatic }, ask, 128)).toBeUndefined();
      }
      expect(recentStep(office, staff, run, ask, 128)).toEqual(answer);
    });
  }
});
