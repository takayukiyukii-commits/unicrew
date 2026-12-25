//! 閉じた門。段2の中継との線は、開発用の環境変数があるときだけ動く（配布版では、環境変数があっても動かさない）。
//!
//! - `UNICREW_REMOTE_RELAY_DEV_URL`：行き先。`ws://127.0.0.1:<番号>/pc` の形だけを受け付ける（ほかの宛先・`localhost`・`wss://` は断る）。
//!   つなぐときは、その先に PC の番号を付ける（`/pc/<PC の番号>`。付けるのは `line`）。
//! - `UNICREW_REMOTE_RELAY_DEV_TICKET`：手元の中継が出した PC 用の札（試験用の合成の鍵で署名したもの）。値は記録・画面に出さない。
//! - `UNICREW_REMOTE_RELAY_DEV_PC`：PC の番号（無ければ `pc-dev`）。
//! - `UNICREW_REMOTE_RELAY_DEV_DEVICES`：登録する端末の Noise 静的公開鍵（base64url・32 バイト）。`,` で区切り、
//!   それぞれ `:view`（見るだけ）か `:control`（操作も）を付けられる（無ければ見るだけ）。
//! - `UNICREW_REMOTE_RELAY_DEV_INFO`：端末役が要る値（PC の番号・PC の公開鍵・いま共有中の会話の番号）を書く先（任意）。
//!   絶対の道で、名前が `.json` で終わり、`..` を含まないものだけ。秘密鍵・札は書かない。
//! - `UNICREW_REMOTE_RELAY_DEV_STATE`：本人の部屋との前後関係（当てはめた番号・世代・組織の制限・待っている登録・登録した端末の公開鍵）を
//!   起動し直しても残すファイル（任意。道の決まりは `_INFO` と同じ）。無ければ残さない（起動し直すと 0 から）。
//! - `UNICREW_REMOTE_RELAY_DEV_TICKET_FILE`：PC の札の送り元（`{"ticket": …}`。任意。道の決まりは `_INFO` と同じ）。
//!   線が 20 秒ごとと、つなぎ直す前に読み、新しい札を確かめてから使う（本番では UNIHUB の別の線）。
//! - `UNICREW_REMOTE_RELAY_DEV_HUB`：信頼の一覧と PC の札を取りに行く、手元の偽の管理（任意）。`http://127.0.0.1:<番号>` の形だけ。
//!   あれば 60 秒ごとに取りに行き、変わっていれば線へ渡す（`feed`）。`UNICREW_REMOTE_RELAY_DEV_HUB_TOKEN` は、札を取るときの合い言葉（任意・合成の値）。
//! - `UNICREW_REMOTE_RELAY_DEV_PLAN`：つないでいる PC の数と区分の、模擬の値（任意）。`{"pcs":2,"limit":3,"runner":false,"choose":false}` の形。
//!   画面の「つないでいる PC 2/3台」「RUNner 利用中・台数制限解除」を見るためだけに使う。本番の判定先にはつながない。接続を許す・断るには使わない。
//!
//! 本番の宛先は持たない（作り込まない）。URL が無ければ門は閉じたまま（線を起動しない・画面にも出さない）。

use super::pc::DeviceAccess;
use super::protocol::PcId;
use super::ticket::Trust;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::path::{Component, Path, PathBuf};
use zeroize::Zeroizing;

