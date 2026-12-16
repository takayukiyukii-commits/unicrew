/** ターミナルを起動できなかった理由を、画面に出す文にする */
type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** 失敗から理由の文だけを取り出す（"Error: " の頭は付けない） */
export function failureText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).trim();
}

/**
 * 理由が記号（PTY_BUSY など）のときは、決めた文に置きかえる。
 * 読める文（AI の部屋の守りを確かめられなかった、など）は、直し方が書いてあるのでそのまま見せる。
 */
export function startFailure(error: unknown, task: boolean, t: Translate): string {
  const reason = failureText(error);
  if (task && reason.includes("PTY_DIRECTORY")) return t("terminal.taskFolderMissing");
  if (/^[A-Z]+_BUSY$/.test(reason)) return t("terminalDock.startBusy");
  if (!reason || /^[A-Z][A-Z0-9_]+$/.test(reason)) return t("terminalDock.startError");
  return t("terminalDock.startErrorReason", { reason });
}
