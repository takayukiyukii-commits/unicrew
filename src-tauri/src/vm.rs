//! AI 専用の部屋（WSL2 の中の、UNICREW だけが使う Linux）。
//!
//! - 部屋の AI（利用者 ai・uid 47100）は、PC のファイルを見られない（Windows のドライブを自動で見せない）。
//!   見せるのは、その仕事の作業フォルダ1つだけ（/work/<名前> に開く）。
//! - Windows のプログラムを呼べない（interop を切る）。
//! - 外への通信は、部屋の中の関所（room/room_proxy.py・127.0.0.1:47180）以外へ出られない（room/firewall.sh）。
//!   関所は「どこへ・どれだけ」を記録し、「通してよい行き先だけ」のときは他を止める。
//! - 🚨 守りが効いていることを確かめられないときは、AI を起動しない（room/check.sh が 0 でなければ断る）。
//! - 🚨 WSL2 の部屋どうしは通信の仕組みを共有している。塞ぐのは uid 47100 だけ（利用者の他の Linux には触れない）。
//!
//! Windows のみ。ほかの OS では「まだ使えません」と返す。

use serde::Serialize;
use std::io::Write as _;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::Emitter;

pub const ROOM_VERSION: &str = "4";
static IN_USE: AtomicBool = AtomicBool::new(false);
/// 関所の決め方を部屋へ渡す処理を1本ずつにする（古い決め方が後から上書きしないように）。
static CONF_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 部屋の名前（試験のときだけ UNICREW_ROOM_NAME で変えられる）。
pub fn room_name() -> String {
    std::env::var("UNICREW_ROOM_NAME").ok().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "UNICREW-AI".into())
}

/// 部屋の置き場（既定は %LOCALAPPDATA%/UNICREW/ai-room。UNICREW_ROOM_LOCATION で変えられる）。
pub fn room_location() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("UNICREW_ROOM_LOCATION") {
        if !p.trim().is_empty() {
            return Some(PathBuf::from(p));
        }
    }
    dirs::data_local_dir().map(|d| d.join("UNICREW").join("ai-room"))
}

const FILES: &[(&str, &str)] = &[
    ("room_proxy.py", include_str!("../room/room_proxy.py")),
    ("firewall.sh", include_str!("../room/firewall.sh")),
    ("check.sh", include_str!("../room/check.sh")),
    ("run.sh", include_str!("../room/run.sh")),
    ("run-inner.sh", include_str!("../room/run-inner.sh")),
    ("selftest.sh", include_str!("../room/selftest.sh")),
    ("fwd.py", include_str!("../room/fwd.py")),
    ("unicrew-room.service", include_str!("../room/unicrew-room.service")),
    ("wsl.conf", include_str!("../room/wsl.conf")),
    ("provision.sh", include_str!("../room/provision.sh")),
];

/// 作業フォルダに付ける部屋の中の名前（同じフォルダなら同じ名前・英数字だけ）。
pub fn work_name(win_path: &str) -> String {
    let norm = win_path.trim().trim_end_matches(['\\', '/']).replace('/', "\\").to_lowercase();
    let mut h: u64 = 0xcbf29ce484222325;
    for b in norm.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    let base: String = norm
        .rsplit('\\')
        .next()
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(24)
        .collect();
    if base.is_empty() {
        format!("w{h:012x}").chars().take(13).collect()
    } else {
        format!("{base}-{:08x}", (h & 0xffff_ffff) as u32)
    }
}

/// 部屋で AI を動かすときの、wsl.exe への引数。
/// root で run.sh を呼び、仕事ごとの空間を作ってから AI（uid 47100）に権限を落として起動する。
/// 🚨 パスや引数はシェルを通さず -e でそのまま渡す（引用符・$・改行を命令として読ませない）。
pub fn launch_args(room: &str, win_path: &str, work: &str, program: &str, extra: &[String]) -> Vec<String> {
    let mut v: Vec<String> = vec![
        "-d".into(), room.into(), "-u".into(), "root".into(), "-e".into(),
        "/opt/unicrew/run.sh".into(), win_path.into(), work.into(), program.into(),
    ];
    v.extend(extra.iter().cloned());
    v
}

/// 部屋の名前の一覧（wsl -l -q）から、その名前があるか。
pub fn list_has(output: &str, name: &str) -> bool {
    output.lines().map(|l| l.trim().trim_matches('\u{feff}').trim_matches('\0')).any(|l| l.eq_ignore_ascii_case(name))
}

