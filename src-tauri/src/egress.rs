//! AI の通信の関所（PC の中だけで動く中継）。
//!
//! UNICREW から起動した AI（Claude Code・Codex など）と、その AI が動かす道具の通信を
//! 127.0.0.1 の中継に通し、「いつ・どの AI が・どこへ・どれだけ」を記録する。
//! 中身（暗号化された本文・URL の道・鍵）は見ない・残さない。残すのは行き先の名前と量だけ。
//!
//! - 仕組み：起動の最初に中継を立て、子プロセスが受け継ぐ環境変数 HTTPS_PROXY / HTTP_PROXY を
//!   この中継に向ける（Claude Code・Codex・npm・git・pip は標準でこの変数に従う）。
//! - 決め方は3つ：`record`（記録だけ・既定）／`allowlist`（通してよい行き先だけ通す）／`off`（記録もしない）。
//!   どれも再起動なしで効く。中継そのものはアプリが動いている間ずっと動く。
//! - すでに会社などの中継（HTTPS_PROXY）が設定されている PC では、通信を壊さないよう
//!   何もしない（記録もしない）。画面にその理由を出す。
//! - 🚨 AI 専用の部屋（WSL）の中の AI は、この中継の外へ直接出られないように部屋の側で塞ぐ
//!   （vm.rs）。環境変数だけでは「守り」にならない＝無視して直接つなげるため、部屋の外では「記録」と呼ぶ。

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::Write as _;
use std::net::{SocketAddr, TcpListener as StdTcpListener};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

/// 1回の接続の記録（画面とファイルに出すもの）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct EgressEvent {
    /// 終わった時刻（UNIX ミリ秒）
    pub ts: u64,
    /// どの AI・道具か（中継の宛先に付けた名札。無ければ "other"）
    pub tag: String,
    /// 行き先の名前（例 api.anthropic.com）。URL の道や中身は残さない
    pub host: String,
    pub port: u16,
    /// 通したか（止めたら false）
    pub allowed: bool,
    /// 送った量・受け取った量（バイト）
    pub sent: u64,
    pub received: u64,
    pub duration_ms: u64,
    /// つながらなかったときの理由（日本語）
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub note: Option<String>,
}

/// 行き先ごとのまとめ。
#[derive(Clone, Debug, Serialize, Default, PartialEq)]
pub struct HostStat {
    pub tag: String,
    pub host: String,
    pub count: u64,
    pub blocked: u64,
    /// 決め方に関係なく止めた回数（PC の中の番号）。「通す」を押しても通らない
    pub fixed: u64,
    /// 社内の番号（10.x・192.168.x など）なので止めた回数。「社内の行き先」に足すと通る
    pub lan: u64,
    /// この行き先を通している「社内の行き先」（画面で「止める」の代わりに「社内の行き先から外す」を出すため）
    pub lan_via: Vec<String>,
    pub sent: u64,
    pub received: u64,
    pub last_ts: u64,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Record,
    Allowlist,
    Off,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct SavedConfig {
    mode: Mode,
    allow: Vec<String>,
    /// 部屋の AI に使わせる社内の行き先（利用者が足したものだけ。最初は空）
    /// 中身が壊れていても（null・数）設定全体を捨てない＝「決めた行き先だけ通す」が「記録だけ」に戻らない（監査 第1回）
    #[serde(default, deserialize_with = "lenient_strings")]
    lan: Vec<String>,
}

fn lenient_strings<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<String>, D::Error> {
    let v = serde_json::Value::deserialize(d)?;
    Ok(match v {
        serde_json::Value::Array(a) => a.into_iter().filter_map(|x| x.as_str().map(str::to_string)).collect(),
        _ => vec![],
    })
}

/// 最初から通してよい行き先（AI の会社・コードの置き場・部品の配布元）。
/// 「通してよい行き先だけ」を選んだ人が、最初の日に止まらないための初期値。画面で足し引きできる。
pub const DEFAULT_ALLOW: &[&str] = &[
    "anthropic.com",
    "claude.ai",
    "claude.com",
    "openai.com",
    "chatgpt.com",
    "oaistatic.com",
    "github.com",
    "githubusercontent.com",
    "githubassets.com",
    "npmjs.org",
    "npmjs.com",
    "yarnpkg.com",
    "pypi.org",
    "pythonhosted.org",
    "crates.io",
    "rust-lang.org",
    "sentry.io",
    // PC の中で文字起こしする部品の配布元
    "openaipublic.azureedge.net",
];

const MAX_EVENTS: usize = 500;
const MAX_HOSTS: usize = 2000;
const KEEP_DAYS: u64 = 14;

pub struct EgressState {
    pub port: u16,
    /// 動かしていない理由（動いていれば None）
    pub disabled_reason: Option<String>,
    mode: RwLock<Mode>,
    allow: RwLock<Vec<String>>,
    lan: RwLock<Vec<String>>,
    events: Mutex<VecDeque<EgressEvent>>,
    hosts: Mutex<HashMap<(String, String), HostStat>>,
    dir: Option<PathBuf>,
    /// 部屋（WSL）の中から使う中継の口（部屋を作ったときだけ開く）
    pub room_port: Mutex<Option<(String, u16)>>,
    /// 「一覧を空にする」を押した時刻（ミリ秒）。これより前の部屋の記録は一覧に戻さない
    cleared_at: std::sync::atomic::AtomicU64,
}

static STATE: OnceLock<Arc<EgressState>> = OnceLock::new();
/// 古い記録を最後に片付けた時刻（秒）。動かしっぱなしでも1時間ごとに片付ける。
/// 設定ファイルの保存を1本ずつにする（古い内容が後から書かれて、再起動後に古い決め方へ戻らないように）。
static SAVE_LOCK: Mutex<()> = Mutex::new(());
static LAST_PRUNE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn state() -> Option<Arc<EgressState>> {
    STATE.get().cloned()
}

// ---------------- 決まり（純粋な関数・試験あり） ----------------

/// 行き先の名前をそろえる（小文字・末尾の点・[] を外す）。
pub fn normalize_host(h: &str) -> String {
    let h = h.trim().trim_end_matches('.').to_ascii_lowercase();
    let h = h.trim_start_matches('[').trim_end_matches(']');
    h.to_string()
}

/// 通してよい一覧に当たるか。"example.com" は example.com と *.example.com に当たる。
pub fn host_allowed(host: &str, allow: &[String]) -> bool {
    let host = normalize_host(host);
    if host == "localhost" || host == "127.0.0.1" || host == "::1" {
        return true;
    }
    allow.iter().any(|a| {
        let a = normalize_host(a);
        !a.is_empty() && (host == a || host.ends_with(&format!(".{a}")))
    })
}

/// 画面から足す行き先の名前として正しいか（空・空白・道や記号入りを断る）。
pub fn valid_allow_entry(s: &str) -> bool {
    let s = normalize_host(s);
    !s.is_empty()
        && s.len() <= 253
        && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == ':')
        && !s.starts_with('.')
        && !s.contains("..")
}

// ---------------- 社内の行き先（部屋の AI だけに効く・2026-12-05 引継ぎの残り7） ----------------
//
// 部屋の関所は、守りのため社内の番号（10.x・172.16〜31.x・192.168.x・100.64〜127.x・fc00::/7）へはつながない。
// 利用者が「社内の行き先」に足したものだけを通す。PC 自身・127.x・169.254.x などは、足しても通さない（room_proxy.py）。

/// 社内の番号か（足してよい番号の範囲）
fn is_lan_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(a) => {
            let o = a.octets();
            o[0] == 10 || (o[0] == 172 && (16..=31).contains(&o[1])) || (o[0] == 192 && o[1] == 168) || (o[0] == 100 && (64..=127).contains(&o[1]))
        }
        std::net::IpAddr::V6(a) => (a.segments()[0] & 0xfe00) == 0xfc00,
    }
}

