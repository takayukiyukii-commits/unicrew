// AI 一覧の正本はこのファイルの registry。新しい AI はそこに1行追加する。
// 型と画面の一覧は自動で作る。会話だけ名前や並びが異なる場合は label と chatOrder で指定する。
/**
 * 使える AI の一覧と、版の下限の検査（親の計画 4章 A・B／段1）。
 *
 * - AI ごとの情報（名前・カテゴリ・次にやること・版の下限・既知の不具合の版）はこの表1つに持つ。
 *   画面・検査・設定の検索はここから作る（手書きの一覧を増やさない）
 * - 判定は今ある状態取得（claudeStatus・codexStatus・geminiStatus・acpCliStatus）の結果だけを使う。
 *   ログイン情報・トークンは読まない（AGENTS.md の約束）
 * - 🚨 下限は**実機で確かめた値だけ**書く。確かめていない AI は下限なし（推測で古いと言わない）
 */

import { compare } from "./semver-mini";
import type { ProviderCategory } from "./providerCategories";

/** 状態の取り方。core＝専用の状態取得（ログインまで分かる）／acp＝入っているかと版だけ分かる。 */
export type StatusSource = "core" | "acp";

interface ProviderEntry<Id extends string, Mark extends string> {
  mark?: Mark;
  id: Id;
  color: string;
  label?: string;
  chatOrder?: number;
  hidden?: boolean;
  /** 画面に出す名前（製品名なので訳さない）。 */
  name: string;
  category: ProviderCategory;
  source: StatusSource;
  /** CLI 全体の下限（これより古いと UNICREW から動かせない）。確かめた値だけ。 */
  minVersion?: string;
  minReasonKey?: string;
  /**
   * 機能ごとの下限（これより古いと、その機能だけ使えない。AI 自体は使える）。
   * 2026-12-13 Codex の見直し R5：Claude 2.1.246 は「許可を UNICREW の画面で受ける」機能の下限で、
   * ターミナルで使う分には関係ない。だから「使える数」からは引かない。
   */
  featureFloors?: { version: string; reasonKey: string }[];
  /** 既知の不具合がある版（ちょうどこの版なら止める）。 */
  badVersions?: { version: string; reasonKey: string }[];
  /** ログインの次の一手として本人が打つコマンド（CLI の公式のもの）。画面の中で済むものは書かない。 */
  loginCommand?: string;
  /** 設定からログアウトできるか。命令は src-tauri/src/provider_account.rs の logout_command（試験で突き合わせる）。 */
  canLogout?: boolean;
  /** AI に残っている会話を探せるか。起動は src-tauri/src/providers/acp_transport/launch.rs の command（試験で突き合わせる）。 */
  savedSessions?: boolean;
  /**
   * 「毎回聞く」でも、UNICREW へ許可を求めずに書き換えやコマンドを進める AI（2026-12-16 各 AI の公式のソースと説明で確認）。
   * - true：AI 自身の既定で求めないことがある。
   * - "sometimes"：版・フォルダの信頼・OS しだいで求めないことがある。OpenCode の編集は都度確認に下げるが、独自の拡張機能の処理まで保証しない。
   * 起動の指定を変えたら、ここも変える。接続先自身の許可設定がある場合に注意する。
   */
  actsUnasked?: true | "sometimes";
  /** はじめの準備で、未導入でも前に出すか（Claude だけ）。 */
  alwaysShow?: boolean;
}

/**
 * AI の表。並びは画面の既定の並び（使えるものが前に出る並べ替えは画面側でする）。
 * - Claude の機能の下限 2.1.246：これより古いと、AI が道具を使うときの許可を UNICREW の画面で受けられない
 *   （src-tauri/src/providers/claude.rs の MIN_VERSION_FOR_STDIO_PERMISSION_PROMPT・2026-09-01 実測。
 *    同じ下限で会話の中にも更新の案内が出る。🚨 変えるときは2か所一緒に＝試験で突き合わせている）
 * - ログインのコマンドは lib/i18n.ts の各 AI の説明に書かれているもの（CLI 側の公式の手順）
 */
function defineProviders<Id extends string, Mark extends string>(rows: ProviderEntry<Id, Mark>[]) {
  return rows;
}

