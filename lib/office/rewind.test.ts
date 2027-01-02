import { agentStamp } from "./agents";
import { beforeEach, expect, it, vi } from "vitest";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { canDirect, canTakeInstruction, emptyRun, step } from "./engine";
import { canRewind, filePoint, freshSession, matchingPoint, matchesReview, rewindError, rewindNeighbors, rewindRun, rewindTarget, type FileReview } from "./rewind";
import { __resetStoreForTest, loadRun, maskSavedSecrets, openRoutineRun, PROJECT_RUN, repairRun, saveOffices, saveRun } from "./store";
import type { OfficeRun } from "./types";

beforeEach(() => {
  vi.restoreAllMocks();
  __resetStoreForTest();
  localStorage.clear();
});

function setup() {
  const office = { ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "試験", workspace: "D:/temp", now: 1 }),
    folderVisit: "first" };
  const run = emptyRun(office);
  const lead = office.staff[0].id;
  const child = office.staff[1].id;
  run.staff[lead].cliSessionId = "old-lead";
  run.staff[child].cliSessionId = "old-child";
  run.staff[child].placement = { mode: "pinned" };
  run.autoAnswers = 3;
  run.autoApprovals = 2;
  run.history = [{ at: Date.now(), input: 1300, output: 15, usd: null }];
  run.usage = { ...run.usage, inputTokens: 1300, tokenBudget: 5000 };
  run.limits = [{ window: "five_hour", utilization: 1, at: Date.now(), resetsAt: Date.now() + 360000 }];
  const point = filePoint(office, "a".repeat(40));
  run.log = [
    { id: "1", at: 10, kind: "lead", agent: agentStamp(office, office.staff[0]), staffId: lead, text: "前の報告" },
    { id: "2", at: 20, kind: "boss", staffId: null, instruction: true, text: "ここから", filePoint: point },
    { id: "3", at: 30, kind: "lead", agent: agentStamp(office, office.staff[0]), staffId: lead, text: "次の報告" },
  ];
  run.threads = { [child]: [
    { id: "4", at: 11, agent: agentStamp(office, office.staff[1]), role: "direct", text: "前の依頼" },
    { id: "5", at: 20, agent: agentStamp(office, office.staff[1]), role: "out", text: "次の依頼" },
  ] };
  run.notices = [{ id: "6", at: 26, staffId: lead, text: "次の通知" }];
  run.inbox = [{ id: "7", at: 12, text: "相談", reply: "次の返事", replyAt: 35 }];
  const review: FileReview = { workspace: point.workspace, threadId: office.id, oid: point.oid, head: "b".repeat(40),
    reference: "refs/unicrew/checkpoints/example", targetTree: "c".repeat(40), currentTree: "d".repeat(40),
    restore: ["before.md"], remove: ["after.md"], original: { "after.md": "e".repeat(40) } };
  return { office, run, point, review, child };
}

it("新しい接続にしても表示用の会話、整理、利用実績、控えを引き継ぐ", () => {
  const { office, run, child } = setup();
  const copy = rewindRun(office, run, "2", 40, "ja").rewind;
  const withCopy = { ...run, rewind: copy };
  const next = freshSession(office, withCopy);
  expect(next.log).toEqual(run.log);
  expect(next.rewind).toEqual(copy);
  expect(next.threads).toEqual(run.threads);
  expect(next.usage).toEqual(run.usage);
  expect(next.history).toEqual(run.history);
  expect(next.limits).toEqual(run.limits);
  expect(next.staff[child].placement).toEqual({ mode: "pinned" });
  expect(Object.values(next.staff).every((s) => !s.started && !s.sessionKey && !s.cliSessionId)).toBe(true);
  expect(run.staff[child].cliSessionId).toBe("old-child");
  expect(() => freshSession(office, { ...run, pending: ["送信待ち"] })).toThrow("CHECKPOINT_BUSY");
  run.staff[child].started = true;
  expect(() => freshSession(office, run)).toThrow("CHECKPOINT_BUSY");
});

it("戻した先で見えなくなった道具の画面も、会話を消すときに消せるように番号を残す", () => {
  const { office, run } = setup();
  const screens = [{ id: "a".repeat(32) }];
  expect(rewindRun(office, { ...run, screens }, "2", 40, "ja").screens).toEqual(screens);
});

