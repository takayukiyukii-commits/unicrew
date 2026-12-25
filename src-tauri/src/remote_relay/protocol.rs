//! 通信の約束事（暗号の内側の平文）。lib/remote/protocol.ts と同じ形・同じ判定にする。
//! 両方の試験が lib/remote/protocol-vectors.json の同じ例を読む。
//!
//! - 1枠＝1つの JSON。種類は `t`。大きさの上限は 16KB（UTF-8 のバイト数。暗号化する前に断る）。
//! - 番号は種類ごとに別の型にする（命令・端末・PC・会話・仕事・接続）。取り違えると型が合わない。

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde_json::{json, Map, Value};

/// いまの形の版。
pub const PROTOCOL_VERSION: u32 = 1;
/// これより古い相手とは話さない。
pub const MIN_PROTOCOL_VERSION: u32 = 1;
/// 1枠の平文の上限（バイト）。暗号化する前に断る。
pub const MAX_FRAME_BYTES: usize = 16 * 1024;

pub const CAP_EVENTS: &str = "events.v1";
/// 続きの依頼。v2＝まとめはまとめを作った時点の番号で送り、そのあとの続きを足す。戻れないときは history_lost（v1 の端末はこれを読めない）
pub const CAP_RESUME: &str = "resume.v2";
pub const CAP_SNAPSHOT: &str = "snapshot.v1";
pub const CAP_COMMAND: &str = "command.v1";
pub const CAP_QUERY: &str = "query.v1";
/// この PC 役が分かる能力。
pub const CAPABILITIES: [&str; 5] = [CAP_EVENTS, CAP_RESUME, CAP_SNAPSHOT, CAP_COMMAND, CAP_QUERY];
/// 見るのに要る能力・操作するのに要る能力。
const VIEW_CAPS: [&str; 3] = [CAP_EVENTS, CAP_RESUME, CAP_SNAPSHOT];
const CONTROL_CAPS: [&str; 2] = [CAP_COMMAND, CAP_QUERY];
const MAX_CAPS: usize = 32;
const MAX_CAP_LEN: usize = 32;

// ───────────── 番号 ─────────────

fn is_token(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => *c == b'-',
            _ => c.is_ascii_hexdigit(),
        })
}

fn is_device_id(s: &str) -> bool {
    s.len() == 43
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        && URL_SAFE_NO_PAD.decode(s).map(|v| v.len() == 32).unwrap_or(false)
}

