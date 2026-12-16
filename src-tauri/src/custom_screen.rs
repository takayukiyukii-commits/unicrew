//! 自分で組み立てた画面で UNICREW を開く（追補655）。
//! 組み立て済みのフォルダの写しを取り、開くたびに「元の画面／自分の画面」を聞く。閉じた・答えがない・写しがおかしいときは元の画面。
//! 選んだ画面は UNICREW と同じことが全部できる（Tauri は画面に命令を一部だけ渡せない）。だから、URL は選べない・
//! 写しは後から変わらない・元の画面へ必ず戻れる、の3つで守る。
//! T3 Code の custom frontends は考え方だけを参照した（コードは写していない）。
#![cfg_attr(not(windows), allow(dead_code))]

// 窓を使う試験（conversation_window_tests.rs）がこのファイルだけを取り込むので、crate:: ではなく super:: で指す。
use super::cli_command::{installed_build, note, write_atomic};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::{App, AppHandle, Assets, Manager, WebviewWindow, Wry};

const DIR: &str = "custom-screen";
const RECORD: &str = "current.json";
const STAGING: &str = "staging";
const MARK: &str = "unicrew-screen.json";
const INDEX: &str = "/index.html";
const FORMAT: u32 = 1;
const VERSION: &str = env!("CARGO_PKG_VERSION");

struct Limits {
    files: usize,
    file: u64,
    total: u64,
}
const LIMITS: Limits = Limits { files: 5_000, file: 64 * 1024 * 1024, total: 300 * 1024 * 1024 };

/// 使える画面の記録。写しは `<digest>` という名前のフォルダに置く。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct Record {
    format: u32,
    /// 画面と本体の命令は同じ版でしか合わないので、完全に一致するときだけ使う。
    app_version: String,
    /// 起動のときに聞く言語。本体は画面が出るまで言語を知らないので、選んだときの言語を残す。
    english: bool,
    /// 設定に見せるだけで、読みには使わない。
    source: String,
    digest: String,
    files: BTreeMap<String, FileMark>,
    /// 使えない理由を、もう知らせたか。
    noticed: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct FileMark {
    sha256: String,
    size: u64,
}

#[derive(Debug, PartialEq)]
enum Reject {
    NoIndex,
    BadMark,
    OtherVersion(String),
    Link,
    Outside,
    Own,
    TooMany,
    TooBig,
    Unreadable,
    Changed,
}

impl Reject {
    /// 画面に渡す短い符号（lib/custom-screen.ts が文に変える）。
    fn code(&self) -> String {
        match self {
            Self::NoIndex => "noIndex",
            Self::BadMark => "mark",
            Self::OtherVersion(theirs) => return format!("version:{theirs}"),
            Self::Link => "link",
            Self::Outside => "outside",
            Self::Own => "own",
            Self::TooMany | Self::TooBig => "size",
            Self::Unreadable | Self::Changed => "read",
        }
        .into()
    }
}

fn unreadable<E>(_: E) -> Reject {
    Reject::Unreadable
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn is_digest(name: &str) -> bool {
    name.len() == 64 && name.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

// ── 調べて写す・確かめる（窓も Tauri も使わない） ───────────────────

/// リンクとジャンクションをたどらずに調べる。選んだフォルダの外の物を写さないため。
fn plain(path: &Path) -> Result<std::fs::Metadata, Reject> {
    let meta = std::fs::symlink_metadata(path).map_err(unreadable)?;
    #[cfg(windows)]
    let linked = {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        meta.file_attributes() & REPARSE_POINT != 0
    };
    #[cfg(not(windows))]
    let linked = meta.file_type().is_symlink();
    if linked {
        return Err(Reject::Link);
    }
    if meta.is_dir() || meta.is_file() {
        Ok(meta)
    } else {
        Err(Reject::Unreadable)
    }
}

/// UNICREW の画面として組み立てた物で、同じ版か。大きなフォルダを間違えて選んでも、写す前にここで断る。
fn check_mark(dir: &Path, version: &str) -> Result<(), Reject> {
    #[derive(Deserialize)]
    struct Mark {
        format: u32,
        version: String,
    }
    match plain(&dir.join("index.html")) {
        Ok(meta) if meta.is_file() => {}
        Err(Reject::Link) => return Err(Reject::Link),
        _ => return Err(Reject::NoIndex),
    }
    let path = dir.join(MARK);
    let small = plain(&path).is_ok_and(|meta| meta.is_file() && meta.len() <= 4096);
    let mark: Mark = small
        .then(|| std::fs::read(&path).ok())
        .flatten()
        .and_then(|body| serde_json::from_slice(&body).ok())
        .ok_or(Reject::BadMark)?;
    // 版の文字は画面の文に入るので、版らしい形だけを通す。
    let shaped = (1..=32).contains(&mark.version.len())
        && mark.version.bytes().all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b));
    if mark.format != FORMAT || !shaped {
        return Err(Reject::BadMark);
    }
    if mark.version != version {
        return Err(Reject::OtherVersion(mark.version));
    }
    Ok(())
}

