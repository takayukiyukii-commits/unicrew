import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { loadRun, saveOffices, saveRun } from "./office/store";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";
import { actionIdentity, type ActionChoice, type ActionStatus, type ProjectReview } from "./project-actions";
import { activeProjectJobs, PROJECT_JOBS, projectJobs, refreshProjectJobs, runProjectAction, stopProjectJob } from "./project-jobs";
import { targetOf } from "./routine-target";
import { SETTINGS_KEY } from "./storage";
import { checkWorktree } from "./tauri";
import { beginWorkflow, readWorkflows, saveWorkflows, WORKFLOWS_KEY } from "./workflow";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./tauri", () => ({ checkWorktree: vi.fn(async () => {}), isTauri: () => true }));

const office = { ...buildOffice({ template: OFFICE_TEMPLATES[0], name: "検査", workspace: "C:/work" }), id: "one" };
const target = targetOf(office)!;
const review: ProjectReview = { folder: "C:/work", branch: null, shell: "cmd.exe", revision: "b".repeat(64),
  scripts: [{ id: "list", name: "名前", command: "node --version", suggestOnWorktreeCreate: false }] };
const spec = { version: 1 as const, title: "手順", steps: [{ kind: "code" as const, script: "list" }] };
const original = beginWorkflow([], spec, target, "workflow", 100);
const current = () => runProjectAction(target, review, "list", false, () => true, original);
const bridge = vi.mocked(invoke);
let held: string[], approve: () => boolean, state: ActionStatus | null, launchError: string;
const calls = (name: string) => bridge.mock.calls.filter(([cmd]) => cmd === "project_action_" + name);

