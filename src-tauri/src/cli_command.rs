// T3 Code 64fe9a63 apps/desktop/src/app/DesktopCliCommand.ts と DesktopCliShim.ts（設定の「t3 command」）を参照。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
// UNICREW 版（追補635）：端末で `unicrew` / `unicrew <フォルダ>` と打つと UNICREW を前に出し、
// そのフォルダで新しい会話を始める画面を開く。コマンドを実行したり、AI を勝手に動かしたりはしない。
// T3 は .cmd を置くが、PowerShell から .cmd を呼ぶと「&」などを含むフォルダ名の後半が別のコマンドとして動く
// （cmd が引数を読み直すため）。UNICREW は cmd を通さないよう、本体の写し unicrew.exe を置き、
// 隣の印（unicrew.target）を見つけたときだけ「本物にフォルダを渡してすぐ終わる」動きをする。
// 入れるのは本人が設定で押したときだけ。外すときは UNICREW が足したものだけを消す。
// いまは Windows だけ（Mac・Linux は未対応と画面に出す）。

use std::path::{Path, PathBuf};

pub const OPEN_FLAG: &str = "--open-folder";
/// 端末から頼んだ時刻（ミリ秒）。アプリの更新のあとに同じ引数で起動し直されても、古い依頼をもう一度開かないため。
pub const SENT_FLAG: &str = "--sent-at";
/// 頼んでから、これより時間がたった依頼は開かない（起動の遅いパソコンや、時計の合わせ直しでも落とさない長さ）。
/// 同じ依頼をもう一度受けないことは、使った依頼の時刻を覚えて守る（first_use）。時間の幅はその保険。
const FRESH_MS: u128 = 600_000;
const LAST_REQUEST: &str = "cli-command-last-request";
const LOG: &str = "cli-command.log";
#[cfg_attr(not(windows), allow(dead_code))]
const NO_ENV: &str = "unicrew-no-user-environment";
const MARKER: &str = "UNICREW terminal command: unicrew.exe in this folder forwards to the UNICREW below.";
const TARGET: &str = "unicrew.target";
const OWNED: &str = "cli-command-path-entry";
const PENDING: &str = "cli-command-path-entry-pending";

/// 起動引数から「開くフォルダ」を取り出す。形は `[exe, --open-folder, フォルダ, --sent-at, 時刻]` だけで、
/// 頼んでから前後 FRESH_MS 以内のものだけ（時計が合わせ直されて少し戻っても落とさない）。
/// それ以外（余分な引数・別の合図・古い依頼）は前に出すだけにする。フォルダと頼んだ時刻を返す。
pub fn requested_folder(argv: &[String], now_ms: u128) -> Option<(String, u128)> {
    match argv {
        [_, flag, folder, sent_flag, sent] if flag == OPEN_FLAG && sent_flag == SENT_FLAG && !folder.is_empty() => {
            let sent: u128 = sent.parse().ok()?;
            (sent.abs_diff(now_ms) <= FRESH_MS).then(|| (folder.clone(), sent))
        }
        _ => None,
    }
}

/// この依頼（頼んだ時刻）を初めて受けたか。アプリの更新や再起動の仕組みは、最初に起動したときの引数で起動し直すので、
/// 時間の幅の中で受けた依頼の時刻をすべて覚えておき、同じものは2回開かない（間に別の依頼があっても）。
/// 覚えられないときは開く（落とすより、もう一度開く方が害が小さい）。
pub fn first_use(state: &Path, sent: u128, folder: &str, now_ms: u128) -> bool {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _lock = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let file = state.join(LAST_REQUEST);
    // 依頼は「頼んだ時刻」と「フォルダ」の組で見分ける（同じミリ秒に別のフォルダを頼んでも取り違えない）。
    // フォルダ名そのものは書かず、短い指紋だけを書く。
    let key = format!("{sent} {:016x}", fingerprint(folder));
    let mut seen: Vec<String> = std::fs::read_to_string(&file)
        .unwrap_or_default()
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| l.split(' ').next().and_then(|t| t.parse::<u128>().ok()).is_some_and(|v| v.abs_diff(now_ms) <= FRESH_MS * 2))
        .collect();
    if seen.contains(&key) {
        return false;
    }
    seen.push(key);
    let text: String = seen.iter().map(|v| format!("{v}\n")).collect();
    let _ = write_atomic(&file, &text);
    true
}

/// 文字列の短い指紋（FNV-1a）。同じ文字列なら同じ値になる。
fn fingerprint(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3))
}

/// 配布版は画面だけの作りで、エラーの出力がどこにも残らない。困ったときに調べられるよう、アプリのデータのフォルダに短く書き残す。
pub fn note(state: &Path, what: &str) {
    use std::io::Write;
    eprintln!("[cli] {what}");
    let file = state.join(LOG);
    if std::fs::metadata(&file).is_ok_and(|m| m.len() > 64 * 1024) {
        let _ = std::fs::remove_file(&file);
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&file) {
        let _ = writeln!(f, "{} {what}", now_ms());
    }
}

pub fn now_ms() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

fn same_entry(a: &str, b: &str) -> bool {
    let trim = |s: &str| s.trim().trim_end_matches(['\\', '/']).to_lowercase();
    !a.trim().is_empty() && trim(a) == trim(b)
}

/// PATH の文字列に1つ足す。すでにあれば None（書き換えない）。ほかの項目・%VAR% はそのまま残す。
pub fn path_with(raw: &str, dir: &str) -> Option<String> {
    if raw.split(';').any(|e| same_entry(e, dir)) {
        return None;
    }
    if raw.is_empty() {
        return Some(dir.to_string());
    }
    // 末尾が ";" のときは、その形を残す（外したときに元の文字列へ1文字違わず戻すため）。
    Some(if raw.ends_with(';') { format!("{raw}{dir};") } else { format!("{raw};{dir}") })
}

/// PATH の文字列から、足した1項目だけを外す。無ければ None。
pub fn path_without(raw: &str, dir: &str) -> Option<String> {
    let entries: Vec<&str> = raw.split(';').collect();
    if !entries.iter().any(|e| same_entry(e, dir)) {
        return None;
    }
    Some(entries.into_iter().filter(|e| !same_entry(e, dir)).collect::<Vec<_>>().join(";"))
}

/// 端末用の unicrew.exe の隣に置く印。1行目が印、2行目が本物の UNICREW の場所、
/// 3行目が写したときの本体の目印（大きさと更新時刻。空なら「写し終えたか分からない」）。
pub fn target_text(exe: &str, stamp: &str) -> String {
    format!("{MARKER}\n{exe}\n{stamp}\n")
}

