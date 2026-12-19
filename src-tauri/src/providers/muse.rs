//! Muse Code は本人の CLI に接続する。MSP の認証・履歴管理はすべて CLI 側に残す。
use super::{questions, types, CliProvider, Running, SessionHandle};
use requests::Pending;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{mpsc, Mutex};
use tokio::task::JoinHandle;
use types::{NormalizedEvent, PermissionMode, ProviderError, SpawnOpts};
pub(crate) mod catalog;
mod requests;
mod stream;
#[cfg(test)]
mod tests;
mod wire;

const BROKEN: &str = "MUSE_CONNECTION";
const MISMATCH: &str = "ACP_SELECTION_UNAVAILABLE";
const NEEDS_REVIEW: &str = "MUSE_REVIEW";
type Result<T> = std::result::Result<T, &'static str>;
type Events = mpsc::UnboundedSender<NormalizedEvent>;

fn valid_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-:".contains(&b))
}
fn valid_session(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

/// 公式の commandId は UUIDv7。時刻と乱数から毎回別の番号を作り、失敗時に自動再送しない。
fn command_id() -> Result<String> {
    use ring::rand::{SecureRandom, SystemRandom};
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| BROKEN)?
        .as_millis() as u64;
    let mut bytes = [0u8; 16];
    SystemRandom::new().fill(&mut bytes).map_err(|_| BROKEN)?;
    bytes[..6].copy_from_slice(&now.to_be_bytes()[2..]);
    bytes[6] = 0x70 | (bytes[6] & 15);
    bytes[8] = 0x80 | (bytes[8] & 63);
    let value = format!("{:032x}", u128::from_be_bytes(bytes));
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &value[..8],
        &value[8..12],
        &value[12..16],
        &value[16..20],
        &value[20..]
    ))
}

pub struct MuseProvider;
struct Setup {
    id: String,
    root: PathBuf,
    instructions: String,
    resume: Option<String>,
    selection: catalog::Selection,
    read_only: bool,
}
enum Order {
    Send(String),
    Answer(String, String),
    Stop,
}
struct Handle {
    tx: mpsc::UnboundedSender<Order>,
    stopped: Arc<AtomicBool>,
    job: JoinHandle<()>,
    running: Arc<Mutex<Option<Running>>>,
}
fn failure(s: &'static str) -> ProviderError {
    ProviderError::Session(s.to_owned())
}

#[async_trait::async_trait]
impl CliProvider for MuseProvider {
    fn id(&self) -> &'static str {
        "muse"
    }
    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        events: Events,
    ) -> std::result::Result<Box<dyn SessionHandle>, ProviderError> {
        let root = PathBuf::from(opts.workspace.ok_or_else(|| failure(BROKEN))?);
        if !root.is_absolute() || !root.is_dir() {
            return Err(failure(BROKEN));
        }
        let selection =
            catalog::Selection::parse(&opts.model, opts.effort.as_deref()).map_err(failure)?;
        if opts
            .resume_cli_session_id
            .as_deref()
            .is_some_and(|s| !valid_session(s))
        {
            return Err(failure(BROKEN));
        }
        let mut cmd = wire::command(&root, opts.permission_mode, false);
        let setup = Setup {
            id: opts.session_id,
            root,
            instructions: opts.system_prompt,
            resume: opts.resume_cli_session_id,
            selection,
            read_only: opts.permission_mode == PermissionMode::Plan,
        };
        Ok(Box::new(launch(setup, events, &mut cmd).map_err(failure)?))
    }
}

fn launch(setup: Setup, events: Events, cmd: &mut tokio::process::Command) -> Result<Handle> {
    let (process, wire) = wire::Wire::open(cmd)?;
    let running = Arc::new(Mutex::new(Some(process)));
    let task = running.clone();
    let (tx, rx) = mpsc::unbounded_channel();
    let stopped = Arc::new(AtomicBool::new(false));
    let mut chat = Chat {
        setup,
        events,
        wire,
        stopped: stopped.clone(),
        remote: String::new(),
        turn: None,
        pending: HashMap::new(),
        output: Default::default(),
    };
    let job = tokio::spawn(async move {
        if let Err(reason) = chat.run(rx).await {
            if !chat.stopped.load(Ordering::SeqCst) {
                let _ = chat.events.send(NormalizedEvent::Error {
                    session_id: chat.setup.id.clone(),
                    message: reason.to_owned(),
                });
            }
        }
        let _ = chat.events.send(NormalizedEvent::TurnEnded);
        drop(chat);
        if super::stop_running(&task).await.is_err() {
            eprintln!("Muse の終了確認に失敗しました");
        }
    });
    Ok(Handle {
        tx,
        stopped,
        job,
        running,
    })
}

