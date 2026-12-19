//! 公式 CLI の標準入出力で同じ会話への依頼を扱う。許可の返事はその操作だけに有効。
//! https://developers.openai.com/codex/app-server/ の v2。既存の会話を再開しても本文は取り寄せない。
use super::{
    set_native_workspace, use_own_login, CodexSessionHandle, NormalizedEvent as Event,
    ProviderError,
};
use crate::ui_lang::tr;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    process::Stdio,
    sync::{atomic::Ordering, Arc},
    time::Duration,
};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    sync::{mpsc::UnboundedSender, oneshot, Mutex},
    time::timeout,
};

use crate::providers::questions;
mod compact;
mod limits;
pub(crate) use limits::read_account_limits;
mod mcp;
use crate::providers::mcp_form as form;
mod steer;
mod standby;
mod suggestion;
pub(crate) use standby::invalidate as login_changed;
type Reply = Arc<Mutex<Option<(String, Option<Value>, oneshot::Sender<Value>)>>>;
type Result<T> = std::result::Result<T, String>;
const OPEN_LIMIT: Duration = Duration::from_secs(90);
const LINE_LIMIT: u64 = 16 * 1024 * 1024;

pub(super) struct Control {
    waiting: standby::Standby,
    pending: Reply,
    updates: tokio::sync::mpsc::Sender<steer::Update>,
    // ハンドルを捨てたら、許可を待っていても読み書きを打ち切る。
    _lifetime: oneshot::Sender<()>,
}

pub(super) fn expired() -> ProviderError {
    ProviderError::Session(tr(
        "この許可の問い合わせは終了しました。",
        "This approval request is no longer active.",
    ))
}

impl Control {
    pub(super) async fn answer(
        &self,
        id: &str,
        decision: &str,
    ) -> std::result::Result<(), ProviderError> {
        let mut guard = self.pending.lock().await;
        let (current, question, _) = guard.as_ref().ok_or_else(expired)?;
        if current != id { return Err(expired()); }
        let value = match (question, decision) {
            (Some(_), "deny") => json!({"answers":{}}),
            (Some(input), _) => json!({"answers":questions::answers(input, decision, true).ok_or_else(expired)?}),
            (None, "allow" | "allow_once") => Value::Bool(true),
            (None, "deny") => Value::Bool(false),
            _ => return Err(expired()),
        };
        let (_, _, tx) = guard.take().ok_or_else(expired)?;
        tx.send(value).map_err(|_| expired())
    }
}

fn failed() -> String {
    tr(
        "Codex との対話が途中で切れました。作業の状態を確認してから再開してください。",
        "The Codex connection ended early. Check your work before resuming.",
    )
}

fn unavailable() -> String {
    tr("Codex の許可設定を確認できませんでした。CLI を更新し、作業フォルダと設定を確認してください。依頼は送っていません。",
       "Could not confirm Codex permissions. Update the CLI and check the folder and settings. No request was sent.")
}

struct Dialog {
    keep: standby::Policy,
    suggestions: bool,
    sample_turn: Mutex<Option<String>>,
    sequence: std::sync::atomic::AtomicU64,
    compact: bool,
    updates: Mutex<tokio::sync::mpsc::Receiver<steer::Update>>,
    sid: String,
    cwd: String,
    thread: Arc<Mutex<Option<String>>>,
    model: String,
    effort: Option<String>,
    tier: Option<String>,
    instructions: String,
    pending: Reply,
    events: UnboundedSender<Event>,
    wsl: Option<crate::wsl::Turn>,
}