it("手前の行までを残し、同じ時刻以降の子の報告や返事、全員の接続を外す。利用実績や整理は残す", () => {
  const { office, run, child } = setup();
  const before = JSON.stringify(run);
  const next = rewindRun(office, run, "2", 40, "ja");
  expect(next.log.map((m) => m.id)).toEqual(["1", "rewind.40"]);
  expect(next.log.at(-1)?.rewindDraft).toBe("ここから");
  expect(next.threads?.[child]).toEqual([run.threads![child][0]]);
  expect(next.inbox[0]).toMatchObject({ reply: null, replyAt: null });
  expect(next.notices).toEqual([]);
  expect(next.staff[child].placement).toEqual({ mode: "pinned" });
  expect(JSON.stringify(next)).not.toMatch(/old-lead|old-child/);
  expect(next).toMatchObject({ history: run.history, usage: run.usage, limits: run.limits, autoAnswers: 3, autoApprovals: 2 });
  expect(next.rewind?.files).toBe("unchanged");
  expect(JSON.stringify(run)).toBe(before);
});

it("保存して開き直し、何度入れ替えても控えを増やさず、消えた発言も重複もない", () => {
  const { office, run, review } = setup();
  saveOffices([office]);
  loadRun(office);
  const next = rewindRun(office, run, "2", 40, "ja", review);
  expect(next.rewind?.files).toBe("pending");
  expect(saveRun(next)).toBe(true);
  const reopened = loadRun(office);
  expect(reopened.rewind?.files).toBe("pending");
  expect(canRewind(office, reopened)).toBe(false);
  const original = rewindRun(office, { ...reopened, rewind: { ...reopened.rewind!, files: "checked" } }, null, 50, "ja");
  expect(original.log).toEqual(run.log);
  expect(original.inbox).toEqual(run.inbox);
  expect(original.rewind?.files).toBe("checked");
  expect(original.rewind?.before).not.toHaveProperty("rewind");
  const again = rewindRun(office, original, null, 60, "ja");
  expect(again.log).toEqual(next.log);
  expect(again.rewind?.before.log).toEqual(run.log);
  expect(repairRun({ ...again, rewind: { ...again.rewind, before: { log: 12 } } }, office)?.rewind).toBeUndefined();
});

it("作業場所の変更、同じフォルダへの再訪、別の会話、壊れた記録や古い比較結果を拒む", () => {
  const { office, run, review, point } = setup();
  const target = rewindTarget(run, "2");
  expect(matchingPoint(office, target)).toEqual(point);
  for (const changed of [{ workspace: "D:/else" }, { folderVisit: "later" }, { workspace: null }]) {
    expect(matchingPoint({ ...office, ...changed }, target)).toBeNull();
  }
  expect(matchingPoint(office, { ...target, filePoint: { ...point, branch: "old" } })).toBeNull();
  expect(() => filePoint(office, "short")).toThrow("CHECKPOINT_MISSING");
  expect(matchesReview(review, office, target)).toBe(true);
  for (const change of [{ oid: "9".repeat(40) }, { head: "1" }, { threadId: "other" }, { restore: Array(201).fill("a") }]) {
    expect(() => rewindRun(office, run, "2", 80, "ja", { ...review, ...change })).toThrow("CHECKPOINT_CHANGED");
  }
  expect(() => rewindRun(office, run, null, 80, "ja", review)).toThrow("CHECKPOINT_CHANGED");
});

it("旧版の行、予約、送信待ち、二重の番号、見えない文字は送り直せる行として扱わない", () => {
  const { office, run, point } = setup();
  expect(() => rewindTarget(run, "1")).toThrow("CHECKPOINT_CHANGED");
  for (const change of [{ instruction: undefined }, { instruction: false }, { text: "テ\u200bスト" }, { steering: "sent" as const }]) {
    expect(() => rewindTarget({ ...run, log: [{ ...run.log[1], ...change }] }, "2")).toThrow("CHECKPOINT_CHANGED");
  }
  expect(() => rewindTarget({ ...run, log: [...run.log, run.log[1]] }, "2")).toThrow("CHECKPOINT_CHANGED");
  const first = step(run, office, { t: "boss", text: "依頼", at: 60, filePoint: point });
  expect(first.run.log.at(-1)?.filePoint).toBe(point);
  const second = step(first.run, office, { t: "boss", text: "後で", at: 61, filePoint: point });
  expect(second.run.log.find((m) => m.text === "後で")?.filePoint).toBeUndefined();
  const routine = step(run, office, { t: "boss", text: "定期", at: 62, filePoint: point,
    routine: { id: "abc", label: "自動", manual: false } });
  expect(routine.run.log.at(-1)?.filePoint).toBeUndefined();
});

