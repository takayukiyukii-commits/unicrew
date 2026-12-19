/**
 * 使える AI を調べる（2026-12-13 段1）。今ある状態取得だけを使う（新しい Rust のコマンドは足さない）。
 * 調べるのに失敗した AI は unknown（使えると読まない）。
 */
import { savedCodexPlace } from "./office/codex-place";
import { observeVersion } from "./device-notices";
import { statusReader } from "./provider-refresh";
import { loadSettings } from "./storage";
import { acpCliStatus, antigravityStatus, claudeStatus, codexStatus, geminiStatus, getApiKeyState, type AcpCliProvider } from "./tauri";
import { anySetUp, assessProvider, geminiLogin, PROVIDERS, type ProviderAssessment, type ProviderId, type ProbeResult, type ProviderState } from "./provider-registry";
import type { Provider } from "./types";

// 起動時の確認と「プロジェクトを始める」の窓が重なっても、同じ AI の確認は1回で済ませる。
const shared = statusReader();

async function probe(id: ProviderId, read?: ReturnType<typeof statusReader>): Promise<ProbeResult | null> {
  try {
    switch (id) {
      case "claude": {
        const s = await (read ? read("claude", claudeStatus) : claudeStatus());
        return { installed: s.installed, loggedIn: s.logged_in, version: s.version };
      }
      case "codex": {
        const s = await (read ? read("codex", codexStatus) : codexStatus());
        return { installed: s.installed, loggedIn: s.logged_in, version: s.version };
      }
      case "gemini": {
        const s = await (read ? read("gemini", geminiStatus) : geminiStatus());
        return { installed: s.installed, loggedIn: geminiLogin(s), version: s.version };
      }
      case "antigravity": {
        const s = await (read ? read("antigravity", antigravityStatus) : antigravityStatus());
        return { installed: s.installed, loggedIn: s.logged_in, version: s.version };
      }
      default: {
        const check = () => acpCliStatus(id as AcpCliProvider);
        const s = await (read ? read(id, check) : check());
        return { installed: s.installed, version: s.version };
      }
    }
  } catch {
    return null;
  }
}

/** 全部の AI を調べる（はじめの準備・設定の一覧用）。 */
export async function probeAllProviders(read?: ReturnType<typeof statusReader>): Promise<ProviderAssessment[]> {
  const results = await Promise.all(PROVIDERS.map(async (p) => assessProvider(p.id, await probe(p.id, read))));
  return results;
}

/**
 * 起動のたびの「準備が足りない」判定（R13）。Claude だけを見ず、1つでも準備が済んだ AI があれば true。
 * 速さのため、よく使う3つを先に見て、どれも無いときだけ他を調べる。
 * codexInWsl は、WSL で動かす Codex も数えるか（前のチャットは WSL の Codex を使えないので数えない）。
 */
export async function anyProviderSetUp(codexInWsl = false): Promise<boolean> {
  if (codexInWsl && savedCodexPlace() !== undefined) return true;
  const first: readonly ProviderId[] = ["claude", "codex", "gemini"];
  const core = await Promise.all(first.map(async (id) => assessProvider(id, await probe(id, shared))));
  core.forEach(observeVersion);
  if (anySetUp(core)) return true;
  const rest = await Promise.all(
    PROVIDERS.filter((p) => !first.includes(p.id)).map(async (p) => assessProvider(p.id, await probe(p.id, shared))),
  );
  rest.forEach(observeVersion);
  return anySetUp(rest);
}

/** 新しい会話で選ぶ AI の状態。WSL の Codex と API キーの Claude は、この PC のログインが無くても使える。 */
export async function probeForChat(id: Provider): Promise<ProviderState> {
  const info = PROVIDERS.find((p) => p.id === id);
  if (!info) return "unknown";
  if (id === "codex" && savedCodexPlace() !== undefined) return "ready";
  const check = assessProvider(info.id, await probe(info.id, shared));
  observeVersion(check);
  const { state } = check;
  if (id === "claude" && state === "needs_login" && loadSettings().authMode === "apikey" && await getApiKeyState().catch(() => null)) return "ready";
  return state;
}
