/**
 * ペインごとの「AI が作業中か」（2026-12-13 段1・Codex の見直し R10）。
 *
 * - Claude Code はタイトルの合図で、作業の始まりと止まり（確認待ちを含む）が確かに分かる
 * - 他の AI は出力からの推定。最後の出力から INFER_MS 以内なら作業中と読む（推定）
 * - 眠らせない機能（keep-awake）と、落ちたあとの再開の印（crash-resume）の両方がここを読む
 */

/** 設計 R10：出力からの推定は「最後の出力から60秒」まで作業中と読む（出力しない長い処理は外れることがある） */
export const INFER_MS = 60_000;

type PaneState =
  | { by: "title"; working: boolean }
  | { by: "output"; lastOutput: number };

export class PaneWorkState {
  private panes = new Map<string, PaneState>();

  /** Claude のタイトルで作業が始まった */
  titleStart(key: string): void {
    this.panes.set(key, { by: "title", working: true });
  }

  /** Claude のタイトルで止まった（終わり・確認待ち） */
  titleStop(key: string): void {
    this.panes.set(key, { by: "title", working: false });
  }

  /** AI のペインに出力が来た。タイトルで分かるペインは出力では判断しない */
  output(key: string, now: number): void {
    const cur = this.panes.get(key);
    if (cur?.by === "title") return;
    this.panes.set(key, { by: "output", lastOutput: now });
  }

  /** タイトルの合図が来るペインだと分かった（これ以降は出力で判断しない） */
  markTitleAware(key: string): void {
    const cur = this.panes.get(key);
    if (cur?.by !== "title") this.panes.set(key, { by: "title", working: false });
  }

  forget(key: string): void {
    this.panes.delete(key);
  }

  isWorking(key: string, now: number): boolean {
    const s = this.panes.get(key);
    if (!s) return false;
    return s.by === "title" ? s.working : now - s.lastOutput < INFER_MS;
  }

  workingKeys(now: number): string[] {
    return [...this.panes.keys()].filter((k) => this.isWorking(k, now));
  }

  anyWorking(now: number): boolean {
    return this.workingKeys(now).length > 0;
  }
}

/** 作業中のペインの CLI を、ターミナルの外（設定のログアウト）からも聞けるようにする。 */
let readClis: () => string[] = () => [];
export function shareWorkingClis(read: () => string[]): () => void {
  readClis = read;
  return () => { if (readClis === read) readClis = () => []; };
}
export function workingClis(): string[] {
  return readClis();
}

/** 設定（どちらも既定オン。"0" のときだけ切れている） */
export const KEEP_AWAKE_KEY = "unicrew.keepAwake";
export const CRASH_RESUME_KEY = "unicrew.crashResume";

export function readOnByDefault(key: string): boolean {
  try {
    return localStorage.getItem(key) !== "0";
  } catch {
    return true;
  }
}

export function writeOnOff(key: string, on: boolean): boolean {
  try {
    localStorage.setItem(key, on ? "1" : "0");
    return true;
  } catch {
    return false;
  }
}
