//! 本人の確認が済んだ PC だけ、既存の UNIHUB の HTTPS 接続から管理の返事を受ける。
//! 画面には区分と停止理由だけを返す。接続先・札・鍵を画面から受け取らない。
use super::*;
use crate::owned_link::Account;
use crate::remote_relay::{
    clock::{Clock, SystemClock},
    dest::{self, SecureDest},
    noise::PcKeys,
    switch::{self, Answer, Switch},
    ticket::{self, Trust},
    ws::SecureRelay,
};
use zeroize::Zeroizing;

#[derive(Default)]
pub(super) struct Slot {
    #[cfg(test)]
    loopback: Option<u16>,
    pub(super) control: bool,
    notify: bool,
    pub(super) quiet_ticks: u8,
    pub(super) notice: Option<Notice>,
    closing: Option<tokio::sync::watch::Receiver<()>>,
    realm: Option<PcId>,
    pub(super) active: Option<Arc<Live>>,
    pub(super) scope: Option<ConvId>,
    pub(super) revision: u64,
    pub(super) issue: Option<&'static str>,
    pub(super) plan: Option<gate::DevPlan>,
    session: Option<String>,
    route: Option<(SecureDest, String)>,
    pending: bool,
    // この PC の全登録に共通。再起動直後や OFF 中も、線の開始や本人の取得を待たずに取り消せる。
    authority_file: Option<PathBuf>,
    blocked: bool,
}

impl Slot {
    pub(super) fn revoke_saved(&mut self) {
        if let Some(path) = self.authority_file.as_deref() {
            let result = authority(path).and_then(|n| {
                let next = n.checked_add(1).ok_or("storage")?;
                std::fs::create_dir_all(path.parent().ok_or("storage")?).map_err(|_| "storage")?;
                std::fs::write(path, next.to_string()).map_err(|_| "storage")
            });
            self.blocked = result.is_err();
            if self.blocked {
                eprintln!("端末の取り消しを保存できなかったため、この PC の中継を停止しました");
            }
        }
        self.stop();
        self.pending = false;
    }

    pub(super) fn forget(&mut self) {
        self.reset();
        self.scope = None;
    }

    pub(super) fn problem(&self) -> Option<&'static str> {
        use std::sync::atomic::Ordering::Acquire;
        if self.blocked {
            return Some("storage");
        }
        if self.scope.is_none() {
            return None;
        }
        if self.session.is_none() {
            return Some("signin");
        }
        let status = self.active.as_ref().map(|active| &active.line.status);
        shown_issue(
            self.issue,
            status.is_some_and(|s| s.tls_failed.load(Acquire)),
            status.is_some_and(|s| s.connect_failed.load(Acquire)),
        )
    }

    pub(super) fn stop(&mut self) {
        if let Some(l) = self.active.take() {
            l.bindings.set(&[]);
            let _ = l.line.send(Ctl::Stop);
        }
        self.route = None;
        self.revision = self.revision.wrapping_add(1);
    }

    pub(super) fn reset(&mut self) {
        self.stop();
        self.session = None;
        self.realm = None;
        self.pending = false;
        self.issue = None;
        self.plan = None;
    }

    fn begin(&mut self, host: &str) -> Option<u64> {
        if self.scope.is_none() || self.blocked {
            return None;
        }
        if self.session.as_deref() != Some(host) {
            self.reset();
            self.session = Some(host.to_owned());
        }
        if self.pending {
            return None;
        }
        self.pending = true;
        Some(self.revision)
    }

    fn accepts(&self, revision: u64) -> bool {
        self.scope.is_some() && self.pending && self.revision == revision
    }
}

/// 画面に出す理由を1つ選ぶ。受付が止まっている間は線も開けない。
/// 自分の回線の故障に見えないよう、UNIHUB から届いた「受付の停止」を先に伝える。
fn shown_issue(issue: Option<&'static str>, tls: bool, connect: bool) -> Option<&'static str> {
    if issue == Some("disabled") {
        issue
    } else if tls {
        Some("tls")
    } else if connect {
        Some("connect")
    } else {
        issue
    }
}

fn authority(path: &std::path::Path) -> Result<u64, &'static str> {
    match std::fs::read_to_string(path) {
        Ok(n) => n.parse().map_err(|_| "storage"),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(_) => Err("storage"),
    }
}