/// 印から、写したときの本体の目印を読む。
fn copied_stamp(text: &str) -> Option<&str> {
    target_of(text)?;
    let stamp = text.lines().nth(2)?.trim_end();
    (!stamp.is_empty()).then_some(stamp)
}

/// 印から本物の UNICREW の場所を読む。印でなければ None（UNICREW が置いたものではない）。
pub fn target_of(text: &str) -> Option<&str> {
    let mut lines = text.lines();
    if lines.next()?.trim_end() != MARKER {
        return None;
    }
    let exe = lines.next()?.trim_end();
    (!exe.is_empty()).then_some(exe)
}

/// 端末から受け取った引数をどう渡すか。
#[derive(Debug, PartialEq, Eq)]
pub enum Shim {
    /// フォルダの指定なし：前に出すだけ。
    Front,
    /// このフォルダ（絶対の場所）を開く。
    Open(std::ffi::OsString),
}

/// 端末から受け取った引数を、本物の UNICREW に渡す形にする。フォルダは今いる場所から絶対の場所にする
/// （".." や "." もここで解く）。cmd を通さないので、フォルダ名の「&」「^」「%」などはそのまま届く。
pub fn shim_request(args: &[std::ffi::OsString], cwd: &Path) -> Result<Shim, &'static str> {
    match args {
        [] => Ok(Shim::Front),
        [one] if !one.is_empty() => {
            let one = without_stray_quote(one).ok_or("usage")?;
            let given = Path::new(&one);
            let joined = if given.is_absolute() { given.to_path_buf() } else { cwd.join(given) };
            let full = std::path::absolute(&joined).map_err(|_| "notfolder")?;
            if !full.is_dir() {
                return Err("notfolder");
            }
            if full.to_str().is_none() {
                return Err("name");
            }
            Ok(Shim::Open(full.into_os_string()))
        }
        _ => Err("usage"),
    }
}

/// Windows のフォルダ名に「"」は使えない。末尾の「"」は、'C:\x\' の最後の「\"」が引用符として読まれた名残
/// （Windows PowerShell 5.1 や cmd で末尾に「\」を付けたとき）なので、「\」に戻す。
/// 「"C:\"」が「C:"」で届いたときに「C:」（今いるフォルダ）にしないため、外したあとは「\」を付けて解く。
/// 「"」だけだった（何も残らない）ときは None（使い方の誤り）。
fn without_stray_quote(arg: &std::ffi::OsStr) -> Option<std::ffi::OsString> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let mut wide: Vec<u16> = arg.encode_wide().collect();
        if wide.last() == Some(&(b'"' as u16)) {
            wide.pop();
            if wide.is_empty() {
                return None;
            }
            wide.push(b'\\' as u16);
        }
        Some(std::ffi::OsString::from_wide(&wide))
    }
    #[cfg(not(windows))]
    Some(arg.to_os_string())
}

fn same_place(a: &Path, b: &Path) -> bool {
    let t = |p: &Path| p.to_string_lossy().trim_start_matches(r"\\?\").to_lowercase();
    t(a) == t(b)
}

/// 端末用の unicrew.exe として起動されたときは、本物の UNICREW にフォルダを渡してすぐ終わる（画面も設定も作らない）。
/// 隣に UNICREW の印が無ければ何もしない（ふつうの起動）。
pub fn run_if_shim() {
    #[cfg(windows)]
    {
        let Ok(me) = std::env::current_exe() else { return };
        let Some(dir) = me.parent() else { return };
        let Ok(text) = std::fs::read_to_string(dir.join(TARGET)) else { return };
        let Some(target) = target_of(&text).map(PathBuf::from) else { return };
        if same_place(&me, &target) {
            return;
        }
        std::process::exit(shim_main(&target));
    }
}

/// 端末に出す文。Windows の表示言語が日本語なら日本語、それ以外は英語。
#[cfg_attr(not(windows), allow(dead_code))]
fn shim_text(ja: bool, key: &str, a: &str, b: &str) -> String {
    match (key, ja) {
        ("moved", true) => format!("UNICREW が見つかりません（{a}）。UNICREW を入れ直した場合は、一度 UNICREW を開くと、端末の unicrew も新しい場所に合わせます。UNICREW を使わないなら、このフォルダ（{b}）を消して、環境変数 PATH からも外してください。"),
        ("moved", false) => format!("UNICREW was not found ({a}). If you reinstalled UNICREW, open it once and the unicrew command will follow it to the new place. If you no longer use UNICREW, delete this folder ({b}) and remove it from your PATH environment variable."),
        ("usage", true) => "使い方：unicrew [フォルダ]（空白を含むフォルダ名は \"\" で囲んでください）".into(),
        ("usage", false) => "Usage: unicrew [folder]  (put quotes around a folder name that has spaces)".into(),
        ("name", true) => "このフォルダ名は端末からは開けません。UNICREW の画面からフォルダを選んでください。".into(),
        ("name", false) => "This folder name can't be opened from the terminal. Choose the folder in UNICREW instead.".into(),
        ("notfolder", true) => format!("フォルダではありません：{a}"),
        ("notfolder", false) => format!("Not a folder: {a}"),
        ("env", true) => "UNICREW を起動しませんでした（ふだんの環境変数を読めなかったので、この端末の設定を持ち込まないよう止めました）。スタートメニューから UNICREW を開いてください。".into(),
        ("env", false) => "UNICREW was not started (your usual environment variables couldn't be read, so this terminal's settings were not passed on). Open UNICREW from the Start menu instead.".into(),
        ("start", true) => format!("UNICREW を起動できませんでした：{a}"),
        (_, _) => format!("Couldn't start UNICREW: {a}"),
    }
}

#[cfg(windows)]
fn shim_main(target: &Path) -> i32 {
    // 画面を持たない作りなので、端末は終わりを待たず、終了コードも届かないことが多い。知らせは端末に文字で出す。
    let ja = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() } & 0x3ff == 0x11;
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    if !target.is_file() {
        let bin = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)).unwrap_or_default();
        say(&shim_text(ja, "moved", &target.to_string_lossy(), &bin.to_string_lossy()));
        return 127;
    }
    let mut argv: Vec<std::ffi::OsString> = vec![target.as_os_str().to_os_string()];
    match shim_request(&args, &std::env::current_dir().unwrap_or_default()) {
        Ok(Shim::Front) => {}
        Ok(Shim::Open(folder)) => {
            argv.extend([OPEN_FLAG.into(), folder, SENT_FLAG.into(), now_ms().to_string().into()]);
        }
        Err(code @ ("usage" | "name")) => {
            say(&shim_text(ja, code, "", ""));
            return if code == "usage" { 2 } else { 1 };
        }
        Err(_) => {
            let given = args.first().map(|a| a.to_string_lossy().into_owned()).unwrap_or_default();
            say(&shim_text(ja, "notfolder", &given, ""));
            return 1;
        }
    }
    match start_detached(target, &argv) {
        Ok(()) => 0,
        Err(e) if e.to_string() == NO_ENV => {
            say(&shim_text(ja, "env", "", ""));
            1
        }
        Err(e) => {
            say(&shim_text(ja, "start", &e.to_string(), ""));
            1
        }
    }
}