/// 外のサイトの台本を読む HTML か。読んでいると、写しを変えなくても中身が外から変わり、UNICREW と同じ力を持ってしまう。
fn loads_outside(html: &str) -> bool {
    static OUTSIDE: OnceLock<regex::Regex> = OnceLock::new();
    OUTSIDE
        .get_or_init(|| {
            regex::Regex::new(r#"(?is)<(?:script|base)\b[^>]*?[\s"'/](?:src|href)\s*=\s*["']?\s*(?:[a-z][a-z0-9+.-]*:)?//"#)
                .expect("fixed pattern")
        })
        .is_match(html)
}

fn digest(files: &BTreeMap<String, FileMark>) -> String {
    let mut all = Sha256::new();
    for (name, mark) in files {
        all.update(format!("{name}\0{}\n", mark.sha256));
    }
    hex(&all.finalize())
}

/// フォルダを調べながら一時の場所へ写す。指紋は写した中身そのものから作る。
fn inspect_and_copy(from: &Path, staging: &Path, version: &str, limits: &Limits) -> Result<BTreeMap<String, FileMark>, Reject> {
    use std::io::{Read, Write};
    plain(from)?;
    check_mark(from, version)?;
    if staging.exists() {
        std::fs::remove_dir_all(staging).map_err(unreadable)?;
    }
    let mut files = BTreeMap::new();
    let mut total = 0u64;
    let mut buffer = vec![0u8; 256 * 1024];
    let mut dirs = vec![(from.to_path_buf(), staging.to_path_buf(), String::new())];
    while let Some((dir, to, at)) = dirs.pop() {
        std::fs::create_dir_all(&to).map_err(unreadable)?;
        for entry in std::fs::read_dir(&dir).map_err(unreadable)? {
            let entry = entry.map_err(unreadable)?;
            let name = entry.file_name().into_string().map_err(unreadable)?;
            let key = format!("{at}/{name}");
            if plain(&entry.path())?.is_dir() {
                dirs.push((entry.path(), to.join(&name), key));
                continue;
            }
            if files.len() >= limits.files {
                return Err(Reject::TooMany);
            }
            let mut source = std::fs::File::open(entry.path()).map_err(unreadable)?;
            let mut copy = std::fs::File::create(to.join(&name)).map_err(unreadable)?;
            let mut hash = Sha256::new();
            let mut size = 0u64;
            loop {
                let n = source.read(&mut buffer).map_err(unreadable)?;
                if n == 0 {
                    break;
                }
                size += n as u64;
                total += n as u64;
                if size > limits.file || total > limits.total {
                    return Err(Reject::TooBig);
                }
                hash.update(&buffer[..n]);
                copy.write_all(&buffer[..n]).map_err(unreadable)?;
            }
            files.insert(key, FileMark { sha256: hex(&hash.finalize()), size });
        }
    }
    // 写している間に元が変わっていても、使うのは写しなので、写しのほうで確かめ直す。
    check_mark(staging, version)?;
    for name in files.keys().filter(|name| [".html", ".htm"].iter().any(|end| name.to_ascii_lowercase().ends_with(end))) {
        let body = place(staging, name).and_then(|path| std::fs::read(path).ok()).ok_or(Reject::Unreadable)?;
        if loads_outside(&String::from_utf8_lossy(&body)) {
            return Err(Reject::Outside);
        }
    }
    Ok(files)
}

/// 記録の名前（"/a/b.js"）を写しの中の場所にする。写しの外を指す名前は受けない。
fn place(dir: &Path, name: &str) -> Option<PathBuf> {
    let mut path = dir.to_path_buf();
    for part in name.strip_prefix('/')?.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.contains(['\\', ':']) {
            return None;
        }
        path.push(part);
    }
    Some(path)
}

