//! 本人確定済みのPCだけをOSの保管庫から復元する。保管用の値はIPCに渡さない。
use super::*;
use policy::{Limits, Policy};

pub(super) trait Store: Send + Sync {
    fn read(&self) -> Result<Option<Zeroizing<Vec<u8>>>, ()>;
    fn write(&self, data: &[u8]) -> Result<(), ()>;
    fn erase(&self) -> Result<(), ()>;
}

#[cfg(not(test))]
struct Vault;
#[cfg(not(test))]
fn name() -> &'static str {
    if cfg!(debug_assertions) || (cfg!(windows) && !crate::cli_command::installed_build()) {
        "hub-signin.dev"
    } else {
        "hub-signin"
    }
}

#[cfg(not(any(test, target_os = "linux")))]
impl Vault {
    fn entry(&self) -> Result<keyring::Entry, ()> {
        keyring::Entry::new(crate::KEYRING_SERVICE, name()).map_err(|_| ())
    }
}
#[cfg(not(any(test, target_os = "linux")))]
impl Store for Vault {
    fn read(&self) -> Result<Option<Zeroizing<Vec<u8>>>, ()> {
        match self.entry()?.get_secret() {
            Ok(v) => Ok(Some(Zeroizing::new(v))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(()),
        }
    }
    fn write(&self, data: &[u8]) -> Result<(), ()> {
        self.entry()?.set_secret(data).map_err(|_| ())
    }
    fn erase(&self) -> Result<(), ()> {
        match self.entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(()),
        }
    }
}

// linux-native は再起動時に消える。ほかの鍵の保存方式を変えず、この登録だけ Secret Service に置く。
#[cfg(all(not(test), target_os = "linux"))]
impl Vault {
    fn command(action: &str) -> std::process::Command {
        let mut cmd = std::process::Command::new("/usr/bin/secret-tool");
        cmd.arg(action);
        if action == "store" {
            cmd.arg("--label=UNICREW UNIHUB");
        }
        cmd.args(["service", crate::KEYRING_SERVICE, "account", name()]);
        cmd
    }
}
#[cfg(all(not(test), target_os = "linux"))]
impl Store for Vault {
    fn read(&self) -> Result<Option<Zeroizing<Vec<u8>>>, ()> {
        let out = Self::command("lookup").output().map_err(|_| ())?;
        let bytes = Zeroizing::new(out.stdout);
        if out.status.success() {
            Ok(Some(bytes))
        } else if out.status.code() == Some(1) && out.stderr.is_empty() && bytes.is_empty() {
            Ok(None)
        } else {
            Err(())
        }
    }
    fn write(&self, data: &[u8]) -> Result<(), ()> {
        use std::{io::Write, process::Stdio};
        let mut child = Self::command("store")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| ())?;
        let sent = child
            .stdin
            .take()
            .is_some_and(|mut pipe| pipe.write_all(data).is_ok());
        (child.wait().map_err(|_| ())?.success() && sent)
            .then_some(())
            .ok_or(())
    }
    fn erase(&self) -> Result<(), ()> {
        Self::command("clear")
            .output()
            .map_err(|_| ())?
            .status
            .success()
            .then_some(())
            .ok_or(())
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Stage {
    Pending,
    Kept,
    Leaving,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record<'a> {
    v: u8,
    state: Stage,
    host: &'a str,
    proof: &'a str,
    limits: Limits,
}

// 通信は local が直列化する。終了の印だけは、保管庫の書き込み順だけを待つ。
#[derive(Clone)]
pub(super) struct Departures {
    store: Arc<dyn Store>,
    writes: Arc<Mutex<()>>,
    epoch: Arc<AtomicU64>,
    pending: Arc<AtomicU64>,
    saved_host: Arc<std::sync::RwLock<Option<String>>>,
}
struct Writing(Arc<AtomicU64>);
impl Drop for Writing {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}
pub(super) const VAULT_ERROR: &str = "CONNECTION_VAULT";
type Marked = Result<Option<Arc<Account>>, ()>;

fn erase_checked(store: &dyn Store) -> Result<(), ()> {
    store.erase()?;
    store.read()?.is_none().then_some(()).ok_or(())
}

fn mark_record(store: &dyn Store, host: Option<String>, manual: bool) -> Marked {
    let bytes = match store.read() {
        Ok(Some(bytes)) => bytes,
        Ok(None) => return Ok(None),
        Err(()) if !manual => return Err(()),
        Err(()) => return erase_checked(store).map(|_| None),
    };
    let Ok(mut row) = serde_json::from_slice::<Record>(&bytes) else {
        return erase_checked(store).map(|_| None);
    };
    if host.as_deref().is_some_and(|id| id != row.host) {
        return Ok(None);
    }
    if row.v != 1
        || !valid_id(row.host)
        || row.proof.len() != 43
        || !row
            .proof
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return erase_checked(store).map(|_| None);
    }
    let old = Arc::new(
        Account::from_parts(row.host.into(), Zeroizing::new(row.proof.into())).map_err(|_| ())?,
    );
    old.on_end(|| {});
    row.state = Stage::Leaving;
    let mut out = Zeroizing::new(Vec::with_capacity(512));
    serde_json::to_writer(&mut *out, &row).map_err(|_| ())?;
    if store.write(&out).is_err() || !matches!(store.read(),Ok(Some(v)) if *v==*out) {
        erase_checked(store)?;
    }
    Ok(Some(old))
}

