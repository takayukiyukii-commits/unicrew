// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { agentStart, type AgentStartParams } from "./tauri";

const invoke = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

afterEach(() => { vi.clearAllMocks(); Reflect.deleteProperty(window, "__TAURI_INTERNALS__"); });

it("この PC の中だけで話した会話の印を、そのままの名前で渡す", async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  const start: AgentStartParams = { sessionId: "s", workspace: null, systemPrompt: "", model: "", authMode: "subscription",
    provider: "opencode", resumeCliSessionId: "ses_1" };
  await agentStart({ ...start, resumeOnThisPc: true });
  await agentStart(start);
  const sent = invoke.mock.calls.map(([, args]) => (args as { req: Record<string, unknown> }).req);
  // 名前が変わると印が黙って消え、会話が外の AI へ渡る。受ける側は src-tauri/src/lib.rs の AgentStartRequest。
  expect(sent[0]).toMatchObject({ resume_cli_session_id: "ses_1", resume_on_this_pc: true });
  expect(sent[1]).not.toHaveProperty("resume_on_this_pc");
});

it("文で渡す前の話が、この PC の中の AI とのものだという印も、そのままの名前で渡す", async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  const start: AgentStartParams = { sessionId: "s", workspace: null, systemPrompt: "", model: "", authMode: "subscription", provider: "opencode" };
  await agentStart({ ...start, historyOnThisPc: true });
  await agentStart({ ...start, historyOnThisPc: false });
  await agentStart(start);
  const sent = invoke.mock.calls.map(([, args]) => (args as { req: Record<string, unknown> }).req);
  // 名前が変わると印が黙って消え、PC の中の AI と交わした話が、外の AI につながった OpenCode へ文で渡る。受ける側は src-tauri/src/lib.rs の AgentStartRequest。
  expect(sent[0]).toMatchObject({ provider: "opencode", history_on_this_pc: true });
  expect(sent[1]).not.toHaveProperty("history_on_this_pc");
  expect(sent[2]).not.toHaveProperty("history_on_this_pc");
});
