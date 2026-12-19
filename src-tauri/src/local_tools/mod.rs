//! 内部の会話と、本人がその都度確認する外部アプリ用の入口とを分ける。
// T3 Code 64fe9a63 apps/server/src/mcp/McpSessionRegistry.ts / McpInvocationContext.ts の
// 起動ごとの合言葉・有効期間と権限の分離を端末内向けに変更。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
mod catalog;
pub(crate) mod outside;
mod visual;
#[cfg(test)]
mod tests;
mod transport;
pub(crate) use transport::{line as read_line, skip_line};

use serde::Serialize;
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::Emitter;
use tokio::{
    process::Command,
    sync::{oneshot, watch, Mutex},
    time::timeout,
};

pub(crate) const SERVER: &str = "unicrew-chat";
pub(crate) const FAILED: &str = "CHAT_TOOLS_FAILED";
const ARG: &str = "--unicrew-chat-tools";
const STALE: &str = "The conversation is no longer accepting this request.";

#[derive(Serialize)]
struct Invocation {
    kind: &'static str,
    session_id: String,
    request_id: String,
    expires_at: u64,
    action: String,
    arguments: Value,
}

type Answer = (bool, String);

/// この接続で検索・呼出しの候補に含めてよい操作。実行前にも画面で設定を確かめる。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ToolGroup {
    Delegation, Project, Mcp, Question, Browser, Device, Github, Feedback, Private, Links, Workflow, Output,
}

struct Context {
    owner: String,
    session: String,
    active: Arc<AtomicBool>,
    pending: Mutex<Option<(String, oneshot::Sender<Answer>, bool)>>,
    emit: Box<dyn Fn(Invocation) -> bool + Send + Sync>,
    /// 設定を読む・変える道具を見せる（追補630・本人が許したときだけ）。
    settings: bool,
    workspace: bool,
    groups: Vec<ToolGroup>,
    outside: Option<outside::Access>,
}

impl Context {
    fn live(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }

    async fn ask(&self, action: &str, arguments: Value) -> Result<Answer, &'static str> {
        if !self.live() {
            return Err(STALE);
        }
        let id = transport::random().map_err(|_| STALE)?;
        let (send, receive) = oneshot::channel();
        {
            let mut pending = self.pending.lock().await;
            if pending
                .as_ref()
                .is_some_and(|(_, previous, _)| !previous.is_closed())
            {
                return Err("A tool is already in progress.");
            }
            *pending = Some((id.clone(), send, visual::supported(action)));
        }
        // 画面に確認を出す呼び出しでも、期限後の許可を受け付けない。
        let limit = Duration::from_secs(90);
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| STALE)?;
        let sent = (self.emit)(Invocation {
            kind: "conversation_tool",
            expires_at: (now + limit).as_millis() as u64,
            session_id: self.session.clone(),
            request_id: id.clone(),
            action: action.into(),
            arguments,
        });
        let result = if sent {
            timeout(limit, receive)
                .await
                .ok()
                .and_then(Result::ok)
                .ok_or(STALE)
        } else {
            Err(STALE)
        };
        let mut pending = self.pending.lock().await;
        if pending.as_ref().is_some_and(|(key, _, _)| key == &id) {
            pending.take();
        }
        result
    }

    async fn answer(
        &self,
        window: &str,
        request: &str,
        ok: bool,
        message: String,
    ) -> Result<(), String> {
        if window != self.owner || !self.live() || message.len() > visual::LIMIT || message.contains('\0') {
            return Err(FAILED.into());
        }
        let mut pending = self.pending.lock().await;
        if !pending.as_ref().is_some_and(|(key, _, visual)| key == request &&
            (message.len() <= 16384 || (ok && *visual))) {
            return Err(FAILED.into());
        }
        let (_, send, _) = pending.take().ok_or(FAILED)?;
        send.send((ok, message)).map_err(|_| FAILED.into())
    }
}

// 起動パラメータのコピーには合言葉を持たせない。プロセスを新しくするたびに以前の窓口を閉じる。
#[derive(Clone)]
pub(crate) struct Bridge {
    context: Arc<Context>,
    generation: watch::Sender<u64>,
}
impl std::fmt::Debug for Bridge {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ConversationBridge")
    }
}
impl Bridge {
    pub(crate) fn new(
        window: &tauri::WebviewWindow,
        session: &str,
        active: Arc<AtomicBool>,
        settings: bool,
        workspace: bool,
        groups: Vec<ToolGroup>,
    ) -> Self {
        let target = window.clone();
        Self::from_context(Context {
            owner: window.label().to_owned(),
            session: session.to_owned(),
            active,
            settings,
            workspace,
            groups,
            outside: None,
            pending: Mutex::new(None),
            emit: Box::new(move |call| {
                let Ok(json) = serde_json::to_string(&call) else {
                    return false;
                };
                target
                    .emit_to(
                        tauri::EventTarget::webview_window(target.label()),
                        "agent:event",
                        json,
                    )
                    .is_ok()
            }),
        })
    }

    fn from_context(context: Context) -> Self {
        Self {
            context: Arc::new(context),
            generation: watch::channel(0).0,
        }
    }

    pub(crate) async fn answer(
        &self,
        label: &str,
        id: &str,
        ok: bool,
        message: String,
    ) -> Result<(), String> {
        self.context.answer(label, id, ok, message).await
    }

    pub(crate) fn revoke(&self) {
        self.generation.send_modify(|n| *n = n.wrapping_add(1));
    }

    fn start(&self, cmd: &mut Command) -> Result<String, String> {
        let path = std::env::current_exe().map_err(|_| FAILED)?;
        let file = path.to_str().ok_or(FAILED)?;
        transport::issue(cmd, self.context.clone(), &self.generation)?;
        Ok(file.to_owned())
    }

    pub(crate) fn claude_entry(&self, cmd: &mut Command) -> Result<Value, String> {
        Ok(json!({"type":"stdio","command":self.start(cmd)?,"args":[ARG]}))
    }

    pub(crate) fn codex_arg(&self, cmd: &mut Command) -> Result<(), String> {
        let file = toml::Value::String(self.start(cmd)?);
        let pass = [transport::ENDPOINT, transport::NONCE];
        cmd.arg("-c").arg(format!(
            "mcp_servers.{SERVER}={{command={file},args=['{ARG}'],env_vars=['{}','{}']}}",
            pass[0], pass[1]
        ));
        Ok(())
    }
}

// この専用引数は GUI や単一起動プラグインの初期化前に処理する。
pub fn run_if_stdio() {
    let external = outside::wire::requested();
    if external && !outside::AVAILABLE { std::process::exit(1); }
    if !external && std::env::args_os().nth(1).as_deref() != Some(std::ffi::OsStr::new(ARG)) {
        return;
    }
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        std::process::exit(1)
    };
    let result = if external {
        runtime.block_on(outside::wire::stdio())
    } else {
        runtime.block_on(transport::stdio())
    };
    if let Err(error) = &result {
        eprintln!(
            "[unicrew] 会話の道具に接続できませんでした ({:?})",
            error.kind()
        );
    }
    runtime.shutdown_background();
    std::process::exit(if result.is_ok() { 0 } else { 1 })
}
