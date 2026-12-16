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
