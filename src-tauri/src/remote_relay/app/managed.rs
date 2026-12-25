//! 本人の確認が済んだ PC だけ、既存の UNIHUB の HTTPS 接続から管理の返事を受ける。
//! 画面には区分と停止理由だけを返す。接続先・札・鍵を画面から受け取らない。
use super::*;
use crate::owned_link::Account;
use crate::remote_relay::{
    clock::{Clock, SystemClock},
    dest::{self, SecureDest},
    noise::PcKeys,
    switch::{self, Answer, Local, Switch},
    ticket::{self, Trust},
    ws::SecureRelay,
};
use std::time::Instant;
use zeroize::Zeroizing;

#[derive(Default)]
pub(super) struct Slot {
    pub(super) enabled: bool,
    pub(super) active: Option<Arc<Live>>,
    pub(super) scope: Option<ConvId>,
    pub(super) revision: u64,
    pub(super) issue: Option<&'static str>,
    pub(super) plan: Option<gate::DevPlan>,
    session: Option<String>,
    route: Option<(SecureDest, String)>,
    pending: bool,
    pub(super) next: Option<Instant>,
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
                std::fs::write(path, next.to_string())
                    .map_err(|_| "storage")
            });
            self.blocked = result.is_err();
            if self.blocked {
                eprintln!("端末の取り消しを保存できなかったため、この PC の中継を停止しました");
            }
        }
        self.stop();
        self.pending = false;
        self.next = None;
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
        if !self.enabled {
            return None;
        }
        if self.session.is_none() {
            return Some("signin");
        }
        if let Some(active) = &self.active {
            if active.line.status.tls_failed.load(Acquire) {
                return Some("tls");
            }
            if active.line.status.connect_failed.load(Acquire) {
                return Some("connect");
            }
        }
        self.issue
    }

    fn stop(&mut self) {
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
        self.pending = false;
        self.next = None;
        self.issue = None;
        self.plan = None;
    }

    fn begin(&mut self, host: &str, now: Instant) -> Option<u64> {
        if !self.enabled || self.blocked {
            return None;
        }
        if self.session.as_deref() != Some(host) {
            self.reset();
            self.session = Some(host.to_owned());
        }
        if self.pending || self.next.is_some_and(|t| t > now) {
            return None;
        }
        self.pending = true;
        Some(self.revision)
    }

    fn accepts(&self, revision: u64) -> bool {
        self.enabled && self.pending && self.revision == revision
    }
}

fn authority(path: &std::path::Path) -> Result<u64, &'static str> {
    match std::fs::read_to_string(path) {
        Ok(n) => n.parse().map_err(|_| "storage"),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(_) => Err("storage"),
    }
}

fn setting(dir: PathBuf) -> PathBuf {
    dir.join("remote-relay").join("enabled")
}

pub(super) fn read_enabled(dir: Option<PathBuf>) -> bool {
    dir.and_then(|d| std::fs::read(setting(d)).ok()).as_deref() == Some(b"on")
}

impl RelayState {
    pub(super) fn restore_managed(&self, dir: Option<PathBuf>) {
        let enabled = read_enabled(dir.clone());
        self.slot.send_modify(|s| {
            s.authority_file = dir.map(|d| d.join("remote-relay").join("owner.generation"));
        });
        self.configure(enabled);
    }