/// 窓を出さずに起動する（同期版。部屋の操作は spawn_blocking の中で順に動かす）。
fn silent(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

fn wsl() -> Command {
    let mut c = silent("wsl.exe");
    c.env("WSL_UTF8", "1");
    // 部屋の中の作業に、PC 側の中継を持ち込まない（部屋は自分の関所を使う）
    for k in crate::egress::PROXY_VARS {
        c.env_remove(k);
    }
    c
}

/// wsl の出力を読む（WSL_UTF8 が効かない古い版の UTF-16 も読む）。
fn decode(b: &[u8]) -> String {
    if b.len() >= 2 && b.iter().skip(1).step_by(2).take(16).all(|x| *x == 0) {
        let u: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        return String::from_utf16_lossy(&u);
    }
    String::from_utf8_lossy(b).to_string()
}

struct Out {
    ok: bool,
    code: i32,
    text: String,
}

fn run(mut c: Command, input: Option<&[u8]>) -> Result<Out, String> {
    c.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() });
    c.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = c.spawn().map_err(|e| format!("WSL を起動できませんでした（{e}）"))?;
    if let Some(data) = input {
        if let Some(mut si) = child.stdin.take() {
            let _ = si.write_all(data);
        }
    }
    let o = child.wait_with_output().map_err(|e| format!("WSL の結果を読めませんでした（{e}）"))?;
    let mut text = decode(&o.stdout);
    let err = decode(&o.stderr);
    if !err.trim().is_empty() {
        text.push('\n');
        text.push_str(&err);
    }
    Ok(Out { ok: o.status.success(), code: o.status.code().unwrap_or(-1), text })
}

/// 🚨 `wsl.exe --` は命令を一度ログインシェルに通すので、`$(…)` や `$i` が外側で先に展開される
/// （2026-12-05 実測：一時ファイル名 `$t` が空になり、ログイン情報が部屋へ写らなかった）。必ず `-e` でシェルを通さずに渡す。
fn root(room: &str, script: &str, input: Option<&[u8]>) -> Result<Out, String> {
    let mut c = wsl();
    c.args(["-d", room, "-u", "root", "-e", "sh", "-c", script]);
    run(c, input)
}

fn put_file(room: &str, dest: &str, data: &[u8], mode: &str) -> Result<(), String> {
    let script = format!("mkdir -p \"$(dirname '{dest}')\" && cat > '{dest}.tmp' && chmod {mode} '{dest}.tmp' && mv '{dest}.tmp' '{dest}'");
    let o = root(room, &script, Some(data))?;
    if o.ok { Ok(()) } else { Err(format!("部屋へファイルを置けませんでした（{dest}）：{}", o.text.trim())) }
}

pub fn wsl_ok() -> bool {
    if !cfg!(target_os = "windows") {
        return false;
    }
    let mut c = wsl();
    c.arg("--status");
    matches!(run(c, None), Ok(o) if o.ok)
}

pub fn room_exists(room: &str) -> bool {
    let mut c = wsl();
    c.args(["-l", "-q"]);
    matches!(run(c, None), Ok(o) if list_has(&o.text, room))
}

#[derive(Serialize, Clone)]
pub struct RoomStatus {
    pub supported: bool,
    pub wsl_ok: bool,
    pub exists: bool,
    pub ready: bool,
    pub in_use: bool,
    pub name: String,
    pub location: Option<String>,
    /// いまの状態を一言で（画面にそのまま出す）
    pub message: String,
}

#[tauri::command]
pub async fn room_status() -> RoomStatus {
    tauri::async_runtime::spawn_blocking(status_blocking).await.unwrap_or_else(|_| RoomStatus {
        supported: false, wsl_ok: false, exists: false, ready: false, in_use: false, name: room_name(), location: None,
        message: "部屋の様子を確かめられませんでした".into(),
    })
}

fn status_blocking() -> RoomStatus {
    let name = room_name();
    let location = room_location().map(|p| p.to_string_lossy().to_string());
    let mk = |supported, wsl_ok, exists, ready, message: &str| RoomStatus {
        supported, wsl_ok, exists, ready, in_use: IN_USE.load(Ordering::Relaxed), name: name.clone(), location: location.clone(), message: message.into(),
    };
    if !cfg!(target_os = "windows") {
        return mk(false, false, false, false, "AI 専用の部屋は、いまは Windows だけで使えます");
    }
    if !wsl_ok() {
        return mk(true, false, false, false, "この PC では Windows の機能「WSL」がまだ使えません。下のボタンで入れられます（入れたあと PC の再起動が要ります）");
    }
    if !room_exists(&name) {
        return mk(true, true, false, false, "まだ部屋がありません。「部屋を作る」を押すと、5〜10分ほどで用意できます");
    }
    let ready = matches!(root(&name, "cat /opt/unicrew/VERSION 2>/dev/null", None), Ok(o) if o.text.trim() == ROOM_VERSION);
    if ready {
        mk(true, true, true, true, "部屋は使える状態です。AI は作業フォルダの中だけを見て、通信は関所を通ります")
    } else {
        mk(true, true, true, false, "部屋の準備が途中で止まっています。「部屋を整え直す」を押すと続きから整えます")
    }
}

