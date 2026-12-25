import { markText } from "../agent-marks";
import type { Locale } from "../i18n";
import { ALL_PROVIDERS } from "../provider-registry";
import { agentTitle } from "./agents";
import { officeT } from "./i18n";

/** 失敗の種類。会話の行に残し、次の一手のボタンを選ぶのに使う。missing は CLI が無いとき。 */
export type FailureKind = "login" | "limit" | "network" | "model" | "missing";

/** Claude の返事の失敗「claude_error:種類:HTTP の番号:元の文」。src-tauri/src/providers/stream_parser.rs が付ける。 */
const claudeError = (message: string) => /^claude_error:([a-z_]*):(\d*):([\s\S]*)$/.exec(message);

export function failureKind(message: string): FailureKind | undefined {
  const claude = claudeError(message);
  if (claude) {
    const [, error, status, text] = claude;
    // 入れた API キーの間違いは、ログインし直しても直らない
    if (error === "authentication_failed") return /api key/i.test(text) ? undefined : "login";
    if (error === "model_not_found") return "model";
    // 混雑で一時的に断られただけなら、枠は残っている
    if (error === "rate_limit") return /temporar|not your usage limit/i.test(text) ? undefined : "limit";
    // 相手から番号が返っていれば、ネットにはつながっている
    return !status && (error === "server_error" || error === "unknown" && /\bAPI\b/.test(text)) &&
      /connect|timed? ?out|internet|network|\bdns\b|ECONN|ENOTFOUND|EAI_/i.test(text) ? "network" : undefined;
  }
  if (/ANTIGRAVITY_LOGIN_NEEDED|^gemini_login_error$|PI_LOGIN_FAILED|PI_NO_MODEL/.test(message) || signedOutOf(message)) return "login";
  if (message.includes("PI_LIMIT_FAILED") || message === "ACP_LIMIT_FAILED") return "limit";
  return /ACP_(MODEL_MISMATCH|SELECTION_UNAVAILABLE)/.test(message) ? "model" : undefined;
}

/** ログインしていない ACP の AI。「kimi ACP error: …」の形で届く。 */
const signedOutOf = (message: string) => /^(?:session error: )?([\w-]+) ACP error: [\s\S]*"LOGIN_NEEDED"/.exec(message)?.[1];

/** AI の起動や接続、返事の失敗のうち、次にすることを案内できるもの。limitShown は、枠が戻る時刻の案内がもう出ているとき。印は src-tauri/src/providers の antigravity.rs・acp_transport/conversation.rs と同じ文字。 */
/** どの AI で動くかを起動のときに決める AI。外へ送るのを断って止まったら、次は起動からやり直す（Ollama を起動して頼み直せるように）。 */
export function restartsAfterRefusal(provider: string, subtype: string): boolean {
  return provider === "opencode" && subtype === "interrupted";
}

export function agentFailure(message: string, locale: Locale, limitShown = false): string | undefined {
  if (message === "BACKGROUND_DISCONNECTED") return officeT("providerTask.lost", locale);
  // 送ったあとに結果も失敗も無いまま番が終わった（src-tauri の forward_events が付ける印）
  if (message === "TURN_ENDED_SILENTLY") return officeT("engine.endedSilently", locale);
  const claude = claudeError(message);
  if (claude) {
    const kind = failureKind(message);
    const raw = (claude[3].trim() || claude[1]).replaceAll("Claude Code", "Claude");
    const detail = raw.length > 300 ? raw.slice(0, 300) + "…" : raw;
    if (!kind || kind === "missing") return officeT("engine.resultError", locale, { detail });
    return officeT(kind === "limit" && limitShown ? "engine.claudeLimitShown" : `engine.claude.${kind}`, locale) +
      "\n" + officeT("engine.claudeDetail", locale, { detail });
  }
  // 見分けられない ACP の失敗「acp_error:元の文」。短くして鍵を伏せてある（acp_transport/conversation.rs）
  if (message.startsWith("acp_error:")) return officeT("engine.resultError", locale, { detail: message.slice("acp_error:".length) });
  if (message.includes("ANTIGRAVITY_LOGIN_NEEDED")) return officeT("engine.antigravityLogin", locale);
  if (message.includes("ANTIGRAVITY_UPDATE_NEEDED")) return officeT("engine.antigravityUpdate", locale);
  if (message === "gemini_login_error") return officeT("engine.geminiLogin", locale);
  if (message === "gemini_update_error") return officeT("engine.geminiUpdate", locale);
  if (message === "gemini_untrusted_error") return officeT("engine.geminiUntrusted", locale);
  if (message.includes("ACP_NO_ANSWER")) return officeT("engine.noAnswer", locale);
  if (message.includes("ACP_SELECTION_UNAVAILABLE")) return officeT("engine.modelUnavailable", locale);
  if (message.includes("OPENCODE_REVIEW_UNAVAILABLE")) return officeT("engine.opencodeReview", locale);
  if (message.includes("OPENCODE_STAYS_HERE")) return officeT("engine.opencodeStaysHere", locale);
  if (message.includes("ACP_PERMISSION_UNAVAILABLE")) return officeT("engine.permissionUnavailable", locale);
  if (message.includes("ACP_MODEL_MISMATCH")) return officeT("engine.localModelMissing", locale);
  const signedOut = signedOutOf(message);
  if (signedOut) {
    const name = agentTitle(signedOut === "codex-acp" ? "codex" : signedOut, signedOut);
    const command = ALL_PROVIDERS.find((p) => p.id === signedOut)?.loginCommand;
    // Qwen Code は開いただけではログインの操作が出ないことがある
    return command ? officeT(signedOut === "qwen" ? "engine.loginAuth" : "engine.loginCommand", locale, { name, command }) : officeT("engine.loginNeeded", locale, { name });
  }
  return markText(message, locale) ?? undefined;
}