impl Departures {
    pub(super) fn mark(&self, host: Option<String>) -> tokio::task::JoinHandle<Marked> {
        self.pending.fetch_add(1, Ordering::AcqRel);
        let manual = host.is_none();
        let host = host.or_else(|| self.saved_host.read().unwrap().clone());
        let writing = Writing(self.pending.clone());
        self.epoch.fetch_add(1, Ordering::AcqRel);
        let queue = self.clone();
        tokio::spawn(async move {
            let lock = queue.writes.lock_owned().await;
            tokio::task::spawn_blocking(move || {
                let (_lock, _writing) = (lock, writing);
                mark_record(queue.store.as_ref(), host, manual)
            })
            .await
            .map_err(|_| ())?
        })
    }
    pub(super) fn wait_on_exit(&self) {
        let start = std::time::Instant::now();
        while self.pending.load(Ordering::Acquire) != 0
            && start.elapsed() < Duration::from_millis(1800)
        {
            std::thread::sleep(Duration::from_millis(10));
        }
        if self.pending.load(Ordering::Acquire) != 0 {
            eprintln!("サインアウトの保存を終了までに確認できませんでした");
        }
    }
}

pub(super) struct Keep {
    epoch: Arc<AtomicU64>,
    generation: u64,
    saved_host: Arc<std::sync::RwLock<Option<String>>>,
    store: Arc<dyn Store>,
    // 確認の時間切れ後にもOS側の書き込みが残る。次のサインアウトが必ず最後になるようにする。
    writes: Arc<Mutex<()>>,
    stage: Option<Stage>,
    limits: Value,
    unavailable: bool,
    first_poll: bool,
    leaving: Option<Arc<Account>>,
}
impl Default for Keep {
    fn default() -> Self {
        #[cfg(test)]
        let store = Arc::new(super::keep_tests::Memory::default());
        #[cfg(not(test))]
        let store = Arc::new(Vault);
        Self::new(store)
    }
}

