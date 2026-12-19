//! 同じ端末の外部アプリ。新しい接続ごとに本人の照合と実行前の確認を求める。
pub(super) mod wire;
use super::{catalog, transport, Context, Invocation};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::{Emitter, Manager, WebviewWindow};
use tokio::sync::{oneshot, Mutex, Notify};
use tokio::time::{timeout_at, Instant};

pub(crate) const AVAILABLE: bool = cfg!(desktop);
const REFUSED: &str = "EXTERNAL_REVIEW_EXPIRED";
const EVENT: &str = "outside-mcp://request";

pub(super) struct Access {
    pub(super) control: bool,
    code: String,
    shown: AtomicBool,
    paired: AtomicBool,
    paired_event: Notify,
    start_by: Instant,
    close_by: Instant,
}
impl Access {
    fn new(control: bool) -> io::Result<Self> {
        let mut bytes = [0; 4];
        getrandom::fill(&mut bytes).map_err(|_| io::ErrorKind::Other)?;
        let code = format!("{:06}", u32::from_le_bytes(bytes) % 1_000_000);
        let now = Instant::now();
        Ok(Self {
            code,
            control,
            shown: AtomicBool::new(false),
            paired: AtomicBool::new(false),
            paired_event: Notify::new(),
            start_by: now + Duration::from_secs(120),
            close_by: now + Duration::from_secs(1800),
        })
    }
    pub(super) fn check(&self) -> String {
        self.shown.store(true, Ordering::Release);
        json!({"code":self.code,"paired":self.ready(),"mode":if self.control {"supervised"} else {"read"},
            "next":"Only the owner may enter these digits in UNICREW on this PC."}).to_string()
    }
    fn verify(&self, code: &str) -> bool {
        if Instant::now() >= self.start_by
            || !self.shown.load(Ordering::Acquire)
            || self.code != code
            || self.paired.swap(true, Ordering::AcqRel)
        {
            return false;
        }
        self.paired_event.notify_one();
        true
    }
    pub(super) fn ready(&self) -> bool {
        self.paired.load(Ordering::Acquire) && Instant::now() < self.close_by
    }
    async fn expiry(&self) {
        if timeout_at(self.start_by, self.paired_event.notified())
            .await
            .is_ok()
        {
            tokio::time::sleep_until(self.close_by).await;
        }
    }
}

struct Session {
    context: Arc<Context>,
    _lifetime: oneshot::Sender<()>,
    claimed: Option<String>,
    failures: u8,
}
impl Drop for Session {
    fn drop(&mut self) {
        self.context.active.store(false, Ordering::Release);
    }
}
#[derive(Default)]
pub(crate) struct State(Arc<Mutex<Option<Session>>>);

impl State {
    pub(crate) async fn revoke(&self) {
        self.0.lock().await.take();
    }
}