beforeEach(() => {
  localStorage.clear();
  held = ["one"];
  state = null;
  launchError = "";
  approve = () => true;
  vi.stubGlobal("navigator", { ...navigator, locks: {
    request: async (_: string, first: unknown, last?: (value: object) => unknown) =>
      last ? last({}) : (first as () => unknown)(),
    query: async () => ({ held: held.map((id) => ({ name: "unicrew.open-conversation." + id })) }),
  } });
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  saveOffices([office]);
  loadRun(office);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({ workflows: true }));
  saveWorkflows([], original);
  bridge.mockImplementation(async (command, args) => {
    const { jobId, choice } = args as { jobId: string; choice: ActionChoice };
    if (command === "project_action_approve") return approve();
    if (command === "project_action_start") {
      expect(activeProjectJobs().some((job) => job.record.jobId === choice.jobId)).toBe(true);
      if (launchError) throw launchError;
      state = { ...actionIdentity(choice), phase: "running", exitCode: null, output: "", truncated: false };
      return state;
    }
    if (command === "project_action_status") return state;
    if (command === "project_action_stop" && state?.jobId === jobId) return { ...state, phase: "stopped" };
    throw new Error("unexpected");
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  localStorage.clear();
});

describe("コマンドの確認から結果の照合まで", () => {
  it("取り消し、複数の窓、確認中の無効化や作業場所の変更で起動しない", async () => {
    approve = () => false;
    await expect(current()).resolves.toBe(false);
    held = [];
    await expect(current()).rejects.toThrow("ACTION_WINDOW");
    held = ["one", "one"];
    await expect(current()).rejects.toThrow("ACTION_WINDOW");
    held = ["one"];
    approve = () => { held.push("one"); return true; };
    await expect(current()).rejects.toThrow("ACTION_WINDOW");
    held = ["one"];
    approve = () => { localStorage.setItem(SETTINGS_KEY, "{}"); return true; };
    await expect(current()).rejects.toThrow("ACTION_CHANGED");
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ workflows: true }));
    approve = () => saveOffices([{ ...office, workspace: "C:/else" }]);
    await expect(current()).rejects.toThrow("ACTION_CHANGED");
    expect(readWorkflows()).toEqual(original);
    expect(calls("start")).toHaveLength(0);
  });

  it("作業中・別窓からの保存・停止・保存容量不足で止める", async () => {
    const run = loadRun(office);
    saveRun({ ...run, busy: true });
    await expect(current()).rejects.toThrow("ACTION_BUSY");
    saveRun({ ...run, busy: false });
    approve = () => { saveWorkflows(original, [{ ...original[0], stopped: true }]); return true; };
    await expect(current()).rejects.toThrow();
    saveWorkflows(readWorkflows(), original);
    approve = () => true;
    const originalSave = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
      if (k === WORKFLOWS_KEY || k === PROJECT_JOBS) throw new Error("quota");
      originalSave.call(this, k, v);
    });
    await expect(current()).rejects.toThrow("quota");
    await expect(runProjectAction(target, review, "list", true, () => true)).rejects.toThrow("quota");
    expect(calls("start")).toHaveLength(0);
  });

  it("実行後は依頼を送り直さず、設定が切れても結果だけを残す", async () => {
    await expect(current()).resolves.toBe(true);
    await expect(current()).rejects.toThrow();
    expect(calls("start")).toHaveLength(1);
    const args = calls("start")[0][1];
    expect(JSON.stringify(args)).not.toContain("node --version");
    localStorage.setItem(SETTINGS_KEY, "{}");
    await refreshProjectJobs();
    expect(readWorkflows()[0].position).toBe(0);
    state = { ...state!, phase: "succeeded", exitCode: 0, output: "端末内限定" };
    await refreshProjectJobs();
    await refreshProjectJobs();
    expect(readWorkflows()[0].position).toBe(1);
    expect(localStorage.getItem(WORKFLOWS_KEY)).not.toContain("端末内限定");
    expect(calls("start")).toHaveLength(1);
  });

  it("起動前の失敗と、結果が分からない場合を区別する", async () => {
    launchError = "ACTION_CHANGED";
    await expect(current()).rejects.toBe("ACTION_CHANGED");
    expect(readWorkflows()[0].codeAttempts?.[0].phase).toBe("failed");
    launchError = "connection lost";
    await expect(runProjectAction(target, review, "list", true, () => true, readWorkflows())).rejects.toBe("connection lost");
    expect(activeProjectJobs()).toHaveLength(1);
    await refreshProjectJobs();
    expect(readWorkflows()[0].codeAttempts?.[1].phase).toBe("unknown");
    await refreshProjectJobs();
    expect(calls("start")).toHaveLength(2);
  });

  it("別の作業場所では枝と他の会話も照合する。停止先は実行 ID と会話と作業場所をすべて照合", async () => {
    const other = { ...office, id: "other" };
    const clone = { ...office, workspace: "C:/job", worktree: { source: "C:/work", root: "C:/job", branch: "a" } };
    saveOffices([clone, other]);
    loadRun(clone);
    const run = () => runProjectAction(targetOf(clone)!, { ...review, branch: "a", folder: "C:/job" }, "list", true, () => true);
    vi.mocked(checkWorktree).mockRejectedValueOnce(new Error("WORKTREE_SHARED"));
    await expect(run()).rejects.toThrow("WORKTREE_SHARED");
    vi.mocked(checkWorktree).mockImplementationOnce(async () => { held.push("one"); });
    await expect(run()).rejects.toThrow("ACTION_WINDOW");
    held = ["one"];
    expect(calls("start")).toHaveLength(0);
    await run();
    expect(checkWorktree).toHaveBeenCalledWith("C:/job", "C:/job", "a", ["C:/work"]);
    const job = projectJobs()[0];
    await expect(stopProjectJob({ ...job, target })).rejects.toThrow();
    await expect(stopProjectJob({ ...job, record: { ...job.record, jobId: crypto.randomUUID() } })).rejects.toThrow();
    expect(calls("stop")).toHaveLength(0);
    await stopProjectJob(job);
    expect(projectJobs()[0].record.phase).toBe("stopped");
    expect(calls("stop")).toHaveLength(1);
    expect(activeProjectJobs()).toHaveLength(0);
  });
});
