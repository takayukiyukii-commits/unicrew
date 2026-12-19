//! Qwen Code（QwenLM/Alibaba、Apache-2.0）プロバイダ。
//!
//! UNICREW から `qwen --acp`（引数は acp_transport/launch.rs） subprocess を起動し、業界標準 ACP
//! プロトコル（JSON-RPC over stdio）で型付き通信する。Goose / Kimi と同形、起動 CLI のみ差異。
//!
//! ## 公式のソースで確かめたこと（v0.15.10・v0.30.2）
//!
//! - 書き換えとコマンドの前に `session/request_permission` で聞くのは、度合いが default のとき。
//!   0.30.2 は、何も指定しないと auto（聞かずに進める）で始まる
//! - 0.30.2 は、会話を読み込むとその会話に記録された度合いへ戻す。起動の指定より強いので、読み込んだ後に合わせ直す
//! - 0.15.10 は、残っていない番号を読み込んでも、断らずに空の会話を始める。残っていれば前の発言を必ず送ってくる
//!
//! 接続先と鍵は Qwen Code 側が持つ（`qwen` を開いて `/auth`。または env `OPENAI_API_KEY`）。
//! UNICREW 側は env 注入もキー管理も持たない。

use crate::providers::types::{NormalizedEvent, ProviderError, SpawnOpts};
use crate::providers::{acp_transport, CliProvider, Running, SessionHandle};
use std::process::Stdio;
use std::sync::Arc;
use tokio::sync::{mpsc, Mutex};

pub struct QwenProvider;

impl QwenProvider {
    pub fn new() -> Self {
        Self
    }
}

#[async_trait::async_trait]
impl CliProvider for QwenProvider {
    fn id(&self) -> &'static str {
        "qwen"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: mpsc::UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        // `qwen --acp …` を subprocess として起動。
        let mut cmd = acp_transport::launch::conversation("qwen", opts.workspace.as_deref())?;
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // 読む所が無い。つないだままにすると、たまったところで AI が止まる。
            .stderr(Stdio::null());

        let mut running = Running::launch(&mut cmd)
            .map_err(|e| ProviderError::SpawnFailed(format!("qwen acp spawn failed: {e}")))?;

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
        let mut open = session_open(opts.resume_cli_session_id);
        open.model = acp_transport::Model::requested(&opts.model);
        open.ask = opts.permission_mode.checks();
        open.read_only = opts.permission_mode == super::types::PermissionMode::Plan;
        let event_sender_for_loop = event_sender.clone();

        let broker = acp_transport::PermissionBroker::new();
        let broker_for_perm = broker.clone();

        let running = Arc::new(Mutex::new(Some(running)));
        let ended = running.clone();

        tokio::spawn(async move {
            let result = acp_transport::run_session(
                "qwen",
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
                    message: acp_transport::connection_error("qwen", &e),
                });
            }

            let _ = super::stop_running(&ended).await;
        });

        Ok(Box::new(QwenSessionHandle {
            session_id,
            prompt_tx,
            running,
            broker,
        }))
    }
}

/// 会話の始め方。どの版でも、聞いてから動き、残っていない会話を続きと言わない。
pub(super) fn session_open(resume: Option<String>) -> acp_transport::SessionOpen {
    acp_transport::SessionOpen { resume, mode: Some("default"), retells: true, ..Default::default() }
}

pub struct QwenSessionHandle {
    #[allow(dead_code)]
    session_id: String,
    prompt_tx: mpsc::UnboundedSender<String>,
    running: Arc<Mutex<Option<Running>>>,
    broker: acp_transport::PermissionBroker,
}

#[async_trait::async_trait]
impl SessionHandle for QwenSessionHandle {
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