// 確認した PC と公開鍵だけを使い、通信の終了を待たずに手元の線を外す。
pub(crate) struct Notice {
    account: Arc<Account>,
    public: String,
    completed: Option<tokio::sync::watch::Sender<()>>,
}
impl Notice {
    pub(crate) async fn send(self) {
        let result = self.account.post(pc_request(&self.public, None)).await;
        if result.is_err() {
            eprintln!("共有の終了を UNIHUB に伝えられませんでした");
        }
    }
}
fn pc_request(public: &str, scope: Option<&str>) -> Value {
    json!({"action":"relayPc","publicKey":public,"scope":scope})
}

impl RelayState {
    pub(super) fn restore_managed(&self, dir: Option<PathBuf>) {
        self.slot.send_modify(|s| {
            s.authority_file = dir.map(|d| d.join("remote-relay").join("owner.generation"));
        });
    }

    pub(super) fn available(&self) -> bool {
        self.live.get().is_none() && !dest::RELAY_HOSTS.is_empty()
    }

    pub(crate) fn set_notifications(&self, enabled: bool) -> Result<(), &'static str> {
        let mut result = Err(DENIED);
        self.slot.send_modify(|s| {
            if s.scope.is_some() {
                s.notify = enabled;
                result = Ok(())
            }
        });
        result
    }
    pub(crate) fn alerts(&self) -> bool {
        let s = self.slot.borrow();
        s.scope.is_some() && s.notify && (s.active.is_some() || self.live.get().is_some())
    }
    #[cfg(test)]
    pub(crate) fn consent_pending(&self) -> bool {
        self.current().is_some_and(|l| {
            l.line
                .status
                .enrollments
                .load(std::sync::atomic::Ordering::Acquire)
                > 0
        })
    }
    pub(crate) fn off_by_policy(&self) -> bool {
        self.current().is_some_and(|l| {
            l.line
                .status
                .org_remote_off
                .load(std::sync::atomic::Ordering::Acquire)
        })
    }
    pub(crate) fn sharing(&self) -> bool {
        self.slot.borrow().scope.is_some()
    }

    pub(crate) fn sharing_scope(&self, id: &str) -> bool {
        self.slot.borrow().scope.as_ref().is_some_and(|v| v.as_str() == id)
    }

    pub(crate) fn end_share(&self) -> Option<Notice> {
        let mut notice = None;
        self.slot.send_modify(|s| {
            if s.scope.take().is_none() {
                return;
            }
            if let Some(dev) = self.live.get() {
                dev.bindings.set(&[]);
            }
            notice = s.notice.take();
            if let Some(n) = &mut notice {
                // 前の停止が新しい共有を消さないよう、次の開始だけを送信完了まで待たせる。
                let (tx, rx) = tokio::sync::watch::channel(());
                n.completed = Some(tx);
                s.closing = Some(rx);
            }
            s.stop();
            s.pending = false;
            s.issue = None;
            s.quiet_ticks = 0;
        });
        notice
    }

    pub(crate) fn restrict_control(&self, control: bool) {
        self.slot.send_modify(|s| {
            if !control && s.control {
                if let Some(l) = self.live.get().or(s.active.as_ref()) {
                    l.bindings.view_only();
                }
            }
            s.control = control;
        });
    }

    pub(crate) fn missed_window(&self) -> bool {
        let mut lost = false;
        self.slot.send_modify(|s| {
            s.quiet_ticks = s.quiet_ticks.saturating_add(1);
            lost = s.quiet_ticks > 12;
        });
        lost
    }
    pub(crate) fn pause_managed(&self) {
        self.owner_stopped();
        self.slot.send_modify(Slot::reset);
    }

    pub(crate) fn account_expired(&self) {
        self.owner_stopped();
        self.slot.send_modify(Slot::forget);
    }

    pub(crate) async fn renew(
        &self,
        app: &AppHandle,
        account: &Arc<Account>,
    ) -> Result<(), &'static str> {
        if self.live.get().is_some() {
            return Ok(());
        }
        let mut start = None;
        self.slot.send_modify(|s| start = s.begin(account.id()));
        let revision = start.ok_or("closed")?;
        let answer = async {
            let ready = ask(account, &self.slot, revision, |store| {
                keystore::load_or_create(&OsStore::new(&store)).map_err(|_| "storage")
            })
            .await?;
            prepare(
                ready,
                &self.slot,
                app.path().app_data_dir().ok(),
                revision,
                dest::system_tls_config,
            )
            .await
        }
        .await;
        let mut result = Err("closed");
        self.slot.send_modify(|s| {
            if !s.accepts(revision) {
                return;
            }
            s.pending = false;
            result = answer.and_then(|(ready, start)| {
                install(s, Arc::new(TauriPort { app: app.clone() }), ready, start)
            });
            // 1回の不達で有効な札を捨てない。期限と再接続は線の側でも管理する。
            s.issue = result.err();
        });
        result
    }
}

