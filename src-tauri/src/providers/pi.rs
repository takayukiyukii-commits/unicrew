// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
// 原本：T3 Code 64fe9a63 の packages/provider-pi/src/server/{rpc.ts,adapter.ts,usage.ts}（行の区切り・出来事の読み方・会話の置き場）
//! Pi（`pi --mode rpc`）。1行1つの JSON で話す。
//!
//! Pi は既定で確認なしに道具を使うので、許可を聞く拡張（pi/permission_gate.ts）を渡して起動する。
//! 拡張の合図が届くまで、依頼は1文字も送らない。
//!
//! 各作業場所の会話を専用フォルダーに保管する。モデルを指定した場合は起動結果も照合。

use crate::local_tools::{read_line, skip_line};
use crate::providers::types::{NormalizedEvent, PermissionMode, ProviderError, SpawnOpts};
use crate::providers::{CliProvider, Running, SessionHandle};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::{Component, Path, PathBuf, Prefix};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, Mutex};
use tokio::task::JoinHandle;

pub(crate) mod catalog;
#[cfg(test)]
mod tests;

const GATE_SOURCE: &str = include_str!("pi/permission_gate.ts");
const GATE_KEY: &str = "unicrew-permission-gate";
const GATE_READY: &str = "ready:1";
const MAX_LINE: usize = 8 * 1024 * 1024;
const READY_LIMIT: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 10 });
/// 止めるとき、Pi が自分で作業を打ち切るのを待つ時間。過ぎたらまとめて終わらせる。
const ABORT_LIMIT: Duration = Duration::from_secs(2);
/// これより前の版は、拡張の命令を済ませても終わりを知らせないので、会話が作業中のまま止まる。
const MIN_VERSION: (u64, u64, u64) = (0, 99, 0);
const VERSION_LIMIT: Duration = Duration::from_secs(10);


// 画面で言葉に直す印（lib/agent-marks.ts）。Pi から届いた文はそのまま出さない。
const TOO_OLD: &str = "PI_OLD";
const NO_GATE: &str = "PI_GATE";
const NO_MODEL: &str = "PI_NO_MODEL";
const ENDED: &str = "PI_ENDED";
const QUESTION: &str = "PI_QUESTION";
const RESUME_LOST: &str = "RESUME_LOST";
// 返事の失敗の種類。Result の subtype で送る（名前の FAILED で、画面は失敗と分かる）。
const LOGIN: &str = "PI_LOGIN_FAILED";
const LIMIT: &str = "PI_LIMIT_FAILED";
const CUT: &str = "PI_CUT_FAILED";
const FAILED: &str = "PI_FAILED";

pub struct PiProvider;

impl PiProvider {
    pub fn new() -> Self {
        Self
    }
}

#[async_trait::async_trait]
impl CliProvider for PiProvider {
    fn id(&self) -> &'static str {
        "pi"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        events: mpsc::UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        if installed_version().await.is_some_and(|text| too_old(&text)) {
            return Err(ProviderError::Session(TOO_OLD.into()));
        }
        let gate = dirs::data_dir()
            .map(|dir| dir.join("jp.unilinks.unicrew").join("pi"))
            .and_then(|dir| write_gate(&dir).ok())
            .ok_or_else(|| ProviderError::Session(NO_GATE.into()))?;
        let selection = catalog::Selection::parse(&opts.model,opts.effort.as_deref())
            .map_err(|message|ProviderError::Session(message.into()))?;
        let history = opts.workspace.as_deref().and_then(history_dir);
        let resume = opts
            .resume_cli_session_id
            .as_deref()
            .zip(history.as_deref())
            .and_then(|(id, root)| past_conversation(id, root));
        let setup = Setup {
            selection,
            session_id: opts.session_id,
            read_only: opts.permission_mode == PermissionMode::Plan,
            resumable: history.is_some(),
            lost: opts.resume_cli_session_id.is_some() && resume.is_none(),
        };