#[async_trait::async_trait]
impl SessionHandle for Handle {
    async fn send_user_message(&mut self, text: &str) -> std::result::Result<(), ProviderError> {
        self.tx
            .send(Order::Send(text.to_owned()))
            .map_err(|_| failure(BROKEN))
    }
    async fn send_permission_response(
        &mut self,
        id: &str,
        decision: &str,
    ) -> std::result::Result<(), ProviderError> {
        self.tx
            .send(Order::Answer(id.to_owned(), decision.to_owned()))
            .map_err(|_| failure(BROKEN))
    }
    async fn stop(&mut self) -> std::result::Result<(), ProviderError> {
        self.stopped.store(true, Ordering::SeqCst);
        let _ = self.tx.send(Order::Stop);
        if !self.job.is_finished() {
            let _ = tokio::time::timeout(Duration::from_secs(3), &mut self.job).await;
        }
        super::stop_running(&self.running).await
    }
}

struct Chat {
    setup: Setup,
    wire: wire::Wire,
    events: Events,
    stopped: Arc<AtomicBool>,
    remote: String,
    turn: Option<String>,
    pending: HashMap<String, Pending>,
    output: stream::Stream,
}

impl Chat {
    fn emit(&self, event: NormalizedEvent) -> Result<()> {
        self.events.send(event).map_err(|_| BROKEN)
    }
    async fn prepare(&mut self) -> Result<()> {
        self.wire.initialize().await?;
        let mut params = json!({"commandId":command_id()?,"permissionProfile":":ask-me"});
        if !self.setup.instructions.trim().is_empty() {
            params["config"] = json!({"developerPrompt":self.setup.instructions});
        }
        let method = if let Some(id) = &self.setup.resume {
            params["sessionId"] = id.clone().into();
            params["excludeItems"] = true.into();
            "session/resume"
        } else {
            params["workspaceRoot"] = json!(self.setup.root);
            params["approvalMode"] = "promptUnmatched".into();
            "session/start"
        };
        self.setup
            .selection
            .apply(&mut self.wire, &mut params)
            .await?;
        if self.stopped.load(Ordering::SeqCst) {
            return Err(BROKEN);
        }
        let data = self.wire.request(method, params).await?;
        let session = &data["session"];
        let id = session["sessionId"]
            .as_str()
            .filter(|id| valid_session(id))
            .ok_or(BROKEN)?;
        if self.setup.resume.as_ref().is_some_and(|old| {
            old != id
                || data["pendingRequests"]
                    .as_array()
                    .is_none_or(|v| !v.is_empty())
        }) || session["status"] != "idle"
            || !session["activeTurnId"].is_null()
            || session["approvalMode"]["mode"] != "promptUnmatched"
            || !session["workspaceRoot"]
                .as_str()
                .is_some_and(|root| Path::new(root) == self.setup.root)
        {
            return Err(NEEDS_REVIEW);
        }
        if !self.setup.selection.matches(session) {
            return Err(MISMATCH);
        }
        self.remote = id.to_owned();
        let session_id = self.setup.id.clone();
        self.emit(NormalizedEvent::Ready {
            session_id: session_id.clone(),
        })?;
        self.emit(NormalizedEvent::CliSessionId {
            session_id,
            cli_session_id: id.to_owned(),
            on_this_pc: false,
        })
    }
    async fn start(&mut self, text: String) -> Result<()> {
        if self.turn.is_some() || !self.pending.is_empty() {
            return Err(BROKEN);
        }
        let mut params = json!({"sessionId":self.remote,"commandId":command_id()?,"input":[{"type":"text","text":text}]});
        if let Some(effort) = &self.setup.selection.effort {
            params["reasoningEffort"] = effort.clone().into()
        }
        let command = params["commandId"].clone();
        if self.stopped.load(Ordering::SeqCst) {
            return Err(BROKEN);
        }
        let answer = self.wire.request("turn/start", params).await?;
        if answer["status"] != "accepted"
            || answer["commandId"] != command
            || answer["disposition"] != "started"
            || answer["startedNewTurn"] != true
        {
            return Err(BROKEN);
        }
        let turn = answer["turnId"]
            .as_str()
            .filter(|s| valid_name(s))
            .ok_or(BROKEN)?;
        self.turn = Some(turn.to_owned());
        self.output = Default::default();
        Ok(())
    }
    async fn decide(&mut self, ask: Pending, decision: &str) -> Result<()> {
        let (method, params) = ask.reply(&self.remote, decision)?;
        let command = params["commandId"].clone();
        if self.stopped.load(Ordering::SeqCst) {
            return Err(BROKEN);
        }
        let r = self.wire.request(method, params).await?;
        if r["status"] != "accepted" || r["commandId"] != command {
            return Err(NEEDS_REVIEW);
        }
        Ok(())
    }
    async fn stop(&mut self) -> Result<()> {
        if let Some(turn) = self.turn.take() {
            self.wire
                .request(
                    "turn/interrupt",
                    json!({"commandId":command_id()?,"sessionId":self.remote,"turnId":turn}),
                )
                .await?;
        }
        Ok(())
    }
    async fn run(&mut self, mut orders: mpsc::UnboundedReceiver<Order>) -> Result<()> {
        self.prepare().await?;
        loop {
            if self.stopped.load(Ordering::SeqCst) {
                return self.stop().await;
            }
            tokio::select! {
                biased;
                message=self.wire.next()=>self.observe(message?).await?,
                order=orders.recv()=>match order {
                    Some(Order::Send(text))=>self.start(text).await?,
                    Some(Order::Answer(id,decision))=>{
                        if let Some(ask)=self.pending.remove(&id){self.decide(ask,&decision).await?}
                    }
                    Some(Order::Stop)|None=>return self.stop().await,
                }
            }
        }
    }