/// 画面から足す「社内の行き先」をそろえる。
/// - 名前（git.example.local など）：その名前と、その下の名前だけを、社内の番号でも通す
/// - 番号（10.0.5.20）か、番号の範囲（10.0.5.0/24。広すぎる範囲は断る＝IPv4 は /16 まで・IPv6 は /48 まで）
pub fn lan_entry(s: &str) -> Result<String, String> {
    use crate::ui_lang::tr;
    let raw = s.trim();
    let bad = || tr(
        "社内の行き先として読めませんでした（例：git.corp.example・10.0.5.20・10.0.5.0/24）",
        "That doesn't look like an internal destination (e.g. git.corp.example, 10.0.5.20, 10.0.5.0/24)",
    );
    if raw.is_empty() {
        return Err(bad());
    }
    if let Some((addr, bits)) = raw.split_once('/') {
        let ip: std::net::IpAddr = addr.trim().parse().map_err(|_| bad())?;
        let bits: u8 = bits.trim().parse().map_err(|_| bad())?;
        let (min, max) = if ip.is_ipv4() { (16, 32) } else { (48, 128) };
        if bits > max {
            return Err(bad());
        }
        if bits < min {
            return Err(tr(
                "範囲が広すぎます。/16 と同じ広さか、それより狭い範囲（例：10.0.5.0/24。IPv6 は /48 と同じ広さか、それより狭く）にしてください",
                "The range is too wide. Use /16 or narrower (e.g. 10.0.5.0/24; /48 or narrower for IPv6)",
            ));
        }
        if !is_lan_ip(ip) {
            return Err(tr(
                "社内の番号（10.x・172.16〜31.x・192.168.x など）ではありません。外の行き先は、上の一覧で「通す」にしてください",
                "That isn't an internal address (10.x, 172.16–31.x, 192.168.x, etc.). Allow outside destinations from the list above",
            ));
        }
        return Ok(format!("{ip}/{bits}"));
    }
    let h = normalize_host(raw);
    if let Ok(ip) = h.parse::<std::net::IpAddr>() {
        if !is_lan_ip(ip) {
            return Err(tr(
                "社内の番号（10.x・172.16〜31.x・192.168.x など）ではありません。この PC 自身（127.0.0.1）や 169.254.x は、守りのため使えません",
                "That isn't an internal address (10.x, 172.16–31.x, 192.168.x, etc.). This PC itself (127.0.0.1) and 169.254.x can't be used, for safety",
            ));
        }
        return Ok(ip.to_string());
    }
    if h.contains(':') {
        return Err(tr(
            "ポートの番号（:8080 など）は付けずに、名前か番号だけを入れてください（どのポートでも通ります）",
            "Leave out the port (such as :8080) and enter just the name or address (any port will work)",
        ));
    }
    if h == "localhost" || h.ends_with(".localhost") || !valid_allow_entry(&h) || !h.contains('.') {
        return Err(bad());
    }
    Ok(h)
}

/// 行き先 host を通している社内の行き先（room_proxy.py の lan_permits と同じ決まり：名前は下の名前まで・番号は番号か範囲で）
pub fn lan_via(host: &str, lan: &[String]) -> Vec<String> {
    let h = normalize_host(host);
    let h = h.trim_start_matches('[').trim_end_matches(']');
    let ip: Option<std::net::IpAddr> = h.parse().ok();
    lan.iter()
        .filter(|e| {
            if let Some((net, bits)) = e.split_once('/') {
                match (ip, net.parse::<std::net::IpAddr>(), bits.parse::<u32>()) {
                    (Some(a), Ok(n), Ok(b)) => in_net(a, n, b),
                    _ => false,
                }
            } else if let Ok(n) = e.parse::<std::net::IpAddr>() {
                ip == Some(n)
            } else {
                ip.is_none() && (h == e.as_str() || h.ends_with(&format!(".{e}")))
            }
        })
        .cloned()
        .collect()
}

fn in_net(a: std::net::IpAddr, n: std::net::IpAddr, bits: u32) -> bool {
    use std::net::IpAddr::*;
    match (a, n) {
        (V4(a), V4(n)) if bits <= 32 => bits == 0 || (u32::from(a) ^ u32::from(n)) >> (32 - bits) == 0,
        (V6(a), V6(n)) if bits <= 128 => bits == 0 || (u128::from(a) ^ u128::from(n)) >> (128 - bits) == 0,
        _ => false,
    }
}

/// この PC の番号（部屋の関所が、社内の行き先に入っていても PC 自身へはつながないように渡す）。
/// 道具を足さずに取る：PC の名前を引く（Windows は全部の口の番号を返す）＋外へ出る口の番号。
pub fn pc_addrs() -> Vec<String> {
    use std::net::ToSocketAddrs;
    let mut out: Vec<String> = Vec::new();
    let mut push = |ip: std::net::IpAddr| {
        let s = ip.to_string();
        if !out.contains(&s) {
            out.push(s);
        }
    };
    if let Ok(name) = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")) {
        if let Ok(it) = (name.as_str(), 0u16).to_socket_addrs() {
            it.for_each(|a| push(a.ip()));
        }
    }
    for target in ["192.0.2.1:9", "[2001:db8::1]:9"] {
        let bind = if target.starts_with('[') { "[::]:0" } else { "0.0.0.0:0" };
        if let Ok(u) = std::net::UdpSocket::bind(bind) {
            if u.connect(target).is_ok() {
                if let Ok(a) = u.local_addr() {
                    push(a.ip());
                }
            }
        }
    }
    // 見張り（vm.rs）が「変わったか」を比べるので、並びをそろえる
    out.sort();
    out
}

/// 中継に届いた最初の行と見出しを読む。
#[derive(Debug, PartialEq)]
pub struct RequestHead {
    pub method: String,
    /// CONNECT のときは host:port、それ以外は http://host[:port]/path
    pub target: String,
    pub version: String,
    pub headers: Vec<(String, String)>,
}

pub fn parse_head(raw: &str) -> Option<RequestHead> {
    let mut lines = raw.split("\r\n");
    let first = lines.next()?;
    let mut parts = first.split(' ');
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let version = parts.next().unwrap_or("HTTP/1.1").to_string();
    if method.is_empty() || target.is_empty() || !version.starts_with("HTTP/") {
        return None;
    }
    let mut headers = Vec::new();
    for l in lines {
        if l.is_empty() {
            break;
        }
        if let Some((k, v)) = l.split_once(':') {
            headers.push((k.trim().to_string(), v.trim().to_string()));
        }
    }
    Some(RequestHead { method, target, version, headers })
}

/// "host:port" を分ける（[v6]:port も読む）。port が無ければ既定値。
pub fn split_host_port(s: &str, default_port: u16) -> Option<(String, u16)> {
    if let Some(rest) = s.strip_prefix('[') {
        let (h, tail) = rest.split_once(']')?;
        let port = match tail.strip_prefix(':') {
            Some(p) => p.parse().ok()?,
            None => default_port,
        };
        return Some((h.to_string(), port));
    }
    match s.rsplit_once(':') {
        Some((h, p)) if !h.contains(':') => Some((h.to_string(), p.parse().ok()?)),
        _ => Some((s.to_string(), default_port)),
    }
}

/// 宛先は「名前か番号と、ポート」だけ。? = @ などが混ざった宛先（秘密が入りうる）は断り、記録にも残さない。
fn authority_ok(a: &str) -> bool {
    !a.is_empty() && a.len() <= 300 && a.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']' | '_'))
}

/// CONNECT の宛先 host:port を分ける（文字を確かめてから）。
pub fn split_connect_target(s: &str) -> Option<(String, u16)> {
    if !authority_ok(s) {
        return None;
    }
    let (h, p) = split_host_port(s, 443)?;
    if h.is_empty() || p == 0 {
        return None;
    }
    Some((h, p))
}

/// http://host[:port]/path を (host, port, /path) に分ける。
pub fn split_absolute_url(url: &str) -> Option<(String, u16, String)> {
    let rest = url.strip_prefix("http://")?;
    // 道を省いて ?token=… が続く URL もあるので、/ ? # のいちばん前で切る（クエリを行き先として記録しない）
    let cut = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, tail) = (&rest[..cut], &rest[cut..]);
    let path = if tail.starts_with('/') {
        tail.to_string()
    } else if tail.starts_with('?') {
        format!("/{tail}")
    } else {
        "/".to_string()
    };
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    if !authority_ok(authority) {
        return None;
    }
    let (h, p) = split_host_port(authority, 80)?;
    if h.is_empty() {
        return None;
    }
    Some((h, p, path))
}