struct Ready {
    pc: PcId,
    keys: PcKeys,
    source: KeySource,
    route: (SecureDest, String),
    trust: Trust,
    ticket: Zeroizing<String>,
    plan: Option<gate::DevPlan>,
}

fn failure(code: &'static str) -> &'static str {
    match code {
        "CONNECTION_OFFLINE" => "offline",
        "CONNECTION_LIMIT" => "limit",
        // 受付を止めている（使用量の上限・点検・古い版）。この PC の登録が外れたのとは別の事情
        "CONNECTION_DISABLED" => "disabled",
        _ => "closed",
    }
}

fn check_time(reply: &Value, now: u64) -> Result<(), &'static str> {
    match reply["serverTime"].as_u64() {
        None => Err("offline"),
        Some(t) if now.abs_diff(t) >= 60_000 => Err("clock"),
        Some(_) => Ok(()),
    }
}

async fn ask(
    account: &Arc<Account>,
    slot: &tokio::sync::watch::Sender<Slot>,
    revision: u64,
    load: impl FnOnce(PcId) -> Result<(PcKeys, KeySource), &'static str> + Send + 'static,
) -> Result<Ready, &'static str> {
    let clock = SystemClock::new();
    // 保管先は本人ごと。ブラウザのログインや PC の接続番号が変わっても、同じ端末の鍵を使う。
    let cached = slot.borrow().realm.clone();
    let store = if let Some(id) = cached {
        id
    } else {
        let profile = account
            .post(json!({"action":"relayProfile"}))
            .await
            .map_err(failure)?;
        if profile["open"] != true {
            return Err("disabled");
        }
        check_time(&profile, clock.unix_ms())?;
        let realm = profile["realm"]
            .as_str()
            .filter(|v| ticket_ok(v))
            .ok_or("closed")?;
        let id = PcId::parse(&format!("hub-{realm}")).ok_or("closed")?;
        slot.send_modify(|s| {
            if s.accepts(revision) {
                s.realm = Some(id.clone())
            }
        });
        id
    };
    if !slot.borrow().accepts(revision) {
        return Err("closed");
    }
    let (keys, source) = tokio::task::spawn_blocking(move || load(store))
        .await
        .map_err(|_| "storage")?
        .map_err(|_| "storage")?;
    if source == KeySource::Temporary {
        return Err("storage");
    }
    let fingerprint = device_id_for(keys.public()).ok_or("storage")?;
    let pc = PcId::parse(fingerprint.as_str()).ok_or("storage")?;
    if !slot.borrow().accepts(revision) {
        return Err("closed");
    }
    // 共有時に発行した一時番号だけを本人の UNIHUB へ渡す。会話の中身や保存先は送らない。
    let reply = announce(account, slot, revision, keys.public()).await?;
    validate(reply, pc, keys, source, clock.unix_ms(), |answer| {
        switch::shipped(true, true, Some(answer), false)
    })
}

