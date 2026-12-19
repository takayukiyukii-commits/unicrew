import { afterEach, expect, it, vi } from "vitest";
import { draftKey, DRAFTS_KEY, loadWindowDrafts, modelKey, saveWindowDrafts, withoutOffice } from "./composer-drafts";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";

afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks(); });

it("鍵を入力し始めたら、窓の再読み込み用にも残さない", () => {
  const key = '["id",null]';
  saveWindowDrafts({ texts: { [key]: "次の作業" }, choices: {} });
  expect(loadWindowDrafts().texts[key]).toBe("次の作業");
  saveWindowDrafts({ texts: { [key]: "次の作業\n秘密鍵: QA_PRIVATE" }, choices: {} });
  expect(sessionStorage.getItem(DRAFTS_KEY)).toBeNull();
});

it("主会話・個別・同じ場所の別会話は別々に戻す。添付、宛先の付加情報、空の下書きは記録しない", () => {
  const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
  const other = { ...office, id: office.id + ":lead" };
  const staff = { ...office.staff.find((s) => !s.lead)!, id: "lead", provider: "codex" as const };
  const main = draftKey(office);
  const direct = draftKey(office, staff);
  const directModel = modelKey(office, staff);
  const old = { model: "gpt-6.3-astra", effort: "ultra", address: "添付や宛先", files: ["内容"] } as const;
  const texts = { [main]: "  本文そのまま\n", [direct]: "別の本文", [draftKey(other)]: "他の会話" };
  expect(saveWindowDrafts({ texts, choices: { [directModel]: old, [modelKey(office)]: null } })).toBe(true);
  const data = loadWindowDrafts();
  expect(data.texts).toEqual(texts);
  expect(data.choices).toEqual({ [directModel]: { model: old.model, effort: old.effort } });
  const reassigned = { ...staff, provider: "claude" as const };
  expect(data.choices[modelKey(office, reassigned)]).toBeUndefined();
  expect(sessionStorage.getItem(DRAFTS_KEY)).not.toMatch(/添付や宛先|内容/);
  expect(localStorage.getItem(DRAFTS_KEY)).toBeNull();
  expect(withoutOffice(data.texts, office.id)).toEqual({ [draftKey(other)]: "他の会話" });
  expect(withoutOffice(data.choices, office.id)).toEqual({});
  expect(saveWindowDrafts({ texts: { [main]: "" }, choices: { [directModel]: null } })).toBe(true);
  expect(sessionStorage.getItem(DRAFTS_KEY)).toBeNull();
});

it("読めない記録は上書きせず、容量不足を知らせる。ログに本文を残さない", () => {
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  sessionStorage.setItem(DRAFTS_KEY, "下書きの本文");
  expect(loadWindowDrafts().problem).toBe(true);
  expect(sessionStorage.getItem(DRAFTS_KEY)).toBe("下書きの本文");
  const fail = () => { throw Error("下書きの本文"); };
  expect(saveWindowDrafts({ texts: { '["id",null]': "下書きの本文" }, choices: {} }, {
    getItem: fail, setItem: fail, removeItem: fail,
  })).toBe(false);
  expect(JSON.stringify(log.mock.calls)).not.toContain("下書きの本文");
});