    // 許可は PC 固有。設定の書き出し・別の PC からの取り込みの対象にしない。
    pub(super) fn save_enabled(
        &self,
        dir: Option<PathBuf>,
        enabled: bool,
    ) -> Result<(), &'static str> {
        let mut saved = false;
        self.slot.send_modify(|s| {
            if let Some(path) = dir.map(setting) {
                if let Some(parent) = path.parent() {
                    saved = std::fs::create_dir_all(parent)
                        .and_then(|_| std::fs::write(&path, if enabled { "on" } else { "off" }))
                        .is_ok();
                }
            }
            // OFF は保存が失敗してもこの起動中に効かせる。
            if (saved || !enabled) && enabled != s.enabled {
                s.reset();
                s.enabled = enabled;
            }
        });
        saved.then_some(()).ok_or("CONNECTION_STORAGE")
    }

    pub(super) fn available(&self) -> bool {
        self.live.get().is_none() && !dest::RELAY_HOSTS.is_empty()
    }

    pub(super) fn configure(&self, enabled: bool) {
        self.slot.send_modify(|s| {
            if s.enabled != enabled {
                s.reset();
                s.enabled = enabled;
            }
        });
    }

    pub(crate) fn pause_managed(&self) {
        self.slot.send_modify(Slot::reset);
    }

    pub(crate) fn account_expired(&self) {
        self.slot.send_modify(Slot::forget);
    }

    pub(crate) fn on_paired(&self, app: &AppHandle, account: &Arc<Account>) {
        let enabled = self.slot.borrow().enabled;
        if self.live.get().is_some()
            || switch::may_ask(&Local {
                hosts: dest::RELAY_HOSTS,
                user_on: enabled,
                signed_in: true,
            })
            .is_err()
        {
            return;
        }
        let mut start = None;
        self.slot
            .send_modify(|s| start = s.begin(account.id(), Instant::now()));
        let Some(revision) = start else { return };
        let slot = self.slot.clone();
        let app = app.clone();
        let account = account.clone();
        tauri::async_runtime::spawn(async move {
            let answer = match ask(&account, &slot, revision).await {
                Ok(ready) => {
                    prepare(
                        ready,
                        &slot,
                        app.path().app_data_dir().ok(),
                        revision,
                        dest::system_tls_config,
                    )
                    .await
                }
                Err(reason) => Err(reason),
            };
            slot.send_modify(|s| {
                if !s.accepts(revision) {
                    return;
                }
                s.pending = false;
                let mut jitter = [0u8; 8];
                let _ = getrandom::fill(&mut jitter);
                s.next = Some(
                    Instant::now()
                        + line::jittered(Duration::from_secs(60), u64::from_le_bytes(jitter)),
                );
                let result = match answer {
                    Ok((ready, start)) => {
                        install(s, Arc::new(TauriPort { app: app.clone() }), ready, start)
                    }
                    Err("offline")
                        if matches!(
                            switch::shipped(true, true, None, s.active.is_some()),
                            Switch::Keep
                        ) =>
                    {
                        s.issue = Some("offline");
                        return;
                    }
                    Err(reason) => Err(reason),
                };
                if let Err(reason) = result {
                    s.stop();
                    s.plan = None;
                    s.issue = Some(reason);
                }
            });
        });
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
    account: &Account,
    slot: &tokio::sync::watch::Sender<Slot>,
    revision: u64,
) -> Result<Ready, &'static str> {
    let clock = SystemClock::new();
    // 保管先は本人ごと。ブラウザのログインや PC の接続番号が変わっても、同じ端末の鍵を使う。
    let profile = account
        .post(json!({"action":"relayProfile"}))
        .await
        .map_err(failure)?;
    if profile["open"] != true {
        return Err("closed");
    }
    check_time(&profile, clock.unix_ms())?;
    let realm = profile["realm"]
        .as_str()
        .filter(|v| ticket_ok(v))
        .ok_or("closed")?;
    let store = PcId::parse(&format!("hub-{realm}")).ok_or("closed")?;
    if !slot.borrow().accepts(revision) {
        return Err("closed");
    }
    let (keys, source) =
        tokio::task::spawn_blocking(move || keystore::load_or_create(&OsStore::new(&store)))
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
    let scope = slot.borrow().scope.as_ref().map(|v| v.as_str().to_owned());
    let reply = account
        .post(json!({"action":"relayPc","publicKey":URL_SAFE_NO_PAD.encode(keys.public()),"scope":scope}))
        .await
        .map_err(failure)?;
    validate(reply, pc, keys, source, clock.unix_ms(), |answer| {
        switch::shipped(true, true, Some(answer), false)
    })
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
mod tests {
    use super::*;

    struct TestPort;
    impl WindowPort for TestPort {
        fn request(&self, _: Value) -> Result<(), ()> {
            Ok(())
        }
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
            state.configure(true);
            assert_eq!(state.slot.borrow().problem(), Some("signin"));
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
            state.save_enabled(dir.clone(), false).unwrap();
            if restart {
                state = RelayState::default();
                state.restore_managed(dir.clone());
                assert!(!state.slot.borrow().enabled);
                assert!(state.slot.borrow().active.is_none());
            }
            if let Some(op) = op {
                relay_follows(&state, &op)
            } else {
                let cleanup = crate::owned_link::cleanup_after_denial("CONNECTION_REFUSED", &state)
                    .expect("期限切れ後の経路を片付ける");
                assert_eq!(cleanup, json!({"action":"endSession"}));
                assert!(crate::owned_link::cleanup_after_denial("CONNECTION_OFFLINE", &state).is_none());
            }
            // 停止前の線の保存が遅れても、古い許可で名乗らない。
            line::save_at(&path, &pc, &saved, Some(0)).unwrap();
            state.configure(true);
            let mut revision = None;
            state
                .slot
                .send_modify(|s| revision = s.begin("new", Instant::now()));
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
            state.configure(false);
        }
    }

    #[test]
    fn pc_setting_is_local_explicit_and_fails_closed() {
        let dir = tempfile::tempdir().unwrap();
        let base = Some(dir.path().to_owned());
        let state = RelayState::default();
        assert!(!read_enabled(base.clone()));
        assert!(state.save_enabled(None, true).is_err());
        assert!(!state.slot.borrow().enabled);
        state.save_enabled(base.clone(), true).unwrap();
        assert!(read_enabled(base.clone()));
        assert!(state.save_enabled(None, false).is_err());
        assert!(!state.slot.borrow().enabled);
        state.save_enabled(base.clone(), false).unwrap();
        assert!(!read_enabled(base.clone()));
        std::fs::write(setting(base.clone().unwrap()), "true").unwrap();
        assert!(!read_enabled(base));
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
                            user_on: true,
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
        let now = Instant::now();
        assert!(slot.begin("host", now).is_none());
        slot.enabled = true;
        let old = slot.begin("host", now).unwrap();
        assert!(slot.begin("host", now).is_none());
        slot.reset();
        assert!(!slot.accepts(old));
        let new = slot.begin("host2", now).unwrap();
        assert!(slot.accepts(new) && !slot.accepts(old));
        slot.enabled = false;
        assert!(!slot.accepts(new));
        let state = RelayState::default();
        assert!(!state.available());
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
