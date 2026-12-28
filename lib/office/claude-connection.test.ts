// @vitest-environment node
import { expect, it } from "vitest";
import { connectionFor, readStatus } from "./claude-connection";
import { planSend } from "./runner";

it("つなぎ方は Claude だけに渡し、未指定と読めない値は SDK", () => {
  expect(connectionFor("claude", undefined)).toBe("sdk");
  expect(connectionFor("claude", "cli")).toBe("cli");
  for (const bad of ["CLI", "terminal", 1, null, ""]) expect(connectionFor("claude", bad)).toBe("sdk");
  for (const provider of ["codex", "gemini", "codex-acp"]) expect(connectionFor(provider, "cli")).toBeUndefined();
});

it("様子は決まった形だけを読む", () => {
  expect(readStatus({ bridge: true, node: true, claude: true, last: "sdk", reason: null }))
    .toEqual({ bridge: true, node: true, claude: true, last: "sdk", reason: null });
  expect(readStatus({ bridge: true, node: false, claude: true, last: "other", reason: 3 }))
    .toEqual({ bridge: true, node: false, claude: true, last: null, reason: null });
  for (const raw of [null, "x", { bridge: "true", node: true, claude: true }, {}]) expect(readStatus(raw)).toBeNull();
});

it("つなぎ方を変えた直後の送信で同じ会話を再開し、同じならつなぎ直さない", () => {
  const session = { key: "claude|P", rules: "rule", model: "claude-opus-5-5" };
  const base = { ...session, provider: "claude", savedKey: session.key, started: true, hasResume: true };
  for (const old of ["sdk", "cli"] as const) for (const next of ["sdk", "cli"] as const) {
    const plan = planSend({ ...base, running: { ...session, claudeConnection: old }, claudeConnection: next });
    expect(plan.restart).toBe(old !== next);
    expect(plan.resume).toBe(old !== next);
  }
});
