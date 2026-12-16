//! OpenCode（sst 製、MIT）プロバイダ。
//!
//! UNICREW から `opencode acp` subprocess を起動し、業界標準 ACP プロトコル
//! （JSON-RPC over stdio）で型付き通信する。Goose とロジックは同形、起動 CLI のみ差異。
//!
//! ## 経緯
//!
//! OpenCode は v0.x 以降 ACP（Agent Client Protocol）を一級サポートしており、
//! `opencode acp` で stdio JSON-RPC のサブプロセス起動が公式 docs に明記されている
//! （`https://opencode.ai/docs/acp/`、2026-05-11 確認）。
//! Sprint 0 で導入した `acp_transport` 共通レイヤーをそのまま流用できるため、
//! Goose と同形の薄いラッパで対応する。
//!
//! ## アーキテクチャ
//!
//! Goose と完全に同じ（`providers/goose.rs` のドキュメント参照）。
//! 違いは `Command::new("opencode")` を `acp` サブコマンドで起動する点のみ。
//!
//! ## 参考
//!
//! - OpenCode ACP docs: <https://opencode.ai/docs/acp/>
//! - protocol spec: <https://agentclientprotocol.com>

use crate::providers::types::{NormalizedEvent, ProviderError, SpawnOpts};
use crate::providers::acp_transport::Model;
use crate::providers::opencode_local::{choose, on_this_pc, LocalChoice};
use crate::providers::{acp_transport, CliProvider, Running, SessionHandle};
use serde_json::Value;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::sync::{mpsc, Mutex};

/// ネットの無料の AI で動くことを伝える印（lib/agent-marks.ts と同じ文字）。
const ONLINE_NOTICE: &str = "OPENCODE_ONLINE";

/// 会話に答えさせるモデルと、会話を PC の外へ送るときのお知らせ。続きから始めるときも同じ。
fn plan(choice: LocalChoice) -> (Model, Option<&'static str>) {
    match choice {
        LocalChoice::Local { model, .. } => (Model::Local(format!("ollama/{model}")), None),
        // 設定に書いたモデルが一覧に無いと、OpenCode は黙って外の AI に替える。中の物を選んだ人の話は、替わったら送らない。
        LocalChoice::UserChosen { model: Some(model) } if on_this_pc(&model) => (Model::Local(model), None),
        LocalChoice::UserChosen { model } => (Model::Chosen(model), None),
        LocalChoice::NoOllama => (Model::Any, Some(ONLINE_NOTICE)),
    }
}

/// `opencode export` の記録で、最後に答えたモデルが外の物か。
/// ACP の返事では分からない（会話のモデルが今の一覧に無いと、OpenCode は既定のモデルの名前を返す）。
fn answered_outside(record: &Value) -> bool {
    let Some(last) = record["messages"].as_array().and_then(|all| all.last()) else { return false };
    // 最後が利用者の発言（返事の前に止めた）なら、ここには無いので false になる
    match (last["info"]["providerID"].as_str(), last["info"]["modelID"].as_str()) {
        (Some(provider), Some(model)) => !on_this_pc(&format!("{provider}/{model}")),
        _ => false,
    }
}

/// OpenCode の会話の番号か。それ以外の文字は、起動の引数に渡さない。
fn usable_id(id: &str) -> bool {
    id.starts_with("ses_") && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// OpenCode がこの PC に残している会話の記録。本文は伏せて受け取る。AI には何も送らない。
async fn saved_record(id: &str, workspace: Option<&str>) -> Option<Value> {
    if !usable_id(id) {
        return None;
    }
    let mut cmd = crate::build_silent_command("opencode");
    cmd.args(["export", "--sanitize", id]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    if let Some(dir) = workspace {
        cmd.current_dir(dir);
    }
    let mut running = Running::launch(&mut cmd).ok()?;
    let mut out = running.child.stdout.take()?;
    let mut text = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(30), out.read_to_end(&mut text)).await;
    let _ = running.stop().await;
    serde_json::from_slice(&text).ok()
}

/// 前の会話を、外の AI で続けてよいか。最後に外の AI が答えていれば、それまでの話はもう外に渡っている。確かめられなければ渡さない。
async fn may_leave(id: String, workspace: Option<String>) -> bool {
    saved_record(&id, workspace.as_deref()).await.is_some_and(|record| answered_outside(&record))
}

pub struct OpenCodeProvider;

impl OpenCodeProvider {
    pub fn new() -> Self {
        Self
    }
}

#[async_trait::async_trait]
impl CliProvider for OpenCodeProvider {
    fn id(&self) -> &'static str {
        "opencode"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: mpsc::UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        // `opencode acp` を subprocess として起動。
        let mut cmd = acp_transport::launch::conversation("opencode", opts.workspace.as_deref())?;
        // このPCの Ollama につなぐ（利用者が OpenCode でモデルを選んでいればそのまま・2026-12-06）
        let choice = choose(opts.workspace.as_deref().map(std::path::Path::new)).await;
        if let LocalChoice::Local { config, .. } = &choice {
            cmd.env("OPENCODE_CONFIG_CONTENT", config);
        }
        let (model, notice) = plan(choice);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // 読む所が無い。つないだままにすると、たまったところで AI が止まる。
            .stderr(Stdio::null());

        let mut running = Running::launch(&mut cmd)
            .map_err(|e| ProviderError::SpawnFailed(format!("opencode acp spawn failed: {e}")))?;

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

        let session_id_for_loop = opts.session_id.clone();
        let workspace = opts.workspace;
        let mut open = acp_transport::SessionOpen { resume: opts.resume_cli_session_id, model, notice, ..Default::default() };
        if let Some(id) = open.resume.clone().filter(|_| opts.resume_on_this_pc) {
            open.may_leave = Some(Box::pin(may_leave(id, workspace.clone())));
        }
        let event_sender_for_loop = event_sender;

        let broker = acp_transport::PermissionBroker::new();
        let broker_for_perm = broker.clone();

        let running = Arc::new(Mutex::new(Some(running)));
        let ended = running.clone();

        tokio::spawn(async move {
            let result = acp_transport::run_session(
                "opencode",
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
                    message: format!("opencode ACP error: {e:?}"),
                });
            }

            let _ = super::stop_running(&ended).await;
        });

        Ok(Box::new(OpenCodeSessionHandle {
            prompt_tx,
            running,
            broker,
        }))
    }
}

