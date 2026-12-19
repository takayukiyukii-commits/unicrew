/**
 * 「前のチャット」の AI セッション（CLI の子プロセス）の持ち主。
 *
 * Rust は、止めた AI の終了を確かめるまで同じ番号での起動を断る（AGENT_DUPLICATE）。
 * そのため「止める」を投げっぱなしにせず、同じ番号の次の起動は前の停止の終わりを待つ。
 *
 * - 起動の途中で止められたら、起動が終わってから必ず止める（止めたはずの AI を残さない）
 * - 止められなかった番号は覚えておき、次の起動の前にもう一度止める
 * - 出来事（返事・許可の頼み）を受け取ってよいのは、いま動いている番号だけ
 */

/** 起動の途中で利用者が止めた。失敗ではないので、画面に誤りとして出さない。 */
export class SessionStopped extends Error {
  constructor() {
    super("SESSION_STOPPED");
    this.name = "SessionStopped";
  }
}

/** 起動を待つ間に、担当の AI が利用者の送った時と別の AI に替わった。その AI は起動せず、依頼も渡さない。 */
export class RecipientChanged extends Error {
  constructor() {
    super("RECIPIENT_CHANGED");
    this.name = "RecipientChanged";
  }
}

/** 停止を頼んでからこれだけ終わりを確かめられなければ、画面に出して強制停止を選べるようにする。 */
export const STOP_SLOW_MS = 4_000;

export interface ClassicSessions {
  /** まだ動いていなければ run で起動する。前の停止が残っていれば、その終わりを待つ。 */
  start(sid: string, run: () => Promise<void>): Promise<void>;
  /** 止める。終了を確かめられたら解決し、確かめられなければ拒否する。 */
  stop(sid: string): Promise<void>;
  /** 利用者が強制停止を選んだときだけ使う。 */
  force(sid: string): Promise<void>;
  /** この番号の出来事を受け取ってよいか（停止中・停止後の遅れて届いた出来事は受け取らない）。 */
  accepts(sid: string): boolean;
  /** 起動済み・起動中・停止の途中・停止を確かめられていない番号の一覧。 */
  open(): string[];
}

export function createClassicSessions(
  stopAgent: (sid: string) => Promise<void>,
  forceAgent: (sid: string) => Promise<void>,
  /** 終了を確かめられていない番号が増えた・減ったとき */
  onUnstopped: (sids: string[]) => void = () => {},
): ClassicSessions {
  const started = new Set<string>();
  /** run が動いている番号（この間に届く出来事は新しい AI のもの） */
  const running = new Set<string>();
  const starting = new Map<string, { generation: number; done: Promise<void> }>();
  const stopping = new Map<string, Promise<void>>();
  const unstopped = new Set<string>();
  /** 止めるたびに増える。起動の前後で変わっていたら、その起動は取り消されている */
  const generations = new Map<string, number>();
  const generationOf = (sid: string) => generations.get(sid) ?? 0;
  const mark = (sid: string, failed: boolean) => {
    if (failed === unstopped.has(sid)) return;
    if (failed) unstopped.add(sid);
    else unstopped.delete(sid);
    onUnstopped([...unstopped]);
  };
  const close = async (sid: string, stop: (sid: string) => Promise<void>) => {
    const slow = setTimeout(() => mark(sid, true), STOP_SLOW_MS);
    try {
      await stop(sid);
      clearTimeout(slow);
      mark(sid, false);
    } catch (error) {
      clearTimeout(slow);
      mark(sid, true);
      throw error;
    }
  };
  const forceThenCheck = async (sid: string) => {
    try {
      await forceAgent(sid);
    } catch {
      // 強制停止の直前に終わっていると断られる。終わっていれば普通の停止は成功する。
      await stopAgent(sid);
    }
  };
  const halt = (sid: string, force: boolean) => {
    generations.set(sid, generationOf(sid) + 1);
    started.delete(sid);
    const pending = starting.get(sid)?.done;
    const before = stopping.get(sid);
    // 起動の途中は、強制停止を頼んでもまだ相手がいない。起動が終わってからもう一度止めないと、後から動き出す。
    const launching = force && running.has(sid) ? pending : undefined;
    const done = (async () => {
      // 強制停止は、終わらない普通の停止を待たない。
      if (!force) {
        await pending?.catch(() => {});
        await before?.catch(() => {});
      }
      await close(sid, !force ? stopAgent : async (target) => {
        await forceThenCheck(target);
        if (!launching) return;
        await launching.catch(() => {});
        await forceThenCheck(target);
      });
    })();
    stopping.set(sid, done);
    const clear = () => { if (stopping.get(sid) === done) stopping.delete(sid); };
    done.then(clear, clear);
    return done;
  };

  return {
    start(sid, run) {
      if (started.has(sid)) return Promise.resolve();
      const generation = generationOf(sid);
      const current = starting.get(sid);
      if (current && current.generation === generation) return current.done;
      const before = stopping.get(sid);
      const done = (async () => {
        await before?.catch(() => {});
        // 前の停止に失敗していれば、起動の前にもう一度止める。ここで失敗したら起動しない。
        if (unstopped.has(sid)) await close(sid, stopAgent);
        if (generationOf(sid) !== generation) throw new SessionStopped();
        running.add(sid);
        try {
          await run();
        } finally {
          running.delete(sid);
        }
        // 起動の途中で止められた。止める側（halt）がこの起動の終わりを待って止める。
        if (generationOf(sid) !== generation) throw new SessionStopped();
        started.add(sid);
      })();
      const entry = { generation, done };
      starting.set(sid, entry);
      const clear = () => { if (starting.get(sid) === entry) starting.delete(sid); };
      done.then(clear, clear);
      return done;
    },
    stop: (sid) => halt(sid, false),
    force: (sid) => halt(sid, true),
    accepts: (sid) => started.has(sid) || (running.has(sid) && starting.get(sid)?.generation === generationOf(sid)),
    open: () => [...new Set([...started, ...starting.keys(), ...stopping.keys(), ...unstopped])],
  };
}