const registry = defineProviders([
  { id: "claude", name: "Claude", mark: "Sparkles", color: "#dd6b20", category: "claude_family", source: "core", featureFloors: [{ version: "2.1.246", reasonKey: "providers.minReason.claudePermission" }], alwaysShow: true },
  { id: "codex", name: "Codex", mark: "Orbit", color: "#10a37f", category: "openai_family", source: "core", actsUnasked: "sometimes" },
  { id: "gemini", name: "Gemini", mark: "Gem", color: "#4285f4", category: "google_family", source: "core" },
  { id: "antigravity", name: "Antigravity", mark: "WandSparkles", color: "#4285f4", category: "google_family", source: "core", loginCommand: "agy login", canLogout: true, actsUnasked: "sometimes" },
  { id: "goose", name: "Goose", mark: "Feather", color: "#7c3aed", category: "open_local", source: "acp", savedSessions: true, actsUnasked: "sometimes" },
  { id: "opencode", name: "OpenCode", mark: "Braces", color: "#7c3aed", category: "open_local", source: "acp", loginCommand: "opencode auth login", savedSessions: true, actsUnasked: "sometimes" },
  { id: "codex-acp", name: "Codex ACP", mark: "Layers", label: "Codex-ACP", color: "#10a37f", category: "openai_family", source: "acp", loginCommand: "codex login", canLogout: true, savedSessions: true, actsUnasked: "sometimes" },
  { id: "kiro", name: "Kiro", mark: "Ghost", color: "#7c3aed", category: "open_local", source: "acp", loginCommand: "kiro-cli login", savedSessions: true, actsUnasked: "sometimes" },
  { id: "qwen", name: "Qwen Code", mark: "Flower2", label: "Qwen", color: "#a855f7", category: "open_local", source: "acp", loginCommand: "qwen", savedSessions: true },
  { id: "kimi", name: "Kimi", mark: "Moon", color: "#06b6d4", category: "open_local", source: "acp", loginCommand: "kimi login", savedSessions: true, actsUnasked: "sometimes", featureFloors: [{ version: "2.0.0", reasonKey: "providers.minReason.kimiQuestions" }] },
  { id: "grok", name: "Grok", mark: "Zap", color: "#0f1419", category: "open_local", source: "acp", loginCommand: "grok login", canLogout: true, savedSessions: true },
  { id: "cursor", name: "Cursor", mark: "MousePointer2", color: "#374151", category: "open_local", source: "acp", loginCommand: "cursor-agent login", actsUnasked: "sometimes" },
  { id: "fx", name: "fx", mark: "SquareFunction", chatOrder: 3, color: "#374151", category: "open_local", source: "acp", loginCommand: "fx provider", savedSessions: true },
  { id: "muse", name: "Muse Code", mark: "Music", chatOrder: 2, color: "#374151", category: "open_local", source: "acp", loginCommand: "muse login", actsUnasked: "sometimes" },
  { id: "pi", name: "Pi", mark: "Pi", chatOrder: 1, color: "#374151", category: "open_local", source: "acp", loginCommand: "pi", minVersion: "0.99.0", minReasonKey: "providers.minReason.pi" },
]);

export type ProviderId = typeof registry[number]["id"];
export type ProviderInfo = typeof registry[number];
export const ALL_PROVIDERS: readonly ProviderInfo[] = registry;
export const HIDDEN_PROVIDERS: ReadonlySet<ProviderId> = new Set(registry.filter(p => p.hidden).map(p => p.id));

const chatOrder = [...registry].sort((a, b) => (a.chatOrder ?? 0) - (b.chatOrder ?? 0));
function byProvider<T>(value: (provider: ProviderInfo) => T) {
  return Object.fromEntries(chatOrder.map(p => [p.id, value(p)])) as Record<ProviderId, T>;
}
export const PROVIDER_LABELS = byProvider(p => p.label ?? p.name);
export const PROVIDER_COLORS = byProvider(p => p.color);
export const PROVIDER_CATEGORY = byProvider(p => p.category);
export const PROVIDER_MARK = byProvider(p => p.mark ?? "Bot");
export const SELECTABLE_PROVIDERS = chatOrder.map(p => p.id).filter(id => !HIDDEN_PROVIDERS.has(id));

/** 画面に出す AI。 */
export const PROVIDERS = ALL_PROVIDERS.filter((p) => !HIDDEN_PROVIDERS.has(p.id));

export function providerInfo(id: ProviderId): ProviderInfo {
  const p = ALL_PROVIDERS.find((x) => x.id === id);
  if (!p) throw new Error(`unknown provider: ${id}`);
  return p;
}

/** この担当のうち、許可を求めずに動く AI の名前（重なりは1つにする）。kind を渡さなければ、動くことがある AI も含める。 */
export function unaskedNames(staff: readonly { provider: string }[], kind?: true | "sometimes"): string[] {
  return ALL_PROVIDERS.filter((p) => p.actsUnasked && (!kind || p.actsUnasked === kind) && staff.some((s) => s.provider === p.id)).map((p) => p.name);
}

/** 状態取得の結果（core は logged_in まで、acp は installed と version だけ）。 */
export interface ProbeResult {
  installed: boolean;
  /** core だけ。undefined は「この画面からは分からない」、null は「確かめようとして分からなかった」。 */
  loggedIn?: boolean | null;
  version: string | null;
}

export type ProviderState =
  /** 入っていて、ログイン済みと確かめられた */
  | "ready"
  /** 入っている。ログインしているかは、この画面からは分からない（ACP の AI・ログインの記録だけがある Gemini） */
  | "installed"
  | "needs_login"
  | "not_installed"
  | "too_old"
  | "bad_version"
  /** 調べられなかった（取得に失敗した）。使えると読まない */
  | "unknown";