async fn announce(
    account: &Arc<Account>,
    slot: &tokio::sync::watch::Sender<Slot>,
    revision: u64,
    public: &[u8; 32],
) -> Result<Value, &'static str> {
    let pending = slot.borrow().closing.clone();
    if let Some(mut previous) = pending {
        let _ = previous.changed().await;
    }
    let public = URL_SAFE_NO_PAD.encode(public);
    let mut scope = None;
    slot.send_modify(|s| {
        if !s.accepts(revision) {
            return;
        }
        scope = s.scope.clone();
        s.notice = Some(Notice {
            account: account.clone(),
            public: public.clone(),
            completed: None,
        });
    });
    let scope = scope.ok_or("closed")?;
    account
        .post(pc_request(&public, Some(scope.as_str())))
        .await
        .map_err(failure)
}

fn validate(
    mut reply: Value,
    pc: PcId,
    keys: PcKeys,
    source: KeySource,
    now: u64,
    decide: impl FnOnce(&Answer) -> Switch,
) -> Result<Ready, &'static str> {
    let ticket = match reply["ticket"].take() {
        Value::String(v) => Zeroizing::new(v),
        _ => Zeroizing::new(String::new()),
    };
    let answer = Answer {
        open: reply["open"] == true,
        relay: reply["relay"].as_str(),
        has_ticket: !ticket.is_empty() && ticket.len() <= ticket::MAX_TOKEN,
    };
    let Switch::On(to) = decide(&answer) else {
        return Err("closed");
    };
    check_time(&reply, now)?;
    let id = reply["relayId"]
        .as_str()
        .filter(|s| PcId::parse(s).is_some())
        .ok_or("closed")?;
    let trust = Trust::from_jwks(&reply["jwks"]);
    let claims = ticket::verify_ticket(&trust, &ticket, now, id, 0).map_err(|_| "closed")?;
    if claims.pc != pc.as_str()
        || claims.role.as_deref() != Some("pc")
        || claims.device != "-"
        || claims.gen != 0
    {
        return Err("closed");
    }
    let plan = gate::dev_plan(&reply["plan"].to_string());
    Ok(Ready {
        pc,
        keys,
        source,
        route: (to, id.to_owned()),
        trust,
        ticket,
        plan,
    })
}

type Start = (PathBuf, Arc<tokio_rustls::rustls::ClientConfig>);

async fn prepare(
    ready: Ready,
    slot: &tokio::sync::watch::Sender<Slot>,
    dir: Option<PathBuf>,
    revision: u64,
    tls: impl FnOnce() -> Option<Arc<tokio_rustls::rustls::ClientConfig>> + Send + 'static,
) -> Result<(Ready, Option<Start>), &'static str> {
    {
        let s = slot.borrow();
        if !s.accepts(revision) {
            return Err("closed");
        }
        if s.active.as_ref().is_some_and(|l| l.pc == ready.pc)
            && s.route.as_ref() == Some(&ready.route)
        {
            return Ok((ready, None));
        }
    }
    let path = state_path(None, dir, &ready.pc).ok_or("storage")?;
    let start = tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(path.parent().ok_or("storage")?).map_err(|_| "storage")?;
        Ok::<Start, &'static str>((path, tls().ok_or("tls")?))
    })
    .await
    .map_err(|_| "tls")??;
    Ok((ready, Some(start)))
}

fn managed_line(ticket: Zeroizing<String>) -> LineConfig {
    let mut cfg = LineConfig::new(
        std::net::SocketAddrV4::new(std::net::Ipv4Addr::LOCALHOST, 0),
        ticket,
    );
    // 無料の 3 台は本人の部屋で数える PC。ここで数えるのは 1 台の PC に許した端末。
    let limit = crate::remote_relay::pc::MAX_SAVED_DEVICES;
    cfg.relay.seats.free_seats = limit;
    cfg.relay.seats.runner_seats = Some(limit);
    cfg
}

