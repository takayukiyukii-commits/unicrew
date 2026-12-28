// @vitest-environment node
import { expect, it } from "vitest";
import { ALL_PROVIDERS } from "../provider-registry";
import { agentFailure, failureKind, restartsAfterRefusal } from "./agent-failure";
import { emptyRun, step } from "./engine";
import { noticeUntil } from "./limit-wait";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { OfficeAgentEvent, OfficeRun } from "./types";

const raw = (id: string, data: string) => `${id} ACP error: Error { code: InternalError, message: "Internal error", data: Some(String("${data}")) }`;

it("接続時の診断本文を残さず、ログインと自動許可の問題を区別する", () => {
  expect(agentFailure('kimi ACP error: "LOGIN_NEEDED"', "ja")).toContain("kimi login");
  expect(agentFailure("OPENCODE_REVIEW_UNAVAILABLE", "ja")).toContain("OpenCode");
  expect(agentFailure("OPENCODE_REVIEW_UNAVAILABLE", "en")).toContain("OpenCode");
  expect(agentFailure("ACP_PERMISSION_UNAVAILABLE", "ja")).toContain("自動許可");
  expect(agentFailure("ACP_PERMISSION_UNAVAILABLE", "en")).toContain("automatic approval");
});

it("ログインしていない AI は、名前と打つコマンドを案内する", () => {
  expect(agentFailure(raw("kimi", "LOGIN_NEEDED"), "ja")).toContain("ターミナルで「kimi login」を実行して");
  expect(agentFailure(raw("kimi", "LOGIN_NEEDED"), "en")).toContain('Run "kimi login" in a terminal');
  expect(agentFailure(raw("qwen", "LOGIN_NEEDED"), "ja")).toMatch(/^Qwen Code にログインしていません。.*「qwen」/);
  expect(agentFailure(raw("qwen", "LOGIN_NEEDED"), "ja")).toContain("「/auth」と入力");
  expect(agentFailure(raw("qwen", "LOGIN_NEEDED"), "en")).toMatch(/Open "qwen" in a terminal, type \/auth/);
  expect(agentFailure(raw("kimi", "LOGIN_NEEDED"), "ja")).not.toContain("/auth");
  // Codex ACP は Codex のログインを使う
  expect(agentFailure(raw("codex-acp", "LOGIN_NEEDED"), "ja")).toMatch(/^Codex にログインしていません。.*「codex login」/);
  // コマンドを確かめていない AI でも、生の文は出さない
  expect(agentFailure(raw("goose", "LOGIN_NEEDED"), "ja")).toMatch(/^Goose.* にログインしていません。/);
  expect(agentFailure("ANTIGRAVITY_LOGIN_NEEDED", "ja")).toContain("設定の AI の欄");
});

it("断られて止まったあと起動からやり直すのは OpenCode だけ", () => {
  expect(restartsAfterRefusal("opencode", "interrupted")).toBe(true);
  expect(restartsAfterRefusal("opencode", "success")).toBe(false);
  expect(restartsAfterRefusal("qwen", "interrupted")).toBe(false);
});

it("ほかの失敗や、AI の書いた文を、未ログインと言わない", () => {
  expect(agentFailure(raw("kimi", "x"), "ja")).toBeUndefined();
  expect(agentFailure("LOGIN_NEEDED という文字を含む説明", "ja")).toBeUndefined();
  expect(agentFailure(raw("kimi", "ACP_NO_ANSWER"), "ja")).toContain("準備が終わらない");
});

it("ログアウトできる AI には、入り直すコマンドがある", () => {
  expect(ALL_PROVIDERS.filter((p) => p.canLogout && !p.loginCommand)).toEqual([]);
});

it("Gemini にログインしていないときは、途中で切れたと言わず、ログインの仕方を出す", () => {
  const subtype = "gemini_login_error";
  expect(failureKind(subtype)).toBe("login");
  expect(agentFailure(subtype, "ja")).toMatch(/^Gemini にログインしていません。.*GEMINI_API_KEY/);
  expect(agentFailure(subtype, "en")).toMatch(/not signed in to Gemini.*GEMINI_API_KEY/);
  const line = from(working, [{ kind: "result", subtype }]).log.at(-1)!;
  expect(line).toMatchObject({ kind: "system", failure: "login", text: expect.stringContaining(agentFailure(subtype, "ja")!) });
});

