// @vitest-environment node
import { expect, it } from "vitest";
import { compactWindowFor, COMPACT_WINDOWS } from "./compact-window";
import { readCatalog } from "./model-options";
import { planSend } from "./runner";

it("自動短縮の対応は Claude Code の一覧が明示したときだけ", () => {
  const raw = { version: "2.1.346", models: [] };
  for (const value of [false, undefined, "true", 1]) {
    expect(readCatalog("claude", { ...raw, auto_compact_window: value })?.autoCompactWindow).toBeUndefined();
  }
  const valid = { ...raw, auto_compact_window: true };
  expect(readCatalog("codex", valid)?.autoCompactWindow).toBeUndefined();
  expect(readCatalog("claude", valid)?.autoCompactWindow).toBe(true);
});

it("確認済みの長さ以外は渡さない。Claude Code 以外には渡さない", () => {
  expect(compactWindowFor("claude", undefined)).toBeUndefined();
  for (const value of COMPACT_WINDOWS) {
    expect(compactWindowFor("claude", value)).toBe(value);
    for (const provider of ["goose", "codex", "codex-acp", "gemini"]) {
      expect(compactWindowFor(provider, value)).toBeUndefined();
    }
  }
  for (const value of [null, true, "", ["100000"], "100k", "auto ", "99999", "200000 --other", 100000]) {
    expect(() => compactWindowFor("claude", value)).toThrow("COMPACT_UNAVAILABLE");
  }
});

it("短縮の長さを指定・解除した直後の送信で同じ会話を再開し、同じ長さではつなぎ直さない", () => {
  const session = { key: "claude|P", rules: "rule", model: "claude-opus-5-5", effort: "high" };
  const base = { ...session, provider: "claude", savedKey: session.key, started: true, hasResume: true };
  const values = [undefined, ...COMPACT_WINDOWS];
  for (const old of values) for (const next of values) {
    const plan = planSend({ ...base, running: { ...session, autoCompactWindow: old }, autoCompactWindow: next });
    expect(plan).toEqual({ restart: old !== next, resume: old !== next, prefixRules: false });
  }
  expect(planSend({ ...base, savedKey: "other", running: null, autoCompactWindow: "auto" }).resume).toBe(false);
});