it("別窓と処理中の会話を除く。保存先が変わったときは再確認する", () => {
  const { office, run } = setup();
  const other = { ...office, workspace: "D:/next", id: "another" };
  expect(rewindNeighbors(office, run, [office, other], [office.id])).toEqual(["D:/next"]);
  for (const opened of [undefined, [], [office.id, office.id], [office.id, "unknown"]]) {
    expect(() => rewindNeighbors(office, run, [office], opened)).toThrow("CHECKPOINT_BUSY");
  }
  expect(() => rewindNeighbors(office, run, [{ ...office, name: "新版" }], [office.id])).toThrow("CHECKPOINT_BUSY");
  expect(canRewind(office, { ...run, busy: true })).toBe(false);
  expect(canRewind(office, { ...run, pending: ["次の指示"] })).toBe(false);
  expect(canRewind(office, { ...run, log: [{ ...run.log[0], kind: "question" }] })).toBe(false);
  expect(rewindError(new Error("CHECKPOINT_UNCERTAIN"))).toBe("rewind.uncertain");
  expect(rewindError("CHECKPOINT_HEAD")).toBe("rewind.head");
  expect(rewindError(new Error("ACTION_BUSY"))).toBe("rewind.busy");
});

it("ファイルの状態が未確認の間は裏の予定、取りまとめと担当への指示を止める。確認後だけ受け付ける", () => {
  const { office, run, child } = setup();
  const isolated = { ...office, worktree: { root: "D:/temp", source: "D:/main", branch: "topic" } };
  saveOffices([isolated]);
  loadRun(isolated);
  const next = rewindRun(isolated, run, "2", 41, "ja");
  for (const files of ["pending", "unknown", "checked"] as const) {
    const state = { ...next, rewind: { ...next.rewind!, files } };
    expect(saveRun(state)).toBe(true);
    const loaded = loadRun(isolated);
    expect(loaded.rewind?.files).toBe(files);
    expect(!!openRoutineRun(isolated, "ja")).toBe(files === "checked");
    expect(canTakeInstruction(loaded, isolated)).toBe(files === "checked");
    expect(canDirect(loaded, isolated, child)).toBe(files === "checked");
    const inquiry = step(loaded, isolated, { t: "inquiry", at: 100, text: "相談" });
    expect(inquiry.effects.some((effect) => effect.t === "send")).toBe(files === "checked");
    if (files !== "checked") expect(inquiry.run).toBe(loaded);
  }
});

it("取り込んだ会話でやり直しても、過去の発言が残る。保存して開き直しても、入れ替えて戻しても同じ", () => {
  const { office, run } = setup();
  const importedChat = { key: "f".repeat(64), messages: [{ role: "user" as const, text: "前のアプリでの相談" }] };
  expect(saveOffices([office])).toBe(true);
  loadRun(office);
  const back = rewindRun(office, { ...run, importedChat }, "2", 40, "ja");
  expect(back.importedChat).toEqual(importedChat);
  expect(saveRun(back)).toBe(true);
  __resetStoreForTest();
  const opened = loadRun(office);
  expect(opened.importedChat).toEqual(importedChat);
  const swapped = rewindRun(office, opened, null, 50, "ja");
  expect(swapped.log.some((l) => l.text === "次の報告")).toBe(true);
  expect(swapped.importedChat).toEqual(importedChat);
});