it("Gemini が作業フォルダを信頼していないときは、信頼する手順を、メインと担当の両方に出す", () => {
  const subtype = "gemini_untrusted_error";
  expect(agentFailure(subtype, "ja")).toMatch(/信頼していない[\s\S]*gemini と入力[\s\S]*Trust folder/);
  expect(agentFailure(subtype, "en")).toMatch(/doesn't trust[\s\S]*type gemini[\s\S]*Trust folder/);
  const run = from(working, [{ kind: "result", subtype }]);
  expect(run.log.at(-1)!.text).toContain(agentFailure(subtype, "ja")!);
  const who = office.staff.find((s) => !s.lead)!;
  const busy = { ...working, awaiting: [who.id], staff: { ...working.staff, [who.id]: { ...working.staff[who.id], status: "working" as const } } };
  const { run: after } = step(busy, office, { t: "agent", staffId: who.id, ev: { kind: "result", subtype }, at: 3 });
  expect(after.threads?.[who.id]?.at(-1)?.text).toContain("Trust folder");
  expect(JSON.stringify([run, after])).not.toContain(subtype);
  // ほかの止まり方を、信頼の話にしない
  expect(agentFailure("gemini_run_error", "ja")).toBeUndefined();
});

const LIMIT = "claude_error:rate_limit:429:You've hit your limit · resets 3pm";

it.each([
  ["login", "authentication_failed:401:Please run /login · API Error: 401", "ログインが切れています", "signed out"],
  ["limit", "rate_limit:429:You've hit your limit · resets 3pm", "利用枠を使い切りました", "usage limit"],
  ["network", "server_error::API Error: Connection refused (ECONNREFUSED)", "ネットにつながりません", "connect to the internet"],
  ["network", "unknown::Unable to connect to API. Check your internet connection", "ネットにつながりません", "connect to the internet"],
  ["model", "model_not_found:404:There's an issue with the selected model", "このモデルは使えません", "model isn't available"],
  // 次の5つは、言い切ると違う案内になる。元の文だけを見せる
  [undefined, "rate_limit:429:Server is temporarily limiting requests (not your usage limit)", "temporarily", "temporarily"],
  [undefined, "server_error:500:API Error: 500 Internal server error, upstream connect", "500 Internal", "500 Internal"],
  [undefined, "authentication_failed:401:Invalid API key · Fix external API key", "Invalid API key", "Invalid API key"],
  [undefined, "unknown::MCP server connection closed", "MCP server", "MCP server"],
  [undefined, "oauth_org_not_allowed:403:Claude Code can't use your Claude subscription", "Claude can't use", "Claude can't use"],
] as const)("Claude の失敗を %s と見分け、元の文も残す（%s）", (kind, rest, ja, en) => {
  const message = `claude_error:${rest}`;
  expect(failureKind(message)).toBe(kind);
  expect(agentFailure(message, "ja")).toContain(ja);
  expect(agentFailure(message, "en")).toContain(en);
  const raw = rest.split(":").slice(2).join(":").replace("Claude Code", "Claude");
  for (const lang of ["ja", "en"] as const) {
    expect(agentFailure(message, lang)).toContain(raw);
    expect(agentFailure(message, lang)).not.toMatch(/claude_error|Claude Code/);
  }
});

it("ほかの AI の失敗も、分かる物だけ種類を付ける", () => {
  expect(failureKind(raw("kimi", "LOGIN_NEEDED"))).toBe("login");
  expect(failureKind("PI_LIMIT_FAILED")).toBe("limit");
  expect(failureKind(raw("opencode", "ACP_MODEL_MISMATCH"))).toBe("model");
  expect(failureKind(raw("qwen", "ACP_SELECTION_UNAVAILABLE"))).toBe("model");
  expect(failureKind(raw("kimi", "ACP_NO_ANSWER"))).toBeUndefined();
  expect(failureKind("rate_limit の説明")).toBeUndefined();
});

it("PC の中の AI と交わした会話を、外の AI で始めなかった時は、送っていないことと続け方を案内する", () => {
  for (const message of ["OPENCODE_STAYS_HERE", "session error: OPENCODE_STAYS_HERE"]) {
    expect(agentFailure(message, "ja")).toContain("依頼を送りませんでした");
    expect(agentFailure(message, "ja")).toContain("新しい会話を始めることもできます");
    // 続けられるのは、UNICREW が自動でつないだ OpenCode だけ（第21回 監査 HIGH の直し）。設定を自分で決めた時も確かめられないと知らせる
    expect(agentFailure(message, "ja")).toContain("UNICREW がこの PC の Ollama に自動でつないだ OpenCode だけです");
    expect(agentFailure(message, "ja")).toContain("OpenCode の設定からモデルの指定を外してください");
    expect(agentFailure(message, "en")).toContain("was not sent");
    expect(agentFailure(message, "en")).toContain("connected to Ollama on this PC automatically");
  }
  // 次の一手のボタン（ログイン・モデル選び）は出さない
  expect(failureKind("OPENCODE_STAYS_HERE")).toBeUndefined();
});

const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "確認", workspace: "D:/work", now: 1 });
const lead = office.staff.find((s) => s.lead)!;
const from = (run: OfficeRun, evs: OfficeAgentEvent[]) =>
  evs.reduce((now, ev) => step(now, office, { t: "agent", staffId: lead.id, ev, at: 1000 }).run, run);
