// @vitest-environment node
import { describe, expect, it } from "vitest";
import { afterBranchChange, branchNeighbors, changeFolder, localBranches, type BranchPlan } from "./branch";
import { emptyRun } from "./engine";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import { isRoutineTarget, sameTarget, targetOf } from "../routine-target";
import { branchError } from "../../components/office/BranchActions";

it("ほかの操作が進行中なら枝の切替を待つように伝える", () => {
  expect(branchError("ACTION_BUSY")).toBe("git.busy");
  expect(branchError(new Error("ACTION_BUSY"))).toBe("git.busy");
  expect(branchError("UNKNOWN")).toBe("git.error");
});

const workspace = "D:/example";
const office = buildOffice({ template: OFFICE_TEMPLATES[0], name: "作業", workspace, now: 1 });
const plan: BranchPlan = {
  workspace, root: workspace, branch: "main", head: "a".repeat(40), target: "docs", commit: "b".repeat(40),
  update: false, files: [], added: [], removed: [], canApply: true, reason: "",
};

describe("ブランチと固定した予定", () => {
  it("最初のブランチを指定した既存の予定は戻るまで再開しない", () => {
    const initial = targetOf(office)!;
    const docs = afterBranchChange({ ...office, autoLevel: "full", autoMode: true }, plan, 2);
    expect(docs).toMatchObject({ autoMode: false, autoLevel: "ask", localBranch: { original: "main", current: "docs" } });
    const scheduled = targetOf(docs)!;
    expect(sameTarget(initial, scheduled)).toBe(false);
    expect(scheduled.localBranch).toBe("docs");
    const updated = afterBranchChange(docs, { ...plan, update: true, branch: "docs", target: "origin/docs" }, 3);
    expect(sameTarget(scheduled, targetOf(updated))).toBe(true);
    const back = afterBranchChange(updated, { ...plan, branch: "docs", target: "main" }, 4);
    expect(sameTarget(initial, targetOf(back))).toBe(true);
    expect(sameTarget(scheduled, targetOf(back))).toBe(false);
  });

  it("別のフォルダを往復したときも、各フォルダのブランチを復元する", () => {
    const docs = afterBranchChange(office, plan, 2);
    const other = changeFolder(docs, "D:/another", 3);
    expect(other.localBranch).toBeUndefined();
    const ui = afterBranchChange(other, { ...plan, workspace: "D:/another", target: "ui" }, 4);
    const back = changeFolder(changeFolder(ui, null, 5), workspace, 6);
    expect(back.localBranch).toEqual(docs.localBranch);
    expect(sameTarget(targetOf(office)!, targetOf(back))).toBe(false);
    expect(sameTarget(targetOf(docs)!, targetOf(back))).toBe(true);
    expect(changeFolder(back, "D:/another", 7).localBranch).toEqual(ui.localBranch);
    expect(changeFolder(back, workspace, 8)).toBe(back);
  });

  it("ブランチ未確認の場所は離れている間の変更を否定できないため、元の予定を再開しない", () => {
    const other = changeFolder(office, "D:/elsewhere", 2);
    const back = changeFolder(other, workspace, 3);
    expect(sameTarget(targetOf(office)!, targetOf(back))).toBe(false);
    const again = changeFolder(changeFolder(back, "D:/elsewhere", 4), workspace, 5);
    expect(sameTarget(targetOf(back)!, targetOf(again))).toBe(false);
    expect(isRoutineTarget({ ...targetOf(back), folderVisit: "" })).toBe(false);
  });

  it("分離先との混同、不完全な記録、別の会話への適用を防ぐ", () => {
    const tree = { root: workspace, source: "D:/src", branch: "unicrew/one" };
    const separated = { ...office, worktree: tree };
    expect(isRoutineTarget({ ...targetOf(office), localBranch: " " })).toBe(false);
    expect(isRoutineTarget({ ...targetOf(separated), localBranch: "docs" })).toBe(false);
    expect(() => afterBranchChange(separated, plan, 3)).toThrow();
    expect(() => afterBranchChange(office, { ...plan, canApply: false }, 3)).toThrow();
    expect(() => afterBranchChange(office, { ...plan, workspace: "D:/other" }, 3)).toThrow();
  });
});

it("閉じた会話も保護し、作業中、別窓、保存内容の不一致を拒否する", () => {
  const run = emptyRun(office);
  const saved = [office, { ...office, id: "closed", workspace: "D:/else" }];
  const opened = [office.id];
  expect(branchNeighbors(office, run, saved, opened)).toEqual(["D:/else"]);
  for (const other of [undefined, [], [...opened, ...opened], [...opened, "missing"]]) {
    expect(() => branchNeighbors(office, run, saved, other)).toThrow("BRANCH_BUSY");
  }
  for (const state of [{ ...run, busy: true }, { ...run, pending: ["依頼"] }, { ...run, officeId: "other" }]) {
    expect(() => branchNeighbors(office, state, saved, opened)).toThrow("BRANCH_BUSY");
  }
  expect(() => branchNeighbors(office, run, [{ ...office, name: "更新" }], opened)).toThrow();
  expect(() => branchNeighbors(office, run, [...saved, office], opened)).toThrow();
});

it("一覧では手元の現在の枝を完全一致で確かめ、接続先の枝と選択中の枝は出さない", () => {
  const base = { reference: "refs/heads/main", commit: plan.head };
  const similar = { reference: "refs/heads/main2", commit: plan.commit };
  const upstream = { reference: "refs/remotes/origin/main", commit: plan.head };
  expect(localBranches("main", [upstream, similar, base])).toEqual({ branch: "main", head: plan.head, choices: [similar] });
  for (const list of [[similar], [upstream], [base, base], [base, similar, similar], [{ ...base, commit: "" }]]) {
    expect(() => localBranches("main", list)).toThrow("BRANCH_CHANGED");
  }
});
