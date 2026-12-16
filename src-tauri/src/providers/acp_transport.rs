//! ACP（Agent Client Protocol、Zed 主導の業界標準）共通レイヤー。
//!
//! Goose / OpenCode / Codex-acp / Kiro 等の ACP 対応エージェントが
//! 同じパスで動くよう、SessionUpdate → NormalizedEvent の変換と
//! 共通の subprocess 起動ヘルパをここに集める。
//!
//! 個別プロバイダ（providers/goose.rs 等）はこのモジュールを呼ぶだけで済む。
//!
//! ## 設計メモ
//!
//! - `agent-client-protocol = "0.11"` を依存追加（crates.io 公開済、Apache-2.0）
//! - example: `crates/goose-sdk/examples/acp_client.rs` を参照
//! - transport: stdio over subprocess（`<bin> acp` を spawn → ByteStreams で wrap）
//! - 多ターン会話: 同じ session に `session/prompt` を繰り返し送信
//! - turn 完了: agent から StopReason（end_turn / cancelled 等）が返る
//!
//! 使用量の通知と許可の返事は接続中のセッションと照合する。
//! 返信本文と操作の開始を画面に渡す。操作中の細かな状態変更は表示しない。

mod conversation;
pub(crate) mod launch;
pub(crate) mod manage;
#[cfg(test)]
mod tests;
mod tools;
mod usage;
pub(crate) use conversation::{run_session, Model, SessionOpen, AUTH_METHOD_MISSING, LOGIN_NEEDED, NO_ANSWER};

use crate::providers::types::NormalizedEvent;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::{oneshot, Mutex};

/// agent-client-protocol の SessionUpdate を NormalizedEvent に変換する。
///
/// 未対応の variant は None を返す（呼び出し側で捨てる）。
/// 実装は順次拡張する想定。
pub fn map_session_update(
    session_id: &str,
    update: &agent_client_protocol::schema::SessionUpdate,
) -> Option<NormalizedEvent> {
    use agent_client_protocol::schema::{ContentBlock, SessionUpdate};

    match update {
        SessionUpdate::AgentMessageChunk(chunk) => match &chunk.content {
            ContentBlock::Text(text) => Some(NormalizedEvent::AssistantText {
                session_id: session_id.to_string(),
                text: text.text.clone(),
            }),
            _ => None,
        },
        // 道具の知らせは、番号ごとにまとめる（tools.rs）。
        _ => None,
    }
}

/// ACP プロバイダ間で共有する許可要求ブローカー。
///
/// 動作:
///   1. ACP agent が `RequestPermissionRequest` を送ってきたら、
///      `register(request_id)` で oneshot Receiver を作って await する
///   2. その間 `NormalizedEvent::PermissionRequest` をフロントに送る
///   3. ユーザーが UI で決断 → `agent_permission_response` Tauri コマンド
///      → SessionHandle.send_permission_response が `complete(request_id, decision)` を呼ぶ
///   4. oneshot が wake され、closure が `RequestPermissionOutcome` で respond する
///
/// 1 プロバイダインスタンス（= 1 ACP セッション）あたり 1 ブローカー。
/// 同時に複数の許可要求が立ち上がってもよい（HashMap で並列管理）。
#[derive(Default, Clone)]
pub struct PermissionBroker {
    inner: Arc<Mutex<HashMap<String, oneshot::Sender<String>>>>,
    counter: Arc<AtomicU64>,
}

impl PermissionBroker {
    pub fn new() -> Self {
        Self::default()
    }

    /// この ACP セッション内で一意な request_id を発行する。
    /// `<provider>-perm-<counter>` 形式。フロントの key 衝突は session_id で防げる。
    pub fn next_request_id(&self, prefix: &str) -> String {
        let n = self.counter.fetch_add(1, Ordering::Relaxed);
        format!("{}-perm-{}", prefix, n)
    }

    /// 新しい pending request を登録し、ユーザー決断を待つ Receiver を返す。
    /// `complete()` が呼ばれるか、Receiver が drop されるまで待機。
    pub async fn register(&self, request_id: String) -> oneshot::Receiver<String> {
        let (tx, rx) = oneshot::channel();
        self.inner.lock().await.insert(request_id, tx);
        rx
    }

    /// フロントの決断を該当 oneshot に届ける。該当 id が無ければ false。
    pub async fn complete(&self, request_id: &str, decision: &str) -> bool {
        let mut guard = self.inner.lock().await;
        if let Some(tx) = guard.remove(request_id) {
            // Receiver が drop 済の場合は send が Err 返すが、ここでは戻り値を捨てる。
            // どちらにせよ pending エントリは消えるのが正しい。
            tx.send(decision.to_string()).ok();
            true
        } else {
            false
        }
    }
}

/// 「今回だけ許す」が2つ以上ある求めは、許可ではなく、どれかを選ぶ質問（Kimi の質問と、案が複数ある計画の確認）。
/// 札では選べないので、1番目を利用者の答えにしない。
/// 「いつも許す」もある求めは許可として札に出す（Qwen の計画の確認は「今回だけ許す」が2つある。断ると計画から先へ進めない）。
pub(super) fn is_question(request: &agent_client_protocol::schema::RequestPermissionRequest) -> bool {
    use agent_client_protocol::schema::PermissionOptionKind::{AllowAlways, AllowOnce};
    let count = |kind| request.options.iter().filter(|o| o.kind == kind).count();
    count(AllowOnce) > 1 && count(AllowAlways) == 0
}

/// フロントから来る決断文字列を ACP の RequestPermissionOutcome に射影する。質問には、どの決断でも断りを返す。
///
/// ACP `PermissionOption.kind` は `allow_once` / `allow_always` / `reject_once` / `reject_always`。
/// UNICREW は "allow" / "allow_once" / "deny" の3択を送ってくるので、
/// 一致するものがなければ許可を広げず、取り消しを返す。
pub fn select_outcome_for_decision(
    request: &agent_client_protocol::schema::RequestPermissionRequest,
    decision: &str,
) -> agent_client_protocol::schema::RequestPermissionOutcome {
    use agent_client_protocol::schema::{
        PermissionOptionKind, RequestPermissionOutcome, SelectedPermissionOutcome,
    };

    let decision = if is_question(request) { "deny" } else { decision };
    let prefer_kinds: Vec<PermissionOptionKind> = match decision {
        "allow" => vec![
            PermissionOptionKind::AllowAlways,
            PermissionOptionKind::AllowOnce,
        ],
        "allow_once" => vec![PermissionOptionKind::AllowOnce],
        "deny" => vec![
            PermissionOptionKind::RejectOnce,
            PermissionOptionKind::RejectAlways,
        ],
        _ => Vec::new(),
    };

    for kind in &prefer_kinds {
        if let Some(opt) = request.options.iter().find(|o| &o.kind == kind) {
            return RequestPermissionOutcome::Selected(SelectedPermissionOutcome::new(
                opt.option_id.clone(),
            ));
        }
    }

    RequestPermissionOutcome::Cancelled
}

/// 許可の確認には ACP の型から操作名をそのまま渡す。input は tools.rs が選んだ、札に出す中身。
pub fn build_permission_request_event(
    session_id: &str,
    request_id: &str,
    request: &agent_client_protocol::schema::RequestPermissionRequest,
    input: serde_json::Value,
) -> NormalizedEvent {
    NormalizedEvent::PermissionRequest {
        session_id: session_id.to_string(),
        request_id: request_id.to_string(),
        tool_name: tools::asked_name(request),
        input,
    }
}
