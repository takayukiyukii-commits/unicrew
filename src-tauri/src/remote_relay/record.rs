//! 記録。出してよい項目は、種類・結果・番号のハッシュ・大きさ・回数・時刻だけ。
//!
//! 文字列を受け取る項目を作らない（種類と結果は列挙、番号は `IdHash` にしてから入れる）。
//! そのため、本文・札・鍵の生の値を記録へ入れる道が型の上で無い。

use sha2::{Digest, Sha256};
use std::collections::VecDeque;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecordKind {
    /// 中継から接続が来た
    Open,
    /// 握手
    Handshake,
    /// 最初の暗号文を受けた（ここで初めて「つながった」に数える）
    Connect,
    /// 接続を閉じた
    Close,
    /// 版と能力の取り決め
    Hello,
    /// 続きの依頼
    Resume,
    /// 命令
    Command,
    /// 照会
    Query,
    /// 取り消し
    Revoke,
    /// 端末の登録
    Register,
    /// RUNner の判定
    Plan,
    /// 本人の部屋との待機の線
    OwnerLine,
    /// 枠を断った
    Frame,
    /// 出来事
    Event,
}

impl RecordKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Handshake => "handshake",
            Self::Connect => "connect",
            Self::Close => "close",
            Self::Hello => "hello",
            Self::Resume => "resume",
            Self::Command => "command",
            Self::Query => "query",
            Self::Revoke => "revoke",
            Self::Register => "register",
            Self::Plan => "plan",
            Self::OwnerLine => "owner_line",
            Self::Frame => "frame",
            Self::Event => "event",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecordResult {
    Ok,
    Delta,
    Snapshot,
    Duplicate,
    Unknown,
    Offline,
    Revoked,
    Rejected,
    Failed,
    NotRegistered,
    CryptoFailed,
    TooBig,
    BadFrame,
    Unsupported,
    HelloRequired,
    ReadOnly,
    NotBound,
    Choose,
    Limit,
    Control,
    View,
    NoMode,
    Runner,
    Free,
    Undecided,
    Lost,
    Back,
    /// 札の期限が過ぎた
    Expired,
    /// 札の署名・中身が違う
    BadTicket,
    None,
}

impl RecordResult {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Delta => "delta",
            Self::Snapshot => "snapshot",
            Self::Duplicate => "duplicate",
            Self::Unknown => "unknown",
            Self::Offline => "offline",
            Self::Revoked => "revoked",
            Self::Rejected => "rejected",
            Self::Failed => "failed",
            Self::NotRegistered => "not_registered",
            Self::CryptoFailed => "crypto_failed",
            Self::TooBig => "too_big",
            Self::BadFrame => "bad_frame",
            Self::Unsupported => "unsupported",
            Self::HelloRequired => "hello_required",
            Self::ReadOnly => "read_only",
            Self::NotBound => "not_bound",
            Self::Choose => "choose",
            Self::Limit => "limit",
            Self::Control => "control",
            Self::View => "view",
            Self::NoMode => "none",
            Self::Runner => "runner",
            Self::Free => "free",
            Self::Undecided => "undecided",
            Self::Lost => "lost",
            Self::Back => "back",
            Self::Expired => "expired",
            Self::BadTicket => "bad_ticket",
            Self::None => "unseen",
        }
    }
}

/// 番号の短いハッシュ（SHA-256 の頭 6 バイトを16進）。生の番号は持たない。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IdHash([u8; 6]);

impl IdHash {
    pub fn of(raw: &str) -> Self {
        let mut h = Sha256::new();
        h.update(b"uc-remote-log\0");
        h.update(raw.as_bytes());
        let d = h.finalize();
        let mut out = [0u8; 6];
        out.copy_from_slice(&d[..6]);
        Self(out)
    }

    fn hex(&self) -> String {
        self.0.iter().map(|b| format!("{b:02x}")).collect()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Record {
    pub at_ms: u64,
    pub kind: RecordKind,
    pub id: Option<IdHash>,
    pub size: Option<u64>,
    pub count: Option<u64>,
    pub result: Option<RecordResult>,
}

impl Record {
    /// 1行の JSON。項目は at・kind・id・size・count・result だけ。
    pub fn to_line(&self) -> String {
        let mut m = serde_json::Map::new();
        m.insert("at".into(), self.at_ms.into());
        m.insert("kind".into(), self.kind.as_str().into());
        if let Some(i) = &self.id {
            m.insert("id".into(), i.hex().into());
        }
        if let Some(s) = self.size {
            m.insert("size".into(), s.into());
        }
        if let Some(c) = self.count {
            m.insert("count".into(), c.into());
        }
        if let Some(r) = self.result {
            m.insert("result".into(), r.as_str().into());
        }
        serde_json::Value::Object(m).to_string()
    }
}

/// 直近の記録を持つ（古いものから捨てる）。
pub struct Recorder {
    cap: usize,
    lines: VecDeque<Record>,
}

impl Recorder {
    pub fn new(cap: usize) -> Self {
        Self { cap: cap.max(1), lines: VecDeque::new() }
    }

    pub fn push(&mut self, r: Record) {
        if self.lines.len() >= self.cap {
            self.lines.pop_front();
        }
        self.lines.push_back(r);
    }

    pub fn records(&self) -> impl Iterator<Item = &Record> {
        self.lines.iter()
    }

    pub fn lines(&self) -> Vec<String> {
        self.lines.iter().map(Record::to_line).collect()
    }
}
