/**
 * ターミナルタブで起動できる対話 CLI（TUI）のカタログ。
 *
 * ここは「PTY でそのまま起動するプログラム名」の一覧であって、
 * 構造化チャットのプロバイダ（lib/types.ts の Provider）とは独立。
 * 未インストールの CLI を選んだ場合は PTY の spawn 失敗が端末内に
 * そのまま表示される（設定 → 各 CLI のインストールで導入できる）。
 *
 * 注意:
 * - goose の対話モードは `goose session`（`goose` 単体はヘルプ表示）
 * - cursor-agent は Windows 版バイナリが存在しない（2026-08-27 実測・
 *   インストーラが Linux/Darwin 限定）。Windows では一覧から除外する
 * - grok は TUI として素の `grok` を起動する（ユーザーの Grok 設定どおり動く）。
 *   構造化チャット側（providers/grok.rs）とは違い、設定輸入の無効化はしない
 * - Antigravity CLI（Google）は `agy`。Windows もそのまま動く（2026-12-06 追加・公式 codelab で確認）
 * - Muse Code（Meta）は Windows 版も選べる。従来のペインの作業場所が変わらないよう、muse の Windows 向けの起動先は WSL のまま。
 * - SpaceXAI の「Grok Bot」は窓で開くデスクトップアプリで、ターミナルの中では動かない。ターミナルの Grok は上の grok
 */

export interface TerminalCli {
  /** Pane に保存する識別子（安定・変更しない） */
  id: string;
  /** メニュー・バッジの表示名 */
  label: string;
  /** PTY で起動するプログラム名（PATH 解決は Rust 側 resolve_on_path） */
  program: string;
  /** 追加引数 */
  args?: string[];
  /** Windows では起動できない CLI（メニューから除外） */
  noWindows?: boolean;
  windowsOnly?: boolean;
  /** Windows では別の起動のしかたをする（例：WSL の中で動かす） */
  windows?: { program: string; args?: string[] };
}

export const TERMINAL_CLIS: TerminalCli[] = [
  { id: "claude", label: "Claude", program: "claude" },
  { id: "codex", label: "Codex", program: "codex" },
  { id: "gemini", label: "Gemini CLI", program: "gemini" },
  { id: "muse-pc", label: "Muse Code (Windows)", program: "muse", windowsOnly: true },
  {
    id: "fx", label: "fx", program: "fx",
    windows: { program: "wsl.exe", args: ["-e", "bash", "-lic", "fx"] },
  },
  { id: "pi", label: "Pi", program: "pi" },
  { id: "grok", label: "Grok CLI", program: "grok" },
  { id: "opencode", label: "OpenCode", program: "opencode" },
  { id: "qwen", label: "Qwen Code", program: "qwen" },
  { id: "kimi", label: "Kimi Code CLI", program: "kimi" },
  { id: "goose", label: "Goose", program: "goose", args: ["session"] },
  { id: "antigravity", label: "Antigravity CLI", program: "agy" },
  {
    id: "muse",
    label: "Muse Code",
    program: "muse",
    // 🚨 wsl.exe は -e で呼ぶ（-- だと命令がログインシェルを通る＝CLAUDE.md の AIの守り）。bash -lic で利用者の PATH（~/.local/bin など）を読む
    windows: { program: "wsl.exe", args: ["-e", "bash", "-lic", "muse"] },
  },
  {
    id: "cursor",
    label: "Cursor Agent",
    program: "cursor-agent",
    noWindows: true,
  },
];

/** 実行中 OS で使える CLI 一覧（Windows では noWindows を除外） */
export function availableTerminalClis(isWindows: boolean): TerminalCli[] {
  return TERMINAL_CLIS.filter((c) => isWindows ? !c.noWindows : !c.windowsOnly)
    .map(c=>isWindows && c.id==="muse" ? {...c,label:"Muse Code (WSL)"} : c);
}

export function terminalCliById(id: string): TerminalCli | undefined {
  return TERMINAL_CLIS.find((c) => c.id === id);
}

/** 実際に起動するプログラムと引数（Windows で別の起動のしかたがある CLI はそちら） */
export function terminalLaunchDef(
  id: string,
  isWindows: boolean,
): { program: string; args?: string[] } | undefined {
  const c = terminalCliById(id);
  if (!c || (!isWindows && c.windowsOnly)) return undefined;
  if (isWindows && c.windows) return c.windows;
  return { program: c.program, args: c.args };
}
