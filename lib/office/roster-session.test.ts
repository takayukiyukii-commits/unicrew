import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentSend, agentStart } from "../tauri";
import type { AppSettings, Provider } from "../types";
import { agentAddress, agentSessionKey, numberAgents, sameSession } from "./agents";
import { emptyRun, reconcileRun, step } from "./engine";
import { relocatedRun } from "./handoff";
import { continuesImport } from "./native-import";
import { OfficeRunner } from "./runner";
import { hasPendingStop } from "./session-stop";
import { loadRun, saveOffices, saveRun, __resetStoreForTest } from "./store";
import { buildOffice, newStaff, OFFICE_TEMPLATES } from "./templates";
import type { Office, OfficeRun } from "./types";

vi.mock("../tauri", () => ({ isTauri: () => true, agentModelCatalog: vi.fn(), currentBranch: vi.fn(async () => null), checkWorktree: vi.fn(async () => {}), listenAgentEvents: vi.fn(async () => () => {}), agentStart: vi.fn(async () => {}), getApiKeyState: vi.fn(async () => null), agentSend: vi.fn(async () => {}), agentStop: vi.fn(async () => {}), forceAgentStop: vi.fn(async () => {}), agentPermissionResponse: vi.fn(async () => {}), answerConversationTool: vi.fn(async () => {}) }));
vi.mock("../attention", () => ({ listenAttentionActions: vi.fn(async () => () => {}), reportWorkDone: vi.fn(async () => {}) }));

const make = (provider: Provider): Office => {
  const made = buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/work", now: 1 });
  return numberAgents({ ...made, staff: made.staff.slice(0, 2).map((s) => ({ ...s, provider })) });
};
const added = (office: Office) => numberAgents({ ...office, staff: [...office.staff, { ...newStaff(office, null), provider: "gemini" as const }] });
const removed = (office: Office) => numberAgents({ ...office, staff: office.staff.slice(0, 1) });
let office: Office;
let run: OfficeRun;
let runner: OfficeRunner;
let codexWsl: string | undefined;
const launch = async () => {
  runner = new OfficeRunner({
    onInterrupted: vi.fn(), offerProject: vi.fn(), offerMcp: vi.fn(),
    getRun: () => run, setRun: (next) => { run = next; }, getOffice: () => office, getLocale: () => "ja",
    getSettings: () => ({ authMode: "subscription", autoPreview: false, codexWsl }) as AppSettings,
  });
  await runner.attach();
};
const ask = async (text: string, staffId?: string) => {
  const before = vi.mocked(agentSend).mock.calls.length;
  runner.dispatch(staffId ? { t: "direct", staffId, text, at: Date.now() } : { t: "boss", text, at: Date.now() });
  await vi.waitFor(() => expect(vi.mocked(agentSend).mock.calls.length).toBe(before + 1));
  return { start: vi.mocked(agentStart).mock.lastCall![0], body: vi.mocked(agentSend).mock.lastCall![1] as string };
};
const finish = (staffId: string, id: string) => {
  runner.dispatch({ t: "agent", staffId, ev: { kind: "cli_session_id", cli_session_id: id }, at: Date.now() });
  runner.dispatch({ t: "agent", staffId, ev: { kind: "assistant_text", text: "できました" }, at: Date.now() });
  runner.dispatch({ t: "agent", staffId, ev: { kind: "result", subtype: "success" } as never, at: Date.now() });
};
const stop = async () => {
  runner.dispatch({ t: "stop", at: Date.now() });
  await vi.waitFor(() => expect(hasPendingStop(office.id)).toBe(false));
};
const sent = (times: number) => vi.waitFor(() => expect(vi.mocked(agentSend).mock.calls.length).toBe(times));
const forgot = () => run.log.filter((m) => /引き継げなかった|引き継いでいません/.test(m.text));

beforeEach(() => { localStorage.clear(); __resetStoreForTest(); });
afterEach(() => { codexWsl = undefined; runner?.dispose(); vi.clearAllMocks(); });

