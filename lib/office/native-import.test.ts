import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentSend, agentStart } from "../tauri";
import type { AppSettings, Provider } from "../types";
import { emptyRun } from "./engine";
import { nativeChat } from "./imported-chat";
import { continuesImport, hasNativeSession, saveNativeSession, type NativeSession } from "./native-import";
import { OfficeRunner } from "./runner";
import { changeRegistration, closedProjects, loadOffices, loadRun, PROJECTS_KEY, saveOffices, saveRun } from "./store";
import { groupProjects } from "./projects";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office } from "./types";

vi.mock("../tauri", () => ({ isTauri: () => true, agentModelCatalog: vi.fn(), currentBranch: vi.fn(async () => null), checkWorktree: vi.fn(async () => {}), listenAgentEvents: vi.fn(async () => () => {}), agentStart: vi.fn(async () => {}), getApiKeyState: vi.fn(async () => null), agentSend: vi.fn(async () => {}), agentStop: vi.fn(async () => {}), forceAgentStop: vi.fn(async () => {}), agentPermissionResponse: vi.fn(async () => {}), answerConversationTool: vi.fn(async () => {}) }));
vi.mock("../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));

const said = [{ role: "user" as const, text: "直して" }, { role: "assistant" as const, text: "直しました" }];
const session = async (over: Partial<NativeSession> = {}): Promise<NativeSession> => {
  const provider: Provider = over.provider ?? "opencode";
  const id = over.id ?? "ses_1";
  return { provider, id, title: "前の話", folder: "D:/work", chat: (await nativeChat(provider, id, said))!, ...over };
};
const stored = () => JSON.stringify(Object.entries(localStorage).sort());
let source: Office;

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  localStorage.clear();
  source = { ...buildOffice({ name: "元", workspace: "D:/work", template: OFFICE_TEMPLATES[0], now: 1 }), autoLevel: "full", autoMode: true };
  expect(saveOffices([source])).toBe(true);
  source = loadOffices()[0];
  loadRun(source);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("取り込んだ会話は、開き直しても残り、話しかけると続きから始まる", async () => {
  const next = saveNativeSession(source.id, loadOffices(), await session());
  if (typeof next === "string") throw new Error(next);
  // 元の会話は変えず、許可は毎回聞く・担当1人の会話が増える。
  const [kept, added] = loadOffices();
  expect(kept).toEqual(source);
  expect(added).toMatchObject({ name: "前の話", workspace: "D:/work", autoLevel: "ask", autoMode: false });
  expect(added.staff).toHaveLength(1);
  let run = loadRun(added);
  expect(run.importedChat?.messages).toEqual(said);
  expect(run.log).toEqual([]);
  const runner = new OfficeRunner({
    onInterrupted: vi.fn(), offerProject: vi.fn(), offerMcp: vi.fn(),
    getRun: () => run, setRun: (r) => { run = r; }, getOffice: () => added, getLocale: () => "ja",
    getSettings: () => ({ authMode: "subscription", autoPreview: false }) as AppSettings,
  });
  await runner.attach();
  runner.dispatch({ t: "boss", text: "さっきの続き", at: Date.now() });
  await vi.waitFor(() => expect(agentSend).toHaveBeenCalled());
  expect(agentStart).toHaveBeenCalledWith(expect.objectContaining({ provider: "opencode", workspace: "D:/work", resumeCliSessionId: "ses_1",
    // どこで話した会話か分からない。外の AI に渡してよいかを、起動する側に確かめさせる。
    resumeOnThisPc: true }));
  // 続きで話しているのは、同じ番号・同じ AI の間だけ。案内の言葉をこれで変える。
  const [lead] = added.staff;
  expect(continuesImport(added, run, lead)).toBe(true);
  expect(continuesImport(added, run, { ...lead, provider: "codex" })).toBe(false);
  runner.dispatch({ t: "agent", staffId: lead.id, ev: { kind: "resume_lost" }, at: Date.now() });
  expect(continuesImport(added, run, lead)).toBe(false);
  runner.dispatch({ t: "agent", staffId: lead.id, ev: { kind: "cli_session_id", cli_session_id: "ses_2" }, at: Date.now() });
  expect(continuesImport(added, run, lead)).toBe(false);
  runner.dispose();
});

it("過去の発言を渡さない AI の会話も、続きの番号だけで取り込める", async () => {
  const empty = await session({ provider: "kimi", chat: (await nativeChat("kimi", "ses_1", []))! });
  const next = saveNativeSession(source.id, loadOffices(), empty) as Office;
  const run = loadRun(loadOffices()[1]);
  expect(run.importedChat).toBeUndefined();
  expect(run.staff[next.staff[0].id].cliSessionId).toBe("ses_1");
  expect(run.staff[next.staff[0].id].onThisPc).toBeUndefined();
});

it("同じ会話は2回取り込めない。閉じたプロジェクトと、UNICREW で始めた会話も見る", async () => {
  const one = await session();
  expect(typeof saveNativeSession(source.id, loadOffices(), one)).toBe("object");
  const before = stored();
  expect(saveNativeSession(source.id, loadOffices(), one)).toBe("already");
  expect(stored()).toBe(before);

  // 別のフォルダのプロジェクトとして閉じた後も、同じ会話と分かる。
  const away = await session({ id: "ses_2", folder: "D:/other" });
  expect(typeof saveNativeSession(source.id, loadOffices(), away)).toBe("object");
  const group = groupProjects(loadOffices()).find((p) => p.workspace === "D:/other")!;
  expect(changeRegistration(loadOffices(), group, false)).not.toBeNull();
  expect(closedProjects()).toHaveLength(1);
  expect(saveNativeSession(source.id, loadOffices(), away)).toBe("already");

  // UNICREW で始めた会話は、AI の側にも残る。番号が同じでも、AI が違えば別の会話。
  const lead = source.staff.find((s) => s.lead)!;
  const run = emptyRun(source);
  run.staff[lead.id].cliSessionId = "mine";
  expect(saveRun(run)).toBe(true);
  const key = (await nativeChat("claude", "mine", []))!.key;
  expect(hasNativeSession(loadOffices(), "claude", "mine", key)).toBe(true);
  expect(hasNativeSession(loadOffices(), "opencode", "mine", "b".repeat(64))).toBe(false);
});

it("一覧を保存できなければ、会話の中身も残さない", async () => {
  const saved = loadOffices();
  const before = stored();
  const one = await session();
  const write = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === PROJECTS_KEY) throw new DOMException("full", "QuotaExceededError");
    write.call(this, key, value);
  });
  expect(saveNativeSession(source.id, saved, one)).toBe("failed");
  expect(stored()).toBe(before);
  vi.restoreAllMocks();
  // 一覧が読めないときも、重なりを確かめられないので取り込まない。
  localStorage.setItem(PROJECTS_KEY, "{");
  expect(saveNativeSession(source.id, saved, one)).toBe("failed");
});
