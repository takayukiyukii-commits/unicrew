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

pub const ROOM_VERSION: &str = "2";
static IN_USE: AtomicBool = AtomicBool::new(false);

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
    ("enter.sh", include_str!("../room/enter.sh")),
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

/// 部屋で AI を動かすときの、wsl.exe への引数（AI には関所を使わせる）。
pub fn launch_args(room: &str, work: &str, program: &str, extra: &[String]) -> Vec<String> {
    let tag = crate::egress::tag_for_program(program);
    let proxy = format!("http://{tag}:x@127.0.0.1:47180");
    let mut v: Vec<String> = vec![
        "-d".into(), room.into(), "-u".into(), "ai".into(), "--cd".into(), format!("/work/{work}"), "--".into(),
        "/usr/bin/env".into(),
        format!("HTTPS_PROXY={proxy}"), format!("HTTP_PROXY={proxy}"), format!("https_proxy={proxy}"), format!("http_proxy={proxy}"),
        "NO_PROXY=localhost,127.0.0.1,::1".into(), "no_proxy=localhost,127.0.0.1,::1".into(),
        "NODE_USE_ENV_PROXY=1".into(), "TERM=xterm-256color".into(), "COLORTERM=truecolor".into(),
        "HOME=/home/ai".into(), "PATH=/usr/local/bin:/opt/node/bin:/usr/bin:/bin".into(),
        program.into(),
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

fn root(room: &str, script: &str, input: Option<&[u8]>) -> Result<Out, String> {
    let mut c = wsl();
    c.args(["-d", room, "-u", "root", "--", "sh", "-c", script]);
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
        mk(true, true, true, false, "部屋の準備が途中で止まっています。「部屋を作る」をもう一度押すと続きから整えます")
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
        return Err(format!(
            "部屋の準備が途中で止まりました（{}）。ネットにつながっているか確かめて、もう一度「部屋を作る」を押してください",
            last.last().map(|s| s.trim_start_matches("STEP ")).unwrap_or("最初")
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

/// 守りの確かめ：①関所と塞ぎが効いている ②AI はドライブを見られない ③AI は直接外へ出られない ④関所を通せば出られる。
pub fn self_test(room: &str) -> Result<(), String> {
    let o = root(room, "systemctl start unicrew-room.service; i=0; until /opt/unicrew/check.sh >/dev/null 2>&1; do i=$((i+1)); [ $i -ge 30 ] && break; sleep 0.5; done; /opt/unicrew/check.sh", None)?;
    if !o.text.contains("ready") {
        return Err(format!("部屋の守りが効いていません（{}）。「部屋を作る」をもう一度押してください", o.text.trim()));
    }
    let script = r#"
      [ -e /mnt/c/Windows ] && echo DRIVE-VISIBLE
      command -v cmd.exe >/dev/null 2>&1 && echo INTEROP-ON
      curl -sS -o /dev/null --max-time 6 --noproxy '*' https://api.anthropic.com/ >/dev/null 2>&1 && echo DIRECT-OPEN
      python3 -c "import socket;s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM);s.settimeout(3);s.sendto(b'x',('127.0.0.53',53));s.recvfrom(10)" >/dev/null 2>&1 && echo DNS-OPEN
      getent hosts example.com >/dev/null 2>&1 && echo DNS-OPEN
      curl -sS -o /dev/null --max-time 15 -x http://selftest:x@127.0.0.1:47180 https://api.anthropic.com/ >/dev/null 2>&1 && echo PROXY-OK
      true
    "#;
    let mut c = wsl();
    c.args(["-d", room, "-u", "ai", "--", "sh", "-c", script]);
    let o = run(c, None)?;
    if o.text.contains("DRIVE-VISIBLE") {
        return Err("部屋の AI から PC のドライブが見えてしまいます。「部屋を作る」をもう一度押してください".into());
    }
    if o.text.contains("INTEROP-ON") {
        return Err("部屋の AI が Windows のプログラムを呼べてしまいます。「部屋を作る」をもう一度押してください".into());
    }
    if o.text.contains("DIRECT-OPEN") {
        return Err("部屋の AI が関所を通らずに外へ出られてしまいます。「部屋を作る」をもう一度押してください".into());
    }
    if o.text.contains("DNS-OPEN") {
        return Err("部屋の AI が名前引き（DNS）で外とやり取りできてしまいます。「部屋を作る」をもう一度押してください".into());
    }
    if !o.text.contains("PROXY-OK") {
        return Err("部屋から外へつながりませんでした。ネットにつながっているか確かめてください".into());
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
        if !room_exists(&name) {
            return Ok(());
        }
        let mut c = wsl();
        c.args(["--unregister", &name]);
        let o = run(c, None)?;
        IN_USE.store(false, Ordering::Relaxed);
        if o.ok { Ok(()) } else { Err(format!("部屋を消せませんでした（{}）", o.text.trim())) }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// ログイン情報の受け渡し（PC ⇔ 部屋）。新しいほうを正にする。中身は JSON として読めるときだけ書く。
fn sync_login(room: &str) {
    let Some(home) = dirs::home_dir() else { return };
    let codex_home = std::env::var("CODEX_HOME").ok().map(PathBuf::from).unwrap_or_else(|| home.join(".codex"));
    let pairs = [
        (home.join(".claude").join(".credentials.json"), "/home/ai/.claude/.credentials.json"),
        (codex_home.join("auth.json"), "/home/ai/.codex/auth.json"),
    ];
    for (host, inside) in pairs {
        let host_mtime = std::fs::metadata(&host).and_then(|m| m.modified()).ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs());
        let room_mtime = root(room, &format!("stat -c %Y '{inside}' 2>/dev/null"), None).ok()
            .and_then(|o| o.text.trim().parse::<u64>().ok());
        match (host_mtime, room_mtime) {
            (Some(h), r) if r.map_or(true, |r| h >= r) => {
                if let Ok(data) = std::fs::read(&host) {
                    if serde_json::from_slice::<serde_json::Value>(&data).is_ok() {
                        let dir = inside.rsplit_once('/').map(|x| x.0).unwrap_or("/home/ai");
                        let s = format!("mkdir -p '{dir}' && cat > '{inside}.tmp' && chmod 600 '{inside}.tmp' && mv '{inside}.tmp' '{inside}' && chown -R ai:ai '{dir}'");
                        let _ = root(room, &s, Some(&data));
                    }
                }
            }
            (_, Some(_)) => {
                if let Ok(o) = root(room, &format!("cat '{inside}'"), None) {
                    if o.ok && serde_json::from_str::<serde_json::Value>(o.text.trim()).is_ok() {
                        if let Some(parent) = host.parent() {
                            let _ = std::fs::create_dir_all(parent);
                        }
                        let tmp = host.with_extension("json.unicrew-tmp");
                        if std::fs::write(&tmp, o.text.trim().as_bytes()).is_ok() {
                            let _ = std::fs::rename(&tmp, &host);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    // Claude Code の最初の案内（色の選び方など）で止まらないようにする
    let _ = root(room, "[ -f /home/ai/.claude.json ] || { echo '{\"hasCompletedOnboarding\":true}' > /home/ai/.claude.json; chown ai:ai /home/ai/.claude.json; }", None);
}

/// 関所の決め方（記録だけ／通してよい行き先だけ）を部屋へ渡す。
pub fn push_egress_conf(room: &str) {
    let Some(st) = crate::egress::state() else { return };
    let mode = match st.mode() {
        crate::egress::Mode::Record => "record",
        crate::egress::Mode::Allowlist => "allowlist",
        crate::egress::Mode::Off => "off",
    };
    let body = serde_json::json!({ "mode": mode, "allow": st.allow_list() }).to_string();
    let _ = put_file(room, "/var/lib/unicrew/egress.json", body.as_bytes(), "644");
}

/// 関所の決め方を変えたとき、部屋を使っていれば部屋にも渡す（裏で）。
pub fn on_egress_changed() {
    if IN_USE.load(Ordering::Relaxed) {
        std::thread::spawn(|| push_egress_conf(&room_name()));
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
    tauri::async_runtime::spawn_blocking(move || {
        if workspace.trim().is_empty() {
            return Err("作業フォルダが決まっていません".to_string());
        }
        let name = room_name();
        if !room_exists(&name) {
            return Err("まだ部屋がありません。設定の「AIの守り」で「部屋を作る」を押してください".into());
        }
        let allowed_programs = ["claude", "codex"];
        let prog = crate::egress::tag_for_program(&program);
        if !allowed_programs.contains(&prog.as_str()) {
            return Err("部屋で動かせるのは、いまは Claude Code と Codex だけです".into());
        }
        let work = work_name(&workspace);
        let win = workspace.replace('/', "\\").replace('\'', "");
        let o = root(&name, &format!("/opt/unicrew/enter.sh '{win}' '{work}'"), None)?;
        if !o.ok || !o.text.contains("ready") {
            return Err(format!("部屋の守りを確かめられなかったので、AI を起動しませんでした（{}）。設定の「AIの守り」で「部屋を作る」を押し直してください", o.text.trim()));
        }
        push_egress_conf(&name);
        sync_login(&name);
        IN_USE.store(true, Ordering::Relaxed);
        Ok(LaunchSpec { program: "wsl.exe".into(), args: launch_args(&name, &work, &prog, &args), work_dir: format!("/work/{work}") })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 部屋の関所の記録（今日と昨日）を読む。部屋を使っていないときは読まない（部屋を起こさない）。
pub fn room_events() -> Vec<crate::egress::EgressEvent> {
    if !IN_USE.load(Ordering::Relaxed) {
        return vec![];
    }
    let name = room_name();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let mut out = Vec::new();
    for back in [1u64, 0] {
        let day = crate::egress::log_file_name_pub(now.saturating_sub(back * 86_400_000));
        let path = format!("\\\\wsl.localhost\\{name}\\var\\lib\\unicrew\\traffic\\{day}");
        if let Ok(s) = std::fs::read_to_string(&path) {
            out.extend(s.split('\n').filter(|l| !l.trim().is_empty()).filter_map(|l| serde_json::from_str::<crate::egress::EgressEvent>(l).ok()));
        }
    }
    out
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
        let v = launch_args("UNICREW-AI", "x-1", "claude", &["--resume".into()]);
        assert_eq!(&v[..7], &["-d", "UNICREW-AI", "-u", "ai", "--cd", "/work/x-1", "--"].map(String::from));
        assert!(v.iter().any(|a| a == "HTTPS_PROXY=http://claude:x@127.0.0.1:47180"));
        assert_eq!(v[v.len() - 2], "claude");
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
    }
}