/// Windows の決まり（CommandLineToArgvW）どおりに、引数を1つの文字列にまとめる。
/// 空白や「"」があれば囲み、「"」の前と末尾の「\」は倍にする。cmd は通らないので「&」などはそのまま。
pub fn command_line(argv: &[std::ffi::OsString]) -> String {
    let mut line = String::new();
    for (i, arg) in argv.iter().enumerate() {
        let arg = arg.to_string_lossy();
        if i > 0 {
            line.push(' ');
        }
        if !arg.is_empty() && !arg.contains([' ', '\t', '\n', '"']) {
            line.push_str(&arg);
            continue;
        }
        line.push('"');
        let mut slashes = 0usize;
        for c in arg.chars() {
            match c {
                '\\' => slashes += 1,
                '"' => {
                    line.push_str(&"\\".repeat(slashes * 2 + 1));
                    line.push('"');
                    slashes = 0;
                }
                _ => {
                    line.push_str(&"\\".repeat(slashes));
                    line.push(c);
                    slashes = 0;
                }
            }
        }
        line.push_str(&"\\".repeat(slashes * 2));
        line.push('"');
    }
    line
}

/// 利用者のふだんの環境変数（ログオンしたときのもの）。作れなければ Err（何も渡さずに起動すると、端末の環境変数がそのまま渡る）。
#[cfg(windows)]
struct EnvBlock(*mut core::ffi::c_void);

#[cfg(windows)]
impl Drop for EnvBlock {
    fn drop(&mut self) {
        unsafe { windows_sys::Win32::System::Environment::DestroyEnvironmentBlock(self.0) };
    }
}

#[cfg(windows)]
fn user_environment(token: windows_sys::Win32::Foundation::HANDLE) -> std::io::Result<EnvBlock> {
    let mut block: *mut core::ffi::c_void = std::ptr::null_mut();
    // 印が無い（null）と、利用者ではなくシステムの環境変数だけが返るので、それも使わない。
    if token.is_null() || unsafe { windows_sys::Win32::System::Environment::CreateEnvironmentBlock(&mut block, token, 0) } == 0 || block.is_null() {
        return Err(std::io::Error::other(NO_ENV));
    }
    Ok(EnvBlock(block))
}

/// 本物の UNICREW を、端末から切り離して起動する。端末の入出力の管・その端末だけの環境変数・今いる場所は渡さない。
/// 渡すと、出力を受け取る呼び方（$r = unicrew . など）が UNICREW を閉じるまで終わらず、
/// アプリが端末の一時的な設定（API キーなど）を持ち続ける。スタートメニューから開いたときと同じ、利用者のふだんの環境で起動する。
/// （Rust の Command は引き継げる印の付いたハンドルを全部子に渡すので使わない。）
#[cfg(windows)]
fn start_detached(target: &Path, argv: &[std::ffi::OsString]) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{TOKEN_DUPLICATE, TOKEN_IMPERSONATE, TOKEN_QUERY};
    use windows_sys::Win32::System::Threading::{
        CreateProcessW, GetCurrentProcess, OpenProcessToken, CREATE_BREAKAWAY_FROM_JOB, CREATE_UNICODE_ENVIRONMENT, DETACHED_PROCESS,
        PROCESS_INFORMATION,
        STARTUPINFOW,
    };
    let wide = |s: &std::ffi::OsStr| s.encode_wide().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let app = wide(target.as_os_str());
    let mut line = wide(std::ffi::OsStr::new(&command_line(argv)));
    let dir = target.parent().map(|d| wide(d.as_os_str()));
    // 利用者のふだんの環境変数（ログオンしたときのもの）。読めなければ起動しない。
    let mut token: HANDLE = std::ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_IMPERSONATE, &mut token) } == 0 {
        token = std::ptr::null_mut();
    }
    let environment = user_environment(token);
    if !token.is_null() {
        unsafe { CloseHandle(token) };
    }
    let environment = environment?;
    let block = environment.0;
    let mut si: STARTUPINFOW = unsafe { std::mem::zeroed() };
    si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
    let mut pi: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    let mut start = |flags| {
        let ok = unsafe {
            CreateProcessW(
                app.as_ptr(),
                line.as_mut_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                0, // ハンドルを引き継がない
                CREATE_UNICODE_ENVIRONMENT | DETACHED_PROCESS | flags,
                block,
                dir.as_ref().map_or(std::ptr::null(), |d| d.as_ptr()),
                &si,
                &mut pi,
            )
        } != 0;
        (ok, std::io::Error::last_os_error())
    };
    // 呼んだ側の「まとめて終わらせる組」（ジョブ）から抜けて起動する（呼んだ道具が終わるときに一緒に消されないため）。
    // 抜けることを許さない組では、抜けずに起動する。
    let (mut ok, mut err) = start(CREATE_BREAKAWAY_FROM_JOB);
    if !ok && err.raw_os_error() == Some(5) {
        (ok, err) = start(0);
    }
    drop(environment);
    if !ok {
        return Err(err);
    }
    unsafe {
        CloseHandle(pi.hProcess);
        CloseHandle(pi.hThread);
    }
    Ok(())
}

