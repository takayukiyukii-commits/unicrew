//! Kimi Code CLI（Moonshot AI 製）プロバイダ。
//!
//! UNICREW から `kimi acp` subprocess を起動し、業界標準 ACP プロトコル
//! （JSON-RPC over stdio）で型付き通信する。Goose / OpenCode と同形、起動 CLI のみ差異。
//!
//! ## Sprint 3
//!
//! Moonshot AI が `kimi acp` をネイティブサポート（multi-session Agent Client Protocol
//! server。docs: <https://github.com/MoonshotAI/kimi-code/blob/main/docs/en/reference/kimi-acp.md>、
//! 2026-12-16 確認）。Zed / JetBrains 等の ACP-compatible エディタからも同経路で動かせる。
//!
//! 認証は Kimi Code CLI 側が OAuth で扱う（`kimi login` で完了 → CLI が自前で credentials を保存）。
//! UNICREW 側は env 注入もキー管理も持たない。
//!
//! インストールは公式のスクリプト（https://code.kimi.ai/kimi-code/ の install.ps1 / install.sh）。
//! 前の kimi-cli（Python 版）の最終版 1.52.0 は `kimi acp` を受け付けない。
//! UNICREW は npm/winget ベースの自動 install しか持っていないため、manual 枠扱いとし
//! SettingsModal の OSS accordion で「手動のみ」タグ付き行として案内する。
//!
//! ## アーキテクチャ
//!
//! Goose / OpenCode と完全に同じ（`providers/goose.rs` のドキュメント参照）。
//! 違いは `Command::new("kimi")` を `acp` サブコマンドで起動する点のみ。

use crate::providers::types::{NormalizedEvent, ProviderError, SpawnOpts};
use crate::providers::{acp_transport, CliProvider, Running, SessionHandle};
use std::process::Stdio;
use std::sync::Arc;
use tokio::sync::{mpsc, Mutex};

pub struct KimiProvider;

impl KimiProvider {
    pub fn new() -> Self {
        Self
    }
}

#[async_trait::async_trait]
impl CliProvider for KimiProvider {
    fn id(&self) -> &'static str {
        "kimi"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: mpsc::UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        // `kimi acp` を subprocess として起動。
        let mut cmd = acp_transport::launch::conversation("kimi", opts.workspace.as_deref())?;
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // 読む所が無い。つないだままにすると、たまったところで AI が止まる。
            .stderr(Stdio::null());

        let mut running = Running::launch(&mut cmd)
            .map_err(|e| ProviderError::SpawnFailed(format!("kimi acp spawn failed: {e}")))?;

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
                "kimi",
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
                    message: acp_transport::connection_error("kimi", &e),
                });
            }

            let _ = super::stop_running(&ended).await;
        });

        Ok(Box::new(KimiSessionHandle {
            session_id,
            prompt_tx,
            running,
            broker,
        }))
    }
}

pub struct KimiSessionHandle {
    #[allow(dead_code)]
    session_id: String,
    prompt_tx: mpsc::UnboundedSender<String>,
    running: Arc<Mutex<Option<Running>>>,
    broker: acp_transport::PermissionBroker,
}

#[async_trait::async_trait]
impl SessionHandle for KimiSessionHandle {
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
