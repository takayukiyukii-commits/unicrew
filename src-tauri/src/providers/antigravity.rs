//! Antigravity CLI（Google 公式 agy）を ACP で使う。個人のログインは CLI が扱う。
//! 親プロセスに残った鍵や設定を引き継がない。別途登録した接続だけを本人の確認後に選ぶ。

use crate::providers::types::{NormalizedEvent, ProviderError, SpawnOpts};
use crate::providers::{acp_transport, CliProvider, Running, SessionHandle};
use std::process::Stdio;
use std::sync::Arc;
use tokio::process::Command;
use tokio::sync::{mpsc, Mutex};

pub(crate) const AUTH_METHOD: &str = "oauth-personal";
/// 画面が次にすることを案内するための印（lib/office/agent-failure.ts と同じ文字）。
const LOGIN_NEEDED: &str = "ANTIGRAVITY_LOGIN_NEEDED";
const UPDATE_NEEDED: &str = "ANTIGRAVITY_UPDATE_NEEDED";

// 外す名前は T3 Code 64fe9a63 apps/server/src/provider/antigravityAuthSupport.ts の removedEnvironmentKeys から。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
const REMOVED: [&str; 21] = [
    "AGY_ADC_AUTH",
    "GOOGLE_GEMINI_BASE_URL",
    "GOOGLE_VERTEX_BASE_URL",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_CLOUD_LOCATION",
    "GOOGLE_CLOUD_QUOTA_PROJECT",
    "GOOGLE_GENAI_USE_VERTEXAI",
    "GCLOUD_PROJECT",
    "CLOUDSDK_CORE_PROJECT",
    "AGY_ACP_CCPA_PROJECT",
    "AGY_ACP_ENABLE_OAUTH",
    "GEMINI_HOME",
    "AGY_ACP_FORCE_FILE_STORAGE",
    "AGY_CLI_DISABLE_AUTO_UPDATE",
    "BROWSER",
    "PYTHONUNBUFFERED",
    "ELECTRON_RUN_AS_NODE",
    "CHROME_CRASHPAD_PIPE_NAME",
];

/// 従量課金の方式に替わる環境変数を、子に渡さない。値は読まない。
fn clean_env(cmd: &mut std::process::Command) {
    for name in REMOVED {
        // Windows では大文字小文字の違う同じ名前も外れる（標準ライブラリが同じ名前として扱う）。
        cmd.env_remove(name);
    }
    // 会話の途中で CLI が入れ替わらないようにする。"1" では止まらない。
    cmd.env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
}

/// `agy` の起動は、会話・状態の確認・ログイン・ログアウトの全部がここを通る。
pub(crate) fn command(args: &[&str]) -> Command {
    let mut cmd = crate::build_silent_command("agy");
    cmd.args(args);
    clean_env(cmd.as_std_mut());
    cmd
}

/// モデル一覧を取得するときも、会話を始めるときも同じ制限で起動する。
pub(crate) fn acp_command() -> Command {
    // 読み取り時も含め、本人のGoogleログインのまま、会話ごとに分ける。
    command(&["acp", "--disable-telemetry", "--sandbox", "--process-per-session"])
}

/// 会話に出す理由。相手のエラーの本文は出さない。
fn failure(error: &agent_client_protocol::Error) -> String {
    match error.data.as_ref().and_then(|data| data.as_str()) {
        Some(acp_transport::LOGIN_NEEDED) => LOGIN_NEEDED.into(),
        Some(acp_transport::AUTH_METHOD_MISSING) => UPDATE_NEEDED.into(),
        Some(acp_transport::NO_ANSWER) => acp_transport::NO_ANSWER.into(),
        Some("ACP_SELECTION_UNAVAILABLE" | "ACP_PERMISSION_UNAVAILABLE") => acp_transport::connection_error("antigravity", error),
        _ => format!("Antigravity ACP error ({})", i32::from(error.code)),
    }
}

pub struct AntigravityProvider;

