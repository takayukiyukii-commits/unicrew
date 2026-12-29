//! 通し試験（段2）：Rust の PC 役（`line` の線・`WindowSink`）⇔ 手元の中継（scripts/remote-relay/relay-server.mjs）
//! ⇔ 端末役（この試験の中の snow の initiator）を、本物の 127.0.0.1 の WebSocket でつなぐ。
//! 中継は2つの形のどちらでも同じ試験を通す：環境変数 `UC_RELAY_BACKEND` が無い・`node`＝Node の中継、
//! `workers`＝Workers＋Durable Objects の形（手元の wrangler dev。`UC_WRANGLER` に wrangler の bin/wrangler.js の道が要る）。
//! 環境変数は、起こす台本（relay-server.mjs）へそのまま渡る。
//!
//! `remote`＝外に置いた Workers の形の中継を相手にする（置く・消すは `UC_REMOTE_PROVIDER` の「置く役」）。線は TLS（wss）でつなぎ、
//! 名前と証明書を確かめる。変えるのはこの試験の道具だけで、配布版の門と行き先の範囲（`dest::RELAY_HOSTS`）は変えない。
//! - `UC_REMOTE_PROVIDER=fake`＝手元の偽の相手（手元の wrangler dev の前に TLS の入口を立てる。外へ出さない）。名前 localhost の
//!   合成の証明書を、この試験が起こすたびに作って渡す。毒味＝`UC_REMOTE_FAKE_DISTRUST=1`（別の証明書だけを信頼する。試験は落ちるのが正しい）
//! - それ以外（置く役の台本の道）＝本当に外に置く。信頼する証明書は `UC_REMOTE_ROOTS`（PEM のファイルの道）で渡し、
//!   行き先は workers.dev の下だけを受ける
//! - この相手は、管理の代わりの口だけを開けている。時計を止める・形のまま渡す操作・偽の管理の HTTP の口が要る試験は、
//!   確かめずに終わる（`unverified`。件数を数える回では `--skip` で外す）
//!
//! 窓（lib/office/owner-link.ts と owner-view.ts）の代わりは `FakeWindow`。既存の決まりのうち、ここで要るもの
//! （表示の印・確認の番号が今のものと同じか・動いているときだけ止める・確認があるあいだは送らない）だけを写している。
//! 窓は lib/remote/relay-link.ts と同じ順で動く：会話へ入れる直前に札で線へ確かめ（`Ctl::Check`）、通ったときだけ入れて、
//! 返事（`Ctl::Reply`）をする。本体の取り消しは owned_link の `relay_follows`（本体の取り消しの道が呼ぶもの）から入れる。
//! 窓の本物の確かめは vitest（lib/remote/relay-link.test.ts）で確かめる。
//!
//! node と node_modules（ws）が要るので、ふだんの `cargo test` では流さない（`-- --ignored` で流す）。
//! 前提（`UC_DEVICE_OUT`・`UC_DEVICE_BROWSER=1`）が無い試験は、確かめずに終わる（cargo の集計では ok に数えられてしまう）。
//! 件数を数える回では `UC_E2E_STRICT=1` を付ける：前提が無い試験は失敗になる。開発用の端末役（`dev_device`）と、
//! その中継では動かせない試験は `--skip` で外す（外した分は cargo が「filtered out」に数える。ok には入らない）。
//! 鍵・札はすべて試験の中で作る合成の値。`remote` で本当に外に置くとき以外は、外へはつながない（中継は 127.0.0.1 だけで待つ）。

use super::line::{self, Ctl, LineConfig, LineHandle};
use super::noise::{device_id_for, prologue, PcKeys, NOISE_PARAMS, TAG_LEN};
use super::pc::{DeviceAccess, OrgLimits, RelayConfig};
use super::protocol::{encode_frame, parse_frame, CommandFrame, CommandId, CommandKind, CommandState, ConnId, ConvId, DeviceId, ErrorCode, Frame, Hello, JobId, PcId};
use super::app::{dev_info, write_dev_info, RelayState};
use super::ticket::Trust;
use super::window::{Bindings, SharedConv, WindowPort, WindowSink};
use super::ws::{self, WsMsg, WsReader, WsWriter};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::net::{Ipv4Addr, SocketAddrV4};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::{mpsc as smpsc, Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::time::{sleep, timeout, Instant};
use zeroize::Zeroizing;

const SHARE: &str = "share-1";
const STAMP: &str = "3f2b8a52-2a0e-4c55-9d5c-6c0f2b7c1a10";
const STAMP2: &str = "5b1c9e44-7d2a-4f31-8e6b-2c4d9a7f0e21";
const PROMPT: &str = "7d6a0c1e-8f4b-4e2a-b1c3-5a9e2d4f6b70";
const PROMPT2: &str = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d";
const WAIT: Duration = Duration::from_secs(10);

fn cid(n: u64) -> CommandId {
    CommandId::parse(&format!("00000000-0000-4000-8000-{n:012x}")).unwrap()
}

// ───────────── 手元の中継（Node か、Workers の形。UC_RELAY_BACKEND で選ぶ） ─────────────

/// 中継が Workers の形（手元の wrangler dev）か
fn workers_backend() -> bool {
    std::env::var("UC_RELAY_BACKEND").as_deref() == Ok("workers")
}

/// 中継が、外に置いた Workers の形（置く役は `UC_REMOTE_PROVIDER`）か
fn remote_backend() -> bool {
    std::env::var("UC_RELAY_BACKEND").as_deref() == Ok("remote")
}

/// 頼んだ中継の形の名前（起こした台本の最初の返事と比べる）
fn backend_name() -> &'static str {
    if remote_backend() {
        "remote"
    } else if workers_backend() {
        "workers"
    } else {
        "node"
    }
}

/// 前提が無くて確かめられないとき。ふだんは「判定不能」を標準エラーに出して終わる（呼び手は、そのまま試験を終える）。
/// `UC_E2E_STRICT=1` のときは失敗にする（確かめていない試験を、cargo の集計で ok に数えさせない）
fn unverified(why: &str) {
    assert!(std::env::var("UC_E2E_STRICT").as_deref() != Ok("1"), "判定不能：{why}（UC_E2E_STRICT=1 では、確かめずに ok にしない）");
    eprintln!("判定不能：{why}（確かめていない。ok に数えない）");
}

/// 外に置いた相手が、実物か（手元の偽の相手ではない）
fn remote_external() -> bool {
    remote_backend() && std::env::var("UC_REMOTE_PROVIDER").as_deref() != Ok("fake")
}

/// 外に置いた相手（remote）では動かせない試験か。そうなら「判定不能」を出して true（呼び手は、そのまま試験を終える）。
/// 外に置く物は管理の代わりの口だけを開けるので、`what`（試験だけの操作・偽の管理の HTTP の口）が無い
fn remote_cannot(what: &str) -> bool {
    if !remote_backend() {
        return false;
    }
    unverified(&format!("外に置いた中継には、{what}が無い（管理の代わりの口だけを開けている。件数を数える回では --skip で外す）"));
    true
}

// ───────────── 外に置いた相手（remote）の線の入口 ─────────────

/// 試験は中継を口の番号（u16）で指す。外に置いた相手は口の番号では指せないので、起こすたびに、手元の中継が使わない小さい番号を
/// 割り当てて、番号 → TLS の行き先 の表に入れる（中継を止めるときに外す）
static REMOTES: Mutex<Vec<(u16, ws::SecureRelay)>> = Mutex::new(Vec::new());
static REMOTE_NEXT: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(1);

fn secure_of(port: u16) -> Option<ws::SecureRelay> {
    REMOTES.lock().unwrap().iter().find(|(p, _)| *p == port).map(|(_, to)| to.clone())
}

/// 線をつなぐ：手元の相手は 127.0.0.1 の平文、外に置いた相手は TLS（名前と証明書を確かめる）
async fn dial(port: u16, path: &str) -> std::io::Result<(WsReader, WsWriter)> {
    match secure_of(port) {
        Some(to) => ws::connect_tls(&to, path).await,
        None => ws::connect(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), path).await,
    }
}

/// DER を PEM の形にする（1 行 64 字）
fn pem_of(label: &str, der: &[u8]) -> String {
    let b64 = base64::engine::general_purpose::STANDARD.encode(der);
    let lines: Vec<&str> = b64.as_bytes().chunks(64).map(|c| std::str::from_utf8(c).unwrap()).collect();
    format!("-----BEGIN {label}-----\n{}\n-----END {label}-----\n", lines.join("\n"))
}

/// 手元の偽の相手に渡す、名前 localhost の合成の証明書とその鍵（起こすたびに作り、中継を止めたら消す）
struct FakeTls {
    dir: std::path::PathBuf,
    cert: std::path::PathBuf,
    key: std::path::PathBuf,
}

impl FakeTls {
    fn new() -> FakeTls {
        let ck = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("uc-relay-e2e-tls-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (cert, key) = (dir.join("cert.pem"), dir.join("key.pem"));
        std::fs::write(&cert, pem_of("CERTIFICATE", ck.cert.der())).unwrap();
        std::fs::write(&key, pem_of("PRIVATE KEY", &ck.signing_key.serialize_der())).unwrap();
        FakeTls { dir, cert, key }
    }
}

impl Drop for FakeTls {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// 外に置いた相手の最初の返事から、TLS の行き先を作る。行き先は、製品と同じ決まり（`dest::parse_wss`）を通す。
/// 置く役が頼んだものと違う・TLS でない・名前が `allow` の範囲の外・証明書が読めないときは、つながずに失敗する。
/// `local`＝名前を引かずに 127.0.0.1 の同じ口へつなぐ（手元の偽の相手。証明書の名前の確かめは、返事の名前のまま）
fn remote_target(ready: &Value, provider: &str, allow: &[&str], roots_pem: &[u8], local: bool) -> ws::SecureRelay {
    assert_eq!(ready["provider"], json!(provider), "頼んだ置く役と違う：{ready}");
    assert_eq!(ready["secure"], json!(true), "外に置いた相手は TLS（wss）でつなぐ：{ready}");
    let host = ready["host"].as_str().expect("最初の返事に、入口の名前が無い");
    let port = u16::try_from(ready["port"].as_u64().expect("最初の返事に、口の番号が無い")).expect("口の番号の形");
    let url = if port == 443 { format!("wss://{host}/pc") } else { format!("wss://{host}:{port}/pc") };
    let dest = super::dest::parse_wss(&url, allow).expect("入口が、この試験の行き先の範囲の外");
    let tls = super::dest::tls_config(roots_pem).expect("信頼する証明書を読めない");
    let to = ws::SecureRelay::new(dest, tls);
    if local {
        to.at(std::net::SocketAddr::from(([127, 0, 0, 1], port)))
    } else {
        to
    }
}

/// 外に置いた相手の行き先を表に入れて、割り当てた番号を返す。受ける名前の範囲と信頼する証明書は、相手ごとに1つだけ：
/// 手元の偽の相手＝localhost・この試験が作った合成の証明書／本当に外に置いた相手＝workers.dev の下・`UC_REMOTE_ROOTS` の証明書
fn register_remote(ready: &Value, fake: Option<&FakeTls>) -> u16 {
    let to = match fake {
        Some(t) => {
            // 毒味（UC_REMOTE_FAKE_DISTRUST=1）：相手のものではない合成の証明書だけを信頼する。線はつながらず、試験は落ちなければならない
            let distrust = std::env::var("UC_REMOTE_FAKE_DISTRUST").as_deref() == Ok("1");
            let pem = if distrust { std::fs::read(&FakeTls::new().cert).unwrap() } else { std::fs::read(&t.cert).unwrap() };
            remote_target(ready, "fake", &["localhost"], &pem, true)
        }
        None => {
            let roots = std::env::var_os("UC_REMOTE_ROOTS").expect("UC_REMOTE_ROOTS（信頼する証明書の PEM の道）が要る");
            remote_target(ready, "external", &["workers.dev"], &std::fs::read(roots).expect("UC_REMOTE_ROOTS を読めない"), false)
        }
    };
    let n = REMOTE_NEXT.fetch_add(1, Ordering::Relaxed);
    REMOTES.lock().unwrap().push((n, to));
    n
}

struct Relay {
    child: Child,
    stdin: ChildStdin,
    out: smpsc::Receiver<Value>,
    /// 手元の相手＝127.0.0.1 の口の番号。外に置いた相手（remote）＝行き先の表の番号（`secure_of` で引く）
    port: u16,
    next: u64,
    /// 手元の偽の相手に渡した合成の証明書（中継を止めたあとに消す）
    fake_tls: Option<FakeTls>,
}

impl Relay {
    fn start() -> Relay {
        Self::start_with(&[])
    }

    /// 環境変数を足して起動する（偽の管理の HTTP の口を開く、など）
    fn start_with(envs: &[(&str, &str)]) -> Relay {
        // UC_E2E_ROOT：中継の台本を、別の場所の写しから起こす（長い通しを、作業中の木と切り離して回すため）
        let root = std::env::var_os("UC_E2E_ROOT").map_or_else(|| std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(".."), std::path::PathBuf::from);
        // 手元の偽の相手（remote・fake）には、名前 localhost の合成の証明書を渡す。台本（Node）にも、その証明書だけを足して信頼させる
        let fake_tls = (remote_backend() && std::env::var("UC_REMOTE_PROVIDER").as_deref() == Ok("fake")).then(FakeTls::new);
        let mut cmd = Command::new("node");
        cmd.arg("scripts/remote-relay/relay-server.mjs").current_dir(&root).env("UC_PORT", "0").envs(envs.iter().copied());
        if let Some(t) = &fake_tls {
            cmd.env("UC_REMOTE_FAKE_CERT", &t.cert).env("UC_REMOTE_FAKE_KEY", &t.key).env("NODE_EXTRA_CA_CERTS", &t.cert);
        }
        let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit()).spawn().expect("node を起動できない");
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, out) = smpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    if tx.send(v).is_err() {
                        break;
                    }
                }
            }
        });
        // Workers の形は、wrangler が起きるまで数秒かかる。外に置いた相手は、置いてから名前が引けるようになるまで数分かかることがある：
        // 台本が口の開くのを待つ時間（UC_REMOTE_READY_MS。既定 180 秒）に、置く・毒味の分を足して待つ（先にこちらが諦めない）
        let wait = if remote_backend() {
            Duration::from_millis(std::env::var("UC_REMOTE_READY_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(180_000)) + Duration::from_secs(120)
        } else {
            Duration::from_secs(120)
        };
        // 起動の途中でも、子を見届けてから試験を終える。
        let mut relay = Relay { child, stdin, out, port: 0, next: 1, fake_tls };
        let ready = relay.out.recv_timeout(wait).expect("中継が起動しない");
        assert_eq!(ready["ready"], true);
        // 頼んだ形の中継が起きたことを確かめる（別の形で通った結果を、頼んだ形の結果と読まない）
        assert_eq!(ready["backend"], json!(backend_name()), "頼んだ形と違う中継が起きた");
        relay.port = if remote_backend() {
            // 記録のため：置いてから入口が落ち着くまでの様子（--nocapture のときだけ見える）
            eprintln!(
                "外に置いた相手（{}）：入口が落ち着くまで {} ms・途切れ {} 回・通らなかった {} 回",
                ready["provider"].as_str().unwrap_or("?"),
                ready["settled"]["ms"],
                ready["settled"]["flips"],
                ready["settled"]["misses"]
            );
            register_remote(&ready, relay.fake_tls.as_ref())
        } else {
            ready["port"].as_u64().unwrap() as u16
        };
        relay
    }

    fn op(&mut self, mut m: Value) -> Value {
        let id = self.next;
        self.next += 1;
        m["id"] = json!(id);
        writeln!(self.stdin, "{m}").unwrap();
        self.stdin.flush().unwrap();
        loop {
            let v = self.out.recv_timeout(WAIT).expect("中継の返事が無い");
            if v["id"] == json!(id) {
                assert_eq!(v["ok"], true, "{v}");
                return v["value"].clone();
            }
        }
    }

    fn pc_ticket(&mut self, pc: &str) -> String {
        self.op(json!({"op":"pcTicket","pc":pc})).as_str().unwrap().to_string()
    }

    /// PC が線に来る前に、その PC を登録しておく（Workers の形の偽の管理の口は、登録した PC にだけ札を出す。Node の中継では何もしない）
    fn register_pc(&mut self, pc: &str) {
        assert_eq!(self.op(json!({"op":"registerPc","pc":pc})), json!(true));
    }

    fn owner_revoke(&mut self, pc: &str, device: Option<&DeviceId>) -> Value {
        self.op(json!({"op":"ownerRevoke","pc":pc,"device":device.map(|d| d.as_str())}))
    }

    fn owner_state(&mut self, pc: &str) -> Value {
        self.op(json!({"op":"ownerState","pc":pc}))
    }

    fn owner_raw(&mut self, pc: &str, message: Value) {
        assert_eq!(self.op(json!({"op":"ownerRaw","pc":pc,"message":message})), json!(true));
    }

    /// 偽の UNIHUB の鍵で署名した知らせを、そのまま PC へ渡す（署名つきの流し直し・範囲の外の番号を試す）
    fn owner_signed(&mut self, pc: &str, message: Value) {
        assert_eq!(self.op(json!({"op":"ownerSigned","pc":pc,"message":message})), json!(true));
    }

    /// PC へ渡す信頼の一覧（公開鍵だけ）
    fn jwks(&mut self) -> Value {
        self.op(json!({"op":"jwks"}))
    }

    fn device_ticket(&mut self, pc: &str, device: &DeviceId) -> String {
        self.op(json!({"op":"deviceTicket","pc":pc,"device":device.as_str()})).as_str().unwrap().to_string()
    }
}

fn wait_relay(child: &mut Child, timeout: Duration) -> bool {
    let until = std::time::Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if std::time::Instant::now() < until => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                if child.kill().is_ok() {
                    let _ = child.wait();
                }
                return false;
            }
        }
    }
}

#[test]
fn 中継の終了失敗や時間切れを成功にしない() {
    for (body, timeout, expected) in [
        ("process.exit(0)", 10, true), ("process.exit(1)", 10, false), ("setInterval(() => {}, 1000)", 0, false),
    ] {
        let mut child = Command::new("node").args(["-e", body]).spawn().unwrap();
        assert_eq!(wait_relay(&mut child, Duration::from_secs(timeout)), expected);
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        // 外に置いた相手だけ：頼まれたら、消す前に置いたまま待つ（UC_REMOTE_HOLD_MS）。使用量の表は数分おくれて載り、
        // 置いた物を消すと、その物の行が表から消える（実物で 2026-12-25 に見た）。長い通しの使用量を、消す前に外から読むための間
        if self.port != 0 && remote_backend() {
            if let Some(ms) = std::env::var("UC_REMOTE_HOLD_MS").ok().and_then(|v| v.parse::<u64>().ok()) {
                eprintln!("外に置いた相手：消す前に {ms} ms 置いたままにする（使用量を読むため）");
                std::thread::sleep(Duration::from_millis(ms));
            }
        }
        let sent = writeln!(self.stdin, "{}", json!({"id":0,"op":"quit"})).and_then(|_| self.stdin.flush()).is_ok();
        // 台本が自分で終わるのを待つ（Workers の形は、起こした wrangler を止めてから終わる。先に落とすと wrangler が残る）。
        // 外に置いた相手は、置いた物を消し終えるまで待つ（先に落とすと、置いた物が外に残る）
        let finished = wait_relay(&mut self.child, Duration::from_secs(if remote_backend() { 90 } else { 20 }));
        // 外に置いた相手の行き先を、表から外す（番号は使い回さない）。合成の証明書は、このあと fake_tls が消す
        if let Ok(mut all) = REMOTES.lock() {
            all.retain(|(p, _)| *p != self.port);
        }
        if !sent || !finished {
            let warning = "中継の片付けを確認できない。配置や起動中のものが残っていないか確認してください";
            if std::thread::panicking() {
                eprintln!("{warning}");
            } else {
                panic!("{warning}");
            }
        }
    }
}

// ───────────── 窓の代わり ─────────────

#[derive(Default)]
struct WinState {
    running: bool,
    stamp: String,
    question: Option<String>,
    sends: Vec<String>,
    stops: usize,
    answers: Vec<bool>,
    /// 確かめたあと、入れずに返事もしない（窓が固まった形）
    silent: bool,
    /// 確かめもせず、返事もしない（窓が依頼を受け取ったまま止まった形）
    frozen: bool,
    /// 確かめる前に待つ時間（窓の処理が遅れている形）
    delay: Duration,
    /// 窓へ渡された件の数
    requests: usize,
    /// 確かめが通らなかった数
    refused_checks: usize,
}

impl WinState {
    /// owner-view.ts の RemoteView.act のうち、ここで要る所だけを写したもの
    fn act(&mut self, req: &Value) -> bool {
        match req["action"].as_str() {
            Some("do") if req["call"]["op"] == "chat.start" => {
                self.sends.push(req["call"]["args"]["text"].as_str().unwrap().to_string());
                true
            }
            Some("send") => {
                if self.question.is_none() && req["stamp"] == json!(self.stamp) {
                    self.sends.push(req["text"].as_str().unwrap_or("").to_string());
                    return true;
                }
                false
            }
            Some("stop") => {
                if self.question.is_none() && req["stamp"] == json!(self.stamp) && self.running {
                    self.stops += 1;
                    self.running = false;
                    return true;
                }
                false
            }
            Some("answer") => {
                if self.question.as_deref() == req["prompt"].as_str() {
                    self.answers.push(req["allow"] == json!(true));
                    self.question = None;
                    return true;
                }
                false
            }
            _ => false,
        }
    }
}

struct FakeWindow {
    scope: &'static str,
    state: Arc<Mutex<WinState>>,
    /// 線へ頼む口（線を始めたあとに入れる）
    line: Arc<OnceLock<mpsc::UnboundedSender<Ctl>>>,
}

impl WindowPort for FakeWindow {
    fn request(&self, msg: Value) -> Result<(), ()> {
        let (state, line, scope) = (self.state.clone(), self.line.clone(),self.scope);
        state.lock().unwrap().requests += 1;
        // 窓は別の糸で答える（本物は画面の処理から Tauri の命令で返す）。relay-link.ts の receive と同じ順：確かめ→入れる→返事
        std::thread::spawn(move || {
            let (delay, frozen, silent) = {
                let s = state.lock().unwrap();
                (s.delay, s.frozen, s.silent)
            };
            std::thread::sleep(delay);
            let Some(tx) = line.get() else { return };
            if frozen {
                return;
            }
            if msg["msg"]["t"] == "watch" && msg["msg"]["on"][0]["ch"] == "desk" {
                let (reply, _) = tokio::sync::oneshot::channel();
                let _ = tx.send(Ctl::Desk {
                    conn: ConnId::parse(msg["conn"].as_str().unwrap()).unwrap(),
                    opened: msg["opened"].as_u64().unwrap(),
                    device: DeviceId::parse(msg["device"].as_str().unwrap()).unwrap(),
                    conv: ConvId::parse(scope).unwrap(),
                    msg: json!({"t":"push","sub":"hello","n":1,"state":{"head":{},"order":[],"rows":{}}}),
                    reply,
                });
                return;
            }
            let ticket = msg["ticket"].as_str().unwrap().to_string();
            let (otx, orx) = tokio::sync::oneshot::channel();
            if tx.send(Ctl::Check { ticket: ticket.clone(), reply: otx }).is_err() {
                return;
            }
            let live = orx.blocking_recv().unwrap_or(false);
            if !live {
                state.lock().unwrap().refused_checks += 1;
            }
            if silent {
                return;
            }
            let ok = live && msg["scope"] == json!(scope) && state.lock().unwrap().act(&msg["request"]);
            let _ = tx.send(Ctl::Reply { ticket, ok });
        });
        Ok(())
    }
}

// ───────────── PC（線と窓） ─────────────

struct Pc {
    line: Option<LineHandle>,
    bindings: Arc<Bindings>,
    win: Arc<Mutex<WinState>>,
    pc_pub: [u8; 32],
    emitted: u64,
    /// 本体の配線へ移したとき（線はこの中）
    state: Option<RelayState>,
}

impl Pc {
    fn start(relay: &mut Relay, devices: Vec<([u8; 32], DeviceAccess)>) -> Pc {
        let ticket = relay.pc_ticket("pc-1");
        Pc::start_with(relay, devices, ticket, |_| {})
    }

