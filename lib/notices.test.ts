// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  dismissNotice,
  getNotices,
  hintSeen,
  MAX_VISIBLE,
  notify,
  notifyOnce,
  resetNoticesForTest,
  runNoticeAction,
  subscribeNotices,
  tickNotices,
  visibleNotices,
} from "./notices";
import {
  bumpSendCount,
  markStarDone,
  readSendCount,
  shouldOfferStar,
  starDone,
  STAR_IDLE_MS,
} from "./star-prompt";

function memStore(): Pick<Storage, "getItem" | "setItem"> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, String(v));
    },
  };
}

describe("notices", () => {
  beforeEach(() => resetNoticesForTest());

  it("積み重ねて出し、見える数を超えた分は待たせる", () => {
    for (let i = 0; i < MAX_VISIBLE + 2; i++) notify({ body: `n${i}` });
    expect(getNotices()).toHaveLength(MAX_VISIBLE + 2);
    expect(visibleNotices()).toHaveLength(MAX_VISIBLE);
  });

  it("アプリが前に無い間は時間を数えない（離席中に消えない）", () => {
    notify({ body: "a", timeoutMs: 1000 });
    tickNotices(5000, false);
    expect(getNotices()).toHaveLength(1);
    tickNotices(999, true);
    expect(getNotices()).toHaveLength(1);
    tickNotices(1, true);
    expect(getNotices()).toHaveLength(0);
  });

  it("待っている知らせの時間は数えない", () => {
    for (let i = 0; i < MAX_VISIBLE; i++) notify({ body: `v${i}`, timeoutMs: null });
    notify({ body: "waiting", timeoutMs: 100 });
    tickNotices(10_000, true);
    expect(getNotices().some((n) => n.body === "waiting")).toBe(true);
  });

  it("timeoutMs が null なら自動では消えない。警告は既定で残る", () => {
    notify({ body: "stay", timeoutMs: null });
    notify({ body: "warn", kind: "warning" });
    tickNotices(60_000, true);
    expect(getNotices()).toHaveLength(2);
  });

  it("同じ key は1枚を書き換える（増やさない）", () => {
    const a = notify({ key: "job", body: "取り込み中" });
    const b = notify({ key: "job", body: "取り込みました", kind: "success" });
    expect(a).toBe(b);
    expect(getNotices()).toHaveLength(1);
    expect(getNotices()[0].body).toBe("取り込みました");
    expect(getNotices()[0].rev).toBe(1);
  });

  it("閉じ方を onDismiss に渡す", () => {
    const how: string[] = [];
    const id = notify({ body: "x", onDismiss: (h) => how.push(h) });
    dismissNotice(id, "close");
    notify({ body: "y", timeoutMs: 10, onDismiss: (h) => how.push(h) });
    tickNotices(10, true);
    expect(how).toEqual(["close", "timeout"]);
  });

  it("ボタンは押すと閉じる。keepOpen なら閉じない", () => {
    const run = vi.fn();
    const id = notify({ body: "x", actions: [{ label: "a", run }, { label: "b", run, keepOpen: true }] });
    runNoticeAction(id, 1);
    expect(getNotices()).toHaveLength(1);
    runNoticeAction(id, 0);
    expect(getNotices()).toHaveLength(0);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("ボタンの処理が失敗しても知らせは閉じる", () => {
    const id = notify({ body: "x", actions: [{ label: "a", run: () => { throw new Error("boom"); } }] });
    expect(() => runNoticeAction(id, 0)).toThrow("boom");
    expect(getNotices()).toHaveLength(0);
  });

  it("変わったら知らせる", () => {
    const fn = vi.fn();
    const off = subscribeNotices(fn);
    notify({ body: "x" });
    off();
    notify({ body: "y" });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("一度だけのヒントは2回目を出さない", () => {
    const store = memStore();
    expect(notifyOnce("office-moved", { body: "移りました" }, store)).toBe(true);
    expect(notifyOnce("office-moved", { body: "移りました" }, store)).toBe(false);
    expect(hintSeen("office-moved", store)).toBe(true);
    expect(getNotices()).toHaveLength(1);
  });

  it("ヒントの記録が壊れていても落ちない", () => {
    const store = memStore();
    store.setItem("unicrew.hintsSeen", "{oops");
    expect(notifyOnce("h", { body: "x" }, store)).toBe(true);
  });
});

describe("star-prompt", () => {
  const ok = { sendCount: 6, done: false, shownThisLaunch: false, idleMs: STAR_IDLE_MS, active: true };

  it("6回目以降・30秒止まっている・前にある・未記録・この起動で未表示のときだけ", () => {
    expect(shouldOfferStar(ok)).toBe(true);
    expect(shouldOfferStar({ ...ok, sendCount: 5 })).toBe(false);
    expect(shouldOfferStar({ ...ok, idleMs: STAR_IDLE_MS - 1 })).toBe(false);
    expect(shouldOfferStar({ ...ok, active: false })).toBe(false);
    expect(shouldOfferStar({ ...ok, done: true })).toBe(false);
    expect(shouldOfferStar({ ...ok, shownThisLaunch: true })).toBe(false);
  });

  it("送った回数を数え、壊れた値は0と読む", () => {
    const store = memStore();
    expect(readSendCount(store)).toBe(0);
    bumpSendCount(store);
    bumpSendCount(store);
    expect(readSendCount(store)).toBe(2);
    store.setItem("unicrew.sendCount", "abc");
    expect(readSendCount(store)).toBe(0);
  });

  it("押した・閉じたら二度と出さない", () => {
    const store = memStore();
    expect(starDone(store)).toBe(false);
    markStarDone(store);
    expect(starDone(store)).toBe(true);
  });
});