/// Proxy-Authorization: Basic base64(name:x) から名札を取り出す（無ければ "other"）。
/// 名札は記録の見出しに使うだけで、通す・止めるの判断には使わない。
pub fn tag_from_headers(headers: &[(String, String)]) -> String {
    use base64::Engine as _;
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("proxy-authorization") {
            if let Some(b) = v.strip_prefix("Basic ").or_else(|| v.strip_prefix("basic ")) {
                if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b.trim()) {
                    let s = String::from_utf8_lossy(&bytes);
                    let name = s.split(':').next().unwrap_or("").trim().to_ascii_lowercase();
                    // 名札は決まった名前だけ。ほかの値（秘密かもしれない）は記録に残さない
                    if known_tag(&name) {
                        return name;
                    }
                }
            }
        }
    }
    "other".to_string()
}

/// 転送する見出しを組む（中継向けの見出しを外し、1回で閉じる）。
pub fn forward_head(head: &RequestHead, path: &str) -> String {
    let mut out = format!("{} {} {}\r\n", head.method, path, head.version);
    for (k, v) in &head.headers {
        let lk = k.to_ascii_lowercase();
        if lk == "proxy-authorization" || lk == "proxy-connection" || lk == "connection" || lk == "keep-alive" {
            continue;
        }
        out.push_str(&format!("{k}: {v}\r\n"));
    }
    out.push_str("Connection: close\r\n\r\n");
    out
}

/// UNIX 日数 → (年, 月, 日)。時刻の道具を足さないための小さな計算（Howard Hinnant の方式）。
pub fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// 部屋（vm.rs）からも同じ名前の付け方で読む。
pub fn log_file_name_pub(ts_ms: u64) -> String {
    log_file_name(ts_ms)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// 記録ファイルの名前（日本時間の日付。UNICREW の利用者の多くが日本にいるため、日付の切れ目を合わせる）。
fn log_file_name(ts_ms: u64) -> String {
    let jst_days = ((ts_ms / 1000) as i64 + 9 * 3600).div_euclid(86_400);
    let (y, m, d) = civil_from_days(jst_days);
    format!("{y:04}-{m:02}-{d:02}.jsonl")
}

// ---------------- 状態の出し入れ ----------------

impl EgressState {
    fn new(port: u16, disabled_reason: Option<String>, dir: Option<PathBuf>) -> Self {
        let saved = dir.as_ref().and_then(|d| std::fs::read_to_string(d.join("settings.json")).ok())
            .and_then(|s| serde_json::from_str::<SavedConfig>(&s).ok());
        let (mode, allow, lan) = match saved {
            // 保存の後で決まりが変わっても、正しくない社内の行き先は読み込まない（守りを黙って緩めない）
            Some(c) => (c.mode, c.allow, c.lan.into_iter().filter_map(|x| lan_entry(&x).ok()).collect()),
            None => (Mode::Record, DEFAULT_ALLOW.iter().map(|s| s.to_string()).collect(), vec![]),
        };
        EgressState {
            port,
            disabled_reason,
            mode: RwLock::new(mode),
            allow: RwLock::new(allow),
            lan: RwLock::new(lan),
            events: Mutex::new(VecDeque::new()),
            hosts: Mutex::new(HashMap::new()),
            dir,
            room_port: Mutex::new(None),
            cleared_at: std::sync::atomic::AtomicU64::new(0),
        }
    }

    pub fn mode(&self) -> Mode {
        *self.mode.read().unwrap_or_else(|e| e.into_inner())
    }

    pub fn allow_list(&self) -> Vec<String> {
        self.allow.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn lan_list(&self) -> Vec<String> {
        self.lan.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// 社内の行き先を足す（正しくなければ理由を返す）
    pub fn add_lan(&self, entry: &str) -> Result<(), String> {
        let e = lan_entry(entry)?;
        {
            let mut a = self.lan.write().unwrap_or_else(|e| e.into_inner());
            if !a.iter().any(|x| *x == e) {
                a.push(e);
            }
        }
        self.save();
        Ok(())
    }

    pub fn remove_lan(&self, entry: &str) {
        let e = lan_entry(entry).unwrap_or_else(|_| normalize_host(entry));
        self.lan.write().unwrap_or_else(|e| e.into_inner()).retain(|x| *x != e);
        self.save();
    }

    fn save(&self) {
        let Some(dir) = &self.dir else { return };
        // 中身はロックを取ってから読む（最後に保存した人が、いちばん新しい決め方を書く）
        let _g = SAVE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let cfg = SavedConfig { mode: self.mode(), allow: self.allow_list(), lan: self.lan_list() };
        if let Ok(s) = serde_json::to_string_pretty(&cfg) {
            let _ = std::fs::create_dir_all(dir);
            let tmp = dir.join("settings.json.tmp");
            if std::fs::write(&tmp, s).is_ok() {
                let _ = std::fs::rename(&tmp, dir.join("settings.json"));
            }
        }
    }

    /// その行き先へ通してよいか（いまの決め方で）。
    pub fn decide(&self, host: &str) -> bool {
        match self.mode() {
            Mode::Record | Mode::Off => true,
            Mode::Allowlist => host_allowed(host, &self.allow_list()),
        }
    }

    pub fn record(&self, ev: EgressEvent) {
        if self.mode() == Mode::Off {
            return;
        }
        {
            let mut hosts = self.hosts.lock().unwrap_or_else(|e| e.into_inner());
            let key = (ev.tag.clone(), ev.host.clone());
            if !hosts.contains_key(&key) && hosts.len() >= MAX_HOSTS {
                // いちばん古い行き先を1つ外す
                if let Some(old) = hosts.iter().min_by_key(|(_, s)| s.last_ts).map(|(k, _)| k.clone()) {
                    hosts.remove(&old);
                }
            }
            let s = hosts.entry(key).or_insert_with(|| HostStat { tag: ev.tag.clone(), host: ev.host.clone(), ..Default::default() });
            s.count += 1;
            if !ev.allowed {
                s.blocked += 1;
            }
            s.sent += ev.sent;
            s.received += ev.received;
            s.last_ts = s.last_ts.max(ev.ts);
        }
        if let Some(dir) = &self.dir {
            let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            if now.saturating_sub(LAST_PRUNE.load(std::sync::atomic::Ordering::Relaxed)) > 3600 {
                prune_old_logs(dir);
            }
            if let Ok(line) = serde_json::to_string(&ev) {
                let _ = std::fs::create_dir_all(dir);
                if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join(log_file_name(ev.ts))) {
                    let _ = writeln!(f, "{line}");
                }
            }
        }
        let mut evs = self.events.lock().unwrap_or_else(|e| e.into_inner());
        evs.push_back(ev);
        while evs.len() > MAX_EVENTS {
            evs.pop_front();
        }
    }

    pub fn set_mode(&self, m: Mode) {
        *self.mode.write().unwrap_or_else(|e| e.into_inner()) = m;
        self.save();
    }

    pub fn add_allow(&self, host: &str) -> Result<(), String> {
        if !valid_allow_entry(host) {
            return Err(crate::ui_lang::tr("行き先の名前として読めませんでした（例：api.example.com）", "That doesn't look like a destination name (e.g. api.example.com)"));
        }
        let h = normalize_host(host);
        {
            let mut a = self.allow.write().unwrap_or_else(|e| e.into_inner());
            if !a.iter().any(|x| normalize_host(x) == h) {
                a.push(h);
            }
        }
        self.save();
        Ok(())
    }

    pub fn remove_allow(&self, host: &str) {
        let h = normalize_host(host);
        self.allow.write().unwrap_or_else(|e| e.into_inner()).retain(|x| normalize_host(x) != h);
        self.save();
    }

    pub fn reset_allow(&self) {
        *self.allow.write().unwrap_or_else(|e| e.into_inner()) = DEFAULT_ALLOW.iter().map(|s| s.to_string()).collect();
        self.save();
    }

    pub fn clear(&self) {
        self.events.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.hosts.lock().unwrap_or_else(|e| e.into_inner()).clear();
        // 部屋の記録は部屋の時計で付くので、境界も部屋の時計で引く（部屋が止まっていれば PC の時計）
        let at = crate::vm::room_now_ms().unwrap_or_else(now_ms);
        self.cleared_at.store(at, std::sync::atomic::Ordering::Relaxed);
    }
}

// ---------------- 中継本体 ----------------

async fn read_head(stream: &mut TcpStream) -> std::io::Result<Option<(String, Vec<u8>)>> {
    let mut buf = Vec::with_capacity(2048);
    let mut tmp = [0u8; 2048];
    loop {
        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            return Ok(None);
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..pos + 4]).to_string();
            let rest = buf[pos + 4..].to_vec();
            return Ok(Some((head, rest)));
        }
        if buf.len() > 64 * 1024 {
            return Ok(None);
        }
    }
}