        let mut cmd = command();
        cmd.arg("--extension").arg(gate);
        selection_args(&mut cmd, &setup.selection, history.as_deref());
        if let Some(file) = resume {
            cmd.arg("--session").arg(file);
        }
        if let Some(dir) = &opts.workspace {
            cmd.current_dir(dir);
        }
        Ok(Box::new(launch(cmd, setup, events).await?))
    }
}

/// `pi --version` の出力。読めないときは None（版では止めず、拡張の合図で確かめる）。
async fn installed_version() -> Option<String> {
    let mut cmd = crate::build_silent_command("pi");
    cmd.arg("--version").stdin(Stdio::null()).kill_on_drop(true);
    let out = tokio::time::timeout(VERSION_LIMIT, cmd.output()).await.ok()?.ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

fn too_old(version: &str) -> bool {
    crate::extract_semver(version).is_some_and(|found| crate::parse_semver(&found) < MIN_VERSION)
}

async fn launch(
    mut cmd: Command,
    setup: Setup,
    events: mpsc::UnboundedSender<NormalizedEvent>,
) -> Result<PiSessionHandle, ProviderError> {
    // エラーの出力には依頼や鍵が混ざることがあるので、読まずに捨てる。
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut running = Running::launch(&mut cmd)
        .map_err(|e| ProviderError::SpawnFailed(format!("pi spawn failed: {e}")))?;
    let pipes = running.child.stdin.take().zip(running.child.stdout.take());
    let running = Arc::new(Mutex::new(Some(running)));
    let Some((stdin, stdout)) = pipes else {
        super::stop_running(&running).await?;
        return Err(ProviderError::Session("stdio take failed".into()));
    };

    let (orders, inbox) = mpsc::unbounded_channel();
    let process = running.clone();
    let talk = tokio::spawn(async move {
        converse(setup, inbox, events, stdin, stdout).await;
        // 自分から終わったときも、Pi が起動した処理を残さない。失敗しても stop でもう一度止める。
        let _ = super::stop_running(&process).await;
    });
    Ok(PiSessionHandle { orders, running, talk })
}

enum Order {
    Prompt(String),
    Permission { id: String, decision: String },
    Stop,
}

pub struct PiSessionHandle {
    orders: mpsc::UnboundedSender<Order>,
    running: Arc<Mutex<Option<Running>>>,
    talk: JoinHandle<()>,
}

#[async_trait::async_trait]
impl SessionHandle for PiSessionHandle {
    async fn send_user_message(&mut self, text: &str) -> Result<(), ProviderError> {
        self.orders
            .send(Order::Prompt(text.to_owned()))
            .map_err(|_| ProviderError::Session(ENDED.into()))
    }

    async fn send_permission_response(
        &mut self,
        request_id: &str,
        decision: &str,
    ) -> Result<(), ProviderError> {
        let order = Order::Permission { id: request_id.to_owned(), decision: decision.to_owned() };
        self.orders.send(order).map_err(|_| ProviderError::Session(ENDED.into()))
    }

    async fn stop(&mut self) -> Result<(), ProviderError> {
        // まず Pi に打ち切らせる。入力が詰まっていて進まないときも、ここで待ち続けない。
        let _ = self.orders.send(Order::Stop);
        if !self.talk.is_finished() {
            let _ = tokio::time::timeout(ABORT_LIMIT + Duration::from_secs(1), &mut self.talk).await;
        }
        super::stop_running(&self.running).await
    }
}

/// 許可を聞く拡張を書き出す。中身が同じなら触らない。
fn write_gate(dir: &Path) -> Result<PathBuf, String> {
    let path = dir.join("unicrew-permission-gate.ts");
    if std::fs::read(&path).is_ok_and(|now| now == GATE_SOURCE.as_bytes()) {
        return Ok(path);
    }
    crate::cli_command::write_atomic(&path, GATE_SOURCE)?;
    Ok(path)
}

// Pi が自動で探した拡張を許可画面より先に動かさない。明示した確認用の拡張だけを追加する。
fn command() -> Command {
    let mut cmd = crate::build_silent_command("pi");
    cmd.args(["--offline","--no-extensions","--mode","rpc"]);
    cmd
}

fn selection_args(cmd:&mut Command, selection:&catalog::Selection, history:Option<&Path>) {
    selection.apply(cmd);
    if let Some(dir)=history {cmd.arg("--session-dir").arg(dir);}
    else {cmd.arg("--no-session");}
}

fn history_dir(workspace:&str) -> Option<PathBuf> {
    use sha2::{Digest,Sha256};
    let path=Path::new(workspace);
    if !path.is_absolute()||!path.is_dir() {return None}
    let actual=path.canonicalize().ok()?;
    let scope=format!("{:x}",Sha256::digest(actual.as_os_str().as_encoded_bytes()));
    let dir=dirs::data_dir()?.join("jp.unilinks.unicrew").join("pi").join("sessions").join(scope);
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

/// 続きに使う番号はファイルの場所。Pi の会話置き場にある会話だけを返す。
fn past_conversation(id: &str, root: &Path) -> Option<PathBuf> {
    let path = Path::new(id);
    // ネットワーク上の場所は、あるかを調べるだけで相手につながるので、先に外す。
    let local = path.components().all(|part| match part {
        Component::ParentDir => false,
        Component::Prefix(prefix) => matches!(prefix.kind(), Prefix::Disk(_)),
        _ => true,
    });
    if !local || !path.is_absolute() || path.extension().is_none_or(|ext| ext != "jsonl") {
        return None;
    }
    let real = path.canonicalize().ok()?;
    (real.is_file() && real.starts_with(root.canonicalize().ok()?)).then(|| path.to_owned())
}

struct Setup {
    selection: catalog::Selection,
    session_id: String,
    /// 読むだけの約束（Plan）。聞かずに断る。
    read_only: bool,
    /// 会話の番号を画面に渡し、次に続きから始めてよいか。
    resumable: bool,
    /// 続きを頼まれたが、前の会話を使えなかった。
    lost: bool,
}

async fn converse(
    setup: Setup,
    mut orders: mpsc::UnboundedReceiver<Order>,
    events: mpsc::UnboundedSender<NormalizedEvent>,
    stdin: impl AsyncWrite + Unpin,
    stdout: impl AsyncRead + Unpin + Send + 'static,
) {
    let mut lines = read_records(stdout);
    let mut session = Session {
        setup,
        events,
        stdin,
        turn: None,
        asks: HashMap::new(),
        prompts: 0,
        no_model: false,
        question_noted: false,
    };
    if let Err(mark) = session.run(&mut lines, &mut orders).await {
        let session_id = session.setup.session_id.clone();
        session.emit(NormalizedEvent::Error { session_id, message: mark.into() });
    }
    session.emit(NormalizedEvent::TurnEnded);
}

/// 区切りは LF だけ（U+2028 は本文の文字）。読み取りは途中で打ち切ると文字を失うので、別に動かす。
fn read_records(stdout: impl AsyncRead + Unpin + Send + 'static) -> mpsc::UnboundedReceiver<Value> {
    let (tx, rx) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut reader = BufReader::new(stdout);
        loop {
            match read_line(&mut reader, MAX_LINE).await {
                Ok(Some(line)) => {
                    let Ok(record) = serde_json::from_slice(&line) else { continue };
                    if tx.send(record).is_err() {
                        return;
                    }
                }
                // 長すぎる行は捨てて続ける。会話の写しをまとめて載せる agent_end は、画像があると大きくなる。
                Err(e) if e.kind() == std::io::ErrorKind::InvalidData => {
                    if skip_line(&mut reader).await.is_err() {
                        return;
                    }
                }
                _ => return,
            }
        }
    });
    rx
}