impl CodexSessionHandle {
    pub(super) async fn send_interactive(
        &mut self,
        text: &str,
        mut paths: Vec<String>,
        files: Vec<tempfile::NamedTempFile>,
        previous: Option<String>,
        compact: bool,
    ) -> std::result::Result<(), ProviderError> {
        let dir = self
            .workspace
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| ProviderError::Session(unavailable()))?;
        // 設定・担当・指示が変わると上位でセッションごと交換される。
        let plain = !compact && paths.is_empty() && files.is_empty() && self.tool_switches.empty()
            && super::reads_limits(&self.auth_mode, self.wsl_distro.as_deref());
        if plain {
            if let (Some(control), Some(thread)) = (&self.dialog, previous.as_deref()) {
                if control.waiting.submit(thread, text).await {
                    return Ok(());
                }
            }
        }
        self.dialog.take();
        let keep = standby::Policy::new(plain);
        let mut cwd = dir.to_string();
        let args = [
            "app-server".to_owned(),
            "--listen".into(),
            "stdio://".into(),
        ];
        let wsl = self
            .wsl_distro
            .as_deref()
            .map(crate::wsl::Turn::new)
            .transpose()
            .map_err(ProviderError::Session)?;
        let mut cmd = if let Some(place) = &wsl {
            cwd = crate::wsl::linux_path(&place.distro, dir)
                .await
                .map_err(ProviderError::Session)?;
            for p in &mut paths {
                *p = crate::wsl::linux_path(&place.distro, p)
                    .await
                    .map_err(ProviderError::Session)?;
            }
            crate::wsl::codex_command(&place.distro, Some(dir), &args, Some(&place.mark))
        } else {
            self.tool_switches
                .check_cli("codex")
                .await
                .map_err(ProviderError::Session)?;
            let mut cmd = crate::build_silent_command("codex");
            set_native_workspace(&mut cmd, Some(dir))?;
            self.tool_switches.codex_settings(&mut cmd);
            self.tool_switches
                .codex_servers(&mut cmd, Some(dir))
                .await
                .map_err(ProviderError::Session)?;
            crate::cli_profile::conversation_options("codex", &mut cmd);
            cmd.args(args);
            cmd
        };
        use_own_login(&mut cmd);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut request = crate::providers::codex_child::Request::launch(&mut cmd, wsl.clone())
            .map_err(|_| ProviderError::SpawnFailed(unavailable()))?;
        request.images = files;
        let out = request.child.stdout.take().ok_or_else(expired)?;
        let mut input = request.child.stdin.take().ok_or_else(expired)?;
        let finished = Arc::clone(&request.completed);
        let (lifetime, closed) = oneshot::channel();
        let pending = Reply::default();
        let (updates, receiver) = tokio::sync::mpsc::channel(1);
        self.dialog = Some(Control {
            waiting: keep.slot.clone(),
            updates,
            pending: pending.clone(),
            _lifetime: lifetime,
        });
        let conn = Dialog {
            keep,
            suggestions: self.prompt_suggestions && plain,
            sample_turn: Mutex::new(None),
            sequence: 3.into(),
            compact,
            updates: Mutex::new(receiver),
            sid: self.session_id.clone(),
            cwd,
            thread: self.cli_session_id.clone(),
            model: self.model.clone(),
            effort: self.effort.clone(),
            tier: self.service_tier.clone(),
            instructions: self.system_prompt.clone(),
            pending,
            events: self.event_sender.clone(),
            wsl,
        };
        let text = text.to_owned();
        self.children.track(request).await;
        tokio::spawn(async move {
            let mut reader = BufReader::new(out);
            tokio::select! {
                biased;
                _ = closed => (),
                _ = async {
                    let result = conn.run(&mut reader, &mut input, previous, &text, paths).await;
                    conn.after(&mut reader, &mut input, &finished, result).await;
                } => (),
            }
        });
        Ok(())
    }
}

async fn write(out: &mut (impl AsyncWrite + Unpin), value: Value) -> Result<()> {
    let mut bytes = serde_json::to_vec(&value).map_err(|_| failed())?;
    bytes.push(b'\n');
    out.write_all(&bytes).await.map_err(|_| failed())?;
    out.flush().await.map_err(|_| failed())
}

async fn line(input: &mut (impl AsyncBufRead + Unpin)) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    (&mut *input)
        .take(LINE_LIMIT)
        .read_until(b'\n', &mut bytes)
        .await
        .map_err(|_| failed())?;
    if bytes.last() != Some(&b'\n') {
        return Err(failed());
    }
    Ok(bytes)
}

async fn read(input: &mut (impl AsyncBufRead + Unpin)) -> Result<Value> {
    serde_json::from_slice(&line(input).await?).map_err(|_| failed())
}

async fn response(input: &mut (impl AsyncBufRead + Unpin), id: u64) -> Result<Value> {
    loop {
        let mut packet = read(input).await?;
        if packet.get("id").is_none() && packet["method"].is_string() {
            continue;
        }
        if packet["id"] != id || packet.get("method").is_some() || !packet["result"].is_object() {
            return Err(unavailable());
        }
        return Ok(packet["result"].take());
    }
}

fn same_folder(expected: &str, returned: &str, wsl: bool) -> bool {
    if wsl {
        return expected == returned;
    }
    let (a, b) = (
        std::path::Path::new(expected),
        std::path::Path::new(returned),
    );
    if !a.is_absolute() || !b.is_absolute() {
        return false;
    }
    a == b
        || a.canonicalize()
            .is_ok_and(|p| b.canonicalize().is_ok_and(|q| p == q))
}