fn blocked_body(host: &str) -> String {
    // AI が読んで利用者に伝える文。どちらの言語の利用者にも伝わるよう、日本語と英語を両方書く
    let msg = format!(
        "UNICREW: {host} への通信は止めています。UNICREW の「ファイル」メニュー →「AIの守り」の一覧で、この行き先を「通す」にすると使えます。\n\
         UNICREW: connections to {host} are blocked. Allow this destination in UNICREW under File > AI safety.\n"
    );
    format!(
        "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{msg}",
        msg.len()
    )
}

async fn handle(st: Arc<EgressState>, mut client: TcpStream) {
    let started = std::time::Instant::now();
    let head = match tokio::time::timeout(Duration::from_secs(30), read_head(&mut client)).await {
        Ok(Ok(Some(h))) => h,
        _ => return,
    };
    let (raw, rest) = head;
    let Some(req) = parse_head(&raw) else {
        let _ = client.write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n").await;
        return;
    };
    let tag = tag_from_headers(&req.headers);
    let is_connect = req.method.eq_ignore_ascii_case("CONNECT");
    let parsed = if is_connect {
        split_connect_target(&req.target).map(|(h, p)| (h, p, String::new()))
    } else {
        split_absolute_url(&req.target)
    };
    let Some((host, port, path)) = parsed else {
        let _ = client.write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n").await;
        return;
    };
    let host = normalize_host(&host);
    let mut ev = EgressEvent { ts: 0, tag, host: host.clone(), port, allowed: true, sent: 0, received: 0, duration_ms: 0, note: None };

    if !st.decide(&host) {
        let _ = client.write_all(blocked_body(&host).as_bytes()).await;
        ev.allowed = false;
        ev.ts = now_ms();
        ev.note = Some("通してよい行き先に入っていないため止めました".into());
        st.record(ev);
        return;
    }

    let upstream = tokio::time::timeout(Duration::from_secs(15), TcpStream::connect((host.as_str(), port))).await;
    let mut upstream = match upstream {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => {
            let _ = client.write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n").await;
            ev.ts = now_ms();
            ev.note = Some(format!("相手につながりませんでした（{}）", e.kind()));
            ev.duration_ms = started.elapsed().as_millis() as u64;
            st.record(ev);
            return;
        }
        Err(_) => {
            let _ = client.write_all(b"HTTP/1.1 504 Gateway Timeout\r\nConnection: close\r\n\r\n").await;
            ev.ts = now_ms();
            ev.note = Some("相手が15秒たっても応えませんでした".into());
            ev.duration_ms = started.elapsed().as_millis() as u64;
            st.record(ev);
            return;
        }
    };
    let _ = upstream.set_nodelay(true);
    let _ = client.set_nodelay(true);

    let mut sent_extra = 0u64;
    if is_connect {
        if client.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").await.is_err() {
            return;
        }
        if !rest.is_empty() {
            if upstream.write_all(&rest).await.is_err() {
                return;
            }
            sent_extra = rest.len() as u64;
        }
    } else {
        let fwd = forward_head(&req, &path);
        if upstream.write_all(fwd.as_bytes()).await.is_err() {
            return;
        }
        sent_extra = fwd.len() as u64;
        if !rest.is_empty() {
            if upstream.write_all(&rest).await.is_err() {
                return;
            }
            sent_extra += rest.len() as u64;
        }
    }
    let (up, down) = tokio::io::copy_bidirectional(&mut client, &mut upstream).await.unwrap_or((0, 0));
    ev.sent = up + sent_extra;
    ev.received = down;
    ev.ts = now_ms();
    ev.duration_ms = started.elapsed().as_millis() as u64;
    st.record(ev);
}

async fn serve(st: Arc<EgressState>, listener: TcpListener) {
    loop {
        match listener.accept().await {
            Ok((sock, _)) => {
                tokio::spawn(handle(st.clone(), sock));
            }
            Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
        }
    }
}

static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();

fn runtime() -> &'static tokio::runtime::Runtime {
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("unicrew-egress")
            .enable_all()
            .build()
            .expect("egress runtime")
    })
}

/// 中継を立てる（その口で待ち受ける）。
pub fn spawn_listener(st: Arc<EgressState>, addr: SocketAddr) -> std::io::Result<u16> {
    let std_l = StdTcpListener::bind(addr)?;
    std_l.set_nonblocking(true)?;
    let port = std_l.local_addr()?.port();
    let rt = runtime();
    let _guard = rt.enter();
    let l = TcpListener::from_std(std_l)?;
    rt.spawn(serve(st, l));
    Ok(port)
}

/// 中継の宛先（名札つき）。子プロセスの環境変数に入れる値。
pub fn proxy_url(port: u16, tag: &str) -> String {
    format!("http://{tag}:x@127.0.0.1:{port}")
}

/// 起動する道具の名前から名札を決める（claude.exe → claude、パス付きでも最後の名前だけ見る）。
pub fn tag_for_program(program: &str) -> String {
    let base = program.rsplit(['/', '\\']).next().unwrap_or(program).to_ascii_lowercase();
    let base = base.trim_end_matches(".exe").trim_end_matches(".cmd").trim_end_matches(".ps1").trim_end_matches(".bat");
    if let Some(k) = AI_PROGRAMS.iter().find(|k| base == **k || base.starts_with(&format!("{k}-"))) {
        return k.to_string();
    }
    match base {
        "pwsh" | "powershell" | "cmd" | "bash" | "zsh" | "sh" | "fish" => "terminal".into(),
        _ => "other".into(),
    }
}

/// AI の道具を起動するときに渡す中継の宛先。AI でない道具と、中継が動いていないときは無し。
pub fn ai_proxy(program: &str) -> Option<String> {
    let st = state().filter(|s| s.disabled_reason.is_none() && s.port != 0)?;
    let tag = tag_for_program(program);
    AI_PROGRAMS.contains(&tag.as_str()).then(|| proxy_url(st.port, &tag))
}

/// UNICREW より長く動くアプリ（外部のエディタなど）には中継を引き継がせない。
/// 引き継ぐと、UNICREW を閉じたあとに消えた番号へつなぎに行き、そのアプリの通信が全部失敗する。
pub fn detach_env(cmd: &mut std::process::Command) {
    if !state().is_some_and(|s| s.disabled_reason.is_none() && s.port != 0) {
        return;
    }
    detach(cmd, BEFORE.get());
}

/// UNICREW の外のアプリ（ファイル管理・既定のアプリ）を、中継を引き継がせずに立ち上げる。
pub fn spawn_outside(mut cmd: std::process::Command) -> std::io::Result<()> {
    use std::process::Stdio;
    detach_env(&mut cmd);
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    // 終わった処理を残さない（Mac・Linux では待たないと一覧に残り続ける）。
    std::thread::spawn(move || child.wait());
    Ok(())
}

fn detach(cmd: &mut std::process::Command, before: Option<&Before>) {
    for key in PROXY_VARS {
        cmd.env_remove(key);
    }
    let saved = before.map(|b| b.as_slice()).unwrap_or(&[]);
    for key in OVERWRITTEN {
        match saved.iter().find(|(name, _)| name == key) {
            Some((_, value)) => cmd.env(key, value),
            None => cmd.env_remove(key),
        };
    }
}

