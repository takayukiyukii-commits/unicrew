import { t } from "./i18n";
import type { Provider } from "./types";

export type SlashCommandCategory = "basic" | "dev" | "config" | "info";

export interface SlashCommandDef {
  /** 実際にCLIへ送られる文字列（例: "/clear"）。引数を受けるものは末尾スペース付き。 */
  command: string;
  /** プルダウンに出す日本語ラベル（先頭の絵文字＋短い動詞）。 */
  label: string;
  /** ホバー時に出す日本語の詳しい説明（1〜2行）。 */
  description: string;
  /** どのCLIで効くか。両方なら ["claude","codex"]。 */
  providers: Provider[];
  category: SlashCommandCategory;
  /**
   * 引数を要求するコマンドは true。textareaに挿入後、末尾にカーソルを置いて
   * ユーザーに続きを書いてもらう想定（送信は手動）。
   */
  takesArgs?: boolean;
}

export const SLASH_COMMAND_CATEGORIES: Record<SlashCommandCategory, string> = {
  get basic() { return t("slash.category.basic"); },
  get dev() { return t("slash.category.dev"); },
  get config() { return t("slash.category.config"); },
  get info() { return t("slash.category.info"); },
};

/**
 * UNICREWの送信エリアから挿入できるスラッシュコマンド一覧。
 *
 * 注: UNICREW は claude / codex CLI を headless stream-json モードで呼ぶため、
 * 一部のスラッシュコマンドはCLI側で解釈されず、AI（モデル本体）への
 * 「お願い」として届く挙動になることがある。それでも自然言語の指示として
 * モデルが拾ってくれるため、ワークフロー短縮として実用に足る。
 */