const providers: Provider[] = ["claude", "codex", "qwen", "opencode"];
it.each(providers.flatMap((p) => [[p, "足した", false], [p, "外した", false], [p, "足した", true], [p, "外した", true]] as const))(
  "%s：AI を%sだけなら、前から話していた AI は続きから始まり、新しい顔ぶれを次の依頼で受け取る（開き直し %s）", async (provider, change, reopen) => {
  office = make(provider);
  saveOffices([office]);
  run = loadRun(office);
  await launch();
  const lead = office.staff[0];
  const first = await ask("はじめ");
  expect(first.start.resumeCliSessionId).toBeNull();
  finish(lead.id, "before");

  const gone = agentAddress(office.staff[1]);
  office = change === "足した" ? added(office) : removed(office);
  run = reconcileRun(run, office);
  if (reopen) {
    // 変えた後に何も頼まないままアプリを閉じて開いても、顔ぶれの変化を忘れない
    runner.dispose();
    expect(saveRun(run)).toBe(true);
    saveOffices([office]);
    __resetStoreForTest();
    run = loadRun(office);
    await launch();
  }
  const next = await ask("さっきの続き");
  expect(next.start.resumeCliSessionId).toBe("before");
  expect(next.body).toContain("さっきの続き");
  // 対話式 Codex は再開時にも起動条件で渡す。利用者の本文には名簿を重ねない。
  const dialog = provider === "codex" && next.start.permissionMode === "ask";
  const rules = dialog ? next.start.systemPrompt : next.body;
  expect(rules).toContain("依頼できる AI と宛先ID");
  if (dialog) expect(next.body).not.toContain("依頼できる AI と宛先ID");
  if (change === "足した") expect(rules).toContain(agentAddress(office.staff[2]));
  else expect(rules).not.toContain(gone);
  expect(forgot()).toEqual([]);
  expect(run.staff[lead.id].sessionKey).toBe(agentSessionKey(office, lead));

  // 伝えるのは1回だけ。同じ顔ぶれのまま頼むときは、起動し直さず決まりも重ねない
  finish(lead.id, "before");
  const starts = vi.mocked(agentStart).mock.calls.length;
  expect((await ask("もう一つ")).body).not.toContain("依頼できる AI と宛先ID");
  expect(vi.mocked(agentStart).mock.calls.length).toBe(starts);
});

it.each([false, true])("別の AI に変えて保存し、何も頼まずに戻したら、前の続きから始まる（開き直し %s）", async (reopen) => {
  office = make("claude");
  saveOffices([office]);
  run = loadRun(office);
  await launch();
  const lead = office.staff[0];
  await ask("はじめ");
  finish(lead.id, "before");
  for (const provider of ["codex", "claude"] as const) {
    office = numberAgents({ ...office, staff: office.staff.map((s) => s.id === lead.id ? { ...s, provider } : s) });
    run = reconcileRun(run, office);
  }
  // 宛先は新しい番号になる。続きの相手には、次の依頼で伝える
  expect(agentAddress(office.staff[0])).not.toBe(agentAddress(lead));
  if (reopen) {
    runner.dispose();
    expect(saveRun(run)).toBe(true);
    saveOffices([office]);
    __resetStoreForTest();
    run = loadRun(office);
    await launch();
  }
  const next = await ask("さっきの続き");
  expect(next.start).toMatchObject({ provider: "claude", resumeCliSessionId: "before" });
  expect(next.body).toContain("依頼できる AI と宛先ID");
  expect(forgot()).toEqual([]);
  finish(lead.id, "before");
  // 間に別の AI へ頼んでいれば、戻しても続きとして扱わない
  office = numberAgents({ ...office, staff: office.staff.map((s) => s.id === lead.id ? { ...s, provider: "codex" as const } : s) });
  run = reconcileRun(run, office);
  expect((await ask("別の AI へ")).start.resumeCliSessionId).toBeNull();
  finish(lead.id, "codex-own");
  office = numberAgents({ ...office, staff: office.staff.map((s) => s.id === lead.id ? { ...s, provider: "claude" as const } : s) });
  run = reconcileRun(run, office);
  expect((await ask("戻した")).start).toMatchObject({ provider: "claude", resumeCliSessionId: null });
});

