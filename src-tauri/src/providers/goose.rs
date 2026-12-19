//! Goose（Block 製、Apache-2.0）プロバイダ。
//!
//! UNICREW から `goose acp` subprocess を起動し、業界標準 ACP プロトコル
//! （JSON-RPC over stdio）で型付き通信する。
//!
//! ## 経緯
//!
//! 当初は `goose-sdk` crate を Rust 側に embed する L4 案だったが、
//! `goose-sdk` は ACP client であって本体 embed ではないこと、
//! goose 本体 crate を取り込むと V8 同梱・MSRV 1.91.1 強制でコスト過大であることが判明。
//! 業界標準 ACP（Zed 主導）に統一し、Goose / OpenCode / Codex-acp / Kiro 等の
//! ACP 対応エージェント全般を共通実装で束ねる方針に変更した（2026-05-10）。
//!
//! ## アーキテクチャ
//!
//! ```text
//! UNICREW frontend
//!    ↓ send_user_message(text)
//! GooseSessionHandle.prompt_tx ─→ mpsc channel ─→ ACP loop task
//!                                                      ↓
//!                                              session/prompt
//!                                                      ↓ (turn execution)
//!                                              session/update notifications
//!                                                      ↓ on_receive_notification callback
//!                                              acp_transport::map_session_update
//!                                                      ↓
//!                                              event_sender ─→ NormalizedEvent
//!                                                      ↓
//! UNICREW frontend ← Tauri event ←
//! ```
//!
//! ## 参考
//!
//! - example: <https://github.com/block/goose/blob/main/crates/goose-sdk/examples/acp_client.rs>
//! - protocol spec: <https://agentclientprotocol.com>

use crate::providers::types::{NormalizedEvent, ProviderError, SpawnOpts};
use crate::providers::{acp_transport, CliProvider, Running, SessionHandle};
use std::process::Stdio;
use std::sync::Arc;
use tokio::sync::{mpsc, Mutex};

pub struct GooseProvider;

impl GooseProvider {
    pub fn new() -> Self {
        Self
    }
}

#[async_trait::async_trait]
impl CliProvider for GooseProvider {
    fn id(&self) -> &'static str {
        "goose"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: mpsc::UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        // `goose acp` を subprocess として起動。
        let mut cmd = acp_transport::launch::conversation("goose", opts.workspace.as_deref())?;
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // 読む所が無い。つないだままにすると、たまったところで AI が止まる。
            .stderr(Stdio::null());

        let mut running = Running::launch(&mut cmd)
            .map_err(|e| ProviderError::SpawnFailed(format!("goose acp spawn failed: {e}")))?;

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

        // フロントに「セッション開始」を伝える。
        let _ = event_sender.send(NormalizedEvent::Ready {
            session_id: opts.session_id.clone(),
        });

        // UNICREW → ACP loop へ送る user prompt のチャネル。
        // SessionHandle 側に prompt_tx、ACP loop 側に prompt_rx。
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

        // ACP loop を tokio task として起動。
        // SessionHandle はチャネル端点だけを持ち、実際の通信はこの task が担う。
        tokio::spawn(async move {
            let result = acp_transport::run_session(
                "goose",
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
                    message: acp_transport::connection_error("goose", &e),
                });
            }

            // ループ終了 → AI を確実に止める。
            let _ = super::stop_running(&ended).await;
        });

        Ok(Box::new(GooseSessionHandle {
            session_id,
            prompt_tx,
            running,
            broker,
        }))
    }
}

pub struct GooseSessionHandle {
    #[allow(dead_code)]
    session_id: String,
    prompt_tx: mpsc::UnboundedSender<String>,
    running: Arc<Mutex<Option<Running>>>,
    broker: acp_transport::PermissionBroker,
}

#[async_trait::async_trait]
impl SessionHandle for GooseSessionHandle {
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
        // フロントから来た決断を broker 経由で on_receive_request closure に渡す。
        // pending エントリが無い場合（タイムアウト後・session 死亡後等）は noop。
        self.broker.complete(request_id, decision).await;
        Ok(())
    }

    async fn stop(&mut self) -> Result<(), ProviderError> {
        // child を kill すれば ACP の transport が EOF を返し、
        // 接続を待っている処理も終了する。
        super::stop_running(&self.running).await
    }
}
