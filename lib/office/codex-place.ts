import { mcpSession } from "../agent-mcp";
import { skillList } from "../agent-skills";
import { subscribeSettings } from "../settings-store";
import { loadSettings } from "../storage";
import type { AppSettings } from "../types";
import type { Office } from "./types";

/** Codex を動かす WSL の名前の決まり。src-tauri/src/wsl.rs の valid_name と同じ。 */
export function isPlaceName(value: unknown): value is string {
  return typeof value === "string" && value.length <= 100 && value !== "." && value !== ".." &&
    /^[\p{Alphabetic}\p{N}_.](?:[\p{Alphabetic}\p{N}_. -]*[\p{Alphabetic}\p{N}_.-])?$/u.test(value);
}

/** 会話の画面の Codex を動かす場所。undefined はこの PC。読めない値で黙って PC で動かさないよう、placeBlock が送信を止める。 */
export function codexPlaceFor(provider: string | undefined, value: unknown): string | undefined {
  return provider === "codex" && isPlaceName(value) ? value : undefined;
}

/** unread は、固定したモデルを WSL の Codex で確かめられなかったとき（画面が足す。placeBlock は返さない）。 */
export type PlaceBlock = "invalid" | "tools" | "skills" | "mcp" | "worktree" | "wslFolder" | "unread";

/** WSL の Codex では動かせない組み合わせ。送る前に止めて、理由を出す。 */
export function placeBlock(settings: Pick<AppSettings, "codexWsl" | "conversationTools">, provider: string | undefined,
  office: Pick<Office, "workspace" | "worktree">): PlaceBlock | null {
  if (provider !== "codex" || settings.codexWsl === undefined) return null;
  if (!isPlaceName(settings.codexWsl)) return "invalid";
  // 道具とスキルは、Windows の実行ファイルと場所を Codex に渡す作り
  if (settings.conversationTools === true) return "tools";
  if (skillList(office, provider)?.length) return "skills";
  const servers = mcpSession(office, provider);
  if (servers?.disabled.length || servers?.extra.length) return "mcp";
  // 作業場所の .git には Windows の場所が書いてあり、Linux の git では読めない
  if (office.worktree) return "worktree";
  if (/^[\\/]{2}(?:\?[\\/]UNC[\\/])?wsl(?:\.localhost|\$)[\\/]/i.test(office.workspace ?? "")) return "wslFolder";
  return null;
}

/** 保存してある場所。設定を受け取らない画面（モデルの一覧など）が使う。 */
export const savedCodexPlace = () => codexPlaceFor("codex", loadSettings().codexWsl);

export function watchCodexPlace(refresh: () => void) {
  const stop = subscribeSettings(refresh);
  window.addEventListener("storage", refresh);
  return () => {
    stop();
    window.removeEventListener("storage", refresh);
  };
}
