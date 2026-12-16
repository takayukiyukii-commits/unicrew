//! Kiro CLI（AWS Labs 製）プロバイダ。
//!
//! UNICREW から `kiro-cli acp --trust-all-tools` subprocess を起動し、業界標準 ACP プロトコル
//! （JSON-RPC over stdio）で Amazon Bedrock backed のエージェントと通信する。
//!
//! ## 起動コマンド
//!
//! ```text
//! kiro-cli acp --trust-all-tools
//! ```
//!
//! - binary 名は `kiro-cli`（`kiro` ではない）
//! - `--trust-all-tools` フラグでツール実行の許可プロンプトを自動承認（auto-approve）
//! - 認証は AWS credentials（`~/.aws/credentials` または環境変数）に依存し、Bedrock の利用権限が必要
//!
//! ## 参考
//!
//! - aws-samples/sample-acp-bridge で `kiro-cli acp --trust-all-tools` の起動が公式に示されている
//! - 本プロバイダ自体は Sprint 1 で導入した `acp_transport` を流用するため、Goose / OpenCode と同形

use crate::providers::types::{NormalizedEvent, ProviderError, SpawnOpts};
use crate::providers::{acp_transport, CliProvider, Running, SessionHandle};
use std::process::Stdio;
use std::sync::Arc;
use tokio::sync::{mpsc, Mutex};

pub struct KiroProvider;

impl KiroProvider {
    pub fn new() -> Self {
        Self
    }
}

#[async_trait::async_trait]
impl CliProvider for KiroProvider {
    fn id(&self) -> &'static str {
        "kiro"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: mpsc::UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        // `kiro-cli acp --trust-all-tools` を subprocess として起動。
        let mut cmd = acp_transport::launch::conversation("kiro", opts.workspace.as_deref())?;
        cmd.arg("--trust-all-tools");
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // 読む所が無い。つないだままにすると、たまったところで AI が止まる。
            .stderr(Stdio::null());

        let mut running = Running::launch(&mut cmd)
            .map_err(|e| ProviderError::SpawnFailed(format!("kiro-cli acp spawn failed: {e}")))?;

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
        let open = acp_transport::SessionOpen { resume: opts.resume_cli_session_id, ..Default::default() };
        let event_sender_for_loop = event_sender.clone();

        // 注: kiro は `--trust-all-tools` 起動なので permission 要求はそもそも来ないが、
        // 他 ACP プロバイダと同じ shape で broker を組んで将来の trust 制御に備える。
        let broker = acp_transport::PermissionBroker::new();
        let broker_for_perm = broker.clone();

        let running = Arc::new(Mutex::new(Some(running)));
        let ended = running.clone();

        tokio::spawn(async move {
            let result = acp_transport::run_session(
                "kiro",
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
                    message: format!("kiro ACP error: {e:?}"),
                });
            }

            let _ = super::stop_running(&ended).await;
        });

        Ok(Box::new(KiroSessionHandle {
            session_id,
            prompt_tx,
            running,
            broker,
        }))
    }
}

pub struct KiroSessionHandle {
    #[allow(dead_code)]
    session_id: String,
    prompt_tx: mpsc::UnboundedSender<String>,
    running: Arc<Mutex<Option<Running>>>,
    broker: acp_transport::PermissionBroker,
}

#[async_trait::async_trait]
impl SessionHandle for KiroSessionHandle {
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
