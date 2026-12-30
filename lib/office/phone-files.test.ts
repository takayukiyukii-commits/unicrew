// スマホから資料が届いた会話の AI。
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentSend, agentStart } from "../tauri";
import type { AppSettings, Provider } from "../types";
import { numberAgents } from "./agents";
import { placePapers } from "./desk/papers";
import { OfficeRunner } from "./runner";
import { loadRun, saveOffices, __resetStoreForTest } from "./store";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { Office, OfficeRun } from "./types";

const rust = vi.hoisted(() => ({ folders: {} as Record<string, string> }));
vi.mock("../tauri", () => ({ isTauri: () => true, agentModelCatalog: vi.fn(), currentBranch: vi.fn(async () => null), checkWorktree: vi.fn(async () => {}), listenAgentEvents: vi.fn(async () => () => {}), agentStart: vi.fn(async () => {}), getApiKeyState: vi.fn(async () => null), agentSend: vi.fn(async () => {}), agentStop: vi.fn(async () => {}), forceAgentStop: vi.fn(async () => {}), agentPermissionResponse: vi.fn(async () => {}), answerConversationTool: vi.fn(async () => {}),
  phoneFilesFolder: vi.fn(async (chat: string) => rust.folders[chat] ?? null),
  phoneFilesPlace: vi.fn(async (chat: string, ids: string[]) => ({ folder: rust.folders[chat] = "C:/data/phone-files/" + chat, names: ids })) }));
vi.mock("../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));

let office: Office;
let run: OfficeRun;
let runner: OfficeRunner;
const launch = async (provider: Provider) => {
  const made = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
  office = numberAgents({ ...made, staff: made.staff.slice(0, 1).map((staff) => ({ ...staff, provider })) });
  saveOffices([office]);
  run = loadRun(office);
  runner = new OfficeRunner({
    onInterrupted: vi.fn(), offerProject: vi.fn(), offerMcp: vi.fn(),
    getRun: () => run, setRun: (next) => { run = next; }, getOffice: () => office, getLocale: () => "ja",
    getSettings: () => ({ authMode: "subscription", autoPreview: false }) as AppSettings,
  });
  await runner.attach();
};
const ask = async (text: string) => {
  const before = vi.mocked(agentSend).mock.calls.length;
  runner.dispatch({ t: "boss", text, at: Date.now() });
  await vi.waitFor(() => expect(vi.mocked(agentSend).mock.calls.length).toBe(before + 1));
  const lead = office.staff[0].id;
  runner.dispatch({ t: "agent", staffId: lead, ev: { kind: "cli_session_id", cli_session_id: "before" }, at: Date.now() });
  runner.dispatch({ t: "agent", staffId: lead, ev: { kind: "assistant_text", text: "できました" }, at: Date.now() });
  runner.dispatch({ t: "agent", staffId: lead, ev: { kind: "result", subtype: "success" } as never, at: Date.now() });
  return { start: vi.mocked(agentStart).mock.lastCall![0], starts: vi.mocked(agentStart).mock.calls.length, body: vi.mocked(agentSend).mock.lastCall![1] as string };
};

beforeEach(() => { localStorage.clear(); __resetStoreForTest(); rust.folders = {}; });
afterEach(() => { runner?.dispose(); vi.clearAllMocks(); });

it.each(["claude", "codex"] as const)("%s：資料が届いたら、置き場を伝えて前の続きから動かす。同じ会話の次の依頼では起動し直さない", async (provider) => {
  await launch(provider);
  expect((await ask("はじめ")).start.systemPrompt).not.toContain("phoneFiles");
  expect(await placePapers(office.id, ["見積書.pdf"])).toEqual(["見積書.pdf"]);
  const next = await ask("比べて\n\n（添付：見積書.pdf）");
  expect(next.starts).toBe(2);
  expect(next.start).toMatchObject({ resumeCliSessionId: "before", systemPrompt: expect.stringContaining('"phoneFiles":"C:/data/phone-files/' + office.id) });
  expect(next.body).toContain("（添付：見積書.pdf）");
  await placePapers(office.id, ["図面.png"]);
  expect((await ask("これも\n\n（添付：図面.png）")).starts).toBe(2);
});

it("会話の題には、付けた資料の名前を入れない", async () => {
  await launch("claude");
  await ask("合計を確かめて\n\n（添付：見積書.pdf）");
  expect(run.log.find((line) => line.kind === "boss")!.text).toBe("合計を確かめて\n\n（添付：見積書.pdf）");
  expect(run.usage.title).toBe("合計を確かめて");
});

it("アプリを開き直したあとも、前に届いた資料の置き場を伝える", async () => {
  const made = "C:/data/phone-files/earlier";
  await launch("claude");
  rust.folders[office.id] = made;
  expect((await ask("さっきの資料は？")).start.systemPrompt).toContain('"phoneFiles":"' + made);
});
