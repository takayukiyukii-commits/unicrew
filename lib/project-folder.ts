async function invoke<T>(command: string, args: Record<string, string>) {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

/** 名前から作るフォルダの場所。まだ何も作らない。 */
export const planProjectFolder = (name: string) => invoke<string>("plan_project_folder", { name: name.normalize("NFC") });

/** planProjectFolder が返した場所と同じ所にだけ作る。 */
export const createProjectFolder = (name: string, path: string) =>
  invoke<string>("create_project_folder", { name: name.normalize("NFC"), path });
