import type { StaffRuntime } from "./types";

/** CLIが持つ全件一覧。引数・出力を含めず、接続を閉じたら捨てる。 */
export type ProviderTask = { id: string; run: string | null; command: boolean; ambient: boolean };
export type LiveProviderTask = ProviderTask & { wait?: "working" | "user" | "released" };

/** 同じ番号でも再実行した場合には、以前の待ち方を引き継がない。 */
export function currentTasks(previous: StaffRuntime["providerTasks"], tasks: ProviderTask[]) {
  if (!tasks.length) return undefined;
  const before = new Map(previous?.map(task => [task.id, task]));
  return tasks.map(({ id, run, command, ambient }): LiveProviderTask => {
    const old = before.get(id);
    const wait = old?.command && command && old.run === run ? old.wait : undefined;
    return { id, run, command, ambient, ...(wait ? { wait } : {}) };
  });
}

export function activeTask(task: LiveProviderTask): boolean {
  return task.wait === "working" || task.wait === "user" || !task.ambient;
}

export function hasProviderWork(state: StaffRuntime | undefined): boolean {
  return !!state?.providerTasks?.some(activeTask);
}

/** 裏の処理が終わると CLI が同じ依頼に続けて返事を出すため、最初の報告で仕事を閉じない。 */
export function needsProviderResult(state: StaffRuntime | undefined): boolean {
  return !!state?.providerTasks?.some(task => task.wait !== "released" && activeTask(task));
}
