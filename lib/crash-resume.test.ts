// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ALIVE_WINDOW_MS, collectCrash, MARKER_PREFIX, resumePickerCommand, writeBeat, type KVStore } from "./crash-resume";

function memStore(): KVStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    keys: () => [...map.keys()],
    get: (k) => map.get(k) ?? null,
    set: (k, v) => void map.set(k, v),
    remove: (k) => void map.delete(k),
  };
}

const T0 = 1_800_000_000_000;

describe("落ちたかどうかの判定（R9）", () => {
  it("最後の印がきちんと閉じた時刻より後なら、途中で止まった", () => {
    const s = memStore();
    writeBeat(s, "old", T0, ["p1", "p2"]);
    const r = collectCrash(s, "new", T0 + 10 * 60_000, new Set<string>());
    expect(r).toEqual({ crashed: true, workingPanes: ["p1", "p2"], pendingKeys: [] });
    expect(s.map.size).toBe(0);
  });

  it("きちんと閉じていれば、止まったと言わない", () => {
    const s = memStore();
    writeBeat(s, "old", T0, ["p1"]);
    const r = collectCrash(s, "new", T0 + 10 * 60_000, new Set(["old"]));
    expect(r.crashed).toBe(false);
    expect(s.map.size).toBe(0);
  });

  it("他で動いている起動（90秒以内に書き直した印）には触らない", () => {
    const s = memStore();
    writeBeat(s, "other", T0, ["p1"]);
    const r = collectCrash(s, "new", T0 + ALIVE_WINDOW_MS - 1, new Set<string>());
    expect(r.crashed).toBe(false);
    expect(s.map.has(MARKER_PREFIX + "other")).toBe(true);
  });

  it("落ちてすぐ開き直した：起動のときは保留、約100秒後の見直しで止まったと読む", () => {
    const s = memStore();
    writeBeat(s, "crashed", T0, ["p1"]);
    const first = collectCrash(s, "new", T0 + 20_000, new Set<string>());
    expect(first.crashed).toBe(false);
    expect(first.pendingKeys).toEqual([MARKER_PREFIX + "crashed"]);
    const again = collectCrash(s, "new", T0 + 20_000 + ALIVE_WINDOW_MS + 10_000, new Set<string>(), new Set(first.pendingKeys));
    expect(again.crashed).toBe(true);
    expect(again.workingPanes).toEqual(["p1"]);
  });

  it("見直しの間に書き直された印（本当に他で動いている）は止まったと読まない", () => {
    const s = memStore();
    writeBeat(s, "other", T0, ["p1"]);
    const first = collectCrash(s, "new", T0 + 20_000, new Set<string>());
    writeBeat(s, "other", T0 + 90_000, ["p1"]);
    const again = collectCrash(s, "new", T0 + 120_000, new Set<string>(), new Set(first.pendingKeys));
    expect(again.crashed).toBe(false);
    expect(s.map.has(MARKER_PREFIX + "other")).toBe(true);
  });

  it("見直しは保留にした印だけを見る（あとから他で落ちた分は出さない）", () => {
    const s = memStore();
    writeBeat(s, "later", T0, ["p9"]);
    const again = collectCrash(s, "new", T0 + 10 * 60_000, new Set<string>(), new Set<string>());
    expect(again.crashed).toBe(false);
    expect(s.map.has(MARKER_PREFIX + "later")).toBe(true);
  });

  it("別の起動がふつうに閉じても、落ちた起動は落ちたと読む（記録は起動ごと）", () => {
    const s = memStore();
    writeBeat(s, "A", T0, ["p1"]);
    const r = collectCrash(s, "C", T0 + 10 * 60_000, new Set(["B"]));
    expect(r.crashed).toBe(true);
    expect(r.workingPanes).toEqual(["p1"]);
  });

  it("記録が読めない（判定不能）ときは止まったと言わず、印も消さない", () => {
    const s = memStore();
    writeBeat(s, "A", T0, ["p1"]);
    const r = collectCrash(s, "C", T0 + 10 * 60_000, null);
    expect(r.crashed).toBe(false);
    expect(s.map.has(MARKER_PREFIX + "A")).toBe(true);
  });

  it("自分の印は読まない", () => {
    const s = memStore();
    writeBeat(s, "me", T0, ["p1"]);
    expect(collectCrash(s, "me", T0 + 10 * 60_000, new Set<string>()).crashed).toBe(false);
  });

  it("記録が一度も無い（初めての起動・古い版から）で古い印があれば、止まったと読む", () => {
    const s = memStore();
    writeBeat(s, "old", T0, []);
    expect(collectCrash(s, "new", T0 + 10 * 60_000, new Set<string>()).crashed).toBe(true);
  });

  it("壊れた印は捨てる（止まったと言わない）", () => {
    const s = memStore();
    s.set(MARKER_PREFIX + "bad", "{oops");
    expect(collectCrash(s, "new", T0, new Set<string>()).crashed).toBe(false);
    expect(s.map.size).toBe(0);
  });

  it("関係ない鍵には触らない", () => {
    const s = memStore();
    s.set("unicrew.settings.v2", "{}");
    collectCrash(s, "new", T0, new Set<string>());
    expect(s.map.has("unicrew.settings.v2")).toBe(true);
  });
});

describe("前の会話を選ぶコマンド（R8：最新を自動で開かない）", () => {
  it("Claude と Codex は選び画面、その他は無し", () => {
    expect(resumePickerCommand("claude")).toBe("claude --resume");
    expect(resumePickerCommand("codex")).toBe("codex resume");
    expect(resumePickerCommand("gemini")).toBeNull();
    // 最新を開く形は使わない
    expect(resumePickerCommand("claude")).not.toContain("--continue");
    expect(resumePickerCommand("codex")).not.toContain("--last");
  });
});

describe("更新の直前に自分の印を外す（Windows の更新は終了の記録を通らない）", () => {
  it("外すと次の起動で止まったと読まれず、以後は書き直さない合図が立つ。失敗したら戻す", async () => {
    const m = await import("./crash-resume");
    const s = new Map<string, string>();
    const kv = {
      keys: () => [...s.keys()],
      get: (k: string) => s.get(k) ?? null,
      set: (k: string, v: string) => void s.set(k, v),
      remove: (k: string) => void s.delete(k),
    };
    m.registerOwnLaunch("me");
    m.writeBeat(kv, "me", 1000, ["p1"]);
    expect(m.ownMarkerStopped()).toBe(false);
    expect(m.clearOwnMarker(kv)).toBe(true);
    expect(m.ownMarkerStopped()).toBe(true);
    expect(m.collectCrash(kv, "next", 10 * 60_000, new Set<string>()).crashed).toBe(false);
    m.resumeOwnMarker();
    expect(m.ownMarkerStopped()).toBe(false);
  });
});