fn number(v: &Value) -> Result<String> {
    v.as_str()
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 128
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
        })
        .map(str::to_owned)
        .ok_or_else(failed)
}

impl Dialog {
    fn event(&self, event: Event) -> Result<()> {
        self.events.send(event).map_err(|_| failed())
    }

    async fn open(
        &self,
        input: &mut (impl AsyncBufRead + Unpin),
        out: &mut (impl AsyncWrite + Unpin),
        previous: Option<&str>,
    ) -> Result<String> {
        write(out, json!({"method":"initialize","id":1,"params":{
            "clientInfo":{"name":"unicrew","title":"UNICREW","version":env!("CARGO_PKG_VERSION")},
            "capabilities":{"experimentalApi":self.suggestions}
        }})).await?;
        response(input, 1).await?;
        write(out, json!({"method":"initialized","params":{}})).await?;
        let mut params = json!({"cwd": self.cwd, "sandbox":"read-only", "approvalPolicy":"untrusted",
            "approvalsReviewer":"user", "developerInstructions":self.instructions});
        if !self.model.is_empty() {
            params["model"] = json!(self.model);
        }
        if let Some(tier) = &self.tier {
            params["serviceTier"] = json!(tier);
        }
        let method = if let Some(id) = previous {
            params["threadId"] = json!(id);
            params["excludeTurns"] = json!(true);
            "thread/resume"
        } else {
            "thread/start"
        };
        write(out, json!({"id":2,"method":method,"params":params})).await?;
        let result = response(input, 2).await?;
        let thread = number(&result["thread"]["id"])?;
        // 実際の設定を照合する。緩い設定への置き換えや別の会話への送信を認めない。
        if previous.is_some_and(|id| id != thread)
            || result["approvalPolicy"] != "untrusted"
            || result["approvalsReviewer"] != "user"
            || result["sandbox"]["type"] != "readOnly"
            || result["sandbox"]
                .get("networkAccess")
                .is_some_and(|v| v != false)
            || !same_folder(
                &self.cwd,
                result["cwd"].as_str().unwrap_or_default(),
                self.wsl.is_some(),
            )
            || (!self.model.is_empty() && result["model"] != self.model)
        {
            return Err(unavailable());
        }
        Ok(thread)
    }

    async fn run(
        &self,
        input: &mut (impl AsyncBufRead + Unpin),
        out: &mut (impl AsyncWrite + Unpin),
        previous: Option<String>,
        text: &str,
        paths: Vec<String>,
    ) -> Result<Option<Value>> {
        if let Some(place) = &self.wsl {
            timeout(crate::wsl::WAKE, async {
                loop {
                    let bytes = line(input).await?;
                    let value = String::from_utf8_lossy(&bytes);
                    if value.trim_end().ends_with(crate::wsl::START) {
                        place.started.store(true, Ordering::Release);
                        return Ok(());
                    }
                    if let Ok(row) = serde_json::from_slice::<Value>(&bytes) {
                        if let Some(code @ ("CODEX_WSL_FOLDER" | "CODEX_WSL_MISSING")) =
                            row["message"].as_str()
                        {
                            return Err(crate::wsl::reason(code.into()));
                        }
                    }
                }
            })
            .await
            .map_err(|_| crate::wsl::silence())??;
        }
        if self.compact && (previous.is_none() || !text.is_empty() || !paths.is_empty()) { return Err(unavailable()); }
        let thread = timeout(OPEN_LIMIT, self.open(input, out, previous.as_deref()))
            .await
            .map_err(|_| unavailable())?
            .map_err(|_| unavailable())?;
        if previous.is_none() {
            *self.thread.lock().await = Some(thread.clone());
            self.event(Event::CliSessionId {
                session_id: self.sid.clone(),
                cli_session_id: thread.clone(),
                on_this_pc: false,
            })?;
        }
        if self.compact {
            return self.shorten(input, out, &thread).await;
        }
        if previous.is_some() {
            // 続きの会話を開けた（CLI が thread/resume に答え、番号と設定が合っていた）。番号は変わらないので CliSessionId は出さない。
            // 代わりに、CLI から反応があった合図として Ready を出す。出さないと、画面は、依頼への答え（turn/start の応答）が届くまで
            // CLI が黙り込んだと読み、60秒で止めて新しい会話に送り直す（lib/resume-watchdog.ts）。依頼（turn/start）を書くのは、このあと。
            self.event(Event::Ready { session_id: self.sid.clone() })?;
        }
        self.turn(input, out, &thread, previous.is_some(), text, paths).await
    }