const use = (provider: Provider) => {
  office = numberAgents({ ...office, staff: office.staff.map((s, i) => i === 0 ? { ...s, provider } : s) });
  run = reconcileRun(run, office);
};

it.each(["起動", "送信", "止めた", "送信の後に未ログイン", "送信の後に止めた"] as const)("替えた先の AI から返事が無いまま終わったら（%s）、元の AI に戻すと前の続きから始まる", async (how) => {
  office = make("claude");
  run = loadRun(office);
  await launch();
  const lead = office.staff[0];
  await ask("はじめ");
  finish(lead.id, "before");
  const before = run.staff[lead.id];

  use("kimi");
  let release = () => {};
  // 起動が終わる前に、新しい AI の番号が先に届くことがある
  vi.mocked(agentStart).mockImplementationOnce(async () => {
    if (how === "送信の後に未ログイン") return;
    runner.dispatch({ t: "agent", staffId: lead.id, ev: { kind: "cli_session_id", cli_session_id: "kimi-own", on_this_pc: true }, at: Date.now() });
    expect(run.staff[lead.id].cliSessionId).toBe("kimi-own");
    if (how === "起動") throw new Error("spawn failed: program not found");
    if (how === "止めた") await new Promise<void>((done) => { release = done; });
  });
  if (how === "送信") vi.mocked(agentSend).mockRejectedValueOnce(new Error("session error: 送れません"));
  const starts = vi.mocked(agentStart).mock.calls.length;
  runner.dispatch({ t: "boss", text: "続きをお願い", at: Date.now() });
  await vi.waitFor(() => expect(vi.mocked(agentStart).mock.calls.length).toBe(starts + 1));
  expect(vi.mocked(agentStart).mock.lastCall![0]).toMatchObject({ provider: "kimi", resumeCliSessionId: null });
  if (how === "止めた") {
    runner.dispatch({ t: "stop", at: Date.now() });
    release();
    await vi.waitFor(() => expect(hasPendingStop(office.id)).toBe(false));
  } else if (how === "送信の後に止めた") {
    await sent(2);
    await stop();
  } else if (how === "送信の後に未ログイン") {
    await sent(2);
    runner.dispatch({ t: "agent", staffId: lead.id, ev: { kind: "error", message: 'kimi ACP error: { "data": "LOGIN_NEEDED" }' }, at: Date.now() });
    expect(run.staff[lead.id].status).toBe("idle");
    // 閉じて開き直しても、戻せる
    runner.dispose();
    expect(saveRun(run)).toBe(true);
    saveOffices([office]);
    __resetStoreForTest();
    run = loadRun(office);
    await launch();
  } else {
    await vi.waitFor(() => expect(run.staff[lead.id].status).toBe("idle"));
    // 失敗した時点で戻っているので、閉じて開き直しても続けられる
    expect(run.staff[lead.id]).toMatchObject({ cliSessionId: "before", sessionKey: before.sessionKey, started: false });
  }
  if (how === "送信") {
    // もう一度同じ AI に頼めば、前の AI の番号は渡さずに新しく始める
    expect((await ask("もう一度")).start).toMatchObject({ provider: "kimi", resumeCliSessionId: null });
    return;
  }
  use("claude");
  const next = await ask("さっきの続き");
  expect(next.start).toMatchObject({ provider: "claude", resumeCliSessionId: "before" });
  expect(next.start).not.toHaveProperty("resumeOnThisPc");
  expect(forgot()).toEqual([]);
});