pub const ENV_URL: &str = "UNICREW_REMOTE_RELAY_DEV_URL";
pub const ENV_TICKET: &str = "UNICREW_REMOTE_RELAY_DEV_TICKET";
pub const ENV_PC: &str = "UNICREW_REMOTE_RELAY_DEV_PC";
pub const ENV_DEVICES: &str = "UNICREW_REMOTE_RELAY_DEV_DEVICES";
pub const ENV_INFO: &str = "UNICREW_REMOTE_RELAY_DEV_INFO";
pub const ENV_STATE: &str = "UNICREW_REMOTE_RELAY_DEV_STATE";
pub const ENV_TICKET_FILE: &str = "UNICREW_REMOTE_RELAY_DEV_TICKET_FILE";
pub const ENV_PLAN: &str = "UNICREW_REMOTE_RELAY_DEV_PLAN";
pub const ENV_HUB: &str = "UNICREW_REMOTE_RELAY_DEV_HUB";
pub const ENV_HUB_TOKEN: &str = "UNICREW_REMOTE_RELAY_DEV_HUB_TOKEN";
/// 札と本人の部屋の知らせを確かめる鍵の一覧（JWKS の JSON。公開鍵だけで秘密ではない。手元の中継の `{"op":"jwks"}` の値）
pub const ENV_TRUST: &str = "UNICREW_REMOTE_RELAY_DEV_TRUST";

/// つないでいる PC の数と区分（画面に出すだけの模擬の値）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DevPlan {
    pub pcs: u32,
    /// 上限（None＝上限なし）
    pub limit: Option<u32>,
    pub runner: bool,
    /// 使う PC を選び直す必要がある
    pub choose: bool,
}

/// 模擬の値を読む。形が合うものだけ（画面の側の `planOf` と同じ決まり）。
pub fn dev_plan(raw: &str) -> Option<DevPlan> {
    if raw.len() > 256 {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(raw).ok()?;
    let o = v.as_object()?;
    if o.len() != 4 {
        return None;
    }
    let whole = |name: &str, min: u64, max: u64| o.get(name)?.as_u64().filter(|n| (min..=max).contains(n)).map(|n| n as u32);
    let pcs = whole("pcs", 0, 1000)?;
    let runner = o.get("runner")?.as_bool()?;
    let choose = o.get("choose")?.as_bool()?;
    let limit = match o.get("limit")? {
        serde_json::Value::Null => None,
        _ => Some(whole("limit", 1, 100)?),
    };
    // RUNner 利用中は上限なし・選び直しなし。無料の扱いには上限がある
    let consistent = if runner { limit.is_none() && !choose } else { limit.is_some() };
    consistent.then_some(DevPlan { pcs, limit, runner, choose })
}

/// 門が開いたときの設定。札は落とすときに消す。値を出す `Debug` は付けない。
pub struct DevConfig {
    pub addr: SocketAddrV4,
    pub ticket: Zeroizing<String>,
    pub pc: PcId,
    pub devices: Vec<([u8; 32], DeviceAccess)>,
    /// 開発用の情報の書き先（無ければ書かない）
    pub info: Option<PathBuf>,
    /// 札と知らせを確かめる鍵の一覧（空なら端末の接続を開かない）
    pub trust: Trust,
    /// 本人の部屋との前後関係を残すファイル（無ければ残さない）
    pub state: Option<PathBuf>,
    /// PC の札の送り元（無ければ取り替えない）
    pub ticket_file: Option<PathBuf>,
    /// 手元の偽の管理（信頼の一覧と PC の札を取りに行く先）と、札を取るときの合い言葉。無ければ取りに行かない
    pub hub: Option<(SocketAddrV4, Option<Zeroizing<String>>)>,
    /// つないでいる PC の数と区分の模擬の値（無ければ画面に出さない）
    pub plan: Option<DevPlan>,
}

/// 門を開けなかった理由（値は含めない）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// 行き先が `ws://127.0.0.1:<番号>/pc` でない
    NotLocalRelay,
    /// 札が無い・形が違う
    Ticket,
    /// PC の番号の形が違う
    Pc,
    /// 端末の鍵の形が違う
    Device,
    /// 開発用の情報の書き先の形が違う
    Info,
    /// 鍵の一覧（JWKS）が読めない・使える鍵が1つも無い
    Trust,
    /// 状態を残すファイル・PC の札の送り元の道の形が違う
    Path,
    /// 手元の偽の管理の行き先が `http://127.0.0.1:<番号>` でない・合い言葉の形が違う
    Hub,
    /// 台数と区分の模擬の値の形が違う
    Plan,
}