export interface ProviderAssessment {
  id: ProviderId;
  state: ProviderState;
  version: string | null;
  /** too_old・bad_version のときの理由の訳の鍵 */
  reasonKey?: string;
  /** too_old のときの必要な版 */
  minVersion?: string;
  /** 機能の下限に届いていないもの（AI 自体は使える）。帯に出す */
  outdatedFeatures?: { minVersion: string; reasonKey: string }[];
}

/** `2.1.252 (Claude Code)`・`codex-cli 0.130.0`・`v1.2.3` などから x.y.z を取り出す。取れなければ null。 */
export function parseVersion(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = raw.match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : null;
}

/**
 * Gemini にログインしているか。ログインの記録だけでは、使えるとも使えないとも言えない
 * （個人向けの Google ログインは 2026-06-18 に終わったが、記録のファイルは残る）。
 */
export function geminiLogin(s: { logged_in: boolean; has_api_key_env: boolean }): boolean | undefined {
  return s.has_api_key_env || (s.logged_in ? undefined : false);
}

/** 1つの AI の状態を決める。probe が null＝調べられなかった。 */
export function assessProvider(id: ProviderId, probe: ProbeResult | null): ProviderAssessment {
  const info = providerInfo(id);
  if (!probe) return { id, state: "unknown", version: null };
  if (!probe.installed) return { id, state: "not_installed", version: null };
  const version = parseVersion(probe.version);
  const bad = version ? info.badVersions?.find((b) => b.version === version) : undefined;
  if (bad) return { id, state: "bad_version", version, reasonKey: bad.reasonKey };
  if (info.minVersion) {
    // 下限があるのに版が読めないときは「古い」とも「新しい」とも言えない
    if (!version) return { id, state: "unknown", version: null };
    if (compare(version, info.minVersion) < 0) {
      return { id, state: "too_old", version, reasonKey: info.minReasonKey, minVersion: info.minVersion };
    }
  }
  const outdated = (info.featureFloors ?? [])
    .filter((f) => version !== null && compare(version, f.version) < 0)
    .map((f) => ({ minVersion: f.version, reasonKey: f.reasonKey }));
  const extra = outdated.length > 0 ? { outdatedFeatures: outdated } : {};
  if (info.source === "acp" || probe.loggedIn === undefined) return { id, state: "installed", version, ...extra };
  if (probe.loggedIn === null) return { id, state: "unknown", version, ...extra };
  return { id, state: probe.loggedIn ? "ready" : "needs_login", version, ...extra };
}

/**
 * 「使える」と言ってよいか。確かめられた ready だけ（Codex の見直し R6）。
 * installed（入っているがログインは分からない）は数えない。
 */
export function isUsable(state: ProviderState): boolean {
  return state === "ready";
}

/**
 * 準備がひととおり済んでいるか（起動のたびの「準備が足りない」判定に使う＝R13）。
 * ready に加えて、ログインを確かめられない ACP の installed も含める（他の AI の導入を求めない）。
 * 🚨 画面の「使える AI」の数（isUsable＝ready だけ）とは基準が違う。わざと（2026-12-13 実装の監査で確認）。
 *    ACP 系はログインしているかを外から確かめられないので、入っているだけで毎回準備の画面を出すと、
 *    その AI だけを使う人が起動のたびに止められる。数は「確かめられたもの」、起動の判定は「止めない」側に倒す
 */
export function isSetUp(state: ProviderState): boolean {
  return state === "ready" || state === "installed";
}

/** 直す必要があるか（帯を出す対象）。機能の下限に届いていないものも含む。 */
export function needsAttention(a: ProviderAssessment): boolean {
  return a.state === "too_old" || a.state === "bad_version" || a.state === "needs_login" || (a.outdatedFeatures?.length ?? 0) > 0;
}

/**
 * はじめの準備で前に出す AI。使えるもの・直すもの・alwaysShow（Claude）だけ。
 * 並び：直すもの → 使えるもの → まだのもの（表の並びを保つ）。
 */
export function frontProviders(list: ProviderAssessment[]): ProviderAssessment[] {
  const rank = (a: ProviderAssessment): number => {
    if (needsAttention(a)) return 0;
    if (isSetUp(a.state)) return 1;
    return 2;
  };
  return list
    .filter((a) => isSetUp(a.state) || needsAttention(a) || providerInfo(a.id).alwaysShow)
    .map((a, i) => ({ a, i }))
    .sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i)
    .map((x) => x.a);
}

/** 「2つ使えます」の数（確かめられたものだけ）。 */
export function usableCount(list: ProviderAssessment[]): number {
  return list.filter((a) => isUsable(a.state)).length;
}

/** 1つでも準備が済んだ AI があるか（起動のたびの判定。Claude だけを見ない＝R13）。 */
export function anySetUp(list: ProviderAssessment[]): boolean {
  return list.some((a) => isSetUp(a.state));
}
