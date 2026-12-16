import type { WorktreeBase, WorktreeOptions } from "./worktree";
import { moduleMode } from "./worktree-modules";
import type { AppSettings } from "./types";

export type RemoteStart = {
  from: WorktreeBase;
  current: boolean;
  remote: string;
  branch: string;
  location: string;
};
export type FetchedStart = { plan: RemoteStart; commit: string };

// T3 Code 64fe9a63 apps/web/src/lib/chatThreadActions.ts の resolveNewDraftStartFromOrigin。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
// 作成しない会話では無効。今回の選択を優先し、従来の会話で勝手に通信しない。
export function startsFromOrigin(newWorktree: boolean, settings: Pick<AppSettings, "worktreeOrigin">, choice?: boolean) {
  return newWorktree && (choice ?? (settings.worktreeOrigin === true));
}

type Selection = Pick<AppSettings, "worktreePrefix" | "worktreeParent" | "worktreeOrigin" | "fastWorktreeCheckout" | "worktreeSubmodules">;
export function sameWorktreeSelection(latest: Selection | null, shown: Selection, options: WorktreeOptions) {
  return !!latest && (latest.worktreePrefix ?? "unicrew") === options.prefix &&
    (latest.fastWorktreeCheckout === true) === (shown.fastWorktreeCheckout === true) &&
    moduleMode(latest) === moduleMode(shown) && latest.worktreeParent === options.directory && (latest.worktreeOrigin === true) === (shown.worktreeOrigin === true);
}

const id = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export async function prepareRemoteStart(base: WorktreeBase | undefined, actions: {
  read: () => Promise<RemoteStart>;
  confirm: (plan: RemoteStart) => boolean | Promise<boolean>;
  fetch: (plan: RemoteStart) => Promise<string>;
  current: () => boolean;
}): Promise<FetchedStart | null> {
  const check = () => { if (!actions.current()) throw new Error("WORKTREE_REMOTE_CHANGED"); };
  check();
  const plan = await actions.read();
  check();
  if (!plan || !plan.from || !id.test(plan.from.commit) || !id.test(plan.location) || plan.current !== !base ||
      (base ? plan.from.reference !== base.reference || plan.from.commit !== base.commit :
        !plan.from.reference.startsWith("refs/heads/")) ||
      !/^[\w][\w.-]{0,99}$/.test(plan.remote) || !plan.branch || /[\p{Cc}\p{Cf}]/u.test(plan.branch + plan.from.reference)) {
    throw new Error("WORKTREE_REMOTE_CHANGED");
  }
  if (!await actions.confirm(plan)) return null;
  check();
  const commit = await actions.fetch(plan);
  check();
  if (!id.test(commit)) throw new Error("WORKTREE_REMOTE_CHANGED");
  return { plan, commit };
}