fn install(
    s: &mut Slot,
    port: Arc<dyn WindowPort>,
    ready: Ready,
    start: Option<Start>,
) -> Result<(), &'static str> {
    let Ready {
        pc,
        keys,
        source,
        route,
        trust,
        ticket,
        plan,
    } = ready;
    if let Some(l) = s
        .active
        .as_ref()
        .filter(|l| l.pc == pc && s.route.as_ref() == Some(&route))
    {
        if !l.line.send(Ctl::Trust(trust)) || !l.line.send(Ctl::PcTicket(ticket)) {
            return Err("offline");
        }
    } else {
        s.stop();
        let (path, tls) = start.ok_or("closed")?;
        let mut cfg = managed_line(ticket);
        cfg.secure = Some(SecureRelay::new(route.0.clone(), tls));
        #[cfg(test)]
        if let Some(port) = s.loopback {
            cfg.secure = None;
            cfg.addr.set_port(port);
        }
        cfg.relay_id = Some(route.1.clone());
        cfg.authority = Some(authority(s.authority_file.as_deref().ok_or("storage")?)?);
        cfg.state_path = Some(path);
        cfg.trust = trust;
        let bindings = Arc::new(Bindings::default());
        let sink = WindowSink::new(bindings.clone(), port);
        let line = line::start(cfg, pc.clone(), keys, vec![], sink).map_err(|_| "offline")?;
        s.active = Some(Arc::new(Live {
            line,
            bindings,
            pc,
            info: None,
            key: source,
            plan: None,
        }));
        s.route = Some(route);
    }
    s.plan = plan;
    s.issue = None;
    Ok(())
}

#[cfg(test)]
impl RelayState {
    pub(crate) async fn local_test_line(
        &self,
        dir: PathBuf,
        account: &Arc<Account>,
        keys: PcKeys,
        port: u16,
        window: Arc<dyn WindowPort>,
    ) -> (
        Arc<line::LineStatus>,
        tokio::sync::mpsc::UnboundedSender<Ctl>,
    ) {
        self.restore_managed(Some(dir.clone()));
        let mut revision = None;
        self.slot.send_modify(|s| {
            s.loopback = Some(port);
            revision = s.begin(account.id());
        });
        let revision = revision.unwrap();
        let ready = ask(account, &self.slot, revision, move |_| {
            Ok((keys, KeySource::Kept))
        })
        .await
        .unwrap();
        let (ready, start) = prepare(ready, &self.slot, Some(dir), revision, || {
            let root = tokio_rustls::rustls::RootCertStore::empty();
            Some(Arc::new(
                tokio_rustls::rustls::ClientConfig::builder_with_provider(Arc::new(
                    tokio_rustls::rustls::crypto::aws_lc_rs::default_provider(),
                ))
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_root_certificates(root)
                .with_no_client_auth(),
            ))
        })
        .await
        .unwrap();
        self.slot.send_modify(|s| {
            s.pending = false;
            install(s, window, ready, start).unwrap()
        });
        let live = self.current().unwrap();
        (live.line.status.clone(), live.line.sender())
    }
}

#[cfg(test)]
mod tests {
    use super::switch::Local;
    use super::*;

    struct TestPort;
    impl WindowPort for TestPort {
        fn request(&self, _: Value) -> Result<(), ()> {
            Ok(())
        }
    }

    #[test]
    fn closed_intake_is_told_before_a_line_that_cannot_open() {
        // 止まっている間にスリープ・回線切れ・札の期限で線が切れると、線を開けない印も同時に立つ。
        assert_eq!(shown_issue(Some("disabled"), false, true), Some("disabled"));
        assert_eq!(shown_issue(Some("disabled"), true, true), Some("disabled"));
        // 受付が開いていて線だけ開けないときは、今までどおり線の理由。
        assert_eq!(shown_issue(None, false, true), Some("connect"));
        assert_eq!(shown_issue(Some("offline"), false, true), Some("connect"));
        assert_eq!(shown_issue(None, true, true), Some("tls"));
        assert_eq!(shown_issue(Some("limit"), false, false), Some("limit"));
        assert_eq!(shown_issue(None, false, false), None);
    }