pub(super) async fn left(old: &Account) -> bool {
    matches!(
        timeout(
            Duration::from_secs(8),
            old.post(json!({"action":"signout"}))
        )
        .await,
        Ok(Ok(_) | Err(broker::SIGNED_OUT))
    )
}
impl Keep {
    pub(super) fn new(store: Arc<dyn Store>) -> Self {
        Self {
            store,
            epoch: Arc::default(),
            generation: 0,
            saved_host: Arc::default(),
            writes: Arc::new(Mutex::new(())),
            stage: None,
            limits: Value::Null,
            unavailable: false,
            first_poll: false,
            leaving: None,
        }
    }
    pub(super) fn departures(&self) -> Departures {
        Departures {
            store: self.store.clone(),
            writes: self.writes.clone(),
            epoch: self.epoch.clone(),
            pending: Arc::default(),
            saved_host: self.saved_host.clone(),
        }
    }
    pub(super) fn kept(&self) -> bool {
        self.stage == Some(Stage::Kept)
    }
    pub(super) fn warning(&self) -> bool {
        self.unavailable
    }
    pub(super) fn end_on_exit(&self, sharing: bool) -> bool {
        sharing || !self.kept()
    }
    pub(super) fn info(&self, a: &Account) -> Value {
        json!({"kept":self.kept(),"host":a.id(),"noVault":self.warning()})
    }
    fn failed(&mut self) {
        self.unavailable = true;
        eprintln!("PCのサインイン保管場所を使えませんでした");
    }
    async fn save(&mut self, a: &Account, stage: Stage) -> Result<(), ()> {
        let record = Record {
            v: 1,
            state: stage,
            host: a.id(),
            proof: a.proof(),
            limits: serde_json::from_value(self.limits.clone()).map_err(|_| ())?,
        };
        let mut bytes = Zeroizing::new(Vec::with_capacity(512));
        serde_json::to_writer(&mut *bytes, &record).map_err(|_| ())?;
        let store = self.store.clone();
        let order = self.writes.clone().lock_owned().await;
        let epoch = self.epoch.clone();
        let generation = self.generation;
        let id = a.id().to_owned();
        let saved_host = self.saved_host.clone();
        let saved = tokio::task::spawn_blocking(move || -> Result<bool, ()> {
            let _order = order;
            if epoch.load(Ordering::Acquire) != generation {
                return Ok(false);
            }
            if stage == Stage::Kept {
                if let Some(existing) = store.read()? {
                    let row = serde_json::from_slice::<Record>(&existing).map_err(|_| ())?;
                    if row.host != id || row.state == Stage::Leaving {
                        return Ok(false);
                    }
                }
            }
            store.write(&bytes)?;
            *saved_host.write().unwrap() = Some(id);
            Ok(true)
        })
        .await
        .map_err(|_| ())??;
        if !saved {
            return Ok(());
        }
        self.stage = Some(stage);
        if stage == Stage::Pending {
            self.leaving = None;
        }
        Ok(())
    }
    async fn erase(&mut self) {
        if !self.try_erase().await {
            self.failed();
        }
    }
    async fn try_erase(&mut self) -> bool {
        self.stage = None;
        self.leaving = None;
        let store = self.store.clone();
        let order = self.writes.clone().lock_owned().await;
        let id = self.saved_host.write().unwrap().take();
        matches!(
            tokio::task::spawn_blocking(move || {
                let _order = order;
                if let Some(expected) = id {
                    if let Some(data) = store.read()? {
                        let row = serde_json::from_slice::<Record>(&data).map_err(|_| ())?;
                        if row.host != expected {
                            return Ok(());
                        }
                    }
                }
                erase_checked(store.as_ref())
            })
            .await,
            Ok(Ok(()))
        )
    }
    pub(super) async fn discard(&mut self) {
        if matches!(self.stage, Some(Stage::Kept | Stage::Pending)) {
            self.erase().await
        }
        self.first_poll = false;
    }
    pub(super) async fn restore(&mut self, policy: &Policy) -> Option<Arc<Account>> {
        let store = self.store.clone();
        let read = tokio::task::spawn_blocking(move || store.read());
        let bytes = match timeout(Duration::from_secs(20), read).await {
            Ok(Ok(Ok(data))) => data?,
            _ => {
                self.failed();
                return None;
            }
        };
        let Ok(row) = serde_json::from_slice::<Record>(&bytes) else {
            self.failed();
            return None;
        };
        if row.v != 1
            || !valid_id(row.host)
            || row.proof.len() != 43
            || !row
                .proof
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        {
            self.failed();
            return None;
        }
        *self.saved_host.write().unwrap() = Some(row.host.into());
        if row.state == Stage::Pending {
            self.erase().await;
            return None;
        }
        let Ok(account) = Account::from_parts(row.host.into(), Zeroizing::new(row.proof.into()))
        else {
            self.failed();
            return None;
        };
        let account = Arc::new(account);
        self.stage = Some(row.state);
        self.limits = json!(row.limits);
        if row.state == Stage::Leaving {
            account.on_end(|| {});
            self.leaving = Some(account);
            return None;
        }
        policy.restore(&row.limits);
        self.first_poll = true;
        Some(account)
    }
    // 世代を進められるのは新しいサインインの開始時だけ。遅れて届いた確定の返事には進めさせない。
    pub(super) fn begin_login(&mut self) {
        self.generation = self.epoch.load(Ordering::Acquire);
    }
    pub(super) async fn confirm(&mut self, a: &Account, limits: &Value) -> LinkResult<()> {
        if self.generation != self.epoch.load(Ordering::Acquire) {
            return Ok(());
        }
        self.retry_leave().await;
        if self.unavailable {
            return Ok(());
        }
        self.limits = limits.clone();
        if self.save(a, Stage::Pending).await.is_err() {
            self.failed();
            return Ok(());
        }
        if self.generation != self.epoch.load(Ordering::Acquire) {
            return Ok(());
        }
        self.request(a).await
    }
    async fn request(&mut self, a: &Account) -> LinkResult<()> {
        match a.post(json!({"action":"keep"})).await {
            Ok(v) if v["kept"] == true => self.promote(a).await,
            Err(broker::SIGNED_OUT) => return Err(broker::SIGNED_OUT),
            // 不達なら次の明示的な false で再試行。確定済みの保管を断りだけで消さない。
            Err(DENIED) if !self.kept() => self.erase().await,
            _ => {}
        }
        Ok(())
    }
    async fn promote(&mut self, a: &Account) {
        if !self.kept() && self.save(a, Stage::Kept).await.is_err() {
            self.failed();
            self.erase().await;
        }
    }
    pub(super) async fn sync(&mut self, a: &Account, reply: &Value) -> LinkResult<()> {
        if !matches!(self.stage, Some(Stage::Pending | Stage::Kept)) {
            return Ok(());
        }
        if !reply["limits"].is_null() && (self.limits != reply["limits"] || self.unavailable) {
            self.limits = reply["limits"].clone();
            if self.kept() {
                if self.save(a, Stage::Kept).await.is_err() {
                    // 古い制限では復元しない。この起動では保持を続け、次の確認で保存を再試行する。
                    self.failed();
                    self.erase().await;
                    self.stage = Some(Stage::Kept);
                    return Ok(());
                }
                self.unavailable = false;
            }
        }
        match reply["kept"].as_bool() {
            Some(false) => self.request(a).await?,
            Some(true) => self.promote(a).await,
            None => {}
        }
        Ok(())
    }
    pub(super) async fn poll(&mut self, a: &Account) -> LinkResult<Value> {
        let poll = || a.post(json!({"action":"poll"}));
        let mut reply = poll().await.map_err(|e| self.poll_error(e))?;
        if self.first_poll && matches!(reply["phase"].as_str(), Some("live" | "preparing")) {
            a.post(json!({"action":"stop"}))
                .await
                .map_err(|e| self.poll_error(e))?;
            reply = poll().await.map_err(|e| self.poll_error(e))?;
        }
        if reply["phase"] == "paired" && reply["closing"] != true {
            self.first_poll = false
        }
        Ok(reply)
    }
    fn poll_error(&self, err: &'static str) -> &'static str {
        if self.kept() && err != broker::SIGNED_OUT {
            OFFLINE
        } else {
            err
        }
    }
    pub(super) fn leaving(&self) -> Option<Arc<Account>> {
        self.leaving.clone()
    }
    pub(super) async fn finish_leave(&mut self, old: &Arc<Account>) {
        if self.stage == Some(Stage::Leaving)
            && self.leaving.as_ref().is_some_and(|a| Arc::ptr_eq(a, old))
        {
            self.erase().await;
        }
    }
    pub(super) async fn retry_leave(&mut self) {
        if let Some(old) = self.leaving() {
            if left(&old).await {
                self.finish_leave(&old).await
            }
        }
    }
    #[cfg(test)]
    pub(super) async fn signout(&mut self, a: &Arc<Account>) -> LinkResult<()> {
        let marked = self.departures().mark(None).await.unwrap_or(Err(()));
        self.complete_signout(Some(a), marked).await
    }
    pub(super) async fn complete_signout(
        &mut self,
        current: Option<&Arc<Account>>,
        marked: Marked,
    ) -> LinkResult<()> {
        self.first_poll = false;
        self.stage = None;
        self.leaving = None;
        let Ok(stored) = marked else {
            if let Some(a) = current {
                let _ = left(a).await;
            }
            self.failed();
            return Err(VAULT_ERROR);
        };
        let Some(old) = stored else {
            return match current {
                Some(a) if !left(a).await => Err(OFFLINE),
                _ => Ok(()),
            };
        };
        // 読めなかった起動のあとで保管庫が戻った場合は、古い登録にも知らせる。
        let mut other_failed = false;
        let a = match current {
            Some(a) if a.id() == old.id() => a,
            Some(a) => {
                other_failed = !left(a).await;
                &old
            }
            None => &old,
        };
        *self.saved_host.write().unwrap() = Some(old.id().into());
        self.stage = Some(Stage::Leaving);
        self.leaving = Some(a.clone());
        match a.post(json!({"action":"signout"})).await {
            Ok(_) | Err(broker::SIGNED_OUT) => {
                if !self.try_erase().await {
                    self.failed();
                    return Err(VAULT_ERROR);
                }
                if other_failed {
                    Err(OFFLINE)
                } else {
                    Ok(())
                }
            }
            Err(e) => Err(e),
        }
    }
}