pub struct OpenCodeSessionHandle {
    prompt_tx: mpsc::UnboundedSender<String>,
    running: Arc<Mutex<Option<Running>>>,
    broker: acp_transport::PermissionBroker,
}

#[async_trait::async_trait]
impl SessionHandle for OpenCodeSessionHandle {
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn 起動のたびにモデルを決め_外へ送るときは必ず知らせる() {
        let local = LocalChoice::Local { config: String::new(), model: "qwen3:8b".into() };
        assert_eq!(plan(local), (Model::Local("ollama/qwen3:8b".into()), None));
        let chosen = LocalChoice::UserChosen { model: Some("openai/gpt-5.5".into()) };
        assert_eq!(plan(chosen), (Model::Chosen(Some("openai/gpt-5.5".into())), None));
        // 設定で選んだ物でも、この PC の中のモデルなら、中の物として扱う（印が付き、外の AI に替わったら止まる）。
        let here = LocalChoice::UserChosen { model: Some("ollama/qwen3:8b".into()) };
        assert_eq!(plan(here), (Model::Local("ollama/qwen3:8b".into()), None));
        for away in [Some("ollama/qwen3-coder:480b-cloud".to_owned()), None] {
            assert_eq!(plan(LocalChoice::UserChosen { model: away.clone() }), (Model::Chosen(away), None));
        }
        let (model, notice) = plan(LocalChoice::NoOllama);
        assert_eq!(model, Model::Any);
        assert_eq!(notice, Some(ONLINE_NOTICE));
    }

    /// OpenCode 1.19.6 の `export --sanitize` の形。
    fn record(models: &[(&str, &str)]) -> Value {
        json!({ "info": {}, "messages": models.iter().flat_map(|(provider, model)| [
            json!({ "info": { "role": "user", "model": { "providerID": provider, "modelID": model } }, "parts": [] }),
            json!({ "info": { "role": "assistant", "providerID": provider, "modelID": model }, "parts": [] }),
        ]).collect::<Vec<_>>() })
    }

    #[test]
    fn 外の_ai_が最後に答えた会話だけ_外で続けてよい() {
        const HERE: (&str, &str) = ("ollama", "qwen3:8b");
        const AWAY: (&str, &str) = ("opencode", "big-pickle");
        let mut waiting = record(&[AWAY, HERE]);
        waiting["messages"].as_array_mut().unwrap().pop(); // 中のモデルに頼んで、返事が来る前に止めた
        for (record, outside) in [
            (record(&[AWAY]), true),
            (record(&[HERE, AWAY]), true),
            (record(&[("ollama", "glm-5:cloud")]), true),
            (record(&[HERE]), false),
            (record(&[AWAY, HERE]), false),
            (waiting, false),
            (record(&[]), false),
            (json!({ "messages": [{ "info": { "role": "assistant" } }] }), false),
        ] {
            assert_eq!(answered_outside(&record), outside, "{record}");
        }
    }

    #[tokio::test]
    async fn 会話の番号でない文字は_引数に渡さず_外で続けない() {
        assert!(usable_id("ses_d85fc6004ffevyBjGzv5PEf1hU"));
        for id in ["", "--help", "ses_1 & calc", "ses_../x"] {
            assert!(!usable_id(id), "{id}");
            assert!(!may_leave(id.into(), None).await);
        }
    }
}
