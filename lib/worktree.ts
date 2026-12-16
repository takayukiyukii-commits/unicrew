/** 新しい会話に使う場所。設定の変更で既存の作業場所は動かさない。 */
export type WorktreeBase = { reference: string; commit: string };
export type WorktreeOptions = {
  directory?: string;
  prefix?: string;
  name?: string;
  base?: WorktreeBase;
  /** 今回だけ設定を変更する場合に指定。通信は確認画面の後だけ。 */
  fromRemote?: boolean;
  parallelCheckout?: boolean;
  submodules?: import("./worktree-modules").ModuleMode;
};

export function validBranchPart(value: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/.test(value) && !/^(con|nul|prn|aux|com[1-9]|lpt[1-9])$/i.test(value);
}

export function worktreeBranch(id: string, options: WorktreeOptions): string {
  const parts = [options.prefix ?? "unicrew", id.slice(0, 24), options.name ?? "chat"];
  if (!parts.every(validBranchPart)) throw new Error("BAD_BRANCH_NAME");
  return parts.join("/");
}

export function baseName(base: WorktreeBase): string {
  return base.reference.replace(/^refs\/(heads|remotes)\//, "");
}
