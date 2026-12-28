// @vitest-environment node
import { expect, it } from "vitest";
import { blockedText, commandText, notApplied } from "./notice";
import type { CommandOutcome } from "./session";

it("送る前に分かる断りは、理由を書いて送らない。ふつうの文と絵文字は止めない", () => {
  for (const ok of ["続けて", "パスワードの入力欄を直して", "token を減らして", "ありがとう👨\u200d👩\u200d👧❤️", "改行\nあり", "https://example.com/?page=2"])
    expect(blockedText(ok, "ja"), ok).toBeUndefined();
  expect(blockedText("/clear", "ja")).toContain("「/」");
  expect(blockedText("password: abc", "ja")).toContain("鍵やパスワード");
  expect(blockedText("sk-" + "a".repeat(20), "en")).toContain("key or password");
  expect(blockedText("続き\u200bです", "ja")).toContain("画面に出ない文字");
  expect(blockedText("あ".repeat(4001), "ja")).toContain("長すぎて");
});

it("実行していないことが確かな答えだけを、断られたと数える", () => {
  const state = (s: string) => ({ ok: true, state: s, duplicate: false }) as CommandOutcome;
  for (const s of ["failed", "rejected", "offline", "revoked", "none"]) expect(notApplied(state(s)), s).toBe(true);
  for (const s of ["done", "unknown"]) expect(notApplied(state(s)), s).toBe(false);
  for (const why of ["read_only", "bad_request", "too_big", "not_bound"] as const) expect(notApplied({ ok: false, why }), why).toBe(true);
  // 送ったあとに切れたときにも付く答え：確かではない
  for (const why of ["not_connected", "view_only"] as const) expect(notApplied({ ok: false, why }), why).toBe(false);
  expect(commandText(state("rejected"), "ja")).not.toBe("");
});
