//! 通常のアプリ窓へ、本人が許可した会話の操作だけを渡す。
use super::{
    broker::{self, Account, ORIGIN},
    crypto::{self, Channel, Packet},
    Access, LinkResult, DENIED,
};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    body::{Bytes, Incoming},
    header,
    server::conn::http1,
    service::service_fn,
    Method, Request, Response, StatusCode,
};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    convert::Infallible,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::{Emitter, EventTarget, WebviewWindow};
use tokio::{
    net::TcpListener,
    sync::{oneshot, Mutex, Semaphore},
    task::JoinHandle,
    time::timeout,
};

#[derive(Serialize, Deserialize, Clone)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Message {
    // seen は相手が持っている前回の表示の印。本文は含まない。
    View {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        seen: Option<String>,
    },
    Board,
    // 受信側からは接続先・ポートを選べない。送信元が確認した一枚を受け取るだけ。
    Page {},
    Comment { receipt: String, text: String },
    Send {
        text: String,
        stamp: String,
    },
    Stop {
        stamp: String,
    },
    Answer {
        prompt: String,
        allow: bool,
    },
    Transfer {
        receipt: String,
        title: String,
        summary: String,
        history: String,
        repository: String,
        base: String,
        patch: String,
    },
    Topic {
        receipt: String,
        group: String,
        name: String,
    },
    TopicState {
        receipt: String,
    },
    Capacity {
        receipt: String,
        project: String,
        provider: String,
    },
    Assignment {
        receipt: String,
        title: String,
        text: String,
    },
    AssignmentState {
        receipt: String,
    },
    Receipt {
        receipt: String,
    },
}
impl Message {
    // 表示の更新だけで、PCにも会話にも変更を加えないもの。
    fn reads(&self) -> bool {
        matches!(self, Self::View { .. } | Self::Board)
    }
    pub(super) fn allowed(&self, access: Access) -> bool {
        let input = |s: &str, max: usize| {
            !s.trim().is_empty()
                && s.encode_utf16().count() <= max
                && !s
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\n' | '\t' | '\r'))
        };
        match self {
            Self::View { seen } => {
                matches!(access, Access::View | Access::Control)
                    && seen.as_ref().is_none_or(|v| {
                        v.len() == 32 && v.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
                    })
            }
            Self::Board => access == Access::Guest,
            Self::Page {} => access == Access::Transfer,
            Self::Comment { receipt, text } => {
                access == Access::Guest && super::valid_id(receipt) && input(text, 1000)
            }
            Self::Send { text, stamp } => {
                access == Access::Control && input(text, 4000) && super::valid_id(stamp)
            }
            Self::Stop { stamp } => access == Access::Control && super::valid_id(stamp),
            Self::Answer { prompt, .. } => access == Access::Control && super::valid_id(prompt),
            Self::Transfer {
                receipt,
                title,
                summary,
                history,
                repository,
                base,
                patch,
            } => {
                access == Access::Transfer
                    && super::valid_id(receipt)
                    && input(title, 80)
                    && input(summary, 12000)
                    && history.len() <= 192 * 1024
                    && repository.len() <= 512
                    && base.len() <= 64
                    && patch.len() <= 160 * 1024
                    && (patch.is_empty() || (!repository.is_empty() && base.len() >= 40))
            }
            Self::Capacity {
                receipt,
                project,
                provider,
            } => {
                access == Access::Transfer
                    && super::valid_id(receipt)
                    && project.len() == 64
                    && project.bytes().all(|ch| ch.is_ascii_hexdigit())
                    && matches!(provider.as_str(), "claude" | "codex")
            }
            Self::Assignment {
                receipt,
                title,
                text,
            } => {
                access == Access::Transfer
                    && super::valid_id(receipt)
                    && input(title, 40)
                    && input(text, 4000)
            }
            Self::Topic { receipt, group, name } => {
                access == Access::Transfer
                    && super::valid_id(receipt)
                    && super::valid_id(group)
                    && group != receipt
                    && input(name, 32)
                    && name.trim() == name
                    && !name.chars().any(char::is_control)
            }
            Self::TopicState { receipt } | Self::AssignmentState { receipt } | Self::Receipt { receipt } => {
                access == Access::Transfer && super::valid_id(receipt)
            }
        }
    }
}
struct Permit {
    channel: Mutex<Channel>,
    access: Access,
    alive: AtomicBool,
}
struct Pending {
    id: String,
    sender: oneshot::Sender<Value>,
}
pub(super) struct Service {
    account: Arc<Account>,
    window: WebviewWindow,
    generation: String,
    scope: String,
    hostname: String,
    ready_check: String,
    ready_answer: String,
    active: AtomicBool,
    grants: Mutex<HashMap<String, Arc<Permit>>>,
    requests: Mutex<HashMap<String, Pending>>,
    confirmed: std::sync::Mutex<Option<Confirmed>>,
}
/// 最後の一括確認と、その時点で各許可に残っていた時間。
struct Confirmed {
    asked: super::pulse::Pulse,
    left: HashMap<String, Duration>,
}
impl Confirmed {
    // 期限はUNIHUBの時計で数えた残り時間で比べる。PCの時計のずれや変更で延びない。
    fn lasts(&self, id: &str) -> Option<bool> {
        self.left.get(id).map(|left| self.asked.age() < *left)
    }
    // 閲覧だけは、直前の一括確認で残った許可を使う。操作は毎回UNIHUBに確かめる。
    fn covers(&self, id: &str) -> bool {
        self.asked.recent() && self.lasts(id) == Some(true)
    }
}
pub(super) struct Running {
    pub service: Arc<Service>,
    task: JoinHandle<()>,
}
impl Drop for Running {
    fn drop(&mut self) {
        self.service.active.store(false, Ordering::Release);
        self.task.abort();
    }
}
impl Service {
    // 要求の到着から受取人が内容を読み終わるまでに権限が変わることがある。
    pub(super) async fn verify_transfer(&self, id: &str, scope: &str) -> LinkResult<()> {
        self.verify_grant(id, scope, Access::Transfer).await
    }
    pub(super) async fn verify_grant(&self, id: &str, scope: &str, access: Access) -> LinkResult<()> {
        if !self.active() || scope != self.scope {
            return Err(DENIED);
        }
        let permit = self.grants.lock().await.get(id).cloned().ok_or(DENIED)?;
        if permit.access != access || !permit.alive.load(Ordering::Acquire) {
            return Err(DENIED);
        }
        self.account.post(json!({"action":"check","id":id,"generation":self.generation,"access":permit.access})).await?;
        if self.active() && permit.alive.load(Ordering::Acquire) {
            Ok(())
        } else {
            Err(DENIED)
        }
    }

