//! ACP で話す AI の起動の表。会話と、残っている会話の一覧で、同じ物を使う。
//! 会話だけで足す物（Kiro の `--trust-all-tools`・OpenCode のローカル AI の設定）は、それぞれのファイルにある。

use crate::providers::types::ProviderError;
use tokio::process::Command;

/// 表に無い AI は None。残っている会話を探せる AI もこの表で決まる
/// （画面側は lib/provider-registry.ts の savedSessions。試験で突き合わせている）。
pub(crate) fn command(provider: &str, workspace: Option<&str>) -> Option<Command> {
    let (program, args): (&str, &[&str]) = match provider {
        "goose" => ("goose", &["acp"]),
        "opencode" => ("opencode", &["acp"]),
        "codex-acp" => ("codex-acp", &[]),
        "kiro" => ("kiro-cli", &["acp"]),
        // 度合いを書かないと、今の版は聞かずに書き換えやコマンドを進める（0.30.2 の既定は auto）。
        // 画面に出せない道具は外す。ask_user_question は選んだ答えを返せない。ほかは、返事が終わった後に裏で動いて結果が届く。
        // その版に無い名前を書いても止まらない（外す決まりの一覧に足されるだけ。0.15.10 に loop_wakeup は無い）。
        "qwen" => ("qwen", &["--acp", "--exclude-tools", "agent", "--exclude-tools", "ask_user_question", "--exclude-tools", "monitor", "--exclude-tools", "cron_create", "--exclude-tools", "loop_wakeup", "--approval-mode", "default"]),
        "kimi" => ("kimi", &["acp"]),
        "grok" => ("grok", &["--no-auto-update", "agent", "stdio"]),
        _ => return None,
    };
    let mut cmd = crate::build_silent_command(program);
    cmd.args(args);
    if provider == "grok" {
        // 🚨 Claude/Cursor 設定の自動輸入を止める（2026-08-27 実測）。
        // Grok は既定で ~/.claude.json の MCP・Claude hooks を勝手に取り込み、
        // MCP 21本へ接続して session 開始+30秒、さらに Claude 用 stop フックまで
        // Grok から実行された（誤発火）。無効化で prompt 応答 69秒→4.7秒。
        // SKILLS/RULES/AGENTS(CLAUDE.md) はプロジェクト文脈として有益なので既定のまま。
        cmd.env("GROK_CLAUDE_MCPS_ENABLED", "0");
        cmd.env("GROK_CLAUDE_HOOKS_ENABLED", "0");
        cmd.env("GROK_CURSOR_MCPS_ENABLED", "0");
        cmd.env("GROK_CURSOR_HOOKS_ENABLED", "0");
    }
    if let Some(ws) = workspace {
        cmd.current_dir(ws);
    }
    Some(cmd)
}

/// 会話を始めるための起動。
pub(crate) fn conversation(provider: &str, workspace: Option<&str>) -> Result<Command, ProviderError> {
    command(provider, workspace).ok_or_else(|| ProviderError::CliNotFound(provider.into()))
}