it("替えた先の AI を返事の前に止めても、同じ AI に頼めばその会話を続け、返事が来る前なら元の AI にも戻せる", async () => {
  office = make("claude");
  run = loadRun(office);
  await launch();
  const lead = office.staff[0];
  await ask("はじめ");
  finish(lead.id, "before");
  use("kimi");
  await ask("長い依頼");
  runner.dispatch({ t: "agent", staffId: lead.id, ev: { kind: "cli_session_id", cli_session_id: "kimi-own" }, at: Date.now() });
  await stop();
  office = added(office);
  run = reconcileRun(run, office);
  // 「長い依頼」は Kimi の会話に残っている。短い言い直しだけを新しい会話に渡さない
  expect((await ask("やっぱり短めで")).start).toMatchObject({ provider: "kimi", resumeCliSessionId: "kimi-own" });
  await stop();
  use("claude");
  expect((await ask("さっきの続き")).start).toMatchObject({ provider: "claude", resumeCliSessionId: "before" });
  expect(forgot()).toEqual([]);
});

it("Codex を動かす場所を替えて返事の前に止めても、場所を戻せば前の会話の続きから始まる", async () => {
  office = make("codex");
  run = loadRun(office);
  await launch();
  const lead = office.staff[0];
  await ask("はじめ");
  finish(lead.id, "before");
  codexWsl = "Ubuntu";
  expect((await ask("WSL で")).start).toMatchObject({ wslDistro: "Ubuntu", resumeCliSessionId: null });
  runner.dispatch({ t: "agent", staffId: lead.id, ev: { kind: "cli_session_id", cli_session_id: "wsl-own" }, at: Date.now() });
  await stop();
  codexWsl = undefined;
  expect((await ask("さっきの続き")).start.resumeCliSessionId).toBe("before");
});

it.each([
  ["文", { kind: "assistant_text", text: "はい" }],
  ["道具", { kind: "tool_use", tool_use_id: "t", tool_name: "Read", tool_input: {} }],
  ["成功だけ", { kind: "result", subtype: "success" }],
  ["お知らせ", { kind: "notice", code: "OPENCODE_ONLINE" }],
  ["番号だけ", { kind: "cli_session_id", cli_session_id: "kimi-own" }],
  ["失敗", { kind: "result", subtype: "error" }],
] as const)("替えた先の AI から届いた物（%s）で、前の会話の控えを捨てるかを決める", (what, ev) => {
  const base = make("claude");
  const [lead] = base.staff;
  const empty = emptyRun(base);
  const talked = { ...empty, staff: { ...empty.staff, [lead.id]: { ...empty.staff[lead.id], status: "working" as const, cliSessionId: "before", sessionKey: "old" } } };
  const fresh = step(talked, base, { t: "starting_fresh", staffId: lead.id, sessionKey: agentSessionKey(base, lead), at: 1 }, "ja").run;
  const after = step(fresh, base, { t: "agent", staffId: lead.id, ev: ev as never, at: 2 }, "ja").run.staff[lead.id];
  expect(after.before?.cliSessionId).toBe(what === "お知らせ" || what === "番号だけ" || what === "失敗" ? "before" : undefined);
});

it("新しい会話の始まりの途中で巻き戻したら、前の会話の番号を戻さない", () => {
  const base = make("claude");
  const [lead] = base.staff;
  const key = agentSessionKey(base, lead);
  const empty = emptyRun(base);
  const talked = { ...empty, staff: { ...empty.staff, [lead.id]: { ...empty.staff[lead.id], cliSessionId: "before", sessionKey: "old" } } };
  const fresh = step(talked, base, { t: "starting_fresh", staffId: lead.id, sessionKey: key, at: 1 }, "ja").run;
  expect(fresh.staff[lead.id]).toMatchObject({ cliSessionId: null, sessionKey: key });
  const undo = (from: OfficeRun) => step(from, base, { t: "fresh_undo", staffId: lead.id }, "ja").run.staff[lead.id];
  expect(undo(fresh)).toMatchObject({ cliSessionId: "before", sessionKey: "old", before: undefined });
  const rewound = { ...fresh, staff: { ...fresh.staff, [lead.id]: { ...fresh.staff[lead.id], sessionKey: undefined } } };
  expect(undo(rewound)).toMatchObject({ cliSessionId: null, sessionKey: undefined, before: undefined });
});

