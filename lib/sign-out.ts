import { workingClis } from "./pane-work-state";

/** 同じログインを使う AI（src-tauri/src/provider_account.rs の in_use と同じ組）。ターミナルの CLI の id も同じ名前。 */
function sharing(provider: string): string[] {
  return provider === "codex-acp" ? ["codex-acp", "codex"] : [provider];
}

/** アプリの中のターミナルで、同じログインの CLI が作業中か。 */
export function workingInTerminal(provider: string): boolean {
  const working = workingClis();
  return sharing(provider).some((id) => working.includes(id));
}

/** その AI の手の空いた接続を止める。前のログインの接続を残したら false。 */
type Close = (providers: readonly string[]) => Promise<boolean>;
const closers = new Set<Close>();

/** 接続を持つ画面が、ログアウトの知らせを受け取る。戻り値で外す。 */
export function onSignOut(close: Close): () => void {
  closers.add(close);
  return () => { closers.delete(close); };
}

/** ログアウトの後に呼ぶ。つながったままの AI は、前のログインで答え続けることがある。 */
export async function closeSignedOut(provider: string): Promise<boolean> {
  const done = await Promise.all([...closers].map((close) => close(sharing(provider)).catch(() => false)));
  return done.every(Boolean);
}
