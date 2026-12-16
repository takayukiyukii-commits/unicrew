import { afterEach, describe, expect, it } from "vitest";
import { branchCandidate, branchMode, branchNamePrompt, localBranchName } from "./worktree-naming";
import { parseWorktreeChanges, projectWorktree, worktreeKey } from "./project-worktree";
import { applyResets, plannedResets } from "./settings-registry";
import { syncLiveSettings } from "./settings-store";
import { worktreeBranch } from "./worktree";
import type { AppSettings } from "./types";

const first = {} as AppSettings;
const custom: AppSettings = { ...first, branchNamingMode: "custom", branchNameInstructions: "先頭はwork-" };
const title = "Café & Straße";
afterEach(() => localStorage.clear());

describe("ブランチの名前を決める", () => {
  it("指定なしや不明な指定は固定。指示がなければ送らない", () => {
    expect(branchMode(first)).toBe("static");
    expect(branchNamePrompt(first, title, "ja")).toBe("");
    expect(branchMode({ branchNamingMode: "unknown" } as unknown as AppSettings)).toBe("static");
    for (const rule of [undefined, "", " ".repeat(3), "x".repeat(801), "x\u2066"]) {
      expect(branchNamePrompt({ ...custom, branchNameInstructions: rule }, title, "en")).toBe("");
    }
    expect(branchNamePrompt(custom, " ", "ja")).toBe("");
  });
  it("端末内でラテン文字を整える。英数字がない場合は名前を作らない", () => {
    expect(localBranchName(title)).toBe("cafe-strasse");
    expect(localBranchName("･  PR///fix?  Déjà vu! ")).toBe("pr-fix-deja-vu");
    expect(localBranchName("A".repeat(31) + "-xx")).toBe("a".repeat(31));
    expect(localBranchName("CON")).toBe("");
    expect(localBranchName("新しい作業")).toBe("");
  });
  it("AIの返答に別の名前・パス・予約名があれば採用しない。識別子と先頭は必ず保持", () => {
    for (const s of ["", "work/name", "refs/heads/a", "../x", "fix/LPT1", "LPT1", "con", "nul", "name\u200b",
      "a\nb", "a\r", "-x", "a b", "c".repeat(33), "a\udc01", "a\\b"]) expect(branchCandidate(s)).toBeNull();
    const name = branchCandidate("  fix-login_2  ")!;
    expect(name).toBe("fix-login_2");
    expect(worktreeBranch("this-thread", { prefix: "ourwork", name })).toBe("ourwork/this-thread/fix-login_2");
  });
  it("内容で決めるときは追加指示を送らない。自分の指示は選んだときだけ使う", () => {
    for (const lang of ["en", "ja"]) {
      const semantic = branchNamePrompt({ ...custom, branchNamingMode: "semantic" }, title, lang);
      const own = branchNamePrompt(custom, title, lang);
      expect(semantic).toContain("feat");
      expect(semantic).toContain(title);
      expect(semantic).not.toContain("work-");
      expect(own).toContain(title);
      expect(own).toContain("先頭はwork-");
      expect(own).not.toContain("feat");
    }
  });
  it("共通の設定・別フォルダの個別設定・固定に戻す指定・初期化を分ける", () => {
    const root = "D:/Project";
    expect(syncLiveSettings(first, custom)).toEqual(custom);
    expect(projectWorktree(root, custom)?.branchNamingMode).toBe("custom");
    localStorage.setItem(worktreeKey(root)!, JSON.stringify({ branchNamingMode: "static", branchNameInstructions: "" }));
    expect(projectWorktree(root, custom)?.branchNamingMode).toBe("static");
    expect(projectWorktree(root, custom)?.branchNameInstructions).toBe("");
    expect(projectWorktree("D:/Else", custom)?.branchNameInstructions).toBe("先頭はwork-");
    expect(parseWorktreeChanges('{"branchNamingMode":false}')).toBeNull();
    expect(parseWorktreeChanges('{"branchNameInstructions":"x\\u202e"}')).toBeNull();
    const reset = applyResets(custom, plannedResets(custom, "worktrees"));
    expect(branchMode(reset)).toBe("static");
    expect(reset.branchNameInstructions).toBeUndefined();
  });
});