    /// PC の鍵を決めてから始める（端末が、PC が線に来る前から PC の公開鍵を知っている形）
    fn start_keys(relay: &mut Relay, devices: Vec<([u8; 32], DeviceAccess)>, keys: PcKeys) -> Pc {
        let ticket = relay.pc_ticket("pc-1");
        Pc::start_full(relay, devices, ticket, |_| {}, keys)
    }

    /// 札と設定を変えて始める（状態を残すファイル・PC の札の送り元を付ける試験）
    fn start_with(relay: &mut Relay, devices: Vec<([u8; 32], DeviceAccess)>, ticket: String, tweak: impl FnOnce(&mut LineConfig)) -> Pc {
        Pc::start_full(relay, devices, ticket, tweak, PcKeys::generate().unwrap())
    }

    fn start_full(relay: &mut Relay, devices: Vec<([u8; 32], DeviceAccess)>, ticket: String, tweak: impl FnOnce(&mut LineConfig), keys: PcKeys) -> Pc {
        let mut cfg = LineConfig::new(SocketAddrV4::new(Ipv4Addr::LOCALHOST, relay.port), Zeroizing::new(ticket));
        cfg.beat_every = Duration::from_millis(200);
        cfg.retry_min = Duration::from_millis(100);
        cfg.retry_max = Duration::from_millis(400);
        cfg.register_wait = Duration::from_secs(3);
        cfg.relay = RelayConfig { owner_line_timeout_ms: 1500, window_wait_ms: 500, ..RelayConfig::default() };
        cfg.trust = Trust::from_jwks(&relay.jwks());
        // 外に置いた相手へは TLS でつなぐ（このとき、上の 127.0.0.1 の番地は使われない）
        cfg.secure = secure_of(relay.port);
        tweak(&mut cfg);
        let bindings = Arc::new(Bindings::default());
        let win = Arc::new(Mutex::new(WinState { running: true, stamp: STAMP.into(), ..WinState::default() }));
        let slot = Arc::new(OnceLock::new());
        let port: Arc<dyn WindowPort> = Arc::new(FakeWindow { scope:SHARE, state: win.clone(), line: slot.clone() });
        let sink = WindowSink::new(bindings.clone(), port);
        let line = line::start(cfg, PcId::parse("pc-1").unwrap(), keys, devices, sink).unwrap();
        let _ = slot.set(line.sender());
        let pc_pub = line.pc_public();
        Pc { line: Some(line), bindings, win, pc_pub, emitted: 0, state: None }
    }

    fn line(&self) -> &LineHandle {
        match &self.state {
            Some(s) => s.line().unwrap(),
            None => self.line.as_ref().unwrap(),
        }
    }

    /// 線を本体の配線（`RelayState`）へ移す（本体の取り消しの道から呼ぶ試験のため）
    fn into_app(&mut self) -> &RelayState {
        let line = self.line.take().unwrap();
        self.state = Some(RelayState::with_live(line, self.bindings.clone(), PcId::parse("pc-1").unwrap(), None));
        self.state.as_ref().unwrap()
    }

    fn bind(&self, shared: &[(&str, &[&str], bool)]) {
        let list: Vec<SharedConv> = shared
            .iter()
            .map(|(c, jobs, control)| SharedConv { conv: ConvId::parse(c).unwrap(), jobs: jobs.iter().map(|j| JobId::parse(j).unwrap()).collect(), control: *control })
            .collect();
        self.bindings.set(&list);
    }

    /// 窓が表示の変化を知らせる（差分の代わりに番号だけ・まとめには full の印を付ける）
    fn emit(&mut self, n: u64) {
        assert!(self.line().send(Ctl::Emit { conv: ConvId::parse(SHARE).unwrap(), data: json!({ "n": n }), full: json!({ "n": n, "full": true }) }));
        self.emitted = n;
    }

    /// 窓が表示の変化を知らせる（端末のページが読める形＝表示の全体。`mark` は番号から作る）
    fn emit_view(&mut self, n: u64, view: Value) {
        let mut view = view;
        view["ok"] = json!(true);
        view["mark"] = json!(format!("{n:032x}"));
        assert!(self.line().send(Ctl::Emit { conv: ConvId::parse(SHARE).unwrap(), data: view.clone(), full: view }));
        self.emitted = n;
    }

    /// 1 行だけの表示（「行 n」）を知らせる
    fn emit_line(&mut self, n: u64) {
        self.emit_view(n, json!({ "stamp": STAMP, "canSend": true, "running": true, "lines": [{ "name": "AI", "text": format!("行 {n}") }] }));
    }

    /// 前の表示（`emit_line(n - 1)`）からの差分で知らせる：行を 1 つ足し、ほかは前と同じ（lib/office/view-delta.ts の形）
    fn emit_delta(&mut self, n: u64) {
        let (before, now) = (format!("{:032x}", n - 1), format!("{n:032x}"));
        let line = json!({ "name": "AI", "text": format!("行 {n}") });
        let data = json!({ "ok": true, "stamp": STAMP, "mark": now, "since": before, "skip": 0, "keep": 1, "same": ["canSend", "running"], "lines": [line] });
        let full = json!({ "ok": true, "stamp": STAMP, "mark": now, "canSend": true, "running": true,
            "lines": [{ "name": "AI", "text": format!("行 {}", n - 1) }, line] });
        assert!(self.line().send(Ctl::Emit { conv: ConvId::parse(SHARE).unwrap(), data, full }));
        self.emitted = n;
    }

    async fn wait_lines(&self, n: u64) {
        let until = Instant::now() + WAIT;
        while self.line().status.lines.load(Ordering::Acquire) < n || !self.line().connected() {
            assert!(Instant::now() < until, "中継との線が来ない（{n} 本目）");
            sleep(Duration::from_millis(20)).await;
        }
    }

    async fn wait_emitted(&self, n: u64) {
        let until = Instant::now() + WAIT;
        while self.line().status.emitted.load(Ordering::Acquire) < n {
            assert!(Instant::now() < until, "出来事が記録に入らない");
            sleep(Duration::from_millis(5)).await;
        }
    }
}

impl Drop for Pc {
    fn drop(&mut self) {
        if let Some(l) = self.line.take() {
            l.stop();
        }
    }
}

// ───────────── 端末役 ─────────────

#[derive(Clone)]
struct Keys {
    private: Vec<u8>,
    public: [u8; 32],
    id: DeviceId,
}

impl Keys {
    fn new() -> Keys {
        let kp = snow::Builder::new(NOISE_PARAMS.parse().unwrap()).generate_keypair().unwrap();
        let public: [u8; 32] = kp.public.as_slice().try_into().unwrap();
        Keys { id: device_id_for(&public).unwrap(), private: kp.private, public }
    }
}

struct Device {
    rx: mpsc::Receiver<std::io::Result<WsMsg>>,
    w: WsWriter,
    t: snow::TransportState,
    n: u64,
    /// 受けた出来事（会話・番号・中身）と、まとめ（会話・番号・中身）
    events: Vec<(String, u64, Value)>,
    snapshots: Vec<(String, u64, Value)>,
    /// 出来事（false）とまとめ（true）が届いた順（長い通しが、届いた順に数えるのに使う）
    order: Vec<bool>,
    other: Vec<Frame>,
}

/// 中継の窓口（/ws/<PC の番号>）で断られた理由
#[derive(Debug, PartialEq)]
enum Refused {
    Relay(String),
    Closed,
}

async fn ws_text(rx: &mut mpsc::Receiver<std::io::Result<WsMsg>>, w: &mut WsWriter) -> Option<Value> {
    loop {
        match timeout(WAIT, rx.recv()).await.ok()?? {
            Ok(WsMsg::Text(t)) => return serde_json::from_str(&t).ok(),
            Ok(WsMsg::Ping(p)) => {
                let _ = w.pong(&p).await;
            }
            Ok(WsMsg::Pong(_)) => {}
            _ => return None,
        }
    }
}

impl Device {
    async fn connect(port: u16, ticket: &str, conn: &str, k: &Keys, pc_pub: &[u8; 32]) -> Result<Device, Refused> {
        Self::connect_to(port, ticket, conn, k, pc_pub, "pc-1").await
    }

    async fn connect_to(port: u16, ticket: &str, conn: &str, k: &Keys, pc_pub: &[u8; 32], pc: &str) -> Result<Device, Refused> {
        let (r, mut w): (WsReader, WsWriter) = dial(port, &format!("/ws/{pc}")).await.map_err(|_| Refused::Closed)?;
        let mut rx = r.spawn();
        w.text(&json!({"t":"hello","ticket":ticket,"connId":conn}).to_string()).await.map_err(|_| Refused::Closed)?;
        let hello = ws_text(&mut rx, &mut w).await.ok_or(Refused::Closed)?;
        if hello["ok"] != json!(true) {
            return Err(Refused::Relay(hello["why"].as_str().unwrap_or("").to_string()));
        }
        let pro = prologue(&ConnId::parse(conn).unwrap(), &k.id, &PcId::parse(pc).unwrap());
        let mut hs = snow::Builder::new(NOISE_PARAMS.parse().unwrap())
            .local_private_key(&k.private)
            .unwrap()
            .remote_public_key(pc_pub)
            .unwrap()
            .prologue(&pro)
            .unwrap()
            .build_initiator()
            .unwrap();
        let mut buf = vec![0u8; 65535];
        let n = hs.write_message(&[], &mut buf).unwrap();
        w.text(&json!({"t":"data","n":1,"d":URL_SAFE_NO_PAD.encode(&buf[..n])}).to_string()).await.map_err(|_| Refused::Closed)?;
        let reply = ws_text(&mut rx, &mut w).await.ok_or(Refused::Closed)?;
        let d = URL_SAFE_NO_PAD.decode(reply["d"].as_str().ok_or(Refused::Closed)?).map_err(|_| Refused::Closed)?;
        hs.read_message(&d, &mut buf).map_err(|_| Refused::Closed)?;
        let t = hs.into_transport_mode().unwrap();
        let mut dev = Device { rx, w, t, n: 1, events: vec![], snapshots: vec![], order: vec![], other: vec![] };
        dev.send(&Frame::Hello(Hello::ours())).await;
        match dev.next_frame().await {
            Some(Frame::Hello(_)) => Ok(dev),
            _ => Err(Refused::Closed),
        }
    }

    async fn send(&mut self, f: &Frame) {
        let text = encode_frame(f).unwrap();
        let mut buf = vec![0u8; text.len() + TAG_LEN];
        let n = self.t.write_message(text.as_bytes(), &mut buf).unwrap();
        self.n += 1;
        let m = json!({"t":"data","n":self.n,"d":URL_SAFE_NO_PAD.encode(&buf[..n])});
        self.w.text(&m.to_string()).await.unwrap();
    }

    /// 次の枠（出来事・まとめは覚えてから返す）。線が閉じたら None。
    async fn next_frame(&mut self) -> Option<Frame> {
        loop {
            let m = ws_text(&mut self.rx, &mut self.w).await?;
            if m["t"] != json!("data") {
                continue;
            }
            return self.open(&m);
        }
    }

    /// 中継から届いた中身の1通を開けて、枠にする（出来事・まとめは、届いた順に覚える）。形が違えば None
    fn open(&mut self, m: &Value) -> Option<Frame> {
        let ct = URL_SAFE_NO_PAD.decode(m["d"].as_str()?).ok()?;
        let mut buf = vec![0u8; ct.len()];
        let n = self.t.read_message(&ct, &mut buf).expect("端末が枠を開けない（途中が捨てられた）");
        let f = parse_frame(std::str::from_utf8(&buf[..n]).unwrap()).unwrap();
        match &f {
            Frame::Event { conv, seq, data } => {
                self.events.push((conv.as_str().to_string(), *seq, data.clone()));
                self.order.push(false);
            }
            Frame::Snapshot { conv, seq, snapshot } => {
                self.snapshots.push((conv.as_str().to_string(), *seq, snapshot.clone()));
                self.order.push(true);
            }
            _ => {}
        }
        Some(f)
    }

    /// 続きからを頼み、PC がそれを受けたところまで待つ（同じ線の上の順番は保たれるので、直後に照会を送り、
    /// その返事が来たら続きからは済んでいる。見るだけの端末には照会は read_only で返るが、返事が来ることは同じ）。
    async fn resume(&mut self, conv: &str, last: Option<u64>) {
        self.send(&Frame::Resume { conv: ConvId::parse(conv).unwrap(), last_seq: last }).await;
        let probe = cid(0xffff_0000_0000 + self.n);
        self.send(&Frame::Query { command_id: probe.clone() }).await;
        loop {
            let f = timeout(WAIT, self.next_frame()).await.ok().flatten().expect("続きからの返事の前に線が閉じた");
            let mine = match &f {
                Frame::Result { command_id, .. } => *command_id == probe,
                Frame::Error { command_id: Some(c), .. } => *c == probe,
                _ => false,
            };
            if mine {
                return;
            }
            if !matches!(f, Frame::Event { .. } | Frame::Snapshot { .. }) {
                self.other.push(f);
            }
        }
    }

    /// 命令を送り、その番号の返事（結果かエラー）を待つ。間に来た出来事は覚える。
    async fn command(&mut self, id: &CommandId, kind: CommandKind, conv: &str, job: Option<&str>, payload: Option<Value>) -> Frame {
        let f = Frame::Command(CommandFrame { command_id: id.clone(), conv: ConvId::parse(conv).unwrap(), job: job.map(|j| JobId::parse(j).unwrap()), kind, payload });
        self.send(&f).await;
        loop {
            let f = self.next_frame().await.expect("返事の前に線が閉じた");
            let mine = match &f {
                Frame::Result { command_id, .. } => command_id == id,
                Frame::Error { command_id: Some(c), .. } => c == id,
                _ => false,
            };
            if mine {
                return f;
            }
            if !matches!(f, Frame::Event { .. } | Frame::Snapshot { .. }) {
                self.other.push(f);
            }
        }
    }

    /// その会話で、番号 `head` まで受けるのを待つ
    async fn until(&mut self, conv: &str, head: u64) {
        let until = Instant::now() + WAIT;
        while self.head(conv) < head {
            assert!(Instant::now() < until, "出来事が届かない（{} まで・いま {}）", head, self.head(conv));
            let f = timeout(WAIT, self.next_frame()).await.ok().flatten().expect("出来事の前に線が閉じた");
            if !matches!(f, Frame::Event { .. } | Frame::Snapshot { .. }) {
                self.other.push(f);
            }
        }
    }

    fn head(&self, conv: &str) -> u64 {
        let e = self.events.iter().filter(|e| e.0 == conv).map(|e| e.1).max().unwrap_or(0);
        let s = self.snapshots.iter().filter(|e| e.0 == conv).map(|e| e.1).max().unwrap_or(0);
        e.max(s)
    }

    fn seqs(&self, conv: &str) -> Vec<u64> {
        self.events.iter().filter(|e| e.0 == conv).map(|e| e.1).collect()
    }

    /// 線が閉じるのを待つ（閉じたら true）
    async fn closed(&mut self) -> bool {
        timeout(WAIT, async {
            loop {
                match self.rx.recv().await {
                    None | Some(Err(_)) | Some(Ok(WsMsg::Close)) => return,
                    _ => {}
                }
            }
        })
        .await
        .is_ok()
    }

    async fn hang_up(mut self) {
        let _ = self.w.close().await;
    }
}

fn state(f: &Frame) -> (CommandState, bool) {
    match f {
        Frame::Result { state, duplicate, .. } => (*state, *duplicate),
        other => panic!("結果でない: {other:?}"),
    }
}

fn code(f: &Frame) -> ErrorCode {
    match f {
        Frame::Error { code, .. } => *code,
        other => panic!("エラーでない: {other:?}"),
    }
}