export const SLASH_COMMANDS: SlashCommandDef[] = [
  // ── 基本操作 ──
  {
    command: "/clear",
    get label() { return t("slash.command.clear.label"); },
    get description() { return t("slash.command.clear.description"); },
    providers: ["claude", "codex"],
    category: "basic",
  },
  {
    command: "/compact",
    get label() { return t("slash.command.compact.label"); },
    get description() { return t("slash.command.compact.description"); },
    providers: ["claude", "codex"],
    category: "basic",
  },
  {
    command: "/new",
    get label() { return t("slash.command.new.label"); },
    get description() { return t("slash.command.new.description"); },
    providers: ["codex"],
    category: "basic",
  },

  // ── 開発支援 ──
  {
    command: "/監査 ",
    get label() { return t("slash.command.監査.label"); },
    get description() { return t("slash.command.監査.description"); },
    providers: [
      "claude",
      "codex",
      "gemini",
      "antigravity",
      "goose",
      "opencode",
      "codex-acp",
      "kiro",
      "qwen",
      "kimi",
      "grok",
      "cursor",
      "pi",
      "muse",
      "fx",
    ],
    category: "dev",
    takesArgs: true,
  },
  {
    command: "/side ",
    get label() { return t("slash.command.side.label"); },
    get description() { return t("slash.command.side.description"); },
    providers: [
      "claude",
      "codex",
      "gemini",
      "antigravity",
      "goose",
      "opencode",
      "codex-acp",
      "kiro",
      "qwen",
      "kimi",
      "grok",
      "cursor",
      "pi",
      "muse",
      "fx",
    ],
    category: "dev",
    takesArgs: true,
  },
  {
    command: "/init",
    get label() { return t("slash.command.init.label"); },
    get description() { return t("slash.command.init.description"); },
    providers: ["claude", "codex"],
    category: "dev",
  },
  {
    command: "/review",
    get label() { return t("slash.command.review.label"); },
    get description() { return t("slash.command.review.description"); },
    providers: ["claude"],
    category: "dev",
  },
  {
    command: "/security-review",
    get label() { return t("slash.command.security-review.label"); },
    get description() { return t("slash.command.security-review.description"); },
    providers: ["claude"],
    category: "dev",
  },
  {
    command: "/pr_comments",
    get label() { return t("slash.command.pr_comments.label"); },
    get description() { return t("slash.command.pr_comments.description"); },
    providers: ["claude"],
    category: "dev",
  },
  {
    command: "/diff",
    get label() { return t("slash.command.diff.label"); },
    get description() { return t("slash.command.diff.description"); },
    providers: ["codex"],
    category: "dev",
  },
  {
    command: "/loop ",
    get label() { return t("slash.command.loop.label"); },
    get description() { return t("slash.command.loop.description"); },
    providers: ["claude"],
    category: "dev",
    takesArgs: true,
  },
  {
    command: "/schedule ",
    get label() { return t("slash.command.schedule.label"); },
    get description() { return t("slash.command.schedule.description"); },
    providers: ["claude"],
    category: "dev",
    takesArgs: true,
  },

  // ── 設定・管理 ──
  {
    command: "/model",
    get label() { return t("slash.command.model.label"); },
    get description() { return t("slash.command.model.description"); },
    providers: ["claude", "codex"],
    category: "config",
  },
  {
    command: "/permissions",
    get label() { return t("slash.command.permissions.label"); },
    get description() { return t("slash.command.permissions.description"); },
    providers: ["claude"],
    category: "config",
  },
  {
    command: "/mcp",
    get label() { return t("slash.command.mcp.label"); },
    get description() { return t("slash.command.mcp.description"); },
    providers: ["claude"],
    category: "config",
  },
  {
    command: "/agents",
    get label() { return t("slash.command.agents.label"); },
    get description() { return t("slash.command.agents.description"); },
    providers: ["claude"],
    category: "config",
  },
  {
    command: "/hooks",
    get label() { return t("slash.command.hooks.label"); },
    get description() { return t("slash.command.hooks.description"); },
    providers: ["claude"],
    category: "config",
  },
  {
    command: "/memory",
    get label() { return t("slash.command.memory.label"); },
    get description() { return t("slash.command.memory.description"); },
    providers: ["claude"],
    category: "config",
  },
  {
    command: "/config",
    get label() { return t("slash.command.config.label"); },
    get description() { return t("slash.command.config.description"); },
    providers: ["claude"],
    category: "config",
  },
  {
    command: "/vim",
    get label() { return t("slash.command.vim.label"); },
    get description() { return t("slash.command.vim.description"); },
    providers: ["claude"],
    category: "config",
  },
  {
    command: "/ide",
    get label() { return t("slash.command.ide.label"); },
    get description() { return t("slash.command.ide.description"); },
    providers: ["claude"],
    category: "config",
  },
  {
    command: "/login",
    get label() { return t("slash.command.login.label"); },
    get description() { return t("slash.command.login.description"); },
    providers: ["claude", "codex"],
    category: "config",
  },
  {
    command: "/logout",
    get label() { return t("slash.command.logout.label"); },
    get description() { return t("slash.command.logout.description"); },
    providers: ["claude"],
    category: "config",
  },

  // ── 情報・ヘルプ ──
  {
    command: "/help",
    get label() { return t("slash.command.help.label"); },
    get description() { return t("slash.command.help.description"); },
    providers: ["claude", "codex"],
    category: "info",
  },
  {
    command: "/status",
    get label() { return t("slash.command.status.label"); },
    get description() { return t("slash.command.status.description"); },
    providers: ["claude", "codex"],
    category: "info",
  },
  {
    command: "/cost",
    get label() { return t("slash.command.cost.label"); },
    get description() { return t("slash.command.cost.description"); },
    providers: ["claude"],
    category: "info",
  },
  {
    command: "/doctor",
    get label() { return t("slash.command.doctor.label"); },
    get description() { return t("slash.command.doctor.description"); },
    providers: ["claude"],
    category: "info",
  },
  {
    command: "/release-notes",
    get label() { return t("slash.command.release-notes.label"); },
    get description() { return t("slash.command.release-notes.description"); },
    providers: ["claude"],
    category: "info",
  },
  {
    command: "/upgrade",
    get label() { return t("slash.command.upgrade.label"); },
    get description() { return t("slash.command.upgrade.description"); },
    providers: ["claude"],
    category: "info",
  },
  {
    command: "/bug",
    get label() { return t("slash.command.bug.label"); },
    get description() { return t("slash.command.bug.description"); },
    providers: ["claude"],
    category: "info",
  },
];