/// 写しの1つを読む。記録と1文字でも違えば返さない。
fn read_copy(dir: &Path, name: &str, mark: &FileMark) -> Option<Vec<u8>> {
    let path = place(dir, name)?;
    let meta = plain(&path).ok()?;
    if !meta.is_file() || meta.len() != mark.size {
        return None;
    }
    let body = std::fs::read(path).ok()?;
    (hex(&Sha256::digest(&body)) == mark.sha256).then_some(body)
}

/// 開く前に、版と写しの全部を確かめる。
fn verify(root: &Path, record: &Record, version: &str) -> Result<(), Reject> {
    if record.app_version != version {
        return Err(Reject::OtherVersion(record.app_version.clone()));
    }
    if record.format != FORMAT || digest(&record.files) != record.digest || !record.files.contains_key(INDEX) {
        return Err(Reject::Changed);
    }
    let dir = root.join(&record.digest);
    let same = record.files.iter().all(|(name, mark)| read_copy(&dir, name, mark).is_some());
    same.then_some(()).ok_or(Reject::Changed)
}

fn save(root: &Path, record: &Record) -> Result<(), Reject> {
    let text = serde_json::to_string(record).map_err(unreadable)?;
    write_atomic(&root.join(RECORD), &text).map_err(unreadable)
}

/// 記録を読む。Err は、記録はあるのに読めないとき。
fn load(root: &Path) -> Result<Option<Record>, Reject> {
    match std::fs::read(root.join(RECORD)) {
        Ok(body) => serde_json::from_slice(&body).map(Some).map_err(unreadable),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(Reject::Unreadable),
    }
}

/// 一時の写しを本番の場所へ移し、最後に記録を書く。途中で失敗したら、前の記録と写しはそのまま残る。
fn commit(root: &Path, staging: &Path, record: &Record) -> Result<(), Reject> {
    let target = root.join(&record.digest);
    if verify(root, record, &record.app_version).is_err() {
        if target.exists() {
            std::fs::remove_dir_all(&target).map_err(unreadable)?;
        }
        // 写した直後は、ウイルス対策ソフトがファイルを開いていて名前を変えられないことがある。
        let moved = [0u64, 200, 800].into_iter().any(|wait| {
            std::thread::sleep(std::time::Duration::from_millis(wait));
            std::fs::rename(staging, &target).is_ok()
        });
        if !moved {
            return Err(Reject::Unreadable);
        }
    }
    save(root, record)
}

/// もう使わない写しと、途中で止まった写しを片付ける。UNICREW が付ける名前（16進64文字）のフォルダだけを消す。
fn sweep(root: &Path, keep: &[&str]) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let ours = name == STAGING || (is_digest(&name) && !keep.contains(&name.as_str()));
        if ours && plain(&entry.path()).is_ok_and(|meta| meta.is_dir()) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// 使うのをやめる。記録を先に消すので、片付けの途中で止まっても次は元の画面で開く。
fn forget(root: &Path, running: Option<&str>) -> Result<(), Reject> {
    match std::fs::remove_file(root.join(RECORD)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(Reject::Unreadable),
        _ => {}
    }
    // いま開いている画面は、まだ写しから部品を読む。残りは次に開いたときに片付ける。
    sweep(root, running.as_slice());
    Ok(())
}

/// 写しの置き場と重なるフォルダか（自分の中へ自分を写し続けないため）。
fn overlaps(from: &Path, root: &Path) -> bool {
    let real = |path: &Path| path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let (from, root) = (real(from), real(root));
    from.starts_with(&root) || root.starts_with(&from)
}

/// 危ない方のボタンを本当に押したときだけ true。×・Esc・窓を出せなかったとき（None）は、すべて false。
fn agreed(pressed: Option<&str>, risky: &str) -> bool {
    pressed == Some(risky)
}