/// 中継を立てるときに上書きする変数。利用者が入れていた値は控えておく。
const OVERWRITTEN: &[&str] = &["NO_PROXY", "no_proxy", "NODE_USE_ENV_PROXY"];
type Before = Vec<(&'static str, std::ffi::OsString)>;
static BEFORE: OnceLock<Before> = OnceLock::new();

/// AI の起動時に中継を渡すプログラム。登録数は別に持たない。
const AI_PROGRAMS: &[&str] = &[
    "claude", "codex", "gemini", "cursor-agent", "goose", "opencode", "qwen", "kimi", "kiro", "grok", "pi", "muse", "fx", "ollama", "agy",
];

/// 端末と自己試験も記録できるが、AI として中継を渡す対象にはしない。
fn known_tag(tag: &str) -> bool {
    matches!(tag, "terminal" | "selftest") || AI_PROGRAMS.contains(&tag)
}

pub const PROXY_VARS: &[&str] = &["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"];
/// すでに中継があるかを見る変数（ALL_PROXY だけで会社の中継を指している PC もある）。
pub const EXISTING_PROXY_VARS: &[&str] = &["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "ALL_PROXY", "all_proxy"];

/// 記録の置き場（%APPDATA%/jp.unilinks.unicrew/ai-traffic）。
pub fn log_dir() -> Option<PathBuf> {
    dirs::data_dir().map(|d| d.join("jp.unilinks.unicrew").join("ai-traffic"))
}

fn prune_old_logs(dir: &PathBuf) {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    LAST_PRUNE.store(now, std::sync::atomic::Ordering::Relaxed);
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    // ファイルの更新時刻ではなく、名前の日付で決める（同じ日に追記が続くと、朝の記録が14日を超えて残るため）
    // 今日を含めて14日分を残す＝14日前の日付の分から消す
    let oldest = log_file_name(now_ms().saturating_sub(KEEP_DAYS * 86_400_000));
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if is_log_name(&name) && name <= oldest {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// 記録のファイル名（YYYY-MM-DD.jsonl）か。利用者が置いた別のファイルを消さないため。
fn is_log_name(name: &str) -> bool {
    let b = name.as_bytes();
    b.len() == 16
        && name.ends_with(".jsonl")
        && b[4] == b'-'
        && b[7] == b'-'
        && [0, 1, 2, 3, 5, 6, 8, 9].iter().all(|&i| b[i].is_ascii_digit())
        && (1..=12).contains(&name[5..7].parse::<u32>().unwrap_or(0))
        && (1..=31).contains(&name[8..10].parse::<u32>().unwrap_or(0))
}

/// 試験用：記録をどこにも書かない関所の状態だけを用意する（利用者の記録フォルダに触らない）。
#[cfg(test)]
pub fn init_for_test() {
    let _ = STATE.set(Arc::new(EgressState::new(0, Some("試験".into()), None)));
}

/// UNICREW 自身が作る中継の値（`proxy_url` の形＝`http://<名札>:x@127.0.0.1:<番号>`）か。
#[cfg(test)]
fn is_own_proxy_value(v: &str) -> bool {
    own_proxy_port(v).is_some()
}

/// 自分の形なら番号を返す。
fn own_proxy_port(v: &str) -> Option<u16> {
    let rest = v.trim().strip_prefix("http://")?;
    let (tag, rest) = rest.split_once(":x@127.0.0.1:")?;
    if !(tag == "other" || known_tag(tag)) {
        return None;
    }
    let port = rest.trim_end_matches('/').parse::<u16>().ok()?;
    (port != 0).then_some(port)
}

/// 中継の変数が「全部」自分の形なら消す（新しく自分の中継を立てるため）。1つでも別の値があれば何もしない。
/// 🚨 番号が生きているかでは決めない。自動更新の再起動では、新しいアプリの起動時に古いアプリがまだ
///    生きていることがあり、「生きているから残す」とすると古いアプリが終わった瞬間に全部つながらなくなる
///    （監査 第2回）。形が UNICREW と完全に同じ会社の中継（名札:x@127.0.0.1）だけは見分けられない＝受け入れる。
fn clear_own_leftover_proxy_vars() {
    let vals: Vec<String> = EXISTING_PROXY_VARS.iter().filter_map(|k| std::env::var(k).ok()).filter(|v| !v.trim().is_empty()).collect();
    if vals.is_empty() || !vals.iter().all(|v| own_proxy_port(v).is_some()) {
        return;
    }
    for k in EXISTING_PROXY_VARS {
        std::env::remove_var(k);
    }
}

/// アプリの起動の最初に1回だけ呼ぶ。中継を立て、子プロセスが受け継ぐ環境変数を向ける。
/// 失敗しても本体は動かす（記録しないだけ）。
pub fn init() {
    if STATE.get().is_some() {
        return;
    }
    // 前の UNICREW が向けた変数の残り（自動更新の再起動は古いアプリが新しいアプリを起動するので受け継ぐ）は、
    // もう誰も待っていない番号を指している。会社の中継と見なすと AI が全部 ECONNREFUSED で動かなくなる
    // （2026-12-07 実測・0.9.1→0.9.2 の更新直後）。自分の形の値だけなら消して、改めて中継を立てる。
    clear_own_leftover_proxy_vars();
    // 会社などの中継がすでにある PC では触らない（通信を壊さないことを優先）
    let existing = EXISTING_PROXY_VARS.iter().find_map(|k| std::env::var(k).ok().filter(|v| !v.trim().is_empty()));
    let dir = log_dir();
    if let Some(d) = &dir {
        prune_old_logs(d);
        // 中継が動いていない（会社のプロキシがある・開けなかった）ときも、1時間ごとに古い記録を片付ける
        let d = d.clone();
        let _ = std::thread::Builder::new().name("egress-prune".into()).spawn(move || loop {
            std::thread::sleep(Duration::from_secs(3600));
            prune_old_logs(&d);
        });
    }
    if existing.is_some() {
        let _ = STATE.set(Arc::new(EgressState::new(
            0,
            Some("この PC にはすでに別の通信の中継（会社のプロキシなど）が設定されているため、通信を壊さないよう記録していません".into()),
            dir,
        )));
        return;
    }
    start_with_env(dir);
}

fn start_with_env(dir: Option<PathBuf>) {
    // まず番号を決めて口を開き、その番号を持った状態を作ってから中継を回す
    let std_l = match StdTcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))) {
        Ok(l) => l,
        Err(e) => {
            let _ = STATE.set(Arc::new(EgressState::new(0, Some(format!("中継を開けませんでした（{}）", e.kind())), dir)));
            return;
        }
    };
    let port = match std_l.local_addr() {
        Ok(a) => a.port(),
        Err(_) => 0,
    };
    let fail = |dir: Option<PathBuf>| {
        let _ = STATE.set(Arc::new(EgressState::new(0, Some("中継を開けませんでした".into()), dir)));
    };
    if std_l.set_nonblocking(true).is_err() {
        return fail(dir);
    }
    let rt = runtime();
    let _guard = rt.enter();
    let l = match TcpListener::from_std(std_l) {
        Ok(l) => l,
        Err(_) => return fail(dir),
    };
    let st = Arc::new(EgressState::new(port, None, dir));
    rt.spawn(serve(st.clone(), l));
    let url = proxy_url(port, "other");
    for k in PROXY_VARS {
        std::env::set_var(k, &url);
    }
    let _ = BEFORE.set(OVERWRITTEN.iter().filter_map(|key| Some((*key, std::env::var_os(key)?))).collect());
    let no = "localhost,127.0.0.1,::1";
    std::env::set_var("NO_PROXY", no);
    std::env::set_var("no_proxy", no);
    // Node 24 以降の fetch にも環境変数の中継を使わせる
    std::env::set_var("NODE_USE_ENV_PROXY", "1");
    let _ = STATE.set(st);
}

// ---------------- 画面へ ----------------

#[derive(Serialize)]
pub struct EgressOverview {
    pub running: bool,
    pub disabled_reason: Option<String>,
    pub port: u16,
    pub mode: Mode,
    pub allow: Vec<String>,
    /// 部屋の AI に使わせる社内の行き先
    pub lan: Vec<String>,
    pub hosts: Vec<HostStat>,
    pub recent: Vec<EgressEvent>,
    pub log_dir: Option<String>,
}

/// 記録の列を行き先ごとにまとめる。
/// 部屋の関所が、決め方に関係なく止めた記録か（room_proxy.py の note の書き出しで見分ける）
pub fn is_fixed_block(ev: &EgressEvent) -> bool {
    // 新しい書き方の理由だけで判定する（古い版の「PC の中への通信か、名前を引けない…」は一時的な失敗も含むので数えない）
    !ev.allowed && ev.note.as_deref() == Some("PC の中への通信なので止めました")
}

/// 部屋の関所が「社内の番号なので」止めた記録か（room_proxy.py の note と同じ文。記録の文なので訳さない）
pub const LAN_NOTE: &str = "社内の番号なので止めました";
pub fn is_lan_block(ev: &EgressEvent) -> bool {
    !ev.allowed && ev.note.as_deref() == Some(LAN_NOTE)
}

pub fn summarize(evs: &[EgressEvent]) -> Vec<HostStat> {
    let mut m: HashMap<(String, String), HostStat> = HashMap::new();
    for ev in evs {
        let s = m.entry((ev.tag.clone(), ev.host.clone())).or_insert_with(|| HostStat { tag: ev.tag.clone(), host: ev.host.clone(), ..Default::default() });
        s.count += 1;
        if !ev.allowed {
            s.blocked += 1;
            if is_fixed_block(ev) {
                s.fixed += 1;
            } else if is_lan_block(ev) {
                s.lan += 1;
            }
        }
        s.sent += ev.sent;
        s.received += ev.received;
        s.last_ts = s.last_ts.max(ev.ts);
    }
    m.into_values().collect()
}

/// 部屋の記録は wsl.exe で読むので、画面の動きを止めないよう裏の糸で組み立てる。
#[tauri::command]
pub async fn egress_overview() -> EgressOverview {
    tauri::async_runtime::spawn_blocking(overview_blocking).await.unwrap_or_else(|_| EgressOverview {
        running: false, disabled_reason: Some(crate::ui_lang::tr("記録を読めませんでした", "Couldn't read the log")), port: 0, mode: Mode::Record, allow: vec![], lan: vec![], hosts: vec![], recent: vec![], log_dir: None,
    })
}

fn overview_blocking() -> EgressOverview {
    let Some(st) = state() else {
        return EgressOverview { running: false, disabled_reason: Some(crate::ui_lang::tr("まだ準備中です", "Still starting")), port: 0, mode: Mode::Record, allow: vec![], lan: vec![], hosts: vec![], recent: vec![], log_dir: None };
    };
    // 通信が無い日・記録を切った後でも、画面を開いたときに古い記録を片付ける
    if let Some(dir) = &st.dir {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        if now.saturating_sub(LAST_PRUNE.load(std::sync::atomic::Ordering::Relaxed)) > 3600 {
            prune_old_logs(dir);
        }
    }
    let mut hosts: Vec<HostStat> = st.hosts.lock().unwrap_or_else(|e| e.into_inner()).values().cloned().collect();
    let mut recent: Vec<EgressEvent> = st.events.lock().unwrap_or_else(|e| e.into_inner()).iter().rev().take(200).cloned().collect();
    // AI 専用の部屋の関所の記録（今日と昨日）を足す
    let cut = st.cleared_at.load(std::sync::atomic::Ordering::Relaxed);
    let room: Vec<EgressEvent> = crate::vm::room_events().into_iter().filter(|e| e.ts > cut).collect();
    if !room.is_empty() {
        hosts.extend(summarize(&room));
        recent.extend(room.iter().rev().take(200).cloned());
        recent.sort_by(|a, b| b.ts.cmp(&a.ts));
        recent.truncate(200);
    }
    // 画面にも14日より前の記録は出さない（ファイルを消したあとも、メモリに残っていたため）
    let keep_from = now_ms().saturating_sub(KEEP_DAYS * 86_400_000);
    hosts.retain(|h| h.last_ts >= keep_from);
    recent.retain(|e| e.ts >= keep_from);
    hosts.sort_by(|a, b| b.last_ts.cmp(&a.last_ts));
    let lan = st.lan_list();
    for h in hosts.iter_mut() {
        h.lan_via = lan_via(&h.host, &lan);
    }
    EgressOverview {
        running: st.disabled_reason.is_none() && st.port != 0,
        disabled_reason: st.disabled_reason.as_deref().map(reason_text),
        port: st.port,
        mode: st.mode(),
        allow: st.allow_list(),
        lan,
        hosts,
        recent,
        log_dir: st.dir.as_ref().map(|d| d.to_string_lossy().to_string()),
    }
}

fn not_ready() -> String {
    crate::ui_lang::tr("まだ準備中です", "Still starting")
}

/// 動かしていない理由を画面の言語で出す（理由は起動の最初に、言語が届く前に決まるので、ここで訳す）
fn reason_text(r: &str) -> String {
    if !crate::ui_lang::is_en() {
        return r.to_string();
    }
    if r.starts_with("この PC にはすでに別の通信の中継") {
        return "This PC already uses another proxy (such as a company proxy), so nothing is recorded to avoid breaking connections".into();
    }
    if let Some(rest) = r.strip_prefix("中継を開けませんでした") {
        return format!("Couldn't open the recorder{}", rest.replace('（', " (").replace('）', ")"));
    }
    r.to_string()
}

/// 決め方を変えたあと、部屋を使っていれば部屋にも渡して、渡せたかを返す（wsl.exe を待つので裏の糸で）。
async fn apply_to_room() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(crate::vm::push_if_in_use).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn egress_set_mode(mode: Mode) -> Result<(), String> {
    let st = state().ok_or_else(not_ready)?;
    st.set_mode(mode);
    apply_to_room().await
}

#[tauri::command]
pub async fn egress_allow_host(host: String) -> Result<(), String> {
    state().ok_or_else(not_ready)?.add_allow(&host)?;
    apply_to_room().await
}

#[tauri::command]
pub async fn egress_remove_host(host: String) -> Result<(), String> {
    state().ok_or_else(not_ready)?.remove_allow(&host);
    apply_to_room().await
}

/// 社内の行き先を足す（部屋の AI だけに効く）
#[tauri::command]
pub async fn egress_lan_add(entry: String) -> Result<(), String> {
    state().ok_or_else(not_ready)?.add_lan(&entry)?;
    apply_to_room().await
}

#[tauri::command]
pub async fn egress_lan_remove(entry: String) -> Result<(), String> {
    state().ok_or_else(not_ready)?.remove_lan(&entry);
    apply_to_room().await
}

#[tauri::command]
pub async fn egress_reset_allow() -> Result<(), String> {
    state().ok_or_else(not_ready)?.reset_allow();
    apply_to_room().await
}

/// 部屋の時計を wsl.exe で読むので、画面を止めないよう裏の糸で動かす。
#[tauri::command]
pub async fn egress_clear() -> Result<(), String> {
    let st = state().ok_or_else(not_ready)?;
    tauri::async_runtime::spawn_blocking(move || st.clear()).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn prune_keeps_14_days_and_only_log_names() {
        // 今日を含めて14日分だけ残し、記録の名前でないファイルは消さない（監査7回目）
        let d = std::env::temp_dir().join(format!("unicrew-prune-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&d);
        let day = |n: u64| log_file_name(now_ms() - n * 86_400_000);
        for n in [0u64, 13, 14, 20] {
            std::fs::write(d.join(day(n)), "{}").unwrap();
        }
        for f in ["000-backup.jsonl", "notes.jsonl", "2026-13-01.jsonl"] {
            std::fs::write(d.join(f), "x").unwrap();
        }
        prune_old_logs(&d);
        assert!(d.join(day(0)).exists() && d.join(day(13)).exists());
        assert!(!d.join(day(14)).exists() && !d.join(day(20)).exists());
        for f in ["000-backup.jsonl", "notes.jsonl", "2026-13-01.jsonl"] {
            assert!(d.join(f).exists(), "{f}");
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    use super::*;

    #[test]
    fn own_proxy_value_is_recognized_and_company_proxy_is_not() {
        // 自分の形（前の UNICREW の残り）は消してよい
        assert!(is_own_proxy_value(&proxy_url(51234, "other")));
        assert!(is_own_proxy_value(&proxy_url(1, "claude")));
        assert!(is_own_proxy_value("http://codex:x@127.0.0.1:60000/"));
        // 会社の中継・形の違うものは残す（壊さない）
        for v in [
            "http://proxy.example.co.jp:8080",
            "http://127.0.0.1:8080",
            "http://user:x@127.0.0.1:8080",
            "http://other:x@10.0.0.1:8080",
            "http://other:x@127.0.0.1:",
            "http://other:x@127.0.0.1:99999",
            "socks5://other:x@127.0.0.1:1080",
        ] {
            assert!(!is_own_proxy_value(v), "{v}");
        }
    }

    fn allow(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn allow_matches_domain_and_subdomain_only() {
        let a = allow(&["anthropic.com"]);
        assert!(host_allowed("api.anthropic.com", &a));
        assert!(host_allowed("ANTHROPIC.COM.", &a));
        assert!(!host_allowed("evilanthropic.com", &a));
        assert!(!host_allowed("anthropic.com.evil.io", &a));
        assert!(host_allowed("localhost", &[]));
    }

    #[test]
    fn lan_entries_only_internal_and_not_too_wide() {
        assert_eq!(lan_entry(" 10.0.5.20 ").unwrap(), "10.0.5.20");
        assert_eq!(lan_entry("192.168.1.0/24").unwrap(), "192.168.1.0/24");
        assert_eq!(lan_entry("172.20.0.0/16").unwrap(), "172.20.0.0/16");
        assert_eq!(lan_entry("100.101.1.2").unwrap(), "100.101.1.2");
        assert_eq!(lan_entry("Git.Corp.Example.").unwrap(), "git.corp.example");
        assert_eq!(lan_entry("fd00::5").unwrap(), "fd00::5");
        // PC 自身・使ってはいけない番号・外の番号・広すぎる範囲・名前でないもの
        for bad in ["127.0.0.1", "169.254.169.254", "8.8.8.8", "10.0.0.0/8", "172.15.0.1", "172.32.0.1", "::1", "fe80::1",
            "localhost", "a.localhost", "intranet", "", "10.0.5.0/33", "10.0.5.0/x", "git corp.example", "http://10.0.0.1"] {
            assert!(lan_entry(bad).is_err(), "{bad} を社内の行き先にしてはいけない");
        }
    }

    #[test]
    fn lan_blocks_are_counted_apart_from_fixed() {
        let ev = |note: &str| EgressEvent { ts: 1, tag: "room-codex".into(), host: "10.0.5.20".into(), port: 443, allowed: false, sent: 0, received: 0, duration_ms: 0, note: Some(note.into()) };
        let v = summarize(&[ev(LAN_NOTE), ev(LAN_NOTE), ev("PC の中への通信なので止めました")]);
        assert_eq!((v[0].blocked, v[0].lan, v[0].fixed), (3, 2, 1));
    }

    #[test]
    fn lan_via_matches_like_the_room() {
        let lan = vec!["corp.example".to_string(), "10.0.5.20".to_string(), "192.168.10.0/24".to_string()];
        assert_eq!(lan_via("wiki.corp.example", &lan), vec!["corp.example"]);
        assert_eq!(lan_via("CORP.example.", &lan), vec!["corp.example"]);
        assert!(lan_via("evilcorp.example", &lan).is_empty());
        assert_eq!(lan_via("10.0.5.20", &lan), vec!["10.0.5.20"]);
        assert_eq!(lan_via("192.168.10.77", &lan), vec!["192.168.10.0/24"]);
        assert!(lan_via("192.168.11.1", &lan).is_empty());
        assert!(lan_entry("git.corp.example:8443").is_err(), "ポート付きは部屋で捨てられるので、足す時点で断る");
        assert!(lan_entry("10.0.5.20:8080").is_err());
        let c: SavedConfig = serde_json::from_str(r#"{"mode":"allowlist","allow":[],"lan":null}"#).unwrap();
        assert_eq!(c.mode, Mode::Allowlist, "lan が壊れていても決め方は残す");
        let c: SavedConfig = serde_json::from_str(r#"{"mode":"allowlist","allow":["a.example"],"lan":[5,"corp.example"]}"#).unwrap();
        assert_eq!(c.lan, vec!["corp.example"]);
    }

    #[test]
    fn pc_addrs_does_not_panic() {
        let _ = pc_addrs();
    }

    #[test]
    fn allow_entry_validation() {
        assert!(valid_allow_entry("api.example.com"));
        assert!(!valid_allow_entry(""));
        assert!(!valid_allow_entry("a b.com"));
        assert!(!valid_allow_entry("example.com/path"));
        assert!(!valid_allow_entry(".example.com"));
    }

    #[test]
    fn parse_connect_and_absolute() {
        let h = parse_head("CONNECT api.openai.com:443 HTTP/1.1\r\nHost: api.openai.com:443\r\n\r\n").unwrap();
        assert_eq!(h.method, "CONNECT");
        assert_eq!(split_host_port(&h.target, 443), Some(("api.openai.com".into(), 443)));
        assert_eq!(split_host_port("[::1]:8080", 443), Some(("::1".into(), 8080)));
        assert_eq!(split_host_port("example.com", 443), Some(("example.com".into(), 443)));
        assert_eq!(split_absolute_url("http://example.com:8080/a?b=1"), Some(("example.com".into(), 8080, "/a?b=1".into())));
        assert_eq!(split_absolute_url("http://u:p@example.com"), Some(("example.com".into(), 80, "/".into())));
        assert!(split_absolute_url("https://example.com/").is_none());
        // 道を省いたクエリを行き先に混ぜない
        assert_eq!(split_absolute_url("http://example.com?token=AUDIT_SECRET"), Some(("example.com".into(), 80, "/?token=AUDIT_SECRET".into())));
        assert!(split_absolute_url("http://exa mple.com/").is_none());
        assert!(parse_head("garbage").is_none());
    }

    #[test]
    fn tag_is_read_from_basic_auth() {
        use base64::Engine as _;
        let v = format!("Basic {}", base64::engine::general_purpose::STANDARD.encode("claude:x"));
        assert_eq!(tag_from_headers(&[("Proxy-Authorization".into(), v)]), "claude");
        let bad = format!("Basic {}", base64::engine::general_purpose::STANDARD.encode("<script>:x"));
        assert_eq!(tag_from_headers(&[("Proxy-Authorization".into(), bad)]), "other");
        // 名札に秘密を入れられても記録に残さない
        let secret = format!("Basic {}", base64::engine::general_purpose::STANDARD.encode("sk_live_audit_secret:x"));
        assert_eq!(tag_from_headers(&[("Proxy-Authorization".into(), secret)]), "other");
        assert_eq!(tag_from_headers(&[]), "other");
    }

    #[test]
    fn tag_for_program_names() {
        assert_eq!(tag_for_program("C:\\Users\\foo\\AppData\\Roaming\\npm\\claude.cmd"), "claude");
        assert_eq!(tag_for_program("/usr/local/bin/codex"), "codex");
        assert_eq!(tag_for_program("pwsh.exe"), "terminal");
        assert_eq!(tag_for_program("python"), "other");
    }

    #[test]
    fn forward_head_drops_proxy_headers() {
        let h = parse_head("GET http://e.com/x HTTP/1.1\r\nHost: e.com\r\nProxy-Authorization: Basic abc\r\nProxy-Connection: keep-alive\r\nConnection: keep-alive\r\n\r\n").unwrap();
        let f = forward_head(&h, "/x");
        assert!(f.starts_with("GET /x HTTP/1.1\r\n"));
        assert!(!f.to_ascii_lowercase().contains("proxy-"));
        assert!(f.ends_with("Connection: close\r\n\r\n"));
    }

    #[test]
    fn civil_dates() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(20_454), (2026, 1, 1));
        // 2026-12-04T15:00:00Z は日本時間で 12-05
        assert_eq!(log_file_name(1_796_396_400_000), "2026-12-05.jsonl");
    }

    #[test]
    fn record_mode_and_allowlist_decide() {
        let st = EgressState::new(1, None, None);
        assert_eq!(st.mode(), Mode::Record);
        assert!(st.decide("anything.example"));
        st.set_mode(Mode::Allowlist);
        assert!(st.decide("api.anthropic.com"));
        assert!(!st.decide("anything.example"));
        st.add_allow("anything.example").unwrap();
        assert!(st.decide("anything.example"));
        st.remove_allow("anything.example");
        assert!(!st.decide("anything.example"));
        assert!(st.add_allow("bad host").is_err());
    }

    #[test]
    fn record_keeps_stats_and_off_keeps_nothing() {
        let st = EgressState::new(1, None, None);
        let ev = |host: &str, allowed: bool| EgressEvent { ts: 10, tag: "claude".into(), host: host.into(), port: 443, allowed, sent: 5, received: 7, duration_ms: 1, note: None };
        st.record(ev("a.com", true));
        st.record(ev("a.com", false));
        let o = st.hosts.lock().unwrap().get(&("claude".into(), "a.com".into())).cloned().unwrap();
        assert_eq!((o.count, o.blocked, o.sent, o.received), (2, 1, 10, 14));
        st.set_mode(Mode::Off);
        st.record(ev("b.com", true));
        assert!(st.hosts.lock().unwrap().get(&("claude".into(), "b.com".into())).is_none());
    }

    /// 本物の中継を立て、CONNECT で手元の相手につなぎ、量が記録されることと、止める決め方で 403 になることを確かめる。
    #[test]
    fn proxy_end_to_end_connect_and_block() {
        use std::io::{Read, Write};
        use std::net::TcpStream as S;
        // 手元の相手（受けた物をそのまま返す）
        let echo = StdTcpListener::bind("127.0.0.1:0").unwrap();
        let echo_port = echo.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for s in echo.incoming().flatten() {
                let mut s = s;
                let mut b = [0u8; 5];
                if s.read_exact(&mut b).is_ok() {
                    let _ = s.write_all(&b);
                }
            }
        });
        let st = Arc::new(EgressState::new(0, None, None));
        let port = spawn_listener(st.clone(), SocketAddr::from(([127, 0, 0, 1], 0))).unwrap();
        // 1) 記録だけ：通る
        let mut c = S::connect(("127.0.0.1", port)).unwrap();
        use base64::Engine as _;
        let auth = base64::engine::general_purpose::STANDARD.encode("codex:x");
        write!(c, "CONNECT 127.0.0.1:{echo_port} HTTP/1.1\r\nProxy-Authorization: Basic {auth}\r\n\r\n").unwrap();
        let mut resp = [0u8; 39];
        c.read_exact(&mut resp).unwrap();
        assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 200"));
        c.write_all(b"hello").unwrap();
        let mut back = [0u8; 5];
        c.read_exact(&mut back).unwrap();
        assert_eq!(&back, b"hello");
        drop(c);
        // 2) 決めた行き先だけ：127.0.0.1 は手元なので通る。example.invalid は止まる
        st.set_mode(Mode::Allowlist);
        let mut c = S::connect(("127.0.0.1", port)).unwrap();
        write!(c, "CONNECT blocked.example:443 HTTP/1.1\r\n\r\n").unwrap();
        let mut s = String::new();
        c.read_to_string(&mut s).unwrap();
        assert!(s.starts_with("HTTP/1.1 403"), "{s}");
        // 記録が付くまで少し待つ
        for _ in 0..50 {
            if st.hosts.lock().unwrap().len() >= 2 {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let hosts = st.hosts.lock().unwrap().clone();
        let ok = hosts.get(&("codex".into(), "127.0.0.1".into())).expect("通した記録");
        assert_eq!(ok.count, 1);
        assert!(ok.sent >= 5 && ok.received >= 5);
        let ng = hosts.get(&("other".into(), "blocked.example".into())).expect("止めた記録");
        assert_eq!(ng.blocked, 1);
    }

    #[test]
    fn connect_target_rejects_secret_chars() {
        assert_eq!(split_connect_target("example.com:443"), Some(("example.com".into(), 443)));
        assert_eq!(split_connect_target("[::1]:8443"), Some(("::1".into(), 8443)));
        assert_eq!(split_connect_target("example.com?token=audit_secret_42:443"), None);
        assert_eq!(split_connect_target("user:pw@example.com:443"), None);
        assert_eq!(split_connect_target(""), None);
    }


    #[test]
    fn fixed_blocks_are_counted_apart() {
        let ev = |allowed: bool, note: Option<&str>| EgressEvent { ts: 1, tag: "room-claude".into(), host: "192.168.1.20".into(), port: 80, allowed, sent: 0, received: 0, duration_ms: 0, note: note.map(String::from) };
        let v = summarize(&[ev(false, Some("PC の中への通信なので止めました")), ev(false, Some("通してよい行き先に入っていないため止めました")), ev(false, Some("名前を引けないか、PC の中を指す行き先なので止めました")), ev(true, None)]);
        assert_eq!(v.len(), 1);
        assert_eq!((v[0].count, v[0].blocked, v[0].fixed), (4, 3, 1));
    }


    #[test]
    fn 外のエディタには中継を渡さず_利用者の値は戻す() {
        let mut cmd = std::process::Command::new("editor");
        for key in PROXY_VARS.iter().chain(OVERWRITTEN) {
            cmd.env(key, "unicrew");
        }
        let before: Before = vec![("NO_PROXY", "company.example".into()), ("no_proxy", "company.example".into())];
        detach(&mut cmd, Some(&before));
        for (key, value) in cmd.get_envs() {
            assert_ne!(value, Some(std::ffi::OsStr::new("unicrew")), "{key:?}");
        }
        assert!(cmd.get_envs().any(|(key, value)| key.eq_ignore_ascii_case("NO_PROXY") && value == Some(std::ffi::OsStr::new("company.example"))));
    }

    /// どの OS の枝も書き忘れないよう、外のアプリの起動は spawn_outside だけで行う（open は OS に直接渡す口）。
    #[test]
    fn ファイル管理アプリの起動は全部_中継を外す口を通る() {
        let source = include_str!("lib.rs");
        let body = source.split("async fn reveal_in_file_manager").nth(1).unwrap().split("\n}").next().unwrap();
        assert_eq!(body.matches("Command::new(").count(), 3);
        assert_eq!(body.matches("egress::spawn_outside(cmd)").count(), 3);
        assert!(!body.contains(".spawn()"));
    }

    #[test]
    fn ai_programs_and_record_only_tags_stay_separate() {
        for (program, expected) in [
            ("fx.exe", "fx"), ("ollama", "ollama"), ("AGY.CMD", "agy"),
            ("kiro-cli", "kiro"), ("codex-acp", "codex"), ("cursor-agent.cmd", "cursor-agent"),
            ("pi", "pi"), ("muse", "muse"),
        ] {
            assert_eq!(tag_for_program(program), expected);
            assert!(AI_PROGRAMS.contains(&expected) && known_tag(expected));
        }
        for name in ["terminal", "selftest"] {
            assert!(known_tag(name) && !AI_PROGRAMS.contains(&name));
            assert_eq!(tag_for_program(name), "other");
        }
        assert!(!known_tag("unknown"));
    }

    #[test]
    fn no_ai_proxy_when_the_relay_is_not_running() {
        assert!(tag_for_program("agy") == "agy" && tag_for_program("C:/x/claude.cmd") == "claude");
        assert_eq!(tag_for_program("node"), "other");
        assert!(state().is_some_and(|s| s.port != 0) || ai_proxy("claude").is_none());
    }
}
