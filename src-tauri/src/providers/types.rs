//! Provider 共通型。
//!
//! `NormalizedEvent` は React 側に流す統一スキーマ。lib.rs の旧 `SidecarOut` と
//! ほぼ同じ形を保ち、フロントエンドの変更を最小化する。

use serde::{Deserialize, Serialize};

/// セッション起動オプション。
#[derive(Debug, Clone)]
pub struct SpawnOpts {
    /// UNICREW 内のセッション識別子（CLI 側の session_id とは別）
    pub session_id: String,
    /// 作業ディレクトリ
    pub workspace: Option<String>,
    /// 仕事の指示と依頼・報告の決まり
    pub system_prompt: String,
    /// CLI に渡す model alias or full name（"sonnet" "opus" "claude-sonnet-4-6" 等）
    pub model: String,
    /// モデルが対応する推論の強さ。指定がなければ CLI の設定を使う。
    pub effort: Option<String>,
    /// Claude Code の自動短縮の目安。省略なら利用者の CLI 設定を変えない。
    pub auto_compact_window: Option<String>,
    /// Codex だけが使う速さの指定。model_catalog::service_tier で確かめた値。
    pub service_tier: Option<String>,
    /// Codex だけが使う、動かす WSL の名前。wsl::check_place で確かめた値。無ければこの PC。
    pub wsl_distro: Option<String>,
    /// Claude のつなぎ方（SDK か CLI）。Claude 以外は使わない。
    pub claude_connection: crate::providers::claude_sdk::Connection,
    /// MCP の道具が返す画面の受け渡し（追補636）。Claude を SDK で動かすときだけ使う。
    pub(crate) apps: Option<std::sync::Arc<crate::mcp_apps::Bridge>>,
    /// この会話にスマホから届いた資料の置き場。Claude が確認なしで読めるようにする。Codex は作業フォルダの外も読める。
    pub(crate) papers: Option<std::path::PathBuf>,
    pub(crate) tool_switches: crate::tool_switches::Switches,
    /// 本人が次の一言の提案を有効にした、定額での手動依頼だけ。
    pub(crate) prompt_suggestions: bool,
    pub(crate) claude_details: Option<crate::claude_details::Details>,
    /// 認証モード："subscription"（OAuth）または "apikey"
    pub auth_mode: AuthMode,
    /// auth_mode == "apikey" のときのみ使う
    pub api_key: Option<String>,
    /// 既存 CLI セッションを再開する場合の CLI 側 session_id。
    /// Claude: `--resume <sid>` に使う。Codex: `exec resume <sid>` に使う。
    /// None なら新規セッション。
    pub resume_cli_session_id: Option<String>,
    /// その番号が、この PC の中の AI で話した会話の物か（CliSessionId の on_this_pc）。取り込んだ会話では、その可能性がある物も true。
    pub resume_on_this_pc: bool,
    /// アプリが文で渡す前の話（引き継ぎ・控えた結論）に、この PC の中の AI（OpenCode）と交わしたやり取りがあるか。
    /// true の時、OpenCode は、答えるのが PC の中の AI だと確かめられなければ、依頼を受け取る前に終わる（続きの番号で渡す時の resume_on_this_pc と同じ考え）。
    pub history_on_this_pc: bool,
    /// Shift+Tab で切替するパーミッションモード（フロントから受け取る）。
    /// AcceptEdits（既定）= 自動編集 / Plan = 読み取り・分析のみ。
    pub permission_mode: PermissionMode,
}

/// Shift+Tab トグルで切替するパーミッションモード。
///
/// 各 provider への射影:
/// - Claude: AcceptEdits → `--permission-mode acceptEdits`、Plan → `--permission-mode plan`
/// - Codex : 新規と再開の両方で -c により sandbox_mode を指定。
///           AcceptEdits は workspace-write、Plan は read-only。追加の許可は求めず断る。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PermissionMode {
    AcceptEdits,
    Plan,
    /// 毎回聞く。CLI からの個別の問い合わせを利用者に届ける。
    Ask,
}