    pub fn start(
        account: Arc<Account>,
        window: WebviewWindow,
        generation: String,
        scope: String,
        listener: TcpListener,
        private: Option<String>,
    ) -> LinkResult<Running> {
        let service = Arc::new(Self {
            account,
            window,
            hostname: match private {
                Some(host) => super::tail::address(&host)?.to_owned(),
                None => broker::domain(&generation)?,
            },
            generation,
            scope,
            active: AtomicBool::new(true),
            ready_check: crypto::random()?,
            ready_answer: crypto::random()?,
            grants: Default::default(),
            requests: Default::default(),
            confirmed: Default::default(),
        });
        let port = service.clone();
        let task = tokio::spawn(async move {
            let limit = Arc::new(Semaphore::new(12));
            loop {
                let Ok(slot) = limit.clone().acquire_owned().await else {
                    break;
                };
                let Ok((socket, peer)) = listener.accept().await else {
                    eprintln!("本人の端末からの接続を受け取れませんでした");
                    break;
                };
                if !peer.ip().is_loopback() {
                    continue;
                }
                let state = port.clone();
                tokio::spawn(async move {
                    let _slot = slot;
                    let server = http1::Builder::new()
                        .keep_alive(false)
                        .max_buf_size(32768)
                        .serve_connection(
                            TokioIo::new(socket),
                            service_fn(move |request| state.clone().receive(request)),
                        );
                    let _ = timeout(Duration::from_secs(24), server).await;
                });
            }
            port.active.store(false, Ordering::Release);
        });
        Ok(Running { service, task })
    }
    pub fn active(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }
    pub fn private(&self) -> bool {
        super::tail::address(&self.hostname).is_ok()
    }
    pub fn generation(&self) -> &str {
        &self.generation
    }
    pub async fn connected(&self, client: &reqwest::Client) -> bool {
        let url = format!("https://{}/unicrew/v1", self.hostname);
        client
            .request(reqwest::Method::OPTIONS, url)
            .header("x-unicrew-ready", &self.ready_check)
            .timeout(Duration::from_secs(4))
            .send()
            .await
            .is_ok_and(|r| {
                r.status() == StatusCode::NO_CONTENT
                    && (self.private() || broker::filtered(r.headers()))
                    && r.headers()
                        .get("x-unicrew-answer")
                        .is_some_and(|v| v == self.ready_answer.as_str())
            })
    }
    pub async fn add(&self, id: String, access: Access, channel: Channel) -> LinkResult<()> {
        let mut grants = self.grants.lock().await;
        if grants.len() >= 8 || grants.contains_key(&id) || !self.active() {
            return Err(DENIED);
        }
        grants.insert(
            id,
            Arc::new(Permit {
                access,
                channel: Mutex::new(channel),
                alive: AtomicBool::new(true),
            }),
        );
        Ok(())
    }
    pub async fn revoke(&self, id: Option<&str>) {
        self.grants.lock().await.retain(|key, permit| {
            if id.is_some_and(|v| v != key) {
                return true;
            }
            permit.alive.store(false, Ordering::Release);
            false
        });
        self.requests
            .lock()
            .await
            .retain(|_, pending| id.is_some_and(|v| v != pending.id));
    }
    fn covered(&self, id: &str) -> bool {
        self.confirmed
            .lock()
            .is_ok_and(|at| at.as_ref().is_some_and(|p| p.covers(id)))
    }
    // 読み始めてから返すまでの間に期限が来た許可では、本文を渡さない。
    fn expired(&self, id: &str) -> bool {
        self.confirmed
            .lock()
            .map_or(true, |at| at.as_ref().and_then(|p| p.lasts(id)) == Some(false))
    }
    pub async fn retain(&self, allowed: HashMap<String, Duration>, asked: super::pulse::Pulse) {
        let mut grants = self.grants.lock().await;
        grants.retain(|id, permit| {
            let live = allowed.contains_key(id);
            if !live {
                permit.alive.store(false, Ordering::Release);
            }
            live
        });
        self.requests
            .lock()
            .await
            .retain(|_, pending| grants.contains_key(&pending.id));
        if let Ok(mut at) = self.confirmed.lock() {
            *at = Some(Confirmed {
                asked,
                left: allowed,
            });
        }
    }
    pub async fn answer(&self, ticket: &str, scope: &str, reply: Value) -> LinkResult<()> {
        if self.scope != scope || !self.active() || !reply.is_object() {
            return Err(DENIED);
        }
        let Some(slot) = self.requests.lock().await.remove(ticket) else {
            return Err(DENIED);
        };
        slot.sender.send(reply).map_err(|_| DENIED)
    }

