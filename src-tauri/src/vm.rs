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

pub const ROOM_VERSION: &str = "9";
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
    // UTF-8 の文字列に 0 のバイトは出てこない。BOM があるか、0 が混ざっていれば UTF-16LE として読む
    // （先頭の数文字だけで決めると、日本語の名前が先に来たときに読み違えて「部屋が無い」と判断していた）
    let utf16 = b.starts_with(&[0xFF, 0xFE]) || (b.len() % 2 == 0 && b.contains(&0));
    if utf16 {
        let body = if b.starts_with(&[0xFF, 0xFE]) { &b[2..] } else { b };
        let u: Vec<u16> = body.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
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
    let mut child = c.spawn().map_err(|e| crate::trf!("WSL を起動できませんでした（{e}）", "Couldn't start WSL ({e})"))?;
    if let Some(data) = input {
        if let Some(mut si) = child.stdin.take() {
            let _ = si.write_all(data);
        }
    }
    let o = child.wait_with_output().map_err(|e| crate::trf!("WSL の結果を読めませんでした（{e}）", "Couldn't read the result from WSL ({e})"))?;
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
    if o.ok { Ok(()) } else { Err(crate::trf!("部屋へファイルを置けませんでした（{dest}）：{}", "Couldn't put a file into the room ({dest}): {}", o.text.trim())) }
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
        message: crate::ui_lang::tr("部屋の様子を確かめられませんでした", "Couldn't check the room"),
    })
}

