// @vitest-environment node
import { expect, it } from "vitest";
import { CODEX_SPEEDS, serviceTierFor } from "./codex-speed";
import { readCatalog } from "./model-options";
import { planSend } from "./runner";

it("速さは Codex だけに、決まった2つの値で渡す", () => {
  expect(serviceTierFor("codex", undefined)).toBeUndefined();
  expect(serviceTierFor("codex", "fast")).toBe("priority");
  expect(serviceTierFor("codex", "standard")).toBe("default");
  for (const value of CODEX_SPEEDS) {
    for (const provider of ["claude", "codex-acp", "gemini", "goose"]) expect(serviceTierFor(provider, value)).toBeUndefined();
  }
  for (const value of [null, true, "", "priority", "flex", "Fast", "fast ", ["fast"], 1]) {
    expect(() => serviceTierFor("codex", value)).toThrow("MODEL_UNSUPPORTED");
  }
});

it("速くできる印は Codex の一覧が true と明示したモデルだけ", () => {
  const models = [
    { id: "gpt-6.3-astra", efforts: [], fast: true },
    { id: "gpt-5.5", efforts: [], fast: "true" },
    { id: "gpt-6.1-sol", efforts: [] },
  ];
  const codex = readCatalog("codex", { version: "0.177.3", models });
  expect(codex?.models.filter((row) => row.fast).map((row) => row.id)).toEqual(["gpt-6.3-astra"]);
  const claude = readCatalog("claude", { version: "2.1.346", models: [{ id: "claude-opus-5-5", efforts: [], fast: true }] });
  expect(claude?.models.some((row) => row.fast)).toBe(false);
});

it("速さを変えた直後の送信で同じ会話を再開し、同じ速さではつなぎ直さない", () => {
  const session = { key: "codex|P", rules: "rule", model: "gpt-6.3-astra", effort: "high" };
  const base = { ...session, provider: "codex", savedKey: session.key, started: true, hasResume: true };
  const values = [undefined, "priority", "default"] as const;
  for (const old of values) for (const next of values) {
    const plan = planSend({ ...base, running: { ...session, serviceTier: old }, serviceTier: next });
    expect(plan.restart).toBe(old !== next);
    expect(plan.resume).toBe(old !== next);
  }
});