#[derive(Default)]
struct Turn {
    id: String,
    /// 最後の返事の失敗。やり直しがうまくいけば消える。
    failure: Option<&'static str>,
    interrupted: bool,
    measured: bool,
    input: u64,
    cache_read: u64,
    cache_write: u64,
    output: u64,
    usd: f64,
}

struct Session<W> {
    setup: Setup,
    events: mpsc::UnboundedSender<NormalizedEvent>,
    stdin: W,
    turn: Option<Turn>,
    /// 答えを待っている確認の番号。
    asks: HashMap<String, Option<Value>>,
    prompts: u64,
    no_model: bool,
    question_noted: bool,
}

impl<W: AsyncWrite + Unpin> Session<W> {
    async fn run(
        &mut self,
        lines: &mut mpsc::UnboundedReceiver<Value>,
        orders: &mut mpsc::UnboundedReceiver<Order>,
    ) -> Result<(), &'static str> {
        let mut waiting = VecDeque::new();
        let Some(state) = self.prepare(lines, orders, &mut waiting).await? else {
            return Ok(());
        };
        if !self.setup.selection.matches(&state) {return Err(catalog::MISMATCH)}
        self.no_model = state["model"].is_null();
        let session_id = self.setup.session_id.clone();
        self.emit(NormalizedEvent::Ready { session_id: session_id.clone() });
        if let Some(file) = state["sessionFile"].as_str().filter(|_| self.setup.resumable) {
            self.emit(NormalizedEvent::CliSessionId { session_id, cli_session_id: file.to_owned(), on_this_pc: false });
        }
        if self.setup.lost {
            self.notice(RESUME_LOST);
        }
        loop {
            // 1つ終わるまで、次の依頼を渡さない。
            if self.turn.is_none() {
                if let Some(text) = waiting.pop_front() {
                    self.prompt(&text).await?;
                }
            }
            tokio::select! {
                order = orders.recv() => match order {
                    Some(Order::Prompt(text)) => waiting.push_back(text),
                    Some(Order::Permission { id, decision }) => self.decide(&id, &decision).await?,
                    Some(Order::Stop) | None => {
                        self.interrupt(lines).await;
                        return Ok(());
                    }
                },
                line = lines.recv() => match line {
                    Some(line) => self.observe(&line).await?,
                    None if self.turn.is_some() => return Err(ENDED),
                    None => return Ok(()),
                },
            }
        }
    }

    /// 拡張の合図と状態の答えがそろうまで待つ。止められたら None。
    async fn prepare(
        &mut self,
        lines: &mut mpsc::UnboundedReceiver<Value>,
        orders: &mut mpsc::UnboundedReceiver<Order>,
        waiting: &mut VecDeque<String>,
    ) -> Result<Option<Value>, &'static str> {
        self.send(json!({ "type": "get_state", "id": "unicrew-state" })).await.map_err(|_| NO_GATE)?;
        let limit = tokio::time::sleep(READY_LIMIT);
        tokio::pin!(limit);
        let (mut gate, mut state) = (false, None);
        loop {
            if gate && state.is_some() {
                return Ok(state);
            }
            tokio::select! {
                _ = &mut limit => return Err(NO_GATE),
                order = orders.recv() => match order {
                    Some(Order::Prompt(text)) => waiting.push_back(text),
                    Some(Order::Permission { .. }) => {}
                    Some(Order::Stop) | None => return Ok(None),
                },
                line = lines.recv() => {
                    let line = line.ok_or(NO_GATE)?;
                    if line["method"] == "setStatus" && line["statusKey"] == GATE_KEY {
                        gate = line["statusText"] == GATE_READY;
                    } else if line["type"] == "response" && line["command"] == "get_state" && line["id"]=="unicrew-state" {
                        if line["success"] != true {
                            return Err(NO_GATE);
                        }
                        state = Some(line["data"].clone());
                    } else {
                        self.observe(&line).await?;
                    }
                }
            }
        }
    }

    async fn prompt(&mut self, text: &str) -> Result<(), &'static str> {
        self.prompts += 1;
        let id = format!("unicrew-{}", self.prompts);
        self.turn = Some(Turn { id: id.clone(), ..Default::default() });
        self.send(json!({ "type": "prompt", "id": id, "message": text })).await
    }

    async fn observe(&mut self, line: &Value) -> Result<(), &'static str> {
        let kind = line["type"].as_str().unwrap_or_default();
        if kind == "extension_ui_request" {
            return self.dialog(line).await;
        }
        // 頼んでいない間に届いた出来事は、どの返事のものでもない。
        let Some(turn) = self.turn.as_mut() else { return Ok(()) };
        let session_id = self.setup.session_id.clone();
        match kind {
            "response" if line["command"] == "prompt" => {
                if line["id"].as_str().is_some_and(|id| id != turn.id) {
                    return Ok(());
                }
                if line["success"] == false {
                    if self.no_model {
                        return Err(NO_MODEL);
                    }
                    self.finish(failure_kind(&line["error"]));
                } else if line["data"]["disposition"] == "handled" {
                    // Pi の中の命令として済んだ。この後に agent_settled は来ない。
                    self.finish("success");
                }
            }
            "message_update" => {
                let update = &line["assistantMessageEvent"];
                if update["type"] == "text_delta" {
                    if let Some(text) = update["delta"].as_str() {
                        self.emit(NormalizedEvent::AssistantText { session_id, text: text.to_owned() });
                    }
                }
            }
            "message_end" if line["message"]["role"] == "assistant" => turn.reply(&line["message"]),
            "auto_retry_end" if line["success"] == false => {
                turn.failure.get_or_insert_with(|| failure_kind(&line["finalError"]));
            }
            "tool_execution_start" => {
                let (tool_name, tool_input) = shown_tool(&text_of(&line["toolName"]), line["args"].clone());
                let tool_use_id = text_of(&line["toolCallId"]);
                self.emit(NormalizedEvent::ToolUse { session_id, tool_use_id, tool_name, tool_input });
            }
            "tool_execution_end" => self.emit(NormalizedEvent::ToolResult {
                session_id,
                tool_use_id: text_of(&line["toolCallId"]),
                is_error: line["isError"] == true,
                content: line["result"]["content"].clone(),
            }),
            // agent_end の後に、やり直しや続きの作業が始まることがある。本当の終わりはこちら。
            "agent_settled" => {
                let subtype = turn.failure.unwrap_or("success");
                self.finish(subtype);
            }
            _ => {}
        }
        Ok(())
    }

    async fn dialog(&mut self, line: &Value) -> Result<(), &'static str> {
        let Some(id) = line["id"].as_str() else { return Ok(()) };
        if id.is_empty() || id.len() > 256 || self.asks.contains_key(id) {
            return Err(FAILED);
        }
        match line["method"].as_str() {
            Some("confirm") => {
                if self.turn.as_ref().is_none_or(|turn| turn.interrupted) {
                    return self.answer(id, None).await;
                }
                if self.setup.read_only {
                    return self.answer(id, Some(false)).await;
                }
                self.asks.insert(id.to_owned(), None);
                let message = text_of(&line["message"]);
                let input = serde_json::from_str(&message)
                    .ok()
                    .filter(Value::is_object)
                    .unwrap_or_else(|| json!({ "text": message }));
                let (tool_name, input) = asked_tool(&text_of(&line["title"]), input);
                self.emit(NormalizedEvent::PermissionRequest {
                    session_id: self.setup.session_id.clone(),
                    request_id: id.to_owned(),
                    tool_name,
                    input,
                });
                Ok(())
            }
            Some("select" | "input" | "editor") => {
                if line["method"] == "select" && self.turn.as_ref().is_some_and(|turn| !turn.interrupted) {
                    if let Some(input) = choices(line) {
                        self.asks.insert(id.to_owned(), Some(input.clone()));
                        self.emit(NormalizedEvent::PermissionRequest {
                            session_id: self.setup.session_id.clone(),
                            request_id: id.to_owned(),
                            tool_name: "AskUserQuestion".into(),
                            input,
                        });
                        return Ok(());
                    }
                }
                if !self.question_noted {
                    self.question_noted = true;
                    self.notice(QUESTION);
                }
                self.answer(id, None).await
            }
            _ => Ok(()),
        }
    }

    async fn decide(&mut self, id: &str, decision: &str) -> Result<(), &'static str> {
        let Some(question) = self.asks.remove(id) else { return Ok(()) };
        if let Some(input) = question {
            if let Some(value) = super::questions::answers(&input, decision, true)
                .and_then(|answer| answer["choice"]["answers"][0].as_str().map(str::to_owned))
            {
                return self.send(json!({"type":"extension_ui_response","id":id,"value":value})).await;
            }
            return self.answer(id, None).await;
        }
        let allowed = match decision {
            "allow" | "allow_once" => Some(true),
            "deny" => Some(false),
            _ => None,
        };
        self.answer(id, allowed).await
    }

    /// 確認への答え。None は取り消し（Pi は許可していないものとして扱う）。
    async fn answer(&mut self, id: &str, allowed: Option<bool>) -> Result<(), &'static str> {
        let mut reply = json!({ "type": "extension_ui_response", "id": id });
        match allowed {
            Some(yes) => reply["confirmed"] = yes.into(),
            None => reply["cancelled"] = true.into(),
        }
        self.send(reply).await
    }

    async fn interrupt(&mut self, lines: &mut mpsc::UnboundedReceiver<Value>) {
        let Some(turn) = self.turn.as_mut() else { return };
        turn.interrupted = true;
        let asks = std::mem::take(&mut self.asks);
        let settle = async {
            // 先に待ちを空にする。残すと、打ち切った直後に次が動き出す版がある。
            self.send(json!({ "type": "clear_queue" })).await?;
            self.send(json!({ "type": "abort" })).await?;
            for id in asks.into_keys() {
                self.answer(&id, None).await?;
            }
            while self.turn.is_some() {
                let line = lines.recv().await.ok_or(ENDED)?;
                self.observe(&line).await?;
            }
            Ok::<_, &'static str>(())
        };
        let _ = tokio::time::timeout(ABORT_LIMIT, settle).await;
        self.finish("interrupted");
    }

    fn finish(&mut self, subtype: &str) {
        let Some(turn) = self.turn.take() else { return };
        self.asks.clear();
        // 止めた後に届く失敗は、止めたことの結果。
        let subtype = if turn.interrupted { "interrupted" } else { subtype };
        self.emit(NormalizedEvent::Result {
            session_id: self.setup.session_id.clone(),
            subtype: subtype.to_owned(),
            // 値段を知らないモデルは 0 で届く。無料とは言い切れないので「不明」にする。
            cost_usd: (turn.usd > 0.0).then_some(turn.usd),
            usage: turn.measured.then(|| {
                json!({
                    "input_tokens": turn.input,
                    "cache_read_input_tokens": turn.cache_read,
                    "cache_creation_input_tokens": turn.cache_write,
                    "output_tokens": turn.output,
                })
            }),
        });
    }

    fn notice(&self, code: &str) {
        self.emit(NormalizedEvent::Notice {
            session_id: self.setup.session_id.clone(),
            code: code.to_owned(),
        });
    }

    fn emit(&self, event: NormalizedEvent) {
        let _ = self.events.send(event);
    }

    async fn send(&mut self, record: Value) -> Result<(), &'static str> {
        let line = format!("{record}\n");
        self.stdin.write_all(line.as_bytes()).await.map_err(|_| ENDED)?;
        self.stdin.flush().await.map_err(|_| ENDED)
    }
}

