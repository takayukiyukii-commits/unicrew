//! AI 側に残っている会話の一覧と、過去の発言の読み込み。
//! 1回の操作で1度だけ起動し、終わりでも失敗でも子孫まで止める。
//! 履歴の一覧・読込では新規会話を作らない。候補取得ボタンだけ空の会話を開く。全操作で依頼は送らない。
//! 一覧の上限と、読み込みに対応するかの見分けは T3 Code 64fe9a63
//! packages/provider-acp-registry/src/server/probe.ts の listAcpRegistrySessions を参照。
//! Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)

use super::conversation::{needs_login, Incoming, Update, LAST_WORDS, MAX_SESSION_ID};
use super::launch;
use crate::providers::Running;
use agent_client_protocol::schema::{
    InitializeRequest, InitializeResponse, ListSessionsRequest, LoadSessionRequest, NewSessionRequest, ProtocolVersion,
    RequestPermissionOutcome, RequestPermissionRequest, RequestPermissionResponse, SessionId, SessionInfo,
};
use agent_client_protocol::{Agent, ByteStreams, Client, ConnectionTo, UntypedMessage};
use serde::Serialize;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tokio::sync::Mutex;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::process::{ChildStdin, ChildStdout, Command};
use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};

/// 起動から終わりまで。
const LIMIT: Duration = Duration::from_secs(60);
const MAX_TITLE: usize = 200;
const MAX_CURSOR: usize = 64 * 1024;
const MAX_ROWS: usize = 256;
/// 作業フォルダの会話が1件も無いページが続くとき、先へ進む回数。
const MAX_PAGES: usize = 20;
// 本文の上限は lib/office/imported-chat.ts と同じ（あちらは文字数、こちらはバイトで数えるので、必ず収まる）。
const MAX_TEXT: usize = 1024 * 1024;
const MAX_LINE: usize = 200_000;
const MAX_LINES: usize = 2000;

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct AcpSessionRow {
    id: String,
    title: Option<String>,
    updated_at: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct AcpSessionPage {
    rows: Vec<AcpSessionRow>,
    next_cursor: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct AcpLine {
    role: &'static str,
    text: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct AcpSessionText {
    lines: Vec<AcpLine>,
    /// 長いので、新しい方だけを残した。
    truncated: bool,
}

#[derive(Debug, PartialEq)]
pub(crate) enum ManageError {
    Unsupported,
    LoginNeeded,
    Timeout,
    Failed,
}

/// 画面に返すのは印だけ。相手のエラーの本文は渡さず、ログにも出さない。
impl From<ManageError> for String {
    fn from(error: ManageError) -> Self {
        match error {
            ManageError::Unsupported => "UNSUPPORTED",
            ManageError::LoginNeeded => "LOGIN",
            ManageError::Timeout => "TIMEOUT",
            ManageError::Failed => "FAILED",
        }
        .into()
    }
}

type Answer<T> = agent_client_protocol::Result<Result<T, ManageError>>;

/// 選択した接続先でだけ実行する。空の会話の設定からモデル ID だけを取り出す。
#[tauri::command]
pub(crate) async fn agent_named_models(provider: String, workspace: String) -> Result<Vec<String>, String> {
    use crate::providers::opencode;
    let folder = PathBuf::from(&workspace);
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("FAILED".into());
    }
    if provider=="muse" {return crate::providers::muse::catalog::list(&workspace,None).await;}
    if provider=="pi" {return crate::providers::pi::catalog::list(&workspace,None).await;}
    let (mut cmd, folder) = match provider.as_str() {
        "gemini" | "cursor" | "fx" => {
            let (cmd, cwd) = super::interactive::command(&provider, &workspace).await
                .map_err(|_| "UNSUPPORTED".to_string())?;
            (cmd, PathBuf::from(cwd))
        }
        "antigravity" => return antigravity_choices(folder,None).await,
        _ => prepare(&provider, &workspace)?,
    };
    let base = if provider == "opencode" { Some(opencode::catalog_for(&mut cmd, &workspace).await) } else { None };
    let mut ids = run(cmd, LIMIT, |input, output| model_ids(input, output, folder, base, &provider)).await?;
    if matches!(provider.as_str(), "gemini" | "cursor") {
        ids.retain(|id| !id.contains([':', '/']));
    }
    Ok(ids)
}

/// 実際に選択を許されたモデルと強さだけを返す。本文は一度も渡さない。
#[tauri::command]
pub(crate) async fn antigravity_model_levels(workspace: String, model: String) -> Result<Vec<String>, String> {
    if !super::models::valid_id(&model) {return Err("UNSUPPORTED".into())}
    antigravity_choices(PathBuf::from(workspace), Some(model)).await
}

pub(crate) async fn antigravity_choices(folder: PathBuf, model: Option<String>) -> Result<Vec<String>, String> {
    if !folder.is_absolute() || !folder.is_dir() {return Err("FAILED".into())}
    let (mut cmd,method)=crate::cli_profile::google::command().await?;
    cmd.current_dir(&folder);
    Ok(run(cmd,LIMIT,|input,output| agy_choices(input,output,folder,model,method)).await?)
}

async fn agy_choices(
    input: impl AsyncWrite + Send + 'static,
    output: impl AsyncRead + Send + 'static,
    folder: PathBuf,
    model: Option<String>,
    method: &'static str,
) -> Result<Vec<String>, ManageError> {
    levels_for(input, output, folder, model, "antigravity", Some(method)).await
}

#[tauri::command]
pub(crate) async fn acp_model_levels(provider:String, workspace:String, model:String) -> Result<Vec<String>,String> {
    let name=match provider.as_str() {
        "goose"=>"goose",
        "codex-acp"=>"codex-acp",
        _=>return Err("UNSUPPORTED".into()),
    };
    if !super::models::valid_id(&model) {return Err("UNSUPPORTED".into())}
    let _guard=crate::cli_maintenance::start(name)?;
    let (cmd,folder)=prepare(name,&workspace)?;
    Ok(run(cmd,LIMIT,|input,output| levels_for(input,output,folder,Some(model),name,None)).await?)
}

async fn levels_for(
    input: impl AsyncWrite + Send + 'static,
    output: impl AsyncRead + Send + 'static,
    folder: PathBuf,
    model: Option<String>,
    provider: &'static str,
    method: Option<&'static str>,
) -> Result<Vec<String>, ManageError> {
    use agent_client_protocol::schema::{AuthenticateRequest, SetSessionConfigOptionRequest};
    talk(input,output,Default::default(),async move |cx| {
        let info=hello(&cx,false).await?;
        if let Some(method)=method {
            if !info.auth_methods.iter().any(|a| &*a.id().0 == method) {
                return Ok(Err(ManageError::Unsupported));
            }
            // 会話の開始時と同じ認証を明示する。ほかの認証へは切り替えない。
            let auth=UntypedMessage::new("authenticate",AuthenticateRequest::new(method))?;
            cx.send_request(auth).block_task().await?;
        }
        let request=UntypedMessage::new("session/new",NewSessionRequest::new(folder))?;
        let mut reply=cx.send_request(request).block_task().await?;
        let choices=super::models::choices(&reply);
        let Some(id)=model else {return Ok(Ok(choices))};
        if !choices.contains(&id) {return Ok(Err(ManageError::Unsupported))}
        if super::models::current(&reply)!=Some(id.as_str()) {
            let Some(raw)=reply["sessionId"].as_str().filter(|s| !s.is_empty() && s.len()<=MAX_SESSION_ID) else {
                return Ok(Err(ManageError::Failed));
            };
            let Some(key)=super::models::option(&reply).and_then(|item|item["id"].as_str()).filter(|name|super::models::valid_id(name)) else {
                return Ok(Err(ManageError::Unsupported));
            };
            let change=SetSessionConfigOptionRequest::new(SessionId::from(raw.to_owned()),key.to_owned(),id.clone());
            let req=UntypedMessage::new("session/set_config_option",change)?;
            let next=cx.send_request(req).block_task().await?;
            if super::models::current(&next)!=Some(id.as_str()) ||
                !super::thought::same_destination(&reply,&next) {return Ok(Err(ManageError::Failed))}
            reply=next;
        }
        Ok(Ok(super::thought::levels(provider,&reply)))
    }).await
}

async fn model_ids(
    input: impl AsyncWrite + Send + 'static,
    output: impl AsyncRead + Send + 'static,
    folder: PathBuf,
    base: Option<super::Model>,
    provider: &str,
) -> Result<Vec<String>, ManageError> {
    let fx = provider == "fx";
    let qwen = provider == "qwen";
    talk(input, output, Default::default(), async move |cx| {
        let info=hello(&cx,fx).await?;
        if let Some(method)=super::conversation::cursor_login(provider,&info) {
            // 依頼を送る場合と同様、認証情報は CLI に任せる。
            let auth=UntypedMessage::new("authenticate",agent_client_protocol::schema::AuthenticateRequest::new(method))?;
            // ログイン操作は別に済ませてもらう。返事がない間に会話を作らない。
            let wait=Duration::from_secs(if cfg!(test) {1} else {30});
            match tokio::time::timeout(wait,cx.send_request(auth).block_task()).await {
                Ok(response) => { response?; }
                Err(_) => return Ok(Err(ManageError::LoginNeeded)),
            }
        }
        let request = UntypedMessage::new("session/new", NewSessionRequest::new(folder))?;
        let result = cx.send_request(request).block_task().await?;
        if fx {return Ok(Ok(crate::providers::fx::choices(&result)))}
        let mut ids = super::models::choices_for(&result, qwen);
        if let Some(base) = base {
            let current = super::models::current(&result);
            ids.retain(|id| crate::providers::opencode::permitted(&base, current, id));
        }
        Ok(Ok(ids))
    }).await
}

#[tauri::command]
pub(crate) async fn acp_sessions_list(
    provider: String,
    workspace: String,
    cursor: Option<String>,
) -> Result<AcpSessionPage, String> {
    let (cmd, folder) = history_command(&provider, &workspace).await?;
    Ok(run(cmd, LIMIT, |input, output| list(input, output, folder, cursor, provider=="fx")).await?)
}

#[tauri::command]
pub(crate) async fn acp_session_read(
    provider: String,
    workspace: String,
    id: String,
) -> Result<AcpSessionText, String> {
    let (cmd, folder) = history_command(&provider, &workspace).await?;
    let id = usable_id(&id).ok_or(ManageError::Failed)?;
    Ok(run(cmd, LIMIT, |input, output| read(input, output, folder, id, provider=="fx")).await?)
}

async fn history_command(provider:&str,workspace:&str)->Result<(Command,PathBuf),ManageError>{
    if provider=="fx" {
        let (cmd,path)=super::interactive::command(provider,workspace).await.map_err(|_|ManageError::Unsupported)?;
        Ok((cmd,PathBuf::from(path)))
    } else {
        prepare(provider,workspace)
    }
}

fn prepare(provider: &str, workspace: &str) -> Result<(Command, PathBuf), ManageError> {
    let folder = PathBuf::from(workspace);
    let cmd = launch::command(provider, Some(workspace)).ok_or(ManageError::Unsupported)?;
    if !folder.is_absolute() || !folder.is_dir() {
        return Err(ManageError::Failed);
    }
    Ok((cmd, folder))
}

/// 起動し、終わるか時間切れになったら、起動した物を子孫まで止める。
async fn run<T, F: std::future::Future<Output = Result<T, ManageError>>>(
    mut cmd: Command,
    limit: Duration,
    work: impl FnOnce(ChildStdin, ChildStdout) -> F,
) -> Result<T, ManageError> {
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut running = Running::launch(&mut cmd).map_err(|_| ManageError::Failed)?;
    let outcome = match (running.child.stdin.take(), running.child.stdout.take()) {
        (Some(input), Some(output)) => tokio::time::timeout(limit, work(input, output))
            .await
            .unwrap_or(Err(ManageError::Timeout)),
        _ => Err(ManageError::Failed),
    };
    running.stop().await.map_err(|_| ManageError::Failed)?;
    outcome
}

/// 1度だけつなぎ、work が終わったら切る。ファイルや端末の機能は名乗らず、許可はすべて取り消す。
async fn talk<T>(
    input: impl AsyncWrite + Send + 'static,
    output: impl AsyncRead + Send + 'static,
    text: Arc<Mutex<Transcript>>,
    work: impl AsyncFnOnce(ConnectionTo<Agent>) -> Answer<T>,
) -> Result<T, ManageError> {
    let (incoming, gone) = Incoming::watch(output);
    let transport = ByteStreams::new(input.compat_write(), incoming.compat());
    let mut connection = Box::pin(
        Client
            .builder()
            .name("unicrew")
            .on_receive_notification(
                async move |notice: Update, _cx| {
                    text.lock().await.hear(&notice);
                    Ok(())
                },
                agent_client_protocol::on_receive_notification!(),
            )
            .on_receive_request(
                async move |_: RequestPermissionRequest, responder, _cx| {
                    responder.respond(RequestPermissionResponse::new(RequestPermissionOutcome::Cancelled))
                },
                agent_client_protocol::on_receive_request!(),
            )
            .connect_with(transport, work),
    );
    let answer = tokio::select! {
        answer = &mut connection => Some(answer),
        // AI が落ちると返事を待ち続けるので、届いている分だけ読んで終える。
        _ = gone => tokio::time::timeout(LAST_WORDS, &mut connection).await.ok(),
    };
    match answer {
        Some(Ok(answer)) => answer,
        Some(Err(error)) if needs_login(&error) => Err(ManageError::LoginNeeded),
        _ => Err(ManageError::Failed),
    }
}

async fn hello(cx: &ConnectionTo<Agent>,fx:bool) -> agent_client_protocol::Result<InitializeResponse> {
    let info=cx.send_request(InitializeRequest::new(ProtocolVersion::LATEST)).block_task().await?;
    if fx && info.agent_info.as_ref().is_none_or(|agent|agent.name!="fx") {
        return Err(agent_client_protocol::Error::internal_error())
    }
    Ok(info)
}

async fn list(
    input: impl AsyncWrite + Send + 'static,
    output: impl AsyncRead + Send + 'static,
    folder: PathBuf,
    mut cursor: Option<String>,
    fx: bool,
) -> Result<AcpSessionPage, ManageError> {
    talk(input, output, Default::default(), async move |cx| {
        let able = hello(&cx,fx).await?.agent_capabilities;
        // 続きから話せない AI の会話を並べても、取り込んだ後に使えない。
        if able.session_capabilities.list.is_none() || !able.load_session {
            return Ok(Err(ManageError::Unsupported));
        }
        let here = if fx && cfg!(windows) {vec![place(&folder)]}else{places(&folder)};
        for _ in 0..MAX_PAGES {
            let mut request = ListSessionsRequest::new().cwd(folder.clone());
            request.cursor = cursor.clone();
            let page = cx.send_request(request).block_task().await?;
            let next = page.next_cursor;
            if next.as_ref().is_some_and(|c| c.len() > MAX_CURSOR) {
                return Ok(Err(ManageError::Failed));
            }
            let rows = rows_for(page.sessions, &here);
            // 同じ所を指す続きは、終わりとして扱う。
            let next = next.filter(|next| cursor.as_ref() != Some(next));
            if !rows.is_empty() || next.is_none() {
                return Ok(Ok(AcpSessionPage { rows, next_cursor: next }));
            }
            cursor = next;
        }
        Ok(Ok(AcpSessionPage { rows: Vec::new(), next_cursor: cursor }))
    })
    .await
}

// 会話を開く直前にもう一度、選んだ作業場所の一覧に同じ番号があるか確かめる。
// 一覧の取得後に作業場所を切り替えたり、別の会話の番号が届いた場合は開かない。
async fn listed_here(
    cx: &ConnectionTo<Agent>,
    folder: &Path,
    id: &str,
    wsl: bool,
) -> agent_client_protocol::Result<bool> {
    let here = if wsl { vec![place(folder)] } else { places(folder) };
    let mut cursor = None;
    for _ in 0..MAX_PAGES {
        let mut request = ListSessionsRequest::new().cwd(folder.to_path_buf());
        request.cursor = cursor.clone();
        let page = cx.send_request(request).block_task().await?;
        if page.sessions.iter().any(|s| s.session_id.0.as_ref() == id && here.contains(&place(&s.cwd))) {
            return Ok(true);
        }
        let Some(next) = page.next_cursor.filter(|next| next.len() <= MAX_CURSOR && cursor.as_ref() != Some(next)) else {
            break;
        };
        cursor = Some(next);
    }
    Ok(false)
}

async fn read(
    input: impl AsyncWrite + Send + 'static,
    output: impl AsyncRead + Send + 'static,
    folder: PathBuf,
    id: String,
    fx: bool,
) -> Result<AcpSessionText, ManageError> {
    let text = Arc::new(Mutex::new(Transcript::default()));
    let heard = text.clone();
    talk(input, output, text, async move |cx| {
        let able = hello(&cx, fx).await?.agent_capabilities;
        if !able.load_session || able.session_capabilities.list.is_none() {
            return Ok(Err(ManageError::Unsupported));
        }
        if !listed_here(&cx, &folder, &id, fx && cfg!(windows)).await? {
            return Ok(Err(ManageError::Failed));
        }
        let id = SessionId::from(id);
        heard.lock().await.session = Some(id.clone());
        // 返事の中身は使わない。null を返す AI もあるので、型を決めずに受ける。
        let request = UntypedMessage::new("session/load", LoadSessionRequest::new(id, folder))?;
        cx.send_request(request).block_task().await?;
        let transcript = std::mem::take(&mut *heard.lock().await);
        Ok(Ok(transcript.finish()))
    })
    .await
}

/// 作業フォルダの書き方。AI は、渡したままの形か、つなぎ先をたどった形で返す。
fn places(folder: &Path) -> Vec<String> {
    [Some(folder.to_path_buf()), folder.canonicalize().ok()]
        .into_iter()
        .flatten()
        .map(|path| place(&path))
        .collect()
}

/// 相手が言ってきた場所は開かずに、文字だけで比べる（共有フォルダへつなぎに行かない）。
fn place(path: &Path) -> String {
    // WSL が返した Linux の絶対パスは大文字小文字を区別し、Windows のパスと混ぜない。
    if cfg!(windows) {
        if let Some(value) = path.to_str().filter(|s| s.starts_with('/') && !s.starts_with("//")) {
            return format!("wsl:{}", value.trim_end_matches('/'));
        }
    }
    let plain = crate::providers::claude_sdk::plain_path(path);
    crate::recent_workspaces::identity(&plain.components().collect::<PathBuf>().to_string_lossy())
}

fn usable_id(id: &str) -> Option<String> {
    (id.len() <= MAX_SESSION_ID && !id.trim().is_empty() && !id.chars().any(char::is_control)).then(|| id.to_owned())
}

fn rows_for(sessions: Vec<SessionInfo>, here: &[String]) -> Vec<AcpSessionRow> {
    let mut rows: Vec<_> = sessions
        .into_iter()
        .filter(|s| here.contains(&place(&s.cwd)))
        .filter_map(|s| {
            Some(AcpSessionRow {
                id: usable_id(&s.session_id.0)?,
                title: s.title.and_then(|title| one_line(&title)),
                updated_at: s.updated_at.filter(|at| at.len() <= 48),
            })
        })
        .collect();
    // 順番は決まっていないので、新しい順にしてから数を絞る。時刻の無い物は最後。
    rows.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    rows.truncate(MAX_ROWS);
    rows
}

fn one_line(title: &str) -> Option<String> {
    let plain: String = title.chars().map(|c| if c.is_control() { ' ' } else { c }).take(MAX_TITLE).collect();
    let plain = plain.trim();
    (!plain.is_empty()).then(|| plain.to_owned())
}

/// 読み込み中に届いた、利用者と AI の発言。考え中の文と道具の中身は入れない。
#[derive(Default)]
struct Transcript {
    session: Option<SessionId>,
    lines: VecDeque<AcpLine>,
    message: Option<String>,
    /// 間に道具や別の発言があった。同じ役の続きでも、行を空けてつなぐ。
    apart: bool,
    truncated: bool,
}

impl Transcript {
    fn hear(&mut self, notice: &Update) {
        if self.session.as_ref() != Some(&notice.session_id) {
            return;
        }
        let update = &notice.update;
        let role = match update["sessionUpdate"].as_str() {
            Some("user_message_chunk") => "user",
            Some("agent_message_chunk") => "assistant",
            Some("tool_call") => {
                self.apart = true;
                return;
            }
            _ => return,
        };
        let message = update["messageId"].as_str().map(str::to_owned);
        if message != self.message {
            self.apart = true;
            self.message = message;
        }
        if update["content"]["type"] == "text" {
            if let Some(text) = update["content"]["text"].as_str() {
                self.add(role, text);
            }
        }
    }

    fn add(&mut self, role: &'static str, text: &str) {
        let text = text.replace('\0', "");
        if text.is_empty() {
            return;
        }
        match self.lines.back_mut().filter(|line| line.role == role) {
            Some(line) => {
                if self.apart {
                    line.text.push_str("\n\n");
                }
                line.text.push_str(&text);
            }
            None => self.lines.push_back(AcpLine { role, text }),
        }
        self.apart = false;
        // 上限を超えた分は、古い方から外す。届くたびに切ると遅いので、途中は倍まで持つ。
        if let Some(line) = self.lines.back_mut().filter(|line| line.text.len() > MAX_LINE * 2) {
            self.truncated |= keep_end(&mut line.text, MAX_LINE);
        }
        while self.lines.len() > MAX_LINES || self.lines.iter().map(|line| line.text.len()).sum::<usize>() > MAX_TEXT {
            self.lines.pop_front();
            self.truncated = true;
        }
    }

    fn finish(mut self) -> AcpSessionText {
        for line in &mut self.lines {
            self.truncated |= keep_end(&mut line.text, MAX_LINE);
        }
        self.lines.retain(|line| !line.text.trim().is_empty());
        AcpSessionText { lines: self.lines.into(), truncated: self.truncated }
    }
}

fn keep_end(text: &mut String, limit: usize) -> bool {
    if text.len() <= limit {
        return false;
    }
    let mut from = text.len() - limit;
    while !text.is_char_boundary(from) {
        from += 1;
    }
    text.drain(..from);
    true
}

#[cfg(test)]
#[path = "manage_tests.rs"]
mod tests;
