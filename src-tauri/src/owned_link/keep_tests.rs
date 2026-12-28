//! 本当の保管庫・ネットワークを使わず、起動ごとにPC側の状態を作り直す。
use super::*;
use keep::{Keep, Store};
use std::sync::{atomic::AtomicBool, RwLock};

#[derive(Default)]
pub(super) struct Memory {
    bytes: RwLock<Option<Zeroizing<Vec<u8>>>>,
    unreadable: AtomicBool,
    blocked: AtomicBool,
}
impl Store for Memory {
    fn read(&self) -> Result<Option<Zeroizing<Vec<u8>>>, ()> {
        if self.unreadable.load(Ordering::Relaxed) {
            return Err(());
        }
        Ok(self.bytes.read().unwrap().clone())
    }
    fn write(&self, data: &[u8]) -> Result<(), ()> {
        if self.blocked.load(Ordering::Relaxed) {
            return Err(());
        }
        *self.bytes.write().unwrap() = Some(Zeroizing::new(data.to_vec()));
        Ok(())
    }
    fn erase(&self) -> Result<(), ()> {
        *self.bytes.write().unwrap() = None;
        Ok(())
    }
}
fn sample() -> Value {
    serde_json::from_str(include_str!("keep.fixture.json")).unwrap()
}
fn case(name: &str) -> Value {
    sample()["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == name)
        .unwrap()
        .clone()
}
fn limits() -> Value {
    json!({"remote":"control","outside":true,"askOnly":true})
}
fn account() -> Arc<Account> {
    Arc::new(
        Account::from_parts(
            sample()["host"].as_str().unwrap().into(),
            Zeroizing::new("A".repeat(43)),
        )
        .unwrap(),
    )
}
fn stub(a: &Account, name: &str) {
    let c = case(name);
    a.queue(
        c["status"].as_u64().unwrap() as u16,
        c["response"].to_string(),
    );
}
async fn saved(store: Arc<Memory>) -> Keep {
    let mut k = Keep::new(store);
    let a = account();
    stub(&a, "keep");
    k.confirm(&a, &limits()).await.unwrap();
    assert_eq!(a.requests(), vec![case("keep")["request"].clone()]);
    assert!(k.kept());
    k
}

#[tokio::test]
async fn reopen_three_times_and_never_resume_sharing() {
    let mem = Arc::new(Memory::default());
    let k = saved(mem.clone()).await;
    assert!(!k.end_on_exit(false));
    assert!(k.end_on_exit(true));
    for boot in 0..3 {
        let mut k = Keep::new(mem.clone());
        let policy = policy::Policy::default();
        let a = k.restore(&policy).await.unwrap();
        assert_eq!(a.id(), sample()["host"]);
        assert!(k.kept() && a.requests().is_empty());
        assert!(policy.stale());
        // 最初は確定時の毎回確認、その後は見本の poll で届いた askOnly=false。
        assert_eq!(policy.conversation(false).is_err(), boot == 0);
        assert!(!policy.allowed(Access::View) && !policy.outside());
        stub(&a, "poll-kept");
        let reply = k.poll(&a).await.unwrap();
        k.sync(&a, &reply).await.unwrap();
        assert_eq!(a.requests(), vec![case("poll-kept")["request"].clone()]);
    }
}
#[tokio::test]
async fn crash_during_share_stops_before_recheck() {
    for phase in ["live", "preparing"] {
        let mem = Arc::new(Memory::default());
        saved(mem.clone()).await;
        let mut k = Keep::new(mem);
        let a = k.restore(&policy::Policy::default()).await.unwrap();
        a.queue(200, json!({"ok":true,"phase":phase}).to_string());
        a.queue(200, json!({"ok":true}).to_string());
        stub(&a, "poll-kept");
        assert_eq!(k.poll(&a).await.unwrap()["phase"], "paired");
        assert_eq!(
            a.requests()
                .iter()
                .map(|r| r["action"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["poll", "stop", "poll"]
        );
        assert!(k.kept());
    }
}
#[tokio::test]
async fn refused_outage_and_malformed_do_not_revoke() {
    let mem = Arc::new(Memory::default());
    saved(mem.clone()).await;
    for (status, body) in [
        (0, ""),
        (403, "<html>proxy</html>"),
        (403, "{"),
        (403, r#"{"reason":"signed_out","ok":true}"#),
        (503, r#"{"ok":false,"reason":"disabled"}"#),
        (403, r#"{"ok":false,"reason":"unavailable"}"#),
        (404, r#"{"reason":"signed_out","ok":false}"#),
        (402, "{}"),
        (500, "{}"),
        (200, "{"),
        (200, "{}"),
    ] {
        let mut k = Keep::new(mem.clone());
        let a = k.restore(&policy::Policy::default()).await.unwrap();
        a.on_end(|| panic!("切断扱いにしない"));
        a.queue(status, body.into());
        assert_eq!(k.poll(&a).await, Err(OFFLINE));
        assert!(k.kept() && mem.read().unwrap().is_some());
    }
}
#[tokio::test]
async fn every_device_command_uses_the_same_signout_rule() {
    for action in [
        "poll",
        "keep",
        "prepare",
        "online",
        "allow",
        "check",
        "hookBind",
        "revoke",
        "peers",
        "stop",
        "endSession",
        "signout",
    ] {
        let a = account();
        let ended = Arc::new(AtomicBool::new(false));
        let observed = ended.clone();
        a.on_end(move || observed.store(true, Ordering::Release));
        stub(&a, "signed-out");
        assert_eq!(
            a.post(json!({"action":action})).await,
            Err(broker::SIGNED_OUT)
        );
        assert!(ended.load(Ordering::Acquire));
    }
    let unconfirmed = account();
    stub(&unconfirmed, "signed-out");
    assert_eq!(
        unconfirmed.post(json!({"action":"poll"})).await,
        Err(DENIED)
    );
}
#[tokio::test]
async fn signed_out_clears_registration_and_next_boot_is_locked() {
    let mem = Arc::new(Memory::default());
    let gate = crate::desktop_access::Gate::default();
    let policy = policy::Policy::default();
    let mut local = Local::default();
    local.keep = saved(mem.clone()).await;
    local.accepted = true;
    local.account = Some(account());
    gate.keep();
    assert!(gate.open());
    local.expire(&gate, &policy).await;
    assert!(!gate.open() && local.account.is_none() && !local.accepted);
    assert!(Keep::new(mem).restore(&policy).await.is_none());
}
#[tokio::test]
async fn legacy_and_vault_failure_are_temporary_only() {
    for problem in ["old-hub", "refused", "read", "write"] {
        let mem = Arc::new(Memory::default());
        mem.unreadable.store(problem == "read", Ordering::Relaxed);
        mem.blocked.store(problem == "write", Ordering::Relaxed);
        let mut k = Keep::new(mem.clone());
        assert!(k.restore(&policy::Policy::default()).await.is_none());
        let a = account();
        let unavailable = matches!(problem, "read" | "write");
        if !unavailable {
            stub(&a, problem)
        }
        k.confirm(&a, &limits()).await.unwrap();
        k.sync(&a, &case("poll-not-kept")["response"])
            .await
            .unwrap();
        assert_eq!(a.requests().len(), usize::from(!unavailable));
        assert!(k.end_on_exit(false) && !k.kept());
        assert_eq!(k.warning(), unavailable);
        assert!(mem.bytes.read().unwrap().is_none());
    }
}
#[tokio::test]
async fn pending_is_discarded_and_only_false_retries_keep() {
    let mem = Arc::new(Memory::default());
    let mut k = Keep::new(mem.clone());
    let a = account();
    a.queue(0, String::new());
    k.confirm(&a, &limits()).await.unwrap();
    assert!(!k.kept());
    let pending = mem.read().unwrap().unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&pending).unwrap()["state"],
        "pending"
    );
    k.sync(&a, &json!({"phase":"paired","closing":true}))
        .await
        .unwrap();
    assert_eq!(a.requests().len(), 1);
    stub(&a, "keep");
    k.sync(&a, &case("poll-not-kept")["response"])
        .await
        .unwrap();
    assert_eq!(a.requests().len(), 2);
    assert!(k.kept());
    mem.write(&pending).unwrap();
    assert!(Keep::new(mem.clone())
        .restore(&policy::Policy::default())
        .await
        .is_none());
    assert!(mem.read().unwrap().is_none());
}
#[tokio::test]
async fn lost_keep_reply_recovers_and_new_limits_survive() {
    let mem = Arc::new(Memory::default());
    let mut k = Keep::new(mem.clone());
    let a = account();
    a.queue(0, String::new());
    k.confirm(&a, &limits()).await.unwrap();
    k.sync(&a, &case("poll-kept")["response"]).await.unwrap();
    assert!(k.kept());
    assert_eq!(a.requests().len(), 1);
    let p = policy::Policy::default();
    assert!(Keep::new(mem.clone()).restore(&p).await.is_some());
    assert!(p.stale() && p.conversation(false).is_ok() && !p.outside() && !p.allowed(Access::View));
    k.sync(&a, &json!({"phase":"paired","limits":limits()}))
        .await
        .unwrap();
    assert!(Keep::new(mem).restore(&p).await.is_some());
    assert!(p.conversation(false).is_err());
}
#[tokio::test]
async fn leaving_survives_offline_and_never_opens_the_gate() {
    for status in [200, 403] {
        let mem = Arc::new(Memory::default());
        let mut k = saved(mem.clone()).await;
        let a = account();
        a.queue(0, String::new());
        assert!(k.signout(&a).await.is_err());
        let mut k = Keep::new(mem.clone());
        assert!(k.restore(&policy::Policy::default()).await.is_none());
        assert!(!k.kept());
        let old = k.leaving().unwrap();
        if status == 403 {
            stub(&old, "signed-out")
        } else {
            old.queue(200, json!({"ok":true}).to_string())
        }
        k.retry_leave().await;
        assert_eq!(old.requests()[0]["action"], "signout");
        assert!(mem.read().unwrap().is_none());
    }
}
#[tokio::test]
async fn proof_does_not_reach_public_values_or_diagnostics() {
    let a = account();
    let mut k = Keep::new(Arc::new(Memory::default()));
    stub(&a, "keep");
    k.confirm(&a, &limits()).await.unwrap();
    let marker = "A".repeat(43);
    let exposed = |s: &str| s.contains(&marker);
    assert!(exposed(&format!("誤って出した例 {marker}")));
    a.queue(403, json!({"ok":false,"reason":marker}).to_string());
    let err = k.poll(&a).await.unwrap_err();
    assert!(!exposed(&format!(
        "{err:?} {:?} {}",
        a.requests(),
        k.info(&a)
    )));
    for src in [include_str!("keep.rs"), include_str!("broker.rs")] {
        assert!(!src
            .lines()
            .any(|line| line.contains("print") && line.contains("proof")));
    }
}

#[tokio::test]
async fn interrupted_signout_is_retried_before_replacing_the_old_pc() {
    let mem = Arc::new(Memory::default());
    let mut k = saved(mem.clone()).await;
    let old = account();
    old.queue(0, String::new());
    assert!(k.signout(&old).await.is_err());
    let mut k = Keep::new(mem.clone());
    assert!(k.restore(&policy::Policy::default()).await.is_none());
    let old = k.leaving().unwrap();
    old.queue(0, String::new());
    let new = account();
    stub(&new, "keep");
    k.confirm(&new, &limits()).await.unwrap();
    assert_eq!(old.requests().len(), 1);
    assert_eq!(old.requests()[0]["action"], "signout");
    assert!(k.leaving().is_none());
    k.finish_leave(&old).await;
    assert!(Keep::new(mem)
        .restore(&policy::Policy::default())
        .await
        .is_some());
}

#[tokio::test]
async fn kept_is_not_downgraded_by_cleanup_or_failed_renewal() {
    let mem = Arc::new(Memory::default());
    let mut k = saved(mem.clone()).await;
    let a = account();
    for v in [
        json!({"closing":true}),
        json!({"kept":null}),
        json!({"kept":0}),
    ] {
        k.sync(&a, &v).await.unwrap();
        assert!(a.requests().is_empty());
    }
    for name in ["old-hub", "refused", "disabled"] {
        stub(&a, name);
        k.sync(&a, &case("poll-not-kept")["response"])
            .await
            .unwrap();
        assert!(k.kept());
        assert!(Keep::new(mem.clone())
            .restore(&policy::Policy::default())
            .await
            .is_some());
    }
}

#[tokio::test]
async fn corrupt_or_unknown_record_never_grants_access_or_overwrites() {
    let mem = Arc::new(Memory::default());
    saved(mem.clone()).await;
    let valid = mem.read().unwrap().unwrap();
    for (key, bad) in [
        ("v", json!(2)),
        ("proof", json!("short")),
        ("host", json!("invalid")),
        ("state", json!("unknown")),
        ("limits", json!({})),
    ] {
        let mut value = serde_json::from_slice::<Value>(&valid).unwrap();
        value[key] = bad;
        let bytes = serde_json::to_vec(&value).unwrap();
        mem.write(&bytes).unwrap();
        let mut k = Keep::new(mem.clone());
        assert!(k.restore(&policy::Policy::default()).await.is_none() && k.warning());
        k.confirm(&account(), &limits()).await.unwrap();
        assert!(mem.read().unwrap().unwrap().as_slice() == bytes.as_slice());
    }
}

#[tokio::test]
async fn new_rules_are_not_lost_if_the_vault_temporarily_fails() {
    let mem = Arc::new(Memory::default());
    let mut k = saved(mem.clone()).await;
    let a = account();
    let mut reply = case("poll-kept")["response"].clone();
    k.sync(&a, &reply).await.unwrap();
    reply["limits"] = limits();
    mem.blocked.store(true, Ordering::Relaxed);
    k.sync(&a, &reply).await.unwrap();
    assert!(k.kept() && k.warning() && mem.read().unwrap().is_none());
    mem.blocked.store(false, Ordering::Relaxed);
    k.sync(&a, &reply).await.unwrap();
    let policy = policy::Policy::default();
    assert!(Keep::new(mem).restore(&policy).await.is_some());
    assert!(policy.stale() && policy.conversation(false).is_err() && !k.warning());
}

#[tokio::test]
async fn direct_peer_cannot_end_the_pc_registration() {
    let raw = hyper::Response::builder()
        .status(403)
        .body(case("signed-out")["response"].to_string())
        .unwrap();
    assert_eq!(
        broker::response::<Value>(raw.into(), 65536).await,
        Err(DENIED)
    );
}

#[tokio::test(start_paused = true)]
async fn vault_read_timeout_does_not_wait_for_the_worker_or_overwrite() {
    struct Slow {
        started: tokio::sync::Notify,
        release: AtomicBool,
    }
    impl Store for Slow {
        fn read(&self) -> Result<Option<Zeroizing<Vec<u8>>>, ()> {
            self.started.notify_one();
            let until = std::time::Instant::now() + Duration::from_secs(5);
            while !self.release.load(Ordering::Acquire) && std::time::Instant::now() < until {
                std::thread::sleep(Duration::from_millis(5));
            }
            Ok(None)
        }
        fn write(&self, _: &[u8]) -> Result<(), ()> {
            panic!("読めない保管庫への上書き")
        }
        fn erase(&self) -> Result<(), ()> {
            panic!("読めない保管庫からの消去")
        }
    }
    let slow = Arc::new(Slow {
        started: Default::default(),
        release: AtomicBool::new(false),
    });
    let mut k = Keep::new(slow.clone());
    let work = tokio::spawn(async move {
        assert!(k.restore(&policy::Policy::default()).await.is_none());
        k
    });
    slow.started.notified().await;
    tokio::time::advance(Duration::from_secs(19)).await;
    assert!(!work.is_finished());
    tokio::time::advance(Duration::from_secs(1)).await;
    let mut k = work.await.unwrap();
    slow.release.store(true, Ordering::Release);
    assert!(k.warning());
    k.confirm(&account(), &limits()).await.unwrap();
}

#[tokio::test]
async fn unreadable_at_boot_still_clears_on_signout() {
    let mem = Arc::new(Memory::default());
    saved(mem.clone()).await;
    mem.unreadable.store(true, Ordering::Release);
    let mut k = Keep::new(mem.clone());
    assert!(k.restore(&policy::Policy::default()).await.is_none());
    mem.unreadable.store(false, Ordering::Release);
    let a = account();
    a.queue(200, json!({"ok":true}).to_string());
    k.signout(&a).await.unwrap();
    assert!(mem.read().unwrap().is_none());
}

#[tokio::test]
async fn old_instance_cannot_discard_a_different_registration() {
    let mem = Arc::new(Memory::default());
    let mut k = saved(mem.clone()).await;
    let mut next = Keep::new(mem.clone());
    let a = Arc::new(
        Account::from_parts(
            "2f0c2a8e-7b1d-4c55-9e21-6a0d4f8b1c37".into(),
            Zeroizing::new("B".repeat(43)),
        )
        .unwrap(),
    );
    stub(&a, "keep");
    next.confirm(&a, &limits()).await.unwrap();
    k.discard().await;
    assert_eq!(
        Keep::new(mem)
            .restore(&policy::Policy::default())
            .await
            .unwrap()
            .id(),
        a.id()
    );
}

// p2・p12a。確認中に local を握ったまま、終了時の待ちだけで次回の復元を防げる。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn leave_and_revocation_are_durable_before_local_unlocks() {
    for revoked in [false, true] {
        let mem = Arc::new(Memory::default());
        let local = Mutex::new(saved(mem.clone()).await);
        let mut slow = local.lock().await;
        let queue = slow.departures();
        let old = account();
        let gate = Arc::new(crate::desktop_access::Gate::default());
        gate.bind(old.id());
        gate.keep();
        gate.ready();
        assert!(gate.open());
        if revoked {
            let (q, g, id) = (queue.clone(), gate.clone(), old.id().to_owned());
            old.on_end(move || {
                if g.revoke(&id) {
                    drop(q.mark(Some(id.clone())));
                }
            });
            stub(&old, "signed-out");
            assert_eq!(slow.poll(&old).await, Err(broker::SIGNED_OUT));
        } else {
            drop(queue.mark(None));
            gate.signout();
        }
        queue.wait_on_exit();
        assert!(!gate.open());
        slow.sync(
            &old,
            &json!({"kept":true,"limits":{"remote":"view","outside":false,"askOnly":true}}),
        )
        .await
        .unwrap();
        let mut next = Keep::new(mem);
        assert!(next.restore(&policy::Policy::default()).await.is_none());
        assert!(next.leaving().is_some());
    }
}

// p4・p12b。古い通信の signed_out は、確定中・確定後の別の登録を閉じない。
#[tokio::test]
async fn late_revocation_during_and_after_replacement_is_ignored() {
    for confirming in [false, true] {
        let gate = Arc::new(crate::desktop_access::Gate::default());
        gate.ready();
        let old = account();
        gate.bind(old.id());
        let (g, id) = (gate.clone(), old.id().to_owned());
        old.on_end(move || {
            assert!(!g.revoke(&id));
        });
        gate.signout();
        gate.bind("new");
        if !confirming {
            gate.keep()
        }
        stub(&old, "signed-out");
        assert_eq!(
            old.post(json!({"action":"poll"})).await,
            Err(broker::SIGNED_OUT)
        );
        if confirming {
            gate.keep()
        }
        assert!(gate.open());
        assert!(gate.revoke("new"));
    }
}

#[tokio::test]
async fn late_accept_cannot_start_a_new_generation_after_signout() {
    let mem = Arc::new(Memory::default());
    let mut k = Keep::new(mem.clone());
    let a = account();
    stub(&a, "keep");
    k.departures().mark(None).await.unwrap().unwrap();
    k.confirm(&a, &limits()).await.unwrap();
    assert!(!k.kept());
    assert!(mem.read().unwrap().is_none());
    k.begin_login();
    k.confirm(&a, &limits()).await.unwrap();
    assert!(k.kept());
}

#[tokio::test]
async fn signout_also_erases_if_the_vault_becomes_unreadable() {
    let mem = Arc::new(Memory::default());
    let mut k = saved(mem.clone()).await;
    mem.unreadable.store(true, Ordering::Release);
    let a = account();
    a.queue(200, json!({"ok":true}).to_string());
    assert_eq!(k.signout(&a).await, Err(keep::VAULT_ERROR));
    mem.unreadable.store(false, Ordering::Release);
    assert!(mem.read().unwrap().is_none());
}