pub enum Gate {
    /// 閉じている（配布版・環境変数が無い）
    Off,
    Refused(Refusal),
    On(DevConfig),
}

/// 行き先を読む。`ws://127.0.0.1:<1〜65535>/pc` だけ。
pub fn local_relay(url: &str) -> Option<SocketAddrV4> {
    local_port(url.strip_prefix("ws://127.0.0.1:")?.strip_suffix("/pc")?)
}

/// 手元の偽の管理の行き先を読む。`http://127.0.0.1:<1〜65535>` だけ（道・`localhost`・`https://` は断る）。
pub fn local_hub(url: &str) -> Option<SocketAddrV4> {
    local_port(url.strip_prefix("http://127.0.0.1:")?)
}

fn local_port(port: &str) -> Option<SocketAddrV4> {
    if port.is_empty() || port.len() > 5 || !port.bytes().all(|b| b.is_ascii_digit()) || port.starts_with('0') {
        return None;
    }
    let port: u16 = port.parse().ok()?;
    Some(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port))
}

fn devices(raw: &str) -> Option<Vec<([u8; 32], DeviceAccess)>> {
    let mut out = Vec::new();
    for part in raw.split(',').map(str::trim).filter(|p| !p.is_empty()) {
        let (key, access) = match part.split_once(':') {
            Some((k, "view")) => (k, DeviceAccess::View),
            Some((k, "control")) => (k, DeviceAccess::Control),
            Some(_) => return None,
            None => (part, DeviceAccess::View),
        };
        let bytes = URL_SAFE_NO_PAD.decode(key).ok()?;
        out.push((bytes.try_into().ok()?, access));
    }
    Some(out)
}

/// 開発用の情報の書き先。絶対の道で `.json` で終わり、`..` を含まないものだけ。
pub fn info_path(raw: &str) -> Option<PathBuf> {
    let p = Path::new(raw);
    let ok = raw.len() <= 1024
        && raw.trim() == raw
        && p.is_absolute()
        && p.extension().is_some_and(|e| e == "json")
        && p.components().all(|c| !matches!(c, Component::ParentDir | Component::CurDir));
    ok.then(|| p.to_path_buf())
}

/// 門を読む。`debug` は開発用の版か（配布版は `false`＝環境変数があっても閉じたまま）。
pub fn read(get: impl Fn(&str) -> Option<String>, debug: bool) -> Gate {
    if !debug {
        return Gate::Off;
    }
    let Some(url) = get(ENV_URL).filter(|u| !u.is_empty()) else { return Gate::Off };
    let Some(addr) = local_relay(&url) else { return Gate::Refused(Refusal::NotLocalRelay) };
    let ticket = match get(ENV_TICKET) {
        Some(t) if !t.is_empty() && t.len() <= 2048 && t.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')) => {
            Zeroizing::new(t)
        }
        _ => return Gate::Refused(Refusal::Ticket),
    };
    let Some(pc) = PcId::parse(&get(ENV_PC).unwrap_or_else(|| "pc-dev".into())) else { return Gate::Refused(Refusal::Pc) };
    let Some(devices) = devices(&get(ENV_DEVICES).unwrap_or_default()) else { return Gate::Refused(Refusal::Device) };
    let info = match get(ENV_INFO).filter(|v| !v.is_empty()) {
        None => None,
        Some(raw) => match info_path(&raw) {
            Some(p) => Some(p),
            None => return Gate::Refused(Refusal::Info),
        },
    };
    let path_of = |name: &str| -> Result<Option<PathBuf>, ()> {
        match get(name).filter(|v| !v.is_empty()) {
            None => Ok(None),
            Some(raw) => info_path(&raw).map(Some).ok_or(()),
        }
    };
    let (Ok(state), Ok(ticket_file)) = (path_of(ENV_STATE), path_of(ENV_TICKET_FILE)) else { return Gate::Refused(Refusal::Path) };
    // 無ければ空（線はつなぐが、端末の接続は開かない）。あるのに使える鍵が無ければ門を開けない
    let trust = match get(ENV_TRUST).filter(|v| !v.is_empty()) {
        None => Trust::default(),
        Some(raw) => match serde_json::from_str::<serde_json::Value>(&raw).map(|v| Trust::from_jwks(&v)) {
            Ok(t) if !t.is_empty() && raw.len() <= 64 * 1024 => t,
            _ => return Gate::Refused(Refusal::Trust),
        },
    };
    let hub = match get(ENV_HUB).filter(|v| !v.is_empty()) {
        None => None,
        Some(raw) => {
            let Some(at) = local_hub(&raw) else { return Gate::Refused(Refusal::Hub) };
            let token = match get(ENV_HUB_TOKEN).filter(|v| !v.is_empty()) {
                None => None,
                Some(t) if t.len() <= 256 && t.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')) => Some(Zeroizing::new(t)),
                Some(_) => return Gate::Refused(Refusal::Hub),
            };
            Some((at, token))
        }
    };
    let plan = match get(ENV_PLAN).filter(|v| !v.is_empty()) {
        None => None,
        Some(raw) => match dev_plan(&raw) {
            Some(p) => Some(p),
            None => return Gate::Refused(Refusal::Plan),
        },
    };
    Gate::On(DevConfig { addr, ticket, pc, devices, info, trust, state, ticket_file, hub, plan })
}