/// 開く前の判断。Ask は聞いてよい、Tell は理由を1回だけ知らせる、Skip は黙って元の画面。記録を変えたら保存まで済ませる。
#[derive(Debug, PartialEq)]
enum Start {
    Skip,
    Ask(Record),
    Tell(Reject, bool),
}

fn before_open(root: &Path, version: &str) -> Result<Start, Reject> {
    let Some(mut record) = load(root)? else {
        sweep(root, &[]);
        return Ok(Start::Skip);
    };
    let checked = verify(root, &record, version);
    let told = record.noticed;
    if told == checked.is_ok() {
        record.noticed = checked.is_err();
        save(root, &record)?;
    }
    sweep(root, &[&record.digest]);
    Ok(match checked {
        Ok(()) => Start::Ask(record),
        Err(_) if told => Start::Skip,
        Err(why) => Start::Tell(why, record.english),
    })
}

// ── 画面の差し出し ───────────────────────────────────────────

struct Loaded {
    state: PathBuf,
    dir: PathBuf,
    digest: String,
    english: bool,
    files: BTreeMap<String, FileMark>,
}

impl Loaded {
    fn new(state: &Path, record: Record) -> Self {
        Self { state: state.into(), dir: state.join(DIR).join(&record.digest), digest: record.digest, english: record.english, files: record.files }
    }

    /// 記録の表にある名前だけを返す。頼まれた文字から場所を組み立てない。
    fn get(&self, name: &str) -> Option<Vec<u8>> {
        let body = read_copy(&self.dir, name, self.files.get(name)?);
        if body.is_none() {
            note(&self.state, &format!("custom screen: {name} no longer matches the copy"));
        }
        body
    }
}

/// 自分の画面で開くと決めたときだけ入る。入った後は、このアプリが終わるまで変わらない。
static CUSTOM: OnceLock<Loaded> = OnceLock::new();
static ASKING: AtomicBool = AtomicBool::new(false);

struct Screen {
    bundled: Box<dyn Assets<Wry>>,
    custom: &'static OnceLock<Loaded>,
}

impl Assets<Wry> for Screen {
    fn setup(&self, app: &App<Wry>) {
        self.bundled.setup(app);
    }
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        match self.custom.get() {
            // 足りない物を元の画面で補わない。2つの画面の部品が混ざると、原因の分からない壊れ方をする。
            Some(custom) => custom.get(key.as_ref()).map(Cow::Owned),
            None => self.bundled.get(key),
        }
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        match self.custom.get() {
            Some(custom) => Box::new(custom.files.keys().filter_map(|name| Some((Cow::Borrowed(name.as_str()), Cow::Owned(custom.get(name)?))))),
            None => self.bundled.iter(),
        }
    }
    fn csp_hashes(&self, html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        match self.custom.get() {
            Some(_) => Box::new(std::iter::empty()),
            None => self.bundled.csp_hashes(html_path),
        }
    }
}

/// 元の資産を取り出すあいだだけ置く空の物。
struct Blank;
impl Assets<Wry> for Blank {
    fn get(&self, _: &AssetKey) -> Option<Cow<'_, [u8]>> {
        None
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }
    fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

fn wrap(context: &mut tauri::Context<Wry>, custom: &'static OnceLock<Loaded>) {
    let bundled = context.set_assets(Box::new(Blank));
    context.set_assets(Box::new(Screen { bundled, custom }));
}

/// 画面の差し出し口を付ける。自分の画面に決まるまでは、元の画面をそのまま返す。
pub fn install(context: &mut tauri::Context<Wry>) {
    if installed_build() {
        wrap(context, &CUSTOM);
    }
}