    async fn turn(
        &self,
        input: &mut (impl AsyncBufRead + Unpin),
        out: &mut (impl AsyncWrite + Unpin),
        thread: &str,
        resume: bool,
        text: &str,
        paths: Vec<String>,
    ) -> Result<Option<Value>> {
        let before = if resume {
            super::TOTALS.lock().await.get(thread).cloned()
        } else {
            Some(json!({}))
        };
        let mut items = vec![json!({"type":"text","text":text,"text_elements":[]})];
        items.extend(
            paths
                .into_iter()
                .map(|path| json!({"type":"localImage","path":path})),
        );
        let mut start = json!({"threadId":thread,"input":items,"approvalPolicy":"untrusted","approvalsReviewer":"user",
            "sandboxPolicy":{"type":"readOnly","networkAccess":false}});
        if let Some(value) = &self.effort {
            start["effort"] = json!(value);
        }
        let id = self.sequence.fetch_add(1, Ordering::Relaxed);
        write(out, json!({"method":"turn/start","params":start,"id":id})).await?;
        let ack = timeout(OPEN_LIMIT, response(input, id))
            .await
            .map_err(|_| failed())?
            .map_err(|_| failed())?;
        let turn = number(&ack["turn"]["id"])?;
        self.event(Event::SteerReady { session_id: self.sid.clone(), turn: turn.clone() })?;
        self.events(input, out, thread, &turn, before).await
    }
}

#[derive(Default)]
struct Events {
    // 完了通知と差分通知は同じ本文を持つ。既に表示した分は繰り返さない。
    messages: HashMap<String, String>,
    wrote_message: bool,
    items: HashMap<String, Value>,
    total: Option<Value>,
    last: Option<Value>,
    context: Option<(u64, Option<u64>)>,
}

fn usage(value: &Value) -> Option<Value> {
    let input = value["inputTokens"].as_u64()?;
    let cached = value["cachedInputTokens"].as_u64().unwrap_or(0);
    let output = value["outputTokens"].as_u64()?;
    (cached <= input).then(
        || json!({"input_tokens":input, "cached_input_tokens":cached, "output_tokens":output}),
    )
}

impl Dialog {
    async fn ask(&self, tool: &str, args: Value) -> Result<bool> {
        self.wait_for_reply(tool, args, false).await?.as_bool().ok_or_else(failed)
    }

    async fn wait_for_reply(&self, tool: &str, args: Value, question: bool) -> Result<Value> {
        let id = format!("codex.{}", crate::wsl::new_turn().map_err(|_| failed())?);
        let (tx, rx) = oneshot::channel();
        *self.pending.lock().await = Some((id.clone(), question.then(|| args.clone()), tx));
        self.event(Event::PermissionRequest {
            session_id: self.sid.clone(),
            request_id: id,
            tool_name: tool.into(),
            input: args,
        })?;
        rx.await.map_err(|_| failed())
    }