    #[test]
    fn fourth_device_is_not_a_fourth_pc() {
        let cfg = managed_line(Zeroizing::new("test".into()));
        let mut pc = crate::remote_relay::pc::RemotePc::new(
            PcId::parse("pc-1").unwrap(),
            PcKeys::generate().unwrap(),
            cfg.relay,
            SystemClock::new(),
            WindowSink::new(Arc::new(Bindings::default()), Arc::new(TestPort)),
        );
        for n in 1..=4 {
            let key = [n; 32];
            assert!(pc.owner_enroll(n.into(), key, DeviceAccess::View));
            assert!(pc.approve_enroll(&key).is_ok());
        }
        assert_eq!(pc.registered_devices().len(), 4);
    }

    #[tokio::test]
    async fn after_off_explicit_revoke_and_signout_clear_the_next_registration_but_expiry_does_not()
    {
        use crate::owned_link::{relay_follows, Operation};
        use crate::remote_relay::{
            pc::OwnerState,
            ws::tests::{fake_tls_server, read_client_frame},
        };
        for (restart, op, expected) in [
            (false, Some(Operation::RevokeAll), 0),
            (false, Some(Operation::Signout), 0),
            (false, None, 1),
            (true, Some(Operation::RevokeAll), 0),
            (true, Some(Operation::Signout), 0),
            (true, None, 1),
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let dir = Some(tmp.path().to_owned());
            let mut state = RelayState::default();
            state.restore_managed(dir.clone());
            assert!(state.slot.borrow().problem().is_none());
            let pc = PcId::parse("pc-1").unwrap();
            let path = state_path(None, dir.clone(), &pc).unwrap();
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            let saved = OwnerState {
                owner_seq: 7,
                gen: 3,
                limits: Default::default(),
                devices: vec![([2; 32], DeviceAccess::View)],
                enrolls: vec![([3; 32], DeviceAccess::View)],
            };
            line::save_at(&path, &pc, &saved, Some(0)).unwrap();
            state.owner_stopped();
            if restart {
                state = RelayState::default();
                state.restore_managed(dir.clone());
                assert!(!state.sharing());
                assert!(state.slot.borrow().active.is_none());
            }
            if let Some(op) = op {
                relay_follows(&state, &op)
            } else {
                let cleanup = crate::owned_link::cleanup_after_denial("CONNECTION_REFUSED", &state)
                    .expect("期限切れ後の経路を片付ける");
                assert_eq!(cleanup, json!({"action":"endSession"}));
                assert!(
                    crate::owned_link::cleanup_after_denial("CONNECTION_OFFLINE", &state).is_none()
                );
            }
            // 停止前の線の保存が遅れても、古い許可で名乗らない。
            line::save_at(&path, &pc, &saved, Some(0)).unwrap();
            state.owner_shared("share-1");
            let mut revision = None;
            state.slot.send_modify(|s| revision = s.begin("new"));
            let (port, pem, server) = fake_tls_server(&["localhost"]).await;
            let dest =
                dest::parse_wss(&format!("wss://localhost:{port}/pc"), &["localhost"]).unwrap();
            let ready = Ready {
                pc,
                keys: PcKeys::generate().unwrap(),
                source: KeySource::Kept,
                route: (dest, "relay-0".into()),
                trust: Trust::default(),
                ticket: Zeroizing::new("a.b".into()),
                plan: None,
            };
            let (ready, cfg) = prepare(ready, &state.slot, dir, revision.unwrap(), move || {
                dest::tls_config(pem.as_bytes())
            })
            .await
            .unwrap();
            state
                .slot
                .send_modify(|s| install(s, Arc::new(TestPort), ready, cfg).unwrap());
            let mut remote = tokio::time::timeout(Duration::from_secs(8), server)
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            let (_, body) = read_client_frame(&mut remote).await;
            let sent: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(sent["owner_seq"], 7);
            assert_eq!(sent["devices"].as_array().unwrap().len(), expected);
            state.owner_stopped();
        }
    }