/// 画面を持たない作りなので、呼んだ端末に文字を出すには、その端末につなぎ直してから書く。
/// 文字コードの設定に関わらず日本語のフォルダ名が化けないよう、UTF-16 のまま書く。
#[cfg(windows)]
fn say(text: &str) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Console::{AttachConsole, WriteConsoleW, ATTACH_PARENT_PROCESS};
    // すでに端末につながっているとき（手元で作った版）は失敗するが、そのまま書ける。どちらでもなければ下で開けずに終わる。
    unsafe { AttachConsole(ATTACH_PARENT_PROCESS) };
    if let Ok(out) = std::fs::OpenOptions::new().read(true).write(true).open("CONOUT$") {
        let wide: Vec<u16> = format!("\r\nunicrew: {text}\r\n").encode_utf16().collect();
        let mut written = 0u32;
        unsafe { WriteConsoleW(out.as_raw_handle(), wide.as_ptr(), wide.len() as u32, &mut written, std::ptr::null()) };
    }
}

/// 外の世界（PATH の記録・知らせ・ファイル）とのやり取り。試験では偽物に差し替え、本物の PATH に触れない。
pub trait Env {
    /// (PATH の文字列, 展開する形か)。PATH が無ければ ("", true)。
    fn read_path(&self) -> Result<(String, bool), String>;
    fn write_path(&mut self, value: &str, expand: bool) -> Result<(), String>;
    fn announce(&mut self);
    fn read_file(&self, path: &Path) -> Option<String>;
    fn exists(&self, path: &Path) -> bool;
    fn write_file(&mut self, path: &Path, text: &str) -> Result<(), String>;
    fn remove_file(&mut self, path: &Path) -> Result<(), String>;
    /// ファイルを写す（途中で止まっても半端な写しを残さない）。
    fn copy_file(&mut self, from: &Path, to: &Path) -> Result<(), String>;
    /// 前に途中で止まった写し（書きかけのファイル）が `to` の隣に残っていれば消す。消せずに残ったら Err。
    fn clear_partial_copy(&mut self, to: &Path) -> Result<(), String>;
    /// 本体が変わったか見分ける目印（大きさと更新時刻）。大きさだけだと、同じ大きさの新しい版を見逃す。
    fn stamp(&self, path: &Path) -> Option<String>;
    /// PATH の中で、自分より先にある `unicrew` を探す（無ければ None）。
    fn shadowed_by(&self, dir: &str) -> Option<String>;
}

pub struct Places {
    pub bin: PathBuf,
    pub state: PathBuf,
    pub exe: String,
}

impl Places {
    pub fn launcher(&self) -> PathBuf {
        self.bin.join("unicrew.exe")
    }
    pub fn target(&self) -> PathBuf {
        self.bin.join(TARGET)
    }
    fn owned(&self) -> PathBuf {
        self.state.join(OWNED)
    }
    fn pending(&self) -> PathBuf {
        self.state.join(PENDING)
    }
    fn bin_text(&self) -> Result<String, String> {
        let text = self.bin.to_str().ok_or("path")?.to_string();
        // PATH の区切りと同じ文字が入っていると、1項目として足せない。
        if text.contains(';') || text.contains('"') {
            return Err("semicolon".into());
        }
        Ok(text)
    }
}

#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub supported: bool,
    pub installed: bool,
    pub launcher: String,
    pub shadowed_by: Option<String>,
    /// 端末の unicrew が、いま動いているアプリとは別の場所の UNICREW を開く（2つ入っているときなど）。
    pub stale: bool,
    /// 端末の unicrew が開く UNICREW の場所。
    pub target: String,
    /// その場所に UNICREW があるか（無ければ「場所が変わった」と知らせる）。
    pub target_found: bool,
    /// 入れる・外すが途中で止まり、UNICREW が置いた物（写し・印・PATH の項目）が残っている。「外す」で片付けられる。
    pub leftover: bool,
}

/// 置いてある unicrew.exe が UNICREW の物か（隣の印で見分ける。exe の中身には印を書けないため）。
fn ours<E: Env>(env: &E, places: &Places) -> Option<String> {
    env.read_file(&places.target()).and_then(|t| target_of(&t).map(String::from))
}

/// 別の unicrew が先に見つかるかを足す。PATH の各フォルダ（ネットワークの場所もある）を見に行くので遅いことがある。
fn with_shadow<E: Env>(env: &E, places: &Places, mut now: Status) -> Status {
    if now.installed {
        now.shadowed_by = places.bin_text().ok().and_then(|d| env.shadowed_by(&d));
    }
    now
}

/// UNICREW が置いた物と PATH だけを見た状態（速い）。
fn own_status<E: Env>(env: &E, places: &Places) -> Status {
    let launcher = places.launcher();
    let target = ours(env, places);
    let mine = target.is_some() && env.exists(&launcher);
    let on_path = places.bin_text().ok().is_some_and(|dir| {
        env.read_path().is_ok_and(|(raw, _)| raw.split(';').any(|e| same_entry(e, &dir)))
    });
    let installed = mine && on_path;
    Status {
        supported: true,
        installed,
        launcher: launcher.to_string_lossy().into_owned(),
        shadowed_by: None,
        stale: mine && !target.as_deref().is_some_and(|t| same_entry(t, &places.exe)),
        target_found: target.as_deref().is_some_and(|t| env.exists(Path::new(t))),
        // 途中で止まった印だけを数える（足しかけの印／写しが欠けた印／写しが無いのに PATH に足した印）。
        // 写しと印がそろっていて PATH にだけ無いとき（ほかのソフトが PATH を書き換えたなど）は「入れる」で足し直せる。
        leftover: !installed
            && (env.exists(&places.pending())
                || (target.is_some() && !env.exists(&launcher))
                || (env.exists(&places.owned()) && !mine)),
        target: if mine { target.unwrap_or_default() } else { String::new() },
    }
}

/// 端末用の unicrew.exe（本体の写し）と印を置く。UNICREW が置いたものでない同名のファイルは上書きしない。
fn put_launcher<E: Env>(env: &mut E, places: &Places) -> Result<(), String> {
    let launcher = places.launcher();
    let mine = ours(env, places).is_some();
    if env.exists(&launcher) && !mine {
        return Err("foreign".into());
    }
    sync_copy(env, places)
}

/// 写しを今の本体に合わせる。本体の目印が写したときと違えば写し直し、最後に目印を書く。
fn sync_copy<E: Env>(env: &mut E, places: &Places) -> Result<(), String> {
    let launcher = places.launcher();
    let exe = Path::new(&places.exe);
    let stamp = env.stamp(exe).ok_or("write")?;
    let copied = env.read_file(&places.target()).and_then(|t| copied_stamp(&t).map(String::from));
    if !env.exists(&launcher) || copied.as_deref() != Some(stamp.as_str()) {
        // 目印を空にした印を先に置く（写しの途中で止まっても、自分の物として次に写し直せる）。
        env.write_file(&places.target(), &target_text(&places.exe, ""))?;
        env.copy_file(exe, &launcher)?;
    }
    let text = target_text(&places.exe, &stamp);
    // 同じ中身なら書かない（起動のたびに印を置き換えると、直後の停電で印だけ壊れて、自分の写しと分からなくなることがある）。
    if env.read_file(&places.target()).as_deref() == Some(text.as_str()) {
        return Ok(());
    }
    env.write_file(&places.target(), &text)
}

