//! 公式 CLI に、確認した MCP 一件のサインイン・サインアウトだけを任せる。
//! ブラウザーの戻り先、ログインの中身、CLI の出力はアプリに取り込まない。
use super::{agent_mcp_names, check_taken, codex_args, Command, Extra, Kind, Names, INVALID, STOP};
use crate::{mcp_names::valid, ui_lang::tr};
use serde::Deserialize;
use serde_json::json;
use std::{fs::OpenOptions, io::Write, path::Path, process::Stdio, time::Duration};
use tauri::WebviewWindow;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::{sync::Mutex, time::timeout};

#[cfg(test)]
mod tests;

const AVAILABLE: bool = cfg!(desktop);
const CHANGED: &str = "MCP_AUTH_CHANGED";
const FAILED: &str = "MCP_AUTH_UNCONFIRMED";
static ACTIVE: Mutex<()> = Mutex::const_new(());

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Action {
    Login,
    Logout,
}

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    provider: String,
    server: Extra,
    registered: bool,
    action: Action,
}

fn template(url: &str) -> Option<&'static str> {
    match url {
        "https://docsmcp.googleapis.com/mcp/v1" => Some("docs"),
        "https://mcp.slack.com/mcp" => Some("slack"),
        _ => None,
    }
}

impl Request {
    fn check(&self, names: &Names) -> Result<(), &'static str> {
        let row = &self.server;
        if !matches!(self.provider.as_str(), "codex" | "claude")
            || row.kind != Kind::Http
            || !row.value.starts_with("https://")
            || !super::valid_http(&row.value)
            || !valid(&self.provider, &row.name)
            || !row.name.starts_with(|c: char| c.is_ascii_alphanumeric())
        {
            return Err(INVALID);
        }
        if self.registered {
            let service = template(&row.value).ok_or(INVALID)?;
            if names.service(&row.name) != Some(service) {
                return Err(CHANGED);
            }
        } else {
            if !row.valid() || template(&row.value).is_some() {
                return Err(INVALID);
            }
            check_taken(std::slice::from_ref(row), names).map_err(|_| CHANGED)?;
        }
        Ok(())
    }
    async fn recheck(&self) -> Result<(), &'static str> {
        if !matches!(self.provider.as_str(), "codex" | "claude") {
            return Err(INVALID);
        }
        let names = agent_mcp_names(self.provider.clone(), None)
            .await
            .map_err(|_| CHANGED)?;
        self.check(&names)
    }

    fn prepare(&self, root: &Path) -> Result<Command, &'static str> {
        // 会話用の通信記録を経由しない。作業フォルダにある設定や実行物も読み込ませない。
        let mut cmd = crate::silent_command(&self.provider);
        cmd.current_dir(root)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .stdout(Stdio::null())
            .kill_on_drop(true)
            .env_remove("ANTHROPIC_API_KEY")
            .env_remove("ANTHROPIC_AUTH_TOKEN")
            .env_remove("OPENAI_API_KEY")
            .env_remove("MCP_CLIENT_SECRET")
            .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
            .env("DISABLE_AUTOUPDATER", "1");
        let name = &self.server.name;
        match self.provider.as_str() {
            "claude" if !self.registered => {
                // mcp login は対話用 --mcp-config を見ないため、今回専用の空のフォルダに1件だけ用意する。
                let entry = json!({"mcpServers":{(name):{"type":"http","url":self.server.value}}});
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(root.join(".mcp.json"))
                    .map_err(|_| FAILED)?;
                file.write_all(entry.to_string().as_bytes())
                    .map_err(|_| FAILED)?;
                file.flush().map_err(|_| FAILED)?;
                cmd.arg("--settings")
                    .arg(json!({"enabledMcpjsonServers":[name]}).to_string());
            }
            "claude" => {}
            "codex" => {
                cmd.args(["-c", "mcp_oauth_credentials_store=\"keyring\""]);
                if !self.registered {
                    codex_args(&mut cmd, std::slice::from_ref(&self.server));
                }
            }
            _ => return Err(INVALID),
        }
        let action = if self.action == Action::Login {
            "login"
        } else {
            "logout"
        };
        cmd.args(["mcp", action, name]);
        Ok(cmd)
    }
    async fn confirm(&self, window: &WebviewWindow) -> Result<(), &'static str> {
        let service = if self.provider == "claude" {
            "Claude"
        } else {
            "Codex"
        };
        let (question, button) = if self.action == Action::Login {
            (tr("この接続先に公式CLIでサインインします。ブラウザーで表示される相手と許可する操作を確認してください。ログインはCLIが管理し、ほかの会話でも使われる場合があります。","Sign in to this server with the CLI. Check the site and permissions in your browser. The CLI manages sign-in, which other conversations may also use."),tr("サインインへ","Continue to sign-in"))
        } else {
            (tr("この接続先のCLIでのログインを解除します。同じ登録を使うほかの会話やアプリにも影響します。登録自体は残り、再度使うにはサインインが必要です。","Sign out of this server in the CLI? This affects other conversations and apps using this entry. The entry remains and you will need to sign in again."),tr("サインアウト","Sign out"))
        };
        let (send, receive) = tokio::sync::oneshot::channel();
        let text = format!(
            "{service}\n{}\n{}\n\n{question}",
            self.server.name, self.server.value
        );
        window
            .dialog()
            .message(text)
            .parent(window)
            .title(tr("MCPのログインを確認", "Review MCP account access"))
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                button,
                tr("キャンセル", "Cancel"),
            ))
            .show(move |yes| {
                let _ = send.send(yes);
            });
        if receive.await.map_err(|_| STOP)? {
            Ok(())
        } else {
            Err(STOP)
        }
    }
}

async fn run(mut cmd: Command, limit: Duration) -> Result<(), &'static str> {
    // CLI の開いたブラウザーは終了しない。終了コード以外は取得しない。
    #[cfg(windows)]
    let (mut child, _group) =
        crate::process_group::ProcessGroup::alone(&mut cmd).map_err(|_| FAILED)?;
    #[cfg(not(windows))]
    let mut child = cmd.spawn().map_err(|_| FAILED)?;
    match timeout(limit, child.wait()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(_) => Err(FAILED),
        Err(_) => {
            child.kill().await.map_err(|_| FAILED)?;
            Err(FAILED)
        }
    }
}

#[tauri::command]
pub(crate) async fn agent_mcp_auth(
    window: WebviewWindow,
    request: Request,
) -> Result<(), &'static str> {
    if !AVAILABLE || window.label() != "main" {
        return Err(INVALID);
    }
    let _active = ACTIVE.try_lock().map_err(|_| "MCP_AUTH_BUSY")?;
    request.recheck().await?;
    timeout(Duration::from_secs(90), request.confirm(&window))
        .await
        .map_err(|_| STOP)??;
    request.recheck().await?;
    let folder = tempfile::Builder::new()
        .prefix("uc-mcp-")
        .tempdir()
        .map_err(|_| FAILED)?;
    let _cli = crate::cli_maintenance::start(&request.provider).map_err(|_| "MCP_AUTH_BUSY")?;
    let cmd = request.prepare(folder.path())?;
    let seconds = if request.action == Action::Login {
        300
    } else {
        45
    };
    if request.provider == "codex" {
        crate::providers::codex::login_changed();
    }
    let result = run(cmd, Duration::from_secs(seconds)).await;
    if request.provider == "codex" {
        crate::providers::codex::login_changed();
    }
    folder.close().map_err(|_| FAILED)?;
    result
}
