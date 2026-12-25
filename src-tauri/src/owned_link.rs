//! 既存のクラウド認証はブラウザに任せ、PCの接続はこの起動中だけ有効にする。
mod broker;
mod cloud;
mod crypto;
mod peer;
mod port;
mod pulse;
mod policy;
mod tail;

pub(crate) use broker::Account;
use broker::OFFLINE;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::{Manager, WebviewWindow};
use tokio::{
    net::TcpListener,
    sync::Mutex,
    time::{sleep, timeout, Instant},
};
use zeroize::Zeroizing;

type LinkResult<T> = Result<T, &'static str>;
const DENIED: &str = "CONNECTION_REFUSED";
// PCで明示的に接続を開始し、UNIHUBで本人と受付状態を確かめる。
pub(crate) const AVAILABLE: bool = cfg!(desktop);
pub(super) fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id.as_bytes()[14] == b'4'
        && matches!(id.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
        && id.bytes().enumerate().all(|(i, ch)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                ch == b'-'
            } else {
                ch.is_ascii_digit() || matches!(ch, b'a'..=b'f')
            }
        })
}

/// 端末接続の段2（remote_relay・開発用の門の内側だけ）の命令も、この接続と同じ形・同じ確かめ（操作の許可で通るもの）だけを窓へ渡す。
/// 表示の読み出し（view）は命令ではないので通さない。この接続の動きは変えない（呼ぶのは remote_relay だけ）。
pub(crate) fn control_request(raw: Value) -> Option<Value> {
    let message: port::Message = serde_json::from_value(raw).ok()?;
    if matches!(message, port::Message::View { .. }) || !message.allowed(Access::Control) {
        return None;
    }
    serde_json::to_value(&message).ok()
}