fn status_blocking() -> RoomStatus {
    let name = room_name();
    let location = room_location().map(|p| p.to_string_lossy().to_string());
    let mk = |supported, wsl_ok, exists, ready, message: &str| RoomStatus {
        supported, wsl_ok, exists, ready, in_use: IN_USE.load(Ordering::Relaxed), name: name.clone(), location: location.clone(), message: message.into(),
    };
    if !cfg!(target_os = "windows") {
        return mk(false, false, false, false, &crate::ui_lang::tr("AI 専用の部屋は、いまは Windows だけで使えます", "The AI-only room is available on Windows only for now"));
    }
    if !wsl_ok() {
        return mk(true, false, false, false, &crate::ui_lang::tr("部屋に要る Windows の機能（WSL）が、この PC にはまだ入っていません。下のボタンで入れられます（入れたあと PC の再起動が要ります）", "This PC doesn't have the Windows feature the room needs (WSL) yet. Use the button below to install it (a PC restart is needed afterwards)"));
    }
    if !room_exists(&name) {
        return mk(true, true, false, false, &crate::ui_lang::tr("まだ部屋がありません。「部屋を作る」を押すと、5〜10分ほどで用意できます", "There is no room yet. Press Create room and it will be ready in about 5–10 minutes"));
    }
    let ready = matches!(root(&name, "cat /opt/unicrew/VERSION 2>/dev/null", None), Ok(o) if o.text.trim() == ROOM_VERSION);
    if ready {
        mk(true, true, true, true, &crate::ui_lang::tr("部屋は使える状態です。下の「ターミナルの Claude Code と Codex を部屋で動かす」がオンなら、AI は作業フォルダの中だけを見て、通信は①の決め方に従います", "The room is ready. When \"Run Claude Code and Codex in the terminal inside the room\" below is on, AI sees only the work folder and its connections follow the setting in 1"))
    } else {
        mk(true, true, true, false, &crate::ui_lang::tr("部屋の準備が途中で止まっています。「部屋を整え直す」を押すと続きから整えます", "Room setup stopped partway. Press Repair room to continue"))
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
        return Err(crate::ui_lang::tr("AI 専用の部屋は、いまは Windows だけで使えます", "The AI-only room is available on Windows only for now"));
    }
    if !wsl_ok() {
        return Err(crate::ui_lang::tr("部屋に要る Windows の機能（WSL）がまだ入っていません。先に「WSL を入れる」のボタンを押してください", "The Windows feature the room needs (WSL) isn't installed yet. Press the Install WSL button first"));
    }
    let name = room_name();
    if !room_exists(&name) {
        let loc = room_location().ok_or_else(|| crate::ui_lang::tr("部屋の置き場を決められませんでした", "Couldn't decide where to keep the room"))?;
        std::fs::create_dir_all(&loc).map_err(|e| crate::trf!("部屋の置き場を作れませんでした（{e}）", "Couldn't create the room's folder ({e})"))?;
        emit("download", &crate::ui_lang::tr("部屋のもとを取り寄せています（数分かかります）", "Downloading the base of the room (takes a few minutes)"));
        let mut c = wsl();
        c.args(["--install", "Ubuntu-24.04", "--name", &name, "--location"]).arg(&loc).arg("--no-launch");
        let o = run(c, None)?;
        if !o.ok || !room_exists(&name) {
            return Err(crate::trf!("部屋のもとを入れられませんでした。ネットにつながっているか確かめて、もう一度押してください（{}）", "Couldn't install the base of the room. Check your internet connection and press again ({})", o.text.trim()));
        }
    }
    emit("files", &crate::ui_lang::tr("部屋に守りの仕組みを置いています", "Putting the protection into the room"));
    for (n, body) in FILES {
        // 取り出し方によっては Windows の改行（CRLF）が混ざる。Linux の台本は LF でないと動かないので外す
        let lf = body.replace("\r\n", "\n");
        put_file(&name, &format!("/opt/unicrew/{n}"), lf.as_bytes(), if n.ends_with(".sh") || n.ends_with(".py") { "755" } else { "644" })?;
    }
    emit("provision", &crate::ui_lang::tr("部屋に Claude Code と Codex を入れています（5分ほど）", "Installing Claude Code and Codex in the room (about 5 minutes)"));
    let o = root(&name, "/opt/unicrew/provision.sh", None)?;
    if !o.ok || !o.text.contains("provision-ok") {
        let last: Vec<&str> = o.text.lines().filter(|l| l.starts_with("STEP ")).collect();
        let step = last.last().map(|s| s.trim_start_matches("STEP ")).unwrap_or(if crate::ui_lang::is_en() { "start" } else { "最初" });
        // 容量不足はネットの問題ではない。空きを増やさないと何度押しても同じところで止まる
        // provision.sh は最初に古い記録を消すので、ここで見つかるのは今回の失敗だけ
        let full = o.text.contains("No space left") || o.text.contains("ENOSPC")
            || root(&name, "grep -l -E 'ENOSPC|No space left' /var/log/unicrew-*.log 2>/dev/null | head -1", None).map(|x| !x.text.trim().is_empty()).unwrap_or(false);
        if full {
            return Err(crate::trf!("部屋の準備が途中で止まりました（{step}）。部屋の置き場のドライブの空きが足りません。2GB 以上空けてから「部屋を整え直す」を押してください", "Room setup stopped ({step}). The drive that holds the room is out of space. Free at least 2 GB, then press Repair room"));
        }
        return Err(crate::trf!(
            "部屋の準備が途中で止まりました（{step}）。ネットにつながっているか確かめて、「部屋を整え直す」を押してください。くり返し止まるときは、部屋の中の /var/log/unicrew-npm.log に詳しい理由があります",
            "Room setup stopped ({step}). Check your internet connection and press Repair room. If it keeps stopping, the details are in /var/log/unicrew-npm.log inside the room"
        ));
    }
    emit("restart", &crate::ui_lang::tr("設定を効かせるため、部屋を入れ直しています", "Restarting the room to apply the settings"));
    let mut c = wsl();
    c.args(["--terminate", &name]);
    let _ = run(c, None);
    emit("check", &crate::ui_lang::tr("守りが効いているかを確かめています", "Checking that the protection works"));
    // 確かめの通信の前に、いまの決め方（「記録しない」など）を渡す（新しい部屋は「記録だけ」で始まるため）
    // （PC 側の関所が動いていないときは決め方が無いので、部屋の既定の「記録だけ」のまま確かめる。AI の起動時には改めて渡す）
    if crate::egress::state().is_some() {
        push_latest(&name)?;
    }
    self_test(&name)?;
    emit("done", &crate::ui_lang::tr("部屋ができました", "The room is ready"));
    Ok(status_blocking())
}