it("やり直しで消す欄は、ここに並べた物だけ", () => {
  const { office, run } = setup();
  // 欄を足したら、残すか消すかをここで決める（書き忘れると型の検査で止まる）。
  const full: Required<OfficeRun> = { ...run, checkingRecipient: true,
    pausedRequests: [{text:"まだ送らない文",target:"a".repeat(64),at:20}], pendingTarget: undefined as never,
    waitingFiles: {id:crypto.randomUUID(),text:"資料を付け直す",count:1,before:0,state:"reselect"},
    // やり直した先の会話へ元の目標文や自動継続の状態を持ち込まない。
    localGoal: {objective:"前の目標",target:"a".repeat(64),status:"paused",checks:1,activeMs:500,budget:10000,
      inputTokens:100,outputTokens:10,unsplitTokens:0},
    continuation: {target:"b".repeat(64),config:"c".repeat(64)},
    interruption: { workers:1, awaiting:0, approvals:0, held:0 },
    importedChat: { key: "f".repeat(64), messages: [] }, screens: [{ id: "a".repeat(32) }], autoAnswers: 3, autoApprovals: 2,
    rewind: rewindRun(office, run, "2", 40, "ja").rewind!, pending: [], routineResults: [], autoLog: [],
    history: run.history!, limits: run.limits!, threads: run.threads!,
    // 戻す前の返事で送っていなかった依頼の知らせは、戻した先には持ち込まない
    unsentNote: "送っていない依頼", unsentAsked: true,
    // 返事待ちの間に受けた別の仕事の記録は戻した先に持ち込まない（設定の写しも、次の指示でまた付く）
    jobs: [{ id: "job-1", staff: [], at: 30, title: "前の仕事" }], jobId: "job-2", jobAt: 31, busyNote: "渡していない依頼", parallel: true,
    jobRev: 1, ctx: 2, leadTurn: { id: "lt-1", rev: 1, ctx: 2, results: [], at: 32 }, turnPlan: { choices: ["job-1"] }, stopping: ["x"], pendingTriage: true, holdDelivery: true, heldDispatch: [{ staff: "x", job: "job-1", at: 1 }], jobNote: "取り消した", questionJob: "job-2", questionNote: "付け替えた", questionId: "q-1", autoAnswering: "q-1",
    deferredAsks: [{ job: "job-2", staff: ["x"], kind: "question", text: "報告を待つ間に書いた質問", at: 33 }],
    // 戻す前の確認・質問は、戻した先の会話の仕事ではないので持ち込まない
    asks: [{ id: "a-1", kind: "question", route: "job", job: "job-2", rev: 1, staffId: "x", text: "戻す前の質問", state: "shown", at: 34 }], askPause: true,
    // 順番待ちから取り消した数は、戻す前の発言の並びに合わせた数なので持ち込まない
    withdrawn: 1,
    // 戻す前の番が扱っていた相談の記録は持ち込まない（戻した先の返事を、その相談に付けない）
    inquiries: [{ id: "q-1", turns: ["lt-1"], last: true }],
    // 確認待ち・利用枠待ち・送信待ち・別のPCへの移動中や移動後は、やり直しを押せない
    reviewRoster: undefined as never, limitWait: undefined as never, deviceMove: undefined as never };
  const next = rewindRun(office, full, "2", 45, "ja");
  const gone = (Object.keys(full) as (keyof OfficeRun)[]).filter((key) => next[key] === undefined);
  expect(gone.sort()).toEqual(["askPause", "asks", "autoAnswering", "busyNote", "checkingRecipient", "continuation", "ctx", "deferredAsks", "deviceMove", "heldDispatch", "holdDelivery", "inquiries", "interruption", "jobAt", "jobId", "jobNote", "jobRev", "jobs", "leadTurn", "limitWait", "localGoal", "parallel", "pending", "pendingTarget", "pendingTriage", "questionId", "questionJob", "questionNote", "reviewRoster", "stopping", "turnPlan", "unsentAsked", "unsentNote", "withdrawn"]);
  expect(next.pausedRequests).toEqual(full.pausedRequests);
  expect(next.waitingFiles).toEqual(full.waitingFiles);
  expect(()=>rewindRun(office,{...run,deviceMove:{state:"received",at:44,receipt:crypto.randomUUID(),peer:"PC"}},"2",46,"ja")).toThrow("CHECKPOINT_BUSY");
});

it("0.10.2 までが鍵ごと残した控えも、起動時に伏せたあとで元に戻せる。会話の発言は変わらない（値は作り物）", () => {
  const SECRET = "SYNTHETIC_TEST_VALUE_0001";
  const { office, run } = setup();
  const lead = office.staff[0].id;
  const said = `この鍵で Bearer ${SECRET}`;
  const before: OfficeRun = {
    ...run,
    log: run.log.map((m) => m.id === "1" ? { ...m, text: said } : m),
    notices: [...run.notices, { id: "8", at: 25, staffId: lead, text: `リード の操作を自動で許可しました：curl -H "Authorization: Bearer ${SECRET}"` }],
    autoLog: [{ id: "g1", at: 25, staffId: lead, text: `Bash: curl -H "Authorization: Bearer ${SECRET}"` }],
  };
  saveOffices([office]);
  loadRun(office);
  const rewound = rewindRun(office, before, "2", 40, "ja");
  // 0.10.2 の保存をそのまま置く（伏せる前の形）
  localStorage.setItem(PROJECT_RUN + office.id, JSON.stringify(rewound));
  expect(maskSavedSecrets()).toBe(1);
  // 保存そのもの（巻き戻しの控えの中も）から鍵が消えている。発言だけはそのまま
  const disk = JSON.parse(localStorage.getItem(PROJECT_RUN + office.id)!);
  expect(JSON.stringify({ ...disk.rewind.before, log: [] })).not.toContain(SECRET);
  expect(JSON.stringify(disk.rewind.before.log)).toContain(SECRET);
  __resetStoreForTest();
  const reopened = loadRun(office);
  expect(reopened.rewind?.before.notices.map((n) => n.id)).toEqual(["6", "8"]);
  const back = rewindRun(office, reopened, null, 50, "ja");
  expect(back.log).toEqual(before.log);
  expect(back.log[0].text).toBe(said);
  expect(back.notices.map((n) => n.id)).toEqual(["6", "8"]);
  expect(JSON.stringify({ ...back, log: [], rewind: undefined })).not.toContain(SECRET);
});