// ───────────── 試験 ─────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_view_send_stop_approve_deny_follow_the_existing_permissions() {
    let mut relay = Relay::start();
    let (ck, vk) = (Keys::new(), Keys::new());
    let mut pc = Pc::start(&mut relay, vec![(ck.public, DeviceAccess::Control), (vk.public, DeviceAccess::View)]);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP, PROMPT], true), ("share-2", &[STAMP], true)]);
    pc.win.lock().unwrap().question = Some(PROMPT.into());

    let (ct, vt) = (relay.device_ticket("pc-1", &ck.id), relay.device_ticket("pc-1", &vk.id));
    let mut c = Device::connect(relay.port, &ct, "c-1", &ck, &pc.pc_pub).await.expect("操作の端末がつながる");
    let mut v = Device::connect(relay.port, &vt, "v-1", &vk, &pc.pc_pub).await.expect("見るだけの端末がつながる");
    c.resume(SHARE, None).await;
    v.resume(SHARE, None).await;

    // 見る：両方の端末に同じ出来事が順に届く
    for n in 1..=5 {
        pc.emit(n);
    }
    c.until(SHARE, 5).await;
    v.until(SHARE, 5).await;
    assert_eq!(c.seqs(SHARE), vec![1, 2, 3, 4, 5]);
    assert_eq!(v.seqs(SHARE), vec![1, 2, 3, 4, 5]);
    assert_eq!(c.events[2].2, json!({"n":3}));

    // 承認・却下：確認の番号が今のものと同じときだけ
    let f = c.command(&cid(1), CommandKind::Approve, SHARE, Some(PROMPT), None).await;
    assert_eq!(state(&f), (CommandState::Done, false));
    pc.bind(&[(SHARE, &[STAMP, PROMPT2], true), ("share-2", &[STAMP], true)]);
    pc.win.lock().unwrap().question = Some(PROMPT2.into());
    let f = c.command(&cid(2), CommandKind::Deny, SHARE, Some(PROMPT), None).await;
    assert_eq!(state(&f).0, CommandState::Rejected, "古い確認の番号（紐付けが外れた）");
    let f = c.command(&cid(3), CommandKind::Deny, SHARE, Some(PROMPT2), None).await;
    assert_eq!(state(&f), (CommandState::Done, false));
    assert_eq!(pc.win.lock().unwrap().answers, vec![true, false]);

    // 送る：表示の印が今のもので、確認が無いときだけ
    let f = c.command(&cid(4), CommandKind::Send, SHARE, Some(STAMP), Some(json!({"text":"続きを"}))).await;
    assert_eq!(state(&f), (CommandState::Done, false));
    // 同じ番号を送り直しても1回だけ
    let f = c.command(&cid(4), CommandKind::Send, SHARE, Some(STAMP), Some(json!({"text":"続きを"}))).await;
    assert_eq!(state(&f), (CommandState::Done, true));
    assert_eq!(pc.win.lock().unwrap().sends, vec!["続きを".to_string()]);
    // 既存の確かめを通らない文は、窓へ渡さない
    let before = pc.win.lock().unwrap().requests;
    let f = c.command(&cid(5), CommandKind::Send, SHARE, Some(STAMP), Some(json!({"text":"\u{0007}鳴らす"}))).await;
    assert_eq!(state(&f).0, CommandState::Rejected);
    assert_eq!(pc.win.lock().unwrap().requests, before, "窓へ渡してしまった");

    // 止める：動いているときだけ。別の番号で何度届いても、実行は1回
    let f = c.command(&cid(6), CommandKind::Stop, SHARE, Some(STAMP), None).await;
    assert_eq!(state(&f), (CommandState::Done, false));
    let f = c.command(&cid(7), CommandKind::Stop, SHARE, Some(STAMP), None).await;
    assert_eq!(state(&f), (CommandState::Done, true));
    assert_eq!(pc.win.lock().unwrap().stops, 1);
    // 新しい仕事（表示の印が変わった）が止まっているときは、窓が断る（実行していない）
    pc.bind(&[(SHARE, &[STAMP2], true), ("share-2", &[STAMP], true)]);
    pc.win.lock().unwrap().stamp = STAMP2.into();
    let f = c.command(&cid(8), CommandKind::Stop, SHARE, Some(STAMP2), None).await;
    assert_eq!(state(&f).0, CommandState::Rejected);

    // この接続が見ていない会話への命令は通さない（紐付けがあっても）
    let f = c.command(&cid(9), CommandKind::Stop, "share-2", Some(STAMP), None).await;
    assert_eq!(state(&f).0, CommandState::Rejected);
    // 紐付けの無い仕事の番号だけでは実行しない
    let f = c.command(&cid(10), CommandKind::Send, SHARE, Some(STAMP), Some(json!({"text":"古い印"}))).await;
    assert_eq!(state(&f).0, CommandState::Rejected);

    // 見るだけの端末の命令は read_only
    for (i, kind) in [CommandKind::Send, CommandKind::Stop, CommandKind::Approve, CommandKind::Deny].into_iter().enumerate() {
        let f = v.command(&cid(20 + i as u64), kind, SHARE, Some(STAMP2), Some(json!({"text":"見るだけ"}))).await;
        assert_eq!(code(&f), ErrorCode::ReadOnly, "{kind:?}");
    }
    // 共有が見るだけ（組織の制限）なら、操作の端末の命令も read_only
    pc.bind(&[(SHARE, &[STAMP2], false)]);
    let f = c.command(&cid(30), CommandKind::Send, SHARE, Some(STAMP2), Some(json!({"text":"続き"}))).await;
    assert_eq!(code(&f), ErrorCode::ReadOnly);
    pc.bind(&[(SHARE, &[STAMP2], true)]);

    // 窓が確かめたあと答えない：入ったか分からない（unknown）。送り直しても窓へは渡さない
    pc.win.lock().unwrap().silent = true;
    let before = pc.win.lock().unwrap().requests;
    let f = c.command(&cid(31), CommandKind::Send, SHARE, Some(STAMP2), Some(json!({"text":"固まった窓"}))).await;
    assert_eq!(state(&f), (CommandState::Unknown, false));
    let f = c.command(&cid(31), CommandKind::Send, SHARE, Some(STAMP2), Some(json!({"text":"固まった窓"}))).await;
    assert_eq!(state(&f), (CommandState::Unknown, true));
    sleep(Duration::from_millis(100)).await;
    assert_eq!(pc.win.lock().unwrap().requests, before + 1);
    // 窓が確かめもせずに止まった：入れていない（rejected。札はもう通らないので、送り直すと改めて窓へ渡す）
    {
        let mut w = pc.win.lock().unwrap();
        w.silent = false;
        w.frozen = true;
    }
    let f = c.command(&cid(32), CommandKind::Send, SHARE, Some(STAMP2), Some(json!({"text":"止まった窓"}))).await;
    assert_eq!(state(&f), (CommandState::Rejected, false));
    let f = c.command(&cid(32), CommandKind::Send, SHARE, Some(STAMP2), Some(json!({"text":"止まった窓"}))).await;
    assert_eq!(state(&f), (CommandState::Rejected, false));
    assert_eq!(pc.win.lock().unwrap().requests, before + 3);
    pc.win.lock().unwrap().frozen = false;

    let w = pc.win.lock().unwrap();
    assert_eq!((w.sends.len(), w.stops, w.answers.len()), (1, 1, 2), "実行した数");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_reconnecting_loses_nothing_and_repeats_nothing() {
    let mut relay = Relay::start();
    let ck = Keys::new();
    let mut pc = Pc::start(&mut relay, vec![(ck.public, DeviceAccess::Control)]);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    let ct = relay.device_ticket("pc-1", &ck.id);

    let mut c = Device::connect(relay.port, &ct, "c-1", &ck, &pc.pc_pub).await.unwrap();
    c.resume(SHARE, None).await;
    for n in 1..=5 {
        pc.emit(n);
    }
    c.until(SHARE, 5).await;
    let mut seen: Vec<u64> = c.seqs(SHARE);

    // 端末が切れているあいだの出来事は、つなぎ直して続きを頼むと、欠けも重なりもなく届く
    c.hang_up().await;
    for n in 6..=30 {
        pc.emit(n);
    }
    pc.wait_emitted(30).await;
    let mut c = Device::connect(relay.port, &ct, "c-2", &ck, &pc.pc_pub).await.unwrap();
    c.resume(SHARE, Some(5)).await;
    c.until(SHARE, 30).await;
    assert_eq!(c.seqs(SHARE), (6..=30).collect::<Vec<u64>>());
    seen.extend(c.seqs(SHARE));

    // 命令を1つ通してから、PC と中継の線を切る
    let f = c.command(&cid(1), CommandKind::Stop, SHARE, Some(STAMP), None).await;
    assert_eq!(state(&f), (CommandState::Done, false));
    assert!(pc.line().send(Ctl::DropLine));
    // PC の線が切れると、中継は端末の線も閉じる
    assert!(c.closed().await, "端末の線が閉じない");
    for n in 31..=40 {
        pc.emit(n);
    }
    pc.wait_emitted(40).await;
    pc.wait_lines(2).await;
    let mut c = Device::connect(relay.port, &ct, "c-3", &ck, &pc.pc_pub).await.expect("つなぎ直した PC へつながる");
    c.resume(SHARE, Some(30)).await;
    c.until(SHARE, 40).await;
    assert_eq!(c.seqs(SHARE), (31..=40).collect::<Vec<u64>>());
    seen.extend(c.seqs(SHARE));
    // 同じ命令を送り直しても、実行は1回（前の結果を返す）
    let f = c.command(&cid(1), CommandKind::Stop, SHARE, Some(STAMP), None).await;
    assert_eq!(state(&f), (CommandState::Done, true));
    assert_eq!(pc.win.lock().unwrap().stops, 1);

    // 長く離れていた（直近 200 件より前）：まとめと、そのあとの続きで追いつく
    c.hang_up().await;
    for n in 41..=300 {
        pc.emit(n);
    }
    pc.wait_emitted(300).await;
    let mut c = Device::connect(relay.port, &ct, "c-4", &ck, &pc.pc_pub).await.unwrap();
    c.resume(SHARE, Some(40)).await;
    c.until(SHARE, 300).await;
    assert_eq!(c.snapshots.len(), 1, "まとめは1つ");
    let (_, s, body) = c.snapshots[0].clone();
    assert!(s > 40 && s <= 300 && s > 300 - 200, "まとめの番号 {s}");
    assert_eq!(body, json!({"n": s, "full": true}), "まとめはその番号の時点の表示");
    assert_eq!(c.seqs(SHARE), ((s + 1)..=300).collect::<Vec<u64>>());

    // 端末が組み立てた並び：1〜40 は出来事、そのあとはまとめ s から 300 まで。重なりも欠けも無い
    assert_eq!(seen, (1..=40).collect::<Vec<u64>>());
    let mut sorted = seen.clone();
    sorted.dedup();
    assert_eq!(sorted.len(), seen.len());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_stop_needs_a_live_owner_line_and_revoke_closes() {
    let mut relay = Relay::start();
    let ck = Keys::new();
    let mut pc = Pc::start(&mut relay, vec![(ck.public, DeviceAccess::Control)]);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    let ct = relay.device_ticket("pc-1", &ck.id);
    let mut c = Device::connect(relay.port, &ct, "c-1", &ck, &pc.pc_pub).await.unwrap();
    c.resume(SHARE, None).await;
    pc.emit(1);
    c.until(SHARE, 1).await;

    // 本人の部屋との線の返事が来なくなって時間がたつと、止める命令も通さない（offline。覚えないので送り直せる）
    assert!(pc.line().send(Ctl::Beats(false)));
    sleep(Duration::from_millis(1900)).await;
    let f = c.command(&cid(1), CommandKind::Stop, SHARE, Some(STAMP), None).await;
    assert_eq!(state(&f), (CommandState::Offline, false));
    assert_eq!(pc.win.lock().unwrap().requests, 0, "窓へ渡してしまった");
    // 線が戻れば通る
    assert!(pc.line().send(Ctl::Beats(true)));
    sleep(Duration::from_millis(600)).await;
    let f = c.command(&cid(1), CommandKind::Stop, SHARE, Some(STAMP), None).await;
    assert_eq!(state(&f), (CommandState::Done, false));
    assert_eq!(pc.win.lock().unwrap().stops, 1);

    // 取り消し：その端末の線を閉じ、前の札ではつながらない（中継が古い世代として断る）
    assert!(pc.line().send(Ctl::Revoke { device: Some(ck.id.clone()) }));
    assert!(c.closed().await, "取り消した端末の線が閉じない");
    sleep(Duration::from_millis(200)).await;
    assert_eq!(Device::connect(relay.port, &ct, "c-2", &ck, &pc.pc_pub).await.err(), Some(Refused::Relay("old_gen".into())));
    // 新しい世代の札でも、許した端末の一覧に無いので断られる
    let fresh = relay.device_ticket("pc-1", &ck.id);
    assert_eq!(Device::connect(relay.port, &fresh, "c-3", &ck, &pc.pc_pub).await.err(), Some(Refused::Relay("revoked".into())));
    // PC がつなぎ直しても（名乗り直しても）、取り消しは戻らない
    assert!(pc.line().send(Ctl::DropLine));
    pc.wait_lines(2).await;
    assert_eq!(Device::connect(relay.port, &ct, "c-4", &ck, &pc.pc_pub).await.err(), Some(Refused::Relay("old_gen".into())));
    assert_eq!(Device::connect(relay.port, &fresh, "c-5", &ck, &pc.pc_pub).await.err(), Some(Refused::Relay("revoked".into())));
    assert_eq!(pc.win.lock().unwrap().stops, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_a_stop_waiting_for_the_window_is_dropped_when_the_device_leaves() {
    let mut relay = Relay::start();
    let (ck, vk) = (Keys::new(), Keys::new());
    let mut pc = Pc::start(&mut relay, vec![(ck.public, DeviceAccess::Control), (vk.public, DeviceAccess::View)]);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    let (ct, vt) = (relay.device_ticket("pc-1", &ck.id), relay.device_ticket("pc-1", &vk.id));
    let mut c = Device::connect(relay.port, &ct, "c-1", &ck, &pc.pc_pub).await.unwrap();
    let mut v = Device::connect(relay.port, &vt, "v-1", &vk, &pc.pc_pub).await.unwrap();
    c.resume(SHARE, None).await;
    v.resume(SHARE, None).await;
    // 窓の処理が遅れている（確かめる前に 1.2 秒待つ）
    pc.win.lock().unwrap().delay = Duration::from_millis(1200);
    let f = Frame::Command(CommandFrame { command_id: cid(1), conv: ConvId::parse(SHARE).unwrap(), job: Some(JobId::parse(STAMP).unwrap()), kind: CommandKind::Stop, payload: None });
    c.send(&f).await;
    let until = Instant::now() + WAIT;
    while pc.win.lock().unwrap().requests == 0 {
        assert!(Instant::now() < until, "窓へ渡らない");
        sleep(Duration::from_millis(10)).await;
    }
    // 窓の返事を待つあいだも、線は止まらない（ほかの端末へ出来事が届く）
    pc.emit(1);
    timeout(Duration::from_millis(800), v.until(SHARE, 1)).await.expect("窓の返事を待つあいだ線が止まった");
    // そのあいだに、命令を出した端末が切れる
    c.hang_up().await;
    sleep(Duration::from_millis(1500)).await;
    let w = pc.win.lock().unwrap();
    assert_eq!(w.stops, 0, "切れた端末の停止が会話に入った");
    assert!(w.running);
    assert_eq!(w.refused_checks, 1, "確かめで止まっていない");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_revoking_in_the_owner_link_also_revokes_stage2() {
    use crate::owned_link::{relay_follows, Operation};
    // all＝全部の取り消し／1台の取り消し。サインアウトも同じく段2の端末を全部取り消す
    for (all, signout) in [(true, false), (false, false), (true, true)] {
        let mut relay = Relay::start();
        let ck = Keys::new();
        let mut pc = Pc::start(&mut relay, vec![(ck.public, DeviceAccess::Control)]);
        pc.wait_lines(1).await;
        pc.bind(&[(SHARE, &[STAMP], true)]);
        let ct = relay.device_ticket("pc-1", &ck.id);
        let mut c = Device::connect(relay.port, &ct, "c-1", &ck, &pc.pc_pub).await.unwrap();
        c.resume(SHARE, None).await;
        // 窓の処理が遅れているあいだに、本体で取り消す
        pc.win.lock().unwrap().delay = Duration::from_millis(600);
        let f = Frame::Command(CommandFrame { command_id: cid(1), conv: ConvId::parse(SHARE).unwrap(), job: Some(JobId::parse(STAMP).unwrap()), kind: CommandKind::Stop, payload: None });
        c.send(&f).await;
        let until = Instant::now() + WAIT;
        while pc.win.lock().unwrap().requests == 0 {
            assert!(Instant::now() < until, "窓へ渡らない");
            sleep(Duration::from_millis(10)).await;
        }
        let app = pc.into_app();
        // 本体の取り消しの道（owned_link の owner_link が、取り消しのたびに呼ぶもの）
        let op = if signout { Operation::Signout } else if all { Operation::RevokeAll } else { Operation::Revoke { id: "3f2b8a52-2a0e-4c55-9d5c-6c0f2b7c1a10".into() } };
        relay_follows(app, &op);
        // 紐付けはその場で外れ、失効の世代が上がり、接続は閉じる
        assert!(!pc.bindings.is_bound(&ConvId::parse(SHARE).unwrap(), None));
        assert!(c.closed().await, "取り消した端末の線が閉じない（all={all}）");
        let line = pc.line();
        assert!(line.status.gen.load(Ordering::Acquire) >= 1);
        sleep(Duration::from_millis(900)).await;
        assert_eq!(pc.win.lock().unwrap().stops, 0, "取り消したあとに停止が入った（all={all}）");
        // 札を取り直しても、もう入れない（段2の端末の命令は届かない）
        let fresh = relay.device_ticket("pc-1", &ck.id);
        assert!(Device::connect(relay.port, &fresh, "c-2", &ck, &pc.pc_pub).await.is_err(), "取り消した端末がつながった（all={all}）");
        assert!(Device::connect(relay.port, &ct, "c-3", &ck, &pc.pc_pub).await.is_err());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_the_owner_room_revocation_reaches_the_pc_and_is_not_replayed() {
    if remote_cannot("知らせを形のまま PC へ渡す操作（ownerRaw・ownerSigned）") {
        return;
    }
    let mut relay = Relay::start();
    let (ak, bk) = (Keys::new(), Keys::new());
    let mut pc = Pc::start(&mut relay, vec![(ak.public, DeviceAccess::Control), (bk.public, DeviceAccess::Control)]);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    let (at, bt) = (relay.device_ticket("pc-1", &ak.id), relay.device_ticket("pc-1", &bk.id));
    let mut a = Device::connect(relay.port, &at, "a-1", &ak, &pc.pc_pub).await.unwrap();
    let mut b = Device::connect(relay.port, &bt, "b-1", &bk, &pc.pc_pub).await.unwrap();
    a.resume(SHARE, None).await;
    b.resume(SHARE, None).await;
    let gen = |pc: &mut Pc| pc.line().status.gen.load(Ordering::Acquire);
    let gen_reaches = |pc: &mut Pc, want: u64| {
        let until = Instant::now() + WAIT;
        while gen(pc) < want {
            assert!(Instant::now() < until, "PC の失効の世代が上がらない（{} < {want}）", gen(pc));
            std::thread::sleep(Duration::from_millis(10));
        }
    };

    // 本人の部屋（本番では UNIHUB の側）の1台の取り消しが PC に届く：PC が鍵を捨て、その端末だけ閉じる
    assert_eq!(relay.owner_revoke("pc-1", Some(&ak.id))["seq"], json!(1));
    assert!(a.closed().await, "取り消した端末の線が閉じない");
    gen_reaches(&mut pc, 1);
    let fresh = relay.device_ticket("pc-1", &ak.id);
    assert!(Device::connect(relay.port, &fresh, "a-2", &ak, &pc.pc_pub).await.is_err(), "取り消した端末がつながった");
    // 世代が上がると、中継は古い世代の札の接続も閉じる（前からの決まり）。ほかの端末は新しい札でつなぎ直せば命令が通る
    assert!(b.closed().await, "世代が上がったのに古い札の接続が残った");
    let bt1 = relay.device_ticket("pc-1", &bk.id);
    let mut b = Device::connect(relay.port, &bt1, "b-1b", &bk, &pc.pc_pub).await.unwrap();
    b.resume(SHARE, None).await;
    let f = b.command(&cid(1), CommandKind::Send, SHARE, Some(STAMP), Some(json!({"text":"一つ目"}))).await;
    assert_eq!(state(&f), (CommandState::Done, false));

    // 流し直し（同じ番号）・番号の無いものは当てはめない（全部の取り消しの形でも）
    relay.owner_signed("pc-1", json!({"t":"revoke","seq":1,"device":null}));
    relay.owner_signed("pc-1", json!({"t":"revoke","device":null}));
    // 署名の無い知らせ（中継が作った形）は、新しい番号でも当てはめない
    relay.owner_raw("pc-1", json!({"t":"revoke","seq":5,"device":null}));
    // 範囲の外の番号（JavaScript の安全な整数を超える）も当てはめない。当てはめると、あとの正しい取り消しを古い番号として捨て続ける（r45）
    relay.owner_signed("pc-1", json!({"t":"revoke","seq":9_007_199_254_740_992u64,"device":null}));
    sleep(Duration::from_millis(400)).await;
    assert_eq!(gen(&mut pc), 1);
    let f = b.command(&cid(2), CommandKind::Send, SHARE, Some(STAMP), Some(json!({"text":"二つ目"}))).await;
    assert_eq!(state(&f), (CommandState::Done, false), "流し直しで取り消された");

    // PC がつなぎ直しても、受けた番号を名乗るので、前の取り消しを二重に当てはめない（世代が上がらない）
    assert!(pc.line().send(Ctl::DropLine));
    pc.wait_lines(2).await;
    sleep(Duration::from_millis(300)).await;
    assert_eq!(gen(&mut pc), 1);
    // 名乗りで受けた番号（1）を渡している（中継が観測した値。PC が渡さなければ 0）
    assert_eq!(relay.owner_state("pc-1")["seen"], json!(1));

    // 全部の取り消し：b も閉じ、新しい札でもつながらない。そのあとに PC の前の取り消しと重なっても戻らない
    let bt2 = relay.device_ticket("pc-1", &bk.id);
    let mut b2 = Device::connect(relay.port, &bt2, "b-2", &bk, &pc.pc_pub).await.unwrap();
    b2.resume(SHARE, None).await;
    assert_eq!(relay.owner_revoke("pc-1", None)["seq"], json!(2));
    assert!(b2.closed().await, "全部の取り消しで閉じない");
    // PC が当てはめたあとに渡した一覧に、当てはめた番号が載っている（載せないと、中継は当てはめ済みの取り消しまで重ねる。r46）
    // （中継は取り消しを出した時点で自分の側でも閉じるので、PC の一覧が届くのはそのあと。届くまで待つ）
    let until = Instant::now() + WAIT;
    while relay.owner_state("pc-1")["listed"] != json!(2) {
        assert!(Instant::now() < until, "PC が当てはめた番号を一覧に載せない（{}）", relay.owner_state("pc-1")["listed"]);
        sleep(Duration::from_millis(20)).await;
    }
    gen_reaches(&mut pc, 2);
    let fresh = relay.device_ticket("pc-1", &bk.id);
    assert!(Device::connect(relay.port, &fresh, "b-3", &bk, &pc.pc_pub).await.is_err(), "全部の取り消しのあとにつながった");
    assert_eq!(pc.win.lock().unwrap().sends, vec!["一つ目".to_string(), "二つ目".to_string()]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_a_share_the_owner_ended_is_not_bound_again_by_a_late_window_update() {
    use crate::owned_link::{relay_follows, Operation};
    let mut relay = Relay::start();
    let ck = Keys::new();
    let mut pc = Pc::start(&mut relay, vec![(ck.public, DeviceAccess::Control)]);
    pc.wait_lines(1).await;
    let shared = |conv: &str| vec![SharedConv { conv: ConvId::parse(conv).unwrap(), jobs: vec![JobId::parse(STAMP).unwrap()], control: true }];
    let bindings = pc.bindings.clone();
    let app = pc.into_app();
    let bound = |conv: &str| bindings.is_bound(&ConvId::parse(conv).unwrap(), None);
    // 本体が始めていない共有は、窓が知らせてきても付けない
    app.share_for_test(shared(SHARE));
    assert!(!bound(SHARE), "本体が始めていない共有を付けた");
    app.owner_shared(SHARE);
    app.share_for_test(shared(SHARE));
    assert!(bound(SHARE));
    // 本体が共有を終えた（通信断・期限・UNIHUB からの終了は owner_stopped を直接呼ぶ。明示の停止は relay_follows）
    relay_follows(app, &Operation::Stop);
    assert!(!bindings.is_bound(&ConvId::parse(SHARE).unwrap(), None));
    // 窓が終わりを受け取る前の更新で、同じ共有を知らせてきても付け直さない
    app.share_for_test(shared(SHARE));
    assert!(!bindings.is_bound(&ConvId::parse(SHARE).unwrap(), None), "本体が終えた共有を付け直した");
    // 新しい共有（新しい番号）は、本体が始めたあとなら付く。前の共有をいっしょに知らせてきても、前のほうは付けない
    app.owner_shared("share-2");
    let mut both = shared(SHARE);
    both.extend(shared("share-2"));
    app.share_for_test(both);
    assert!(bound("share-2") && !bound(SHARE));
    // 共有を始める要求は断られうる（共有中・方針）。要求の時点では、続いている共有を外さない
    relay_follows(app, &Operation::Share { direct:false, tail: None, ask: false, scope: "share-9".into(), notify: false });
    assert!(bound("share-2"), "断られうる共有の開始の要求で、続いている共有を外した");
    app.share_for_test(shared("share-2"));
    assert!(bound("share-2"));
    app.owner_stopped();
    app.share_for_test(shared("share-2"));
    assert!(!bound("share-2"), "owner_stopped のあとに付け直した");
    // 窓が一度も紐付けを知らせないうちに本体が終えた共有も、あとから付けない
    app.owner_shared("share-3");
    app.owner_stopped();
    app.share_for_test(shared("share-3"));
    assert!(!bound("share-3"), "紐付ける前に本体が終えた共有を、あとから付けた");
    // 本体が新しい共有を始めたら、前の共有の紐付けはその場で外れる
    app.owner_shared("share-4");
    app.share_for_test(shared("share-4"));
    app.owner_shared("share-5");
    assert!(!bound("share-4"), "新しい共有が始まっても、前の共有の紐付けが残った");
    app.share_for_test(shared("share-5"));
    assert!(bound("share-5"));
    // サインアウトは本体の共有も終える。窓の遅れた知らせで付け直さない
    relay_follows(app, &Operation::Signout);
    assert!(!bound("share-5"));
    app.share_for_test(shared("share-5"));
    assert!(!bound("share-5"), "サインアウトで終えた共有を付け直した");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_the_device_finds_the_pc_and_share_from_the_dev_info() {
    // 本体と同じ書き方の開発用の情報（PC の番号・公開鍵・共有中の会話）だけで、端末役がつながる。共有の番号は毎回作る
    let mut relay = Relay::start();
    let ck = Keys::new();
    let pc = Pc::start(&mut relay, vec![(ck.public, DeviceAccess::Control)]);
    pc.wait_lines(1).await;
    let mut raw = [0u8; 16];
    getrandom::fill(&mut raw).unwrap();
    raw[6] = (raw[6] & 0x0f) | 0x40;
    raw[8] = (raw[8] & 0x3f) | 0x80;
    let h: String = raw.iter().map(|b| format!("{b:02x}")).collect();
    let share = format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32]);
    pc.bindings.set(&[SharedConv { conv: ConvId::parse(&share).unwrap(), jobs: vec![JobId::parse(STAMP).unwrap()], control: true }]);
    let dir = std::env::temp_dir().join(format!("ucrl-dev-{}", &h[..8]));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("relay-dev.json");
    write_dev_info(&path, &dev_info(&PcId::parse("pc-1").unwrap(), &pc.pc_pub, &pc.bindings)).unwrap();
    let info: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(info.get("private").is_none() && info.get("ticket").is_none());
    let pc_pub: [u8; 32] = URL_SAFE_NO_PAD.decode(info["pcPublic"].as_str().unwrap()).unwrap().try_into().unwrap();
    let conv = info["shares"][0].as_str().unwrap().to_string();
    assert_eq!(conv, share);
    let ticket = relay.device_ticket(info["pc"].as_str().unwrap(), &ck.id);
    let mut c = Device::connect_to(relay.port, &ticket, "c-1", &ck, &pc_pub, info["pc"].as_str().unwrap()).await.expect("情報だけでつながる");
    c.resume(&conv, None).await;
    assert!(pc.line().send(Ctl::Emit { conv: ConvId::parse(&conv).unwrap(), data: json!({"n":1}), full: json!({"n":1}) }));
    c.until(&conv, 1).await;
    // 窓は SHARE しか入れない（この試験は、つながることと、命令が窓へ届くことまで）
    let f = c.command(&cid(1), CommandKind::Stop, &conv, Some(STAMP), None).await;
    assert_eq!(state(&f).0, CommandState::Rejected);
    assert_eq!(pc.win.lock().unwrap().requests, 1);
}

/// 開発用の端末役（試し方の手順で使う。ふだんは動かさない）。値は環境変数から読む：
/// - `UC_DEV_DEVICE_KEY`：端末の鍵を置くファイル。無ければ作って、公開鍵と端末の番号を出して終わる（秘密鍵は出さない）
/// - `UC_DEV_INFO`：本体が書いた開発用の情報（`UNICREW_REMOTE_RELAY_DEV_INFO` と同じ道）
/// - `UC_DEV_PORT`：手元の中継の番号、`UC_DEV_TICKET`：中継が出した端末の札
/// - `UC_DEV_SECONDS`：出来事を待つ秒（既定 5）、`UC_DEV_STOP=1`：最後に受けた表示の印で停止を1回送る
/// - `UC_DEV_CONNECT_ONLY=1`：共有が無くてもつなぐだけ試し、つながったか（断られた理由）を出して終わる
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "開発用の端末役（手で動かす）"]
async fn dev_device() {
    // 通し試験をまとめて流したとき（変数が無い）は何もしない（試験ではない。件数を数える回では --skip dev_device で外す）
    let Ok(key_path) = std::env::var("UC_DEV_DEVICE_KEY") else {
        return unverified("dev_device は開発用の端末役で、試験ではない（件数を数える回では --skip dev_device で外す）");
    };
    let k = match std::fs::read_to_string(&key_path) {
        Ok(t) => {
            let v: Value = serde_json::from_str(&t).expect("鍵のファイルの形");
            let private = URL_SAFE_NO_PAD.decode(v["private"].as_str().unwrap()).unwrap();
            let public: [u8; 32] = URL_SAFE_NO_PAD.decode(v["public"].as_str().unwrap()).unwrap().try_into().unwrap();
            Keys { id: device_id_for(&public).unwrap(), private, public }
        }
        Err(_) => {
            let k = Keys::new();
            let v = json!({ "private": URL_SAFE_NO_PAD.encode(&k.private), "public": URL_SAFE_NO_PAD.encode(k.public) });
            std::fs::write(&key_path, v.to_string()).expect("鍵を書けない");
            println!("{}", json!({ "public": URL_SAFE_NO_PAD.encode(k.public), "device": k.id.as_str() }));
            return;
        }
    };
    let info: Value = serde_json::from_str(&std::fs::read_to_string(std::env::var("UC_DEV_INFO").expect("UC_DEV_INFO が要る")).unwrap()).unwrap();
    let port: u16 = std::env::var("UC_DEV_PORT").expect("UC_DEV_PORT が要る").parse().unwrap();
    let ticket = std::env::var("UC_DEV_TICKET").expect("UC_DEV_TICKET が要る");
    let pc_pub: [u8; 32] = URL_SAFE_NO_PAD.decode(info["pcPublic"].as_str().unwrap()).unwrap().try_into().unwrap();
    let pc = info["pc"].as_str().unwrap();
    if std::env::var("UC_DEV_CONNECT_ONLY").as_deref() == Ok("1") {
        // 共有が無くても、この端末が PC につながるか（登録を許されているか）だけを見る
        let why = match Device::connect_to(port, &ticket, "dev-1", &k, &pc_pub, pc).await {
            Ok(_) => None,
            Err(Refused::Relay(w)) => Some(w),
            Err(Refused::Closed) => Some("closed".to_string()),
        };
        println!("{}", json!({ "connected": why.is_none(), "why": why }));
        return;
    }
    let conv = info["shares"][0].as_str().expect("共有中の会話が無い（本体で共有を始める）").to_string();
    let mut d = Device::connect_to(port, &ticket, "dev-1", &k, &pc_pub, pc).await.expect("つながらない");
    d.resume(&conv, None).await;
    let secs: u64 = std::env::var("UC_DEV_SECONDS").ok().and_then(|s| s.parse().ok()).unwrap_or(5);
    let _ = timeout(Duration::from_secs(secs), async {
        loop {
            if d.next_frame().await.is_none() {
                break;
            }
        }
    })
    .await;
    let stamp = d.snapshots.iter().map(|s| &s.2).chain(d.events.iter().map(|e| &e.2)).filter_map(|v| v["stamp"].as_str()).last().map(str::to_string);
    println!("{}", json!({ "events": d.events.len(), "snapshots": d.snapshots.len(), "head": d.head(&conv), "stamp": stamp.is_some() }));
    if std::env::var("UC_DEV_STOP").as_deref() == Ok("1") {
        let stamp = stamp.expect("表示の印をまだ受けていない");
        // 試すたびに新しい命令の番号にする（同じ番号だと、PC 役の台帳が前回の結果を返し、新しい停止を窓へ渡さない）
        let fresh = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64 & 0xffff_ffff_ffff;
        let f = d.command(&cid(fresh), CommandKind::Stop, &conv, Some(&stamp), None).await;
        println!("{}", json!({ "stop": format!("{:?}", state(&f).0) }));
    }
}

// ───────────── 端末のページと同じ部品（node で動かす） ─────────────

/// 端末のページと同じ部品（lib/remote/device と、WebAssembly にした Noise）を node で動かす端末役
/// （scripts/remote-relay/device-page/cli.mjs）。`UC_DEVICE_OUT`＝build.mjs の出力先。無ければ確かめられない（`unverified`）。
struct JsDevice {
    child: Child,
    stdin: Option<ChildStdin>,
    out: BufReader<ChildStdout>,
}

const JS_TOKEN: &str = "e2e-synthetic";

impl JsDevice {
    fn out_dir() -> Option<String> {
        std::env::var("UC_DEVICE_OUT").ok().filter(|s| !s.is_empty())
    }

    fn cli(out: &str) -> Command {
        let mut c = Command::new("node");
        c.arg("scripts/remote-relay/device-page/cli.mjs").arg(out).current_dir(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(".."));
        c
    }

    /// 端末役に鍵を作らせ（無ければ）、公開鍵と端末の番号を受け取る。秘密鍵は端末役のファイルの中だけ
    fn keys(out: &str, key_file: &std::path::Path) -> ([u8; 32], DeviceId) {
        let o = Self::cli(out).arg("keys").arg(key_file).stderr(Stdio::inherit()).output().expect("node を起動できない");
        let v: Value = serde_json::from_slice(&o.stdout).expect("端末役の返事");
        let public: [u8; 32] = URL_SAFE_NO_PAD.decode(v["public"].as_str().unwrap()).unwrap().try_into().unwrap();
        let id = device_id_for(&public).unwrap();
        assert_eq!(v["device"], json!(id.as_str()), "端末の番号の作り方が、PC 側と端末側で同じ");
        (public, id)
    }

    fn run(out: &str, key_file: &std::path::Path, port: u16, pc_pub: &[u8; 32]) -> JsDevice {
        Self::run_mode(out, key_file, port, pc_pub, "run")
    }
    fn run_mode(out: &str, key_file: &std::path::Path, port: u16, pc_pub: &[u8; 32], mode: &str) -> JsDevice {
        let mut child = Self::cli(out)
            .arg(mode)
            .arg(key_file)
            .env("UC_RELAY_PORT", port.to_string())
            .env("UC_PC", "pc-1")
            .env("UC_PC_PUBLIC", URL_SAFE_NO_PAD.encode(pc_pub))
            .env("UC_CONV", SHARE)
            .env("UC_TOKEN", JS_TOKEN)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("node を起動できない");
        let stdin = child.stdin.take();
        let out = BufReader::new(child.stdout.take().unwrap());
        JsDevice { child, stdin, out }
    }

    /// 端末のページを本物のブラウザ（Edge・画面なし・使い捨ての入れ物）で開く。命令の形は端末役と同じ（1 行＝1 つ）
    fn browser(url: &str) -> JsDevice {
        let mut child = Command::new(std::env::var("UC_DEVICE_PYTHON").unwrap_or_else(|_| "python".into()))
            .arg("scripts/remote-relay/device-page/browser.py")
            .arg(url)
            .current_dir(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(".."))
            .env("PYTHONIOENCODING", "utf-8")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("python を起動できない");
        let stdin = child.stdin.take();
        let out = BufReader::new(child.stdout.take().unwrap());
        JsDevice { child, stdin, out }
    }

    /// 1 行頼んで、1 行の返事を待つ（端末役の側で 10 秒待って時間切れにする）
    fn ask(&mut self, line: &str) -> Value {
        tokio::task::block_in_place(|| {
            let stdin = self.stdin.as_mut().expect("端末役の入力の口");
            writeln!(stdin, "{line}").unwrap();
            stdin.flush().unwrap();
            let mut reply = String::new();
            self.out.read_line(&mut reply).unwrap();
            serde_json::from_str(&reply).unwrap_or_else(|_| panic!("端末役の返事が読めない（{line}）：{reply:?}"))
        })
    }

    /// その状態になるまで待ち、なったときの状態を返す
    fn wait(&mut self, what: &str, want: &str) -> Value {
        let v = self.ask(&format!("wait {what} {want}"));
        assert_eq!(v["ok"], true, "端末役が {what}={want} にならない：{v}");
        v
    }
}

impl Drop for JsDevice {
    fn drop(&mut self) {
        // 入力の口を閉じてから待つ（開いたままだと、端末役が終わらない）
        if let Some(mut stdin) = self.stdin.take() {
            let _ = writeln!(stdin, "quit");
        }
        let _ = self.child.wait();
    }
}

fn js_key_file(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("uc-e2e-jsdev-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir.join(format!("{name}.json"))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）、端末のページの組み立て（UC_DEVICE_OUT）が要る"]
async fn e2e_runner_desk_subscribes_and_delivers_just_once() {
    if remote_cannot("手元の中継でRUNnerとPCを接続") { return }
    let Some(out) = JsDevice::out_dir() else { return unverified("UC_DEVICE_OUTが無い") };
    let key = js_key_file("runner-desk");
    let (public, _) = JsDevice::keys(&out, &key);
    let mut relay = Relay::start_with(&[("UC_HUB_HTTP", "1"), ("UC_HUB_TOKEN", JS_TOKEN)]);
    let pc = Pc::start(&mut relay, vec![(public, DeviceAccess::Control)]);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &["desk_v1"], true)]);
    let mut d = JsDevice::run_mode(&out, &key, relay.port, &pc.pc_pub, "desk");
    d.wait("deskState", "push");
    d.wait("control", "yes");
    let cmd = "desk 829f614e-cd7f-4d8c-b1ec-6126d2c57192";
    let first = d.ask(cmd);
    assert_eq!(first["outcome"]["state"], "done", "{first}");
    assert_eq!(d.ask(cmd)["outcome"]["duplicate"], true);
    assert_eq!(pc.win.lock().unwrap().sends, ["作業を分担"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "手元の中継と端末ページの組立てが必要"]
async fn e2e_the_page_side_device_code_follows_resumes_and_commands() {
    if remote_cannot("偽の管理の HTTP の口（端末のページ側の道具が、札を取りに行く口）") {
        return;
    }
    let Some(out) = JsDevice::out_dir() else { return unverified("UC_DEVICE_OUT（端末のページの組み立て先）が無い") };
    let key = js_key_file("control");
    let (public, id) = JsDevice::keys(&out, &key);
    let mut relay = Relay::start_with(&[("UC_HUB_HTTP", "1"), ("UC_HUB_TOKEN", JS_TOKEN)]);
    let mut pc = Pc::start(&mut relay, vec![(public, DeviceAccess::Control)]);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    for n in 1..=3 {
        pc.emit_line(n);
    }
    pc.wait_emitted(3).await;

    // つながる：握手（Rust の snow ⇔ WebAssembly の snow）→ 能力の取り決め → まとめから
    let mut d = JsDevice::run(&out, &key, relay.port, &pc.pc_pub);
    let s = d.wait("head", "3");
    assert_eq!((s["phase"].as_str(), s["lines"].as_u64(), s["last"].as_str()), (Some("live"), Some(1), Some("行 3")), "{s}");
    assert_eq!(d.wait("control", "yes")["notice"], "none");
    // 差分（前の表示に行を 1 つ足す）を当てはめる
    pc.emit_delta(4);
    let s = d.wait("head", "4");
    assert_eq!((s["lines"].as_u64(), s["last"].as_str()), (Some(2), Some("行 4")), "{s}");
    for n in 5..=7 {
        pc.emit_line(n);
    }
    assert_eq!(d.wait("head", "7")["last"], "行 7");

    // 命令：止める → 送る（窓の代わりが、既存の決まりで受ける）
    let o = d.ask("cmd stop @stamp");
    assert_eq!(o["outcome"], json!({ "ok": true, "state": "done", "duplicate": false }), "{o}");
    let o = d.ask("cmd send @stamp 続きを お願い");
    assert_eq!(o["outcome"]["state"], "done", "{o}");
    {
        let w = pc.win.lock().unwrap();
        assert_eq!((w.stops, w.sends.clone()), (1, vec!["続きを お願い".to_string()]));
    }
    // 同じ仕事をもう一度止めても、実行は 1 回（PC が前の結果を「同じもの」として返す）。束ねていない印の命令は入らない
    let o = d.ask("cmd stop @stamp");
    assert_eq!(o["outcome"], json!({ "ok": true, "state": "done", "duplicate": true }), "{o}");
    let o = d.ask(&format!("cmd stop {STAMP2}"));
    assert_ne!(o["outcome"]["state"], "done", "{o}");
    assert_eq!(pc.win.lock().unwrap().stops, 1);

    // 線が切れているあいだの出来事は、つなぎ直したあとに続きから受ける（取りこぼし・重なりなし）
    assert_eq!(d.ask("drop")["ok"], true);
    for n in 8..=10 {
        pc.emit_line(n);
    }
    pc.wait_emitted(10).await;
    let s = d.wait("head", "10");
    assert_eq!((s["phase"].as_str(), s["last"].as_str(), s["opens"].as_u64()), (Some("live"), Some("行 10"), Some(2)), "{s}");
    let heads: Vec<u64> = s["heads"].as_array().unwrap().iter().map(|h| h.as_u64().unwrap()).collect();
    assert!(heads.windows(2).all(|w| w[0] < w[1]), "表示の番号が後戻り・重なりなく進む：{heads:?}");
    assert!(heads.ends_with(&[7, 8, 9, 10]), "切れていたあいだの 8〜10 を、続きから順に受ける：{heads:?}");

    // 本人の部屋からの取り消し：線が閉じ、自動ではつなぎ直さない
    relay.owner_revoke("pc-1", Some(&id));
    let s = d.wait("notice", "revoked");
    assert_eq!((s["phase"].as_str(), s["lines"].as_u64()), (Some("ended"), Some(0)), "取り消したあとは、それまでの会話も持たない：{s}");
    sleep(Duration::from_millis(1500)).await;
    assert_eq!(d.ask("status")["opens"], 2, "取り消しのあとは、つなぎ直さない");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）、端末のページの組み立て（UC_DEVICE_OUT）が要る"]
async fn e2e_the_page_side_device_code_returns_with_one_snapshot_after_missing_a_lot() {
    if remote_cannot("偽の管理の HTTP の口（端末のページ側の道具が、札を取りに行く口）") {
        return;
    }
    let Some(out) = JsDevice::out_dir() else { return unverified("UC_DEVICE_OUT（端末のページの組み立て先）が無い") };
    let key = js_key_file("snapshot");
    let (public, _) = JsDevice::keys(&out, &key);
    let mut relay = Relay::start_with(&[("UC_HUB_HTTP", "1"), ("UC_HUB_TOKEN", JS_TOKEN)]);
    let mut pc = Pc::start(&mut relay, vec![(public, DeviceAccess::Control)]);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    pc.emit_line(1);
    pc.wait_emitted(1).await;
    let mut d = JsDevice::run(&out, &key, relay.port, &pc.pc_pub);
    d.wait("head", "1");
    // 切れているあいだに、大きな表示が何度も変わり、最後に確認が出る
    assert_eq!(d.ask("drop")["ok"], true);
    for n in 2..=60 {
        pc.emit_view(n, json!({ "stamp": STAMP, "canSend": false, "running": true, "lines": [{ "name": "AI", "text": format!("行 {n}{}", "あ".repeat(2000)) }] }));
    }
    pc.emit_view(61, json!({ "stamp": STAMP, "canSend": true, "running": true, "question": { "id": "q-61", "text": "進めてよいですか", "canAnswer": true },
        "lines": [{ "name": "AI", "text": "行 61" }] }));
    pc.wait_emitted(61).await;
    let s = d.wait("head", "61");
    assert_eq!((s["last"].as_str(), s["question"].as_str(), s["notice"].as_str(), s["opens"].as_u64()), (Some("行 61"), Some("q-61"), Some("none"), Some(2)), "{s}");
    assert_eq!(s["heads"], json!([0, 1, 61]), "抜けた分を 1 件ずつ受けず、いちばん新しい表示で追いつく：{s}");
    // まとめの次の差分が、そのまま当てはまる（読み直しにならない）
    pc.emit_delta(62);
    let s = d.wait("head", "62");
    assert_eq!((s["lines"].as_u64(), s["last"].as_str(), s["heads"].clone()), (Some(2), Some("行 62"), json!([0, 1, 61, 62])), "{s}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）、端末のページの組み立て（UC_DEVICE_OUT）が要る"]
async fn e2e_the_page_side_device_code_waits_for_the_pc_and_respects_view_only() {
    if remote_cannot("偽の管理の HTTP の口（端末のページ側の道具が、札を取りに行く口）") {
        return;
    }
    let Some(out) = JsDevice::out_dir() else { return unverified("UC_DEVICE_OUT（端末のページの組み立て先）が無い") };
    let key = js_key_file("view");
    let (public, _) = JsDevice::keys(&out, &key);
    let other = js_key_file("stranger");
    let _ = JsDevice::keys(&out, &other);
    let mut relay = Relay::start_with(&[("UC_HUB_HTTP", "1"), ("UC_HUB_TOKEN", JS_TOKEN)]);
    relay.register_pc("pc-1");

    // PC が不在なら接続を待ち、PC が来たら自分でつながる
    let pc_keys = PcKeys::generate().unwrap();
    let pc_pub = *pc_keys.public();
    let mut d = JsDevice::run(&out, &key, relay.port, &pc_pub);
    let s = d.wait("notice", "pc_asleep");
    assert_eq!(s["phase"], "waiting", "{s}");
    let mut pc = Pc::start_keys(&mut relay, vec![(public, DeviceAccess::View)], pc_keys);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    pc.emit_line(1);
    let s = d.wait("head", "1");
    assert_eq!(s["phase"], "live", "{s}");

    // 見るだけで登録した端末：表示は出るが、命令は送らない（窓へも届かない）
    assert_eq!(d.wait("control", "no")["last"], "行 1");
    let o = d.ask("cmd stop @stamp");
    assert_eq!(o["outcome"], json!({ "ok": false, "why": "view_only" }), "{o}");
    assert_eq!(pc.win.lock().unwrap().requests, 0);

    // 共有が終わる：続きを頼んでも出ない → つなぎ直した端末は「共有されていません」
    pc.bind(&[]);
    assert_eq!(d.ask("drop")["ok"], true);
    let s = d.wait("notice", "share_off");
    assert_eq!((s["phase"].as_str(), s["lines"].as_u64()), (Some("live"), Some(0)), "{s}");

    // 許していない端末（鍵が別）：中継が断り、自動ではつなぎ直さない
    let mut x = JsDevice::run(&out, &other, relay.port, &pc_pub);
    let s = x.wait("notice", "revoked");
    assert_eq!((s["phase"].as_str(), s["opens"].as_u64()), (Some("ended"), Some(1)), "{s}");
}

/// 端末のページを、本物のブラウザで開いて確かめる（WebAssembly の読み込み・CSP・WebSocket・保存領域・ボタン）。
/// `UC_DEVICE_BROWSER=1` のときだけ動く（python の playwright と Microsoft Edge が要る）。`UC_DEVICE_SHOT`＝絵を置くフォルダ。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node・端末のページの組み立て（UC_DEVICE_OUT）・python の playwright と Edge（UC_DEVICE_BROWSER=1）が要る"]
async fn e2e_the_device_page_works_in_a_real_browser() {
    let Some(out) = JsDevice::out_dir() else { return unverified("UC_DEVICE_OUT（端末のページの組み立て先）が無い") };
    if std::env::var("UC_DEVICE_BROWSER").as_deref() != Ok("1") {
        return unverified("UC_DEVICE_BROWSER=1 が無い（本物のブラウザの試験を動かしていない）");
    }
    if remote_backend() {
        return unverified("開発用の端末ページは手元専用。外部の中継の回では --skip で外す");
    }
    let shot = std::env::var("UC_DEVICE_SHOT").ok().filter(|s| !s.is_empty());
    let mut relay = Relay::start_with(&[("UC_HUB_HTTP", "1"), ("UC_HUB_TOKEN", JS_TOKEN), ("UC_DEVICE_PAGE", &out)]);
    relay.register_pc("pc-1");
    let pc_keys = PcKeys::generate().unwrap();
    let url = format!("http://127.0.0.1:{}/device/#pc=pc-1&pcPublic={}&conv={SHARE}&token={JS_TOKEN}", relay.port, URL_SAFE_NO_PAD.encode(pc_keys.public()));
    let mut b = JsDevice::browser(&url);
    let snap = |b: &mut JsDevice, name: &str| {
        if let Some(dir) = &shot {
            assert_eq!(b.ask(&format!("shot {dir}/{name}.png"))["ok"], true);
        }
    };

    // ページが自分で鍵を作る（保存領域は空）。PC の接続を待っていることを画面で確かめる
    let k = b.ask("key");
    assert_eq!(k["ok"], true, "{k}");
    let public: [u8; 32] = URL_SAFE_NO_PAD.decode(k["public"].as_str().unwrap()).unwrap().try_into().unwrap();
    let id = device_id_for(&public).unwrap();
    assert_eq!(k["device"], json!(id.as_str()));
    let s = b.wait("notice", "pc_asleep");
    assert_eq!(s["errors"], json!([]), "ページの中でエラーが出ていない（部品の読み込み・CSP）：{s}");
    let t = b.ask("text status");
    assert_eq!((t["visible"].as_bool(), t["text"].as_str()), (Some(true), Some("PC がつながっていません。接続が戻ると自動で再開します。")), "{t}");
    snap(&mut b, "1-asleep");

    // PC がこの端末を操作つきで登録して線に来る：ページが自分でつながり、会話が出る
    let mut pc = Pc::start_keys(&mut relay, vec![(public, DeviceAccess::Control)], pc_keys);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP, PROMPT], true)]);
    pc.emit_line(1);
    b.wait("head", "1");
    pc.emit_delta(2);
    let s = b.wait("head", "2");
    assert_eq!((s["phase"].as_str(), s["lines"].as_str(), s["notice"].as_str()), (Some("live"), Some("2"), Some("")), "{s}");
    b.wait("control", "yes");
    let t = b.ask("text lines");
    assert_eq!(t["text"].as_str().map(|x| x.split_whitespace().collect::<Vec<_>>().join(" ")), Some("AI 行 1 AI 行 2".to_string()), "{t}");
    assert_eq!(b.ask("text status")["visible"], false);
    snap(&mut b, "2-live");

    // 止める → 文を送る（ボタンと入力欄から）
    assert_eq!(b.ask("click stop")["ok"], true);
    b.wait("last", "done");
    assert_eq!(pc.win.lock().unwrap().stops, 1);
    assert_eq!(b.ask("fill text 続きを お願いします")["ok"], true);
    assert_eq!(b.ask("click send")["ok"], true);
    for _ in 0..200 {
        if !pc.win.lock().unwrap().sends.is_empty() {
            break;
        }
        sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(pc.win.lock().unwrap().sends, vec!["続きを お願いします".to_string()]);

    // 確認が出る → 承認する
    pc.win.lock().unwrap().question = Some(PROMPT.into());
    pc.emit_view(3, json!({ "stamp": STAMP, "canSend": false, "running": true,
        "lines": [{ "name": "AI", "text": "行 3" }],
        "question": { "id": PROMPT, "text": "ファイルを書きかえます。よいですか？", "canAnswer": true } }));
    b.wait("head", "3");
    let t = b.ask("text question-text");
    assert_eq!((t["visible"].as_bool(), t["text"].as_str()), (Some(true), Some("ファイルを書きかえます。よいですか？")), "{t}");
    snap(&mut b, "3-question");
    assert_eq!(b.ask("click approve")["ok"], true);
    for _ in 0..200 {
        if !pc.win.lock().unwrap().answers.is_empty() {
            break;
        }
        sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(pc.win.lock().unwrap().answers, vec![true]);

    // 本人の部屋からの取り消し：知らせと「もう一度つなぐ」が出て、自動ではつなぎ直さない
    relay.owner_revoke("pc-1", Some(&id));
    let s = b.wait("notice", "revoked");
    assert_eq!((s["phase"].as_str(), s["lines"].as_str()), (Some("ended"), Some("0")), "取り消したあとは、それまでの会話も出さない：{s}");
    assert_eq!(b.ask("text retry")["visible"], true);
    assert_eq!(b.ask("text lines")["visible"], false);
    assert_eq!(b.ask("text form")["visible"], false, "取り消したあとは、操作の欄を出さない");
    snap(&mut b, "4-revoked");
    let s = b.ask("status");
    assert_eq!(s["errors"], json!([]), "{s}");
}

#[test]
fn e2e_remote_helpers_take_only_tls_destinations_in_their_range() {
    // 外の相手へ向ける道具の形だけを確かめる（node を使わない・どこにもつながない）
    let t = FakeTls::new();
    let pem = std::fs::read(&t.cert).unwrap();
    let ready = |host: &str, secure: bool, provider: &str| json!({ "ready": true, "backend": "remote", "host": host, "port": 9000, "secure": secure, "provider": provider });
    // 手元の偽の相手：表に入り、外したら引けない。手元の中継の番号（表に無い番号）は、TLS の行き先にならない
    let n = register_remote(&ready("localhost", true, "fake"), Some(&t));
    assert!(secure_of(n).is_some());
    assert!(secure_of(n.wrapping_add(20_000)).is_none());
    REMOTES.lock().unwrap().retain(|(p, _)| *p != n);
    assert!(secure_of(n).is_none());
    // 毒味：TLS でない・置く役が違う・範囲の外の名前・読めない証明書は、行き先にならない（つなぐ前に失敗する）
    let refused = |v: Value, provider: &'static str, allow: &'static [&'static str], pem: Vec<u8>| {
        std::panic::catch_unwind(move || remote_target(&v, provider, allow, &pem, true)).is_err()
    };
    assert!(!refused(ready("localhost", true, "fake"), "fake", &["localhost"], pem.clone()));
    assert!(!refused(ready("t-0000000000.z000000000000.workers.dev", true, "external"), "external", &["workers.dev"], pem.clone()));
    assert!(refused(ready("localhost", false, "fake"), "fake", &["localhost"], pem.clone()), "TLS でない相手を受けた");
    assert!(refused(ready("localhost", true, "external"), "fake", &["localhost"], pem.clone()), "置く役が違うのに受けた");
    assert!(refused(ready("evil.test", true, "fake"), "fake", &["localhost"], pem.clone()), "範囲の外の名前を受けた");
    assert!(refused(ready("localhost", true, "external"), "external", &["workers.dev"], pem.clone()), "外の相手の範囲に localhost を受けた");
    assert!(refused(ready("t-0000000000.workers.dev.evil.test", true, "external"), "external", &["workers.dev"], pem.clone()), "似た名前を受けた");
    assert!(refused(ready("evilworkers.dev", true, "external"), "external", &["workers.dev"], pem.clone()), "似た名前を受けた");
    assert!(refused(ready("localhost", true, "fake"), "fake", &["localhost"], b"-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n".to_vec()), "読めない証明書を受けた");
    assert!(refused(ready("localhost", true, "fake"), "fake", &["localhost"], Vec::new()), "証明書なしを受けた");
    // 合成の証明書と鍵は、止めたら残さない
    let dir = t.dir.clone();
    assert!(dir.join("cert.pem").exists() && dir.join("key.pem").exists());
    drop(t);
    assert!(!dir.exists(), "合成の証明書が残った");
}

// ───────────── 段2の本番の部品の手元版（費用0）：PC が自分で確かめる札・取り替え・組織の制限・端末の登録・鍵の取り替え ─────────────

/// 条件がそろうまで待つ（時間までにそろわなければ失敗）
fn wait_until(what: &str, f: impl Fn() -> bool) {
    let until = Instant::now() + WAIT;
    while !f() {
        assert!(Instant::now() < until, "{what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

impl Relay {
    fn device_ticket_ttl(&mut self, pc: &str, device: &DeviceId, ttl: u64) -> String {
        self.op(json!({"op":"deviceTicket","pc":pc,"device":device.as_str(),"ttl":ttl})).as_str().unwrap().to_string()
    }
    fn forged_ticket(&mut self, pc: &str, device: &DeviceId) -> String {
        self.op(json!({"op":"forgedTicket","pc":pc,"device":device.as_str()})).as_str().unwrap().to_string()
    }
    fn pc_ticket_ttl(&mut self, pc: &str, ttl: u64) -> String {
        self.op(json!({"op":"pcTicket","pc":pc,"ttl":ttl})).as_str().unwrap().to_string()
    }
    fn set_limits(&mut self, pc: &str, remote: bool, control: bool) -> Value {
        self.op(json!({"op":"setLimits","pc":pc,"remote":remote,"control":control}))
    }
    fn enroll(&mut self, pc: &str, public: &[u8; 32], access: &str) -> Value {
        self.op(json!({"op":"enroll","pc":pc,"public":URL_SAFE_NO_PAD.encode(public),"access":access}))
    }
}

impl Device {
    /// 同じ接続のまま札を取り替える。中継の返事（受けたか）を返す
    async fn swap(&mut self, ticket: &str) -> bool {
        self.try_swap(ticket).await.expect("札の取り替えの返事の前に線が閉じた")
    }

    /// 同じ接続のまま札を取り替える。返事の前に線が閉じていたら None（呼び手が、中継の記録にある閉じた理由を添えて誤りにする）
    async fn try_swap(&mut self, ticket: &str) -> Option<bool> {
        self.w.text(&json!({"t":"ticket","ticket":ticket}).to_string()).await.ok()?;
        loop {
            let m = ws_text(&mut self.rx, &mut self.w).await?;
            if m["t"] == json!("ticket") {
                return Some(m["ok"] == json!(true));
            }
            // 返事を待つあいだに届いた中身は、捨てずに開けて覚える（捨てると、暗号の番号がずれて、次の枠が開かなくなる）
            if m["t"] == json!("data") {
                if let Some(f) = self.open(&m) {
                    if !matches!(f, Frame::Event { .. } | Frame::Snapshot { .. }) {
                        self.other.push(f);
                    }
                }
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_the_pc_checks_device_tickets_itself_and_keeps_them_fresh_on_the_same_connection() {
    if remote_cannot("知らせを形のまま PC へ渡す操作（ownerRaw）") {
        return;
    }
    let mut relay = Relay::start();
    let (ak, bk) = (Keys::new(), Keys::new());
    let pc = Pc::start(&mut relay, vec![(ak.public, DeviceAccess::Control), (bk.public, DeviceAccess::Control)]);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    let refused = |pc: &Pc| pc.line().status.tickets_refused.load(Ordering::Acquire);

    // 中継を通らずに届いた open（中継が札を確かめなかった・作った形）：PC が署名で断る
    let forged = relay.forged_ticket("pc-1", &ak.id);
    relay.owner_raw("pc-1", json!({"t":"open","conn":"x-1","device":ak.id.as_str(),"ticket":forged}));
    relay.owner_raw("pc-1", json!({"t":"open","conn":"x-2","device":ak.id.as_str()}));
    // 別の端末の札で開こうとした
    let bt = relay.device_ticket("pc-1", &bk.id);
    relay.owner_raw("pc-1", json!({"t":"open","conn":"x-3","device":ak.id.as_str(),"ticket":bt}));
    wait_until("PC が札を断らない", || refused(&pc) >= 3);

    // 短い札でつなぎ、同じ接続のまま取り替える：前の札の期限を過ぎても命令が通る
    let at = relay.device_ticket_ttl("pc-1", &ak.id, 1500);
    let mut a = Device::connect(relay.port, &at, "a-1", &ak, &pc.pc_pub).await.unwrap();
    a.resume(SHARE, None).await;
    assert!(!a.swap(&relay.device_ticket("pc-1", &bk.id)).await, "別の端末の札で取り替えた");
    assert!(a.swap(&relay.device_ticket_ttl("pc-1", &ak.id, 60_000)).await);
    sleep(Duration::from_millis(1800)).await;
    let f = a.command(&cid(1), CommandKind::Send, SHARE, Some(STAMP), Some(json!({"text":"取り替えたあと"}))).await;
    assert_eq!(state(&f), (CommandState::Done, false));

    // 中継が受けた形で、PC が確かめられない札への取り替えが届いた：PC がその接続を閉じる
    let before = refused(&pc);
    let forged = relay.forged_ticket("pc-1", &ak.id);
    relay.owner_raw("pc-1", json!({"t":"ticket","conn":"a-1","ticket":forged}));
    assert!(a.closed().await, "確かめられない札に取り替えた接続が閉じない");
    wait_until("PC が取り替えの札を断らない", || refused(&pc) > before);

    // 取り替えなかった接続は、札の期限で閉じる。端末が何も送らずに見ているだけでも、PC が期限の時刻に閉じる
    // （中継は端末から届いた分か PC からの中身でしか期限を見ないので、ここで閉じるのは PC の線の処理の時計。r48 低）
    let bt = relay.device_ticket_ttl("pc-1", &bk.id, 1000);
    let mut b = Device::connect(relay.port, &bt, "b-1", &bk, &pc.pc_pub).await.unwrap();
    b.resume(SHARE, None).await;
    assert!(b.closed().await, "見ているだけの端末が、札の期限を過ぎても閉じない");
    assert_eq!(pc.win.lock().unwrap().sends, vec!["取り替えたあと".to_string()]);

    // PC の札も同じ線のまま取り替える。端末の札では取り替えられない
    let fresh = relay.pc_ticket("pc-1");
    assert!(pc.line().send(Ctl::PcTicket(Zeroizing::new(fresh))));
    let bad = relay.device_ticket("pc-1", &ak.id);
    assert!(pc.line().send(Ctl::PcTicket(Zeroizing::new(bad))));
    wait_until("中継が PC の札の取り替えを断らない", || pc.line().status.pc_ticket_refused.load(Ordering::Acquire) == 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_a_pc_that_does_not_trust_the_signing_key_opens_nothing_until_it_gets_the_new_list() {
    let mut relay = Relay::start();
    let ak = Keys::new();
    let pc = Pc::start(&mut relay, vec![(ak.public, DeviceAccess::Control)]);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    // 鍵の取り替え：次の鍵を一覧へ載せて promote したが、PC にはまだ新しい一覧を渡していない
    relay.op(json!({"op":"rotatePrepare"}));
    relay.op(json!({"op":"rotatePromote"}));
    let t = relay.device_ticket("pc-1", &ak.id);
    assert_eq!(Device::connect(relay.port, &t, "a-1", &ak, &pc.pc_pub).await.err(), Some(Refused::Closed), "知らない鍵の札で PC が開いた");
    wait_until("PC が知らない鍵の札を断らない", || pc.line().status.tickets_refused.load(Ordering::Acquire) >= 1);
    // 本体が新しい一覧を渡したら開く（約束：先に一覧を配ってから promote する。逆にすると、この間つながらない）
    assert!(pc.line().send(Ctl::Trust(Trust::from_jwks(&relay.jwks()))));
    sleep(Duration::from_millis(100)).await;
    let t = relay.device_ticket("pc-1", &ak.id);
    let mut a = Device::connect(relay.port, &t, "a-2", &ak, &pc.pc_pub).await.unwrap();
    a.resume(SHARE, None).await;
    let f = a.command(&cid(1), CommandKind::Send, SHARE, Some(STAMP), Some(json!({"text":"新しい鍵"}))).await;
    assert_eq!(state(&f), (CommandState::Done, false));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_the_feed_brings_the_new_trust_list_and_the_pc_ticket_over_http() {
    use crate::remote_relay::feed::{self, FeedBase, FeedConfig};
    if remote_cannot("偽の管理の HTTP の口（PC が、信頼の一覧と PC の札を取りに行く口）") {
        return;
    }
    let mut relay = Relay::start_with(&[("UC_HUB_HTTP", "1"), ("UC_HUB_TOKEN", "e2e-synthetic")]);
    let ak = Keys::new();
    let pc = Pc::start(&mut relay, vec![(ak.public, DeviceAccess::Control)]);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    // 鍵の取り替え：PC はまだ新しい一覧を持っていない
    relay.op(json!({"op":"rotatePrepare"}));
    relay.op(json!({"op":"rotatePromote"}));
    let t = relay.device_ticket("pc-1", &ak.id);
    assert_eq!(Device::connect(relay.port, &t, "a-1", &ak, &pc.pc_pub).await.err(), Some(Refused::Closed), "知らない鍵の札で PC が開いた");
    // 取りに行く口を動かす：人が何も渡さなくても、新しい一覧と PC の札が線へ届く
    let mut cfg = FeedConfig::new(FeedBase::Local(std::net::SocketAddrV4::new(std::net::Ipv4Addr::LOCALHOST, relay.port)), PcId::parse("pc-1").unwrap());
    cfg.token = Some(Zeroizing::new("e2e-synthetic".into()));
    cfg.every = Duration::from_millis(200);
    let task = tokio::spawn(feed::run(cfg, pc.line().sender()));
    wait_until("取ってきた PC の札に取り替わらない", || pc.line().status.pc_ticket_swapped.load(Ordering::Acquire) >= 1);
    let t = relay.device_ticket("pc-1", &ak.id);
    let mut a = Device::connect(relay.port, &t, "a-2", &ak, &pc.pc_pub).await.unwrap();
    a.resume(SHARE, None).await;
    let f = a.command(&cid(1), CommandKind::Send, SHARE, Some(STAMP), Some(json!({"text":"取ってきた鍵"}))).await;
    assert_eq!(state(&f), (CommandState::Done, false));
    assert_eq!(pc.line().status.pc_ticket_refused.load(Ordering::Acquire), 0);
    task.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_org_limits_and_enrollment_come_signed_from_the_owner_room() {
    if remote_cannot("知らせを形のまま PC へ渡す操作（ownerRaw）") {
        return;
    }
    let mut relay = Relay::start();
    let (ak, nk) = (Keys::new(), Keys::new());
    let pc = Pc::start(&mut relay, vec![(ak.public, DeviceAccess::Control)]);
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    let st = |pc: &Pc| (pc.line().status.org_remote_off.load(Ordering::Acquire), pc.line().status.org_control_off.load(Ordering::Acquire));
    let mut a = Device::connect(relay.port, &relay.device_ticket("pc-1", &ak.id), "a-1", &ak, &pc.pc_pub).await.unwrap();
    a.resume(SHARE, None).await;

    // 中継が作った「遠隔を止める」（署名なし）は当てはめない
    relay.owner_raw("pc-1", json!({"t":"limits","seq":9,"remote":false,"control":false}));
    wait_until("署名の無い制限を数えない", || pc.line().status.owner_refused.load(Ordering::Acquire) >= 1);
    assert_eq!(st(&pc), (false, false));

    // 操作を止める：命令は見るだけの扱いで断る
    assert_eq!(relay.set_limits("pc-1", true, false)["seq"], json!(1));
    wait_until("操作を止める制限が届かない", || st(&pc) == (false, true));
    match a.command(&cid(1), CommandKind::Send, SHARE, Some(STAMP), Some(json!({"text":"止めたあと"}))).await {
        Frame::Error { code, .. } => assert_eq!(code, ErrorCode::ReadOnly),
        f => panic!("操作を止めたのに通った: {f:?}"),
    }
    // 遠隔を止める：いまの接続は閉じ、新しい接続も開かない
    assert_eq!(relay.set_limits("pc-1", false, true)["seq"], json!(2));
    assert!(a.closed().await, "遠隔を止めたのに接続が残った");
    assert!(Device::connect(relay.port, &relay.device_ticket("pc-1", &ak.id), "a-2", &ak, &pc.pc_pub).await.is_err());
    // 戻す
    relay.set_limits("pc-1", true, true);
    wait_until("制限を戻せない", || st(&pc) == (false, false));

    // 端末の登録：本人の部屋で登録しても、PC の前で許すまでつながらない
    assert_eq!(relay.enroll("pc-1", &nk.public, "view")["ok"], json!(true));
    wait_until("登録が届かない", || pc.line().status.enrollments.load(Ordering::Acquire) == 1);
    let (tx, rx) = tokio::sync::oneshot::channel();
    assert!(pc.line().send(Ctl::Enrollments { reply: tx }));
    let view = rx.await.unwrap();
    assert_eq!(view.enrollments, vec![(nk.public, DeviceAccess::View)]);
    assert_eq!(view.limits, OrgLimits::default());
    assert!(Device::connect(relay.port, &relay.device_ticket("pc-1", &nk.id), "n-1", &nk, &pc.pc_pub).await.is_err(), "許す前につながった");
    let (tx, rx) = tokio::sync::oneshot::channel();
    assert!(pc.line().send(Ctl::Approve { public: nk.public, reply: tx }));
    assert!(rx.await.unwrap());
    sleep(Duration::from_millis(100)).await;
    let mut n = Device::connect(relay.port, &relay.device_ticket("pc-1", &nk.id), "n-2", &nk, &pc.pc_pub).await.unwrap();
    n.resume(SHARE, None).await;
    // 本人の部屋で決めた範囲（見るだけ）のまま
    match n.command(&cid(2), CommandKind::Send, SHARE, Some(STAMP), Some(json!({"text":"見るだけ"}))).await {
        Frame::Error { code, .. } => assert_eq!(code, ErrorCode::ReadOnly),
        f => panic!("見るだけの端末の命令が通った: {f:?}"),
    }
    // 待っていない端末は許せない
    let (tx, rx) = tokio::sync::oneshot::channel();
    assert!(pc.line().send(Ctl::Approve { public: Keys::new().public, reply: tx }));
    assert!(!rx.await.unwrap());
    assert!(pc.win.lock().unwrap().sends.is_empty());
}

/// 窓口の指示（2026-12-24）：PC の札は送り元（ファイル）から同じ線のまま取り替える（候補は PC が確かめてから渡し、中継が受けてから使う）。
/// 本人の部屋との前後関係（番号・組織の制限・許した端末）は起動し直しても残す（番号だけ残して制限が消える、を起こさない）。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_the_pc_refreshes_its_ticket_from_the_source_and_keeps_the_owner_order_across_restarts() {
    let mut relay = Relay::start();
    let (ak, nk) = (Keys::new(), Keys::new());
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    let dir = std::env::temp_dir().join(format!("uc-relay-e2e-{nanos}"));
    std::fs::create_dir_all(&dir).unwrap();
    let state = dir.join("owner.json");
    let source = dir.join("pc-ticket.json");
    let write_source = |t: &str| std::fs::write(&source, json!({ "ticket": t }).to_string()).unwrap();

    // 短い PC の札で名乗ったあと、送り元に新しい札が来る。線は切れずに取り替わる
    // （送り元に先に札があれば、名乗る前に読んでその札で名乗る。それは下の起動し直しで見る）
    let short = relay.pc_ticket_ttl("pc-1", 2_500);
    let (st, src) = (state.clone(), source.clone());
    let mut pc = Pc::start_with(&mut relay, vec![(ak.public, DeviceAccess::Control)], short, move |c| {
        c.state_path = Some(st);
        c.pc_ticket_file = Some(src);
        c.pc_ticket_poll = Duration::from_millis(200);
    });
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    write_source(&relay.pc_ticket_ttl("pc-1", 60_000));
    wait_until("送り元の札に取り替わらない", || pc.line().status.pc_ticket_swapped.load(Ordering::Acquire) >= 1);
    // 確かめられない候補（端末の札）は中継へ渡さない
    write_source(&relay.device_ticket("pc-1", &ak.id));
    wait_until("確かめられない候補を数えない", || pc.line().status.pc_ticket_refused.load(Ordering::Acquire) >= 1);
    sleep(Duration::from_millis(3_000)).await;
    // 最初の札の期限のあとも、同じ線のまま端末が入れる（中継の部屋の期限も新しい札のもの）
    let mut a = Device::connect(relay.port, &relay.device_ticket("pc-1", &ak.id), "a-1", &ak, &pc.pc_pub).await.unwrap();
    a.resume(SHARE, None).await;
    assert_eq!(pc.line().status.lines.load(Ordering::Acquire), 1, "取り替えずにつなぎ直した");

    // 組織の制限（操作を止める）と、登録→PC の前で許す
    assert_eq!(relay.set_limits("pc-1", true, false)["seq"], json!(1));
    assert_eq!(relay.enroll("pc-1", &nk.public, "view")["ok"], json!(true));
    wait_until("登録が届かない", || pc.line().status.enrollments.load(Ordering::Acquire) == 1);
    let (tx, rx) = tokio::sync::oneshot::channel();
    assert!(pc.line().send(Ctl::Approve { public: nk.public, reply: tx }));
    assert!(rx.await.unwrap());
    wait_until("状態が残らない", || {
        std::fs::read_to_string(&state).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).is_some_and(|v| v["owner_seq"] == json!(2) && v["devices"].as_array().is_some_and(|d| d.len() == 2) && v["limits"]["control"] == json!(false))
    });
    let saved = std::fs::read_to_string(&state).unwrap();
    assert!(!saved.contains("eyJ"), "状態のファイルに札を書いた");
    drop(a);

    // 起動し直す（PC の鍵は作り直し。登録した端末・制限・番号は残る）。
    // 起動のときに持っている札はもう切れている（1 ミリ秒）：名乗る前に送り元を読み、その札で名乗る
    pc.line.take().unwrap().stop();
    write_source(&relay.pc_ticket_ttl("pc-1", 60_000));
    let first = relay.pc_ticket_ttl("pc-1", 1);
    sleep(Duration::from_millis(20)).await;
    let (st, src) = (state.clone(), source.clone());
    let pc = Pc::start_with(&mut relay, vec![(ak.public, DeviceAccess::Control)], first, move |c| {
        c.state_path = Some(st);
        c.pc_ticket_file = Some(src);
    });
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    let s = &pc.line().status;
    assert!(s.state_restored.load(Ordering::Acquire), "前の状態を読まない");
    assert!(s.org_control_off.load(Ordering::Acquire), "起動し直すと組織の制限が消えた");
    // 名乗りの番号は残した 2（台帳はその先だけを渡す＝制限は台帳からは来ない。残したもので効く）
    assert_eq!(relay.owner_state("pc-1")["seen"], json!(2), "名乗りの番号が残らない");
    let mut n = Device::connect(relay.port, &relay.device_ticket("pc-1", &nk.id), "n-1", &nk, &pc.pc_pub).await.expect("許した端末が起動し直すと消えた");
    n.resume(SHARE, None).await;
    let mut a = Device::connect(relay.port, &relay.device_ticket("pc-1", &ak.id), "a-2", &ak, &pc.pc_pub).await.unwrap();
    a.resume(SHARE, None).await;
    match a.command(&cid(1), CommandKind::Send, SHARE, Some(STAMP), Some(json!({"text":"起動し直したあと"}))).await {
        Frame::Error { code, .. } => assert_eq!(code, ErrorCode::ReadOnly, "起動し直すと組織が止めた操作が通った"),
        f => panic!("起動し直すと組織が止めた操作が通った: {f:?}"),
    }
    assert!(pc.win.lock().unwrap().sends.is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

// ───────────── 長い通し（A11）：更新・つなぎ直し・失効を混ぜて続け、予定した出来事と、取りこぼし・重複を数える ─────────────
//
// 時間がたっただけでは合格にしない。周ごとに、予定した出来事（札の取り替え・つなぎ直し・期限切れ・取り消し・端末を足す・PC の線の切れ・
// 鍵の取り替え・組織の制限・登録を断る）を決めた数だけ起こして、起きた数と比べる。端末が受けた出来事は届いた順に数え、
// 欠け・重なり・後戻り・中身の違いを数える。命令は、窓へ入った文の並びを、送った並びと比べる（1 回ずつ・順のまま）。
// 端末は 3 台（無料の扱いの上限）：A＝操作できる・B＝見るだけ・3 台目＝札を取り替えない役と、取り消される役。
// 取り消したら、空いた台へ次の 3 台目を足す（4 台目は、PC が断る決まり）。
// 取り消しは 4 つの形を順に：本人の部屋から 1 台／PC の線の命令で 1 台／本人の部屋から全部／PC の側から全部。
// 本体がいま送るのは「PC の側から全部」と、登録を「許す・断る」。1 台だけの命令と、PC の線の命令で足す道は、線の処理は受けるが、
// 本体の画面からは送らない（試験の道）。全部の取り消しのあとは、3 台とも、本体と同じ道（本人の部屋で登録→PC の前で許す）で足し直す。
// - 短い回（既定）：5 周。札の期限を数秒にして、ふだんの通しの中で回す
// - 長い回（UC_SOAK_MINUTES=<分>）：線の設定を本体の既定（合図 5 秒・本人の部屋との線の切れ 20 秒・つなぎ直し 0.5〜30 秒）に戻し、
//   札の期限を 45〜90 秒にして、決めた時間のあいだ周を重ねる。何もしない時間（20 秒）も挟む
// 閉じた接続は、閉じたことだけでなく、中継の記録に残った「閉じた理由」も見る（取り消し・期限切れ・PC の線の切れ・端末が自分で切った）。
// 閉じるのを待つだけだと、短い札の期限切れで閉じたのを、取り消しで閉じたと読み違える（毒味で、中継が閉じ忘れる形を見逃した）。
// 結果は UC_SOAK_OUT（ファイルの道）へ JSON で残す。周ごとに書き直し、途中で失敗しても、そこまでの数と止まった場所が残る。
// UC_E2E_ROOT（中継の台本の写しの場所）を渡すと、作業中の木と切り離して回せる。

/// 偽の UNIHUB が、1 日に受ける端末の登録の数：短い回は既定（ledger.mjs の perDay＝20）のまま。長い回は、登録の流れを
/// 数時間のあいだ動かし続けられるように増やして渡す（UC_PER_DAY）。どちらも、終わりに残りを使い切って、次の登録が断られるのを見る
const PER_DAY: u64 = 20;
const PER_DAY_LONG: u64 = 400;
/// 長い回で中継へ渡す「札の最長の期限」（ms）と、使わなくなった鍵を一覧から外せるまでの時間（最長の期限＋時計のずれ 30 秒）
const SOAK_MAX_TTL_MS: u64 = 120_000;
const PRUNE_AFTER_MS: u64 = SOAK_MAX_TTL_MS + 30_000;
/// 閉じた跡が中継の記録に出るまで・周の終わりに接続の数が落ち着くまで、待つ長さ。札の期限より十分に短くする
/// （長く待つと、そのあいだに札の期限で接続が閉じて、数や跡が合ってしまう）。
/// 短い回は札の期限が 6 秒なので 2 秒。長い回は札の期限が 45 秒なので 5 秒（何時間も回すあいだに、同じ PC の
/// ほかの重い作業で中継の返事が遅れても、それを「閉じなかった」と数えないため。閉じた理由の確かめは、どちらの長さでも同じ）
const SETTLE_SHORT: Duration = Duration::from_secs(2);
const SETTLE_LONG: Duration = Duration::from_secs(5);
/// 切れた札でつなぎ直す前に足す余裕。札の期限は、中継と PC が、それぞれ自分の時計で見る。PC が閉じたすぐ後につなぐと、
/// 中継の時計が PC の時計より遅れていた回だけ、中継が札を通して、PC が断る（つながらないのは同じ。中継の記録に残る
/// 閉じた理由は expired）。長い通しで出た（少しの遅れで 1 回。OS の時計が合わせ直された直後に 4 周）。ここで確かめたいのは
/// 「中継が、切れた札を断る」ことなので、中継の時計も期限を過ぎてからつなぐ：札を受け取った時から数えて、札の長さと
/// この余裕がたったあと。待っても中継が断らなければ、これまでどおり問題に数える
const EXPIRED_MARGIN: Duration = Duration::from_millis(150);

fn ms_since(t: Instant) -> u64 {
    u64::try_from(t.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// いまの時刻（UNIX 時刻のミリ秒）。PC が札の期限を見るのと同じ、OS の時計
fn unix_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// 札に書いてある期限の時刻（UNIX 時刻のミリ秒）。読むだけで、署名は見ない
fn ticket_exp(ticket: &str) -> Option<u64> {
    let body = URL_SAFE_NO_PAD.decode(ticket.split('.').nth(1)?).ok()?;
    serde_json::from_slice::<Value>(&body).ok()?.get("exp")?.as_u64()
}

/// 予定した数と、起きた数
#[derive(Default, Clone, Copy)]
struct Tally {
    planned: u64,
    seen: u64,
}

/// 遅れ（ms）
#[derive(Default, Clone, Copy)]
struct Lat {
    n: u64,
    sum: u64,
    max: u64,
}

/// 端末1台が見た並び。届いた順に数える：出来事は「前の番号の次」だけが正しい。まとめは、そこまでの出来事を置き換える
#[derive(Default, Debug, PartialEq)]
struct Follow {
    last: u64,
    events: u64,
    snapshots: u64,
    /// まとめが置き換えた出来事の数（欠けではない）
    covered: u64,
    /// 欠けた番号の数・もう受けた番号がまた届いた数・前の番号へ戻ったまとめの数・中身が番号と合わない数
    missing: u64,
    duplicated: u64,
    backwards: u64,
    wrong_body: u64,
    /// 出来事・まとめ・待っていた返事の、どれでもない枠の数
    other: u64,
}

impl Follow {
    fn event(&mut self, seq: u64, body_ok: bool) {
        self.events += 1;
        if !body_ok {
            self.wrong_body += 1;
        }
        if seq == self.last + 1 {
            self.last = seq;
        } else if seq <= self.last {
            self.duplicated += 1;
        } else {
            self.missing += seq - self.last - 1;
            self.last = seq;
        }
    }

    fn snapshot(&mut self, seq: u64, body_ok: bool) {
        self.snapshots += 1;
        if !body_ok {
            self.wrong_body += 1;
        }
        if seq <= self.last {
            self.backwards += 1;
        } else {
            self.covered += seq - self.last - 1;
            self.last = seq;
        }
    }

    /// 端末が覚えた分（出来事・まとめ）を、届いた順に数えて、覚えを空にする
    fn absorb(&mut self, d: &mut Device) {
        let mut events = std::mem::take(&mut d.events).into_iter();
        let mut snapshots = std::mem::take(&mut d.snapshots).into_iter();
        for is_snapshot in std::mem::take(&mut d.order) {
            if is_snapshot {
                let (conv, seq, body) = snapshots.next().expect("届いた順の覚えと、まとめの数が合わない");
                self.snapshot(seq, conv == SHARE && body == json!({ "n": seq, "full": true }));
            } else {
                let (conv, seq, body) = events.next().expect("届いた順の覚えと、出来事の数が合わない");
                self.event(seq, conv == SHARE && body == json!({ "n": seq }));
            }
        }
        self.other += d.other.len() as u64;
        d.other.clear();
    }

    fn clean(&self) -> bool {
        self.missing == 0 && self.duplicated == 0 && self.backwards == 0 && self.wrong_body == 0
    }
}

/// 続けて見ている端末（A＝操作できる・B＝見るだけ）
struct Seat {
    name: &'static str,
    keys: Keys,
    dev: Option<Device>,
    f: Follow,
    /// 札の期限（ms）・いまの札を作った時刻・いまの接続を始めた時刻
    ttl: u64,
    ticket_at: Instant,
    since: Instant,
    /// つないだ数・いちばん長く続いた接続（ms）・札の期限より長く続いた接続の数
    connects: u64,
    longest_ms: u64,
    outlived: u64,
}

impl Seat {
    fn new(name: &'static str, keys: Keys, ttl: u64) -> Seat {
        Seat { name, keys, dev: None, f: Follow::default(), ttl, ticket_at: Instant::now(), since: Instant::now(), connects: 0, longest_ms: 0, outlived: 0 }
    }

    /// 新しい札でつなぎ、前に受けた番号の続きからを頼む
    async fn join(&mut self, relay: &mut Relay, pc_pub: &[u8; 32]) {
        let t0 = Instant::now();
        let ticket = relay.device_ticket_ttl("pc-1", &self.keys.id, self.ttl);
        self.connects += 1;
        let conn = self.conn();
        let mut d = match Device::connect(relay.port, &ticket, &conn, &self.keys, pc_pub).await {
            Ok(d) => d,
            Err(e) => panic!("{} がつながらない（{e:?}）", self.name),
        };
        d.resume(SHARE, (self.f.last > 0).then_some(self.f.last)).await;
        self.f.absorb(&mut d);
        self.ticket_at = t0;
        self.since = t0;
        self.dev = Some(d);
    }

    /// いまの（いちばん新しい）接続の番号
    fn conn(&self) -> String {
        format!("{}-{}", self.name, self.connects)
    }

    /// いまの接続が終わった（閉じられた・自分で切った）
    fn ended(&mut self) {
        let ms = ms_since(self.since);
        self.longest_ms = self.longest_ms.max(ms);
        if ms > self.ttl {
            self.outlived += 1;
        }
    }

    /// 番号 `head` まで受けるのを待つ。返り値＝待った時間（ms）
    async fn catch_up(&mut self, head: u64) -> u64 {
        let t0 = Instant::now();
        let name = self.name;
        let d = self.dev.as_mut().unwrap_or_else(|| panic!("{name} がつないでいない"));
        self.f.absorb(d);
        // 待つ長さは、残りの数に合わせる（PC は 1 本の接続へ 1 秒に 40 枠まで）
        let until = t0 + WAIT + Duration::from_millis(head.saturating_sub(self.f.last) * 40);
        while self.f.last < head {
            let last = self.f.last;
            assert!(Instant::now() < until, "{name}：出来事が届かない（{head} まで・いま {last}）");
            let Some(fr) = timeout(WAIT, d.next_frame()).await.ok().flatten() else {
                panic!("{name}：出来事の前に線が閉じた（{head} まで・いま {last}）");
            };
            if !matches!(fr, Frame::Event { .. } | Frame::Snapshot { .. }) {
                d.other.push(fr);
            }
            self.f.absorb(d);
        }
        ms_since(t0)
    }

    fn json(&self) -> Value {
        let f = &self.f;
        json!({
            "last": f.last, "events": f.events, "snapshots": f.snapshots, "covered_by_snapshot": f.covered,
            "missing": f.missing, "duplicated": f.duplicated, "backwards": f.backwards, "wrong_body": f.wrong_body, "other_frames": f.other,
            "connects": self.connects, "longest_connection_ms": self.longest_ms, "connections_longer_than_ticket": self.outlived, "ticket_ttl_ms": self.ttl,
        })
    }
}

struct SoakCfg {
    long: bool,
    /// 長い回：この時間を過ぎたら、その周で終わる。短い回：周の数
    run_for: Duration,
    cycles: u64,
    /// 札の期限（ms）：続けて見る端末（A・B）・PC・取り替えない端末
    a_ttl: u64,
    b_ttl: u64,
    pc_ttl: u64,
    s_ttl: u64,
    /// 何もしない時間
    idle: Duration,
    /// 鍵の取り替え：最初の時刻と、次までの間（長い回だけ時刻で決める）
    first_rotate: Duration,
    rotate_every: Duration,
    /// 1 日に受ける端末の登録の数（中継と同じ値）
    per_day: u64,
    /// 閉じた跡・接続の数が落ち着くのを待つ長さ
    settle: Duration,
}

/// その周でやること（どの周も：出来事・命令・札の取り替え・期限切れ・B が離れて戻る）
struct Steps {
    long_absence: bool,
    revoke: bool,
    pc_drop: bool,
    rotate: bool,
    idle: bool,
    limits: bool,
    decline: bool,
}

impl SoakCfg {
    fn from_env() -> SoakCfg {
        let minutes = std::env::var("UC_SOAK_MINUTES").ok().map(|v| match v.parse::<f64>() {
            Ok(m) if m.is_finite() && m > 0.0 => m,
            _ => panic!("UC_SOAK_MINUTES は 0 より大きい数（分）で渡す"),
        });
        match minutes {
            Some(m) => SoakCfg {
                long: true,
                run_for: Duration::from_secs_f64(m * 60.0),
                cycles: u64::MAX,
                // 札は期限の 3 分の 1 で取り替える。何もしない時間（20 秒）を挟んでも、期限までに次の取り替えが来る長さにする
                a_ttl: 45_000,
                b_ttl: 45_000,
                pc_ttl: 90_000,
                s_ttl: 4_000,
                // 中継の部屋（Workers の形）がメモリから降りる長さ（手元の実測で約 16 秒）より長くする
                idle: Duration::from_secs(20),
                first_rotate: Duration::from_secs(60),
                rotate_every: Duration::from_secs(300),
                per_day: PER_DAY_LONG,
                settle: SETTLE_LONG,
            },
            None => SoakCfg {
                long: false,
                run_for: Duration::MAX,
                cycles: 5,
                a_ttl: 6_000,
                b_ttl: 6_000,
                pc_ttl: 9_000,
                s_ttl: 1_200,
                idle: Duration::ZERO,
                first_rotate: Duration::MAX,
                rotate_every: Duration::MAX,
                per_day: PER_DAY,
                settle: SETTLE_SHORT,
            },
        }
    }

    fn steps(&self, i: u64) -> Steps {
        if self.long {
            // 登録を断るのは 8 周に 1 回（1 日の上限 20 件を、長い回の終わりごろまで持たせる）
            Steps { long_absence: i % 4 == 1, revoke: i % 8 == 2, pc_drop: i % 8 == 6, rotate: false, idle: i % 4 == 3, limits: i % 8 == 4, decline: i % 8 == 0 }
        } else {
            Steps { long_absence: i == 1, revoke: matches!(i, 2..=5), pc_drop: i == 3, rotate: i == 4, idle: false, limits: i == 3, decline: i == 3 }
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum RevokeKind {
    /// 本人の部屋から 1 台（本番では UNIHUB の側の、端末の取り消し）
    OwnerOne,
    /// PC の線の命令で 1 台（線の処理は受けるが、本体の画面からは、いまは送らない形）
    PcOne,
    /// 本人の部屋から全部（本番では UNIHUB の側の、全部の切断）
    OwnerAll,
    /// PC の側から全部（本体が、端末を取り消したときに送る形）
    PcAll,
}

impl RevokeKind {
    fn key(self) -> (&'static str, &'static str) {
        match self {
            RevokeKind::OwnerOne => ("revoke_owner_one", "取り消し（本人の部屋から 1 台）"),
            RevokeKind::PcOne => ("revoke_pc_one", "取り消し（PC の線の命令で 1 台）"),
            RevokeKind::OwnerAll => ("revoke_owner_all", "取り消し（本人の部屋から全部）"),
            RevokeKind::PcAll => ("revoke_pc_all", "取り消し（PC の側から全部）"),
        }
    }

    fn all(self) -> bool {
        matches!(self, RevokeKind::OwnerAll | RevokeKind::PcAll)
    }
}

/// 長い通しの記録
struct Soak {
    out: Option<std::path::PathBuf>,
    started: Instant,
    setup: Value,
    /// 始めた周・終えた周・いまの場所
    cycle: u64,
    done: u64,
    phase: &'static str,
    finished: bool,
    tallies: std::collections::BTreeMap<&'static str, Tally>,
    lats: std::collections::BTreeMap<&'static str, Lat>,
    /// 断られた理由ごとの数・閉じた接続の、中継の記録に残った理由ごとの数
    reasons: std::collections::BTreeMap<String, u64>,
    closes: std::collections::BTreeMap<String, u64>,
    /// 予定と違うことの行（記録に残すのは 200 行まで）と、その数（全部）
    problems: Vec<String>,
    total: u64,
    /// 端末・PC・中継の数（周の終わりと、止まったときに写す）
    state: Value,
}

impl Soak {
    fn new(cfg: &SoakCfg) -> Soak {
        let unix_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
        Soak {
            out: std::env::var_os("UC_SOAK_OUT").map(std::path::PathBuf::from),
            started: Instant::now(),
            setup: json!({
                "backend": backend_name(),
                "mode": if cfg.long { "long" } else { "short" },
                "run_for_ms": if cfg.long { json!(u64::try_from(cfg.run_for.as_millis()).unwrap_or(u64::MAX)) } else { Value::Null },
                "ticket_ttl_ms": { "device_a": cfg.a_ttl, "device_b": cfg.b_ttl, "pc": cfg.pc_ttl, "not_renewed": cfg.s_ttl },
                "idle_ms": u64::try_from(cfg.idle.as_millis()).unwrap_or(u64::MAX),
                "settle_ms": u64::try_from(cfg.settle.as_millis()).unwrap_or(u64::MAX),
                "enrollments_per_day": cfg.per_day,
                "started_unix_ms": unix_ms,
            }),
            cycle: 0,
            done: 0,
            phase: "始める前",
            finished: false,
            tallies: std::collections::BTreeMap::new(),
            lats: std::collections::BTreeMap::new(),
            reasons: std::collections::BTreeMap::new(),
            closes: std::collections::BTreeMap::new(),
            problems: vec![],
            total: 0,
            state: Value::Null,
        }
    }

    fn plan(&mut self, k: &'static str) {
        self.tallies.entry(k).or_default().planned += 1;
    }

    fn saw(&mut self, k: &'static str) {
        self.tallies.entry(k).or_default().seen += 1;
    }

    fn lat(&mut self, k: &'static str, ms: u64) {
        let l = self.lats.entry(k).or_default();
        l.n += 1;
        l.sum += ms;
        l.max = l.max.max(ms);
    }

    fn reason(&mut self, k: String) {
        *self.reasons.entry(k).or_default() += 1;
    }

    /// 予定と違うこと。その場では止めずに覚えて続け、終わりにまとめて失敗にする
    fn problem(&mut self, text: String) {
        // 始めてからの秒も残す（何時間も回すとき、同じ PC のほかの重い作業と重なった時刻かを、あとで照らせるように）
        let at = self.started.elapsed().as_secs();
        eprintln!("長い通し：周 {}（{}・{at} 秒）：{text}", self.cycle, self.phase);
        self.total += 1;
        if self.problems.len() < 200 {
            self.problems.push(format!("周 {}（{}・{at} 秒）：{text}", self.cycle, self.phase));
        }
    }

    fn check(&mut self, ok: bool, text: impl FnOnce() -> String) {
        if !ok {
            self.problem(text());
        }
    }

    fn json(&self) -> Value {
        let tallies: serde_json::Map<String, Value> = self.tallies.iter().map(|(k, t)| ((*k).to_string(), json!({ "planned": t.planned, "seen": t.seen }))).collect();
        let lats: serde_json::Map<String, Value> =
            self.lats.iter().map(|(k, l)| ((*k).to_string(), json!({ "n": l.n, "max_ms": l.max, "avg_ms": l.sum.checked_div(l.n).unwrap_or(0) }))).collect();
        json!({
            "what": "UNICREW 端末接続の長い通し（予定した出来事と、取りこぼし・重複の数）",
            "setup": self.setup,
            "finished": self.finished,
            "stopped_at": { "cycle": self.cycle, "phase": self.phase },
            "cycles_done": self.done,
            "elapsed_ms": ms_since(self.started),
            "planned_and_seen": tallies,
            "refusal_reasons": self.reasons,
            "close_reasons": self.closes,
            "latency_ms": lats,
            "state": self.state,
            "problems_total": self.total,
            "problems": self.problems,
        })
    }

    fn write(&self) {
        let Some(path) = &self.out else { return };
        match serde_json::to_string_pretty(&self.json()) {
            Ok(text) => {
                if let Err(e) = std::fs::write(path, text) {
                    eprintln!("長い通しの記録を書けない（{}）", e.kind());
                }
            }
            Err(e) => eprintln!("長い通しの記録を作れない（{e}）"),
        }
    }
}

/// 長い通しの道具一式（記録がいちばん先に片付くように、先頭に置く）
struct Run {
    soak: Soak,
    cfg: SoakCfg,
    a: Seat,
    b: Seat,
    /// 3 台目の端末（札を取り替えずに期限で閉じられる役と、取り消される役）の鍵。取り消すたびに、次の端末の鍵に替わる
    s_keys: Keys,
    /// 1 台の取り消しのあとに、次の 3 台目を足した数（足し方を、2 つの道で替えるのに使う）
    adds: u64,
    pc: Pc,
    relay: Relay,
    /// 流した出来事の数（＝いちばん新しい番号）
    head: u64,
    /// PC の線の数・失効の世代・本人の部屋の番号・PC の札を取り替えた数（どれも「こうなっているはず」の値）
    lines: u64,
    gen: u64,
    owner_seq: u64,
    swapped: u64,
    /// 本人の部屋での登録の数（1 日の上限まで）・取り消しの数・命令の番号・端末の接続の番号
    enrolls: u64,
    revokes: u64,
    cmd_n: u64,
    s_n: u64,
    v_n: u64,
    /// 窓へ入るはずの文（送った順）
    sends: Vec<String>,
    pc_ticket_at: Instant,
    /// PC の線：いまの線を始めた時刻・いちばん長く続いた線（ms）・PC の札の期限より長く続いた線の数
    line_since: Instant,
    line_longest_ms: u64,
    line_outlived: u64,
    /// 署名に使う鍵を切り替えた時刻・一覧に載っている鍵の数・外した鍵の数
    promotes: Vec<Instant>,
    keys_listed: u64,
    keys_pruned: u64,
    /// 何もしないあいだに、中継の部屋がメモリから降りて起き直した数（Workers の形だけ数えられる）
    room_wakes: u64,
    /// 周の終わりに、中継の部屋が持っていた線の数（Workers の形だけ）：いちばん新しい値と、いちばん多かった値
    room_lines: Option<u64>,
    room_lines_max: u64,
    room_sockets_max: u64,
    /// 0 のはずの数（PC が断った札の数など）の、前の周までの値。増えた周だけを問題に数える（毎周書くと、記録が同じ行で埋まる）
    zeros_seen: [u64; 5],
}

impl Drop for Run {
    fn drop(&mut self) {
        // 途中で失敗しても、そこまでの数と、止まった場所を残す
        self.note_state();
        self.soak.write();
        let s = &self.soak;
        eprintln!(
            "長い通し（{}・{}）：{} 周・{} 秒・出来事 {} 件・予定と違うこと {} 件{}",
            s.setup["backend"].as_str().unwrap_or("?"),
            s.setup["mode"].as_str().unwrap_or("?"),
            s.done,
            s.started.elapsed().as_secs(),
            self.head,
            s.total,
            if s.finished { "" } else { "・途中で止まった" }
        );
    }
}

/// 登録したばかりの端末でつなぐ（PC の一覧が中継へ届くまでは revoked で断られるので、少し待ってやり直す）
async fn connect_when_listed(port: u16, ticket: &str, conn: &str, k: &Keys, pc_pub: &[u8; 32]) -> (Device, String) {
    let until = Instant::now() + Duration::from_secs(5);
    let mut n = 0;
    loop {
        n += 1;
        let id = format!("{conn}-{n}");
        match Device::connect(port, ticket, &id, k, pc_pub).await {
            Ok(d) => return (d, id),
            Err(Refused::Relay(why)) if why == "revoked" && Instant::now() < until => sleep(Duration::from_millis(50)).await,
            Err(e) => panic!("登録した端末がつながらない（{e:?}）"),
        }
    }
}

impl Run {
    fn note_state(&mut self) {
        let s = &self.pc.line().status;
        let n = |a: &std::sync::atomic::AtomicU64| a.load(Ordering::Acquire);
        self.soak.state = json!({
            "events_emitted": self.head,
            "followers": { "a": self.a.json(), "b": self.b.json() },
            "pc": {
                "lines": n(&s.lines), "lines_expected": self.lines, "gen": n(&s.gen), "gen_expected": self.gen,
                "emitted": n(&s.emitted), "emit_failed": n(&s.emit_failed), "refused_by_relay": n(&s.refused),
                "tickets_refused": n(&s.tickets_refused), "owner_refused": n(&s.owner_refused), "pc_ticket_refused": n(&s.pc_ticket_refused),
                "pc_ticket_swapped": n(&s.pc_ticket_swapped), "pc_ticket_swapped_expected": self.swapped, "state_save_failed": n(&s.state_save_failed),
                "longest_line_ms": self.line_longest_ms.max(ms_since(self.line_since)), "lines_longer_than_ticket": self.line_outlived,
            },
            "owner_room": { "seq": self.owner_seq, "enrolls": self.enrolls },
            "keys": { "listed": self.keys_listed, "pruned": self.keys_pruned, "promotes": self.promotes.len() },
            "room_wakes": self.room_wakes,
            "room_lines": { "now": self.room_lines, "max": self.room_lines_max, "sockets_max": self.room_sockets_max },
            "commands_sent": self.sends.len(),
        });
    }

    fn emit(&mut self, n: u64) {
        for _ in 0..n {
            self.head += 1;
            self.pc.emit(self.head);
        }
    }

    /// つないでいる端末が、流した分を全部受けるまで待つ
    async fn settle(&mut self) {
        let head = self.head;
        self.pc.wait_emitted(head).await;
        if self.a.dev.is_some() {
            let ms = self.a.catch_up(head).await;
            self.soak.lat("a_catch_up", ms);
        }
        if self.b.dev.is_some() {
            let ms = self.b.catch_up(head).await;
            self.soak.lat("b_catch_up", ms);
        }
    }

    /// 札が期限の 3 分の 1 を過ぎていたら、同じ線・同じ接続のまま取り替える（つないでいる端末 A・B と、PC）
    async fn keep_fresh(&mut self) {
        if self.a.dev.is_some() && ms_since(self.a.ticket_at) >= self.a.ttl / 3 {
            self.swap_seat(false).await;
        }
        if self.b.dev.is_some() && ms_since(self.b.ticket_at) >= self.b.ttl / 3 {
            self.swap_seat(true).await;
        }
        if ms_since(self.pc_ticket_at) >= self.cfg.pc_ttl / 3 {
            self.swap_pc();
        }
    }

    /// 端末（b なら B、でなければ A）の札を、同じ接続のまま取り替える
    async fn swap_seat(&mut self, b: bool) {
        let was = std::mem::replace(&mut self.soak.phase, "端末の札の取り替え");
        let t0 = Instant::now();
        let seat = if b { &mut self.b } else { &mut self.a };
        let name = seat.name;
        // 前の札を持っていた長さ（新しい札を頼む前に測る。線が閉じていたとき、期限切れなのかを見分ける材料）
        let (conn, ttl, held) = (seat.conn(), seat.ttl, ms_since(seat.ticket_at));
        let ticket = self.relay.device_ticket_ttl("pc-1", &seat.keys.id, seat.ttl);
        let d = seat.dev.as_mut().unwrap_or_else(|| panic!("{name} がつないでいない"));
        self.soak.plan("device_ticket_swaps");
        match d.try_swap(&ticket).await {
            Some(true) => {
                self.soak.saw("device_ticket_swaps");
                seat.ticket_at = t0;
            }
            Some(false) => self.soak.problem(format!("中継が、端末（{name}）の札の取り替えを断った")),
            None => {
                // 返事の前に線が閉じていた：中継の記録にある閉じた理由を添えて止める（期限切れ＝この台本の進みが札の期限に間に合わなかった／
                // ほかの理由＝中継の側で何かが起きた、を見分ける）
                let since = Instant::now();
                let mut why = self.relay.close_of(&conn);
                while why.is_none() && since.elapsed() < self.cfg.settle {
                    std::thread::sleep(Duration::from_millis(50));
                    why = self.relay.close_of(&conn);
                }
                let why = why.as_deref().unwrap_or("跡なし");
                panic!("札の取り替えの返事の前に、端末（{name}）の線が閉じた（中継の記録の理由：{why}・前の札を出してから {held} ms・札の長さ {ttl} ms）");
            }
        }
        seat.f.absorb(d);
        self.soak.lat("device_ticket_swap", ms_since(t0));
        self.soak.phase = was;
    }

    fn swap_pc(&mut self) {
        let was = std::mem::replace(&mut self.soak.phase, "PC の札の取り替え");
        let t0 = Instant::now();
        let fresh = self.relay.pc_ticket_ttl("pc-1", self.cfg.pc_ttl);
        self.soak.plan("pc_ticket_swaps");
        let line = self.pc.line();
        let before = line.status.pc_ticket_swapped.load(Ordering::Acquire);
        assert!(line.send(Ctl::PcTicket(Zeroizing::new(fresh))));
        wait_until("中継が PC の札の取り替えを受けない", || line.status.pc_ticket_swapped.load(Ordering::Acquire) > before);
        self.swapped += 1;
        self.soak.saw("pc_ticket_swaps");
        self.pc_ticket_at = t0;
        self.soak.lat("pc_ticket_swap", ms_since(t0));
        self.soak.phase = was;
    }

    /// A が命令（送る）を 1 つ通し、同じ番号で送り直す（実行は 1 回だけ）。返り値＝その命令の番号
    async fn command(&mut self, text: String) -> CommandId {
        let was = std::mem::replace(&mut self.soak.phase, "命令");
        self.cmd_n += 1;
        let id = cid(0x5000_0000 + self.cmd_n);
        let t0 = Instant::now();
        let d = self.a.dev.as_mut().expect("a がつないでいない");
        self.soak.plan("commands");
        let f = d.command(&id, CommandKind::Send, SHARE, Some(STAMP), Some(json!({ "text": text }))).await;
        self.soak.lat("command", ms_since(t0));
        if matches!(f, Frame::Result { state: CommandState::Done, duplicate: false, .. }) {
            self.soak.saw("commands");
        } else {
            self.soak.problem(format!("命令が通らない：{f:?}"));
        }
        self.soak.plan("command_resends");
        let f = d.command(&id, CommandKind::Send, SHARE, Some(STAMP), Some(json!({ "text": text }))).await;
        if matches!(f, Frame::Result { state: CommandState::Done, duplicate: true, .. }) {
            self.soak.saw("command_resends");
        } else {
            self.soak.problem(format!("送り直しの返事が違う：{f:?}"));
        }
        self.a.f.absorb(d);
        self.sends.push(text);
        self.soak.phase = was;
        id
    }

    /// つなぎ直したあとに、前の命令を同じ番号で送り直す（実行は 1 回だけ）
    async fn resend(&mut self, id: &CommandId, text: &str) {
        let d = self.a.dev.as_mut().expect("a がつないでいない");
        self.soak.plan("resends_after_reconnect");
        let f = d.command(id, CommandKind::Send, SHARE, Some(STAMP), Some(json!({ "text": text }))).await;
        if matches!(f, Frame::Result { state: CommandState::Done, duplicate: true, .. }) {
            self.soak.saw("resends_after_reconnect");
        } else {
            self.soak.problem(format!("つなぎ直したあとの送り直しの返事が違う：{f:?}"));
        }
        self.a.f.absorb(d);
    }

    /// 見るだけの端末（B）の命令は、窓へ渡さずに断る
    async fn read_only(&mut self) {
        self.soak.phase = "見るだけの端末の命令";
        self.cmd_n += 1;
        let id = cid(0x5000_0000 + self.cmd_n);
        let before = self.pc.win.lock().unwrap().requests;
        let d = self.b.dev.as_mut().expect("b がつないでいない");
        self.soak.plan("read_only_refusals");
        let f = d.command(&id, CommandKind::Send, SHARE, Some(STAMP), Some(json!({ "text": "見るだけ" }))).await;
        self.b.f.absorb(d);
        let after = self.pc.win.lock().unwrap().requests;
        if matches!(f, Frame::Error { code: ErrorCode::ReadOnly, .. }) && after == before {
            self.soak.saw("read_only_refusals");
        } else {
            self.soak.problem(format!("見るだけの端末の命令の扱いが違う：{f:?}（窓へ渡した数 {before}→{after}）"));
        }
    }

    /// 札を取り替えない端末：期限の時刻に PC が閉じ、切れた札ではつなぎ直せない
    async fn expiry(&mut self) {
        self.soak.phase = "札の期限切れ";
        self.soak.plan("ticket_expiries");
        let before = self.soak.total;
        let ttl = self.cfg.s_ttl;
        let (issued, asked) = (Instant::now(), unix_ms());
        let ticket = self.relay.device_ticket_ttl("pc-1", &self.s_keys.id, ttl);
        let (got, had) = (ms_since(issued), unix_ms());
        // 札の期限は、中継が自分の時計で決めた時刻。早い・遅いは、この時刻と、閉じた時の PC の時計で比べる（PC は自分の時計で
        // 期限を見る）。札を出してからの長さで比べると、OS の時計が合わせ直された回だけ、正しく閉じた接続を問題に数える
        // （長い通しで出た）。頼んだ長さの札が出ているかは、時計を止めた単体の試験（relay.test.mjs）が見る
        let Some(exp) = ticket_exp(&ticket) else {
            self.soak.problem("札から、期限の時刻を読めない".into());
            return;
        };
        // 中継の時計と PC の時計の差：札を頼んでから受け取るまでの間に、中継の「いま」（期限 − 札の長さ）が入っていれば 0
        let relay_now = exp.saturating_sub(ttl);
        self.soak.lat("clock_gap", if relay_now < asked { asked - relay_now } else { relay_now.saturating_sub(had) });
        self.s_n += 1;
        let conn = format!("s-{}", self.s_n);
        let mut s = match Device::connect(self.relay.port, &ticket, &conn, &self.s_keys, &self.pc.pc_pub).await {
            Ok(d) => d,
            Err(e) => {
                self.soak.problem(format!("期限の短い札でつながらない（{e:?}）"));
                return;
            }
        };
        s.resume(SHARE, (self.head > 0).then_some(self.head)).await;
        // 見ているあいだも出来事は流れる
        self.emit(10);
        let closed = s.closed().await;
        let at = unix_ms();
        self.soak.check(closed, || "期限を過ぎても、取り替えなかった接続が閉じない".into());
        self.soak.check(at + 300 >= exp, || format!("期限の時刻より {} ms 早く閉じた", exp.saturating_sub(at)));
        let late = at.saturating_sub(exp);
        self.soak.lat("expiry_late", late);
        self.soak.check(late <= 3_000, || format!("期限から {late} ms 遅れて閉じた"));
        if closed {
            self.closed_as(&conn, "expired", "札を取り替えなかった接続").await;
        }
        // 中継の時計が期限を過ぎるのは、遅くても、札を受け取った時から数えて札の長さがたった時
        let rest = (got + ttl).saturating_sub(ms_since(issued));
        sleep(Duration::from_millis(rest) + EXPIRED_MARGIN).await;
        let again = format!("{conn}x");
        match Device::connect(self.relay.port, &ticket, &again, &self.s_keys, &self.pc.pc_pub).await.err() {
            Some(Refused::Relay(why)) => {
                self.soak.check(why == "expired", || format!("切れた札を断る理由が違う：{why}"));
                self.soak.reason(format!("切れた札：{why}"));
            }
            Some(Refused::Closed) => {
                // 中継が札を通して、そのあとで線が閉じた（PC が断った、など）。中継の記録にある閉じた理由を添える
                let why = self.relay.close_of(&again);
                let why = why.as_deref().unwrap_or("跡なし");
                self.soak.problem(format!("切れた札を、中継が断らなかった（線は閉じた。中継の記録の理由：{why}）"));
            }
            None => self.soak.problem("切れた札でつながった".into()),
        }
        if self.soak.total == before {
            self.soak.saw("ticket_expiries");
        }
    }

    /// B が自分で離れて、あとから戻る。長く離れた（直近の 200 件より前）ときは、まとめ 1 つと、その続きで追いつく
    async fn b_away(&mut self, long: bool) {
        let phase = if long { "長く離れて戻る" } else { "離れて戻る" };
        self.soak.phase = phase;
        if let Some(d) = self.b.dev.take() {
            let conn = self.b.conn();
            self.b.ended();
            d.hang_up().await;
            self.closed_as(&conn, "ok", "b が自分で切った接続").await;
        }
        if long {
            // A は見続けている（PC は 1 本の接続へ 1 秒に 40 枠まで）ので、分けて流し、あいだに札を見る
            for _ in 0..5 {
                self.emit(46);
                let head = self.head;
                self.pc.wait_emitted(head).await;
                let ms = self.a.catch_up(head).await;
                self.soak.lat("a_catch_up", ms);
                self.keep_fresh().await;
            }
        } else {
            self.emit(15);
        }
        let t0 = Instant::now();
        let before = self.b.f.snapshots;
        self.soak.plan("b_returns");
        if long {
            self.soak.plan("long_absence_snapshots");
        }
        self.b.join(&mut self.relay, &self.pc.pc_pub).await;
        let head = self.head;
        self.pc.wait_emitted(head).await;
        self.b.catch_up(head).await;
        self.soak.lat("b_return", ms_since(t0));
        self.soak.saw("b_returns");
        match (long, self.b.f.snapshots - before) {
            (true, 1) => self.soak.saw("long_absence_snapshots"),
            (true, n) => self.soak.problem(format!("長く離れたあとのまとめが {n} 個（1 個のはず）")),
            (false, 0) => {}
            (false, n) => self.soak.problem(format!("少し離れただけなのに、まとめが {n} 個届いた")),
        }
    }

    /// 中継の記録で、その接続が閉じた理由を確かめる。閉じるのを待つだけでは、期限切れで閉じたのと見分けられない。
    /// 跡が無いのは、中継がその接続を覚えたままということ
    async fn closed_as(&mut self, conn: &str, reason: &str, what: &str) {
        let t0 = Instant::now();
        let mut got = self.relay.close_of(conn);
        while got.is_none() && t0.elapsed() < self.cfg.settle {
            sleep(Duration::from_millis(50)).await;
            got = self.relay.close_of(conn);
        }
        self.soak.lat("close_noted", ms_since(t0));
        match got {
            Some(why) => {
                self.soak.check(why == reason, || format!("{what}：中継が閉じた理由が {why}（{reason} のはず）"));
                *self.soak.closes.entry(format!("{what}：{why}")).or_default() += 1;
            }
            None => self.soak.problem(format!("{what}：中継の記録に、閉じた跡が無い（中継が接続を覚えたまま）")),
        }
    }

    /// 中継が閉じた A と B の線を見届ける。閉じた理由（中継の記録）も、決まりどおりか見る。`what`＝どの接続か（記録と、違ったときの文に使う）
    async fn drop_followers(&mut self, what: &'static str, reason: &'static str) {
        let mut gone = vec![];
        for seat in [&mut self.a, &mut self.b] {
            if let Some(mut d) = seat.dev.take() {
                let ok = d.closed().await;
                seat.ended();
                if ok {
                    gone.push((seat.name, seat.conn()));
                } else {
                    self.soak.problem(format!("{}・{what}が、閉じずに残った", seat.name));
                }
            }
        }
        for (name, conn) in gone {
            self.closed_as(&conn, reason, &format!("{name}・{what}")).await;
        }
    }

    /// 閉じられた A と B が、新しい札でつなぎ直して、続きからを頼む
    async fn rejoin(&mut self) {
        let t0 = Instant::now();
        self.soak.plan("forced_reconnects");
        self.a.join(&mut self.relay, &self.pc.pc_pub).await;
        self.soak.saw("forced_reconnects");
        self.soak.plan("forced_reconnects");
        self.b.join(&mut self.relay, &self.pc.pc_pub).await;
        self.soak.saw("forced_reconnects");
        self.soak.lat("rejoin_both", ms_since(t0));
    }

    /// 取り消し（4 つの形を順に）。1 台の取り消しは、3 台目の端末を取り消して、空いた台へ次の端末を足す。
    /// 全部の取り消しは、3 台とも外れるので、3 台とも足し直す（A と B は同じ鍵のまま、続きから受ける）
    async fn revoke(&mut self) {
        let kind = match self.revokes % 4 {
            0 => RevokeKind::OwnerOne,
            1 => RevokeKind::PcOne,
            2 => RevokeKind::OwnerAll,
            _ => RevokeKind::PcAll,
        };
        self.revokes += 1;
        let (key, phase) = kind.key();
        self.soak.phase = phase;
        self.soak.plan(key);
        let before = self.soak.total;
        self.v_n += 1;
        let v = self.s_keys.clone();
        // 取り消される端末（3 台目）は、ふつうの札でつないで、見ている
        let ticket = self.relay.device_ticket("pc-1", &v.id);
        let vconn = format!("v-{}", self.v_n);
        let mut victim = match Device::connect(self.relay.port, &ticket, &vconn, &v, &self.pc.pc_pub).await {
            Ok(d) => d,
            Err(e) => panic!("取り消す前の端末がつながらない（{e:?}）"),
        };
        victim.resume(SHARE, (self.head > 0).then_some(self.head)).await;

        let t0 = Instant::now();
        let target = (!kind.all()).then(|| v.id.clone());
        if matches!(kind, RevokeKind::PcOne | RevokeKind::PcAll) {
            assert!(self.pc.line().send(Ctl::Revoke { device: target }));
        } else {
            let r = self.relay.owner_revoke("pc-1", target.as_ref());
            self.owner_seq += 1;
            let want = self.owner_seq;
            self.soak.check(r["seq"] == json!(want), || format!("取り消しの番号が違う：{r}（{want} のはず）"));
        }
        let closed = victim.closed().await;
        self.soak.check(closed, || "取り消した端末の線が閉じない".into());
        self.soak.lat("revoke_to_closed", ms_since(t0));
        if closed {
            self.closed_as(&vconn, "revoked", "取り消した端末の接続").await;
        }
        // 失効の世代が上がると、中継は古い世代の札の接続も閉じる（残る端末は、新しい札でつなぎ直す）
        self.gen += 1;
        let want = self.gen;
        {
            let line = self.pc.line();
            wait_until("失効の世代が上がらない", || line.status.gen.load(Ordering::Acquire) >= want);
        }
        // 1台だけの取り消しなら、残る端末の許可は消えていない（取り消しとは別の理由で閉じる）
        self.drop_followers("取り消しで世代が上がったあとの、古い札の接続", if kind.all() { "revoked" } else { "old_gen" }).await;
        self.soak.lat("revoke_to_all_closed", ms_since(t0));
        // 取り消した端末は、前の札でも、取り直した札でも入れない
        let fresh = self.relay.device_ticket("pc-1", &v.id);
        for (what, t, reason, tag) in [("取り消した端末・前の札", &ticket, "old_gen", "o"), ("取り消した端末・取り直した札", &fresh, "revoked", "f")] {
            let got = Device::connect(self.relay.port, t, &format!("v-{}-{tag}", self.v_n), &v, &self.pc.pc_pub).await.err();
            self.refused(got, reason, what);
        }
        if kind.all() {
            // 全部の取り消し：A と B も、取り直した札では入れない
            let (ak, bk, sk) = (self.a.keys.clone(), self.b.keys.clone(), Keys::new());
            for k in [&ak, &bk] {
                self.v_n += 1;
                let t = self.relay.device_ticket("pc-1", &k.id);
                let got = Device::connect(self.relay.port, &t, &format!("x-{}", self.v_n), k, &self.pc.pc_pub).await.err();
                self.refused(got, "revoked", "全部の取り消しのあとの端末・取り直した札");
            }
            // 3 台とも足し直す（本体と同じ道：本人の部屋で登録して、PC の前で許す）。A と B は同じ鍵のまま
            self.add_device(&ak, DeviceAccess::Control, true).await;
            self.add_device(&bk, DeviceAccess::View, true).await;
            self.add_device(&sk, DeviceAccess::View, true).await;
            self.s_keys = sk;
        }
        // 閉じているあいだの出来事は、つなぎ直して続きから受ける
        self.emit(10);
        self.rejoin().await;
        self.settle().await;
        if !kind.all() {
            // 空いた台へ、次の 3 台目を足す（A と B はつないだまま。足しても、ほかの端末の線は閉じない）。足し方は 2 つを替える
            let sk = Keys::new();
            let enroll = self.adds % 2 == 0;
            self.adds += 1;
            self.add_device(&sk, DeviceAccess::View, enroll).await;
            self.s_keys = sk;
            self.emit(5);
            self.settle().await;
        }
        // 取り消しのあとも、A の命令は通る（全部の取り消しのあとは、足し直した A で）
        let n = self.revokes;
        let _ = self.command(format!("取り消しのあと {n}")).await;
        // 世代は 1 つだけ上がった（同じ取り消しを二重に当てはめていない。端末を足しても上がらない）
        sleep(Duration::from_millis(200)).await;
        let now = self.pc.line().status.gen.load(Ordering::Acquire);
        self.soak.check(now == want, || format!("失効の世代が {now}（{want} のはず）"));
        if self.soak.total == before {
            self.soak.saw(key);
        }
    }

    /// 断られるはずの接続の結果を数える（理由が決まりどおりか）
    fn refused(&mut self, got: Option<Refused>, reason: &str, what: &str) {
        match got {
            Some(Refused::Relay(why)) => {
                self.soak.check(why == reason, || format!("{what}を断る理由が違う：{why}（{reason} のはず）"));
                self.soak.reason(format!("{what}：{why}"));
            }
            Some(Refused::Closed) => self.soak.problem(format!("{what}の線が、理由なしで閉じた")),
            None => self.soak.problem(format!("{what}がつながった")),
        }
    }

    /// 端末を 1 台足す。enroll＝本人の部屋で登録して、PC の前で許す（本体と同じ道。1 日の上限に届いていたら、もう一方の道にする）。
    /// でなければ、PC の線の命令で足す（本体の画面からは、いまは送らない形）。足した端末は、札があればつながる
    async fn add_device(&mut self, k: &Keys, access: DeviceAccess, enroll: bool) {
        let was = self.soak.phase;
        let enroll = enroll && self.enrolls < self.cfg.per_day;
        let key = if enroll { "enroll_approvals" } else { "pc_side_registrations" };
        self.soak.phase = if enroll { "端末を足す（本人の部屋で登録して、PC の前で許す）" } else { "端末を足す（PC の線の命令で）" };
        self.soak.plan(key);
        let before = self.soak.total;
        self.v_n += 1;
        if enroll {
            let r = self.relay.enroll("pc-1", &k.public, if access == DeviceAccess::Control { "control" } else { "view" });
            self.owner_seq += 1;
            self.enrolls += 1;
            let want = self.owner_seq;
            self.soak.check(r["ok"] == json!(true) && r["seq"] == json!(want), || format!("登録の返事が違う：{r}（番号は {want} のはず）"));
            {
                let line = self.pc.line();
                wait_until("登録が PC へ届かない", || line.status.enrollments.load(Ordering::Acquire) == 1);
            }
            // PC の前で許すまでは、札があっても入れない
            let early = self.relay.device_ticket("pc-1", &k.id);
            let got = Device::connect(self.relay.port, &early, &format!("n-{}-e", self.v_n), k, &self.pc.pc_pub).await.err();
            self.refused(got, "revoked", "許す前の端末");
            let (tx, rx) = tokio::sync::oneshot::channel();
            assert!(self.pc.line().send(Ctl::Approve { public: k.public, reply: tx }));
            let ok = rx.await.unwrap_or(false);
            self.soak.check(ok, || "待っている端末を、PC の前で許せない".into());
        } else {
            assert!(self.pc.line().send(Ctl::Register { public: k.public, access }));
        }
        // PC の一覧が中継へ届くまで、少し待ってつなぐ（5 秒たってもつながらなければ、足せていない）
        let ticket = self.relay.device_ticket("pc-1", &k.id);
        let (d, conn) = connect_when_listed(self.relay.port, &ticket, &format!("n-{}", self.v_n), k, &self.pc.pc_pub).await;
        d.hang_up().await;
        self.closed_as(&conn, "ok", "足した端末が自分で切った接続").await;
        if self.soak.total == before {
            self.soak.saw(key);
        }
        self.soak.phase = was;
    }

    /// PC の線が続いた時間を数える
    fn line_ended(&mut self) {
        let ms = ms_since(self.line_since);
        self.line_longest_ms = self.line_longest_ms.max(ms);
        if ms > self.cfg.pc_ttl {
            self.line_outlived += 1;
        }
    }

    /// PC と中継の線が切れて戻る。端末はつなぎ直して続きから受け、切れる前の命令を送り直しても実行は 1 回だけ
    async fn pc_drop(&mut self) {
        let text = format!("切れる前 {}", self.soak.cycle);
        let id = self.command(text.clone()).await;
        self.soak.phase = "PC の線が切れて戻る";
        self.soak.plan("pc_line_drops");
        let before = self.soak.total;
        let t0 = Instant::now();
        self.line_ended();
        assert!(self.pc.line().send(Ctl::DropLine));
        self.drop_followers("PC の線が切れたあとの接続", "failed").await;
        self.emit(20);
        self.lines += 1;
        self.pc.wait_lines(self.lines).await;
        self.line_since = Instant::now();
        self.soak.lat("pc_line_back", ms_since(t0));
        self.rejoin().await;
        self.settle().await;
        self.resend(&id, &text).await;
        let (now, want) = (self.pc.line().status.gen.load(Ordering::Acquire), self.gen);
        self.soak.check(now == want, || format!("PC がつなぎ直しただけで、失効の世代が動いた（{now}・{want} のはず）"));
        if self.soak.total == before {
            self.soak.saw("pc_line_drops");
        }
    }

    /// 組織の制限：操作を止めているあいだ、命令は見るだけの扱い。戻せば、また通る（次の周の命令で見る）
    async fn limits(&mut self) {
        self.soak.phase = "組織の制限の切り替え";
        self.soak.plan("limit_switches");
        let before = self.soak.total;
        for off in [true, false] {
            let r = self.relay.set_limits("pc-1", true, !off);
            self.owner_seq += 1;
            let want = self.owner_seq;
            self.soak.check(r["seq"] == json!(want), || format!("制限の番号が違う：{r}（{want} のはず）"));
            {
                let line = self.pc.line();
                wait_until("組織の制限が PC へ届かない", || line.status.org_control_off.load(Ordering::Acquire) == off);
            }
            if off {
                self.cmd_n += 1;
                let id = cid(0x5000_0000 + self.cmd_n);
                let d = self.a.dev.as_mut().expect("a がつないでいない");
                let f = d.command(&id, CommandKind::Send, SHARE, Some(STAMP), Some(json!({ "text": "止めているあいだ" }))).await;
                self.a.f.absorb(d);
                self.soak.check(matches!(f, Frame::Error { code: ErrorCode::ReadOnly, .. }), || format!("操作を止めたのに、命令の返事が違う：{f:?}"));
            }
        }
        if self.soak.total == before {
            self.soak.saw("limit_switches");
        }
    }

    /// 本人の部屋で登録した端末を、PC の前で断る。断った端末は、札があっても入れない。1 日の上限を越えた登録は、断られる
    async fn decline(&mut self) {
        self.soak.phase = "登録を断る";
        let k = Keys::new();
        let r = self.relay.enroll("pc-1", &k.public, "view");
        if self.enrolls >= self.cfg.per_day {
            self.soak.plan("daily_cap_refusals");
            if r["ok"] == json!(false) && r["why"] == json!("too_many_today") {
                self.soak.saw("daily_cap_refusals");
            } else {
                self.soak.problem(format!("1 日の上限を越えた登録の返事が違う：{r}"));
            }
            return;
        }
        self.soak.plan("enroll_declines");
        let before = self.soak.total;
        self.owner_seq += 1;
        self.enrolls += 1;
        let want = self.owner_seq;
        self.soak.check(r["ok"] == json!(true) && r["seq"] == json!(want), || format!("登録の返事が違う：{r}（番号は {want} のはず）"));
        {
            let line = self.pc.line();
            wait_until("登録が PC へ届かない", || line.status.enrollments.load(Ordering::Acquire) == 1);
            let (tx, rx) = tokio::sync::oneshot::channel();
            assert!(line.send(Ctl::Decline { public: k.public, reply: tx }));
            let ok = rx.await.unwrap_or(false);
            self.soak.check(ok, || "待っている端末を、PC の前で断れない".into());
            wait_until("断ったのに、待っている一覧に残った", || line.status.enrollments.load(Ordering::Acquire) == 0);
        }
        let ticket = self.relay.device_ticket("pc-1", &k.id);
        match Device::connect(self.relay.port, &ticket, &format!("n-{}", self.enrolls), &k, &self.pc.pc_pub).await.err() {
            Some(Refused::Relay(why)) => {
                self.soak.check(why == "revoked", || format!("断った端末を断る理由が違う：{why}"));
                self.soak.reason(format!("断った端末：{why}"));
            }
            Some(Refused::Closed) => self.soak.problem("断った端末の線が、理由なしで閉じた".into()),
            None => self.soak.problem("断った端末がつながった".into()),
        }
        if self.soak.total == before {
            self.soak.saw("enroll_declines");
        }
    }

    fn send_trust(&mut self) {
        let trust = Trust::from_jwks(&self.relay.jwks());
        assert!(self.pc.line().send(Ctl::Trust(trust)));
    }

    /// 署名に使う鍵の取り替え：先に新しい一覧を PC へ配ってから切り替え、つないだままの線の札を新しい鍵のものへ取り替える
    async fn rotate(&mut self) {
        self.soak.phase = "鍵の取り替え";
        self.soak.plan("key_rotations");
        let before = self.soak.total;
        self.relay.op(json!({ "op": "rotatePrepare" }));
        self.send_trust();
        sleep(Duration::from_millis(150)).await;
        self.relay.op(json!({ "op": "rotatePromote" }));
        self.promotes.push(Instant::now());
        self.swap_seat(false).await;
        self.swap_seat(true).await;
        self.swap_pc();
        let n = self.promotes.len();
        let _ = self.command(format!("鍵を替えたあと {n}")).await;
        self.keys_listed = self.relay.jwks()["keys"].as_array().map_or(0, |k| k.len() as u64);
        if self.soak.total == before {
            self.soak.saw("key_rotations");
        }
    }

    /// 使わなくなった鍵を一覧から外す（外せる時刻を過ぎたものだけが外れる）。外れたら、PC の一覧からも外す
    fn prune(&mut self) {
        if self.promotes.is_empty() {
            return;
        }
        let n = self.relay.op(json!({ "op": "rotatePrune" })).as_u64().unwrap_or(0);
        if n < self.keys_listed {
            self.keys_pruned += self.keys_listed - n;
            self.send_trust();
        }
        self.keys_listed = n;
    }

    /// 何もしない時間。つないだままの線は残り、そのあとも出来事と命令が通る
    async fn idle(&mut self) {
        self.keep_fresh().await;
        self.soak.phase = "何もしない時間";
        self.soak.plan("idle_periods");
        let before = self.soak.total;
        let woke = self.relay.room("pc-1")["woke"].clone();
        sleep(self.cfg.idle).await;
        // 部屋がメモリから降りていれば、この問い合わせで起き直して、起きた時刻が変わる（Workers の形だけ）
        if self.relay.room("pc-1")["woke"] != woke {
            self.room_wakes += 1;
        }
        self.keep_fresh().await;
        self.emit(5);
        self.settle().await;
        let i = self.soak.cycle;
        let _ = self.command(format!("置いたあと {i}")).await;
        if self.soak.total == before {
            self.soak.saw("idle_periods");
        }
    }

    /// 周の終わり：端末・PC・中継の数が、こうなっているはずの値と同じか
    async fn end_of_cycle(&mut self) {
        self.soak.phase = "周の終わりの確かめ";
        self.keep_fresh().await;
        self.settle().await;
        // 中継に残っている接続は、A と B の 2 本だけ（切れた・取り消した・期限の切れた端末の接続が残っていない）。
        // 待つのは短く（閉じた跡は、閉じたその場で確かめてある。長く待つと、札の期限で接続が減って、数が合ってしまう）
        let t0 = Instant::now();
        let mut conns = self.relay.conns("pc-1");
        while conns != 2 && t0.elapsed() < self.cfg.settle {
            sleep(Duration::from_millis(50)).await;
            conns = self.relay.conns("pc-1");
        }
        self.soak.lat("relay_conns_settle", ms_since(t0));
        self.soak.check(conns == 2, || format!("中継に残っている接続が {conns} 本（2 本のはず）"));
        // Workers の形：部屋が持っている線は、PC と A と B の 3 本だけ・名乗る前の線は無い（閉じた線を持ち続けていない）
        let mut room = self.relay.room("pc-1");
        if room["lines"].is_u64() {
            while (room["lines"] != json!(3) || room["waiting"] != json!(0)) && t0.elapsed() < self.cfg.settle {
                sleep(Duration::from_millis(50)).await;
                room = self.relay.room("pc-1");
            }
            let (lines, waiting) = (room["lines"].as_u64().unwrap_or(u64::MAX), room["waiting"].clone());
            self.soak.check(lines == 3 && waiting == json!(0), || format!("中継の部屋が持っている線が {lines} 本・名乗る前の線が {waiting}（3 本・0 のはず）"));
            self.room_lines = Some(lines);
            self.room_lines_max = self.room_lines_max.max(lines);
            self.room_sockets_max = self.room_sockets_max.max(room["sockets"].as_u64().unwrap_or(0));
        }
        let (lines, gen, swapped, zeros) = {
            let s = &self.pc.line().status;
            let n = |a: &std::sync::atomic::AtomicU64| a.load(Ordering::Acquire);
            let zeros = [
                ("出来事を記録に入れられなかった数", n(&s.emit_failed)),
                ("中継が運ばなかった数", n(&s.refused)),
                ("PC が断った端末の札の数", n(&s.tickets_refused)),
                ("PC が断った本人の部屋の知らせの数", n(&s.owner_refused)),
                ("中継が断った PC の札の取り替えの数", n(&s.pc_ticket_refused)),
            ];
            (n(&s.lines), n(&s.gen), n(&s.pc_ticket_swapped), zeros)
        };
        let (want_lines, want_gen, want_swapped, head) = (self.lines, self.gen, self.swapped, self.head);
        self.soak.check(lines == want_lines, || format!("PC の線の数が {lines}（{want_lines} のはず＝予定していないつなぎ直しがあった）"));
        self.soak.check(gen == want_gen, || format!("失効の世代が {gen}（{want_gen} のはず）"));
        self.soak.check(swapped == want_swapped, || format!("PC の札を取り替えた数が {swapped}（{want_swapped} のはず）"));
        for (i, (what, v)) in zeros.into_iter().enumerate() {
            let grew = v > self.zeros_seen[i];
            self.zeros_seen[i] = v;
            self.soak.check(!grew, || format!("{what}が {v} に増えた（0 のはず）"));
        }
        let sent_ok = self.pc.win.lock().unwrap().sends == self.sends;
        self.soak.check(sent_ok, || "窓へ入った文の並びが、送った並びと違う（抜け・重なり・順の入れ替わり）".into());
        for seat in [&self.a, &self.b] {
            let f = &seat.f;
            self.soak.check(f.clean() && f.last == head, || format!("{}：受けた並びが違う（{f:?}・いちばん新しい番号は {head}）", seat.name));
        }
        let a_snapshots = self.a.f.snapshots;
        self.soak.check(a_snapshots == 0, || format!("a：見続けているのに、まとめが {a_snapshots} 個届いた"));
        self.soak.done = self.soak.cycle;
        self.note_state();
        self.soak.write();
    }

    async fn cycle(&mut self, i: u64) {
        self.soak.cycle = i;
        let plan = self.cfg.steps(i);
        let rotate = plan.rotate || (self.cfg.long && self.soak.started.elapsed() >= self.cfg.first_rotate && self.promotes.last().is_none_or(|t| t.elapsed() >= self.cfg.rotate_every));
        self.soak.phase = "出来事";
        self.keep_fresh().await;
        self.emit(10);
        self.settle().await;
        let _ = self.command(format!("周 {i}")).await;
        self.read_only().await;
        self.expiry().await;
        self.keep_fresh().await;
        self.b_away(plan.long_absence).await;
        self.settle().await;
        self.keep_fresh().await;
        if plan.limits {
            self.limits().await;
        }
        if plan.decline {
            self.decline().await;
        }
        if rotate {
            self.rotate().await;
        }
        if plan.revoke {
            self.revoke().await;
        }
        if plan.pc_drop {
            self.pc_drop().await;
        }
        if plan.idle {
            self.idle().await;
        }
        self.prune();
        self.end_of_cycle().await;
    }

    /// 1 日の登録の上限：残りを使い切ると、次の登録は断られて、PC へ届かない
    async fn daily_cap(&mut self) {
        self.soak.phase = "1 日の登録の上限";
        self.soak.plan("daily_cap_refusals");
        let before = self.soak.total;
        while self.enrolls < self.cfg.per_day {
            let k = Keys::new();
            let r = self.relay.enroll("pc-1", &k.public, "view");
            self.owner_seq += 1;
            self.enrolls += 1;
            let want = self.owner_seq;
            self.soak.check(r["ok"] == json!(true) && r["seq"] == json!(want), || format!("登録の返事が違う：{r}（番号は {want} のはず）"));
            let line = self.pc.line();
            wait_until("登録が PC へ届かない", || line.status.enrollments.load(Ordering::Acquire) == 1);
            let (tx, rx) = tokio::sync::oneshot::channel();
            assert!(line.send(Ctl::Decline { public: k.public, reply: tx }));
            let ok = rx.await.unwrap_or(false);
            self.soak.check(ok, || "待っている端末を、PC の前で断れない".into());
            wait_until("断ったのに、待っている一覧に残った", || line.status.enrollments.load(Ordering::Acquire) == 0);
        }
        let k = Keys::new();
        let r = self.relay.enroll("pc-1", &k.public, "view");
        self.soak.check(r["ok"] == json!(false) && r["why"] == json!("too_many_today"), || format!("1 日の上限を越えた登録の返事が違う：{r}"));
        self.soak.reason(format!("上限を越えた登録：{}", r["why"].as_str().unwrap_or("理由なし")));
        // 断った登録は、PC へ届かない
        sleep(Duration::from_millis(300)).await;
        let pending = self.pc.line().status.enrollments.load(Ordering::Acquire);
        self.soak.check(pending == 0, || format!("上限で断った登録が、PC へ届いた（待っている端末 {pending} 台）"));
        if self.soak.total == before {
            self.soak.saw("daily_cap_refusals");
        }
    }

    /// 終わりの確かめ：1 日の登録の上限・PC が当てはめた本人の部屋の番号・外した鍵の数・予定した数と起きた数・更新が要る長さまで線が続いたか
    async fn finish(&mut self) {
        self.daily_cap().await;
        self.soak.phase = "終わりの確かめ";
        // PC の線をつなぎ直させて、PC が名乗りで渡す「当てはめた番号」を、中継の側から見る
        self.line_ended();
        assert!(self.pc.line().send(Ctl::DropLine));
        self.drop_followers("PC の線が切れたあとの接続", "failed").await;
        self.lines += 1;
        self.pc.wait_lines(self.lines).await;
        self.line_since = Instant::now();
        let want = self.owner_seq;
        let t0 = Instant::now();
        let mut seen = self.relay.owner_state("pc-1")["seen"].clone();
        while seen != json!(want) && t0.elapsed() < WAIT {
            sleep(Duration::from_millis(50)).await;
            seen = self.relay.owner_state("pc-1")["seen"].clone();
        }
        self.soak.check(seen == json!(want), || format!("PC が名乗りで渡した本人の部屋の番号が {seen}（{want} のはず）"));

        // 外せる時刻を過ぎた鍵は外れ、まだの鍵は残っている
        self.prune();
        let due = |slack: i64| self.promotes.iter().filter(|t| i64::try_from(ms_since(**t)).unwrap_or(i64::MAX) > i64::try_from(PRUNE_AFTER_MS).unwrap_or(i64::MAX) + slack).count() as u64;
        let (least, most, pruned) = (due(3_000), due(-3_000), self.keys_pruned);
        self.soak.check(least <= pruned && pruned <= most, || format!("外した鍵の数が {pruned}（{least}〜{most} のはず）"));
        let t = self.soak.tallies.entry("key_prunes").or_default();
        t.planned = pruned.clamp(least, most);
        t.seen = pruned;

        // 予定した数と、起きた数
        let uneven: Vec<String> = self.soak.tallies.iter().filter(|(_, t)| t.planned != t.seen).map(|(k, t)| format!("{k}：予定 {}・起きた {}", t.planned, t.seen)).collect();
        for u in uneven {
            self.soak.problem(format!("予定した数と起きた数が違う（{u}）"));
        }
        // 短い回は、どの出来事も 1 回は通る（1 回も通らなかった種類を、合格に数えない）
        if !self.cfg.long {
            for k in [
                "commands", "command_resends", "resends_after_reconnect", "read_only_refusals", "device_ticket_swaps", "pc_ticket_swaps", "ticket_expiries",
                "b_returns", "long_absence_snapshots", "forced_reconnects", "revoke_owner_one", "revoke_pc_one", "revoke_owner_all", "revoke_pc_all", "pc_line_drops",
                "key_rotations", "limit_switches", "enroll_declines", "enroll_approvals", "pc_side_registrations", "daily_cap_refusals",
            ] {
                let seen = self.soak.tallies.get(k).map_or(0, |t| t.seen);
                self.soak.check(seen >= 1, || format!("判定不能：{k} が 1 回も起きていない"));
            }
        }
        // 札の取り替えが要る長さまで、線が続いたか（続いていなければ、取り替えを確かめたことにならない）
        let (a_outlived, a_ttl, a_longest) = (self.a.outlived, self.a.ttl, self.a.longest_ms);
        self.soak.check(a_outlived >= 1, || format!("判定不能：端末の札の期限（{a_ttl} ms）より長く続いた接続が無い（いちばん長くて {a_longest} ms）"));
        let (line_outlived, pc_ttl, line_longest) = (self.line_outlived, self.cfg.pc_ttl, self.line_longest_ms);
        self.soak.check(line_outlived >= 1, || format!("判定不能：PC の札の期限（{pc_ttl} ms）より長く続いた線が無い（いちばん長くて {line_longest} ms）"));
        self.soak.finished = true;
        self.note_state();
        self.soak.write();
    }
}

impl Relay {
    /// 中継の部屋の様子（数だけ）。Workers の形では、部屋がメモリへ起きた時刻（woke）も返る
    fn room(&mut self, pc: &str) -> Value {
        self.op(json!({ "op": "room", "pc": pc }))
    }

    fn conns(&mut self, pc: &str) -> u64 {
        self.op(json!({ "op": "conns", "pc": pc })).as_u64().unwrap_or(u64::MAX)
    }

    /// その接続が閉じた理由（中継の記録から）。まだ閉じた跡が無ければ None
    fn close_of(&mut self, conn: &str) -> Option<String> {
        self.op(json!({ "op": "closeOf", "conn": conn })).as_str().map(str::to_string)
    }
}

#[test]
fn soak_tally_counts_missing_repeated_and_covered_events() {
    // 数え方そのものの毒味（node を使わない）：欠け・重なり・後戻り・中身の違いを、それぞれ数える
    let mut f = Follow::default();
    for seq in 1..=5 {
        f.event(seq, true);
    }
    assert!(f.clean());
    assert_eq!((f.last, f.events), (5, 5));
    // 7 が先に届いた（6 が欠けた）
    f.event(7, true);
    assert_eq!((f.missing, f.last), (1, 7));
    // 7 がもう一度届いた・6 が遅れて届いた（どちらも、もう受けた番号より後ろではない）
    f.event(7, true);
    f.event(6, true);
    assert_eq!((f.duplicated, f.last), (2, 7));
    // まとめ 20：8〜19 を置き換える（欠けではない）。そのあとは 21 から
    f.snapshot(20, true);
    f.event(21, true);
    assert_eq!((f.snapshots, f.covered, f.missing, f.last), (1, 12, 1, 21));
    // 前の番号のまとめ・中身が番号と合わない出来事
    f.snapshot(21, true);
    f.event(22, false);
    assert_eq!((f.backwards, f.wrong_body, f.last), (1, 1, 22));
    assert!(!f.clean());
    // 欠けも重なりも無い並びは、まとめを挟んでも clean
    let mut g = Follow::default();
    g.event(1, true);
    g.snapshot(50, true);
    g.event(51, true);
    assert!(g.clean());
    assert_eq!((g.covered, g.last), (48, 51));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "node と node_modules（ws）が要る"]
async fn e2e_soak_renewals_reconnects_and_revocations_lose_nothing_and_repeat_nothing() {
    let cfg = SoakCfg::from_env();
    // 外に置いた実物では、短い回は回さない：短い回の札（6 秒）は手元の速さに合わせた長さで、実物の往復の遅さでは、取り替える前に
    // 期限が来る（2026-12-25 に実物で見た：中継の記録の理由は expired・前の札を出してから 6,126 ms）。実物は、長い回（札 45 秒・90 秒）で確かめる
    if !cfg.long && remote_external() {
        unverified("外に置いた実物では、短い回（札の期限 6 秒）は往復の遅さに合わない。長い回（UC_SOAK_MINUTES）で確かめる（件数を数える回では --skip で外す）");
        return;
    }
    let soak = Soak::new(&cfg);
    // 長い回は、使わなくなった鍵を外すところまで届くように、札の最長の期限を 2 分にする（既定の 10 分だと、外せるのは 10 分半あと）
    let (max_ttl, per_day) = (SOAK_MAX_TTL_MS.to_string(), cfg.per_day.to_string());
    let mut relay = if cfg.long { Relay::start_with(&[("UC_MAX_TTL_MS", max_ttl.as_str()), ("UC_PER_DAY", per_day.as_str())]) } else { Relay::start() };
    let (ak, bk, sk) = (Keys::new(), Keys::new(), Keys::new());
    let devices = vec![(ak.public, DeviceAccess::Control), (bk.public, DeviceAccess::View), (sk.public, DeviceAccess::View)];
    let pc_ticket_at = Instant::now();
    let first = relay.pc_ticket_ttl("pc-1", cfg.pc_ttl);
    let long = cfg.long;
    let pc = Pc::start_with(&mut relay, devices, first, move |c| {
        if long {
            // 線の設定を、本体の既定に戻す（試験の土台は、待ち時間を短くしている）
            let base = LineConfig::new(c.addr, Zeroizing::new(String::new()));
            c.beat_every = base.beat_every;
            c.retry_min = base.retry_min;
            c.retry_max = base.retry_max;
            c.register_wait = base.register_wait;
            c.relay = base.relay;
        }
    });
    pc.wait_lines(1).await;
    pc.bind(&[(SHARE, &[STAMP], true)]);
    let (a, b) = (Seat::new("a", ak, cfg.a_ttl), Seat::new("b", bk, cfg.b_ttl));
    let mut run = Run {
        soak,
        cfg,
        a,
        b,
        s_keys: sk,
        adds: 0,
        pc,
        relay,
        head: 0,
        lines: 1,
        gen: 0,
        owner_seq: 0,
        swapped: 0,
        enrolls: 0,
        revokes: 0,
        cmd_n: 0,
        s_n: 0,
        v_n: 0,
        sends: vec![],
        pc_ticket_at,
        line_since: Instant::now(),
        line_longest_ms: 0,
        line_outlived: 0,
        promotes: vec![],
        keys_listed: 1,
        keys_pruned: 0,
        room_wakes: 0,
        room_lines: None,
        room_lines_max: 0,
        room_sockets_max: 0,
        zeros_seen: [0; 5],
    };
    run.a.join(&mut run.relay, &run.pc.pc_pub).await;
    run.b.join(&mut run.relay, &run.pc.pc_pub).await;

    let mut i = 0;
    while i < run.cfg.cycles && run.soak.started.elapsed() < run.cfg.run_for {
        i += 1;
        run.cycle(i).await;
    }
    run.finish().await;
    let (total, problems) = (run.soak.total, run.soak.problems.clone());
    assert!(total == 0, "長い通しで、予定と違うことが {total} 件あった：\n{}", problems.join("\n"));
}

/// 配布版と同じ登録、署名検査と窓への配線。通信先だけ手元の workerd に差し替える。
#[tokio::test(flavor="multi_thread",worker_threads=2)]
#[ignore]
async fn relay_only_pc_to_local_workerd() {
    assert!(workers_backend());
    let mut relay=Relay::start();
    let fixture:Value=serde_json::from_str(include_str!("../owned_link/relay.fixture.json")).unwrap();
    let share=&fixture["pcToHub"]["sharing"]["request"];
    const SCOPE:&str="5d1d6d2e-6b54-4f0a-8a51-0c1a5d1e9b77";
    let account=crate::owned_link::Account::simulated(share["host"].as_str().unwrap());
    let keys=PcKeys::generate().unwrap();
    let public=*keys.public();
    let fingerprint=device_id_for(&public).unwrap();
    let id=fingerprint.as_str();
    relay.register_pc(id);
    account.simulated_reply(json!({"ok":true,"realm":"a".repeat(43),"serverTime":unix_ms(),"open":true}));
    let ticket=relay.pc_ticket_ttl(id,6500);
    account.simulated_reply(json!({"ok":true,"open":true,"serverTime":unix_ms(),"relay":"wss://relay.zuboland.jp/pc","relayId":"relay-0","ticket":ticket,"jwks":relay.jwks()}));
    let win=Arc::new(Mutex::new(WinState{stamp:STAMP.into(),..Default::default()}));
    let slot=Arc::new(OnceLock::new());
    let port=Arc::new(FakeWindow{scope:SCOPE,state:win.clone(),line:slot.clone()});
    let app=RelayState::default();
    let dir=tempfile::tempdir().unwrap();
    crate::owned_link::mobile_request(dir.path(),SCOPE).await;
    app.owner_shared(SCOPE);
    let (status,tx)=app.local_test_line(dir.path().to_owned(),&account,keys,relay.port,port).await;
    slot.set(tx.clone()).unwrap();
    wait_until("PC 未接続",||status.connected.load(Ordering::Acquire));
    app.share_for_test(vec![SharedConv{conv:ConvId::parse(SCOPE).unwrap(),jobs:vec![JobId::parse(STAMP).unwrap(),JobId::parse(PROMPT).unwrap()],control:true}]);
    let phone=Keys::new();
    assert_eq!(relay.enroll(id,&phone.public,"control")["ok"],true);
    wait_until("許可待ち",||app.consent_pending());
    let (reply,done)=tokio::sync::oneshot::channel();
    tx.send(Ctl::Approve{public:phone.public,reply}).unwrap();
    assert!(done.await.unwrap());
    sleep(Duration::from_millis(150)).await;
    let mut device=Device::connect_to(relay.port,&relay.device_ticket(id,&phone.id),"mobile",&phone,&public,id).await.unwrap();
    device.resume(SCOPE,None).await;
    tx.send(Ctl::Emit{conv:ConvId::parse(SCOPE).unwrap(),data:json!({"n":1}),full:json!({"n":1})}).unwrap();
    device.until(SCOPE,1).await;
    assert_eq!(device.seqs(SCOPE),vec![1]);
    let sent=device.command(&cid(1),CommandKind::Send,SCOPE,Some(STAMP),Some(json!({"text":"続き"}))).await;
    assert_eq!(state(&sent).0,CommandState::Done);
    win.lock().unwrap().question=Some(PROMPT.into());
    let answered=device.command(&cid(2),CommandKind::Approve,SCOPE,Some(PROMPT),None).await;
    assert_eq!(state(&answered).0,CommandState::Done);
    assert_eq!(win.lock().unwrap().answers,vec![true]);
    // 期限切れで線が閉じても、手元の共有を保ち、新しい札だけで再開する。
    wait_until("札の期限後も接続済み",||!status.connected.load(Ordering::Acquire));
    assert!(app.sharing());
    tx.send(Ctl::PcTicket(Zeroizing::new(relay.pc_ticket(id)))).unwrap();
    wait_until("復帰しない",||status.connected.load(Ordering::Acquire)&&status.lines.load(Ordering::Acquire)>=2);
    assert!(app.sharing());
    let mut again=Device::connect_to(relay.port,&relay.device_ticket(id,&phone.id),"mobile2",&phone,&public,id).await.unwrap();
    again.resume(SCOPE,Some(1)).await;
    tx.send(Ctl::Emit{conv:ConvId::parse(SCOPE).unwrap(),data:json!({"n":2}),full:json!({"n":2})}).unwrap();
    again.until(SCOPE,2).await;
    let end=app.end_share().unwrap();
    assert!(!app.sharing());
    assert!(again.closed().await);
    account.simulated_reply(json!({"ok":true}));
    end.send().await;
    let requests=account.sent_actions();
    assert_eq!(requests.iter().map(|r|r["action"].as_str().unwrap()).collect::<Vec<_>>(),["relayProfile","relayPc","relayPc"]);
    let mut expected=share.clone();
    expected["publicKey"]=json!(URL_SAFE_NO_PAD.encode(public));
    assert_eq!(requests[1],expected);
    expected["scope"]=Value::Null;
    assert_eq!(requests[2],expected);
}