#[derive(Serialize, Clone)]
struct Progress {
    step: String,
    text: String,
}

fn emit(app: &tauri::AppHandle, step: &str, text: &str) {
    let _ = app.emit("room://progress", Progress { step: step.into(), text: text.into() });
}

type Report<'a> = &'a dyn Fn(&str, &str);

/// 部屋を作る（あれば整え直す）。何度押しても同じ結果になる。
#[tauri::command]
pub async fn room_create(app: tauri::AppHandle) -> Result<RoomStatus, String> {
    tauri::async_runtime::spawn_blocking(move || create_with(&|s, t| emit(&app, s, t))).await.map_err(|e| e.to_string())?
}

pub fn create_with(emit: Report) -> Result<RoomStatus, String> {
    if !cfg!(target_os = "windows") {
        return Err("AI 専用の部屋は、いまは Windows だけで使えます".into());
    }
    if !wsl_ok() {
        return Err("Windows の機能「WSL」がまだ使えません。先に「WSL を入れる」を押してください".into());
    }
    let name = room_name();
    if !room_exists(&name) {
        let loc = room_location().ok_or("部屋の置き場を決められませんでした")?;
        std::fs::create_dir_all(&loc).map_err(|e| format!("部屋の置き場を作れませんでした（{e}）"))?;
        emit("download", "部屋のもと（Ubuntu）を取り寄せています（数分かかります）");
        let mut c = wsl();
        c.args(["--install", "Ubuntu-24.04", "--name", &name, "--location"]).arg(&loc).arg("--no-launch");
        let o = run(c, None)?;
        if !o.ok || !room_exists(&name) {
            return Err(format!("部屋のもとを入れられませんでした。ネットにつながっているか確かめて、もう一度押してください（{}）", o.text.trim()));
        }
    }
    emit("files", "部屋に守りの仕組みを置いています");
    for (n, body) in FILES {
        // 取り出し方によっては Windows の改行（CRLF）が混ざる。Linux の台本は LF でないと動かないので外す
        let lf = body.replace("\r\n", "\n");
        put_file(&name, &format!("/opt/unicrew/{n}"), lf.as_bytes(), if n.ends_with(".sh") || n.ends_with(".py") { "755" } else { "644" })?;
    }
    emit("provision", "部屋に道具（Node.js・Claude Code・Codex）を入れています（5分ほど）");
    let o = root(&name, "/opt/unicrew/provision.sh", None)?;
    if !o.ok || !o.text.contains("provision-ok") {
        let last: Vec<&str> = o.text.lines().filter(|l| l.starts_with("STEP ")).collect();
        let step = last.last().map(|s| s.trim_start_matches("STEP ")).unwrap_or("最初");
        // 容量不足はネットの問題ではない。空きを増やさないと何度押しても同じところで止まる
        // provision.sh は最初に古い記録を消すので、ここで見つかるのは今回の失敗だけ
        let full = o.text.contains("No space left") || o.text.contains("ENOSPC")
            || root(&name, "grep -l -E 'ENOSPC|No space left' /var/log/unicrew-*.log 2>/dev/null | head -1", None).map(|x| !x.text.trim().is_empty()).unwrap_or(false);
        if full {
            return Err(format!("部屋の準備が途中で止まりました（{step}）。部屋の置き場のドライブの空きが足りません。2GB 以上空けてから「部屋を整え直す」を押してください"));
        }
        return Err(format!(
            "部屋の準備が途中で止まりました（{step}）。ネットにつながっているか確かめて、「部屋を整え直す」を押してください。くり返し止まるときは、部屋の中の /var/log/unicrew-npm.log に詳しい理由があります"
        ));
    }
    emit("restart", "設定を効かせるため、部屋を入れ直しています");
    let mut c = wsl();
    c.args(["--terminate", &name]);
    let _ = run(c, None);
    emit("check", "守りが効いているかを確かめています");
    self_test(&name)?;
    emit("done", "部屋ができました");
    Ok(status_blocking())
}

