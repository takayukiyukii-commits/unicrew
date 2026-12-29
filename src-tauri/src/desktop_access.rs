//! 初回起動の扱いはメイン画面の作成前に固定する。登録の保管は owned_link::keep が担当する。
//! 既存の端末接続が返す番号一致と本人確定の両方が必要。画面側から認可を設定する命令は持たない。
use crate::owned_link::OwnerState;
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Write},
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        OnceLock, RwLock,
    },
    time::Instant,
};
use tauri::{ipc::Invoke, AppHandle, Manager, WebviewWindow};

const MODE: &str = "desktop-access-v1";
const DENIED: &str = "DESKTOP_SIGN_IN_REQUIRED";
// 新しい PC に UNIHUB のサインインを求めるか。UNIHUB が全員の受付を始めるまでは、求めると誰も先へ進めないので false。
// 受付を始める版で true にする（画面の側は lib/office/link-trial.ts。そろっているかは tests/link-trial.test.tsx が見る）。
// false の版で使い始めた PC は「前から使っている PC」と記録するので、true の版に更新した後も、サインインを求められない。
const NEW_PC_SIGNS_IN: bool = false;
// 通常の10分ごとのポーリングと通信再試行2回分。サーバーの期限は越えない。
const FRESH_MS: u64 = 12 * 60_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    Existing,
    Required,
}

fn read_mode(path: &Path) -> io::Result<Mode> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.len() > 32 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    match fs::read(path)?.as_slice() {
        b"required-v1\n" => Ok(Mode::Required),
        b"existing-v1\n" => Ok(Mode::Existing),
        _ => Err(io::ErrorKind::InvalidData.into()),
    }
}