impl PermissionMode {
    pub fn from_str(s: &str) -> Self {
        match s {
            "plan" => PermissionMode::Plan,
            "ask" => PermissionMode::Ask,
            _ => PermissionMode::AcceptEdits,
        }
    }
    /// CLI の自動許可を使わず、操作のたびに UNICREW へ問い合わせさせるか。
    /// 計画も含む。届いた問い合わせのうち、計画では読み取りだけを通す。
    pub fn checks(&self) -> bool {
        *self != PermissionMode::AcceptEdits
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthMode {
    /// CLI が自前で持っている OAuth トークンを使う（Pro/Max サブスク）
    Subscription,
    /// ANTHROPIC_API_KEY を Claude の CLI に渡す（従量課金）。ほかの AI では使わない
    ApiKey,
}

impl AuthMode {
    pub fn from_str(s: &str) -> Self {
        match s {
            "apikey" | "api_key" => AuthMode::ApiKey,
            _ => AuthMode::Subscription,
        }
    }

    /// 保存してある鍵は Claude（Anthropic）の物。画面側が何を送ってきても、ほかの AI には渡さない。
    pub fn for_provider(provider: &str, mode: &str, key: Option<String>) -> (Self, Option<String>) {
        match Self::from_str(mode) {
            AuthMode::ApiKey if provider == "claude" => (AuthMode::ApiKey, key),
            _ => (AuthMode::Subscription, None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{AuthMode, PermissionMode};

    #[test]
    fn a_plan_never_inherits_automatic_approval() {
        assert!(PermissionMode::from_str("plan").checks());
        assert!(PermissionMode::from_str("ask").checks());
        assert!(!PermissionMode::from_str("acceptEdits").checks());
        // 「毎回聞く」だけを見て決めると、計画が自動許可のまま始まる。どの AI でも両方を見る。
        for (name, code) in [
            ("goose", include_str!("goose.rs")), ("grok", include_str!("grok.rs")), ("kimi", include_str!("kimi.rs")),
            ("kiro", include_str!("kiro.rs")), ("qwen", include_str!("qwen.rs")), ("codex-acp", include_str!("codex_acp.rs")),
            ("opencode", include_str!("opencode.rs")), ("antigravity", include_str!("antigravity.rs")),
        ] {
            assert!(code.contains("read_only") && code.contains("PermissionMode::Plan"), "{name}");
            assert!(!code.contains("permission_mode == super::types::PermissionMode::Ask"), "{name}");
        }
    }

    #[test]
    fn the_saved_key_goes_to_claude_only() {
        let key = || Some("sk-ant-test".to_string());
        for provider in ["codex", "gemini", "qwen", "codex-acp", "cursor", "opencode", "goose", "kiro", "kimi", "grok", "antigravity", ""] {
            assert_eq!(AuthMode::for_provider(provider, "apikey", key()), (AuthMode::Subscription, None), "{provider}");
        }
        assert_eq!(AuthMode::for_provider("claude", "apikey", key()), (AuthMode::ApiKey, key()));
        assert_eq!(AuthMode::for_provider("claude", "subscription", key()), (AuthMode::Subscription, None));
    }
}

/// プロセス内で進んでいる処理。説明やコマンド、ファイルの場所は含めない。
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ProviderTask {
    pub id: String,
    pub run: Option<String>,
    pub command: bool,
    pub ambient: bool,
}

/// React 側に emit する統一イベント。
///
/// 旧 `SidecarOut` と互換のあるシリアライズ形式（`tag = "kind"`）を維持し、
/// 既存 React コンポーネントを大幅に書き換えなくて済むようにする。
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(tag = "kind")]
pub enum NormalizedEvent {
    #[serde(rename = "ready")]
    Ready { session_id: String },

    /// CLI が圧縮の完了を明示した。会話の本文は渡さない。
    #[serde(rename = "context_compacted")]
    ContextCompacted { session_id: String },

    /// この接続に限った全件。空の配列はすべて終了したことを示す。
    #[serde(rename = "provider_tasks")]
    ProviderTasks { session_id: String, tasks: Vec<ProviderTask> },

    /// 本文には含めず、一つ前の返答がまだ最新なら入力候補として表示する。
    #[serde(rename = "prompt_suggestion")]
    PromptSuggestion {
        session_id: String,
        turn: Option<String>,
        text: Option<String>,
        usage: Option<serde_json::Value>,
    },

    /// 追送先。依頼が終わると失効する。会話には保存しない。
    #[serde(rename = "steer_ready")]
    SteerReady { session_id: String, turn: String },

    /// CLI（Claude / Codex）が割り当てた本物のセッションID。
    /// フロント側で thread に保存しておくことで、将来 `--resume` / `exec resume` で
    /// アプリ再起動後も同じ会話文脈を続けられる。
    #[serde(rename = "cli_session_id")]
    CliSessionId {
        /// UNICREW 内部のセッションID（slot 単位）
        session_id: String,
        /// CLI が割り当てた実セッション ID（Claude の system.init / Codex の task_started から）
        cli_session_id: String,
        /// この PC の中の AI が答えている会話。次も中の AI で続けられるときだけ、この番号を使う。
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        on_this_pc: bool,
    },

    /// 前の会話を引き継げない。前の番号はもう使わない。新しい会話で始めたときは、新しい番号の CliSessionId の前に送る。
    #[serde(rename = "resume_lost")]
    ResumeLost { session_id: String },

    #[serde(rename = "assistant_text")]
    AssistantText {
        session_id: String,
        text: String,
    },

    #[serde(rename = "tool_use")]
    ToolUse {
        session_id: String,
        tool_use_id: String,
        tool_name: String,
        tool_input: serde_json::Value,
    },

    #[serde(rename = "tool_result")]
    ToolResult {
        session_id: String,
        tool_use_id: String,
        is_error: bool,
        content: serde_json::Value,
    },

    /// 道具が画面を返した。中身は保存済みで、ここでは番号だけを渡す。
    #[serde(rename = "mcp_app")]
    McpApp {
        session_id: String,
        tool_use_id: String,
        id: String,
        server: String,
        tool: String,
    },

    #[serde(rename = "permission_request")]
    PermissionRequest {
        session_id: String,
        request_id: String,
        tool_name: String,
        input: serde_json::Value,
    },

    #[serde(rename = "rate_limit")]
    RateLimit {
        session_id: String,
        window: String,
        utilization: f64,
        resets_at: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        source: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        observed_at: Option<u64>,
    },

    #[serde(rename = "usage_delta")]
    UsageDelta {
        session_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        input_tokens: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        output_tokens: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        cache_read_tokens: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        cache_creation_tokens: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        cache_ttl_minutes: Option<u8>,
        #[serde(skip_serializing_if = "Option::is_none")]
        iteration_input_tokens: Option<u64>,
    },

    #[serde(rename = "result")]
    Result {
        session_id: String,
        subtype: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        cost_usd: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        usage: Option<serde_json::Value>,
    },

    #[serde(rename = "error")]
    Error {
        session_id: String,
        message: String,
    },

    /// 仕事は続けたまま、利用者に伝えること。文ではなく印を送り、画面で言葉にする（lib/agent-marks.ts）。
    #[serde(rename = "notice")]
    Notice {
        session_id: String,
        code: String,
    },

    /// 1回の返事が、Result を出さずに終わった（失敗・処理の終了）。Error は途中の知らせにも使うので別に分ける。
    /// Rust の中だけで使い、画面には送らない。
    #[serde(skip)]
    TurnEnded,
}

impl NormalizedEvent {
    /// 1回の返事の終わりか。途中の Error では終わりにしない。
    pub fn ends_turn(&self) -> bool {
        matches!(self, Self::Result { .. } | Self::TurnEnded)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ProviderError {
    #[error("CLI binary not found: {0}")]
    CliNotFound(String),
    #[error("subprocess spawn failed: {0}")]
    SpawnFailed(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("session error: {0}")]
    Session(String),
}

impl From<ProviderError> for String {
    fn from(e: ProviderError) -> String {
        e.to_string()
    }
}
