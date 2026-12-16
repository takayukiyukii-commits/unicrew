/**
 * 落ちたあとに、作業中だった画面を開き直す（2026-12-13 段1・Codex の見直し R8・R9）。
 *
 * - 起動ごとに ID を作り、30秒ごとに「動いている」印（最後の時刻・作業中だったペイン）を書き直す
 * - 2つ目の起動は、90秒以内に書き直されている他の印をその場では判断しない。
 *   約100秒後にその印だけ見直し、書き直されていなければ「途中で止まった」と読む（落ちてすぐ開き直したときを見逃さない）
 * - ふつうの終了は Rust が「きちんと閉じた起動の ID」を記録する（src-tauri/src/clean_exit.rs）。
 *   時刻1つを共有しない（開発版と配布版が同時に動くと、片方の終了でもう片方が落ちたことを消すため）。
 *   ×で窓を隠しただけでは何も変えない
 * - 次の起動で、きちんと閉じた記録に無い ID の古い印を「途中で止まった」と読む
 * - 🚨 自動で「最新の会話」を開かない（同じフォルダの2つのペインが同じ会話を開く・外で作った別の会話を開くため）。
 *   ペインの構成だけ戻し、［前の会話を選んで続ける］で CLI の選び画面を本人が使う
 * - 🚨 続きの指示は自動で送らない
 */

export const MARKER_PREFIX = "unicrew.running.";
export const BEAT_INTERVAL_MS = 30_000;
/** これより新しい印は「他で動いている」と読む */
export const ALIVE_WINDOW_MS = 90_000;

export interface RunningMarker {
  /** 最後に書き直した時刻（ミリ秒） */
  lastBeat: number;
  /** その時点で AI が作業中だったペインの key（terminal-layout の SavedPane.key） */
  workingPanes: string[];
}

export interface KVStore {
  keys(): string[];
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export function newLaunchId(now: number, rand: () => number = Math.random): string {
  return `${now.toString(36)}-${Math.floor(rand() * 1e9).toString(36)}`;
}

export function writeBeat(store: KVStore, launchId: string, now: number, workingPanes: string[]): void {
  const m: RunningMarker = { lastBeat: now, workingPanes: [...workingPanes] };
  try {
    store.set(MARKER_PREFIX + launchId, JSON.stringify(m));
  } catch {
    /* 書けなくても作業は止めない（再開できないだけ） */
  }
}

function parseMarker(raw: string | null): RunningMarker | null {
  if (!raw) return null;
  try {
    const m = JSON.parse(raw) as Partial<RunningMarker>;
    if (typeof m.lastBeat !== "number" || !Number.isFinite(m.lastBeat)) return null;
    const panes = Array.isArray(m.workingPanes) ? m.workingPanes.filter((p): p is string => typeof p === "string") : [];
    return { lastBeat: m.lastBeat, workingPanes: panes };
  } catch {
    return null;
  }
}

export interface CrashFinding {
  /** 途中で止まった起動があったか */
  crashed: boolean;
  /** 止まったときに作業中だったペイン（重なりを除く） */
  workingPanes: string[];
  /**
   * 90秒以内に書き直されていて、今は判断しなかった印。
   * 落ちてすぐ開き直したときもここに入るので、呼び出し側は少し待ってからこの印だけ見直す
   */
  pendingKeys: string[];
}

/**
 * 起動のときに1回呼ぶ。古い印を読んで片付け、途中で止まったかを返す。
 * @param cleanIds Rust が記録した「きちんと閉じた起動」の ID（src-tauri/src/clean_exit.rs）。
 *   null＝読めなかった（判定不能）。そのときは止まったと言わず、印も消さない（次の起動でまた見る）
 */
export function collectCrash(
  store: KVStore,
  ownId: string,
  now: number,
  cleanIds: ReadonlySet<string> | null,
  onlyKeys?: ReadonlySet<string>,
): CrashFinding {
  const panes = new Set<string>();
  const pendingKeys: string[] = [];
  let crashed = false;
  for (const key of store.keys()) {
    if (!key.startsWith(MARKER_PREFIX)) continue;
    if (key === MARKER_PREFIX + ownId) continue;
    // 見直しのときは、起動のときに保留にした印だけを見る（あとから他で落ちた分を自分の画面に出さない）
    if (onlyKeys && !onlyKeys.has(key)) continue;
    const m = parseMarker(store.get(key));
    if (!m) {
      store.remove(key);
      continue;
    }
    // 他で動いている起動の印には触らない
    if (now - m.lastBeat < ALIVE_WINDOW_MS) {
      pendingKeys.push(key);
      continue;
    }
    if (cleanIds === null) continue; // 判定不能
    const wasCrash = !cleanIds.has(key.slice(MARKER_PREFIX.length));
    if (wasCrash) {
      crashed = true;
      m.workingPanes.forEach((p) => panes.add(p));
    }
    store.remove(key);
  }
  return { crashed, workingPanes: [...panes], pendingKeys };
}

/** localStorage を KVStore として使う。 */
export function localStorageKV(): KVStore {
  return {
    keys: () => {
      const out: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) out.push(k);
      }
      return out;
    },
    get: (k) => localStorage.getItem(k),
    set: (k, v) => localStorage.setItem(k, v),
    remove: (k) => localStorage.removeItem(k),
  };
}

// ── この起動の印を、終わる直前に外す（ふつうの終了の記録を通らない終わり方のため）──
// Windows の自動更新は終了処理（RunEvent::Exit）を通らずにプロセスを入れ替える（lib/tauri.ts の注記）。
// そのままだと次の起動で「途中で止まった」と誤って出るので、更新を入れる直前にここを呼ぶ。
let ownLaunchId: string | null = null;
let ownStopped = false;

/** WorkGuards が起動のときに自分の ID を知らせる */
export function registerOwnLaunch(id: string): void {
  ownLaunchId = id;
  ownStopped = false;
}

/** 自分の印を外し、以後は書き直さない。外した印があれば true */
export function clearOwnMarker(store: KVStore): boolean {
  ownStopped = true;
  if (!ownLaunchId) return false;
  try {
    const key = MARKER_PREFIX + ownLaunchId;
    const had = store.get(key) !== null;
    store.remove(key);
    return had;
  } catch {
    return false;
  }
}

/** 更新に失敗して動き続けるときに呼ぶ（次の書き直しで印が戻る） */
export function resumeOwnMarker(): void {
  ownStopped = false;
}

/** clearOwnMarker のあとは true（30秒ごとの書き直しを止める） */
export function ownMarkerStopped(): boolean {
  return ownStopped;
}

/** 前の会話を本人が選んで開くためのコマンド（自動で最新を開かない）。対応していない CLI は null。 */
export function resumePickerCommand(cliId: string | undefined): string | null {
  switch (cliId) {
    case "claude":
    case undefined:
      return "claude --resume";
    case "codex":
      return "codex resume";
    default:
      return null;
  }
}