pub fn install<E: Env>(env: &mut E, places: &Places) -> Result<Status, String> {
    let dir = places.bin_text()?;
    // PATH を読めないときは書かない（読めない値を書き戻すと、ほかの項目を消すおそれがある）。写しも置かない。
    env.read_path()?;
    let had = env.exists(&places.launcher());
    if let Err(e) = put_launcher(env, places).and_then(|()| add_to_path(env, places, &dir)) {
        // PATH を変える前に止まった。初めて置いた写しと印は片付ける（「何も変えませんでした」を本当にする）。
        // 写しも書きかけも消せたときだけ印を消す（印の無い写しが残ると、UNICREW の物と分からなくなり、画面から片付けられない）。
        if !had && env.remove_file(&places.launcher()).is_ok() && env.clear_partial_copy(&places.launcher()).is_ok() {
            let _ = env.remove_file(&places.target());
        }
        return Err(e);
    }
    Ok(own_status(env, places))
}

/// PATH に足す。Err のときは PATH を変えていない。
fn add_to_path<E: Env>(env: &mut E, places: &Places, dir: &str) -> Result<(), String> {
    // 写している間（数秒）に、ほかのソフトが PATH を変えているかもしれない。書く直前に読み直し、その値に足す。
    let (raw, expand) = env.read_path()?;
    let Some(next) = path_with(&raw, dir) else { return Ok(()) };
    // 書く前に「足しかけた」印を置く。途中で止まっても、外すときに自分の項目だと分かる。
    env.write_file(&places.pending(), dir)?;
    if let Err(e) = env.write_path(&next, expand) {
        let _ = env.remove_file(&places.pending());
        return Err(e);
    }
    env.announce();
    // ここから先は PATH を変えた後。印を書けなくても「足しかけた」印が残るので、外すときに自分の項目と分かる。
    if env.write_file(&places.owned(), dir).is_ok() {
        let _ = env.remove_file(&places.pending());
    }
    Ok(())
}

pub fn remove<E: Env>(env: &mut E, places: &Places) -> Result<Status, String> {
    let dir = places.bin_text()?;
    let owned = env.exists(&places.owned()) || env.exists(&places.pending());
    // PATH を読めないときは何も変えない（外せない項目だけ残る形にしない）。
    if owned {
        env.read_path()?;
    }
    let mut changed = false;
    // 途中で止まったら「途中まで外した」と返す（残った物は status の leftover に出て、もう一度「外す」を押せる）。
    let partial = |changed: bool, e: String| if changed { format!("partial: {e}") } else { e };
    if ours(env, places).is_some() {
        // 写しを先に消す。使用中などで消せなかったら、PATH も印もそのまま（「入っています」のまま、もう一度「外す」を押せる）。
        env.remove_file(&places.launcher())?;
        changed = true;
        // 写している途中で止まったときの書きかけも一緒に片付ける（本体と同じ大きさがある）。
        // 消せなかったら印を残す（印が無いと、画面から片付けられなくなる）。
        env.clear_partial_copy(&places.launcher()).map_err(|e| partial(changed, e))?;
        env.remove_file(&places.target()).map_err(|e| partial(changed, e))?;
    }
    // 自分が足した印があるときだけ PATH から外す。本人が自分で足した項目は残す。書く直前に読み直す。
    if owned {
        let (raw, expand) = env.read_path().map_err(|e| partial(changed, e))?;
        if let Some(next) = path_without(&raw, &dir) {
            env.write_path(&next, expand).map_err(|e| partial(changed, e))?;
            env.announce();
        }
        env.remove_file(&places.owned()).map_err(|e| partial(true, e))?;
        env.remove_file(&places.pending()).map_err(|e| partial(true, e))?;
    }
    Ok(own_status(env, places))
}

/// アプリを動かした・新しくした後も、入っている unicrew.exe と印が今の UNICREW に合うように直す（UNICREW が置いた物だけ）。
/// 別の場所にもう1つ UNICREW が入っていて、印がそちらを指しているときは触らない（起動のたびに取り合わないため）。
pub fn refresh<E: Env>(env: &mut E, places: &Places) -> Result<(), String> {
    let Some(target) = ours(env, places) else { return Ok(()) };
    if !env.exists(&places.launcher()) {
        return Ok(());
    }
    if !same_entry(&target, &places.exe) && env.exists(Path::new(&target)) {
        return Ok(());
    }
    sync_copy(env, places)
}