    #[tokio::test]
    async fn hourly_requests_use_a_single_cycle_and_cache_the_profile() {
        use crate::owned_link::relay::interval;
        let state=RelayState::default();
        let a=Account::simulated("0b7f0c55-7e0c-4a1e-9f0a-3f1f7f1c2a10");
        let mut due=0;
        let mut rounds=0;
        for second in 0..7200 {
            if second==3600 {
                assert!(a.sent_actions().is_empty());
                state.owner_shared("share-1");
                a.simulated_reply(json!({"ok":true,"open":true,"serverTime":SystemClock::new().unix_ms(),"realm":"A".repeat(43)}));
            }
            if second<due {continue}
            let mut revision=None;
            state.slot.send_modify(|s|revision=s.begin(a.id()));
            let Some(revision)=revision else {continue};
            if rounds>0 {
                a.simulated_reply(json!({"ok":true,"phase":"paired"}));
                a.post(json!({"action":"poll"})).await.unwrap();
            }
            // 本物の札は通し試験。ここでは署名の無い応答を受理しないことも確かめる。
            a.simulated_reply(json!({"ok":true,"open":true,"serverTime":SystemClock::new().unix_ms()}));
            assert!(ask(&a,&state.slot,revision,|_|Ok((PcKeys::generate().unwrap(),KeySource::Kept))).await.is_err());
            state.slot.send_modify(|s|s.pending=false);
            rounds+=1;
            let delay=interval(true,rounds*37).as_secs();
            assert!((90..=150).contains(&delay));
            due=second+delay;
        }
        let calls=a.sent_actions();
        let count=|name:&str|calls.iter().filter(|v|v["action"]==name).count();
        assert_eq!(count("relayProfile"),1);
        assert_eq!(count("relayPc"),count("poll")+1);
        assert!((28..=32).contains(&count("relayPc")));
        assert_eq!(interval(false,0).as_secs(),60);
        eprintln!("1時間 poll={} relayPc={} relayProfile={}",count("poll"),count("relayPc"),count("relayProfile"));
    }

    #[test]
    fn missing_responses_close_only_a_stalled_window() {
        let state = RelayState::default();
        state.owner_shared("share-1");
        for _ in 0..12 {
            assert!(!state.missed_window());
        }
        assert!(state.missed_window());
        state.owner_stopped();
        assert!(!state.sharing());
    }

    #[tokio::test]
    async fn pc_contract_bytes_and_requests() {
        use sha2::{Digest, Sha256};
        let raw = include_bytes!("../../owned_link/relay.fixture.json");
        assert_eq!(
            format!("{:x}", Sha256::digest(raw)),
            "f932b4d0677a85a1a0a29b1da3c2372a8c2e23ae28dcb18daf673758fc37b6a0"
        );
        let v: Value = serde_json::from_slice(raw).unwrap();
        let contract = &v["pcToHub"];
        let share = &contract["sharing"]["request"];
        let account = Account::simulated(share["host"].as_str().unwrap());
        let relay = RelayState::default();
        relay.owner_shared(share["scope"].as_str().unwrap());
        let mut revision = None;
        relay.slot.send_modify(|s| revision = s.begin(account.id()));
        let key = URL_SAFE_NO_PAD
            .decode(share["publicKey"].as_str().unwrap())
            .unwrap()
            .try_into()
            .unwrap();
        for _ in 0..3 {
            account.simulated_reply(json!({"ok":true}));
        }
        announce(&account, &relay.slot, revision.unwrap(), &key)
            .await
            .unwrap();
        account
            .alert(contract["alert"]["request"]["alert"].as_str().unwrap())
            .await
            .unwrap();
        relay.end_share().unwrap().send().await;
        assert!(relay.end_share().is_none());
        assert_eq!(
            account.sent_actions(),
            vec![
                share.clone(),
                contract["alert"]["request"].clone(),
                contract["notSharing"]["request"].clone()
            ]
        );
    }