    async fn request(&self, method: &str, p: &Value, state: &Events) -> Result<Value> {
        let decision = |allow: bool| json!({"decision":if allow {"accept"} else {"decline"}});
        let item = p["itemId"].as_str().and_then(|id| state.items.get(id));
        match method {
            "item/commandExecution/requestApproval" => {
                // CLI が提案する今後の許可ルールや「この会話では常に許可」は返さない。
                let command = p["command"].as_str().or_else(|| item?["command"].as_str());
                let cwd = p["cwd"].as_str().or_else(|| item?["cwd"].as_str());
                if command.is_none_or(|s| s.trim().is_empty()) || cwd.is_none() {
                    return Ok(decision(false));
                }
                let mut info = json!({"command":command,"cwd":cwd});
                for key in ["reason", "kind", "networkApprovalContext", "environmentId"] {
                    if !p[key].is_null() {
                        info[key] = p[key].clone();
                    }
                }
                Ok(decision(self.ask("Bash", info).await?))
            }
            "item/fileChange/requestApproval" => {
                let Some(changes) = item
                    .and_then(|v| v["changes"].as_array())
                    .filter(|v| !v.is_empty())
                else {
                    return Ok(decision(false));
                };
                let info =
                    json!({"changes":changes,"reason":p["reason"],"grantRoot":p["grantRoot"]});
                Ok(decision(self.ask("Edit", info).await?))
            }
            "item/permissions/requestApproval" => {
                // 追加権限は依頼の終了まで。CLI が示した範囲をそのまま表示する。
                let requested = &p["permissions"];
                let args = json!({"permissions":requested,"cwd":p["cwd"],"reason":p["reason"],
                    "scope":tr("この依頼が終わるまで","Until this turn ends")});
                let allowed = requested.as_object().is_some_and(|o| !o.is_empty())
                    && self.ask("Codex permissions", args).await?;
                Ok(
                    json!({"permissions":if allowed {requested.clone()} else {json!({})}, "scope":"turn"}),
                )
            }
            // その場の一回限りの二択だけを、本人の画面で確認する。
            "mcpServer/elicitation/request" => {
                if p["_meta"]["codex_approval_kind"] == "mcp_tool_call" {
                    let Some((tool, input)) = mcp::approval(p, state) else {
                        return Ok(json!({"action":"cancel","content":null,"_meta":null}));
                    };
                    return Ok(mcp::answer(self.ask(&tool, input).await?));
                }
                let Some(q) = form::question(p) else { return Ok(form::decline()); };
                let reply = self.wait_for_reply("AskUserQuestion", q.clone(), true).await?;
                Ok(form::answer(&q,&reply))
            }
            "item/tool/requestUserInput" if questions::plain(p) => {
                self.wait_for_reply("AskUserQuestion", json!({"questions":p["questions"]}), true).await
            }
            "item/tool/requestUserInput" => Ok(json!({"answers":{}})),
            _ => Err(tr(
                "Codex が未対応の確認を求めました。許可せずに止めました。",
                "Codex requested an unsupported approval. Stopped without granting it.",
            )),
        }
    }

    fn message(&self, state: &mut Events, id: &str, text: &str, complete: bool) -> Result<()> {
        let prev = state.messages.entry(id.into()).or_default();
        let delta = if complete {
            text.strip_prefix(prev.as_str()).ok_or_else(failed)?
        } else {
            text
        };
        if !delta.is_empty() {
            // 途中説明と次の返事を別の段落にする。照合用の原文には区切りを足さない。
            let separate = state.wrote_message && prev.is_empty();
            self.event(Event::AssistantText {
                session_id: self.sid.clone(),
                text: if separate {
                    format!("\n\n{delta}")
                } else {
                    delta.into()
                },
            })?;
            state.wrote_message = true;
            prev.push_str(delta);
        }
        Ok(())
    }

    fn tool(&self, state: &mut Events, item: &Value, done: bool) -> Result<()> {
        let (name, args) = match item["type"].as_str().unwrap_or("") {
            "commandExecution" => (
                "Bash".into(),
                json!({"command":item["command"], "cwd":item["cwd"]}),
            ),
            "fileChange" => ("Edit".into(), json!({"changes":item["changes"]})),
            "mcpToolCall" => (
                format!(
                    "mcp__{}__{}",
                    item["server"].as_str().unwrap_or(""),
                    item["tool"].as_str().unwrap_or("")
                ),
                item["arguments"].clone(),
            ),
            "webSearch" => ("WebSearch".into(), json!({"query":item["query"]})),
            _ => return Ok(()),
        };
        let id = number(&item["id"])?;
        if !state.items.contains_key(&id) {
            self.event(Event::ToolUse {
                session_id: self.sid.clone(),
                tool_use_id: id.clone(),
                tool_name: name,
                tool_input: args,
            })?;
        }
        if done {
            state.items.remove(&id);
            let error = matches!(
                item["status"].as_str(),
                Some("failed" | "declined" | "cancelled")
            ) || item["exitCode"].as_i64().is_some_and(|code| code != 0)
                || !item["error"].is_null();
            // 出力は道具の中身を二重に保存せず成否だけを返す。
            self.event(Event::ToolResult {
                session_id: self.sid.clone(),
                tool_use_id: id,
                is_error: error,
                content: json!({"status":item["status"]}),
            })?;
        } else {
            state.items.insert(id, item.clone());
        }
        Ok(())
    }