/// 自分の画面が Service Worker を置くと、元の画面で開いても前の画面が出続け、戻れなくなる。UNICREW の画面では使わせない。
pub fn guard() -> tauri::plugin::TauriPlugin<Wry> {
    tauri::plugin::Builder::new("custom-screen-guard")
        .js_init_script(r#"if (/^https?:\/\/tauri\.localhost$/.test(location.origin)) delete Navigator.prototype.serviceWorker;"#)
        .build()
}

// ── 聞く ─────────────────────────────────────────────────

/// 小窓を出し、押されたボタンの文を返す。×・Esc・窓を出せないときは None。先頭のボタンが既定になる。
/// プラグインの小窓は使わない。×を「2つ目のボタン」として返すので、安全な方を先頭に置くと×が許可になる。
#[cfg(windows)]
fn question(parent: Option<&WebviewWindow>, title: &str, body: &str, safe: &str, risky: Option<&str>) -> Option<String> {
    use rfd::{MessageButtons, MessageDialog, MessageDialogResult, MessageLevel};
    let mut dialog = MessageDialog::new().set_level(MessageLevel::Warning).set_title(title).set_description(body).set_buttons(match risky {
        Some(risky) => MessageButtons::OkCancelCustom(safe.into(), risky.into()),
        None => MessageButtons::OkCustom(safe.into()),
    });
    if let Some(parent) = parent {
        dialog = dialog.set_parent(parent);
    }
    match dialog.show() {
        MessageDialogResult::Custom(pressed) => Some(pressed),
        _ => None,
    }
}

#[cfg(not(windows))]
fn question(_: Option<&WebviewWindow>, _: &str, _: &str, _: &str, _: Option<&str>) -> Option<String> {
    None
}

fn say<'a>(english: bool, ja: &'a str, en: &'a str) -> &'a str {
    if english { en } else { ja }
}

/// どちらの画面で開くかを聞く。メインの窓を作る直前に呼ぶ（後では、元の画面がもう読まれている）。
pub fn ask_on_start(app: &AppHandle) {
    if !installed_build() {
        return;
    }
    let Ok(state) = app.path().app_local_data_dir() else { return };
    ASKING.store(true, Ordering::SeqCst);
    match before_open(&state.join(DIR), VERSION) {
        Ok(Start::Skip) => {}
        Ok(Start::Ask(record)) => {
            let en = record.english;
            let mine = say(en, "自分の画面で開く", "Open my screen");
            let pressed = question(
                None,
                say(en, "どちらの画面で開きますか？", "Which screen do you want to open?"),
                say(
                    en,
                    "自分で作った画面が用意されています。覚えのないときは「元の画面で開く」を押してください。",
                    "Your own screen is ready to use. If you don't recognize this, choose the normal screen.",
                ),
                say(en, "元の画面で開く", "Open the normal screen"),
                Some(mine),
            );
            if agreed(pressed.as_deref(), mine) {
                let _ = CUSTOM.set(Loaded::new(&state, record));
            }
        }
        Ok(Start::Tell(why, en)) => {
            let body = match why {
                Reject::OtherVersion(_) => say(en, "UNICREW の版が変わったので、元の画面で開きます。", "The UNICREW version has changed, so the normal screen will open."),
                _ => say(en, "自分で作った画面の写しが変わっていたので、元の画面で開きます。", "The copy of your screen has changed, so the normal screen will open."),
            };
            question(None, say(en, "元の画面で開きます", "Opening the normal screen"), body, "OK", None);
        }
        Err(why) => note(&state, &format!("custom screen: could not read the record ({why:?})")),
    }
    ASKING.store(false, Ordering::SeqCst);
}

/// 起動の小窓を出している間。この間に届いた2回目の起動は、窓を作らずに依頼だけを預ける。
pub fn asking() -> bool {
    ASKING.load(Ordering::SeqCst)
}

/// 自分の画面で開いているときだけ、その画面の言語（true は英語）を返す。
pub fn active() -> Option<bool> {
    CUSTOM.get().map(|custom| custom.english)
}

// ── 設定から呼ぶ命令 ─────────────────────────────────────────

/// 選ぶ・やめるを同時に走らせない。
static WORK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Serialize, Debug, PartialEq)]
pub struct Status {
    supported: bool,
    /// いま自分の画面で開いているか。
    active: bool,
    /// none＝用意なし、ready＝次に開くとき選べる、stale＝用意はあるが版や写しが合わず使えない。
    saved: &'static str,
    source: String,
}

fn status_of(root: &Path, active: bool, version: &str) -> Status {
    let record = load(root).ok().flatten();
    let saved = match &record {
        None => "none",
        Some(r) if r.noticed || r.format != FORMAT || r.app_version != version => "stale",
        Some(_) => "ready",
    };
    Status { supported: true, active, saved, source: record.map(|r| r.source).unwrap_or_default() }
}