/// 守りの確かめ。AI と同じ空間・同じ権限で selftest.sh を動かし、穴が1つでもあれば断る。
pub fn self_test(room: &str) -> Result<(), String> {
    let o = root(room, "systemctl start unicrew-room.service; i=0; until /opt/unicrew/check.sh >/dev/null 2>&1; do i=$((i+1)); [ $i -ge 30 ] && break; sleep 0.5; done; /opt/unicrew/check.sh", None)?;
    if !o.text.contains("ready") {
        return Err(crate::trf!("部屋の守りが効いていません（{}）。「部屋を整え直す」を押してください", "The room's protection isn't working ({}). Press Repair room", o.text.trim()));
    }
    let dir = room_location().ok_or_else(|| crate::ui_lang::tr("部屋の置き場を決められませんでした", "Couldn't decide where to keep the room"))?.join("selftest-work");
    std::fs::create_dir_all(&dir).map_err(|e| crate::trf!("確かめ用のフォルダを作れませんでした（{e}）", "Couldn't create the folder for the check ({e})"))?;
    let mut c = wsl();
    c.args(launch_args(room, &dir.to_string_lossy(), "selftest", "selftest", &[]));
    let o = run(c, None)?;
    let t = &o.text;
    let holes = [
        ("NOT-AI-USER", "AI が決めた利用者で動いていません", "AI isn't running as the intended user"),
        ("DRIVE-VISIBLE", "部屋の AI から PC のドライブが見えてしまいます", "AI in the room can see your PC's drives"),
        ("OTHER-WORK-VISIBLE", "部屋の AI からほかの仕事の作業フォルダが見えてしまいます", "AI in the room can see other jobs' work folders"),
        ("INTEROP-ON", "部屋の AI が Windows のプログラムを呼べてしまいます", "AI in the room can run Windows programs"),
        ("DBUS-VISIBLE", "部屋の AI から部屋の管理の窓口が見えてしまいます", "AI in the room can reach the room's management service"),
        ("SHARED-WSL-VISIBLE", "部屋の AI からほかの Linux と共有の場所が見えてしまいます", "AI in the room can see a place shared with other Linux installs"),
        ("PID-SHARED", "部屋の AI からほかの仕事の AI が見えてしまいます", "AI in the room can see AI from other jobs"),
        ("TMP-SHARED", "部屋の AI の一時の置き場がほかの仕事と共有になっています", "AI in the room shares its temporary folder with other jobs"),
        ("CONF-WRITABLE", "部屋の AI が関所の決め方を書き換えられてしまいます", "AI in the room can change the connection rules"),
        ("DIRECT-OPEN", "部屋の AI が関所を通らずに外へ出られてしまいます", "AI in the room can connect out without being recorded"),
        ("DNS-OPEN", "部屋の AI が名前引き（DNS）で外とやり取りできてしまいます", "AI in the room can talk to the outside through name lookups (DNS)"),
        ("LOOPBACK-RELAY", "部屋の AI が関所を通して PC の中のサービスにつなげてしまいます", "AI in the room can reach services on your PC"),
    ];
    for (k, ja, en) in holes {
        if t.contains(k) {
            return Err(crate::trf!("{ja}。「部屋を整え直す」を押してください", "{en}. Press Repair room"));
        }
    }
    if !t.contains("WORK-WRITABLE") {
        return Err(crate::trf!("部屋の AI が作業フォルダに書けませんでした（{}）。「部屋を整え直す」を押してください", "AI in the room couldn't write to the work folder ({}). Press Repair room", t.trim()));
    }
    if !t.contains("PROXY-OK") {
        return Err(crate::ui_lang::tr("部屋から外へつながりませんでした。ネットにつながっているか確かめてください", "The room couldn't connect out. Check your internet connection"));
    }
    // 二重の守り：万一 AI が仕事の空間の外で動いても、関所以外へは出られない
    let mut c = wsl();
    c.args(["-d", room, "-u", "ai", "-e", "sh", "-c", "curl -sS -o /dev/null --max-time 6 --noproxy '*' https://api.anthropic.com/ >/dev/null 2>&1 && echo DIRECT-OPEN; true"]);
    if run(c, None)?.text.contains("DIRECT-OPEN") {
        return Err(crate::ui_lang::tr("部屋の AI が関所を通らずに外へ出られてしまいます。「部屋を整え直す」を押してください", "AI in the room can connect out without being recorded. Press Repair room"));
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
            return Err(crate::trf!("部屋があるかを確かめられませんでした（{}）。PC を再起動してから、もう一度押してください", "Couldn't check whether the room exists ({}). Restart the PC and press again", list.text.trim()));
        }
        if !list_has(&list.text, &name) {
            IN_USE.store(false, Ordering::Relaxed);
            return Ok(());
        }
        let mut c = wsl();
        c.args(["--unregister", &name]);
        let o = run(c, None)?;
        if !o.ok {
            return Err(crate::trf!("部屋を消せませんでした（{}）", "Couldn't delete the room ({})", o.text.trim()));
        }
        // 消せたあとで「使っていない」にする（消せずに残った部屋の記録と決め方の受け渡しを止めない）
        IN_USE.store(false, Ordering::Relaxed);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 部屋の利用者 ai として動かす（root でしない＝部屋の中のリンクで別のファイルを書かされない）。
fn as_ai(room: &str, script: &str, input: Option<&[u8]>) -> Result<Out, String> {
    let mut c = wsl();
    // 部屋の AI が置いた FIFO などで止まり続けないよう、20秒で打ち切る
    c.args(["-d", room, "-u", "ai", "-e", "timeout", "20", "sh", "-c", script]);
    run(c, input)
}

/// 部屋の AI の家を整える。
/// 🚨 ログイン情報（OAuth トークン）は UNICREW が読まない・写さない（AGENTS.md 絶対ルール2）。
/// 部屋の中の Claude Code・Codex が、自分のログイン機能で部屋の中に持つ（最初の1回だけログインが要る）。
/// 2026-12-05 までの版は PC と部屋で写し合っていたが、ルール違反で、入れ替わるトークンを2か所で使うので PC のログインも壊しうるため外した。
fn prepare_ai_home(room: &str) {
    // Claude Code の最初の案内（色の選び方など）で止まらないようにする（ログイン情報ではない）
    let _ = as_ai(room, "[ -e \"$HOME/.claude.json\" ] || echo '{\"hasCompletedOnboarding\":true}' > \"$HOME/.claude.json\"", None);
}

/// 関所の決め方（記録だけ／通してよい行き先だけ）を部屋へ渡す。
pub fn push_egress_conf(room: &str) -> Result<(), String> {
    let Some(st) = crate::egress::state() else { return Err(crate::ui_lang::tr("通信の記録がまだ準備中です", "The network log is still starting")) };
    let mode = match st.mode() {
        crate::egress::Mode::Record => "record",
        crate::egress::Mode::Allowlist => "allowlist",
        crate::egress::Mode::Off => "off",
    };
    // lan＝利用者が足した社内の行き先／pc_addrs＝この PC の番号（社内の行き先に入っていても、PC 自身へはつながない）
    let body = serde_json::json!({ "mode": mode, "allow": st.allow_list(), "lan": st.lan_list(), "pc_addrs": crate::egress::pc_addrs() }).to_string();
    put_file(room, "/var/lib/unicrew/egress.json", body.as_bytes(), "644")
}

/// いまの決め方を部屋へ渡す（1本ずつ・渡す直前の決め方を読む）。
fn push_latest(room: &str) -> Result<(), String> {
    let _g = CONF_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    push_egress_conf(room)
}

/// PC の番号が途中で増えたとき（VPN・Tailscale につないだ など）も、部屋の関所が PC 自身へつながないように、
/// 部屋を使っている間は30秒ごとに PC の番号を見直し、変わっていたら決め方を渡し直す（2026-12-05 監査 第1回 HIGH）。
fn start_pc_addr_watch() {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| {
        let mut last = crate::egress::pc_addrs();
        loop {
            std::thread::sleep(std::time::Duration::from_secs(30));
            if !IN_USE.load(Ordering::Relaxed) {
                continue;
            }
            let now = crate::egress::pc_addrs();
            if now == last {
                continue;
            }
            // 止まっている部屋は起こさない（利用者が止めた部屋をネットの切り替えで動かし直さない・監査 第3回）。
            // 次に部屋を使うときは、準備（prepare）が最新の決め方を渡す
            let name = room_name();
            if !room_running(&name) {
                continue;
            }
            if push_latest(&name).is_ok() {
                last = now;
            }
        }
    });
}