#[cfg(windows)]
pub mod windows_env {
    use super::Env;
    use std::path::Path;
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Environment::ExpandEnvironmentStringsW;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
        KEY_READ, KEY_WRITE, REG_EXPAND_SZ, REG_OPTION_NON_VOLATILE, REG_SZ, RegOpenKeyExW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE};

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// 利用者の PATH（HKCU\Environment）。試験では別の鍵の下を使い、本物の PATH に触れない。
    pub struct Registry {
        pub subkey: String,
    }

    impl Registry {
        pub fn user() -> Self {
            Registry { subkey: "Environment".into() }
        }
        fn open(&self, root: HKEY, write: bool) -> Result<HKEY, u32> {
            let mut key: HKEY = std::ptr::null_mut();
            let name = wide(&self.subkey);
            let rc = unsafe {
                if write {
                    RegCreateKeyExW(root, name.as_ptr(), 0, std::ptr::null(), REG_OPTION_NON_VOLATILE, KEY_READ | KEY_WRITE,
                        std::ptr::null(), &mut key, std::ptr::null_mut())
                } else {
                    RegOpenKeyExW(root, name.as_ptr(), 0, KEY_READ, &mut key)
                }
            };
            if rc == ERROR_SUCCESS { Ok(key) } else { Err(rc) }
        }
    }

    /// 値を展開せずにそのまま読む（%USERPROFILE% などを書き戻しで固めないため）。
    fn query(key: HKEY, name: &str) -> Result<Option<(String, u32)>, String> {
        let name = wide(name);
        let mut kind = 0u32;
        let mut size = 0u32;
        let rc = unsafe { RegQueryValueExW(key, name.as_ptr(), std::ptr::null(), &mut kind, std::ptr::null_mut(), &mut size) };
        if rc == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if rc != ERROR_SUCCESS || (kind != REG_SZ && kind != REG_EXPAND_SZ) {
            return Err("read".into());
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(2) + 1];
        let mut bytes = (buf.len() * 2) as u32;
        let rc = unsafe { RegQueryValueExW(key, name.as_ptr(), std::ptr::null(), &mut kind, buf.as_mut_ptr().cast(), &mut bytes) };
        if rc != ERROR_SUCCESS {
            return Err("read".into());
        }
        buf.truncate((bytes as usize) / 2);
        while buf.last() == Some(&0) {
            buf.pop();
        }
        String::from_utf16(&buf).map(|s| Some((s, kind))).map_err(|_| "read".into())
    }

    fn expand(value: &str) -> String {
        let src = wide(value);
        let n = unsafe { ExpandEnvironmentStringsW(src.as_ptr(), std::ptr::null_mut(), 0) };
        if n == 0 {
            return value.to_string();
        }
        let mut buf = vec![0u16; n as usize];
        let got = unsafe { ExpandEnvironmentStringsW(src.as_ptr(), buf.as_mut_ptr(), n) };
        if got == 0 || got > n {
            return value.to_string();
        }
        String::from_utf16_lossy(&buf[..got as usize - 1])
    }

    impl Env for Registry {
        fn read_path(&self) -> Result<(String, bool), String> {
            let key = match self.open(HKEY_CURRENT_USER, false) {
                Ok(key) => key,
                Err(rc) if rc == ERROR_FILE_NOT_FOUND => return Ok((String::new(), true)),
                Err(_) => return Err("read".into()),
            };
            let value = query(key, "Path");
            unsafe { RegCloseKey(key) };
            Ok(match value? {
                Some((text, kind)) => (text, kind != REG_SZ),
                None => (String::new(), true),
            })
        }
        fn write_path(&mut self, value: &str, expand_kind: bool) -> Result<(), String> {
            let key = self.open(HKEY_CURRENT_USER, true).map_err(|_| "write")?;
            let name = wide("Path");
            let data = wide(value);
            let kind = if expand_kind { REG_EXPAND_SZ } else { REG_SZ };
            let rc = unsafe { RegSetValueExW(key, name.as_ptr(), 0, kind, data.as_ptr().cast(), (data.len() * 2) as u32) };
            unsafe { RegCloseKey(key) };
            if rc == ERROR_SUCCESS { Ok(()) } else { Err("write".into()) }
        }
        fn announce(&mut self) {
            // 開いている端末や Explorer に PATH が変わったと知らせる。応答しない窓は、窓ごとに5秒で諦める。
            if self.subkey != "Environment" {
                return;
            }
            let what = wide("Environment");
            let mut result = 0usize;
            unsafe {
                SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, 0, what.as_ptr() as isize, SMTO_ABORTIFHUNG, 5000, &mut result);
            }
        }
        fn read_file(&self, path: &Path) -> Option<String> {
            std::fs::read_to_string(path).ok()
        }
        fn exists(&self, path: &Path) -> bool {
            std::fs::symlink_metadata(path).is_ok()
        }
        fn write_file(&mut self, path: &Path, text: &str) -> Result<(), String> {
            super::write_atomic(path, text)
        }
        fn remove_file(&mut self, path: &Path) -> Result<(), String> {
            match std::fs::remove_file(path) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(_) => Err("remove".into()),
            }
        }
        fn copy_file(&mut self, from: &Path, to: &Path) -> Result<(), String> {
            super::copy_atomic(from, to)
        }
        fn clear_partial_copy(&mut self, to: &Path) -> Result<(), String> {
            super::clear_partial_copies(to).map_err(|e| format!("remove: could not remove a half-written copy next to {}: {e}", to.display()))
        }
        fn stamp(&self, path: &Path) -> Option<String> {
            let m = std::fs::metadata(path).ok()?;
            let at = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
            Some(format!("{}-{at}", m.len()))
        }
        fn shadowed_by(&self, dir: &str) -> Option<String> {
            // 新しく開く端末の PATH は「機械の PATH → 利用者の PATH」の順。自分より前の unicrew を探す。
            let machine = Registry { subkey: r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment".into() }
                .open(HKEY_LOCAL_MACHINE, false)
                .ok()
                .and_then(|key| {
                    let v = query(key, "Path").ok().flatten().map(|(s, _)| s);
                    unsafe { RegCloseKey(key) };
                    v
                })
                .unwrap_or_default();
            let user = self.read_path().ok()?.0;
            for entry in machine.split(';').chain(user.split(';')) {
                if super::same_entry(entry, dir) {
                    return None;
                }
                let folder = expand(entry.trim());
                if folder.is_empty() {
                    continue;
                }
                for ext in ["exe", "cmd", "bat", "com"] {
                    let file = Path::new(&folder).join(format!("unicrew.{ext}"));
                    if file.is_file() {
                        return Some(file.to_string_lossy().into_owned());
                    }
                }
            }
            None
        }
    }

    #[cfg(test)]
    pub fn delete_test_key(subkey: &str) {
        use windows_sys::Win32::System::Registry::RegDeleteTreeW;
        let name = wide(subkey);
        unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, name.as_ptr()) };
    }
}

/// 途中で止まっても半端なファイルを残さないよう、別名に書いてから置き換える。
pub fn write_atomic(path: &Path, text: &str) -> Result<(), String> {
    let dir = path.parent().ok_or("write")?;
    std::fs::create_dir_all(dir).map_err(|_| "write")?;
    let tmp = dir.join(format!(".{}.{}.tmp", path.file_name().and_then(|n| n.to_str()).unwrap_or("file"), std::process::id()));
    let put = || {
        use std::io::Write;
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(text.as_bytes())?;
        // 置き換える前にディスクへ書き切る（直後に電源が落ちても、空の印を残さない）。
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)
    };
    put().map_err(|_| {
        let _ = std::fs::remove_file(&tmp);
        "write".to_string()
    })
}

/// 途中で止まった写し（.unicrew.exe.<番号>.tmp）の名前の頭。
fn partial_prefix(to: &Path) -> String {
    format!(".{}.", to.file_name().and_then(|n| n.to_str()).unwrap_or("file"))
}