macro_rules! id_type {
    ($(#[$m:meta])* $name:ident, $check:expr, $norm:expr) => {
        $(#[$m])*
        #[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
        pub struct $name(String);
        impl $name {
            /// 形が合うときだけ作る。
            pub fn parse(s: &str) -> Option<Self> {
                let check: fn(&str) -> bool = $check;
                let norm: fn(&str) -> String = $norm;
                if check(s) { Some(Self(norm(s))) } else { None }
            }
            pub fn as_str(&self) -> &str { &self.0 }
        }
    };
}

id_type!(
    /// 命令の番号。端末が UUID を付ける（大文字は小文字にそろえる）。
    CommandId, is_uuid, |s| s.to_ascii_lowercase()
);
id_type!(
    /// 端末の番号＝端末の Noise 静的公開鍵（32バイト）の SHA-256 を base64url（パディングなし）にしたもの。
    DeviceId, is_device_id, |s| s.to_string()
);
id_type!(
    /// PC の番号。
    PcId, is_token, |s| s.to_string()
);
id_type!(
    /// 会話の番号。
    ConvId, is_token, |s| s.to_string()
);
id_type!(
    /// 仕事（会話の中の1回の実行）の番号。
    JobId, is_token, |s| s.to_string()
);
id_type!(
    /// 中継が付けた接続の番号。
    ConnId, is_token, |s| s.to_string()
);

// ───────────── 枠 ─────────────

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hello {
    pub version: u32,
    pub min_version: u32,
    pub caps: Vec<String>,
}

impl Hello {
    /// この PC 役の握手。
    pub fn ours() -> Self {
        Self { version: PROTOCOL_VERSION, min_version: MIN_PROTOCOL_VERSION, caps: CAPABILITIES.iter().map(|s| s.to_string()).collect() }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CommandKind {
    /// 会話へ文を送る（payload.text が要る）
    Send,
    /// 仕事を止める（job が要る）
    Stop,
    /// 仕事の確認に「はい」（job が要る）
    Approve,
    /// 仕事の確認に「いいえ」（job が要る）
    Deny,
}

impl CommandKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Send => "send",
            Self::Stop => "stop",
            Self::Approve => "approve",
            Self::Deny => "deny",
        }
    }
    fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "send" => Self::Send,
            "stop" => Self::Stop,
            "approve" => Self::Approve,
            "deny" => Self::Deny,
            _ => return None,
        })
    }
    /// 仕事の番号が要る命令か。
    pub fn needs_job(self) -> bool {
        !matches!(self, Self::Send)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommandState {
    /// 実行した
    Done,
    /// 実行していない（別の端末の番号と重なった等。中身は見せない）
    Failed,
    /// 受け付けたあとに失敗した。実行されたか分からない（再送しても実行しない）
    Unknown,
    /// 本人の部屋との線が切れているので断った（実行していない）
    Offline,
    /// 端末の許可が取り消された（実行していない）
    Revoked,
    /// 紐付けが無い・受け付ける前に断られた（実行していない）
    Rejected,
    /// 照会：その番号は知らない
    None,
}

impl CommandState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Unknown => "unknown",
            Self::Offline => "offline",
            Self::Revoked => "revoked",
            Self::Rejected => "rejected",
            Self::None => "none",
        }
    }
    fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "done" => Self::Done,
            "failed" => Self::Failed,
            "unknown" => Self::Unknown,
            "offline" => Self::Offline,
            "revoked" => Self::Revoked,
            "rejected" => Self::Rejected,
            "none" => Self::None,
            _ => return None,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErrorCode {
    /// 形が違う
    BadFrame,
    /// 知らない種類（相手のほうが新しい）
    Unsupported,
    /// 16KB を超える
    TooBig,
    /// 握手の前に他の枠が来た
    HelloRequired,
    /// 操作できない（相手が命令の形を分からない・版が合わない）
    ReadOnly,
    /// 紐付けの無い会話・仕事
    NotBound,
    /// 無料の扱いで、使う台数を選び直す必要がある
    ChooseDevices,
    /// 続きも、まとめからの続きも、もう持っていない（端末は欠けがあると知り、読み直す）
    HistoryLost,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BadFrame => "bad_frame",
            Self::Unsupported => "unsupported",
            Self::TooBig => "too_big",
            Self::HelloRequired => "hello_required",
            Self::ReadOnly => "read_only",
            Self::NotBound => "not_bound",
            Self::ChooseDevices => "choose_devices",
            Self::HistoryLost => "history_lost",
        }
    }
    fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "bad_frame" => Self::BadFrame,
            "unsupported" => Self::Unsupported,
            "too_big" => Self::TooBig,
            "hello_required" => Self::HelloRequired,
            "read_only" => Self::ReadOnly,
            "not_bound" => Self::NotBound,
            "choose_devices" => Self::ChooseDevices,
            "history_lost" => Self::HistoryLost,
            _ => return None,
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct CommandFrame {
    pub command_id: CommandId,
    pub conv: ConvId,
    pub job: Option<JobId>,
    pub kind: CommandKind,
    pub payload: Option<Value>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Frame {
    /// 握手（両向き）
    Hello(Hello),
    /// 出来事（PC→端末・会話ごとの連番）
    Event { conv: ConvId, seq: u64, data: Value },
    /// 続きの依頼（端末→PC・最後に受けた番号。None＝まだ何も受けていない）
    Resume { conv: ConvId, last_seq: Option<u64> },
    /// まとめ（PC→端末・古すぎて続きを出せないとき）
    Snapshot { conv: ConvId, seq: u64, snapshot: Value },
    /// 命令（端末→PC）
    Command(CommandFrame),
    /// 命令の結果（PC→端末）
    Result { command_id: CommandId, state: CommandState, duplicate: bool, result: Option<Value> },
    /// 照会（端末→PC・実行はしない）
    Query { command_id: CommandId },
    /// エラー（両向き）。`conv` は会話についてのエラー（`history_lost` など）のときだけ
    Error { code: ErrorCode, command_id: Option<CommandId>, conv: Option<ConvId> },
}

// ───────────── 読む ─────────────

fn field<'a>(o: &'a Map<String, Value>, k: &str) -> Option<&'a Value> {
    o.get(k).filter(|v| !v.is_null())
}