const working = step(emptyRun(office), office, { t: "boss", text: "頼む", at: 2 }).run;

it("失敗の返事は AI の返事にせず、種類の付いた1行にする。途中まで書いた文と使用量は残す", () => {
  const run = from(working, [
    { kind: "assistant_text", text: "途中までの返事" },
    { kind: "result", subtype: LIMIT, usage: { input_tokens: 10, output_tokens: 5 } },
    { kind: "result", subtype: LIMIT },
  ]);
  expect(run.staff[lead.id].status).toBe("idle");
  expect(run.log.filter((m) => m.kind === "lead").map((m) => m.text)).toEqual(["途中までの返事"]);
  const rows = run.log.filter((m) => m.failure);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ kind: "system", failure: "limit" });
  expect(rows[0].text).toMatch(/利用枠を使い切りました。[\s\S]*くわしく：You've hit your limit/);
  // 種類が分かっているのに、関係のないログインの確認を勧めない
  expect(rows[0].text).not.toContain("ログイン");
  expect(run.usage.inputTokens + run.usage.outputTokens).toBe(15);
});

it("担当の失敗も、途中まで書いた文と理由を担当の会話に残す", () => {
  const who = office.staff.find((s) => !s.lead)!;
  const base = { ...working, awaiting: [who.id], staff: { ...working.staff, [who.id]: { ...working.staff[who.id], status: "working" as const, draft: "調べた所まで" } } };
  const { run } = step(base, office, { t: "agent", staffId: who.id, ev: { kind: "result", subtype: "claude_error:server_error::API Error: Connection lost mid-response." }, at: 3 });
  expect(run.threads?.[who.id]?.map((line) => [line.role, line.text])).toEqual([
    ["out", "調べた所まで"], ["system", expect.stringContaining("ネットにつながりません")]]);
});

it("枠が戻る時刻の案内が出ているときは、使い切ったことを繰り返さない", () => {
  const run = from(working, [
    { kind: "rate_limit", window: "five_hour", utilization: 1, resets_at: 3600 },
    { kind: "result", subtype: LIMIT },
  ]);
  expect(run.limits).toHaveLength(1);
  expect(run.log.at(-1)).toMatchObject({ failure: "limit" });
  expect(run.log.at(-1)!.text).not.toContain("使い切りました");
  expect(run.log.at(-1)!.text).toContain("枠が戻るまで");
});

it("起動の失敗は、CLI が無い・渡された種類を残し、分からなければ付けない", () => {
  const start = (message: string, failure?: "model") => step(working, office, { t: "start_failed", staffId: lead.id, message, failure, at: 3 }).run.log.at(-1)!;
  expect(start("claude CLI を起動できませんでした: program not found").failure).toBe("missing");
  expect(start("モデルを選び直してください", "model").failure).toBe("model");
  expect(start("なぞの失敗")).not.toHaveProperty("failure");
});

it("枠が戻る時刻の案内は、次の指示を預けていても会話の文と食い違わない", () => {
  const limit: OfficeAgentEvent = { kind: "rate_limit", window: "five_hour", utilization: 1, resets_at: 3600 };
  const queued = step(working, office, { t: "boss", text: "追加の頼み", at: 3 }).run;
  const run = from(queued, [limit, { kind: "result", subtype: LIMIT }]);
  expect(run.pending).toHaveLength(1);
  expect(run.log.at(-1)!.text).toContain("黄色の案内");
  expect(noticeUntil(office, run, 1000)).toBe(3_600_000);
  // 案内が出ない状態（担当がまだ作業中・前の予約の結果を出している）では、案内を見るよう言わない
  const who = office.staff.find((s) => !s.lead)!;
  const busy = { ...working, staff: { ...working.staff, [who.id]: { ...working.staff[who.id], status: "working" as const } } };
  const claimed = { ...working, limitWait: { id: "w", source: "claude" as const, at: 1, until: 2, claimedAt: 3 } };
  for (const before of [busy, claimed]) {
    const after = from(before, [limit, { kind: "result", subtype: LIMIT }]);
    expect(noticeUntil(office, after, 1000)).toBe(0);
    expect(after.log.at(-1)!.text).toContain("使い切りました");
  }
  // 「送信せずに待つ」を選んだ後に頼んだときは、同じ時刻の案内がまだ出ている
  const resting = from({ ...working, limitWait: { id: "w", source: "claude" as const, at: 1, until: 3_600_000 } }, [limit, { kind: "result", subtype: LIMIT }]);
  expect(resting.log.at(-1)!.text).toContain("黄色の案内");
});
