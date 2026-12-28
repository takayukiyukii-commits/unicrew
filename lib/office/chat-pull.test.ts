// @vitest-environment node
import { describe, it, expect } from "vitest";
import { connectPull, confirmPull, pullHere, pullMatches, validPull } from "./chat-pull";
import { category, type Activity } from "./conversation-list";
import { buildOffice, OFFICE_TEMPLATES } from "./templates";
import type { GitHubItem } from "./github";
import { applyResets, plannedResets } from "../settings-registry";
import { syncLiveSettings } from "../settings-store";
import { searchSettings } from "../settings-search";

const office = buildOffice({ template: OFFICE_TEMPLATES[0], workspace: "D:/abc", name: "旅", now: 1 });
const source = { workspace: "D:/abc", branch: "feature", head: "a".repeat(40) };
const project = { repo: "team/app", searchBranch: "docs/topic" };
const item: GitHubItem = { head: source.head, number: 3, url: "https://github.com/team/app/pull/3",
  title: "external", base: "main", state: "draft", labels: [], changes: null, checks: [] };
const time = 31 * 86_400_000;
const state: Activity = { latest: 200, messageAt: 200, attention: null };

describe("会話とPRの関連", () => {
  it("選んだ会話と同じ作業場所、手元と追跡先のブランチ、コミット、PR番号だけを扱う", () => {
    const pull = connectPull(office, source, project, item)!;
    expect(validPull(pull)).toBe(true);
    expect(Object.keys(pull)).not.toContain("title");
    for (const diff of [{ id: "other" }, { createdAt: 2 }, { workspace: "D:/abc/other" }, { folderVisit: "back" },
      { localBranch: { original: "main", current: "new" } }]) expect(pullHere({ ...office, ...diff }, pull)).toBeUndefined();
    for (const diff of [{ workspace: "D:/next" }, { head: source.head.slice(1) }, { branch: "other" }])
      expect(pullMatches(pull, office, { ...source, ...diff }, project)).toBe(false);
    expect(pullMatches(pull, office, source, { ...project, repo: "team/other" })).toBe(false);
    expect(pullMatches(pull, office, source, { ...project, searchBranch: source.branch })).toBe(false);
    for (const diff of [{ number: 31 }, { head: "b".repeat(40) }, { url: item.url + "0" }, { state: "closed" as const }])
      expect(connectPull(office, source, project, { ...item, ...diff })).toBeUndefined();
    expect(pullMatches(pull, office, source, project)).toBe(true);
  });

  it("マージ時刻を確認。別の番号、将来の時刻、終了だけでは対応済みにしない", () => {
    const pull = connectPull(office, source, project, item)!;
    const status = { number: 3, head: item.head!, mergedAt: 300, state: "merged" as const };
    for (const diff of [{ number: 30 }, { head: "a".repeat(64) }, { mergedAt: 0 }, { mergedAt: null },
      { mergedAt: 401 }, { state: "closed" as const }])
      expect(confirmPull(pull, { ...status, ...diff }, 400)).toBeUndefined();
    const closed = confirmPull(pull, { ...status, state: "closed", mergedAt: null }, 400)!;
    expect(closed.state).toBe("closed");
    expect(category(state, { pull: closed }, {}, 400, office)).toBe("active");
    expect(category(state, { pull }, {}, time, office)).toBe("archived");
    expect(category(state, { pull }, { chatKeepPulls: true }, time, office)).toBe("active");
    const merged = confirmPull(pull, status, 400)!;
    expect(category(state, { pull: merged }, {}, 400, office)).toBe("archived");
    expect(confirmPull(merged, closed, 400)).toBeUndefined();
    expect(category(state, { pull: merged }, { chatSettleMerged: false }, 400, office)).toBe("active");
    expect(category(state, { pull: merged }, {}, 400, { ...office, workspace: "D:/other" })).toBe("active");
  });

  it("マージ後の新しいやり取り・手動で戻した会話・ピン・未読・作業中・許可待ちを優先", () => {
    const linked = connectPull(office, source, project, item)!;
    const pull = { ...linked, state: "merged" as const, mergedAt: 300 };
    for (const attention of ["waiting", "working"] as const)
      expect(category({ ...state, attention }, { pull }, {}, 500, office)).toBe(attention);
    expect(category({ ...state, messageAt: 301 }, { pull }, {}, 500, office)).toBe("active");
    expect(category(state, { pull, position: { mode: "normal", at: 301 } }, {}, 500, office)).toBe("active");
    expect(category(state, { pull, position: { mode: "pinned", at: 201 } }, {}, 500, office)).toBe("pinned");
    expect(category(state, { pull, unread: true }, {}, 500, office)).toBe("active");
  });

  it("検索・保存・復元は会話の設定だけ。Git と GitHub の設定は維持", () => {
    const base = { authMode: "subscription" as const, advancedMode: false, showActivity: true, prWriting: true };
    const prefs = { ...base, chatKeepPulls: true, chatSettleMerged: false };
    expect(syncLiveSettings(base, prefs)).toEqual(prefs);
    expect(applyResets(prefs, plannedResets(prefs, "organization"))).toEqual(base);
    for (const [query, id] of [["PR マージ", "chatSettleMerged"], ["open PRs", "chatKeepPulls"]])
      expect(searchSettings(query, () => []).map((row) => row.def.id)).toContain(id);
  });
});