impl Turn {
    /// 1つの返事が書き終わった。途中の知らせにある使用量は書きかけの値なので、ここだけで足す。
    fn reply(&mut self, message: &Value) {
        self.failure = match message["stopReason"].as_str() {
            Some("error") => Some(failure_kind(&message["errorMessage"])),
            // 途中で切れた文を、できあがった報告として扱わない。
            Some("length") => Some(CUT),
            // 利用者が止めたときは finish が「止めた」に直す。ここに残るのは、Pi が自分でやめたとき。
            Some("aborted") => Some(FAILED),
            _ => None,
        };
        let usage = &message["usage"];
        if !usage.is_object() {
            return;
        }
        let count = |key: &str| usage[key].as_u64().unwrap_or(0);
        self.measured = true;
        self.input += count("input");
        self.cache_read += count("cacheRead");
        self.cache_write += count("cacheWrite");
        self.output += count("output");
        self.usd += usage["cost"]["total"].as_f64().filter(|usd| usd.is_finite() && *usd > 0.0).unwrap_or(0.0);
    }
}

/// 選択式に限り元の候補をそのまま返す。自由入力・秘密・不明な形式は取り消す。
fn choices(line: &Value) -> Option<Value> {
    let title = line["title"].as_str()?;
    let raw = line["options"].as_array()?;
    if !super::questions::visible(title) || title.chars().count() > 1200 ||
        !matches!(line.get("isSecret"), None | Some(Value::Bool(false))) ||
        !(1..=12).contains(&raw.len()) {
        return None;
    }
    let mut options = Vec::new();
    for (i, item) in raw.iter().enumerate() {
        let label = item.as_str()?;
        if !super::questions::visible(label) || label.chars().count() > 200 || raw[..i].contains(item) {
            return None;
        }
        options.push(json!({"label":label}));
    }
    Some(json!({"questions":[{"id":"choice","question":title,"options":options,"isOther":false}]}))
}