const NEW_TALK = "は新しい会話として始めます。前のやりとりは伝わっていません";
const talkedWith = (office: Office, patch: object = {}) => {
  const empty = emptyRun(office);
  const [lead] = office.staff;
  return { ...empty, staff: { ...empty.staff, [lead.id]: { ...empty.staff[lead.id], cliSessionId: "before", sessionKey: agentSessionKey(office, lead), ...patch } } } as OfficeRun;
};

it("場所を WSL に替えて返事が無いまま開き直しても、この PC の会話に戻る", () => {
  const base = make("codex");
  const id = base.staff[0].id;
  const key = agentSessionKey(base, base.staff[0]);
  const moved = step(talkedWith(base), base, { t: "starting_fresh", staffId: id, sessionKey: key, place: "Ubuntu", at: 1 }, "ja").run;
  expect(moved.staff[id].cliPlace).toBe("Ubuntu");
  const opened = JSON.parse(JSON.stringify(moved)) as OfficeRun;
  const back = step(opened, base, { t: "fresh_undo", staffId: id }, "ja").run.staff[id];
  expect(back).toMatchObject({ cliSessionId: "before", sessionKey: key });
  expect(back.cliPlace).toBeUndefined();
});

it("別の AI に替えたときは、前のやりとりが伝わっていないことを会話に残す。返事が無いままなら1回だけ", () => {
  const claude = make("claude");
  const codex = numberAgents({ ...claude, staff: claude.staff.map((s) => ({ ...s, provider: "codex" as const })) });
  const [lead] = codex.staff;
  const start = (from: OfficeRun, at: number) => step(from, codex, { t: "starting_fresh", staffId: lead.id, sessionKey: agentSessionKey(codex, lead), at }, "ja").run;
  const lines = (from: OfficeRun) => from.log.filter((m) => m.text.includes(NEW_TALK)).length;
  let now = start(talkedWith(claude), 1);
  expect(lines(now)).toBe(1);
  expect(now.log.at(-1)).toMatchObject({ kind: "system", text: expect.stringContaining("Codex") });
  for (const at of [2, 3]) {
    now = step(now, codex, { t: "start_failed", staffId: lead.id, message: "つながらない", at }, "ja").run;
    expect(now.staff[lead.id].cliSessionId).toBe("before");
    now = start(now, at);
  }
  expect(lines(now)).toBe(1);
  // 返事をもらった後に、また替えたときは伝える
  const replied = { ...now, log: [...now.log, { id: "r", kind: "lead" as const, staffId: lead.id, text: "はい", at: 4 }], staff: talkedWith(claude).staff };
  expect(lines(start(replied, 5))).toBe(2);
  // 初めて話すときは出さない
  expect(lines(start(emptyRun(codex), 1))).toBe(0);
});

it("番号が届いた後の起動の失敗では、渡した依頼が残る新しい会話を捨てない", () => {
  const base = make("claude");
  const [lead] = base.staff;
  const key = agentSessionKey(base, lead);
  let now = step(talkedWith(base, { sessionKey: "other" }), base, { t: "starting_fresh", staffId: lead.id, sessionKey: key, at: 1 }, "ja").run;
  now = step(now, base, { t: "agent", staffId: lead.id, ev: { kind: "cli_session_id", cli_session_id: "new" }, at: 2 }, "ja").run;
  now = step(now, base, { t: "start_failed", staffId: lead.id, message: "つながらない", at: 3 }, "ja").run;
  expect(now.staff[lead.id]).toMatchObject({ cliSessionId: "new", sessionKey: key, before: { cliSessionId: "before" } });
});

it("フォルダを選び直しても、元のフォルダに戻せば前の会話の続きから始まる。別のフォルダでは伝わっていないと伝える", async () => {
  office = make("claude");
  saveOffices([office]);
  run = loadRun(office);
  await launch();
  const [lead] = office.staff;
  await ask("覚えて");
  finish(lead.id, "here");
  const home = office;
  run = relocatedRun(run, true);
  office = { ...home, workspace: "D:/other" };
  const away = run;
  run = relocatedRun(run, true);
  office = home;
  expect((await ask("さっきの続き")).start.resumeCliSessionId).toBe("here");
  expect(run.log.filter((m) => m.text.includes(NEW_TALK))).toEqual([]);
  finish(lead.id, "here");
  run = away;
  office = { ...home, workspace: "D:/other" };
  expect((await ask("別の所で")).start.resumeCliSessionId).toBeNull();
  expect(run.log.filter((m) => m.text.includes(NEW_TALK))).toHaveLength(1);
});