#[async_trait::async_trait]
impl CliProvider for AntigravityProvider {
    fn id(&self) -> &'static str {
        "antigravity"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: mpsc::UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        let (mut cmd, method) = crate::cli_profile::google::command().await.map_err(|e|
            ProviderError::Session(if e=="LOGIN" {LOGIN_NEEDED.into()} else {e}))?;
        if let Some(ws) = &opts.workspace {
            cmd.current_dir(ws);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut running = Running::launch(&mut cmd)
            .map_err(|e| ProviderError::SpawnFailed(format!("agy acp spawn failed: {e}")))?;
        let take = |part: &str| ProviderError::Session(format!("{part} take failed"));
        let stdin = running.child.stdin.take().ok_or_else(|| take("stdin"))?;
        let stdout = running.child.stdout.take().ok_or_else(|| take("stdout"))?;

        let session_id = opts.session_id;
        let _ = event_sender.send(NormalizedEvent::Ready { session_id: session_id.clone() });
        let (prompt_tx, prompt_rx) = mpsc::unbounded_channel::<String>();
        let broker = acp_transport::PermissionBroker::new();
        let running = Arc::new(Mutex::new(Some(running)));

        let (workspace, broker_for_loop, ended) = (opts.workspace, broker.clone(), running.clone());
        let open = acp_transport::SessionOpen {
            resume: opts.resume_cli_session_id,
            model: acp_transport::Model::requested(&opts.model),
            auth: Some(method),
            effort: opts.effort,
            ask: true,
            read_only: opts.permission_mode == super::types::PermissionMode::Plan,
            mode: Some("default"),
            ..Default::default()
        };
        tokio::spawn(async move {
            let result = acp_transport::run_session(
                "antigravity",
                workspace,
                session_id.clone(),
                event_sender.clone(),
                broker_for_loop,
                open,
                prompt_rx,
                stdin,
                stdout,
            )
            .await;
            if let Err(e) = result {
                let _ = event_sender.send(NormalizedEvent::Error { session_id, message: failure(&e) });
            }
            let _ = super::stop_running(&ended).await;
        });
        Ok(Box::new(AntigravitySessionHandle { prompt_tx, running, broker }))
    }
}

struct AntigravitySessionHandle {
    prompt_tx: mpsc::UnboundedSender<String>,
    running: Arc<Mutex<Option<Running>>>,
    broker: acp_transport::PermissionBroker,
}

#[async_trait::async_trait]
impl SessionHandle for AntigravitySessionHandle {
    async fn send_user_message(&mut self, text: &str) -> Result<(), ProviderError> {
        self.prompt_tx
            .send(text.to_string())
            .map_err(|_| ProviderError::Session("ACP loop not running".to_string()))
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

    #[test]
    fn billing_and_home_variables_never_reach_the_cli() {
        // 名前は実装の表を写さずに書く。表から1つ抜けたら落ちる。
        let names = "GEMINI_API_KEY GOOGLE_API_KEY GOOGLE_APPLICATION_CREDENTIALS GOOGLE_CLOUD_PROJECT \
            GOOGLE_CLOUD_LOCATION GOOGLE_CLOUD_QUOTA_PROJECT GOOGLE_GENAI_USE_VERTEXAI GCLOUD_PROJECT \
            CLOUDSDK_CORE_PROJECT AGY_ACP_CCPA_PROJECT AGY_ACP_ENABLE_OAUTH GEMINI_HOME \
            AGY_ACP_FORCE_FILE_STORAGE BROWSER PYTHONUNBUFFERED ELECTRON_RUN_AS_NODE CHROME_CRASHPAD_PIPE_NAME \
            AGY_ADC_AUTH GOOGLE_GEMINI_BASE_URL GOOGLE_VERTEX_BASE_URL";
        let mut cmd = std::process::Command::new("agy");
        for name in names.split_whitespace() {
            cmd.env(name, "x");
        }
        #[cfg(windows)]
        cmd.env("gemini_api_key", "x").env("Google_Api_Key", "x");
        cmd.env("AGY_CLI_DISABLE_AUTO_UPDATE", "1").env("PATH_FOR_TEST", "kept");
        clean_env(&mut cmd);
        let left: Vec<_> = cmd.get_envs().filter(|(_, value)| value.is_some()).collect();
        assert_eq!(left, [
            ("AGY_CLI_DISABLE_AUTO_UPDATE".as_ref(), Some("true".as_ref())),
            ("PATH_FOR_TEST".as_ref(), Some("kept".as_ref())),
        ]);
        // 親から受け継ぐ分も、外す指定として残る。
        for name in names.split_whitespace() {
            assert!(cmd.get_envs().any(|(key, value)| key.eq_ignore_ascii_case(name) && value.is_none()), "{name}");
        }
    }

    #[test]
    fn every_start_goes_through_the_same_cleaning() {
        let cmd = command(&["login", "--status"]);
        let envs: Vec<_> = cmd.as_std().get_envs().collect();
        assert!(envs.contains(&("GEMINI_API_KEY".as_ref(), None)));
        assert_eq!(cmd.as_std().get_args().collect::<Vec<_>>(), ["login", "--status"]);
    }

    #[test]
    fn a_failure_is_a_known_mark_or_a_number_never_the_text_from_the_cli() {
        use agent_client_protocol::Error;
        assert_eq!(failure(&Error::internal_error().data("LOGIN_NEEDED")), "ANTIGRAVITY_LOGIN_NEEDED");
        assert_eq!(failure(&Error::internal_error().data("AUTH_METHOD_MISSING")), "ANTIGRAVITY_UPDATE_NEEDED");
        assert_eq!(failure(&Error::internal_error().data("ACP_NO_ANSWER")), "ACP_NO_ANSWER");
        let raw = Error::new(-32603, "https://accounts.example/secret").data("token");
        assert_eq!(failure(&raw), "Antigravity ACP error (-32603)");
    }
}
