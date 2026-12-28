// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_PROVIDERS, anySetUp, assessProvider, frontProviders, isUsable, needsAttention, parseVersion, providerInfo, PROVIDERS, unaskedNames, usableCount, type ProviderAssessment } from "./provider-registry";
import { PROVIDER_CATEGORY } from "./providerCategories";
import { knownAgent } from "./office/agents";
import { HIDDEN_PROVIDERS, PROVIDER_COLORS, PROVIDER_LABELS, SELECTABLE_PROVIDERS, type Provider } from "./types";

describe("PROVIDERS", () => {
  it("全 AI に表示名、色、重複しない登録情報があり、会話と設定の順番を保つ", () => {
    const ids: Provider[] = ALL_PROVIDERS.map(p => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.keys(PROVIDER_LABELS).sort()).toEqual([...ids].sort());
    expect(Object.keys(PROVIDER_COLORS).sort()).toEqual([...ids].sort());
    for (const id of ids) {
      expect(PROVIDER_LABELS[id].trim()).not.toBe("");
      expect(PROVIDER_COLORS[id]).toMatch(/^#[0-9a-f]{6}$/);
      expect(providerInfo(id)).toMatchObject({ id, name: expect.stringMatching(/\S/), source: expect.stringMatching(/^(core|acp)$/) });
    }
    const tail: Provider[] = ["fx", "muse", "pi"];
    expect(ids.filter(id => tail.includes(id))).toEqual(tail);
    expect(Object.keys(PROVIDER_LABELS)).toEqual([...ids.filter(id => !tail.includes(id)), "pi", "muse", "fx"]);
    expect(PROVIDER_LABELS).toMatchObject({ "codex-acp": "Codex-ACP", qwen: "Qwen" });
    expect([providerInfo("codex-acp").name, providerInfo("qwen").name]).toEqual(["Codex ACP", "Qwen Code"]);
  });
  it("カテゴリの表（providerCategories）と同じ AI を同じカテゴリで持つ", () => {
    const fromTable = Object.fromEntries(ALL_PROVIDERS.map((p) => [p.id, p.category]));
    expect(fromTable).toEqual(PROVIDER_CATEGORY);
  });
  it("Claude の機能の下限は claude.rs の定数と同じ（2か所を一緒に変える）", () => {
    const rs = readFileSync(join(__dirname, "../src-tauri/src/providers/claude.rs"), "utf8");
    const m = rs.match(/MIN_VERSION_FOR_STDIO_PERMISSION_PROMPT[^=]*=\s*\((\d+),\s*(\d+),\s*(\d+)\)/);
    expect(m).not.toBeNull();
    const fromRust = `${m![1]}.${m![2]}.${m![3]}`;
    expect(PROVIDERS.find((p) => p.id === "claude")?.featureFloors?.[0].version).toBe(fromRust);
  });
});

it("隠している AI は、選ぶ一覧・設定・検索のどこにも出さない。印を外せば全部に出る", () => {
  const all = Object.keys(PROVIDER_LABELS).filter((id) => !HIDDEN_PROVIDERS.has(id as never));
  expect([...SELECTABLE_PROVIDERS].sort()).toEqual([...all].sort());
  expect(PROVIDERS.map((p) => p.id).sort()).toEqual([...all].sort());
  for (const id of Object.keys(PROVIDER_LABELS)) expect(knownAgent(id)).toBe(all.includes(id));
});

it("ログアウトを出す AI は、Rust が命令を持つ AI と同じ", () => {
  const rs = readFileSync(join(__dirname, "../src-tauri/src/provider_account.rs"), "utf8");
  const body = rs.match(/fn logout_command[\s\S]*?\n\}/)![0];
  const fromRust = [...body.matchAll(/^\s*"([a-z-]+)" =>/gm)].map((m) => m[1]);
  expect(fromRust.sort()).toEqual(ALL_PROVIDERS.filter((p) => p.canLogout).map((p) => p.id).sort());
  expect(fromRust).toHaveLength(3);
});

