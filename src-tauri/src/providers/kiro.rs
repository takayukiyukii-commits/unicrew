//! Kiro CLI は kiro-cli acp で接続する。許可は各操作について利用者に問い合わせる。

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
        // 依頼の途中の問い合わせをほかの ACP 接続と同じように受け取る。
        let mut cmd = acp_transport::launch::conversation("kiro", opts.workspace.as_deref())?;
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
                    message: acp_transport::connection_error("kiro", &e),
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