/// 前に途中で止まった写しを片付ける。UNICREW が付ける形（間がプロセスの番号だけ）でない名前のファイルには触らない。
/// 1つ消せなくても残りは消し、消せなかったことを返す。フォルダが無いのは「残っていない」と同じ。
fn clear_partial_copies(to: &Path) -> std::io::Result<()> {
    let gone = |e: std::io::Error| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) };
    let prefix = partial_prefix(to);
    let Some(dir) = to.parent() else { return Ok(()) };
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) => return gone(e),
    };
    let mut result = Ok(());
    for entry in entries {
        let done = entry.and_then(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let number = name.strip_prefix(&prefix).and_then(|n| n.strip_suffix(".tmp"));
            if number.is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())) {
                return std::fs::remove_file(entry.path()).or_else(gone);
            }
            Ok(())
        });
        result = result.and(done);
    }
    result
}

/// 別名に写してから置き換える（写しの途中で止まっても、半端な exe を残さない）。
/// 前に途中で止まった写しは先に片付ける。失敗の理由は記録に残す。
pub fn copy_atomic(from: &Path, to: &Path) -> Result<(), String> {
    let dir = to.parent().ok_or("write")?;
    std::fs::create_dir_all(dir).map_err(|_| "write")?;
    let _ = clear_partial_copies(to);
    let tmp = dir.join(format!("{}{}.tmp", partial_prefix(to), std::process::id()));
    let fail = |what: &str, e: std::io::Error| {
        let _ = std::fs::remove_file(&tmp);
        format!("write: could not {what} {}: {e}", to.display())
    };
    std::fs::copy(from, &tmp).map_err(|e| fail("copy UNICREW to", e))?;
    if let Ok(f) = std::fs::OpenOptions::new().write(true).open(&tmp) {
        let _ = f.sync_all();
    }
    // 端末から写しを使っている最中は置き換えられない（Windows は動いている exe を差し替えられない）。少し待って試し直す。
    let mut last = None;
    for wait in [0u64, 200, 800] {
        std::thread::sleep(std::time::Duration::from_millis(wait));
        match std::fs::rename(&tmp, to) {
            Ok(()) => return Ok(()),
            Err(e) => last = Some(e),
        }
    }
    Err(fail("replace", last.unwrap_or_else(|| std::io::Error::other("rename"))))
}

#[cfg(test)]
mod tests;

// ── アプリとのつなぎ ─────────────────────────────────────────────

/// 端末から頼まれたフォルダ。ok=false は「開けない場所だった」（画面で理由を知らせる）。
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct Opened {
    pub folder: String,
    pub ok: bool,
}

/// 端末から頼まれたフォルダを預かる。画面が受け口を作ってから取り出す（起動の途中に届いた分も落とさない）。
/// 続けて届いたときは新しい方だけ残す。
#[derive(Default)]
pub struct PendingOpen(pub std::sync::Mutex<Option<Opened>>);

/// 頼まれたフォルダと、開けるかどうか（手元のドライブのフォルダで、リンクや ".." を含まないか）と、頼んだ時刻。
/// フォルダの指定が無い・古い依頼なら None（前に出すだけ）。
pub fn opened(argv: &[String], now_ms: u128) -> Option<(Opened, u128)> {
    let (asked, sent) = requested_folder(argv, now_ms)?;
    Some((
        match crate::recent_workspaces::local_folder(asked.clone()) {
            Some(folder) => Opened { folder, ok: true },
            None => Opened { folder: asked, ok: false },
        },
        sent,
    ))
}

/// 起動のときの引数から、まだ受けていない依頼だけを取り出す。受けなかったときは理由を書き残す。
fn accept<R: tauri::Runtime>(app: &tauri::AppHandle<R>, argv: &[String]) -> Option<Opened> {
    use tauri::Manager;
    accept_in(app.path().app_local_data_dir().ok().as_deref(), argv, now_ms())
}

fn accept_in(state: Option<&Path>, argv: &[String], now: u128) -> Option<Opened> {
    let Some((request, sent)) = opened(argv, now) else {
        if let (Some(dir), true) = (state, argv.iter().any(|a| a == OPEN_FLAG)) {
            note(dir, "ignored a terminal request that was too old or malformed");
        }
        return None;
    };
    if let Some(dir) = state {
        // 見分けには、整える前の頼まれた文字そのものを使う（起動し直したときにフォルダが消えていても同じ値になる）。
        let asked = requested_folder(argv, now).map(|(a, _)| a).unwrap_or_default();
        if !first_use(dir, sent, &asked, now) {
            note(dir, "ignored a terminal request that was already opened (restart with the same arguments)");
            return None;
        }
    }
    Some(request)
}

fn keep<R: tauri::Runtime>(app: &tauri::AppHandle<R>, request: Opened) {
    use tauri::Manager;
    if let Some(state) = app.try_state::<PendingOpen>() {
        if let Ok(mut v) = state.0.lock() {
            *v = Some(request);
        }
    }
}

/// 2回目の起動（すでに動いているときの `unicrew <フォルダ>`）を受け取る。前に出して、画面に知らせる。
/// 会話の窓を閉じてほかの窓だけ残っているときは、会話の窓を作り直す。
pub fn second_launch(app: &tauri::AppHandle, argv: Vec<String>) {
    use tauri::{Emitter, Manager};
    if let Some(request) = accept(app, &argv) {
        keep(app, request);
    }
    // どちらの画面で開くかを聞いている間は、依頼を預けるだけにする。ここで窓を作ると、答える前に元の画面が開いてしまう。
    if crate::custom_screen::asking() {
        return;
    }
    // 別の場所の UNICREW が消えたあと、動いているこの UNICREW を開き直したときも、端末の unicrew をこちらに合わせる。
    refresh_later(app);
    match app.get_webview_window("main") {
        Some(w) => {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
            // 中身は送らない。画面は知らせを受けたら預けた分を取り出す（同じ依頼を2回扱わないため）。
            let _ = app.emit_to("main", "cli:open-folder", ());
        }
        None => {
            // 作っている途中に次の依頼が来ても、二重には作らない（依頼は預けてあるので、できた窓が取り出す）。
            static CREATING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
            if !CREATING.swap(true, std::sync::atomic::Ordering::SeqCst) {
                if let Err(e) = crate::conversation_window::create_main(app) {
                    if let Ok(dir) = app.path().app_local_data_dir() {
                        note(&dir, &format!("could not reopen the main window: {e}"));
                    }
                }
                crate::attention::mark_own_screen(app);
                CREATING.store(false, std::sync::atomic::Ordering::SeqCst);
            }
        }
    }
}