/// 端末接続の段2（remote_relay・開発用の門の内側だけ）にも、この接続の取り消し・共有の終了と切り替えを届ける（足しただけ。
/// この接続の動きは変えない。門が閉じているときは何もしない）。取り消し（1台・全部）とサインアウト＝段2の端末を全部取り消す
/// （段2の端末は、この接続の許可の番号と結び付いていないので、1台でも全部の側に倒す）。共有の終了・サインアウト（本体の共有も終える）
/// ＝段2の紐付けを外し、紐付けてよい共有も空にする。新しい共有は、要求の時点では何もしない（断られうるので、続いている共有を外さない）。
/// 本体の共有が生きた時点（`activate` の `owner_shared`）で、前の共有の紐付けが外れる。
pub(crate) fn relay_follows(relay: &crate::remote_relay::app::RelayState, request: &Operation) {
    match request {
        Operation::Revoke { .. } | Operation::RevokeAll => relay.owner_revoked(),
        // 紐付けてよい共有を空にしてから端末を取り消す（付き直す隙を作らない・取り消しを書き込みより先に送る）
        Operation::Signout => relay.owner_signed_out(),
        Operation::Stop => relay.owner_stopped(),
        _ => {}
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Access {
    View,
    Control,
    Transfer,
    Guest,
}
impl Access {
    fn label(self) -> &'static str {
        match self {
            Self::View => "view",
            Self::Control => "control",
            Self::Transfer => "transfer",
            Self::Guest => "guest",
        }
    }
}

enum Route {
    Cloud(cloud::Program),
    Tail(tail::Program),
}

struct Live {
    pulse: pulse::Pulse,
    notify: bool,
    port: port::Running,
    child: tokio::process::Child,
    _program: Route,
}
impl Live {
    fn running(&mut self) -> bool {
        self.port.service.active() && matches!(self.child.try_wait(), Ok(None))
    }
    async fn end(mut self) {
        drop(self.port);
        if let Err(e) = self.child.kill().await {
            if !matches!(self.child.try_wait(), Ok(Some(_))) {
                eprintln!("接続を終了できませんでした ({})", e.kind());
            }
        }
    }
}

#[derive(Default)]
struct Local {
    pending_end: Option<&'static str>,
    account: Option<Arc<Account>>,
    peers: peer::Peers,
}
#[derive(Default)]
pub(crate) struct OwnerState {
    policy: policy::Policy,
    local: Mutex<Local>,
    epoch: AtomicU64,
    live: Mutex<Option<Live>>,
}
impl OwnerState {
    pub(crate) fn agent_policy(&self,asks:bool)->Result<(),String>{
        self.policy.conversation(asks)
    }
    /// 自動で進む依頼を始める前。スリープなどで確認が古くなっていたら、いまの組織の制限を聞いてから決める。
    pub(crate) async fn fresh_policy(&self,window:&WebviewWindow,asks:bool)->Result<(),String>{
        if !asks&&self.policy.should_ask()&&!matches!(timeout(Duration::from_secs(8),self.ask_rules(window)).await,Ok(Ok(()))) {
            // 通信できない間は、最後に確かめた制限で手元の作業を続ける。
            self.policy.missed();
        }
        self.policy.conversation(asks)
    }
    async fn ask_rules(&self,window:&WebviewWindow)->LinkResult<()>{
        let local=self.local.lock().await;
        // 待っている間に画面側の照会が済んでいれば、その結果を使う。
        if !self.policy.should_ask(){return Ok(())}
        // 共有中の照会は取り消しの処理と一組なので、見張りに任せる。
        if self.live.lock().await.is_some(){return Err(broker::BUSY)}
        let account=local.account.clone().ok_or(DENIED)?;
        let epoch=self.epoch.load(Ordering::Acquire);
        let reply=account.post(json!({"action":"poll"})).await?;
        if self.epoch.load(Ordering::Acquire)!=epoch||reply["phase"]!="paired"{return Err(broker::BUSY)}
        self.receive_rules(window,&reply["limits"],false).await
    }
    pub(crate) fn outside_allowed(&self)->bool{self.policy.outside()}
    async fn receive_rules(&self,window:&WebviewWindow,raw:&Value,sharing:bool)->LinkResult<()>{
        let result=self.policy.update(raw,sharing);
        if !self.policy.outside() {
            window.state::<crate::local_tools::outside::State>().revoke().await;
        }
        result.map(|_|())
    }
    pub(super) async fn verify_transfer(&self, id: &str, scope: &str) -> LinkResult<()> {
        if !self.policy.allowed(Access::Transfer){return Err(DENIED)}
        self.service().await?.verify_transfer(id, scope).await
    }

    async fn cut(&self) {
        self.epoch.fetch_add(1, Ordering::AcqRel);
        self.end_live().await;
    }
    // 共有停止と、状態の問合せが重なることがある。古い応答で二度目の終了を送らない。
    fn claim_stop(current: &AtomicU64, epoch: u64) -> LinkResult<()> {
        current
            .compare_exchange(epoch, epoch.wrapping_add(1), Ordering::AcqRel, Ordering::Acquire)
            .map(|_| ())
            .map_err(|_| broker::BUSY)
    }
    async fn cut_if_current(&self, epoch: u64) -> LinkResult<()> {
        Self::claim_stop(&self.epoch, epoch)?;
        self.end_live().await;
        Ok(())
    }
    async fn end_live(&self) {
        let live = self.live.lock().await.take();
        if let Some(v) = live {
            v.end().await;
        }
    }
    async fn service(&self) -> LinkResult<Arc<port::Service>> {
        self.live
            .lock()
            .await
            .as_ref()
            .map(|l| l.port.service.clone())
            .ok_or(DENIED)
    }
    async fn activate(
        &self,
        account: Arc<Account>,
        window: WebviewWindow,
        scope: String,
        epoch: u64,
        program: Route,
        notify: bool,
        ask: bool,
    ) -> LinkResult<()> {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
            .await
            .map_err(|_| OFFLINE)?;
        let port = listener.local_addr().map_err(|_| OFFLINE)?.port();
        let (prepare, private) = match &program {
            Route::Cloud(_) => (json!({"action":"prepare","port":port,"ask":ask}), None),
            Route::Tail(p) => (json!({"action":"preparePrivate","address":p.host,"ask":ask}), Some(p.host.clone())),
        };
        let mut response = account.post(prepare).await?;
        let generation = response["generation"]
            .as_str()
            .filter(|v| valid_id(v))
            .ok_or(DENIED)?
            .to_owned();
        if self.epoch.load(Ordering::Acquire) != epoch {
            return Err(DENIED);
        }
        // 段2へ知らせる共有の番号（本体の共有が生きた直後に渡す）
        let relay_scope = scope.clone();
        let serving = port::Service::start(
            account.clone(), window.clone(), generation.clone(), scope, listener, private,
        )?;
        let mut child = match &program {
            Route::Cloud(p) => match response["token"].take() {
                Value::String(token) => p.start(&Zeroizing::new(token))?,
                _ => return Err(DENIED),
            },
            Route::Tail(p) => p.start(port).await?,
        };
        let client = broker::http()?;
        let until = Instant::now() + Duration::from_secs(32);
        loop {
            if Instant::now() >= until || !matches!(child.try_wait(), Ok(None)) {
                return Err(match &program {
                    Route::Cloud(_) => "CONNECTION_ROUTE",
                    Route::Tail(_) => "CONNECTION_TAIL_ROUTE",
                });
            }
            if self.epoch.load(Ordering::Acquire) != epoch {
                return Err(DENIED);
            }
            if serving.service.connected(&client).await {
                break;
            }
            sleep(Duration::from_millis(1300)).await;
        }
        account
            .post(json!({"action":"online","generation":generation}))
            .await?;
        let mut live = self.live.lock().await;
        if self.epoch.load(Ordering::Acquire) != epoch || live.is_some() {
            return Err(DENIED);
        }
        *live = Some(Live {
            pulse: pulse::Pulse::now(),
            notify,
            port: serving,
            child,
            _program: program,
        });
        // 段2が紐付けてよいのは、この共有の会話だけ（本体の鍵を持ったまま渡す＝止める側の後始末より前に入る）。門が閉じていれば何もしない
        window.state::<crate::remote_relay::app::RelayState>().owner_shared(&relay_scope);
        drop(live);
        pulse::watch(window, epoch);
        Ok(())
    }
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum HookStep { Bind, Off, Take }

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Operation {
    Info,
    TailInfo,
    Install,
    Begin {
        label: String,
    },
    Poll,
    Signal { id: String, binding: String, step: HookStep },
    Accept {
        code: String,
    },
    Share {
        tail: Option<String>,
        ask: bool,
        scope: String,
        notify: bool,
    },
    Alert {
        alert: String,
    },
    Stop,
    Signout,
    Allow {
        id: String,
        code: String,
        access: Access,
        client: String,
    },
    Revoke {
        id: String,
    },
    RevokeAll,
    Peers,
    CheckTopic { id: String, scope: String },
    PreviewPage { id: String, scope: String, origin: String },
    CheckPage { id: String, scope: String },
    GuestOpen,
    GuestCancel,
    CheckGuest { id: String, scope: String },
    Invite {
        target: String,
    },
    Peer {
        id: String,
        request: port::Message,
    },
}

#[tauri::command]
pub(crate) async fn owner_link(
    window: WebviewWindow,
    state: tauri::State<'_, OwnerState>,
    request: Operation,
) -> LinkResult<Value> {
    if window.label() != "main" {
        return Err(DENIED);
    }
    let root = window
        .app_handle()
        .path()
        .app_local_data_dir()
        .map_err(|_| DENIED)?;
    if matches!(request, Operation::Info) {
        let installed = cloud::installed(&root);
        return Ok(
            json!({"available":AVAILABLE,"installed":installed.as_ref().is_ok_and(|v|*v),"supported":installed.is_ok(),
            "signed":state.local.lock().await.account.is_some()}),
        );
    }
    if !AVAILABLE {
        return Err(DENIED);
    }
    if let Operation::CheckGuest { id, scope } = &request {
        if !valid_id(id) || !valid_id(scope) || !state.policy.allowed(Access::Guest) || !state.policy.outside() {
            return Err(DENIED);
        }
        state.service().await?.verify_grant(id, scope, Access::Guest).await?;
        return Ok(json!(true));
    }
    if let Operation::PreviewPage { id, scope, origin } = &request {
        let html = crate::preview_services::page::read(&state, id, scope, origin).await?;
        return Ok(Value::String(html));
    }
    if let Operation::CheckPage { id, scope } = &request {
        if !valid_id(id) || !valid_id(scope) || !state.policy.outside() {return Err(DENIED)}
        state.verify_transfer(id,scope).await?;
        return Ok(json!(true));
    }
    if let Operation::CheckTopic { id, scope } = &request {
        if !valid_id(id) || !valid_id(scope) {return Err(DENIED)}
        state.verify_transfer(id,scope).await?;
        return Ok(json!(true));
    }
    if matches!(request, Operation::Install) {
        cloud::install(&root).await?;
        return Ok(json!(true));
    }
    // 取り消しはネットワークや操作の返事を待たず、まず手元で止める。
    let closing = matches!(request, Operation::Stop | Operation::Signout);
    if closing {
        state.cut().await;
    }
    if let Operation::Revoke { id } = &request {
        if !valid_id(id) {
            return Err(DENIED);
        }
    }
    // 段2にも、まず手元で届ける（ネットワークの返事を待たない）
    relay_follows(&window.state::<crate::remote_relay::app::RelayState>(), &request);
    if let Operation::Revoke { id } = &request {
        if let Ok(service) = state.service().await {
            service.revoke(Some(id)).await;
        }
    }
    if matches!(request, Operation::RevokeAll) {
        if let Ok(service) = state.service().await {
            service.revoke(None).await;
        }
    }
    let epoch = state.epoch.load(Ordering::Acquire);
    let mut local = if closing || matches!(request, Operation::Revoke { .. } | Operation::RevokeAll)
    {
        state.local.lock().await
    } else {
        state.local.try_lock().map_err(|_| broker::BUSY)?
    };
    if let Operation::Begin { label } = &request {
        if local.account.is_some() {
            return Err(DENIED);
        }
        let (new, reply) = Account::begin(label).await?;
        local.pending_end = None;
        local.account = Some(Arc::new(new));
        return Ok(reply);
    }
    if matches!(request, Operation::Poll) {
        if let Some(reason) = local.pending_end.take() {
            return Err(reason);
        }
    } else if closing || matches!(request, Operation::Share { .. }) {
        local.pending_end = None;
    }
    let Some(account) = local.account.clone() else {
        return if closing {
            Ok(json!(true))
        } else {
            Err(DENIED)
        };
    };
    match request {
        Operation::Info | Operation::Begin { .. } | Operation::Install | Operation::CheckTopic { .. } | Operation::CheckPage { .. } | Operation::PreviewPage { .. } | Operation::CheckGuest { .. } => return Err(DENIED),
        Operation::Accept { code } => {
            let reply=account.post(json!({"action":"accept","code":code})).await?;
            state.receive_rules(&window,&reply["limits"],false).await?;
        }
        Operation::Poll => return state.poll(&window, &mut local, &account, epoch).await,
        Operation::Signal { id, binding, step } => {
            if !valid_id(&id) || !valid_id(&binding)
                || (step != HookStep::Off && (!state.policy.allowed(Access::Control) || !state.policy.outside()))
            {
                return Err(DENIED);
            }
            // 予定や会話は端末に置き、合図と割当を見分ける番号だけ渡す。
            let name = match step {
                HookStep::Bind => "hookBind",
                HookStep::Take => "hookTake",
                HookStep::Off => "hookOff",
            };
            let reply = account.post(json!({"action":name,"id":id,"binding":binding})).await?;
            return Ok(json!(step != HookStep::Take || reply["ready"] == true));
        }
        Operation::Alert { alert } => {
            if !valid_id(&alert)
                || !state
                    .live
                    .lock()
                    .await
                    .as_mut()
                    .is_some_and(|l| l.notify && l.running())
            {
                return Err(DENIED);
            }
            account
                .post(json!({"action":"alert","alert":alert}))
                .await?;
        }
        Operation::TailInfo => {
            if !state.policy.allowed(Access::View) || !state.policy.outside() || state.live.lock().await.is_some() {
                return Err(DENIED);
            }
            return Ok(Value::String(tail::Program::inspect().await?.host));
        }
        Operation::Share { scope, notify, ask, tail } => {
            if !state.policy.allowed(Access::View)||state.agent_policy(ask).is_err(){return Err(DENIED)}
            if !valid_id(&scope) || state.live.lock().await.is_some() {
                return Err(DENIED);
            }
            let program = if let Some(address) = tail {
                if !state.policy.outside() {return Err(DENIED)}
                let p = tail::Program::inspect().await?;
                if p.host != address { return Err(DENIED); }
                Route::Tail(p)
            } else {
                Route::Cloud(cloud::prepare(&root).await?)
            };
            if state.epoch.load(Ordering::Acquire) != epoch {return Err(DENIED)}
            if let Err(error) = state
                .activate(account.clone(), window, scope, epoch, program, notify, ask)
                .await
            {
                // 既に明示的な停止が始まっていたら、その要求に後始末を任せる。
                if state.cut_if_current(epoch).await.is_err(){return Err(error)}
                if account.post(json!({"action":"stop"})).await.is_err() {
                    eprintln!("手元の共有を終了しました。外の接続の終了を確認できませんでした");
                    if error != "CONNECTION_DISABLED" {
                        return Err("CONNECTION_CLEANUP");
                    }
                }
                return Err(error);
            }
        }
        Operation::GuestOpen => {
            if !state.policy.allowed(Access::Guest) || !state.policy.outside() {
                return Err(DENIED);
            }
            if state.service().await?.private() { return Err(DENIED); }
            let invite = account.post(json!({"action":"guestOpen"})).await?;
            return Ok(json!({"code":invite["code"],"expires":invite["expires"]}));
        }
        Operation::GuestCancel => {
            account.post(json!({"action":"guestCancel"})).await?;
        }
        Operation::Allow {
            id,
            code,
            access,
            client,
        } => {
            let service = state.service().await?;
            if !state.policy.allowed(access) || (access == Access::Guest && (!state.policy.outside() || service.private()))
                || !valid_id(&id) || !broker::valid_public(&client) {
                return Err(DENIED);
            }
            let (start, key) = crypto::Handshake::new()?;
            let channel = start.finish(&client, &id, service.generation(), access)?;
            service.add(id.clone(), access, channel).await?;
            if let Err(e)=account.post(json!({"action":"allow","id":id,"code":code,"access":access,"client":client,"key":key})).await {
                service.revoke(Some(&id)).await;
                return Err(e);
            }
        }
        Operation::Revoke { id } => {
            local.peers.remove(Some(&id));
            if let Ok(service) = state.service().await {
                service.revoke(Some(&id)).await;
            }
            account.post(json!({"action":"revoke","id":id})).await?;
        }
        Operation::RevokeAll => {
            local.peers.remove(None);
            if let Ok(service) = state.service().await {
                service.revoke(None).await;
            }
            account.post(json!({"action":"revokeAll"})).await?;
        }
        Operation::Stop => {
            account.post(json!({"action":"stop"})).await?;
        }
        Operation::Signout => {
            local.peers.remove(None);
            local.account = None;
            window.state::<crate::remote_relay::app::RelayState>().pause_managed();
            state.policy.clear();
            account.post(json!({"action":"signout"})).await?;
        }
        Operation::Peers | Operation::Invite {..} | Operation::Peer {..}
            if !state.policy.allowed(Access::Transfer)=>return Err(DENIED),
        Operation::Peers => return local.peers.list(&account).await,
        Operation::Invite { target } => return local.peers.invite(&account, &target).await,
        Operation::Peer { id, request } => {
            if matches!(&request, port::Message::Page {}) && !state.policy.outside() {return Err(DENIED)}
            return local.peers.send(&account, &id, request).await;
        }
    }
    Ok(json!(true))
}

#[tauri::command]
pub(crate) async fn owner_link_reply(
    window: WebviewWindow,
    state: tauri::State<'_, OwnerState>,
    ticket: String,
    scope: String,
    reply: Value,
) -> LinkResult<()> {
    if window.label() != "main" || !AVAILABLE || ticket.len() != 43 || !valid_id(&scope) {
        return Err(DENIED);
    }
    state.service().await?.answer(&ticket, &scope, reply).await
}

// アプリ終了・期限切れの後始末は、本人が全端末の許可を取り消す signout と分ける。
fn session_end() -> Value {
    json!({"action":"endSession"})
}

pub(crate) fn cleanup_after_denial(
    error: &str,
    relay: &crate::remote_relay::app::RelayState,
) -> Option<Value> {
    if error != DENIED {
        return None;
    }
    relay.account_expired();
    Some(session_end())
}

// 終了の時点で待受けと子プロセスを閉じる。通信が戻らなくてもアプリ終了を妨げない。
pub(crate) fn exit(app: &tauri::AppHandle) {
    let state = app.state::<OwnerState>();
    state.epoch.fetch_add(1, Ordering::AcqRel);
    if let Ok(mut live) = state.live.try_lock() {
        live.take();
    }
    if let Ok(mut local) = state.local.try_lock() {
        if let Some(account) = local.account.take() {
            let _ = std::thread::spawn(move || {
                if let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    let done = runtime.block_on(async {
                        tokio::time::timeout(
                            Duration::from_millis(1200),
                            account.post(session_end()),
                        )
                        .await
                    });
                    if !matches!(done, Ok(Ok(_))) {
                        eprintln!("終了時に本人接続の解除を確認できませんでした");
                    }
                }
            })
            .join();
        }
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn late_poll_cannot_end_the_same_share_twice() {
        let current = AtomicU64::new(0);
        let before = current.fetch_add(1, Ordering::AcqRel);
        assert_eq!(OwnerState::claim_stop(&current, before), Err(broker::BUSY));
        let next = current.load(Ordering::Acquire);
        assert!(OwnerState::claim_stop(&current, next).is_ok());
        assert_eq!(OwnerState::claim_stop(&current, next), Err(broker::BUSY));
        assert_eq!(current.load(Ordering::Acquire), next + 1);
    }

    #[test]
    fn only_expected_messages_and_hosts() {
        assert!(valid_id("c314c185-716d-4286-bc4f-b6d93b5150f7"));
        assert!(!valid_id("abcd"));
        assert!(broker::domain("host.example").is_err());
        assert!(serde_json::from_value::<Operation>(
            json!({"action":"share","scope":"x","port":5555})
        )
        .is_err());
        assert!(serde_json::from_value::<Operation>(json!({"action":"shell"})).is_err());
    }
}