    #[tokio::test]
    async fn a_late_stop_cannot_clear_the_next_conversation() {
        let relay = RelayState::default();
        let account = Account::simulated("0b7f0c55-7e0c-4a1e-9f0a-3f1f7f1c2a10");
        for _ in 0..3 {account.simulated_reply(json!({"ok":true}));}
        let start = |scope: &str| {
            relay.owner_shared(scope);
            let mut revision = None;
            relay.slot.send_modify(|s| revision = s.begin(account.id()));
            revision.unwrap()
        };
        announce(&account,&relay.slot,start("one"),&[1;32]).await.unwrap();
        let close = relay.end_share().unwrap();
        let next = start("two");
        let opening = announce(&account,&relay.slot,next,&[1;32]);
        tokio::pin!(opening);
        assert!(tokio::time::timeout(std::time::Duration::from_millis(10), &mut opening).await.is_err());
        close.send().await;
        opening.await.unwrap();
        assert_eq!(account.sent_actions().iter().map(|r|r["scope"].clone()).collect::<Vec<_>>(),vec![json!("one"),Value::Null,json!("two")]);
    }

    #[test]
    fn legacy_switch_cannot_connect_at_boot() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("remote-relay").join("enabled");
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(f, "on").unwrap();
        let state = RelayState::default();
        state.restore_managed(Some(dir.path().to_owned()));
        assert!(!state.sharing());
        state
            .slot
            .send_modify(|s| assert!(s.begin("host").is_none()));
    }

    #[test]
    fn management_accepts_only_its_pc_and_allowed_destination() {
        let v: Value = serde_json::from_str(include_str!(
            "../../../../scripts/remote-relay/ticket-vectors.json"
        ))
        .unwrap();
        let now = v["now"].as_u64().unwrap();
        let case = |name| {
            v["cases"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["name"] == name)
                .unwrap()["ticket"]
                .clone()
        };
        let reply = json!({"open":true,"serverTime":now,"ticket":case("pc_register"),"jwks":v["jwks"],
            "relayId":"relay-0","relay":"wss://relay.example.jp/pc","plan":{"pcs":1,"limit":3,"runner":false,"choose":false}});
        let run = |value, pc: &str, when| {
            validate(
                value,
                PcId::parse(pc).unwrap(),
                PcKeys::generate().unwrap(),
                KeySource::Kept,
                when,
                |answer| {
                    switch::decide(
                        &Local {
                            hosts: &["relay.example.jp"],
                            sharing: true,
                            signed_in: true,
                        },
                        Some(answer),
                        false,
                    )
                },
            )
        };
        let ok = run(reply.clone(), "pc-1", now).unwrap();
        assert_eq!(ok.route.0.host(), "relay.example.jp");
        assert_eq!(ok.plan.unwrap().pcs, 1);
        assert!(run(reply.clone(), "pc-2", now).is_err());
        assert!(run(reply.clone(), "pc-1", now + 60_000).is_err());
        for (k, value) in [
            ("ticket", case("ok")),
            ("relay", json!("wss://other.example.jp/pc")),
            ("open", json!(false)),
            ("jwks", Value::Null),
            ("relayId", json!("relay-1")),
        ] {
            let mut bad = reply.clone();
            bad[k] = value;
            assert!(run(bad, "pc-1", now).is_err(), "{k}");
        }
    }

    #[test]
    fn off_and_signout_discard_delayed_answers() {
        let mut slot = Slot::default();
        assert!(slot.begin("host").is_none());
        slot.scope = ConvId::parse("share-1");
        let old = slot.begin("host").unwrap();
        assert!(slot.begin("host").is_none());
        slot.reset();
        assert!(!slot.accepts(old));
        let new = slot.begin("host2").unwrap();
        assert!(slot.accepts(new) && !slot.accepts(old));
        slot.scope = None;
        assert!(!slot.accepts(new));
        let state = RelayState::default();
        assert!(state.available());
    }

    #[test]
    fn closed_intake_is_not_reported_as_a_removed_pc() {
        assert_eq!(failure("CONNECTION_DISABLED"), "disabled");
        assert_eq!(failure("CONNECTION_REFUSED"), "closed");
    }

    #[test]
    fn clock_warning_does_not_change_the_ticket_deadline() {
        let response = json!({"serverTime": 1_000_000});
        assert_eq!(check_time(&response, 1_060_000), Err("clock"));
        assert_eq!(check_time(&response, 940_000), Err("clock"));
        assert!(check_time(&response, 1_059_999).is_ok());
        assert_eq!(check_time(&Value::Null, 123), Err("offline"));
    }
}
