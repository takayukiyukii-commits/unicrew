import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { PROJECT_JOBS, projectJobs } from "../project-jobs";
import { saveRoutines, STORAGE_KEY_V2 } from "../routines";
import { targetOf } from "../routine-target";
import { beginWorkflow, WORKFLOWS_KEY } from "../workflow";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { emptyRun } from "./engine";
import { groupProjects } from "./projects";
import { projectProposal, prepareProjectChange } from "./project-tools";
import { idleProject, removableProject, workflowHolds } from "./project-registration";
import { __resetStoreForTest, allProjectsClosed, changeRegistration, closedProjects, loadOffices, loadRun,
  PROJECTS_KEY, savedConversation, saveOffices, saveRun } from "./store";

const first = buildOffice({ name: "記録", workspace: "D:/sample", template: OFFICE_TEMPLATES[0] });
const second = { ...first, id: "two", name: "もう一つ", workspace: "d:/SAMPLE/", importedKey: "a".repeat(64) };
const other = { ...first, id: "other", workspace: "D:/sample2" };
const runKey = "unicrew.projects.run.v1.two";
function setup() {
  const list = loadOffices();
  const source = list[0];
  const group = groupProjects(list)[0];
  const offer = projectProposal(source, group.conversations, { action: "close" })!;
  const current = loadRun(source);
  return { list, source, group, offer, current };
}
beforeEach(() => {
  __resetStoreForTest();
  localStorage.clear();
  expect(saveOffices([first, second, other])).toBe(true);
});
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); __resetStoreForTest(); });

it("登録解除は現在のプロジェクトだけ。AIから宛先、別名や一括削除を受け付けない", () => {
  const { list, source, group, offer } = setup();
  expect(offer.action).toBe("close");
  for (const extra of [{ title: "別" }, { path: "D:/sample2" }, { force: true }, { id: other.id }])
    expect(projectProposal(source, group.conversations, { action: "close", ...extra })).toBeNull();
  expect(prepareProjectChange(offer, source, list, null, 1)).toBeNull();
  expect(loadOffices()).toEqual(list);
});

it("会話をまとめて外し、別の保存・再起動を挟んでも本文と番号、割り当てを復元する", () => {
  const { list, group, offer, current } = setup();
  current.log.push({ id: "msg", kind: "boss", at: 3, staffId: null, text: "そのまま残す" });
  expect(saveRun(current)).toBe(true);
  localStorage.setItem(runKey, JSON.stringify(emptyRun(second)));
  const original = list.map(savedConversation);
  expect(removableProject(offer, list, current, [first.id, other.id])).toEqual(group);
  const left = changeRegistration(list, group, false)!;
  expect(left).toEqual([list[2]]);
  expect(saveOffices(list)).toBe(false);
  expect(saveOffices([...left, { ...second, id: "duplicate" }])).toBe(false);
  expect(saveOffices(left)).toBe(true);
  __resetStoreForTest();
  expect(loadOffices()).toEqual(left);
  const closed = closedProjects()![0];
  expect(closed.conversations).toEqual(group.conversations);
  expect(changeRegistration(left, { ...closed, workspace: "D:/other" }, true)).toBeNull();
  expect(changeRegistration(left, closed, true)).toEqual([...left, ...group.conversations]);
  expect(closedProjects()).toEqual([]);
  expect(list.map(savedConversation)).toEqual(original);
  expect(loadRun(first).log[0].text).toBe("そのまま残す");
});

it("開いていない会話のプロジェクトも、止まっているときだけまとめて変えられる", () => {
  const { list, group, current } = setup();
  const target = groupProjects(list).find((g) => g.conversations[0].id === other.id)!;
  expect(idleProject(target.id, list, current, [first.id])).toEqual(target);
  expect(idleProject(group.id, list, current, [first.id])).toEqual(group);
  expect(idleProject("folder:none", list, current, [first.id])).toBeNull();
  expect(idleProject(target.id, list, current, undefined)).toBeNull();
  expect(idleProject(target.id, list, current, [first.id, other.id])).toBeNull();
  expect(idleProject(target.id, list, { ...current, busy: true }, [first.id])).toBeNull();
  const pair = { root: "D:/trees/x", workspace: "D:/trees/x", source: "D:/sample2", branch: "x" };
  const parked = list.map((o) => o.id === other.id ? { ...o, parkedWorktree: pair } : o);
  expect(idleProject(target.id, parked, current, [first.id])).toBeNull();
  expect(idleProject(target.id, parked, current, [first.id], true)).not.toBeNull();
  localStorage.setItem("unicrew.projects.run.v1.other", JSON.stringify({ ...emptyRun(other), busy: true }));
  expect(idleProject(target.id, list, current, [first.id])).toBeNull();
  localStorage.removeItem("unicrew.projects.run.v1.other");
  localStorage.setItem(STORAGE_KEY_V2, JSON.stringify([{ enabled: true, target: { id: other.id } }]));
  expect(idleProject(target.id, list, current, [first.id])).toBeNull();
});

it("最後の登録を外した後も旧記録を復活させず、元のプロジェクトを戻せる", () => {
  localStorage.setItem("unicrew.offices.v1", JSON.stringify([other]));
  expect(saveOffices([first])).toBe(true);
  const { list, group } = setup();
  expect(changeRegistration(list, group, false)).toEqual([]);
  const raw = localStorage.getItem(PROJECTS_KEY)!;
  expect(allProjectsClosed(raw)).toBe(true);
  expect(loadOffices()).toEqual([]);
  expect(saveOffices([])).toBe(true);
  expect(changeRegistration([], closedProjects()![0], true)).toEqual(list);
  expect(allProjectsClosed(localStorage.getItem(PROJECTS_KEY)!)).toBe(false);
});