    async fn observe(&mut self, m: Value) -> Result<()> {
        let method = m["method"].as_str().ok_or(BROKEN)?;
        let p = &m["params"];
        let request = m.get("id").is_some();
        if p["sessionId"] != self.remote {
            return if request { Err(NEEDS_REVIEW) } else { Ok(()) };
        }
        match method {
            "session/approvalModeChanged" if p["mode"] != "promptUnmatched" => {
                return Err(NEEDS_REVIEW)
            }
            "session/modelChanged" if !self.setup.selection.matches(p) => return Err(MISMATCH),
            "session/modelRouteUnserved" | "session/closed" => return Err(BROKEN),
            _ => {}
        }
        let Some(turn) = self.turn.as_deref() else {
            return if request { Err(NEEDS_REVIEW) } else { Ok(()) };
        };
        if p["turnId"]
            .as_str()
            .or_else(|| p["item"]["turnId"].as_str())
            .is_some_and(|t| t != turn)
        {
            return if request { Err(NEEDS_REVIEW) } else { Ok(()) };
        }
        let session_id = self.setup.id.clone();
        if request {
            if p["turnId"] != turn || self.pending.len() >= 16 {
                return Err(NEEDS_REVIEW);
            }
            let (ask, tool_name, input) = match method {
                "approval/request" => Pending::approval(p)?,
                "userInput/request" => Pending::question(p)?,
                _ => return Err(NEEDS_REVIEW),
            };
            self.wire.received(&m["id"]).await?;
            if !ask.permits() || (self.setup.read_only && method == "approval/request") {
                return self.decide(ask, "deny").await;
            }
            let request_id = format!("muse.{}", command_id()?);
            self.pending.insert(request_id.clone(), ask);
            return self.emit(NormalizedEvent::PermissionRequest {
                session_id,
                request_id,
                tool_name,
                input,
            });
        }
        if method == "turn/completed" && p["turnId"] == turn {
            self.turn = None;
            self.pending.clear();
            let subtype = match p["terminal"].as_str() {
                Some("completed") => "success",
                Some("cancelled") => "interrupted",
                _ => "error_during_execution",
            };
            return self.emit(NormalizedEvent::Result {
                session_id,
                subtype: subtype.into(),
                cost_usd: None,
                usage: self.output.usage(),
            });
        }
        if let Some(event) = self.output.record(method, p, &session_id)? {
            self.emit(event)?
        }
        Ok(())
    }
}
