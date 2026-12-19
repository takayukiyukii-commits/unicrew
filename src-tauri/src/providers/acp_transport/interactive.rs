//! fx の会話と、Gemini・Cursor で許可を聞く場合は公式 CLI の ACP モードを使う。
//! 通信に失敗しても、対話できない起動方法に切り替えて依頼を再送しない。
use super::{run_session, Model, PermissionBroker, SessionOpen};
use crate::providers::{
    stop_running,
    types::{NormalizedEvent as Event, ProviderError, SpawnOpts},
    Running, SessionHandle,
};
use std::{process::Stdio, sync::Arc};
use tokio::{
    process::Command,
    sync::{mpsc, Mutex},
};

fn failed() -> ProviderError {
    ProviderError::Session(crate::ui_lang::tr(
        "AI の対話モードを開けませんでした。CLI の版とログイン状態を確認してください。",
        "Could not open interactive mode. Check your CLI version and sign-in.",
    ))
}

pub(super) async fn command(
    provider: &str,
    folder: &str,
) -> Result<(Command, String), ProviderError> {
    if !std::path::Path::new(folder).is_absolute() || !std::path::Path::new(folder).is_dir() {
        return Err(failed());
    }
    let (mut cmd, cwd) = match provider {
        "fx" => crate::providers::fx::command(folder).await?,
        "gemini" => {
            let mut cmd = crate::build_silent_command("gemini");
            cmd.args(["--acp", "--approval-mode", "default"]);
            (cmd, folder.to_string())
        }
        "cursor" => {
            let args = ["acp".to_owned()];
            #[cfg(windows)]
            {
                let distro = crate::wsl::wsl_user_distro().await.map_err(|_| failed())?;
                let path = crate::wsl::linux_path(&distro, folder)
                    .await
                    .map_err(ProviderError::Session)?;
                (
                    crate::providers::cursor::build_cursor_command(&distro, &args),
                    path,
                )
            }
            #[cfg(not(windows))]
            {
                (
                    crate::providers::cursor::build_cursor_command(&args),
                    folder.to_string(),
                )
            }
        }
        _ => return Err(failed()),
    };
    cmd.current_dir(folder);
    Ok((cmd, cwd))
}

struct Interactive {
    first: Option<String>,
    prompts: mpsc::UnboundedSender<String>,
    running: Arc<Mutex<Option<Running>>>,
    broker: PermissionBroker,
}

#[async_trait::async_trait]
impl SessionHandle for Interactive {
    async fn send_user_message(&mut self, text: &str) -> Result<(), ProviderError> {
        let prompt = match self.first.take().filter(|s| !s.is_empty()) {
            Some(instructions) => format!("{instructions}\n\n---\n\n{text}"),
            None => text.to_string(),
        };
        self.prompts.send(prompt).map_err(|_| failed())
    }
    async fn send_permission_response(
        &mut self,
        id: &str,
        decision: &str,
    ) -> Result<(), ProviderError> {
        if self.broker.complete(id, decision).await {
            Ok(())
        } else {
            Err(failed())
        }
    }
    async fn stop(&mut self) -> Result<(), ProviderError> {
        stop_running(&self.running).await
    }
}

pub(crate) async fn start(
    provider: &'static str,
    opts: SpawnOpts,
    events: mpsc::UnboundedSender<Event>,
) -> Result<Box<dyn SessionHandle>, ProviderError> {
    let folder = opts.workspace.as_deref().ok_or_else(failed)?;
    let (mut cmd, cwd) = command(provider, folder).await?;
    let model = if provider=="fx" {
        crate::providers::fx::selected(&opts.model)?
    } else if opts.model.is_empty() {
        Model::Any
    } else if super::models::valid_id(&opts.model) && !opts.model.contains([':', '/']) {
        if provider == "gemini" {
            cmd.arg("--model").arg(&opts.model);
        }
        Model::Explicit(opts.model)
    } else {
        return Err(ProviderError::Session("ACP_SELECTION_UNAVAILABLE".into()));
    };
    let open = SessionOpen {
        resume: opts.resume_cli_session_id,
        model,
        mode: (provider == "gemini").then_some("default"),
        ask: true,
        ..Default::default()
    };
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut group = Running::launch(&mut cmd).map_err(|_| failed())?;
    let input = group.child.stdin.take().ok_or_else(failed)?;
    let output = group.child.stdout.take().ok_or_else(failed)?;
    let running = Arc::new(Mutex::new(Some(group)));
    let ended = running.clone();
    let (prompts, rx) = mpsc::unbounded_channel();
    let broker = PermissionBroker::new();
    let replies = broker.clone();
    let id = opts.session_id;
    events
        .send(Event::Ready {
            session_id: id.clone(),
        })
        .map_err(|_| failed())?;
    tokio::spawn(async move {
        if let Err(error) = run_session(
            provider,
            Some(cwd),
            id.clone(),
            events.clone(),
            replies,
            open,
            rx,
            input,
            output,
        )
        .await
        {
            let message = super::connection_error(provider, &error);
            let _ = events.send(Event::Error {
                session_id: id,
                message,
            });
        }
        if stop_running(&ended).await.is_err() {
            eprintln!("[unicrew/acp] 接続を閉じた後に AI の終了を確認できませんでした");
        }
    });
    Ok(Box::new(Interactive {
        first: Some(opts.system_prompt),
        prompts,
        running,
        broker,
    }))
}
