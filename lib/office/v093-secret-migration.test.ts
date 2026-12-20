// v0.9.3 のコードで実際に作った保存（fixtures/v093-saved-secret.json・鍵は作り物）を、いまの版が起動時に伏せ、そのまま読めるか。
// 作り方：v0.9.3 のチェックアウトで、自動で通した操作・作業中の吹き出し・許可の札に作り物の鍵を入れて saveRun し、localStorage を書き出した。
import { beforeEach, expect, it } from "vitest";
import saved from "./fixtures/v093-saved-secret.json";
import { __resetStoreForTest, loadOffices, loadRun, maskSavedSecrets, OFFICES_KEY, RUN_PREFIX } from "./store";

const SECRET = "SYNTHETIC_TEST_VALUE_0001";
const KEY = RUN_PREFIX + "fx093";
beforeEach(() => {
  localStorage.clear();
  __resetStoreForTest();
  for (const [k, v] of Object.entries(saved as Record<string, string>)) localStorage.setItem(k, v);
});

it("起動時に伏せると、v0.9.3 の記録から鍵が消え、会話・知らせの番号・許可の札・一覧はそのまま残る", () => {
  const before = JSON.parse(localStorage.getItem(KEY)!);
  expect(JSON.stringify(before)).toContain(SECRET);
  expect(maskSavedSecrets()).toBe(1);
  const after = JSON.parse(localStorage.getItem(KEY)!);
  expect(JSON.stringify(after)).not.toContain(SECRET);
  expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
  expect(after.log).toEqual(before.log);
  expect(after.notices.map((n: { id: string }) => n.id)).toEqual(before.notices.map((n: { id: string }) => n.id));
  expect(after.notices[1].text).toBe("森 かなめさんの操作を自動で許可しました：入力の内容を伏せた作業");
  expect(after.permissions.map((p: { requestId: string; toolName: string }) => [p.requestId, p.toolName]))
    .toEqual(before.permissions.map((p: { requestId: string; toolName: string }) => [p.requestId, p.toolName]));
  expect(localStorage.getItem(OFFICES_KEY)).toBe((saved as Record<string, string>)[OFFICES_KEY]);
  expect(maskSavedSecrets()).toBe(0);
});

it("伏せたあとも、いまの版で前の版の会話として開ける（発言はそのまま）", () => {
  maskSavedSecrets();
  const office = loadOffices().find((o) => o.id === "fx093")!;
  expect(office).toBeDefined();
  const run = loadRun(office);
  expect(run.log.find((m) => m.kind === "boss")?.text).toBe("API を呼ぶ仕組みを作って");
  expect(run.autoLog?.map((g) => g.text)).toEqual([""]);
  expect(JSON.stringify(run)).not.toContain(SECRET);
});
