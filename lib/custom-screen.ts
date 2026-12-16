// 自分で作った画面で開く設定（追補655）。選ぶ・調べる・確かめるはすべて Rust（src-tauri/src/custom_screen.rs）が行い、場所は渡さない。
import { isTauri } from "./tauri";

export type ScreenStatus = {
  supported: boolean;
  /** いま自分の画面で開いているか。 */
  active: boolean;
  /** none＝用意なし、ready＝次に開くとき選べる、stale＝用意はあるが版や写しが合わず使えない。 */
  saved: "none" | "ready" | "stale";
  source: string;
};

const UNSUPPORTED: ScreenStatus = { supported: false, active: false, saved: "none", source: "" };

export async function screenStatus(): Promise<ScreenStatus> {
  if (!isTauri()) return UNSUPPORTED;
  const { invoke } = await import("@tauri-apps/api/core");
  return await invoke<ScreenStatus>("custom_screen_status");
}

/** フォルダを選んで確かめるまで待つ。途中でやめたときは、前と同じ状態が返る。 */
export async function chooseScreen(english: boolean): Promise<ScreenStatus> {
  const { invoke } = await import("@tauri-apps/api/core");
  return await invoke<ScreenStatus>("custom_screen_choose", { english });
}

export async function removeScreen(): Promise<ScreenStatus> {
  const { invoke } = await import("@tauri-apps/api/core");
  return await invoke<ScreenStatus>("custom_screen_remove");
}

const KNOWN = ["noIndex", "mark", "link", "outside", "own", "size", "busy"];

/** 失敗の符号を、出す文のキーと差し込みに変える。「version:0.9.0」だけは相手の版が付く。 */
export function screenError(error: unknown): { key: string; theirs?: string } {
  const [code, theirs] = String(error).split(":", 2);
  if (code === "version" && theirs) return { key: "customScreen.error.version", theirs };
  return { key: `customScreen.error.${KNOWN.includes(code) ? code : "read"}` };
}
