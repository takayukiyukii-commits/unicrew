import type { AppSettings } from "./types";

export const moduleModes = ["none", "top-level", "recursive"] as const;
export type ModuleMode = typeof moduleModes[number];
export type ActiveMode = Exclude<ModuleMode, "none">;
export type ModulePlan = { head: string; location: string; present: boolean };
export type ModuleRequest = { mode: ActiveMode; plan: ModulePlan };
export type ModuleSetup = { mode: ActiveMode; complete: boolean };

export function isModuleMode(value: unknown): value is ModuleMode {
  return moduleModes.some((m) => m === value);
}

export function moduleMode(settings: Pick<AppSettings, "worktreeSubmodules">) {
  return isModuleMode(settings.worktreeSubmodules) ? settings.worktreeSubmodules : "none";
}

/** 接続の前に、作成するコミットの .gitmodules の有無だけを手元で確かめる。 */
export async function prepareModules(mode: ModuleMode, expected: string | undefined, actions: {
  current: () => boolean;
  read: () => Promise<ModulePlan>;
  confirm: (choice: ActiveMode, head: string) => boolean | Promise<boolean>;
}): Promise<ModuleRequest | null | undefined> {
  if (mode === "none") return;
  if (!actions.current() || !isModuleMode(mode)) throw new Error("WORKTREE_MODULES_CHANGED");
  const plan = await actions.read();
  if (!actions.current() || !plan || typeof plan.present !== "boolean" || !/^[0-9a-f]{64}$/.test(plan.location) ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(plan.head) || (expected !== undefined && plan.head !== expected)) {
    throw new Error("WORKTREE_MODULES_CHANGED");
  }
  if (plan.present && !await actions.confirm(mode, plan.head)) return null;
  if (!actions.current()) throw new Error("WORKTREE_MODULES_CHANGED");
  return { mode, plan };
}

/** フォルダ作成後の取得失敗では、作った場所を見失わず、準備済みとも扱わない。 */
export function moduleResult(request: ModuleRequest | undefined, result?: ModuleSetup): ModuleSetup | undefined {
  if (!request?.plan.present) return;
  return { mode: request.mode, complete: result?.mode === request.mode && result.complete === true };
}