fn id_field<T>(o: &Map<String, Value>, k: &str, parse: fn(&str) -> Option<T>) -> Result<T, ErrorCode> {
    field(o, k).and_then(Value::as_str).and_then(parse).ok_or(ErrorCode::BadFrame)
}

fn opt_id_field<T>(o: &Map<String, Value>, k: &str, parse: fn(&str) -> Option<T>) -> Result<Option<T>, ErrorCode> {
    match field(o, k) {
        None => Ok(None),
        Some(v) => v.as_str().and_then(parse).map(Some).ok_or(ErrorCode::BadFrame),
    }
}

/// 0 以上 `max` 以下の整数。`1.0`・`1e0`・`-0` も整数として読む（JS の JSON.parse では `1` と区別できないため、TS 側と答えをそろえる）。
fn uint_field(v: &Value, max: u64) -> Option<u64> {
    if let Some(n) = v.as_u64() {
        return (n <= max).then_some(n);
    }
    let f = v.as_f64()?;
    // max は 2^53-1 以下なので、f64 で比べても丸めは起きない
    (f.is_finite() && f.fract() == 0.0 && f >= 0.0 && f <= max as f64).then_some(f as u64)
}

/// JS の Number.isSafeInteger と同じ範囲の、0 以上の整数だけ。
fn seq_field(v: &Value) -> Option<u64> {
    uint_field(v, 9_007_199_254_740_991)
}

fn u32_field(v: &Value) -> Option<u32> {
    uint_field(v, u64::from(u32::MAX)).map(|n| n as u32)
}