/// 使えるのは、配布版のメインの窓だけ。
fn root(window: &WebviewWindow) -> Option<PathBuf> {
    if window.label() != "main" || !installed_build() {
        return None;
    }
    window.path().app_local_data_dir().ok().map(|state| state.join(DIR))
}

fn now(root: &Path) -> Status {
    status_of(root, active().is_some(), VERSION)
}

#[tauri::command]
pub async fn custom_screen_status(window: WebviewWindow) -> Status {
    root(&window).map_or(Status { supported: false, active: false, saved: "none", source: String::new() }, |root| now(&root))
}

/// フォルダを選んで使えるようにする。場所は画面から受け取らず、選ぶ・調べる・確かめるをすべてここで行う。
#[tauri::command]
pub async fn custom_screen_choose(window: WebviewWindow, english: bool) -> Result<Status, String> {
    use tauri_plugin_dialog::DialogExt;
    let root = root(&window).ok_or("unsupported")?;
    let _work = WORK.try_lock().map_err(|_| "busy")?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    window.dialog().file().set_parent(&window).pick_folder(move |picked| {
        let _ = tx.send(picked);
    });
    let Some(from) = rx.await.ok().flatten().and_then(|picked| picked.into_path().ok()) else {
        return Ok(now(&root));
    };
    tauri::async_runtime::spawn_blocking(move || {
        let staging = root.join(STAGING);
        let done = add(&window, &root, &staging, &from, english);
        let _ = std::fs::remove_dir_all(&staging);
        match done {
            Ok(()) => Ok(now(&root)),
            Err(why) => {
                if let Some(state) = root.parent() {
                    note(state, &format!("custom screen: could not use the chosen folder ({why:?})"));
                }
                Err(why.code())
            }
        }
    })
    .await
    .map_err(|_| "read".to_string())?
}

fn add(window: &WebviewWindow, root: &Path, staging: &Path, from: &Path, english: bool) -> Result<(), Reject> {
    // 置き場が無いうちは場所を比べられないので、先に作る。
    std::fs::create_dir_all(root).map_err(unreadable)?;
    if overlaps(from, root) {
        return Err(Reject::Own);
    }
    let files = inspect_and_copy(from, staging, VERSION, &LIMITS)?;
    let source = from.to_string_lossy().into_owned();
    let allow = say(english, "使えるようにする", "Allow");
    let warn = say(
        english,
        "この画面は、UNICREW と同じことが全部できます。会話やファイルを読む・書く・消す、コマンドを動かす、保存してある鍵を使う、外へ送る、などです。人からもらった物は使わないでください。\n\n保存の形を変えた画面は、会話や設定を壊すことがあります。",
        "This screen can do everything UNICREW can: read, change and delete conversations and files, run commands, use saved keys, and send data out. Don't use one that someone else gave you.\n\nA screen that changes how data is saved can damage your conversations and settings.",
    );
    let pressed = question(
        Some(window),
        say(english, "自分で作った画面を使えるようにしますか？", "Allow your own screen?"),
        &format!("{warn}\n\n{source}"),
        say(english, "やめる", "Cancel"),
        Some(allow),
    );
    if !agreed(pressed.as_deref(), allow) {
        return Ok(());
    }
    let record = Record { format: FORMAT, app_version: VERSION.into(), english, source, digest: digest(&files), files, noticed: false };
    commit(root, staging, &record)?;
    let running = CUSTOM.get().map_or("", |custom| custom.digest.as_str());
    sweep(root, &[&record.digest, running]);
    Ok(())
}

#[tauri::command]
pub async fn custom_screen_remove(window: WebviewWindow) -> Result<Status, String> {
    let root = root(&window).ok_or("unsupported")?;
    let _work = WORK.try_lock().map_err(|_| "busy")?;
    tauri::async_runtime::spawn_blocking(move || {
        forget(&root, CUSTOM.get().map(|custom| custom.digest.as_str())).map_err(|why| why.code())?;
        Ok(now(&root))
    })
    .await
    .map_err(|_| "read".to_string())?
}

#[cfg(test)]
#[path = "custom_screen/tests.rs"]
pub mod tests;