    async fn receive(
        self: Arc<Self>,
        req: Request<Incoming>,
    ) -> Result<Response<Full<Bytes>>, Infallible> {
        let probe = req.method() == Method::OPTIONS
            && !req.headers().contains_key(header::ORIGIN)
            && req
                .headers()
                .get("x-unicrew-ready")
                .is_some_and(|v| v == self.ready_check.as_str());
        let mut reply = match self.accept(req, probe).await {
            Ok(Some(data)) => Response::new(Full::new(Bytes::from(data))),
            code => {
                let mut r = Response::new(Full::new(Bytes::new()));
                *r.status_mut() = empty_status(code);
                r
            }
        };
        if probe && reply.status() == StatusCode::NO_CONTENT {
            if let Ok(value) = header::HeaderValue::from_str(&self.ready_answer) {
                reply.headers_mut().insert("x-unicrew-answer", value);
            }
        }
        let h = reply.headers_mut();
        h.insert(
            header::CONTENT_TYPE,
            header::HeaderValue::from_static("application/json"),
        );
        h.insert(
            header::CACHE_CONTROL,
            header::HeaderValue::from_static("no-store, private"),
        );
        h.insert(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            header::HeaderValue::from_static(ORIGIN),
        );
        h.insert(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            header::HeaderValue::from_static("POST"),
        );
        h.insert(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            header::HeaderValue::from_static("content-type"),
        );
        h.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            header::HeaderValue::from_static("nosniff"),
        );
        Ok(reply)
    }

    async fn accept(&self, req: Request<Incoming>, probe: bool) -> LinkResult<Option<Vec<u8>>> {
        let h = req.headers();
        let origin = h
            .get(header::ORIGIN)
            .map(|o| o.as_bytes() == ORIGIN.as_bytes());
        if !self.active()
            || req.uri().path_and_query().map(|q| q.as_str()) != Some("/unicrew/v1")
            || h.get(header::HOST).and_then(|v| v.to_str().ok()) != Some(&self.hostname)
            || h.contains_key(header::COOKIE)
            || h.contains_key(header::AUTHORIZATION)
            || origin == Some(false)
        {
            return Err(DENIED);
        }
        if req.method() == Method::OPTIONS && (origin == Some(true) || probe) {
            return Ok(None);
        }
        if req.method() != Method::POST
            || !h
                .get(header::CONTENT_TYPE)
                .is_some_and(|v| v == "application/json")
        {
            return Err(DENIED);
        }
        let max = if origin.is_some() {
            80 * 1024
        } else {
            768 * 1024
        };
        let bytes = timeout(
            Duration::from_secs(4),
            Limited::new(req.into_body(), max).collect(),
        )
        .await
        .map_err(|_| DENIED)?
        .map_err(|_| DENIED)?
        .to_bytes();
        let packet: Packet = serde_json::from_slice(&bytes).map_err(|_| DENIED)?;
        let id = packet.id.clone();
        let seq = packet.seq;
        let permit = self.grants.lock().await.get(&id).cloned().ok_or(DENIED)?;
        if (origin == Some(true)) == (permit.access == Access::Transfer) {
            return Err(DENIED);
        }
        // 同じ端末で並んだ操作を入れ替えない。番号は検証成功時だけ進める。
        let mut key = permit.channel.try_lock().map_err(|_| broker::OFFLINE)?;
        let command: Message = serde_json::from_slice(&key.verify(packet)?).map_err(|_| DENIED)?;
        if !command.allowed(permit.access) {
            return Err(DENIED);
        }
        if !(command.reads() && self.covered(&id)) {
            self.account.post(json!({"action":"check","id":id,"generation":self.generation,"access":permit.access})).await?;
        }
        let current = || self.active() && permit.alive.load(Ordering::Acquire) && !self.expired(&id);
        if !current() {
            return Err(DENIED);
        }
        let ticket = crypto::random()?;
        let (sender, receiver) = oneshot::channel();
        {
            let mut queue = self.requests.lock().await;
            if !current() {
                return Err(DENIED);
            }
            if queue.len() >= 8 {
                return Err(broker::OFFLINE);
            }
            queue.insert(
                ticket.clone(),
                Pending {
                    id: id.clone(),
                    sender,
                },
            );
        }
        let msg = json!({"ticket":ticket,"scope":self.scope,"id":id,"access":permit.access,"request":command});
        let emitted = self.window.emit_to(
            EventTarget::webview_window("main"),
            "owner-link://request",
            msg,
        );
        let response = if emitted.is_ok() {
            timeout(Duration::from_secs(8), receiver)
                .await
                .ok()
                .and_then(Result::ok)
        } else {
            None
        };
        self.requests.lock().await.remove(&ticket);
        let reply = response.ok_or_else(|| if current() { broker::OFFLINE } else { DENIED })?;
        let data = serde_json::to_vec(&reply).map_err(|_| DENIED)?;
        if !current() || data.len() > 512 * 1024 {
            return Err(DENIED);
        }
        let sealed = key.reply(seq, data)?;
        Ok(Some(serde_json::to_vec(&sealed).map_err(|_| DENIED)?))
    }
}
// 照合の通信待ちと拒否を区別する。通信待ちのときも許可を飛ばして本文を返さない。
fn empty_status(result: LinkResult<Option<Vec<u8>>>) -> StatusCode {
    match result {
        Ok(None) => StatusCode::NO_CONTENT,
        Err(broker::OFFLINE) => StatusCode::SERVICE_UNAVAILABLE,
        _ => StatusCode::FORBIDDEN,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_transient_failures_allow_a_later_read() {
        assert_eq!(empty_status(Ok(None)), StatusCode::NO_CONTENT);
        assert_eq!(empty_status(Err(broker::OFFLINE)), StatusCode::SERVICE_UNAVAILABLE);
        for cause in [DENIED, "CONNECTION_DISABLED", "unknown"] {
            assert_eq!(empty_status(Err(cause)), StatusCode::FORBIDDEN);
        }
    }
    #[test]
    fn only_another_verified_pc_can_collect_a_reviewed_page() {
        let page:Message = serde_json::from_value(json!({"action":"page"})).unwrap();
        assert!(page.allowed(Access::Transfer));
        for access in [Access::Control, Access::View, Access::Guest] { assert!(!page.allowed(access)); }
        for key in ["origin", "port", "path", "url", "headers", "command"] {
            let mut value=json!({"action":"page"});
            value[key]=json!("unexpected");
            assert!(serde_json::from_value::<Message>(value).is_err());
        }
    }
    #[test]
    fn guest_discussion_never_opens_a_conversation_or_controls_the_pc() {
        let id = "50beea25-127a-4a6e-b836-206bf55c34a2";
        for msg in [
            Message::Board,
            Message::Comment { receipt: id.into(), text: "ご確認ください".into() },
        ] {
            assert!(msg.allowed(Access::Guest));
            for access in [Access::View, Access::Control, Access::Transfer] {
                assert!(!msg.allowed(access));
            }
        }
        for msg in [
            Message::View { seen: None },
            Message::Stop { stamp: id.into() },
            Message::Answer { prompt: id.into(), allow: true },
            Message::Send { text: "依頼".into(), stamp: id.into() },
            Message::TopicState { receipt: id.into() },
            Message::Comment { receipt: "no".into(), text: "質問".into() },
            Message::Comment { receipt: id.into(), text: "あ".repeat(1001) },
        ] {
            assert!(!msg.allowed(Access::Guest));
        }
        assert!(serde_json::from_value::<Message>(json!({"action":"comment","receipt":id,
            "text":"確認","prompt":id})).is_err());
    }
    #[test]
    fn topic_is_only_a_name_and_two_distinct_receipts() {
        let offer = |name:&str| json!({"action":"topic","receipt":"50beea25-127a-4a6e-b836-206bf55c34a2",
            "group":"0da54b17-3fdd-45ce-903c-f47c6eddd976", "name":name});
        let msg:Message=serde_json::from_value(offer("企画")).unwrap();
        assert!(msg.allowed(Access::Transfer));
        assert!(!msg.allowed(Access::Control));
        assert!(!msg.allowed(Access::View));
        for name in ["a\nb"," 誤り","",&"a".repeat(33)] {
            assert!(!serde_json::from_value::<Message>(offer(name)).unwrap().allowed(Access::Transfer));
        }
        let mut same = offer("件名");
        same["receipt"]=same["group"].clone();
        assert!(!serde_json::from_value::<Message>(same).unwrap().allowed(Access::Transfer));
        let mut extra=offer("企画");
        extra["text"]=json!("hidden");
        assert!(serde_json::from_value::<Message>(extra).is_err());
    }
    #[test]
    fn a_cached_view_ends_with_its_own_permission() {
        let id = "50beea25-127a-4a6e-b836-206bf55c34a2";
        let at = |seconds: u64, left: u64| Confirmed {
            asked: super::super::pulse::Pulse::ago(Duration::from_secs(seconds)),
            left: HashMap::from([(id.to_owned(), Duration::from_secs(left))]),
        };
        assert!(at(0, 5).covers(id));
        // 一括確認は新しくても、許可の残り時間を過ぎていたら使わない。
        assert!(!at(2, 1).covers(id));
        assert_eq!(at(2, 1).lasts(id), Some(false));
        assert!(!at(0, 0).covers(id));
        // 残り時間が長くても、確認から時間がたったら確かめ直す。
        assert!(!at(25, 1800).covers(id));
        assert_eq!(at(25, 1800).lasts(id), Some(true));
        // 一覧にまだ出ていない許可は、その場で確かめる。
        assert!(!at(0, 1800).covers("other"));
        assert_eq!(at(0, 1800).lasts("other"), None);
    }
    #[test]
    fn only_the_requested_access() {
        let stamp = "50beea25-127a-4a6e-b836-206bf55c34a2".to_owned();
        let send = Message::Send {
            stamp: stamp.clone(),
            text: "続き".into(),
        };
        let transfer = Message::Transfer {
            receipt: stamp.clone(),
            title: "会話".into(),
            summary: "続き".into(),
            history: String::new(),
            repository: String::new(),
            base: String::new(),
            patch: String::new(),
        };
        let probe = Message::Capacity {
            receipt: stamp.clone(),
            project: "a".repeat(64),
            provider: "codex".into(),
        };
        assert!(probe.allowed(Access::Transfer));
        assert!(!probe.allowed(Access::View));
        assert!(!probe.allowed(Access::Control));
        let work = Message::Assignment {
            receipt: stamp.clone(),
            title: "集計".into(),
            text: "二列を比較".into(),
        };
        assert!(work.allowed(Access::Transfer));
        assert!(!work.allowed(Access::Control));
        assert!(!Message::Assignment {
            receipt: stamp.clone(),
            title: "集計".into(),
            text: "a".repeat(4001)
        }
        .allowed(Access::Transfer));
        assert!(!send.allowed(Access::View));
        assert!(send.allowed(Access::Control));
        assert!(!send.allowed(Access::Transfer));
        assert!(!Message::View { seen: None }.allowed(Access::Transfer));
        let view = |raw: &str| serde_json::from_str::<Message>(raw).map(|m| m.allowed(Access::View));
        assert!(view(r#"{"action":"view"}"#).unwrap());
        assert!(view(&format!(r#"{{"action":"view","seen":"{}"}}"#, "a".repeat(32))).unwrap());
        for bad in ["", "short", &"A".repeat(32), &"a".repeat(33)] {
            assert!(!view(&format!(r#"{{"action":"view","seen":"{bad}"}}"#)).unwrap());
        }
        assert!(view(r#"{"action":"view","other":1}"#).is_err());
        assert!(!transfer.allowed(Access::Control));
        assert!(transfer.allowed(Access::Transfer));
        assert!(!Message::Answer {
            prompt: "".into(),
            allow: true
        }
        .allowed(Access::Control));
        assert!(serde_json::from_value::<Message>(
            json!({"action":"stop","stamp":stamp,"other":true})
        )
        .is_err());
        assert!(serde_json::from_value::<Message>(json!({"action":"terminal"})).is_err());
    }
}