fn event<T: serde::Serialize + Clone>(window: &WebviewWindow, body: T) -> bool {
    window
        .emit_to(
            tauri::EventTarget::webview_window(window.label()),
            EVENT,
            body,
        )
        .is_ok()
}
#[tauri::command]
pub(crate) async fn outside_mcp_start(
    window: WebviewWindow,
    state: tauri::State<'_, State>,
    control: bool,
) -> Result<Value, String> {
    if window.label() != "main" || !AVAILABLE {
        return Err(REFUSED.into());
    }
    let mut slot = state.0.lock().await;
    if !window
        .state::<crate::owned_link::OwnerState>()
        .outside_allowed()
    {
        return Err("ORGANIZATION_OUTSIDE".into());
    }
    let executable = std::env::current_exe().map_err(|_| REFUSED)?;
    let path = executable.to_str().ok_or(REFUSED)?;
    let (endpoint, args) = wire::Endpoint::open().map_err(|_| REFUSED)?;
    let session = transport::random().map_err(|_| REFUSED)?;
    let target = window.clone();
    let context = Arc::new(Context {
        owner: window.label().to_string(),
        session: session.clone(),
        active: Arc::new(AtomicBool::new(true)),
        pending: Mutex::new(None),
        settings: false,
        workspace: false,
        groups: vec![],
        outside: Some(Access::new(control).map_err(|_| REFUSED)?),
        emit: Box::new(move |call: Invocation| event(&target, &call)),
    });
    let (lifetime, stop) = oneshot::channel();
    *slot = Some(Session {
        context: context.clone(),
        _lifetime: lifetime,
        claimed: None,
        failures: 0,
    });
    let storage = state.0.clone();
    tauri::async_runtime::spawn(async move {
        let run = async {
            let socket = endpoint.accept().await?;
            catalog::outside::serve(socket, &context).await
        };
        let Some(access) = context.outside.as_ref() else {
            return;
        };
        tokio::select! {
            biased;
            _=stop=>{},
            _=access.expiry()=>{},
            result=run=>{
                if let Err(e)=result {eprintln!("[unicrew] 端末内の接続が終了しました ({:?})",e.kind());}
            }
        }
        context.active.store(false, Ordering::Release);
        let mut current = storage.lock().await;
        if current
            .as_ref()
            .is_some_and(|item| Arc::ptr_eq(&item.context, &context))
        {
            current.take();
        }
        if !event(
            &window,
            json!({"kind":"closed","session_id":context.session}),
        ) {
            eprintln!("[unicrew] 端末内の接続終了を表示できませんでした");
        }
    });
    Ok(json!({"id":session,"manifest":{"mcpServers":{"unicrew":{"command":path,"args":args}}}}))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Review {
    Stop,
    Confirm {
        code: String,
    },
    Claim {
        request: String,
    },
    Reply {
        request: String,
        ok: bool,
        text: String,
    },
}

#[tauri::command]
pub(crate) async fn outside_mcp_review(
    window: WebviewWindow,
    state: tauri::State<'_, State>,
    id: String,
    review: Review,
) -> Result<(), String> {
    if window.label() != "main" || !AVAILABLE {
        return Err(REFUSED.into());
    }
    if !matches!(review, Review::Stop)
        && !window
            .state::<crate::owned_link::OwnerState>()
            .outside_allowed()
    {
        return Err("ORGANIZATION_OUTSIDE".into());
    }
    apply(&state, id.as_str(), review).await
}
async fn apply(state: &State, id: &str, review: Review) -> Result<(), String> {
    let mut slot = state.0.lock().await;
    let session = slot
        .as_mut()
        .filter(|s| s.context.session == id && s.context.live())
        .ok_or(REFUSED)?;
    let access = session.context.outside.as_ref().ok_or(REFUSED)?;
    match review {
        Review::Stop => {
            slot.take();
        }
        Review::Confirm { code } => {
            if !access.verify(&code) {
                session.failures += 1;
                if session.failures >= 3 {
                    slot.take();
                }
                return Err(REFUSED.into());
            }
        }
        Review::Claim { request } => {
            // 画面を開いた後の切断・時間切れ・二重押しを実行する直前に拒否する。
            if !access.ready()
                || session.claimed.as_ref() == Some(&request)
                || !session
                    .context
                    .pending
                    .lock()
                    .await
                    .as_ref()
                    .is_some_and(|(id, tx, _)| id == &request && !tx.is_closed())
            {
                return Err(REFUSED.into());
            }
            session.claimed = Some(request);
        }
        Review::Reply { request, ok, text } => {
            if !access.ready()
                || (ok && session.claimed.as_ref() != Some(&request))
                || text.len() > 16384
            {
                return Err(REFUSED.into());
            }
            let reply = if ok {
                text
            } else {
                "Not approved or no longer available.".into()
            };
            session
                .context
                .answer("main", &request, ok, reply)
                .await
                .map_err(|_| REFUSED)?;
            session.claimed = None;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::catalog::outside::serve;
    use super::*;
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        sync::mpsc,
        time::timeout,
    };

    fn opened(control: bool) -> (State, Arc<Context>, mpsc::UnboundedReceiver<Invocation>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let context = Arc::new(Context {
            owner: "main".into(),
            session: "selected".into(),
            active: Arc::new(AtomicBool::new(true)),
            pending: Mutex::new(None),
            settings: true,
            workspace: true,
            groups: vec![super::super::ToolGroup::Github],
            outside: Some(Access::new(control).unwrap()),
            emit: Box::new(move |call: Invocation| tx.send(call).is_ok()),
        });
        let (sender, _) = oneshot::channel();
        let state = State(Arc::new(Mutex::new(Some(Session {
            context: context.clone(),
            _lifetime: sender,
            claimed: None,
            failures: 0,
        }))));
        (state, context, rx)
    }
    fn request(id: u64, name: &str, args: Value) -> Value {
        json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":args,
            "_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}})
    }
    type Peer = BufReader<tokio::io::DuplexStream>;
    async fn send(peer: &mut Peer, msg: Value) {
        peer.get_mut()
            .write_all(format!("{msg}\n").as_bytes())
            .await
            .unwrap();
    }
    async fn reply(peer: &mut Peer) -> Value {
        let mut text = String::new();
        peer.read_line(&mut text).await.unwrap();
        serde_json::from_str(&text).unwrap()
    }
    async fn paired(peer: &mut Peer, state: &State) {
        send(peer, request(1, "connection_check", json!({}))).await;
        let result = reply(peer).await;
        let body: Value =
            serde_json::from_str(result["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(body["paired"], false);
        let code = body["code"].as_str().unwrap().to_owned();
        assert!(
            apply(state, "stale", Review::Confirm { code: code.clone() })
                .await
                .is_err()
        );
        apply(state, "selected", Review::Confirm { code })
            .await
            .unwrap();
    }
    #[tokio::test]
    async fn reviewed_only_for_selected_conversation() {
        timeout(Duration::from_secs(4), async {
            for control in [true, false] {
                let (state, ctx, mut events) = opened(control);
                let (socket, client) = tokio::io::duplex(32768);
                let mut peer = BufReader::new(client);
                let client = async {
                    let mut listing = request(1, "", json!({}));
                    listing["method"] = json!("tools/list");
                    send(&mut peer, listing).await;
                    let list = reply(&mut peer).await;
                    let names = list["result"]["tools"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|t| t["name"].as_str().unwrap())
                        .collect::<Vec<_>>();
                    assert_eq!(names.len(), if control { 9 } else { 6 });
                    assert_eq!(names.contains(&"thread_send"), control);
                    assert!(!names.contains(&"tool_search"));
                    send(
                        &mut peer,
                        request(2, "thread_read", json!({"threadId":"current"})),
                    )
                    .await;
                    assert_eq!(reply(&mut peer).await["result"]["isError"], true);
                    paired(&mut peer, &state).await;
                    for name in [
                        "tool_call",
                        "request_secret",
                        "preview_open",
                        "settings_read",
                        "delegate_task",
                        "thread_read",
                    ] {
                        send(&mut peer, request(3, name, json!({"threadId":"other"}))).await;
                        assert_eq!(reply(&mut peer).await["result"]["isError"], true);
                    }
                    assert!(events.try_recv().is_err());
                    let op = if control {
                        "thread_send"
                    } else {
                        "thread_read"
                    };
                    let mut args = json!({"threadId":"current"});
                    if control {
                        args["text"] = json!("hello");
                    }
                    send(&mut peer, request(4, op, args)).await;
                    let ev = events.recv().await.unwrap();
                    assert_eq!(ev.action, op);
                    let request = ev.request_id;
                    assert!(apply(
                        &state,
                        "selected",
                        Review::Reply {
                            request: request.clone(),
                            ok: true,
                            text: "before".into()
                        }
                    )
                    .await
                    .is_err());
                    apply(
                        &state,
                        "selected",
                        Review::Claim {
                            request: request.clone(),
                        },
                    )
                    .await
                    .unwrap();
                    assert!(apply(
                        &state,
                        "selected",
                        Review::Claim {
                            request: request.clone()
                        }
                    )
                    .await
                    .is_err());
                    apply(
                        &state,
                        "selected",
                        Review::Reply {
                            request,
                            ok: true,
                            text: "approved".into(),
                        },
                    )
                    .await
                    .unwrap();
                    assert_eq!(
                        reply(&mut peer).await["result"]["content"][0]["text"],
                        "approved"
                    );
                    send(&mut peer, request_for_read()).await;
                    let event = events.recv().await.unwrap();
                    apply(
                        &state,
                        "selected",
                        Review::Reply {
                            request: event.request_id,
                            ok: false,
                            text: "do not share".into(),
                        },
                    )
                    .await
                    .unwrap();
                    let denied = reply(&mut peer).await;
                    assert_eq!(denied["result"]["isError"], true);
                    assert!(!denied.to_string().contains("do not share"));
                    drop(peer);
                };
                let (result, _) = tokio::join!(serve(socket, &ctx), client);
                result.unwrap();
            }
        })
        .await
        .unwrap();
    }
    fn request_for_read() -> Value {
        request(9, "thread_read", json!({"threadId":"current"}))
    }
    #[tokio::test]
    async fn pairing_requires_local_check_and_stops_after_three_failures() {
        let (state, ctx, _) = opened(true);
        let access = ctx.outside.as_ref().unwrap();
        assert!(apply(
            &state,
            "selected",
            Review::Confirm {
                code: access.code.clone()
            }
        )
        .await
        .is_err());
        access.check();
        for _ in 0..2 {
            assert!(
                apply(&state, "selected", Review::Confirm { code: "bad".into() })
                    .await
                    .is_err()
            );
        }
        assert!(!ctx.live());
        assert!(apply(
            &state,
            "selected",
            Review::Confirm {
                code: access.code.clone()
            }
        )
        .await
        .is_err());
    }
    #[tokio::test]
    async fn disconnected_or_cancelled_request_cannot_be_claimed() {
        timeout(Duration::from_secs(4),async{
            for cancel in [true,false]{
                let (state,ctx,mut events)=opened(false);
                let (socket,client)=tokio::io::duplex(32768);
                let mut peer=BufReader::new(client);
                let caller=async{
                    paired(&mut peer,&state).await;
                    send(&mut peer,request_for_read()).await;
                    let ev=events.recv().await.unwrap();
                    if cancel {
                        send(&mut peer,json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":9}})).await;
                        let mut text=String::new();
                        assert_eq!(peer.read_line(&mut text).await.unwrap(),0);
                    }
                    drop(peer);
                    ev
                };
                let (result,event)=tokio::join!(serve(socket,&ctx),caller);
                result.unwrap();
                assert!(apply(&state,"selected",Review::Claim{request:event.request_id}).await.is_err());
                apply(&state,"selected",Review::Stop).await.unwrap();
                assert!(!ctx.live());
            }
        }).await.unwrap();
    }
}