fn text_of(value: &Value) -> String {
    value.as_str().unwrap_or_default().to_owned()
}

/// Pi が書いた失敗の理由から、種類だけを選ぶ。理由の文には依頼や鍵が混ざることがあるので、外へは出さない。
fn failure_kind(reason: &Value) -> &'static str {
    let text = text_of(reason).to_lowercase();
    let says = |words: &[&str]| words.iter().any(|word| text.contains(word));
    // つないだ AI の返した番号（HTTP）は、文の先頭に付く。
    let status = text.split(|c: char| !c.is_ascii_digit()).next().unwrap_or_default();
    if matches!(status, "402" | "429") || says(&["rate limit", "rate_limit", "usage limit", "usage_limit", "too many requests",
        "quota", "credit balance", "insufficient balance", "insufficient credits", "insufficient funds"]) {
        LIMIT
    } else if matches!(status, "401" | "403") || says(&["api key", "api_key", "unauthorized", "authentication", "credential", "/login"]) {
        LOGIN
    } else {
        FAILED
    }
}

/// 道具の名前と、場所の項目の名前（path → file_path）を、ほかの AI とそろえる。Pi が使うのは path なので、両方あれば path を見せる。
fn shown_tool(name: &str, mut input: Value) -> (String, Value) {
    let shown = tool_name(name);
    if matches!(shown.as_str(), "Read" | "Write" | "Edit") {
        if let Some(fields) = input.as_object_mut() {
            if let Some(path) = fields.remove("path") {
                fields.insert("file_path".into(), path);
            }
        }
    }
    (shown, input)
}

/// 許可を聞くときの見せ方。組み込みの読むだけの道具は聞かずに通るので、ここへ来る read・grep・find は
/// ほかの拡張の物。「ファイルを読む（低リスク）」と見せないよう、名前も中身も直さない。
fn asked_tool(name: &str, input: Value) -> (String, Value) {
    if matches!(tool_name(name).as_str(), "Read" | "Grep" | "Glob") {
        return (name.to_lowercase(), input);
    }
    shown_tool(name, input)
}

/// 画面の説明（「コマンドを実行しています」など）が選べる名前に直す。
fn tool_name(name: &str) -> String {
    match name {
        "bash" => "Bash",
        "read" => "Read",
        "write" => "Write",
        "edit" => "Edit",
        "grep" => "Grep",
        "find" => "Glob",
        other => other,
    }
    .to_owned()
}
