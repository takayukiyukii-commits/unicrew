import { describe, expect, it, vi } from "vitest";
import { createClassicSessions, SessionStopped, STOP_SLOW_MS } from "./classic-sessions";

function later() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((ok, ng) => { resolve = ok; reject = ng; });
  return { promise, resolve, reject };
}
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe("前のチャットの AI セッション", () => {
  it("止めた直後の起動は、前の停止の終わりを待つ", async () => {
    const stopped = later();
    const sessions = createClassicSessions(() => stopped.promise, async () => {});
    await sessions.start("a", async () => {});
    void sessions.stop("a");
    expect(sessions.accepts("a")).toBe(false);
    const run = vi.fn(async () => {});
    const again = sessions.start("a", run);
    await settle();
    expect(run).not.toHaveBeenCalled();
    stopped.resolve();
    await again;
    expect(run).toHaveBeenCalledTimes(1);
    expect(sessions.accepts("a")).toBe(true);
  });

  it("起動の途中で止めたら、起動が終わってから止め、動いている扱いにしない", async () => {
    const opened = later();
    const stop = vi.fn(async () => {});
    const sessions = createClassicSessions(stop, async () => {});
    const starting = sessions.start("a", () => opened.promise);
    await settle();
    expect(sessions.accepts("a")).toBe(true);
    const stopping = sessions.stop("a");
    expect(sessions.accepts("a")).toBe(false);
    await settle();
    expect(stop).not.toHaveBeenCalled();
    opened.resolve();
    await expect(starting).rejects.toBeInstanceOf(SessionStopped);
    await stopping;
    expect(stop).toHaveBeenCalledTimes(1);
    expect(sessions.open()).toEqual([]);
  });

  it("起動の途中で止めてすぐ送り直しても、二重に起動しない", async () => {
    const opened = later();
    const order: string[] = [];
    const sessions = createClassicSessions(async () => { order.push("stop"); }, async () => {});
    const first = sessions.start("a", async () => { order.push("run1"); await opened.promise; });
    first.catch(() => {});
    await settle();
    void sessions.stop("a");
    const second = sessions.start("a", async () => { order.push("run2"); });
    await settle();
    expect(order).toEqual(["run1"]);
    opened.resolve();
    await second;
    expect(order).toEqual(["run1", "stop", "run2"]);
  });

  it("同時の起動は1回にまとめる", async () => {
    const run = vi.fn(async () => {});
    const sessions = createClassicSessions(async () => {}, async () => {});
    await Promise.all([sessions.start("a", run), sessions.start("a", run)]);
    await sessions.start("a", run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("止められなかった番号を知らせ、次の起動の前にもう一度止める", async () => {
    const notices: string[][] = [];
    let broken = true;
    const stop = vi.fn(async () => { if (broken) throw new Error("x"); });
    const sessions = createClassicSessions(stop, async () => {}, (sids) => notices.push(sids));
    await sessions.start("a", async () => {});
    await expect(sessions.stop("a")).rejects.toThrow("x");
    const run = vi.fn(async () => {});
    await expect(sessions.start("a", run)).rejects.toThrow("x");
    expect(run).not.toHaveBeenCalled();
    broken = false;
    await sessions.start("a", run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(notices).toEqual([["a"], []]);
  });

  it("停止が終わらないときも強制停止でき、その後に起動し直せる", async () => {
    vi.useFakeTimers();
    try {
      const notices: string[][] = [];
      const force = vi.fn(async () => {});
      const sessions = createClassicSessions(() => new Promise(() => {}), force, (sids) => notices.push(sids));
      await sessions.start("a", async () => {});
      void sessions.stop("a");
      await vi.advanceTimersByTimeAsync(STOP_SLOW_MS);
      expect(notices).toEqual([["a"]]);
      await sessions.force("a");
      expect(force).toHaveBeenCalledWith("a");
      expect(notices).toEqual([["a"], []]);
      const run = vi.fn(async () => {});
      await sessions.start("a", run);
      expect(run).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("強制停止が済めば、止められなかった一覧から外す", async () => {
    const notices: string[][] = [];
    const sessions = createClassicSessions(async () => { throw new Error("x"); }, async () => {}, (sids) => notices.push(sids));
    await sessions.start("a", async () => {});
    await sessions.stop("a").catch(() => {});
    await sessions.force("a");
    expect(notices).toEqual([["a"], []]);
  });

  it("起動の途中の強制停止は、起動が終わってからもう一度止めるまで済んだことにしない", async () => {
    const opened = later();
    const alive = new Set<string>();
    const sessions = createClassicSessions(async () => {}, async (sid) => { if (!alive.delete(sid)) throw new Error("AGENT_STOP_CHANGED"); });
    sessions.start("a", async () => { await opened.promise; alive.add("a"); }).catch(() => {});
    await settle();
    const done = vi.fn();
    const forced = sessions.force("a").then(done);
    await settle();
    expect(done).not.toHaveBeenCalled();
    opened.resolve();
    await forced;
    expect([...alive]).toEqual([]);
  });

  it("停止の途中の番号も、止める相手の一覧に出す", async () => {
    const stopped = later();
    const sessions = createClassicSessions(() => stopped.promise, async () => {});
    await sessions.start("a", async () => {});
    const stopping = sessions.stop("a");
    expect(sessions.open()).toEqual(["a"]);
    stopped.resolve();
    await stopping;
    await settle();
    expect(sessions.open()).toEqual([]);
  });
});