it("残っている会話を探せる AI は、Rust が起動できる AI と同じ", () => {
  const rs = readFileSync(join(__dirname, "../src-tauri/src/providers/acp_transport/launch.rs"), "utf8");
  const fromRust = [...rs.matchAll(/^\s*"([a-z-]+)" => \("/gm)].map((m) => m[1]);
  expect(fromRust.sort()).toEqual(ALL_PROVIDERS.filter((p) => p.savedSessions).map((p) => p.id).sort());
  expect(fromRust).toHaveLength(8);
});

describe("parseVersion", () => {
  it("CLI ごとの書き方から x.y.z を取り出す", () => {
    expect(parseVersion("2.1.252 (Claude Code)")).toBe("2.1.252");
    expect(parseVersion("codex-cli 0.130.0")).toBe("0.130.0");
    expect(parseVersion("v1.2.3")).toBe("1.2.3");
    expect(parseVersion("unknown")).toBeNull();
    expect(parseVersion(null)).toBeNull();
  });
});

describe("assessProvider", () => {
  it("機能の下限より古い Claude は、使えるまま、帯に出す機能の不足を持つ（R5）", () => {
    const a = assessProvider("claude", { installed: true, loggedIn: true, version: "2.1.245 (Claude Code)" });
    expect(a.state).toBe("ready");
    expect(a.outdatedFeatures).toEqual([{ minVersion: "2.1.246", reasonKey: "providers.minReason.claudePermission" }]);
    expect(needsAttention(a)).toBe(true);
  });
  it("旧Kimiは会話を止めずに選択式の質問の制限を案内する", () => {
    const older=assessProvider("kimi",{installed:true,version:"1.44.0"});
    expect(older.state).toBe("installed");
    expect(older.outdatedFeatures?.[0].reasonKey).toBe("providers.minReason.kimiQuestions");
    expect(assessProvider("kimi",{installed:true,version:"2.10.1"}).outdatedFeatures).toBeUndefined();
  });
  it("下限ちょうどは不足なし", () => {
    const a = assessProvider("claude", { installed: true, loggedIn: true, version: "2.1.246" });
    expect(a.state).toBe("ready");
    expect(a.outdatedFeatures).toBeUndefined();
    expect(needsAttention(a)).toBe(false);
  });
  it("ログインしていなければ needs_login", () => {
    expect(assessProvider("codex", { installed: true, loggedIn: false, version: "0.150.1" }).state).toBe("needs_login");
  });
  it("版が読めないときは、機能の不足を言わない（推測で古いと言わない）", () => {
    const a = assessProvider("claude", { installed: true, loggedIn: true, version: "???" });
    expect(a.state).toBe("ready");
    expect(a.outdatedFeatures).toBeUndefined();
  });
  it("ログインを確かめられなかったときは、未ログインと言わない", () => {
    expect(assessProvider("antigravity", { installed: true, loggedIn: null, version: "1.5.30" })).toEqual({ id: "antigravity", state: "unknown", version: "1.5.30" });
    expect(assessProvider("antigravity", { installed: true, loggedIn: false, version: "1.5.30" }).state).toBe("needs_login");
    expect(assessProvider("antigravity", { installed: false, loggedIn: null, version: null }).state).toBe("not_installed");
  });
  it("調べられなかったときは unknown", () => {
    expect(assessProvider("gemini", null).state).toBe("unknown");
    expect(isUsable("unknown")).toBe(false);
  });
  it("ACP の AI は入っていれば installed（ログインは分からない）", () => {
    expect(assessProvider("grok", { installed: true, version: "1.0.0" }).state).toBe("installed");
  });
  it("入っていなければ not_installed", () => {
    expect(assessProvider("kiro", { installed: false, version: null }).state).toBe("not_installed");
  });
});

describe("frontProviders", () => {
  const list: ProviderAssessment[] = [
    { id: "claude", state: "not_installed", version: null },
    { id: "codex", state: "ready", version: "0.150.1" },
    { id: "gemini", state: "not_installed", version: null },
    { id: "grok", state: "installed", version: "1.0.0" },
    { id: "kiro", state: "needs_login", version: "1.0.0" },
  ];
  it("直すもの→使えるもの→Claude（未導入でも）の順で、使わないものは出さない", () => {
    expect(frontProviders(list).map((a) => a.id)).toEqual(["kiro", "codex", "grok", "claude"]);
  });
  it("使える数は確かめられたものだけ（入っているだけの ACP は数えない＝R6）", () => {
    expect(usableCount(list)).toBe(1);
    expect(isUsable("installed")).toBe(false);
  });
  it("Codex だけの人は、準備が済んだと読む（Claude を求めない＝R13）", () => {
    expect(anySetUp([{ id: "claude", state: "not_installed", version: null }, { id: "codex", state: "ready", version: "1" }])).toBe(true);
    expect(anySetUp([{ id: "claude", state: "not_installed", version: null }, { id: "codex", state: "needs_login", version: "1" }])).toBe(false);
  });
});

it("許可を求めずに動く AI の名前を、重ねずに返す", () => {
  const label = (id: string) => ALL_PROVIDERS.find((p) => p.id === id)!.name;
  expect(unaskedNames([])).toEqual([]);
  expect(unaskedNames([{ provider: "claude" }, { provider: "unknown" }])).toEqual([]);
  const staff = ["codex", "claude", "kiro", "codex", "cursor", "goose", "opencode", "kimi", "codex-acp", "gemini", "grok"].map((provider) => ({ provider }));
  const always: string[] = [];
  const sometimes = ["kiro", "cursor", "goose", "codex", "kimi", "codex-acp", "opencode"].map(label);
  expect(unaskedNames(staff, true).sort()).toEqual(always.sort());
  expect(unaskedNames(staff, "sometimes").sort()).toEqual(sometimes.sort());
  // 種類を渡さなければ、動くことがある AI も漏らさない（裏で動かすかどうかの判断に使う）
  expect(unaskedNames(staff).sort()).toEqual([...always, ...sometimes].sort());
});