/// 守りの確かめ。AI と同じ空間・同じ権限で selftest.sh を動かし、穴が1つでもあれば断る。
pub fn self_test(room: &str) -> Result<(), String> {
    let o = root(room, "systemctl start unicrew-room.service; i=0; until /opt/unicrew/check.sh >/dev/null 2>&1; do i=$((i+1)); [ $i -ge 30 ] && break; sleep 0.5; done; /opt/unicrew/check.sh", None)?;
    if !o.text.contains("ready") {
        return Err(format!("部屋の守りが効いていません（{}）。「部屋を整え直す」を押してください", o.text.trim()));
    }
    let dir = room_location().ok_or("部屋の置き場を決められませんでした")?.join("selftest-work");
    std::fs::create_dir_all(&dir).map_err(|e| format!("確かめ用のフォルダを作れませんでした（{e}）"))?;
    let mut c = wsl();
    c.args(launch_args(room, &dir.to_string_lossy(), "selftest", "selftest", &[]));
    let o = run(c, None)?;
    let t = &o.text;
    let holes = [
        ("NOT-AI-USER", "AI が決めた利用者で動いていません"),
        ("DRIVE-VISIBLE", "部屋の AI から PC のドライブが見えてしまいます"),
        ("OTHER-WORK-VISIBLE", "部屋の AI からほかの仕事の作業フォルダが見えてしまいます"),
        ("INTEROP-ON", "部屋の AI が Windows のプログラムを呼べてしまいます"),
        ("DBUS-VISIBLE", "部屋の AI から部屋の管理の窓口が見えてしまいます"),
        ("SHARED-WSL-VISIBLE", "部屋の AI からほかの Linux と共有の場所が見えてしまいます"),
        ("PID-SHARED", "部屋の AI からほかの仕事の AI が見えてしまいます"),
        ("TMP-SHARED", "部屋の AI の一時の置き場がほかの仕事と共有になっています"),
        ("CONF-WRITABLE", "部屋の AI が関所の決め方を書き換えられてしまいます"),
        ("DIRECT-OPEN", "部屋の AI が関所を通らずに外へ出られてしまいます"),
        ("DNS-OPEN", "部屋の AI が名前引き（DNS）で外とやり取りできてしまいます"),
        ("LOOPBACK-RELAY", "部屋の AI が関所を通して PC の中のサービスにつなげてしまいます"),
    ];
    for (k, msg) in holes {
        if t.contains(k) {
            return Err(format!("{msg}。「部屋を整え直す」を押してください"));
        }
    }
    if !t.contains("WORK-WRITABLE") {
        return Err(format!("部屋の AI が作業フォルダに書けませんでした（{}）。「部屋を整え直す」を押してください", t.trim()));
    }
    if !t.contains("PROXY-OK") {
        return Err("部屋から外へつながりませんでした。ネットにつながっているか確かめてください".into());
    }
    // 二重の守り：万一 AI が仕事の空間の外で動いても、関所以外へは出られない
    let mut c = wsl();
    c.args(["-d", room, "-u", "ai", "-e", "sh", "-c", "curl -sS -o /dev/null --max-time 6 --noproxy '*' https://api.anthropic.com/ >/dev/null 2>&1 && echo DIRECT-OPEN; true"]);
    if run(c, None)?.text.contains("DIRECT-OPEN") {
        return Err("部屋の AI が関所を通らずに外へ出られてしまいます。「部屋を整え直す」を押してください".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn room_install_wsl() -> Result<(), String> {
    // 管理者の確認が出る。入れたあと再起動が要る
    tauri::async_runtime::spawn_blocking(|| {
        let mut c = silent("powershell.exe");
        c.args(["-NoProfile", "-Command", "Start-Process wsl.exe -ArgumentList '--install','--no-distribution' -Verb RunAs"]);
        run(c, None).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn room_remove() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let name = room_name();
        // 一覧が取れないときは「部屋が無い」と決めない（消せていないのに設定だけ外れる）
        let mut lc = wsl();
        lc.args(["-l", "-q"]);
        let list = run(lc, None)?;
        if !list.ok {
            return Err(format!("部屋があるかを確かめられませんでした（{}）。PC を再起動してから、もう一度押してください", list.text.trim()));
        }
        if !list_has(&list.text, &name) {
            IN_USE.store(false, Ordering::Relaxed);
            return Ok(());
        }
        let mut c = wsl();
        c.args(["--unregister", &name]);
        let o = run(c, None)?;
        if !o.ok {
            return Err(format!("部屋を消せませんでした（{}）", o.text.trim()));
        }
        // 消せたあとで「使っていない」にする（消せずに残った部屋の記録と決め方の受け渡しを止めない）
        IN_USE.store(false, Ordering::Relaxed);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// ログイン情報として形が正しいか（部屋の中で書き換えられた物を PC へ持ち帰らないための確かめ）。
pub fn login_looks_valid(kind: &str, text: &str) -> bool {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else { return false };
    // 長さだけでなく、決まった書き出しと文字の種類まで見る（部屋の AI が作った適当な値で PC の正しい情報を上書きしない）
    let s = |p: &str, head: &str, min: usize| {
        v.pointer(p).and_then(|x| x.as_str()).map_or(false, |x| {
            x.len() >= min && x.starts_with(head) && x.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        })
    };
    match kind {
        "claude" => s("/claudeAiOauth/accessToken", "sk-ant-", 40) && s("/claudeAiOauth/refreshToken", "sk-ant-", 40),
        "codex" => (s("/tokens/access_token", "", 40) && s("/tokens/refresh_token", "", 20)) || s("/OPENAI_API_KEY", "sk-", 40),
        _ => false,
    }
}

/// 部屋の利用者 ai として動かす（ログイン情報の読み書きは root でしない＝部屋の中のリンクで別のファイルを書かされない）。
fn as_ai(room: &str, script: &str, input: Option<&[u8]>) -> Result<Out, String> {
    let mut c = wsl();
    // 部屋の AI が置いた FIFO などで止まり続けないよう、20秒で打ち切る
    c.args(["-d", room, "-u", "ai", "-e", "timeout", "20", "sh", "-c", script]);
    run(c, input)
}

/// ログイン情報の受け渡し（PC ⇔ 部屋）。新しいほうを正にする。
/// 部屋から PC へ持ち帰るのは、形が正しく、時刻が未来でないときだけ。
fn sync_login(room: &str) {
    let Some(home) = dirs::home_dir() else { return };
    let codex_home = std::env::var("CODEX_HOME").ok().map(PathBuf::from).unwrap_or_else(|| home.join(".codex"));
    let pairs = [
        ("claude", home.join(".claude").join(".credentials.json"), ".claude", ".credentials.json"),
        ("codex", codex_home.join("auth.json"), ".codex", "auth.json"),
    ];
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    for (kind, host, dir, file) in pairs {
        let inside = format!("$HOME/{dir}/{file}");
        let host_mtime = std::fs::metadata(&host).and_then(|m| m.modified()).ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs());
        let room_mtime = as_ai(room, &format!("stat -c %Y \"{inside}\" 2>/dev/null"), None).ok()
            .and_then(|o| o.text.trim().parse::<u64>().ok())
            .filter(|t| *t <= now + 300); // 未来の時刻は信じない
        match (host_mtime, room_mtime) {
            (Some(h), r) if r.map_or(true, |r| h >= r) => {
                if let Ok(data) = std::fs::read(&host) {
                    if login_looks_valid(kind, &String::from_utf8_lossy(&data)) {
                        // 一時ファイルは毎回新しく作る（決まった名前だと、AI が先に FIFO を置いて止められる）
                        let s = format!("umask 077; mkdir -p \"$HOME/{dir}\" && t=$(mktemp \"$HOME/{dir}/.unicrew-XXXXXX\") && cat > \"$t\" && mv -f \"$t\" \"{inside}\"");
                        let _ = as_ai(room, &s, Some(&data));
                    }
                }
            }
            (_, Some(_)) => {
                // 普通のファイルだけを読む（FIFO・リンクは読まない）
                if let Ok(o) = as_ai(room, &format!("[ -f \"{inside}\" ] && [ ! -L \"{inside}\" ] && head -c 65536 \"{inside}\""), None) {
                    let text = o.text.trim();
                    if o.ok && login_looks_valid(kind, text) {
                        if let Some(parent) = host.parent() {
                            let _ = std::fs::create_dir_all(parent);
                        }
                        // 置き換える前に、いまの PC のログイン情報を控えておく（戻せるように）
                        if host.exists() {
                            let _ = std::fs::copy(&host, host.with_extension("json.unicrew-bak"));
                        }
                        let tmp = host.with_extension("json.unicrew-tmp");
                        if std::fs::write(&tmp, text.as_bytes()).is_ok() {
                            let _ = std::fs::rename(&tmp, &host);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    // Claude Code の最初の案内（色の選び方など）で止まらないようにする
    let _ = as_ai(room, "[ -e \"$HOME/.claude.json\" ] || echo '{\"hasCompletedOnboarding\":true}' > \"$HOME/.claude.json\"", None);
}

/// 関所の決め方（記録だけ／通してよい行き先だけ）を部屋へ渡す。
pub fn push_egress_conf(room: &str) -> Result<(), String> {
    let Some(st) = crate::egress::state() else { return Err("関所がまだ準備中です".into()) };
    let mode = match st.mode() {
        crate::egress::Mode::Record => "record",
        crate::egress::Mode::Allowlist => "allowlist",
        crate::egress::Mode::Off => "off",
    };
    let body = serde_json::json!({ "mode": mode, "allow": st.allow_list() }).to_string();
    put_file(room, "/var/lib/unicrew/egress.json", body.as_bytes(), "644")
}

/// いまの決め方を部屋へ渡す（1本ずつ・渡す直前の決め方を読む）。
fn push_latest(room: &str) -> Result<(), String> {
    let _g = CONF_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    push_egress_conf(room)
}

/// 関所の決め方を変えたとき、部屋を使っていれば部屋にも渡す（裏で）。
pub fn on_egress_changed() {
    if IN_USE.load(Ordering::Relaxed) {
        std::thread::spawn(|| {
            // 渡せなかったら少し待って3回まで試す（次に AI を起動するときも必ず渡し直す）
            for _ in 0..3 {
                if push_latest(&room_name()).is_ok() {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_secs(2));
            }
        });
    }
}

#[derive(Serialize)]
pub struct LaunchSpec {
    pub program: String,
    pub args: Vec<String>,
    /// 部屋の中の作業フォルダ（/work/<名前>）
    pub work_dir: String,
}

/// 部屋で AI を動かす準備をして、ターミナルに渡す起動の中身を返す。
/// 守りが効いていなければ断る（AI を起動しない）。
#[tauri::command]
pub async fn room_prepare(workspace: String, program: String, args: Vec<String>) -> Result<LaunchSpec, String> {
    tauri::async_runtime::spawn_blocking(move || prepare_blocking(&workspace, &program, &args))
        .await
        .map_err(|e| e.to_string())?
}

pub fn prepare_blocking(workspace: &str, program: &str, args: &[String]) -> Result<LaunchSpec, String> {
    if workspace.trim().is_empty() {
        return Err("作業フォルダが決まっていません".to_string());
    }
    let name = room_name();
    if !room_exists(&name) {
        return Err("まだ部屋がありません。「ファイル」メニューの「AIの守り」で「部屋を作る」を押してください（部屋を使わないときは、同じ画面で「部屋で動かす」をオフにします）".into());
    }
    let prog = crate::egress::tag_for_program(program);
    if !["claude", "codex"].contains(&prog.as_str()) {
        return Err("部屋で動かせるのは、いまは Claude Code と Codex だけです".into());
    }
    let ver = root(&name, "cat /opt/unicrew/VERSION 2>/dev/null", None)?;
    if ver.text.trim() != ROOM_VERSION {
        return Err("部屋が古いか準備の途中です（アプリの更新で部屋の作りが変わったときも出ます）。「ファイル」メニューの「AIの守り」で「部屋を整え直す」を押してください".into());
    }
    let o = root(&name, "systemctl start unicrew-room.service >/dev/null 2>&1; i=0; until /opt/unicrew/check.sh >/dev/null 2>&1; do i=$((i+1)); [ $i -ge 20 ] && break; sleep 0.5; done; /opt/unicrew/check.sh", None)?;
    if !o.text.contains("ready") {
        return Err(format!("部屋の守りを確かめられなかったので、AI を起動しませんでした（{}）。「ファイル」メニューの「AIの守り」で「部屋を整え直す」を押してください", o.text.trim()));
    }
    // 先に「使っている」を立ててから決め方を渡す（この間に決め方が変わっても取りこぼさない）
    IN_USE.store(true, Ordering::Relaxed);
    // 🚨 決め方を渡せなかったら起動しない（部屋に古い「記録だけ」が残ったまま AI が動いてしまう）
    push_latest(&name).map_err(|e| format!("通信の決め方を部屋へ渡せなかったので、AI を起動しませんでした（{e}）"))?;
    sync_login(&name);
    let work = work_name(workspace);
    let win = workspace.replace('/', "\\");
    Ok(LaunchSpec { program: "wsl.exe".into(), args: launch_args(&name, &win, &work, &prog, args), work_dir: format!("/work/{work}") })
}

/// 部屋の時計のいま（ミリ秒）。部屋が動いていなければ None（起こさない）。
/// 部屋の記録の時刻は部屋の時計なので、境界も部屋の時計で引く（PC の時計とずれていることがある）。
pub fn room_now_ms() -> Option<u64> {
    if !IN_USE.load(Ordering::Relaxed) {
        return None;
    }
    let name = room_name();
    let mut lc = wsl();
    lc.args(["-l", "--running", "-q"]);
    if !matches!(run(lc, None), Ok(o) if list_has(&o.text, &name)) {
        return None;
    }
    let mut c = wsl();
    c.args(["-d", &name, "-u", "root", "-e", "date", "+%s%3N"]);
    run(c, None).ok().and_then(|o| o.text.trim().parse::<u64>().ok())
}

/// 部屋の関所の記録（今日と昨日の最後の500行ずつ）を読む。部屋を使っていないときは読まない（部屋を起こさない）。
/// 🚨 \\wsl.localhost からは読めない部屋がある（2026-12-05 実測）ので、部屋の中で読んで受け取る。
pub fn room_events() -> Vec<crate::egress::EgressEvent> {
    if !IN_USE.load(Ordering::Relaxed) {
        return vec![];
    }
    let name = room_name();
    // 止まっている部屋は起こさない（画面を開いているだけで部屋が動き出さないように）
    let mut lc = wsl();
    lc.args(["-l", "--running", "-q"]);
    if !matches!(run(lc, None), Ok(o) if list_has(&o.text, &name)) {
        return vec![];
    }
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let days: Vec<String> = [1u64, 0].iter().map(|b| crate::egress::log_file_name_pub(now.saturating_sub(b * 86_400_000))).collect();
    // 名前は日付だけ（数字と - と .jsonl）なので、そのまま並べてよい
    if !days.iter().all(|d| d.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')) {
        return vec![];
    }
    let script = days.iter().map(|d| format!("tail -n 500 /var/lib/unicrew/traffic/{d} 2>/dev/null;")).collect::<String>() + " true";
    let mut c = wsl();
    c.args(["-d", &name, "-u", "root", "-e", "sh", "-c", &script]);
    match run(c, None) {
        Ok(o) => o.text.split('\n').filter(|l| l.trim_start().starts_with('{')).filter_map(|l| serde_json::from_str::<crate::egress::EgressEvent>(l.trim()).ok()).collect(),
        Err(_) => vec![],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 本物の WSL で部屋を作って守りを確かめる（重いので普段は動かさない）。
    /// UNICREW_ROOM_NAME=UNICREW-AI-TEST UNICREW_ROOM_LOCATION=D:\\… cargo test --lib room_live -- --ignored --nocapture
    #[test]
    #[ignore]
    fn room_live() {
        assert_ne!(room_name(), "UNICREW-AI", "試験は UNICREW_ROOM_NAME で別名にする");
        let r = create_with(&|s, t| eprintln!("[{s}] {t}"));
        match &r {
            Ok(st) => eprintln!("ready={} {}", st.ready, st.message),
            Err(e) => eprintln!("ERR {e}"),
        }
        assert!(r.unwrap().ready);
    }

    /// 本物の部屋で「ターミナルから部屋で起動する」流れを通す（room_live の後に）。
    /// 守りの穴が無いこと・変わった名前のフォルダでも開けること・関所の記録に room-claude が残ることまで見る。
    #[test]
    #[ignore]
    fn room_prepare_live() {
        assert_ne!(room_name(), "UNICREW-AI");
        crate::egress::init_for_test();
        let dir = std::env::var("UNICREW_ROOM_WORK").expect("UNICREW_ROOM_WORK");
        std::fs::create_dir_all(&dir).unwrap();
        let spec = prepare_blocking(&dir, "claude", &["-p".into(), "「部屋のテスト」とだけ返して".into()]).expect("prepare");
        eprintln!("spec: {} {:?}", spec.program, spec.args);
        let mut c = wsl();
        c.args(&spec.args);
        let o = run(c, None).unwrap();
        eprintln!("claude says: {}", o.text.trim());
        assert!(o.ok, "claude failed: {}", o.text);
        // 同じ作業フォルダで、AI と同じ空間・権限の確かめを走らせる（穴が無く、書けて、関所経由で出られる）
        let mut c = wsl();
        c.args(launch_args(&room_name(), &dir, &work_name(&dir), "selftest", &[]));
        let t = run(c, None).unwrap().text;
        eprintln!("selftest: {}", t.trim());
        assert!(t.contains("WORK-WRITABLE") && t.contains("PROXY-OK"), "{t}");
        for k in ["NOT-AI-USER", "DRIVE-VISIBLE", "OTHER-WORK-VISIBLE", "INTEROP-ON", "DBUS-VISIBLE", "SHARED-WSL-VISIBLE", "PID-SHARED", "TMP-SHARED", "CONF-WRITABLE", "DIRECT-OPEN", "DNS-OPEN", "LOOPBACK-RELAY"] {
            assert!(!t.contains(k), "{k}: {t}");
        }
        // 引用符・$ を含むフォルダ名でも、命令として読まれずそのフォルダが開く
        let odd = std::path::Path::new(&dir).join("it's $(echo x)");
        std::fs::create_dir_all(&odd).unwrap();
        let mut c = wsl();
        c.args(launch_args(&room_name(), &odd.to_string_lossy(), &work_name(&odd.to_string_lossy()), "selftest", &[]));
        let t = run(c, None).unwrap().text;
        assert!(t.contains("WORK-WRITABLE"), "odd path: {t}");
        // 関所の記録
        let evs = room_events();
        eprintln!("room events: {:?}", evs.iter().map(|e| (&e.tag, &e.host, e.sent, e.received)).collect::<Vec<_>>());
        assert!(evs.iter().any(|e| e.tag == "room-claude" && e.host.contains("anthropic")));
    }

    #[test]
    fn work_name_is_stable_and_safe() {
        let a = work_name("D:\\company\\My Project");
        assert_eq!(a, work_name("d:/company/my project/"));
        assert!(a.starts_with("myproject-"));
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        assert_ne!(a, work_name("D:\\other\\My Project"));
        let j = work_name("D:\\会社\\作業");
        assert!(j.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        assert!(!j.is_empty());
    }

    #[test]
    fn launch_args_force_proxy_and_user() {
        let v = launch_args("UNICREW-AI", "D:\\it's $(x)", "x-1", "claude", &["--resume".into()]);
        assert_eq!(&v[..9], &["-d", "UNICREW-AI", "-u", "root", "-e", "/opt/unicrew/run.sh", "D:\\it's $(x)", "x-1", "claude"].map(String::from));
        assert_eq!(v.last().unwrap(), "--resume");
    }

    #[test]
    fn login_check_rejects_junk() {
        assert!(!login_looks_valid("codex", "{}"));
        assert!(!login_looks_valid("claude", "{\"claudeAiOauth\":{\"accessToken\":\"short\"}}"));
        let long = "a".repeat(48);
        let ant = format!("sk-ant-{}", "b".repeat(48));
        // 片方だけ・長さだけの値は通さない（監査2回目の再現条件）
        assert!(!login_looks_valid("codex", "{\"tokens\":{\"refresh_token\":\"abcdefghijklmnopqrstu\"}}"));
        assert!(!login_looks_valid("codex", "{\"OPENAI_API_KEY\":\"0000000000000000\"}"));
        assert!(login_looks_valid("codex", &format!("{{\"tokens\":{{\"access_token\":\"{long}\",\"refresh_token\":\"{long}\"}}}}")));
        assert!(login_looks_valid("codex", &format!("{{\"OPENAI_API_KEY\":\"sk-{long}\"}}")));
        assert!(!login_looks_valid("claude", &format!("{{\"claudeAiOauth\":{{\"accessToken\":\"{long}\",\"refreshToken\":\"{long}\"}}}}")));
        assert!(login_looks_valid("claude", &format!("{{\"claudeAiOauth\":{{\"accessToken\":\"{ant}\",\"refreshToken\":\"{ant}\"}}}}")));
        assert!(!login_looks_valid("claude", &format!("{{\"claudeAiOauth\":{{\"accessToken\":\"{ant} x\",\"refreshToken\":\"{ant}\"}}}}")));
        assert!(!login_looks_valid("claude", "not json"));
    }

    #[test]
    fn list_has_reads_wsl_output() {
        assert!(list_has("Ubuntu\r\nUNICREW-AI\r\n", "UNICREW-AI"));
        assert!(list_has("\u{feff}unicrew-ai\n", "UNICREW-AI"));
        assert!(!list_has("Ubuntu\nUNICREW-AI-TEST\n", "UNICREW-AI"));
    }

    #[test]
    fn decode_reads_utf16() {
        let s: Vec<u8> = "Ubuntu\n".encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        assert_eq!(decode(&s), "Ubuntu\n");
        assert_eq!(decode("部屋".as_bytes()), "部屋");
    }

    #[test]
    fn push_conf_fails_without_state() {
        // 関所の状態が無ければ「渡せた」にしない（古い決め方のまま AI を起動しない）
        if crate::egress::state().is_none() {
            assert!(push_egress_conf("UNICREW-AI-NOPE").is_err());
        }
    }

}
