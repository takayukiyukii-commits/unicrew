// 認証で保留するのは、既に開始した仕事の応答だけ。送信の可否は再開時にもRust側が判定する。
// 画面の再表示と同じ有効性判定を使う。待機中の本文や権限を保存・通知しない。
type Pending = { owner: object; sid: string; finish: (resume: boolean) => void };
const waiting = new Set<Pending>();
let recheck: (() => void) | undefined;
let locked = false;

export function desktopRequired(error: unknown): boolean {
  return (error instanceof Error ? error.message : error) === "DESKTOP_SIGN_IN_REQUIRED";
}

export function observeDesktop(check: () => void) {
  recheck = check;
  return () => {
    if (recheck !== check) return;
    recheck = undefined;
    locked = false;
    for (const reply of waiting) reply.finish(false);
  };
}

export function desktopStatus(open: boolean): void {
  locked = !open;
  if (open) for (const reply of waiting) reply.finish(true);
}

export function abandonReplies(owner: object, sid?: string): void {
  for (const reply of waiting) {
    if (reply.owner === owner && (!sid || reply.sid === sid)) reply.finish(false);
  }
}

// 通常時には待ちも追加のIPCも挟まない。期限直後にRustの入口で拒否された場合だけ再照合する。
export function desktopWait(owner: object, sid: string, denied = false): Promise<boolean> | undefined {
  if (!recheck || (!locked && !denied)) return;
  const pending = new Promise<boolean>(resolve => {
    const reply = {owner, sid, finish(resume: boolean) { waiting.delete(reply); resolve(resume); }};
    waiting.add(reply);
  });
  if (denied && !locked) {
    locked = true;
    recheck();
  }
  return pending;
}