it("別窓、作業中、承認待ち、未送信の仕事、登録内容の変更があれば止める", () => {
  const { list, offer, current } = setup();
  for (const ids of [undefined, [], [first.id, first.id], [first.id, second.id]])
    expect(removableProject(offer, list, current, ids)).toBeNull();
  const check = () => removableProject(offer, list, current, [first.id]);
  expect(removableProject(offer, list.slice(0, 1), current, [first.id])).toBeNull();
  expect(removableProject(offer, list, { ...current, busy: true }, [first.id])).toBeNull();
  for (const patch of [{ busy: true }, { permissions: [{}] }, { reports: [{}] }, { pending: ["x"] },
    { log: [{ kind: "question", text: "質問" }] }, { staff: { child: { status: "working" } } }]) {
    localStorage.setItem(runKey, JSON.stringify({ ...emptyRun(second), ...patch }));
    expect(check()).toBeNull();
  }
  localStorage.setItem(runKey, "{");
  expect(check()).toBeNull();
  localStorage.removeItem(runKey);
  expect(check()).not.toBeNull();
  localStorage.setItem("unicrew.projects.run.v1." + first.id, JSON.stringify(current));
  expect(check()).toBeNull();
});

it("別に保管した一度だけの予定も、動く間は宛先のプロジェクトを外せない", () => {
  const { list, offer, current } = setup();
  const check = () => removableProject(offer, list, current, [first.id]);
  const item = { id:"once", target:targetOf(first)!, label:"試験", prompt:"試験", createdAt:1, enabled:true,
    schedule:{ type:"once" as const, date:"2027-01-20", hour:11, minute:0 } };
  expect(saveRoutines([item])).toBe(true);
  expect(check()).toBeNull();
  expect(saveRoutines([{ ...item, enabled:false }])).toBe(true);
  expect(check()).not.toBeNull();
});

it("予約の対象が同じか不明なら外さない。停止済みや別のプロジェクトの予定は維持", () => {
  const { list, offer, current } = setup();
  const check = () => removableProject(offer, list, current, [first.id]);
  for (const row of [{ enabled: true }, { enabled: true, target: { id: second.id } }, {}]) {
    localStorage.setItem(STORAGE_KEY_V2, JSON.stringify([row]));
    expect(check()).toBeNull();
  }
  const raw = JSON.stringify([{ enabled: true, target: { id: other.id } }, { enabled: false, target: { id: first.id } }]);
  localStorage.setItem(STORAGE_KEY_V2, raw);
  expect(check()).not.toBeNull();
  expect(localStorage.getItem(STORAGE_KEY_V2)).toBe(raw);
});

it("AI が止まっていても、作業場所のコマンドが動いている間は外さない。終わったら外せる", () => {
  const { list, offer, current } = setup();
  const check = () => removableProject(offer, list, current, [first.id]);
  const job = (id: string, phase: "running" | "succeeded") => localStorage.setItem(PROJECT_JOBS, JSON.stringify([{
    target: { id, name: id, workspace: "D:/sample", root: null, branch: null },
    record: { jobId: "cccccccc-cccc-cccc-cccc-cccccccccccc", scriptId: "list", revision: "b".repeat(64),
      startedAt: 1, phase, exitCode: phase === "succeeded" ? 0 : null },
  }]));
  job(second.id, "running");
  expect(projectJobs()).toHaveLength(1);
  expect(check()).toBeNull();
  job(second.id, "succeeded");
  expect(check()).not.toBeNull();
  job(other.id, "running");
  expect(check()).not.toBeNull();
});

it("終わっていない手順が会話を宛先にしていれば外さない。終わった手順と別のプロジェクトの手順は維持", () => {
  const { list, offer, current } = setup();
  const check = () => removableProject(offer, list, current, [first.id]);
  const spec = { version: 1 as const, title: "整理", steps: [{ kind: "task" as const, text: "案を出す" }] };
  const to = (id: string) => ({ id, name: id, workspace: "D:/sample", root: null, branch: null });
  const open = beginWorkflow([], spec, to(second.id), "w1", 1)[0];
  localStorage.setItem(WORKFLOWS_KEY, JSON.stringify([open]));
  expect(check()).toBeNull();
  expect(workflowHolds(offer.members)).toBe(true);
  localStorage.setItem(WORKFLOWS_KEY, "{broken");
  expect(check()).toBeNull();
  expect(workflowHolds(offer.members)).toBe(false);
  const raw = JSON.stringify([{ ...open, stopped: true }, beginWorkflow([], spec, to(other.id), "w2", 1)[0]]);
  localStorage.setItem(WORKFLOWS_KEY, raw);
  expect(check()).not.toBeNull();
  expect(workflowHolds(offer.members)).toBe(false);
  expect(localStorage.getItem(WORKFLOWS_KEY)).toBe(raw);
});

it("別窓の追加も保存失敗も古い記録を上書きしない", () => {
  const { list, group } = setup();
  const more = [...list, { ...first, id: "added" }];
  expect(saveOffices(more)).toBe(true);
  const raw = localStorage.getItem(PROJECTS_KEY);
  expect(changeRegistration(list, group, false)).toBeNull();
  const now = loadOffices();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("full"); });
  expect(changeRegistration(now, groupProjects(now)[0], false)).toBeNull();
  expect(localStorage.getItem(PROJECTS_KEY)).toEqual(raw);
});