/// 配布版として入っているときだけ true。開発版と、手元で作った target\debug・target\release の版は
/// 配布版と同じ名前・保存先を使うので、単一起動も PATH の変更もしない（入っている UNICREW と取り合わないため）。
/// いまは Windows だけ（Mac・Linux では単一起動も付けず、これまでどおり動かす）。
/// 手元で作った版は、cargo が作る ".fingerprint" が実行ファイルの隣にあることで見分ける
/// （target\debug・target\release・target\<機種>\release・CARGO_TARGET_DIR のどれでも）。
pub fn installed_build() -> bool {
    if cfg!(debug_assertions) || !cfg!(windows) {
        return false;
    }
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| !d.join(".fingerprint").is_dir()))
        .unwrap_or(false)
}

fn places<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<Places, String> {
    use tauri::Manager;
    let state = app.path().app_local_data_dir().map_err(|_| "path")?;
    let exe = std::env::current_exe().map_err(|_| "path")?;
    let exe = crate::providers::claude_sdk::plain_path(&exe).to_str().ok_or("path")?.to_string();
    Ok(Places { bin: state.join("bin"), state, exe })
}

fn unsupported() -> Status {
    Status { supported: false, installed: false, launcher: String::new(), shadowed_by: None, stale: false, target: String::new(), target_found: false, leftover: false }
}

/// 開発版は配布版と保存先を共有するので、開発版からは入れない（入れると開発中の実行ファイルを指してしまう）。
fn available() -> bool {
    cfg!(windows) && installed_build()
}

/// 入れる・外す・起動のときの写し直しを、同時に走らせない（途中で消し合うと、印の無い写しが残るため）。
#[cfg(windows)]
static WORK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 状態を調べる。PATH の各フォルダを見に行く（ネットワークの場所は待たされることがある）ので、画面を止めないよう別の糸で行う。
#[tauri::command]
pub async fn cli_command_status(app: tauri::AppHandle) -> Status {
    if !available() {
        return unsupported();
    }
    #[cfg(windows)]
    if let Ok(p) = places(&app) {
        return tauri::async_runtime::spawn_blocking(move || {
            let env = windows_env::Registry::user();
            // 入れる・外すの途中の状態を返さないよう、終わるのを待ってから読む（途中で設定を開き直したときも正しく出る）。
            let now = {
                let _work = WORK.lock().unwrap_or_else(|e| e.into_inner());
                own_status(&env, &p)
            };
            // PATH の中の遅いネットワークの場所を見に行くのは鍵を放してから（その間、入れる・外すを待たせない）。
            with_shadow(&env, &p, now)
        })
            .await
            .unwrap_or_else(|_| unsupported());
    }
    let _ = &app;
    unsupported()
}

/// UNICREW の中で新しく開く端末でもすぐ使えるよう、このアプリ自身の PATH も記録に合わせる
/// （記録を変えても、動いているアプリの PATH は変わらないため）。
#[cfg(windows)]
fn sync_process_path(dir: &str, on: bool) {
    let Some(current) = std::env::var_os("PATH").and_then(|v| v.into_string().ok()) else { return };
    let next = if on { path_with(&current, dir) } else { path_without(&current, dir) };
    if let Some(next) = next {
        std::env::set_var("PATH", next);
    }
}

#[tauri::command]
pub async fn cli_command_set(app: tauri::AppHandle, on: bool) -> Result<Status, String> {
    if !available() {
        return Err("unsupported".into());
    }
    #[cfg(windows)]
    {
        let p = places(&app)?;
        // PATH の知らせは応答しない窓を窓ごとに5秒まで待つ（窓が多いと合わせてもっとかかる）ので、画面を止めないよう別の糸で行う。
        return tauri::async_runtime::spawn_blocking(move || {
            use tauri::Emitter;
            let work = WORK.lock().unwrap_or_else(|e| e.into_inner());
            let mut env = windows_env::Registry::user();
            let result = if on { install(&mut env, &p) } else { remove(&mut env, &p) };
            if let Err(e) = &result {
                note(&p.state, &format!("could not {} the terminal command: {e}", if on { "install" } else { "remove" }));
            }
            if let (Ok(dir), Ok((raw, _))) = (p.bin_text(), env.read_path()) {
                sync_process_path(&dir, raw.split(';').any(|e| same_entry(e, &dir)));
            }
            drop(work);
            // 待っている間に設定を開き直していると、その画面は変える前の状態を読んでいることがある。終わったと伝えて読み直させる。
            let _ = app.emit("cli:status-changed", ());
            result.map(|now| with_shadow(&env, &p, now))
        })
        .await
        .map_err(|_| "failed".to_string())?;
    }
    #[allow(unreachable_code)]
    {
        let _ = (&app, on);
        Err("unsupported".into())
    }
}

#[tauri::command]
pub fn cli_take_open_folder(state: tauri::State<'_, PendingOpen>) -> Option<Opened> {
    state.0.lock().ok().and_then(|mut v| v.take())
}

/// 起動のとき：渡されたフォルダを預かり、入っている起動用の文を今の場所に合わせる。
pub fn on_start<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    // 文字として読めない引数があっても起動は止めない（std::env::args は止まる）。読めないフォルダ名は開けないと知らせる。
    let raw: Vec<std::ffi::OsString> = std::env::args_os().collect();
    let argv: Vec<String> = raw.iter().map(|a| a.to_string_lossy().into_owned()).collect();
    if let Some(mut request) = accept(app, &argv) {
        if raw.iter().any(|a| a.to_str().is_none()) {
            request.ok = false;
        }
        keep(app, request);
    }
    refresh_later(app);
}

/// 本体を新しくした・動かした後は、写しと印を今の UNICREW に合わせる（数十MBを写すので、待たせないよう別の糸で）。
fn refresh_later<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    #[cfg(windows)]
    if available() {
        if let Ok(p) = places(app) {
            let app = app.clone();
            std::thread::spawn(move || {
                use tauri::Emitter;
                let _work = WORK.lock().unwrap_or_else(|e| e.into_inner());
                if let Err(e) = refresh(&mut windows_env::Registry::user(), &p) {
                    note(&p.state, &format!("could not update the terminal command: {e}"));
                }
                // 設定を開いたままでも、知らせを今の状態に合わせ直せるように伝える（途中で失敗しても、印は変わっていることがある）。
                drop(_work);
                let _ = app.emit("cli:status-changed", ());
            });
        }
    }
    let _ = app;
}
