//! codex-acp（zed-industries 製、Apache-2.0）プロバイダ。
//!
//! UNICREW から `codex-acp` binary を spawn し、業界標準 ACP プロトコル
//! （JSON-RPC over stdio）で OpenAI Codex モデルと通信する。
//!
//! ## 既存 `codex` プロバイダ（providers/codex.rs）との違い
//!
//! | | `codex` (CLI) | `codex-acp` (本プロバイダ) |
//! |---|---|---|
//! | 配布元 | OpenAI 公式 | Zed Industries（OSS Apache-2.0） |
//! | 認証 | ChatGPT のログイン | Codex と同じログイン（`codex login`） |
//! | プロトコル | 独自 stream-json | 業界標準 ACP |
//!
//! API キーの環境変数だけでは会話を開かない（codex-acp 0.14.0・2026-12-15 実測）。
//!
//! ## 起動コマンド
//!
//! ```text
//! codex-acp
//! ```
//!
//! サブコマンド不要。`current_dir(ws)` で workspace を反映、env は親プロセスから継承。
//!
//! ## 参考
//!
//! - repo: <https://github.com/zed-industries/codex-acp>

use crate::providers::types::{NormalizedEvent, ProviderError, SpawnOpts};
use crate::providers::{acp_transport, CliProvider, Running, SessionHandle};
use std::process::Stdio;
use std::sync::Arc;
use tokio::sync::{mpsc, Mutex};

pub struct CodexAcpProvider;

impl CodexAcpProvider {
    pub fn new() -> Self {
        Self
    }
}

#[async_trait::async_trait]
impl CliProvider for CodexAcpProvider {
    fn id(&self) -> &'static str {
        "codex-acp"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: mpsc::UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        // `codex-acp` を subprocess として起動（サブコマンド無し）。
        let mut cmd = acp_transport::launch::conversation("codex-acp", opts.workspace.as_deref())?;
        // 認証は、本人のログインか、本人が環境変数に置いた鍵に任せる。UNICREW に保存した鍵は渡さない。
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // 読む所が無い。つないだままにすると、たまったところで AI が止まる。
            .stderr(Stdio::null());

        let mut running = Running::launch(&mut cmd)
            .map_err(|e| ProviderError::SpawnFailed(format!("codex-acp spawn failed: {e}")))?;

        let stdin = running
            .child
            .stdin
            .take()
            .ok_or_else(|| ProviderError::Session("stdin take failed".to_string()))?;
        let stdout = running
            .child
            .stdout
            .take()
            .ok_or_else(|| ProviderError::Session("stdout take failed".to_string()))?;

        let _ = event_sender.send(NormalizedEvent::Ready {
            session_id: opts.session_id.clone(),
        });

        let (prompt_tx, prompt_rx) = mpsc::unbounded_channel::<String>();

        let session_id = opts.session_id.clone();
        let session_id_for_loop = session_id.clone();
        let workspace = opts.workspace;
        let open = acp_transport::SessionOpen {
            resume: opts.resume_cli_session_id,
            model: acp_transport::Model::requested(&opts.model),
            effort: opts.effort,
            ask: opts.permission_mode.checks(),
            read_only: opts.permission_mode == super::types::PermissionMode::Plan,
            ..Default::default()
        };
        let event_sender_for_loop = event_sender.clone();

        let broker = acp_transport::PermissionBroker::new();
        let broker_for_perm = broker.clone();

        let running = Arc::new(Mutex::new(Some(running)));
        let ended = running.clone();

        tokio::spawn(async move {
            let result = acp_transport::run_session(
                "codex-acp",
                workspace,
                session_id_for_loop.clone(),
                event_sender_for_loop.clone(),
                broker_for_perm,
                open,
                prompt_rx,
                stdin,
                stdout,
            )
            .await;

            if let Err(e) = result {
                let _ = event_sender_for_loop.send(NormalizedEvent::Error {
                    session_id: session_id_for_loop.clone(),
                    message: acp_transport::connection_error("codex-acp", &e),
                });
            }

            let _ = super::stop_running(&ended).await;
        });

        Ok(Box::new(CodexAcpSessionHandle {
            session_id,
            prompt_tx,
            running,
            broker,
        }))
    }
}

pub struct CodexAcpSessionHandle {
    #[allow(dead_code)]
    session_id: String,
    prompt_tx: mpsc::UnboundedSender<String>,
    running: Arc<Mutex<Option<Running>>>,
    broker: acp_transport::PermissionBroker,
}

#[async_trait::async_trait]
impl SessionHandle for CodexAcpSessionHandle {
    async fn send_user_message(&mut self, text: &str) -> Result<(), ProviderError> {
        self.prompt_tx
            .send(text.to_string())
            .map_err(|_| ProviderError::Session("ACP loop not running".to_string()))?;
        Ok(())
    }

    async fn send_permission_response(
        &mut self,
        request_id: &str,
        decision: &str,
    ) -> Result<(), ProviderError> {
        self.broker.complete(request_id, decision).await;
        Ok(())
    }

    async fn stop(&mut self) -> Result<(), ProviderError> {
        super::stop_running(&self.running).await
    }
}
