import { expect, it } from "vitest";
import { baseName, validBranchPart, worktreeBranch } from "./worktree";
import { applyResets, plannedResets } from "./settings-registry";
import { searchSettings } from "./settings-search";
import { loadSettings } from "./storage";
import { isolatedConversation } from "./office/projects";
import { buildOffice, OFFICE_TEMPLATES } from "./office/templates";

it("既定の作業場所の名前を保ち、未入力の名前と個別の末尾を区別する", () => {
  expect(worktreeBranch("abcd", {})).toBe("unicrew/abcd/chat");
  expect(worktreeBranch("abcd", { prefix: "team-1", name: "docs_2" })).toBe("team-1/abcd/docs_2");
  expect(baseName({ reference: "refs/heads/topic/日本語", commit: "a" })).toBe("topic/日本語");
  expect(baseName({ reference: "refs/remotes/origin/main", commit: "b" })).toBe("origin/main");
  for (const bad of ["", "a/b", "-a", "a.", "foo bar", "a".repeat(33), "Con", "COM2", "lpt8", "a\n"]) {
    expect(validBranchPart(bad)).toBe(false);
    expect(() => worktreeBranch("123", { prefix: bad })).toThrow("BAD_BRANCH_NAME");
  }
});

it("手元の設定と作成結果が違えば会話を登録しない", () => {
  const source = buildOffice({ template: OFFICE_TEMPLATES[0], name: "A", workspace: "D:/original", now: 1 });
  const created = { path: "D:/new", workspace: "D:/new", branch: "team/abc/docs" };
  const options = { prefix: "team", name: "docs" };
  expect(() => isolatedConversation(source, "abc", "", created, 2)).toThrow("WORKTREE_CHANGED");
  expect(isolatedConversation(source, "abc", "", created, 2, options).worktree?.branch).toBe(created.branch);
  expect(() => isolatedConversation(source, "xyz", "", created, 2, options)).toThrow("WORKTREE_CHANGED");
});

it("保存先と接頭辞を検索し、ほかの設定を保って一つずつ戻せる", () => {
  const settings = { ...loadSettings(), worktreeParent: "D:/out", worktreePrefix: "docs", notifyOnDone: true };
  const rows = plannedResets(settings, "worktrees");
  expect(rows.map((r) => r.id)).toEqual(["worktreeParent", "worktreePrefix"]);
  expect(searchSettings("worktree", (d) => [d.id]).map((s) => s.def.id).sort()).toEqual(["branchNameInstructions", "branchNamingMode", "fastWorktreeCheckout", "keepWorkspaceVisible", "projectWorktrees", "workspaceTools", "worktreeCleanup", "worktreeOrigin", "worktreeParent", "worktreePrefix", "worktreeSubmodules"]);
  const updated = applyResets(settings, [rows[1]]);
  expect(updated.worktreePrefix).toBeUndefined();
  expect(updated.worktreeParent).toBe("D:/out");
  expect(applyResets(settings, rows)).toEqual({ ...loadSettings(), notifyOnDone: true });
});