/// 関所の決め方を変えたとき、部屋を使っていれば部屋にも渡し、渡せたかを返す（画面に結果を出すため）。
pub fn push_if_in_use() -> Result<(), String> {
    if !IN_USE.load(Ordering::Relaxed) {
        return Ok(());
    }
    let mut last = String::new();
    for _ in 0..3 {
        match push_latest(&room_name()) {
            Ok(()) => return Ok(()),
            Err(e) => last = e,
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
    Err(crate::trf!("PC の設定は変えましたが、部屋の中へ反映できませんでした（{last}）。もう一度選び直してください", "The setting changed on the PC but couldn't be applied inside the room ({last}). Please choose it again"))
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
        return Err(crate::ui_lang::tr("作業フォルダが決まっていません", "No work folder is chosen"));
    }
    let name = room_name();
    if !room_exists(&name) {
        return Err(crate::ui_lang::tr("まだ部屋がありません。「ファイル」メニューの「AIの守り」で「部屋を作る」を押してください（部屋を使わないときは、同じ画面で「ターミナルの Claude Code と Codex を部屋で動かす」をオフにします）", "There is no room yet. Open File > AI safety and press Create room (to stop using the room, turn off \"Run Claude Code and Codex in the terminal inside the room\" there)"));
    }
    let prog = crate::egress::tag_for_program(program);
    if !["claude", "codex"].contains(&prog.as_str()) {
        return Err(crate::ui_lang::tr("部屋で動かせるのは、いまは Claude Code と Codex だけです", "Only Claude Code and Codex can run in the room for now"));
    }
    let ver = root(&name, "cat /opt/unicrew/VERSION 2>/dev/null", None)?;
    if ver.text.trim() != ROOM_VERSION {
        return Err(crate::ui_lang::tr("部屋が古いか準備の途中です（アプリの更新で部屋の作りが変わったときも出ます）。「ファイル」メニューの「AIの守り」で「部屋を整え直す」を押してください", "The room is out of date or not fully set up (this also appears after an app update changes the room). Open File > AI safety and press Repair room"));
    }
    let o = root(&name, "systemctl start unicrew-room.service >/dev/null 2>&1; i=0; until /opt/unicrew/check.sh >/dev/null 2>&1; do i=$((i+1)); [ $i -ge 20 ] && break; sleep 0.5; done; /opt/unicrew/check.sh", None)?;
    if !o.text.contains("ready") {
        return Err(crate::trf!("部屋の守りを確かめられなかったので、AI を起動しませんでした（{}）。「ファイル」メニューの「AIの守り」で「部屋を整え直す」を押してください", "AI was not started because the room's protection couldn't be confirmed ({}). Open File > AI safety and press Repair room", o.text.trim()));
    }
    // 先に「使っている」を立ててから決め方を渡す（この間に決め方が変わっても取りこぼさない）
    IN_USE.store(true, Ordering::Relaxed);
    start_pc_addr_watch();
    // 🚨 決め方を渡せなかったら起動しない（部屋に古い「記録だけ」が残ったまま AI が動いてしまう）
    push_latest(&name).map_err(|e| crate::trf!("通信の決め方を部屋へ渡せなかったので、AI を起動しませんでした（{e}）", "AI was not started because the connection rules couldn't be passed to the room ({e})"))?;
    prepare_ai_home(&name);
    let work = work_name(workspace);
    let win = workspace.replace('/', "\\");
    Ok(LaunchSpec { program: "wsl.exe".into(), args: launch_args(&name, &win, &work, &prog, args), work_dir: format!("/work/{work}") })
}

/// 部屋がいま動いているか（調べるだけで、部屋を起こさない）
fn room_running(name: &str) -> bool {
    let mut lc = wsl();
    lc.args(["-l", "--running", "-q"]);
    matches!(run(lc, None), Ok(o) if list_has(&o.text, name))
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
    /// 守りの穴が無いこと・変わった名前のフォルダでも開けること・関所の記録に名札つきで残ることまで見る。
    #[test]
    #[ignore]
    fn room_prepare_live() {
        assert_ne!(room_name(), "UNICREW-AI");
        crate::egress::init_for_test();
        let dir = std::env::var("UNICREW_ROOM_WORK").expect("UNICREW_ROOM_WORK");
        std::fs::create_dir_all(&dir).unwrap();
        // ログインは部屋の中で CLI が自分で行う（UNICREW は写さない）ので、ここでは起動できることだけを見る
        let spec = prepare_blocking(&dir, "claude", &["--version".into()]).expect("prepare");
        eprintln!("spec: {} {:?}", spec.program, spec.args);
        let mut c = wsl();
        c.args(&spec.args);
        let o = run(c, None).unwrap();
        eprintln!("claude says: {}", o.text.trim());
        assert!(o.ok && o.text.contains("Claude Code"), "claude failed: {}", o.text);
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
        assert!(evs.iter().any(|e| e.tag == "room-selftest" && e.host.contains("anthropic")));
    }

    #[test]
    fn work_name_is_stable_and_safe() {
        let a = work_name("D:\\work\\My Project");
        assert_eq!(a, work_name("d:/work/my project/"));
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
        // 日本語の名前が先に来る UTF-16、BOM つき（監査5回目の再現条件）
        let j: Vec<u8> = "開発\r\nUNICREW-AI\r\n".encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        assert!(list_has(&decode(&j), "UNICREW-AI"));
        let mut bom = vec![0xFF, 0xFE];
        bom.extend("UNICREW-AI\n".encode_utf16().flat_map(|u| u.to_le_bytes()));
        assert!(list_has(&decode(&bom), "UNICREW-AI"));
    }

    #[test]
    fn push_conf_fails_without_state() {
        // 関所の状態が無ければ「渡せた」にしない（古い決め方のまま AI を起動しない）
        if crate::egress::state().is_none() {
            assert!(push_egress_conf("UNICREW-AI-NOPE").is_err());
        }
    }

}