    fn rate_limits(&self, p: &Value) -> Result<()> {
        if self.wsl.is_some() {
            return Ok(());
        }
        let limits = &p["rateLimits"];
        if limits["limitId"].as_str().is_some_and(|id| id != "codex") {
            return Ok(());
        }
        let now = chrono::Utc::now().timestamp();
        for key in ["primary", "secondary"] {
            let period = &limits[key];
            let Some(minutes) = period["windowDurationMins"].as_i64() else {
                continue;
            };
            let window = match minutes {
                300 => "five_hour",
                10080 => "seven_day",
                _ => continue,
            };
            let Some(percent) = period["usedPercent"].as_f64() else {
                continue;
            };
            let Some(reset) = period["resetsAt"].as_i64() else {
                continue;
            };
            if !(0.0..=100.0).contains(&percent) || reset <= now || reset > now + (minutes + 1) * 60
            {
                continue;
            }
            self.event(Event::RateLimit {
                session_id: self.sid.clone(),
                window: window.into(),
                utilization: percent / 100.0,
                resets_at: reset as u64,
                source: Some("codex".into()),
                observed_at: Some(now as u64 * 1000),
            })?;
        }
        Ok(())
    }

    async fn events(
        &self,
        input: &mut (impl AsyncBufRead + Unpin),
        out: &mut (impl AsyncWrite + Unpin),
        thread: &str,
        turn: &str,
        before: Option<Value>,
    ) -> Result<Option<Value>> {
        let mut state = Events::default();
        let mut updates = self.updates.lock().await;
        let mut steer = steer::InFlight::default();
        loop {
            let packet = steer.receive(input, out, thread, turn, &mut updates).await?;
            self.keep.observe(&packet);
            if steer.pending() { self.keep.retire(); }
            let method = packet["method"].as_str().ok_or_else(failed)?;
            let p = &packet["params"];
            let same = p["threadId"] == thread && p["turnId"] == turn;
            if let Some(id) = packet.get("id") {
                if !same || !(id.is_string() || id.is_i64()) {
                    return Err(failed());
                }
                while let Ok(update) = updates.try_recv() { drop(update); }
                let result = self.request(method, p, &state).await?;
                write(out, json!({"id":id,"result":result})).await?;
                continue;
            }
            if method == "account/rateLimits/updated" {
                self.rate_limits(p)?;
                continue;
            }
            if method == "turn/completed" && p["threadId"] == thread && p["turn"]["id"] == turn {
                if p["turn"]["status"] != "completed" {
                    return Err(if p["turn"]["status"] == "interrupted" {
                        tr("Codex の作業が中断されました。", "Codex was interrupted.")
                    } else {
                        tr("Codex が依頼を完了できませんでした。ログイン状態、モデル、利用上限を確認してください。",
                           "Codex could not complete the request. Check your sign-in, model and limits.")
                    });
                }
                if self.suggestions && state.wrote_message {
                    *self.sample_turn.lock().await = Some(turn.to_owned());
                }
                let mut billed = if let Some(total) = state.total {
                    let increment = super::used_this_turn(before.as_ref(), &total);
                    super::TOTALS.lock().await.insert(thread.into(), total);
                    increment.or(state.last)
                } else {
                    state.last
                };
                // 会話が今使っている量は最後の処理の分。累計や今回の増分とは別に渡す。
                if let (Some(totals), Some((used, window))) = (&mut billed, state.context) {
                    totals["context_tokens"] = json!(used);
                    if let Some(limit) = window {
                        totals["context_limit"] = json!(limit);
                    }
                }
                return Ok(billed);
            }
            if !same {
                continue;
            }
            match method {
                "item/agentMessage/delta" => {
                    let id = number(&p["itemId"])?;
                    self.message(
                        &mut state,
                        &id,
                        p["delta"].as_str().ok_or_else(failed)?,
                        false,
                    )?;
                }
                "item/completed" if p["item"]["type"] == "contextCompaction" => {
                    self.event(Event::ContextCompacted { session_id:self.sid.clone() })?;
                }
                "item/completed" if p["item"]["type"] == "agentMessage" => {
                    let id = number(&p["item"]["id"])?;
                    self.message(
                        &mut state,
                        &id,
                        p["item"]["text"].as_str().ok_or_else(failed)?,
                        true,
                    )?;
                }
                "item/started" | "item/completed" => {
                    self.tool(&mut state, &p["item"], method == "item/completed")?
                }
                "thread/tokenUsage/updated" => {
                    let measured = &p["tokenUsage"];
                    state.total = usage(&measured["total"]);
                    state.last = usage(&measured["last"]);
                    state.context = state.last.as_ref().and_then(|_| {
                        let used = measured["last"]["totalTokens"].as_u64().filter(|n| *n > 0)?;
                        let window = measured["modelContextWindow"].as_u64().filter(|n| *n > 0);
                        Some((used, window))
                    });
                }
                _ => {}
            }
        }
    }
}

#[cfg(test)]
mod tests;