/**
 * 指定 provider 群で使えるコマンドを返す。
 * splitMode の場合は両方欲しいので ["claude","codex"] を渡す。
 */
export function commandsForProviders(
  providers: Provider[],
): SlashCommandDef[] {
  if (providers.length === 0) return SLASH_COMMANDS;
  return SLASH_COMMANDS.filter((c) =>
    c.providers.some((p) => providers.includes(p)),
  );
}

/**
 * UNICREW は claude/codex を headless で動かすため、Claude Code の REPL 専用
 * コマンド（/mcp /agents /help 等）は CLI に送っても解釈されず「何も起きない」。
 * これらは UNICREW 内の対応画面に振り替える（送信時に横取り）。
 */
export type NativeSlashTarget = "addons" | "settings";

export const NATIVE_SLASH: Record<
  string,
  { target: NativeSlashTarget; hint: string }
> = {
  "/mcp": { target: "addons", hint: "MCP / アドオン画面を開きます" },
  "/agents": { target: "addons", hint: "サブエージェント / スキルを開きます" },
  "/help": { target: "settings", hint: "設定（ヘルプ・アカウント）を開きます" },
  "/config": { target: "settings", hint: "設定を開きます" },
  "/settings": { target: "settings", hint: "設定を開きます" },
  "/permissions": { target: "settings", hint: "設定（権限・モード）を開きます" },
  "/status": { target: "settings", hint: "設定（接続状態）を開きます" },
  "/model": { target: "settings", hint: "設定（モデル）を開きます" },
  "/login": { target: "settings", hint: "設定（ログイン）を開きます" },
  "/logout": { target: "settings", hint: "設定（ログアウト）を開きます" },
  "/doctor": { target: "settings", hint: "設定（診断）を開きます" },
  "/cost": { target: "settings", hint: "設定を開きます" },
};

/**
 * 入力が「UNICREW で横取りすべき REPL コマンド」なら対応先を返す。
 * 先頭トークンだけ見る（引数付きでも判定可）。それ以外は null（＝通常送信）。
 */
export function resolveNativeSlash(
  text: string,
): { command: string; target: NativeSlashTarget; hint: string } | null {
  const head = text.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!head.startsWith("/")) return null;
  const hit = NATIVE_SLASH[head];
  return hit ? { command: head, ...hit } : null;
}

/**
 * headless では Claude Code の会話系 REPL コマンド（/compact /clear 等）を
 * 素送りすると claude プロセスがそのターンで終了したり無反応になる
 * （/mcp 等の「画面振替」とは別クラス＝会話操作）。これらは自然言語の
 * 指示へ書き換えて送ることで、セッションを落とさず実用的に効かせる。
 * 戻り値が string ならその文字列で送信、null なら書き換え対象外。
 */
export function rewriteSlashForHeadless(text: string): string | null {
  const head = text.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!head.startsWith("/")) return null;
  switch (head) {
    case "/compact":
      return "ここまでの会話の要点（決定事項・前提・未解決・次の一手）を簡潔な箇条書きで要約してください。以降はその要約だけを文脈として続け、それ以前の細部は参照しなくて構いません。";
    case "/clear":
    case "/new":
      return "ここから新しい話題として扱ってください。これまでの会話の文脈はいったん忘れ、まっさらな状態で次の指示に答えてください（履歴を完全に消したい場合は左上の新規スレッドを使ってください）。";
    case "/resume":
      return "直前の作業の続きから再開してください。どこまで終わっていて次に何をするかを最初に一言で確認してから進めてください。";
    default:
      return null;
  }
}
