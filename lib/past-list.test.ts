// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Thread } from "./types";
import { archivedCount, orderThreadsForSidebar } from "./past-list";

function thread(over: Partial<Thread> = {}): Thread {
  return {
    id: "t1",
    title: "本線",
    characterId: "tmpl-claude-normal",
    model: "claude-sonnet-4-5" as Thread["model"],
    workspace: "D:/repo",
    messages: [],
    createdAt: 0,
    updatedAt: 10,
    splitMode: false,
    conferenceMode: false,
    conferenceMaxRounds: 3,
    ...over,
  };
}

describe("orderThreadsForSidebar / archivedCount", () => {
  const p1 = thread({ id: "p1", updatedAt: 100 });
  const p2 = thread({ id: "p2", updatedAt: 50 });
  const s1 = thread({ id: "s1", kind: "side", parentId: "p1", updatedAt: 200 });
  const s2 = thread({ id: "s2", kind: "side", parentId: "p1", updatedAt: 150, archived: true });
  const orphan = thread({ id: "s3", kind: "side", parentId: "gone", updatedAt: 300 });
  it("本線は更新順、サイドは親の直下に depth 1。親が無いサイドは本線扱い", () => {
    const out = orderThreadsForSidebar([p1, p2, s1, s2, orphan]);
    expect(out.map((e) => [e.thread.id, e.depth])).toEqual([
      ["s3", 0],
      ["p1", 0],
      ["s1", 1],
      ["p2", 0],
    ]);
  });
  it("showArchived でアーカイブ済みも出す", () => {
    const out = orderThreadsForSidebar([p1, s1, s2], true);
    expect(out.map((e) => e.thread.id)).toEqual(["p1", "s1", "s2"]);
    expect(archivedCount([p1, s1, s2])).toBe(1);
  });
});
