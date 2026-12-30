//! Grok CLI（xAI 公式 `@xai-official/grok`）プロバイダ。
//!
//! UNICREW から `grok --no-auto-update agent stdio` subprocess を起動し、業界標準 ACP
//! プロトコル（JSON-RPC over stdio）で型付き通信する。Goose / OpenCode / Kimi と同形、
//! 起動 CLI のみ差異。
//!
//! ## 実測（2026-08-27・grok 1.0.5 / Windows ネイティブ）
//!
//! - `grok agent stdio` の initialize 応答: protocolVersion 1 / loadSession /
//!   authMethods=[{id:"grok.com"}] / モデル grok-4.6（context 500k）・grok-4.5
//! - Windows ネイティブ対応（Rust 製・rustls）。導入は `npm install -g @xai-official/grok`
//!   または `curl x.ai | bash`（mac/Linux）
//! - `--no-auto-update` を付けて背景アップデートチェックを止める（公式 docs の
//!   headless / ACP 推奨フラグ。https://docs.x.ai/build/cli/headless-scripting）
//!
//! 認証は Grok CLI 側が扱う（`grok login` のデバイスコード認証 → CLI が保存。
//! または env `XAI_API_KEY`）。UNICREW 側は env 注入もキー管理も持たない。
//!
//! ## アーキテクチャ
//!
//! Goose / OpenCode / Kimi と完全に同じ（`providers/goose.rs` のドキュメント参照）。

use crate::providers::types::{NormalizedEvent, ProviderError, SpawnOpts};
use crate::providers::{acp_transport, CliProvider, Running, SessionHandle};
use std::process::Stdio;
use std::sync::Arc;
use tokio::sync::{mpsc, Mutex};

pub struct GrokProvider;

impl GrokProvider {
    pub fn new() -> Self {
        Self
    }
}

#[async_trait::async_trait]
impl CliProvider for GrokProvider {
    fn id(&self) -> &'static str {
        "grok"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: mpsc::UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        // `grok --no-auto-update agent stdio` を subprocess として起動。
        let mut cmd = acp_transport::launch::conversation("grok", opts.workspace.as_deref())?;
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // 読む所が無い。つないだままにすると、たまったところで AI が止まる。
            .stderr(Stdio::null());

        let mut running = Running::launch(&mut cmd)
            .map_err(|e| ProviderError::SpawnFailed(format!("grok agent stdio spawn failed: {e}")))?;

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
                "grok",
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
                    message: acp_transport::connection_error("grok", &e),
                });
            }

            let _ = super::stop_running(&ended).await;
        });

        Ok(Box::new(GrokSessionHandle {
            session_id,
            prompt_tx,
            running,
            broker,
        }))
    }
}

pub struct GrokSessionHandle {
    #[allow(dead_code)]
    session_id: String,
    prompt_tx: mpsc::UnboundedSender<String>,
    running: Arc<Mutex<Option<Running>>>,
    broker: acp_transport::PermissionBroker,
}

#[async_trait::async_trait]
impl SessionHandle for GrokSessionHandle {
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

// ---------- 実機E2E（診断用・CI では #[ignore]） ----------
//
// `grok` CLI がインストール＆ログイン済みの実機で、UNICREW の実コード
// （GrokProvider → acp_transport）を通して 1 問投げ、AssistantText が
// 返ることを確かめる。実行:
//   cargo test grok_e2e -- --ignored --nocapture
#[cfg(test)]
mod grok_e2e {
    use super::*;
    use crate::providers::types::{AuthMode, PermissionMode, SpawnOpts};
    use crate::providers::CliProvider;

    #[test]
    #[ignore = "実機の grok CLI 導入・ログイン状況に依存する診断用"]
    fn ask_one_question() {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .unwrap();
        let local = tokio::task::LocalSet::new();
        local.block_on(&rt, async {
            let (tx, mut rx) = mpsc::unbounded_channel::<NormalizedEvent>();
            let provider = Arc::new(GrokProvider::new());
            let opts = SpawnOpts {
                session_id: "e2e-grok".to_string(),
                workspace: std::env::temp_dir().to_str().map(|s| s.to_string()),
                system_prompt: String::new(),
                model: String::new(),
                effort: None,
                auto_compact_window: None,
                service_tier: None,
                wsl_distro: None,
                claude_connection: Default::default(),
                apps: None,
                papers: None,
                claude_details: None,
                prompt_suggestions: false,
                tool_switches: Default::default(),
                auth_mode: AuthMode::Subscription,
                api_key: None,
                resume_cli_session_id: None,
                resume_on_this_pc: false,
                history_on_this_pc: false,
                permission_mode: PermissionMode::Plan,
            };
            let mut handle = provider
                .spawn_session(opts, tx)
                .await
                .expect("spawn_session failed");
            handle
                .send_user_message("1+1の答えを数字1文字だけ返して")
                .await
                .expect("send failed");

            let mut got_text = String::new();
            let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(180);
            loop {
                let ev = tokio::time::timeout_at(deadline, rx.recv()).await;
                match ev {
                    Ok(Some(NormalizedEvent::AssistantText { text, .. })) => {
                        print!("{}", text);
                        got_text.push_str(&text);
                    }
                    Ok(Some(NormalizedEvent::Result { subtype, .. })) => {
                        println!("\n[turn complete: {}]", subtype);
                        break;
                    }
                    Ok(Some(NormalizedEvent::Error { message, .. })) => {
                        panic!("provider error: {}", message);
                    }
                    Ok(Some(_)) => {}
                    Ok(None) => panic!("event channel closed"),
                    Err(_) => panic!("timeout: 180s以内に応答が完了しなかった"),
                }
            }
            let _ = handle.stop().await;
            assert!(
                got_text.contains('2'),
                "応答に 2 が含まれない: {:?}",
                got_text
            );
        });
    }
}