/// この起動の門（開発用の版で、環境変数があるときだけ開く）。
pub fn from_env() -> Gate {
    read(|k| std::env::var(k).ok(), cfg!(debug_assertions))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let m: HashMap<String, String> = pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        move |k| m.get(k).cloned()
    }

    const KEY: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

    #[test]
    fn gate_is_closed_without_the_dev_variable() {
        assert!(matches!(read(env(&[]), true), Gate::Off));
        assert!(matches!(read(env(&[(ENV_URL, "")]), true), Gate::Off));
        // 札や端末だけでは開かない
        assert!(matches!(read(env(&[(ENV_TICKET, "a.b"), (ENV_DEVICES, KEY)]), true), Gate::Off));
    }

    #[test]
    fn gate_is_closed_in_release_builds_even_with_the_variable() {
        let e = env(&[(ENV_URL, "ws://127.0.0.1:4000/pc"), (ENV_TICKET, "a.b")]);
        assert!(matches!(read(&e, true), Gate::On(_)));
        assert!(matches!(read(&e, false), Gate::Off));
    }

    #[test]
    fn gate_refuses_anything_but_the_local_relay() {
        for url in [
            "wss://127.0.0.1:4000/pc",
            "ws://localhost:4000/pc",
            "ws://[::1]:4000/pc",
            "ws://127.0.0.2:4000/pc",
            "ws://0.0.0.0:4000/pc",
            "ws://10.0.0.1:4000/pc",
            "ws://relay.example:443/pc",
            "ws://127.0.0.1.example:4000/pc",
            "ws://user@127.0.0.1:4000/pc",
            "ws://127.0.0.1:4000/ws",
            "ws://127.0.0.1:4000/pc?x=1",
            "ws://127.0.0.1:4000/pc/",
            "ws://127.0.0.1:/pc",
            "ws://127.0.0.1:0/pc",
            "ws://127.0.0.1:04000/pc",
            "ws://127.0.0.1:70000/pc",
            "ws://127.0.0.1/pc",
            " ws://127.0.0.1:4000/pc",
        ] {
            let g = read(env(&[(ENV_URL, url), (ENV_TICKET, "a.b")]), true);
            assert!(matches!(g, Gate::Refused(Refusal::NotLocalRelay)), "{url}");
        }
        let Gate::On(c) = read(env(&[(ENV_URL, "ws://127.0.0.1:4000/pc"), (ENV_TICKET, "a.b")]), true) else { panic!("開く") };
        assert_eq!(c.addr, SocketAddrV4::new(Ipv4Addr::LOCALHOST, 4000));
        assert_eq!(c.pc.as_str(), "pc-dev");
        assert!(c.devices.is_empty());
    }

    #[test]
    fn 手元の偽の管理の行き先は_127_0_0_1_の_http_だけ() {
        let with = |extra: &[(&'static str, &'static str)]| {
            let mut v = vec![(ENV_URL, "ws://127.0.0.1:4000/pc"), (ENV_TICKET, "a.b")];
            v.extend_from_slice(extra);
            read(env(&v), true)
        };
        let Gate::On(c) = with(&[]) else { panic!("開く") };
        assert!(c.hub.is_none());
        // 合い言葉だけでは、取りに行かない
        let Gate::On(c) = with(&[(ENV_HUB_TOKEN, "tok")]) else { panic!("開く") };
        assert!(c.hub.is_none());
        let Gate::On(c) = with(&[(ENV_HUB, "http://127.0.0.1:4001")]) else { panic!("開く") };
        let (at, token) = c.hub.expect("行き先");
        assert_eq!(at, SocketAddrV4::new(Ipv4Addr::LOCALHOST, 4001));
        assert!(token.is_none());
        let Gate::On(c) = with(&[(ENV_HUB, "http://127.0.0.1:4001"), (ENV_HUB_TOKEN, "tok-1_2.3")]) else { panic!("開く") };
        assert_eq!(c.hub.unwrap().1.unwrap().as_str(), "tok-1_2.3");
        for url in [
            "https://127.0.0.1:4001",
            "http://localhost:4001",
            "http://127.0.0.2:4001",
            "http://hub.uni-core.jp",
            "https://hub.uni-core.jp",
            "http://127.0.0.1.example:4001",
            "http://user@127.0.0.1:4001",
            "http://127.0.0.1:4001/",
            "http://127.0.0.1:4001/hub",
            "http://127.0.0.1:0",
            "http://127.0.0.1:04001",
            "http://127.0.0.1:70000",
            "http://127.0.0.1",
            " http://127.0.0.1:4001",
        ] {
            assert!(matches!(with(&[(ENV_HUB, url)]), Gate::Refused(Refusal::Hub)), "{url}");
        }
        for token in ["a b", "a\r\nX: y", "あ"] {
            assert!(matches!(with(&[(ENV_HUB, "http://127.0.0.1:4001"), (ENV_HUB_TOKEN, token)]), Gate::Refused(Refusal::Hub)), "{token:?}");
        }
        // 配布版では、あっても開かない
        assert!(matches!(read(env(&[(ENV_URL, "ws://127.0.0.1:4000/pc"), (ENV_TICKET, "a.b"), (ENV_HUB, "http://127.0.0.1:4001")]), false), Gate::Off));
    }

    #[test]
    fn 台数と区分の模擬の値は_形が合うものだけ() {
        assert_eq!(dev_plan(r#"{"pcs":2,"limit":3,"runner":false,"choose":false}"#), Some(DevPlan { pcs: 2, limit: Some(3), runner: false, choose: false }));
        assert_eq!(dev_plan(r#"{"pcs":5,"limit":null,"runner":true,"choose":false}"#), Some(DevPlan { pcs: 5, limit: None, runner: true, choose: false }));
        assert_eq!(dev_plan(r#"{"pcs":5,"limit":3,"runner":false,"choose":true}"#), Some(DevPlan { pcs: 5, limit: Some(3), runner: false, choose: true }));
        for bad in [
            "",
            "x",
            "[]",
            "{}",
            r#"{"pcs":-1,"limit":3,"runner":false,"choose":false}"#,
            r#"{"pcs":1.5,"limit":3,"runner":false,"choose":false}"#,
            r#"{"pcs":"1","limit":3,"runner":false,"choose":false}"#,
            r#"{"pcs":1001,"limit":3,"runner":false,"choose":false}"#,
            r#"{"pcs":1,"limit":0,"runner":false,"choose":false}"#,
            r#"{"pcs":1,"limit":101,"runner":false,"choose":false}"#,
            r#"{"pcs":1,"runner":false,"choose":false}"#,
            r#"{"pcs":1,"limit":3,"runner":"no","choose":false}"#,
            r#"{"pcs":1,"limit":3,"runner":false,"choose":1}"#,
            r#"{"pcs":1,"limit":3,"runner":false,"choose":false,"extra":1}"#,
            // RUNner 利用中なのに上限がある・選び直しになっている／無料の扱いなのに上限が無い
            r#"{"pcs":1,"limit":3,"runner":true,"choose":false}"#,
            r#"{"pcs":1,"limit":null,"runner":true,"choose":true}"#,
            r#"{"pcs":1,"limit":null,"runner":false,"choose":false}"#,
        ] {
            assert_eq!(dev_plan(bad), None, "{bad}");
        }
        let base = [(ENV_URL, "ws://127.0.0.1:4000/pc"), (ENV_TICKET, "a.b")];
        let Gate::On(c) = read(env(&base), true) else { panic!("開く") };
        assert!(c.plan.is_none());
        let Gate::On(c) = read(env(&[base[0], base[1], (ENV_PLAN, r#"{"pcs":3,"limit":3,"runner":false,"choose":false}"#)]), true) else { panic!("開く") };
        assert_eq!(c.plan.map(|p| p.pcs), Some(3));
        assert!(matches!(read(env(&[base[0], base[1], (ENV_PLAN, "{}")]), true), Gate::Refused(Refusal::Plan)));
    }

    #[test]
    fn gate_reads_tickets_and_devices_strictly() {
        let base = [(ENV_URL, "ws://127.0.0.1:4000/pc")];
        assert!(matches!(read(env(&base), true), Gate::Refused(Refusal::Ticket)));
        let with = |extra: &[(&'static str, &'static str)]| {
            let mut v = base.to_vec();
            v.push((ENV_TICKET, "a.b"));
            v.extend_from_slice(extra);
            read(env(&v), true)
        };
        assert!(matches!(read(env(&[base[0], (ENV_TICKET, "a b")]), true), Gate::Refused(Refusal::Ticket)));
        assert!(matches!(with(&[(ENV_PC, "pc 1")]), Gate::Refused(Refusal::Pc)));
        assert!(matches!(with(&[(ENV_DEVICES, "short")]), Gate::Refused(Refusal::Device)));
        assert!(matches!(with(&[(ENV_DEVICES, "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8:admin")]), Gate::Refused(Refusal::Device)));
        let Gate::On(c) = with(&[(ENV_DEVICES, "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8:control, AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")]) else {
            panic!("開く")
        };
        assert_eq!(c.devices.iter().map(|d| d.1).collect::<Vec<_>>(), vec![DeviceAccess::Control, DeviceAccess::View]);
        assert_eq!(c.devices[0].0[31], 31);
        assert!(c.info.is_none());
    }

    #[test]
    fn gate_reads_the_dev_info_path_strictly() {
        let abs = std::env::temp_dir().join("relay-dev.json");
        let abs = abs.to_str().unwrap().to_string();
        let base = |info: &str| read(env(&[(ENV_URL, "ws://127.0.0.1:4000/pc"), (ENV_TICKET, "a.b"), (ENV_INFO, info)]), true);
        let Gate::On(c) = base(&abs) else { panic!("開く") };
        assert_eq!(c.info.as_deref(), Some(Path::new(&abs)));
        let dotdot = std::env::temp_dir().join("..").join("x.json");
        for bad in ["relay-dev.json", "./relay-dev.json", dotdot.to_str().unwrap(), &abs.replace(".json", ".txt"), &format!(" {abs}")] {
            assert!(matches!(base(bad), Gate::Refused(Refusal::Info)), "{bad}");
        }
        // 配布版では、書き先があっても門は閉じたまま
        assert!(matches!(read(env(&[(ENV_URL, "ws://127.0.0.1:4000/pc"), (ENV_TICKET, "a.b"), (ENV_INFO, &abs)]), false), Gate::Off));
    }
}