// 使用歴は更新前の保存先の有無だけを確認。会話・Cookie・ログイン情報を開かない。
fn previous_use(local: &Path, data: &Path, webkit: Option<&Path>) -> io::Result<bool> {
    for (dir, suffix) in [
        (data.join("threads"), ".json"),
        (data.join("threads-backup"), ".json"),
        (
            local.join("EBWebView/Default/Local Storage/leveldb"),
            "CURRENT",
        ),
        (local.join("localstorage"), ".localstorage"),
        (local.join("LocalStorage"), ".localstorage"),
    ] {
        match fs::read_dir(dir) {
            Ok(items) => {
                for entry in items {
                    let entry = entry?;
                    if entry.file_name().to_string_lossy().ends_with(suffix)
                        && entry.file_type()?.is_file()
                        && entry.metadata()?.len() > 0
                    {
                        return Ok(true);
                    }
                }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(e),
        }
    }
    if let Some(root) = webkit {
        for folder in ["WebsiteData/Default", "WebsiteData/LocalStorage"] {
            match fs::read_dir(root.join(folder)) {
                Ok(mut rows) => {
                    if rows.next().transpose()?.is_some() {
                        return Ok(true);
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::NotFound => (),
                Err(e) => return Err(e),
            }
        }
    }
    Ok(false)
}

fn choose(
    local: &Path,
    data: &Path,
    webkit: Option<&Path>,
    new_pc_signs_in: bool,
) -> io::Result<Mode> {
    let path = local.join(MODE);
    let repair = match read_mode(&path) {
        Ok(mode) => return Ok(mode),
        Err(e) if e.kind() == io::ErrorKind::NotFound => false,
        // 壊れた通常ファイルだけを置換する。リンク・別用途のディレクトリや権限エラーには触れない。
        Err(e)
            if e.kind() == io::ErrorKind::InvalidData && fs::symlink_metadata(&path)?.is_file() =>
        {
            true
        }
        Err(e) => return Err(e),
    };
    let previous = !new_pc_signs_in || (!repair && previous_use(local, data, webkit)?);
    fs::create_dir_all(local)?;
    let mut draft = tempfile::NamedTempFile::new_in(local)?;
    draft.write_all(if previous {
        b"existing-v1\n"
    } else {
        b"required-v1\n"
    })?;
    draft.as_file().sync_all()?;
    if repair {
        match read_mode(&path) {
            Ok(_) => (),
            Err(e)
                if e.kind() == io::ErrorKind::InvalidData
                    && fs::symlink_metadata(&path)?.is_file() =>
            {
                draft.persist(&path).map_err(|e| e.error)?;
            }
            Err(e) => return Err(e),
        }
    } else if let Err(e) = draft.persist_noclobber(&path) {
        // 同時起動時は、先に書き終えた方で決めたモードに従う。
        if e.error.kind() != io::ErrorKind::AlreadyExists {
            return Err(e.error);
        }
    }
    read_mode(&path)
}

pub(crate) struct Gate {
    checking: AtomicBool,
    kept: AtomicBool,
    removed: AtomicBool,
    current: RwLock<Option<String>>,
    mode: OnceLock<Mode>,
    relay_initialized: OnceLock<()>,
    start: Instant,
    until: AtomicU64,
    wall: AtomicU64,
}

impl Default for Gate {
    fn default() -> Self {
        Self {
            checking: AtomicBool::new(false),
            kept: AtomicBool::new(false),
            removed: AtomicBool::new(false),
            current: RwLock::new(None),
            mode: OnceLock::new(),
            relay_initialized: OnceLock::new(),
            start: Instant::now(),
            until: AtomicU64::new(0),
            wall: AtomicU64::new(0),
        }
    }
}

fn utc_ms() -> u64 {
    chrono::Utc::now().timestamp_millis().max(0) as u64
}

impl Gate {
    pub(crate) fn may_show_on_second_launch(&self, asking: bool) -> bool {
        // 初期化失敗の案内は非同期。閉じて終了するまで、未確定の設定で窓を開かない。
        // 本人の確認前でも、設定が読めた PC にはサインイン用の窓を出せる。
        !asking && self.mode.get().is_some()
    }

    pub(crate) fn initialize(&self, app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
        let local = app.path().app_local_data_dir()?;
        let data = app.path().app_data_dir()?;
        #[cfg(target_os = "macos")]
        let webkit = Some(
            app.path()
                .home_dir()?
                .join("Library/WebKit")
                .join(&app.config().identifier),
        );
        #[cfg(not(target_os = "macos"))]
        let webkit: Option<std::path::PathBuf> = None;
        let mode = choose(&local, &data, webkit.as_deref(), NEW_PC_SIGNS_IN).map_err(|_| {
            "UNICREWの起動設定を確認できません。保存先の読み書きを確認してください。"
        })?;
        self.mode
            .set(mode)
            .map_err(|_| "DESKTOP_ACCESS_INITIALIZED")?;
        self.checking.store(true, Ordering::Release);
        Ok(())
    }

    // 既存PCは従来の起動時、新規PCは確定後だけ以前の接続設定を復元する。
    pub(crate) fn restore_relay(&self, app: &AppHandle) {
        if self.open() {
            self.relay_initialized.get_or_init(|| {
                crate::remote_relay::app::start_if_enabled(
                    app,
                    &app.state::<crate::remote_relay::app::RelayState>(),
                );
            });
        }
    }

    fn elapsed(&self) -> u64 {
        self.start.elapsed().as_millis() as u64
    }

    fn left(&self, now: u64, elapsed: u64) -> u64 {
        self.until
            .load(Ordering::Acquire)
            .saturating_sub(elapsed)
            .min(self.wall.load(Ordering::Acquire).saturating_sub(now))
    }

    pub(crate) fn open(&self) -> bool {
        !self.checking()
            && (self.mode.get() == Some(&Mode::Existing)
                || (!self.removed.load(Ordering::Acquire)
                    && (self.kept.load(Ordering::Acquire)
                        || self.left(utc_ms(), self.elapsed()) > 0)))
    }

    pub(crate) fn checking(&self) -> bool {
        self.checking.load(Ordering::Acquire)
    }
    pub(crate) fn ready(&self) {
        self.checking.store(false, Ordering::Release);
    }
    pub(crate) fn bind(&self, host: &str) {
        *self.current.write().unwrap() = Some(host.into());
        self.removed.store(false, Ordering::Release);
    }
    pub(crate) fn is_kept(&self) -> bool { self.kept.load(Ordering::Acquire) }
    pub(crate) fn keep(&self) {
        self.kept.store(true, Ordering::Release);
    }
    pub(crate) fn forget(&self, removed: bool) {
        self.removed.store(removed, Ordering::Release);
        self.lock();
        self.kept.store(false, Ordering::Release);
    }
    // 取り消しは処理中の共有や通信のロックを待たない。古い登録の遅れた返事を除く。
    pub(crate) fn revoke(&self, host: &str) -> bool {
        let mut current = self.current.write().unwrap();
        if current.as_deref() != Some(host) {
            return false;
        }
        *current = None;
        self.forget(true);
        true
    }
    pub(crate) fn signout(&self) {
        let mut current = self.current.write().unwrap();
        *current = None;
        self.forget(false);
    }

    pub(crate) fn lock(&self) {
        self.until.store(0, Ordering::Release);
        self.wall.store(0, Ordering::Release);
    }

    pub(crate) fn paired(&self, accepted: bool, reply: &Value) {
        let expires = reply["expires"]
            .as_str()
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .and_then(|date| u64::try_from(date.timestamp_millis()).ok());
        let now = utc_ms();
        let Some(end) = expires.filter(|end| {
            *end > now
                && accepted
                && matches!(
                    reply["phase"].as_str(),
                    Some("paired" | "live" | "preparing")
                )
                && reply["closing"] != true
        }) else {
            self.lock();
            return;
        };
        let ttl = FRESH_MS.min(end - now);
        self.wall.store(now + ttl, Ordering::Release);
        self.until.store(self.elapsed() + ttl, Ordering::Release);
    }

    fn snapshot(&self) -> Value {
        if self.checking() {
            return json!({"mode":"checking"});
        }
        let existing = self.mode.get() == Some(&Mode::Existing);
        if self.removed.load(Ordering::Acquire) {
            return json!({"mode":if existing {"existing"} else {"required"},"signedOut":true});
        }
        if self.kept.load(Ordering::Acquire) {
            return if existing {
                json!({"mode":"kept","existing":true})
            } else {
                json!({"mode":"kept"})
            };
        }
        if existing {
            return json!({"mode":"existing"});
        }
        let left = self.left(utc_ms(), self.elapsed());
        if left == 0 {
            json!({"mode":"required"})
        } else {
            json!({"mode":"active","remainingMs":left})
        }
    }
}

#[tauri::command]
pub(crate) fn desktop_access(
    window: WebviewWindow,
    state: tauri::State<'_, OwnerState>,
) -> Result<Value, &'static str> {
    if window.label() != "main" {
        return Err(DENIED);
    }
    Ok(state.desktop.snapshot())
}

// 未ログイン時に一般コマンドを通さない。終了と未保存データの退避は引き続き可能にする。
fn permitted(command: &str, open: bool) -> bool {
    open || matches!(
        command,
        "desktop_access"
            | "set_ui_locale"
            | "owner_link"
            | "agent_stop"
            | "pty_kill"
            | "project_action_stop"
            | "api_stop"
            | "mcp_app_cancel"
            | "browser_auth_stop"
            | "threads_flush"
            | "answer_editor_quit"
            | "answer_tray_quit"
            | "quit_from_shortcut"
            | "quit_risks"
    )
}

pub(crate) fn guard(
    dispatch: impl Fn(Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    move |request| {
        let open = request
            .message
            .webview()
            .state::<OwnerState>()
            .desktop
            .open();
        if !permitted(request.message.command(), open) {
            request.resolver.reject(DENIED);
            return true;
        }
        dispatch(request)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn second_launch_waits_for_startup_but_allows_the_required_sign_in_window() {
        let gate = Gate::default();
        // 初期化に失敗した小窓が開いている間は mode が決まらない。
        assert!(!gate.may_show_on_second_launch(false));
        gate.mode.set(Mode::Required).unwrap();
        assert!(!gate.open());
        assert!(gate.may_show_on_second_launch(false));
        assert!(!gate.may_show_on_second_launch(true));
        let existing = Gate::default();
        existing.mode.set(Mode::Existing).unwrap();
        assert!(existing.may_show_on_second_launch(false));
        assert!(!existing.may_show_on_second_launch(true));
    }

    #[test]
    fn second_launch_brings_kept_pc_to_front() {
        let gate = Gate::default();
        gate.mode.set(Mode::Required).unwrap();
        gate.bind("pc");
        gate.keep();
        gate.ready();
        assert!(gate.open() && gate.may_show_on_second_launch(false));
        assert!(!gate.may_show_on_second_launch(true));
    }

    #[test]
    fn second_launch_during_signout_shows_only_login() {
        let gate = Gate::default();
        gate.mode.set(Mode::Required).unwrap();
        gate.bind("pc");
        gate.keep();
        // 保管庫を leaving に書き換える直前。通信の終了を待たず手元は施錠済み。
        gate.signout();
        assert!(gate.may_show_on_second_launch(false));
        assert_eq!(gate.snapshot()["mode"], "required");
        assert!(!gate.open());
    }

    #[test]
    fn second_launch_after_unreadable_vault_shows_only_login() {
        let gate = Gate::default();
        gate.mode.set(Mode::Required).unwrap();
        gate.checking.store(true, Ordering::Release);
        assert_eq!(gate.snapshot()["mode"], "checking");
        // 設定自体は読めている。保管庫から復元できず、登録を結ばずに確認を終える。
        gate.ready();
        assert!(gate.may_show_on_second_launch(false));
        assert_eq!(gate.snapshot()["mode"], "required");
        assert!(!gate.open());
    }

    #[test]
    fn first_boot_is_sticky_before_webview_and_after_relaunch() {
        let dir = tempfile::tempdir().unwrap();
        let local = dir.path().join("local");
        let roaming = dir.path().join("data");
        assert_eq!(choose(&local, &roaming, None, true).unwrap(), Mode::Required);
        fs::create_dir_all(roaming.join("threads")).unwrap();
        fs::write(roaming.join("threads/previous.json"), b"{}").unwrap();
        assert_eq!(choose(&local, &roaming, None, true).unwrap(), Mode::Required);
        // 更新前の会話があっても、破損を理由にサインイン不要へ戻してはならない。
        for damaged in [b"".as_slice(), b"broken", &[b'x'; 80]] {
            fs::write(local.join(MODE), damaged).unwrap();
            assert_eq!(choose(&local, &roaming, None, true).unwrap(), Mode::Required);
            assert_eq!(fs::read(local.join(MODE)).unwrap(), b"required-v1\n");
            assert_eq!(fs::read_dir(&local).unwrap().count(), 1);
            assert_eq!(
                fs::read(roaming.join("threads/previous.json")).unwrap(),
                b"{}"
            );
        }
    }

    #[test]
    fn new_pc_starts_without_sign_in_until_unihub_opens_to_everyone() {
        // 受付を始める前の版。何も無い PC でも、最初の起動からサインインなしで使える。
        const { assert!(!NEW_PC_SIGNS_IN) };
        let dir = tempfile::tempdir().unwrap();
        let (local, roaming) = (dir.path().join("local"), dir.path().join("data"));
        assert_eq!(choose(&local, &roaming, None, NEW_PC_SIGNS_IN).unwrap(), Mode::Existing);
        assert_eq!(fs::read(local.join(MODE)).unwrap(), b"existing-v1\n");
        let gate = Gate::default();
        gate.mode.set(Mode::Existing).unwrap();
        assert!(gate.open());
        assert_eq!(gate.snapshot(), json!({"mode":"existing"}));
        // 記録が壊れても閉め出さない。
        fs::write(local.join(MODE), b"broken").unwrap();
        assert_eq!(choose(&local, &roaming, None, NEW_PC_SIGNS_IN).unwrap(), Mode::Existing);
        // 受付を始める版に更新しても、いま使っている人にサインインを求めない。
        assert_eq!(choose(&local, &roaming, None, true).unwrap(), Mode::Existing);
        // 受付を始めた版で決まった扱いは、この版でも変えない。
        let other = dir.path().join("other");
        assert_eq!(choose(&other, &roaming, None, true).unwrap(), Mode::Required);
        assert_eq!(choose(&other, &roaming, None, NEW_PC_SIGNS_IN).unwrap(), Mode::Required);
    }

    #[test]
    fn never_replace_directory_or_link_when_repairing_marker() {
        let dir = tempfile::tempdir().unwrap();
        let local = dir.path();
        let target = local.join(MODE);
        fs::create_dir(&target).unwrap();
        for signs_in in [true, false] {
            assert!(choose(local, local, None, signs_in).is_err());
            assert!(target.is_dir());
        }
        #[cfg(unix)]
        {
            let separate = tempfile::tempdir().unwrap();
            let original = separate.path().join("original");
            fs::write(&original, b"broken").unwrap();
            std::os::unix::fs::symlink(&original, separate.path().join(MODE)).unwrap();
            for signs_in in [true, false] {
                assert!(choose(separate.path(), local, None, signs_in).is_err());
                assert_eq!(fs::read(&original).unwrap(), b"broken");
            }
        }
    }

    #[test]
    fn prior_use_survives_without_modifying_threads_or_webview_storage() {
        for path in [
            "data/threads/one.json",
            "local/EBWebView/Default/Local Storage/leveldb/CURRENT",
            "local/localstorage/app.localstorage",
            "webkit/WebsiteData/Default/file",
        ] {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path();
            let evidence = root.join(path);
            fs::create_dir_all(evidence.parent().unwrap()).unwrap();
            fs::write(&evidence, b"prior").unwrap();
            let choose_mode = || {
                choose(
                    &root.join("local"),
                    &root.join("data"),
                    Some(&root.join("webkit")),
                    true,
                )
                .unwrap()
            };
            assert_eq!(choose_mode(), Mode::Existing);
            assert_eq!(fs::read(&evidence).unwrap(), b"prior");
            fs::remove_file(evidence).unwrap();
            assert_eq!(choose_mode(), Mode::Existing);
        }
    }

    #[test]
    fn native_access_requires_confirmation_and_a_fresh_session() {
        let gate = Gate::default();
        gate.mode.set(Mode::Required).unwrap();
        let future = (chrono::Utc::now() + chrono::Duration::hours(12)).to_rfc3339();
        let paired = json!({"phase":"paired","expires":future});
        assert!(!gate.open());
        gate.paired(false, &paired);
        assert!(!gate.open());
        for bad in [
            json!({"phase":"new","expires":future}),
            json!({"phase":"matched","expires":future}),
            json!({"phase":"paired","expires":future,"closing":true}),
            json!({"phase":"live"}),
            json!({"phase":"paired","expires":"2000-01-01T00:00:00Z"}),
        ] {
            gate.paired(true, &bad);
            assert!(!gate.open());
        }
        for phase in ["paired", "preparing", "live"] {
            gate.paired(true, &json!({"phase":phase,"expires":future}));
            assert_eq!(gate.snapshot()["mode"], "active");
            assert!(gate.open());
            assert_eq!(gate.left(utc_ms() + FRESH_MS, 0), 0);
            assert_eq!(gate.left(0, gate.elapsed() + FRESH_MS), 0);
            gate.lock();
            assert_eq!(gate.snapshot()["mode"], "required");
            assert!(!gate.open());
        }
        let end = utc_ms() + 60_000;
        let expires = chrono::DateTime::from_timestamp_millis(end as i64).unwrap();
        gate.paired(
            true,
            &json!({"phase":"paired","expires":expires.to_rfc3339()}),
        );
        assert!(gate.left(end - 1, 0) > 0);
        assert_eq!(gate.left(end, 0), 0);
        let again = Gate::default();
        again.mode.set(Mode::Required).unwrap();
        assert!(!again.open());
    }

    #[test]
    fn no_general_invoke_before_login_but_stop_and_flush_still_work() {
        for cmd in [
            "agent_start",
            "agent_send",
            "agent_send_review",
            "agent_permission_response",
            "conversation_tool_answer",
            "threads_load_all",
            "thread_delete",
            "pty_spawn",
            "api_start",
            "open_web_page",
            "project_action_start",
            "owner_link_reply",
            "remote_relay_share",
            "unknown",
        ] {
            assert!(!permitted(cmd, false));
            assert!(permitted(cmd, true));
        }
        for cmd in [
            "desktop_access",
            "owner_link",
            "agent_stop",
            "threads_flush",
        ] {
            assert!(permitted(cmd, false));
        }
        let legacy = Gate::default();
        legacy.mode.set(Mode::Existing).unwrap();
        legacy.lock();
        assert!(legacy.open());
    }
}

#[cfg(test)]
#[test]
fn kept_survives_closing_and_only_existing_stays_open_after_logout() {
    for mode in [Mode::Required, Mode::Existing] {
        let gate = Gate::default();
        gate.mode.set(mode).unwrap();
        gate.keep();
        gate.paired(true, &json!({"phase":"paired","closing":true}));
        gate.lock();
        assert!(gate.open());
        assert_eq!(gate.snapshot()["mode"], "kept");
        gate.forget(true);
        assert_eq!(gate.open(), mode == Mode::Existing);
        assert_eq!(gate.snapshot()["signedOut"], true);
    }
}