it("別の作業場所やブランチへ移ったら続きから始めず、次に頼むときにそう伝える", () => {
  const base = make("claude");
  const [lead] = base.staff;
  const moved = relocatedRun(talkedWith(base));
  expect(moved.staff[lead.id]).toMatchObject({ cliSessionId: null, forgot: true });
  const next = step(moved, base, { t: "starting_fresh", staffId: lead.id, sessionKey: agentSessionKey(base, lead), at: 1 }, "ja").run;
  expect(next.log.filter((m) => m.text.includes(NEW_TALK))).toHaveLength(1);
  expect(next.staff[lead.id].forgot).toBeUndefined();
  expect(relocatedRun(emptyRun(base)).staff[lead.id].forgot).toBeUndefined();
});

it("直接頼んだ担当も、ほかの AI が増えただけなら続きから始まる", async () => {
  office = make("claude");
  saveOffices([office]);
  run = loadRun(office);
  await launch();
  const member = office.staff[1];
  await ask("調べて", member.id);
  finish(member.id, "mine");
  await sent(2);
  await vi.waitFor(() => expect(run.staff[office.staff[0].id].status).toBe("working"));
  finish(office.staff[0].id, "lead");
  office = added(office);
  run = reconcileRun(run, office);
  expect((await ask("続き", member.id)).start).toMatchObject({ resumeCliSessionId: "mine" });
  expect(forgot()).toEqual([]);
});

it("AI の種類や作業フォルダを替えたとき・前の版の印は、続きとして扱わない", () => {
  const base = make("claude");
  const [lead, member] = base.staff;
  const key = agentSessionKey(base, lead);
  for (const same of [base, added(base), removed(base)]) expect(sameSession(key, agentSessionKey(same, same.staff[0]))).toBe(true);
  const other = numberAgents({ ...base, staff: [{ ...lead, provider: "codex" }, member] });
  for (const bad of [agentSessionKey(other, other.staff[0]), agentSessionKey({ ...base, workspace: "D:/other" }, lead), agentSessionKey(base, member),
    "claude|D:/work", "", undefined, "[]", "null", JSON.stringify(["agents-v0", ...JSON.parse(key).slice(1)])]) {
    expect(sameSession(bad, key), String(bad)).toBe(false);
  }
});

it("顔ぶれを変えた後に作業中のまま閉じても「覚えています」と伝え、番号を捨てない。取り込んだ会話の案内も変えない", () => {
  const before = make("claude");
  const [lead] = before.staff;
  const after = added(before);
  const empty = emptyRun(after);
  const kept = { ...empty, busy: true, importedChat: { session: "before" } as OfficeRun["importedChat"],
    staff: { ...empty.staff, [lead.id]: { ...empty.staff[lead.id], cliSessionId: "before", sessionKey: agentSessionKey(before, lead) } } };
  expect(continuesImport(after, kept, after.staff[0])).toBe(true);
  const opened = reconcileRun(kept, after, { afterRestart: true, locale: "ja" });
  expect(opened.log.at(-1)!.text).toContain("これまでの話は覚えています");
  expect(opened.staff[lead.id].cliSessionId).toBe("before");
  // 動かす場所も同時に変わって続けられないときは、その理由を伝える
  const moved = step(opened, after, { t: "starting_fresh", staffId: lead.id, sessionKey: agentSessionKey(after, lead), place: "Ubuntu", at: 9 }, "ja").run;
  expect(moved.log).toHaveLength(opened.log.length + 1);
  expect(moved.log.at(-1)!.text).toContain("WSL（Ubuntu）");
});