/// 1枠を読む。大きさ→JSON→種類→項目の順に確かめる。
pub fn parse_frame(text: &str) -> Result<Frame, ErrorCode> {
    if text.len() > MAX_FRAME_BYTES {
        return Err(ErrorCode::TooBig);
    }
    let v: Value = serde_json::from_str(text).map_err(|_| ErrorCode::BadFrame)?;
    let o = v.as_object().ok_or(ErrorCode::BadFrame)?;
    let t = o.get("t").and_then(Value::as_str).ok_or(ErrorCode::BadFrame)?;
    match t {
        "hello" => {
            let version = field(o, "v").and_then(u32_field).ok_or(ErrorCode::BadFrame)?;
            let min_version = field(o, "min").and_then(u32_field).ok_or(ErrorCode::BadFrame)?;
            if min_version > version {
                return Err(ErrorCode::BadFrame);
            }
            let arr = field(o, "caps").and_then(Value::as_array).ok_or(ErrorCode::BadFrame)?;
            if arr.len() > MAX_CAPS {
                return Err(ErrorCode::BadFrame);
            }
            let mut caps = Vec::with_capacity(arr.len());
            for c in arr {
                let s = c.as_str().ok_or(ErrorCode::BadFrame)?;
                if s.is_empty() || s.len() > MAX_CAP_LEN {
                    return Err(ErrorCode::BadFrame);
                }
                caps.push(s.to_string());
            }
            Ok(Frame::Hello(Hello { version, min_version, caps }))
        }
        "event" => Ok(Frame::Event {
            conv: id_field(o, "conv", ConvId::parse)?,
            seq: field(o, "seq").and_then(seq_field).ok_or(ErrorCode::BadFrame)?,
            data: o.get("data").cloned().unwrap_or(Value::Null),
        }),
        "resume" => {
            let last_seq = match field(o, "lastSeq") {
                None => None,
                Some(v) => Some(seq_field(v).ok_or(ErrorCode::BadFrame)?),
            };
            Ok(Frame::Resume { conv: id_field(o, "conv", ConvId::parse)?, last_seq })
        }
        "snapshot" => Ok(Frame::Snapshot {
            conv: id_field(o, "conv", ConvId::parse)?,
            seq: field(o, "seq").and_then(seq_field).ok_or(ErrorCode::BadFrame)?,
            snapshot: o.get("snapshot").cloned().unwrap_or(Value::Null),
        }),
        "command" => {
            let kind = field(o, "kind").and_then(Value::as_str).and_then(CommandKind::parse).ok_or(ErrorCode::BadFrame)?;
            let payload = match field(o, "payload") {
                None => None,
                Some(p) if p.is_object() => Some(p.clone()),
                Some(_) => return Err(ErrorCode::BadFrame),
            };
            let job = opt_id_field(o, "job", JobId::parse)?;
            if kind.needs_job() && job.is_none() {
                return Err(ErrorCode::BadFrame);
            }
            if kind == CommandKind::Send && payload.as_ref().and_then(|p| p.get("text")).and_then(Value::as_str).is_none() {
                return Err(ErrorCode::BadFrame);
            }
            Ok(Frame::Command(CommandFrame { command_id: id_field(o, "commandId", CommandId::parse)?, conv: id_field(o, "conv", ConvId::parse)?, job, kind, payload }))
        }
        "result" => Ok(Frame::Result {
            command_id: id_field(o, "commandId", CommandId::parse)?,
            state: field(o, "state").and_then(Value::as_str).and_then(CommandState::parse).ok_or(ErrorCode::BadFrame)?,
            duplicate: match field(o, "duplicate") {
                None => false,
                Some(v) => v.as_bool().ok_or(ErrorCode::BadFrame)?,
            },
            result: field(o, "result").cloned(),
        }),
        "query" => Ok(Frame::Query { command_id: id_field(o, "commandId", CommandId::parse)? }),
        "error" => Ok(Frame::Error {
            code: field(o, "code").and_then(Value::as_str).and_then(ErrorCode::parse).ok_or(ErrorCode::BadFrame)?,
            command_id: opt_id_field(o, "commandId", CommandId::parse)?,
            conv: opt_id_field(o, "conv", ConvId::parse)?,
        })
        .and_then(need_conv_for_history_lost),
        _ => Err(ErrorCode::Unsupported),
    }
}

/// 戻れない会話のエラー（history_lost）は、どの会話かが無いと端末が読み直せない。
fn need_conv_for_history_lost(f: Frame) -> Result<Frame, ErrorCode> {
    match &f {
        Frame::Error { code: ErrorCode::HistoryLost, conv: None, .. } => Err(ErrorCode::BadFrame),
        _ => Ok(f),
    }
}

// ───────────── 書く ─────────────

pub fn frame_to_value(f: &Frame) -> Value {
    match f {
        Frame::Hello(h) => json!({ "t": "hello", "v": h.version, "min": h.min_version, "caps": h.caps }),
        Frame::Event { conv, seq, data } => json!({ "t": "event", "conv": conv.as_str(), "seq": seq, "data": data }),
        Frame::Resume { conv, last_seq } => json!({ "t": "resume", "conv": conv.as_str(), "lastSeq": last_seq }),
        Frame::Snapshot { conv, seq, snapshot } => json!({ "t": "snapshot", "conv": conv.as_str(), "seq": seq, "snapshot": snapshot }),
        Frame::Command(c) => {
            let mut v = json!({ "t": "command", "commandId": c.command_id.as_str(), "conv": c.conv.as_str(), "kind": c.kind.as_str() });
            if let Some(j) = &c.job {
                v["job"] = json!(j.as_str());
            }
            if let Some(p) = &c.payload {
                v["payload"] = p.clone();
            }
            v
        }
        Frame::Result { command_id, state, duplicate, result } => {
            let mut v = json!({ "t": "result", "commandId": command_id.as_str(), "state": state.as_str() });
            if *duplicate {
                v["duplicate"] = json!(true);
            }
            if let Some(r) = result {
                v["result"] = r.clone();
            }
            v
        }
        Frame::Query { command_id } => json!({ "t": "query", "commandId": command_id.as_str() }),
        Frame::Error { code, command_id, conv } => {
            let mut v = json!({ "t": "error", "code": code.as_str() });
            if let Some(c) = command_id {
                v["commandId"] = json!(c.as_str());
            }
            if let Some(c) = conv {
                v["conv"] = json!(c.as_str());
            }
            v
        }
    }
}

/// 入れ子の深さの上限（外側の枠を 1 と数える）。serde_json が読める深さ（128 段目で断る）。TS 側の MAX_DEPTH と同じ。
pub const MAX_DEPTH: usize = 127;

fn depth_ok(root: &Value) -> bool {
    let mut stack = vec![(root, 0usize)];
    while let Some((v, d)) = stack.pop() {
        match v {
            Value::Array(a) => {
                if d + 1 > MAX_DEPTH {
                    return false;
                }
                stack.extend(a.iter().map(|x| (x, d + 1)));
            }
            Value::Object(o) => {
                if d + 1 > MAX_DEPTH {
                    return false;
                }
                stack.extend(o.values().map(|x| (x, d + 1)));
            }
            _ => {}
        }
    }
    true
}

/// 1枠を書く。16KB を超えるものは、暗号化に回す前にここで断る。相手が読めない深さの入れ子も断る。
pub fn encode_frame(f: &Frame) -> Result<String, ErrorCode> {
    if let Frame::Error { code: ErrorCode::HistoryLost, conv: None, .. } = f {
        return Err(ErrorCode::BadFrame);
    }
    let v = frame_to_value(f);
    if !depth_ok(&v) {
        return Err(ErrorCode::BadFrame);
    }
    let s = v.to_string();
    if s.len() > MAX_FRAME_BYTES {
        return Err(ErrorCode::TooBig);
    }
    Ok(s)
}

// ───────────── 版と能力の取り決め ─────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// 見て、操作できる
    Control,
    /// 見るだけ（相手が命令の形を分からない）
    View,
    /// 話せない（版が合わない・見るのに要る能力が無い）
    None,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Control => "control",
            Self::View => "view",
            Self::None => "none",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Negotiated {
    /// 使う版（両方が分かる新しいほう）。Mode::None のときは 0。
    pub version: u32,
    pub mode: Mode,
}

/// 両方の握手から、使う版とできることを決める。両方の側で同じ答えになる（引数の順を入れ替えても同じ）。
pub fn negotiate(local: &Hello, remote: &Hello) -> Negotiated {
    let version = local.version.min(remote.version);
    if version < local.min_version.max(remote.min_version) {
        return Negotiated { version: 0, mode: Mode::None };
    }
    let both = |cap: &str| local.caps.iter().any(|c| c == cap) && remote.caps.iter().any(|c| c == cap);
    if !VIEW_CAPS.iter().all(|c| both(*c)) {
        return Negotiated { version: 0, mode: Mode::None };
    }
    let mode = if CONTROL_CAPS.iter().all(|c| both(*c)) { Mode::Control } else { Mode::View };
    Negotiated { version, mode }
}
