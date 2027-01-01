//! PC 役。中継が運んでくる中身の見えない枠を受け、端末との暗号の線・命令・出来事・取り消し・台数をまとめて扱う。
//!
//! 中継との線（WebSocket 等）はここでは持たない。`on_relay` に中継からの1件を渡し、返ってきた `RelayOut` を中継へ送る。
//! そのため、時計・命令の受け口・RUNner の判定はすべて差し替えられ、試験は手元だけで動く。

use super::clock::Clock;
use super::commands::{AcceptedCommand, Begin, CommandSink, Dispatch, Ledger, LocalCommand, Origin, Seen, SinkError};
use super::entitlement::{classify, Admit, Plan, PlanPolicy, RegisterRefusal, RunnerJudge, SeatBook, SeatPolicy};
use super::history::{History, ResumePlan};
use super::noise::{device_id_for, prologue, NoiseFail, PcKeys, ResponderLink};
use super::protocol::{
    encode_frame, negotiate, parse_frame, CommandFrame, CommandId, CommandState, ConnId, ConvId, DeviceId, ErrorCode, Frame, Hello,
    Mode, PcId,
};
use super::record::{IdHash, Record, RecordKind, RecordResult, Recorder};
use serde_json::Value;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use std::collections::{HashMap, VecDeque};

/// 設定。値はすべて差し替えられる。
#[derive(Clone, Copy, Debug)]
pub struct RelayConfig {
    /// 本人の部屋との線がこれ以上切れたら、遠隔の命令を断る
    pub owner_line_timeout_ms: u64,
    /// 命令の番号を覚える期間
    pub dedupe_ttl_ms: u64,
    /// 会話ごとに持つ直近の出来事の数
    pub keep_events: usize,
    /// 記録を持つ件数
    pub record_cap: usize,
    pub seats: SeatPolicy,
    pub plan_policy: PlanPolicy,
    /// 1本の接続へ送る枠の数の上限（直近 1 秒あたり）。中継の毎秒 50 通より少なくして、途中の揺れの分を残す。
    /// 超えた分は待たせ、`flush` で送る。None＝上限なし（試験の一部だけ）。
    pub send_per_sec: Option<u32>,
    /// 1本の接続へ、1 枠ごとに空ける間（ms）。まとめて渡すと、途中の揺れで中継の1秒に詰まって捨てられる。
    /// 時計はミリ秒の切り捨てなので、読んだ間が 26 でも本当の間は 25 より長い（中継の1秒に 50 を超えないのは、遅れの差が 250ms まで）。
    /// None＝間を空けない（試験の一部だけ）。
    pub send_gap_ms: Option<u64>,
    /// 遠隔の命令は、その接続が見ている会話（resume で選んだ会話）にだけ通す（段2。既定は有効）。
    /// false にするのは、resume をせずに命令を送る段1の試験だけ。
    pub commands_need_target: bool,
    /// 窓へ渡した命令の返事を待つ時間（owned_link と同じ 8 秒）。待つあいだも PC 役は止まらない（ほかの枠・切断・取り消しを受ける）
    pub window_wait_ms: u64,
}

/// 窓へ渡して返事を待つ命令の数の上限（owned_link と同じ 8）
pub const MAX_PENDING: usize = 8;

impl Default for RelayConfig {
    fn default() -> Self {
        Self {
            owner_line_timeout_ms: 20_000,
            dedupe_ttl_ms: 24 * 60 * 60 * 1000,
            keep_events: 200,
            record_cap: 10_000,
            seats: SeatPolicy::default(),
            plan_policy: PlanPolicy::default(),
            send_per_sec: Some(40),
            send_gap_ms: Some(26),
            commands_need_target: true,
            window_wait_ms: 8_000,
        }
    }
}

/// 中継から届くもの。
#[derive(Clone, Debug)]
pub enum RelayIn {
    /// 新しい接続（中継が札を確かめたあと。端末の番号は札に書いてあったもの）
    Open { conn: ConnId, device: DeviceId },
    /// 中身の見えない1通
    Data { conn: ConnId, bytes: Vec<u8> },
    /// 中継の側で閉じた
    Close { conn: ConnId },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloseWhy {
    /// 登録していない端末・鍵
    NotRegistered,
    /// 握手・復号の失敗
    Failed,
    /// 取り消し
    Revoked,
    /// 使う台を選び直す必要がある
    Choose,
    /// 札の期限が過ぎた（同じ接続のまま取り替えなかった）
    Expired,
    /// 札の署名・中身が違う（PC が自分で確かめて断った）
    BadTicket,
    /// 許可は残っているが、札の世代が古い（取り直せばつながる）
    OldGen,
}

/// 中継へ送るもの。
#[derive(Clone, Debug, PartialEq)]
pub enum RelayOut {
    Data { conn: ConnId, bytes: Vec<u8> },
    Close { conn: ConnId, why: CloseWhy },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RegisterError {
    /// 鍵の形が違う
    BadKey,
    /// 台数の上限
    Limit,
    /// 許すのを待っている端末に無い（本人の部屋で登録していない端末を、PC の前で許そうとした）
    NotPending,
}

/// 組織の制限（UNIHUB が正本。本人の部屋から番号つきで届く）。remote＝遠隔を使ってよいか、control＝操作してよいか。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OrgLimits {
    pub remote: bool,
    pub control: bool,
}

impl Default for OrgLimits {
    fn default() -> Self {
        Self { remote: true, control: true }
    }
}

/// 許すのを待っている端末の数の上限（本人の部屋で登録して、PC の前でまだ許していないもの）
pub const MAX_ENROLLS: usize = 16;
/// 保存済みの許可を読み戻せる件数。契約の PC 登録数とは独立。
pub const MAX_SAVED_DEVICES: usize = 64;

/// 番号・世代の上限（JavaScript の安全な整数。本人の部屋・中継と同じ範囲）
const MAX_SAFE: u64 = 9_007_199_254_740_991;

/// 起動し直しても残す、本人の部屋との前後関係：当てはめた番号・失効の世代・組織の制限・許すのを待っている登録・登録した端末。
/// 番号だけを残すと、番号より前に届いた制限・登録が起動し直しで消え、台帳はその先しか渡さないので戻らない。だから一緒に残す。
/// 中身は公開鍵と範囲だけ（秘密は無い）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnerState {
    pub owner_seq: u64,
    pub gen: u64,
    pub limits: OrgLimits,
    pub enrolls: Vec<([u8; 32], DeviceAccess)>,
    /// 公開鍵の順に並べる（変わったかを比べるため）
    pub devices: Vec<([u8; 32], DeviceAccess)>,
}

fn access_str(a: DeviceAccess) -> &'static str {
    match a {
        DeviceAccess::View => "view",
        DeviceAccess::Control => "control",
    }
}

impl OwnerState {
    /// ファイルに書く形（PC の番号を入れる。別の PC の状態を読まないため）
    pub fn to_json(&self, pc: &PcId) -> Value {
        let keys = |l: &[([u8; 32], DeviceAccess)]| -> Vec<Value> {
            l.iter().map(|(k, a)| serde_json::json!({ "key": URL_SAFE_NO_PAD.encode(k), "access": access_str(*a) })).collect()
        };
        serde_json::json!({
            "v": 1,
            "pc": pc.as_str(),
            "owner_seq": self.owner_seq,
            "gen": self.gen,
            "limits": { "remote": self.limits.remote, "control": self.limits.control },
            "enrolls": keys(&self.enrolls),
            "devices": keys(&self.devices),
        })
    }

    /// 読む。形が違う・別の PC の状態・番号が範囲の外なら None（使わずに 0 から始める＝台帳が全部の取り消しから渡し直す）。
    pub fn from_json(v: &Value, pc: &PcId) -> Option<Self> {
        if v.get("v")?.as_u64()? != 1 || v.get("pc")?.as_str()? != pc.as_str() {
            return None;
        }
        let num = |k: &str| v.get(k)?.as_u64().filter(|n| *n <= MAX_SAFE);
        let limits = v.get("limits")?;
        let limits = OrgLimits { remote: limits.get("remote")?.as_bool()?, control: limits.get("control")?.as_bool()? };
        let keys = |k: &str| -> Option<Vec<([u8; 32], DeviceAccess)>> {
            let list = v.get(k)?.as_array()?;
            if list.len() > MAX_SAVED_DEVICES {
                return None;
            }
            list.iter()
                .map(|e| {
                    let key: [u8; 32] = URL_SAFE_NO_PAD.decode(e.get("key")?.as_str()?).ok()?.try_into().ok()?;
                    let access = match e.get("access")?.as_str()? {
                        "view" => DeviceAccess::View,
                        "control" => DeviceAccess::Control,
                        _ => return None,
                    };
                    Some((key, access))
                })
                .collect()
        };
        let enrolls = keys("enrolls")?;
        if enrolls.len() > MAX_ENROLLS {
            return None;
        }
        Some(Self { owner_seq: num("owner_seq")?, gen: num("gen")?, limits: OrgLimits { remote: limits.remote, control: limits.control && limits.remote }, enrolls, devices: keys("devices")? })
    }
}

/// 登録した端末に許した範囲（PC の持ち主が登録のときに決める。既存の端末接続の「閲覧・操作」と同じ2つ）。
/// 見るだけの端末は、能力の取り決めが `control` でも `view` にする（命令は `read_only` で断る）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeviceAccess {
    View,
    Control,
}

struct Registered {
    key: [u8; 32],
    access: DeviceAccess,
}

/// 中で作る枠。暗号化は、送る直前（`pace`）に送る順で行う（捨てた枠が Noise の番号を飛ばさないように）。
enum Out {
    /// 暗号化の済んだもの（握手の返事）と、閉じる知らせ
    Relay(RelayOut),
    /// まだ暗号化していない平文。`conv` は会話の出来事なら (会話, 紐付けの世代)。送る直前に、その世代がいまの紐付けと、
    /// その接続の購読の世代と同じでなければ捨てる（終わった共有・切り替えた共有の送り待ちを端末へ渡さない）
    Plain { conn: ConnId, text: String, conv: Option<(ConvId, u64)> },
}

impl Out {
    fn conn(&self) -> &ConnId {
        match self {
            Out::Relay(RelayOut::Data { conn, .. } | RelayOut::Close { conn, .. }) | Out::Plain { conn, .. } => conn,
        }
    }
}

/// 窓へ渡して、返事を待っている命令。
struct Pending {
    cmd: AcceptedCommand,
    conn: ConnId,
    /// 命令を出した接続の開いた順の番号（`Conn::opened`）
    opened: u64,
    device: DeviceId,
    command_id: CommandId,
    stop_gen: Option<u64>,
    /// 渡したときの、仕事の紐付けの世代と会話の紐付けの世代（会話へ入れる直前に同じかを確かめる）
    job_gen: Option<u64>,
    conv_gen: Option<u64>,
    deadline_ms: u64,
    /// 窓が「会話へ入れる直前の確かめ」（`claim`）を通したか
    claimed: bool,
    size: usize,
}

/// 1本の接続へ送る枠の待ち行列（送る順は変えない）。
#[derive(Default)]
struct Outq {
    pending: VecDeque<Out>,
    /// 直近 1 秒に送った時刻
    sent: VecDeque<u64>,
    /// 接続の一覧（conns）から先に外した接続（使う台を選ぶの返事を待たせて閉じる）の端末。取り消しで見つけるため
    closing: Option<DeviceId>,
}

struct Conn {
    device: DeviceId,
    /// 開いた順の番号（同じ接続の番号で開き直すたびに変わる。窓へ渡した命令は、出したときの開き方の接続でだけ通す）
    opened: u64,
    link: ResponderLink,
    /// 最初の暗号文を受けたか（ここで初めて「つながった」に数える）
    ready: bool,
    /// 握手（hello）で決めたこと。None＝まだ
    mode: Option<Mode>,
    /// 見ている会話と、resume で選んだときの会話の紐付けの世代（世代が変われば、終わった共有として扱う）
    subs: HashMap<ConvId, u64>,
    /// 札の期限（UNIX 時刻のミリ秒）。PC が札を確かめた接続だけが持つ。過ぎたら中身を受けずに閉じる
    until_ms: Option<u64>,
}

pub struct RemotePc<C: Clock, S: CommandSink> {
    pc_id: PcId,
    keys: PcKeys,
    cfg: RelayConfig,
    clock: C,
    sink: S,
    gen: u64,
    /// 本人の部屋（本番では UNIHUB の側）から届いた取り消しの、いちばん新しい番号。これ以下の番号は流し直しとして捨てる
    owner_seq: u64,
    devices: HashMap<DeviceId, Registered>,
    seats: SeatBook,
    plan: Plan,
    /// 判定の期限（UNIX 時刻のミリ秒）。過ぎたら、読み直す前でも無料の扱い
    plan_end: Option<u64>,
    conns: HashMap<ConnId, Conn>,
    outq: HashMap<ConnId, Outq>,
    history: History,
    ledger: Ledger,
    last_beat: Option<u64>,
    recorder: Recorder,
    crypto_failures: u64,
    frames_in: u64,
    /// 接続を開いた数（`Conn::opened` に使う）
    opens: u64,
    /// 組織の制限（本人の部屋から届いたもの。届くまでは制限なし＝段1の制限は窓の紐付けで効く）
    limits: OrgLimits,
    /// 本人の部屋で登録して、PC の前で許すのを待っている端末（自動では許さない）
    enrolls: Vec<([u8; 32], DeviceAccess)>,
    /// 窓へ渡して返事を待っている命令（札ごと）
    pending: HashMap<String, Pending>,
}

fn mode_result(m: Mode) -> RecordResult {
    match m {
        Mode::Control => RecordResult::Control,
        Mode::View => RecordResult::View,
        Mode::None => RecordResult::NoMode,
    }
}

fn code_result(c: ErrorCode) -> RecordResult {
    match c {
        ErrorCode::BadFrame => RecordResult::BadFrame,
        ErrorCode::Unsupported => RecordResult::Unsupported,
        ErrorCode::TooBig => RecordResult::TooBig,
        ErrorCode::HelloRequired => RecordResult::HelloRequired,
        ErrorCode::ReadOnly => RecordResult::ReadOnly,
        ErrorCode::NotBound => RecordResult::NotBound,
        ErrorCode::ChooseDevices => RecordResult::Choose,
        ErrorCode::HistoryLost => RecordResult::Lost,
    }
}

fn state_result(s: CommandState) -> RecordResult {
    match s {
        CommandState::Done => RecordResult::Ok,
        CommandState::Failed => RecordResult::Failed,
        CommandState::Unknown => RecordResult::Unknown,
        CommandState::Offline => RecordResult::Offline,
        CommandState::Revoked => RecordResult::Revoked,
        CommandState::Rejected => RecordResult::Rejected,
        CommandState::None => RecordResult::None,
    }
}

impl<C: Clock, S: CommandSink> RemotePc<C, S> {
    pub fn new(pc_id: PcId, keys: PcKeys, cfg: RelayConfig, clock: C, sink: S) -> Self {
        Self {
            pc_id,
            keys,
            history: History::new(cfg.keep_events),
            ledger: Ledger::new(cfg.dedupe_ttl_ms),
            recorder: Recorder::new(cfg.record_cap),
            cfg,
            clock,
            sink,
            gen: 0,
            owner_seq: 0,
            devices: HashMap::new(),
            seats: SeatBook::default(),
            // 判定を受けるまでは無料の扱い（広げない側）
            plan: Plan::Free,
            plan_end: None,
            conns: HashMap::new(),
            outq: HashMap::new(),
            last_beat: None,
            crypto_failures: 0,
            frames_in: 0,
            opens: 0,
            limits: OrgLimits::default(),
            enrolls: Vec::new(),
            pending: HashMap::new(),
        }
    }

    // ───────────── 見るだけの道具 ─────────────

    pub fn pc_id(&self) -> &PcId {
        &self.pc_id
    }
    pub fn public_key(&self) -> [u8; 32] {
        *self.keys.public()
    }
    pub fn sink(&self) -> &S {
        &self.sink
    }
    pub fn sink_mut(&mut self) -> &mut S {
        &mut self.sink
    }
    /// いまの区分。判定の期限を過ぎていたら、読み直す前でも無料の扱い（壁時計で比べる）。
    pub fn plan(&self) -> Plan {
        match self.plan_end {
            Some(end) if self.clock.unix_ms() >= end => Plan::Free,
            _ => self.plan,
        }
    }
    /// 送るのを待たせている枠の数（その接続）
    pub fn queued(&self, c: &ConnId) -> usize {
        self.outq.get(c).map(|q| q.pending.len()).unwrap_or(0)
    }
    pub fn generation(&self) -> u64 {
        self.gen
    }
    /// 本人の部屋から受けた取り消しの、いちばん新しい番号（つなぎ直すときに名乗りで渡す）
    pub fn owner_seq(&self) -> u64 {
        self.owner_seq
    }
    pub fn is_registered(&self, d: &DeviceId) -> bool {
        self.devices.contains_key(d)
    }
    /// いまつながっている端末の番号（握手を終えた接続だけ。PC の画面に出す）
    pub fn online_devices(&self) -> Vec<DeviceId> {
        self.conns.values().filter(|c| c.mode.is_some()).map(|c| c.device.clone()).collect()
    }
    /// 登録してある端末の番号（登録の順）。中継へ渡す「許した端末の一覧」に使う。
    pub fn registered_devices(&self) -> Vec<DeviceId> {
        self.seats.registered().iter().filter_map(|s| DeviceId::parse(s)).filter(|d| self.devices.contains_key(d)).collect()
    }
    /// 最初の暗号文を受けた接続の数（「つながった」）
    pub fn ready_conns(&self) -> usize {
        self.conns.values().filter(|c| c.ready).count()
    }
    /// 中継から開かれている接続の数（握手の途中を含む）
    pub fn open_conns(&self) -> usize {
        self.conns.len()
    }
    pub fn has_conn(&self, c: &ConnId) -> bool {
        self.conns.contains_key(c)
    }
    pub fn crypto_failures(&self) -> u64 {
        self.crypto_failures
    }
    pub fn frames_in(&self) -> u64 {
        self.frames_in
    }
    pub fn records(&self) -> impl Iterator<Item = &Record> {
        self.recorder.records()
    }
    pub fn record_lines(&self) -> Vec<String> {
        self.recorder.lines()
    }

    fn note(&mut self, kind: RecordKind, id: Option<&str>, size: Option<usize>, count: Option<usize>, result: Option<RecordResult>) {
        let at_ms = self.clock.now_ms();
        self.recorder.push(Record {
            at_ms,
            kind,
            id: id.map(IdHash::of),
            size: size.map(|n| n as u64),
            count: count.map(|n| n as u64),
            result,
        });
    }

    // ───────────── 登録・取り消し・台数 ─────────────

    /// 端末の静的公開鍵を登録する（操作まで許す）。番号は鍵から計算する（呼び出し側が番号を決めない）。
    pub fn register_device(&mut self, public: &[u8]) -> Result<DeviceId, RegisterError> {
        self.register_device_as(public, DeviceAccess::Control)
    }

    /// 端末の静的公開鍵を、許す範囲を付けて登録する。すでに登録してある鍵は、範囲だけを置き換える。
    pub fn register_device_as(&mut self, public: &[u8], access: DeviceAccess) -> Result<DeviceId, RegisterError> {
        let key: [u8; 32] = public.try_into().map_err(|_| RegisterError::BadKey)?;
        let id = device_id_for(&key).ok_or(RegisterError::BadKey)?;
        match self.seats.register(id.as_str(), self.plan(), &self.cfg.seats) {
            Ok(()) => {}
            Err(RegisterRefusal::Limit) => {
                self.note(RecordKind::Register, None, None, Some(self.devices.len()), Some(RecordResult::Limit));
                return Err(RegisterError::Limit);
            }
        }
        self.devices.insert(id.clone(), Registered { key, access });
        self.note(RecordKind::Register, None, None, Some(self.devices.len()), Some(RecordResult::Ok));
        Ok(id)
    }

    /// 失効の世代を上げる。device が Some ならその端末だけ、None なら全部の端末の鍵を捨て、その接続を閉じる。
    /// いまの世代以下の値は無視する（古い取り消しを流し直されても何もしない）。
    pub fn revoke(&mut self, gen: u64, device: Option<&DeviceId>) -> Vec<RelayOut> {
        let out = self.revoke_inner(gen, device);
        self.pace(out)
    }

    /// 本人の部屋（本番では UNIHUB の側：端末の取り消し・端末のサインアウト・全部の切断）から届いた取り消し。
    /// 番号 `seq` は本人の部屋が付ける、増えるだけの番号。いまの番号以下は流し直しとして何もしない（None）。
    /// 失効の世代は PC の側で 1 つ上げる（PC の前での取り消しと同じ数え方。同じ時に PC の前で取り消しても、片方が捨てられない）。
    pub fn owner_revoke(&mut self, seq: u64, device: Option<&DeviceId>) -> Option<Vec<RelayOut>> {
        if !self.owner_step(seq) {
            return None;
        }
        let gen = self.gen + 1;
        Some(self.revoke(gen, device))
    }

    /// 本人の部屋の番号を進める。いまの番号以下は流し直しとして false（取り消し・制限・登録で番号は1本）。
    fn owner_step(&mut self, seq: u64) -> bool {
        if seq <= self.owner_seq {
            self.note(RecordKind::Revoke, None, None, None, Some(RecordResult::Duplicate));
            return false;
        }
        self.owner_seq = seq;
        true
    }

    /// 本人の部屋から届いた組織の制限。remote を止めたら、いまの接続を全部閉じ、新しい接続も開かない（登録は消さない）。
    /// control を止めたら、命令を見るだけの扱いで断る。流し直しは None。
    pub fn owner_limits(&mut self, seq: u64, limits: OrgLimits) -> Option<Vec<RelayOut>> {
        if !self.owner_step(seq) {
            return None;
        }
        let limits = OrgLimits { remote: limits.remote, control: limits.control && limits.remote };
        self.limits = limits;
        if limits.remote {
            return Some(vec![]);
        }
        let mut gone: Vec<ConnId> = self.conns.keys().cloned().collect();
        gone.extend(self.outq.keys().filter(|c| !self.conns.contains_key(*c)).cloned());
        let out: Vec<Out> = gone
            .into_iter()
            .map(|conn| {
                self.conns.remove(&conn);
                self.outq.remove(&conn);
                Out::Relay(RelayOut::Close { conn, why: CloseWhy::Revoked })
            })
            .collect();
        Some(self.pace(out))
    }

    pub fn limits(&self) -> OrgLimits {
        self.limits
    }

    /// 本人の部屋で登録した端末を、PC の前で許すのを待つ一覧に入れる（自動では許さない）。
    /// すでに登録してある鍵・待っている鍵は入れ直さない（範囲だけ新しい方にする）。上限を超えたら古いものから外す。流し直しは false。
    pub fn owner_enroll(&mut self, seq: u64, public: [u8; 32], access: DeviceAccess) -> bool {
        if !self.owner_step(seq) {
            return false;
        }
        if self.devices.values().any(|r| r.key == public) {
            return true;
        }
        if let Some(e) = self.enrolls.iter_mut().find(|(k, _)| *k == public) {
            e.1 = access;
            return true;
        }
        if self.enrolls.len() >= MAX_ENROLLS {
            self.enrolls.remove(0);
        }
        self.enrolls.push((public, access));
        true
    }

    /// 形の違う登録の知らせ：番号だけ進める（流し直しは false）
    pub fn owner_enroll_skip(&mut self, seq: u64) -> bool {
        self.owner_step(seq)
    }

    /// 許すのを待っている端末（公開鍵と範囲。秘密ではない）
    pub fn enrollments(&self) -> Vec<([u8; 32], DeviceAccess)> {
        self.enrolls.clone()
    }

    /// 起動し直しても残す状態（`OwnerState`）
    pub fn owner_state(&self) -> OwnerState {
        let mut devices: Vec<([u8; 32], DeviceAccess)> = self.devices.values().map(|r| (r.key, r.access)).collect();
        devices.sort_by(|a, b| a.0.cmp(&b.0));
        OwnerState { owner_seq: self.owner_seq, gen: self.gen, limits: self.limits, enrolls: self.enrolls.clone(), devices }
    }

    /// 前の起動で残した状態を当てはめる（起動の直後、中継へ名乗る前に1回）。番号と世代は戻さない（大きいほう）。
    /// 登録した端末は登録し直す（台数の上限を超える分は登録しない＝広げない側）。
    pub fn restore_owner_state(&mut self, s: OwnerState) {
        self.owner_seq = self.owner_seq.max(s.owner_seq);
        self.gen = self.gen.max(s.gen);
        self.limits = s.limits;
        self.enrolls = s.enrolls;
        self.enrolls.truncate(MAX_ENROLLS);
        for (key, access) in s.devices {
            let _ = self.register_device_as(&key, access);
        }
    }

    /// PC の前で「この端末を許す」を押した：待っている端末だけを登録する（範囲は本人の部屋で決めたもの）。
    pub fn approve_enroll(&mut self, public: &[u8; 32]) -> Result<DeviceId, RegisterError> {
        let Some(i) = self.enrolls.iter().position(|(k, _)| k == public) else { return Err(RegisterError::NotPending) };
        let access = self.enrolls[i].1;
        let id = self.register_device_as(public, access)?;
        self.enrolls.remove(i);
        Ok(id)
    }

    /// PC の前で「断る」を押した：待っている一覧から外す（登録はしない）。待っていなければ false。
    pub fn decline_enroll(&mut self, public: &[u8; 32]) -> bool {
        let before = self.enrolls.len();
        self.enrolls.retain(|(k, _)| k != public);
        self.enrolls.len() != before
    }

    /// 札を確かめた接続の期限を付ける（取り替えたら延ばす）。接続が無い・いまの札の期限がもう過ぎていれば false（延ばさない）。
    pub fn set_conn_until(&mut self, conn: &ConnId, until_ms: u64) -> bool {
        let now = self.clock.unix_ms();
        match self.conns.get_mut(conn) {
            Some(c) if c.until_ms.is_some_and(|u| u <= now) => false,
            Some(c) => {
                c.until_ms = Some(until_ms);
                true
            }
            None => false,
        }
    }

    /// 接続の端末（札の取り替えで、同じ端末かを見る）
    pub fn conn_device(&self, conn: &ConnId) -> Option<&DeviceId> {
        self.conns.get(conn).map(|c| &c.device)
    }

    /// 札を確かめられなかった接続を閉じる。
    pub fn refuse_conn(&mut self, conn: &ConnId, why: CloseWhy) -> Vec<RelayOut> {
        self.conns.remove(conn);
        self.outq.remove(conn);
        self.note(RecordKind::Open, None, None, None, Some(if why == CloseWhy::Expired { RecordResult::Expired } else { RecordResult::BadTicket }));
        self.pace(vec![Out::Relay(RelayOut::Close { conn: conn.clone(), why })])
    }

    /// 壁時計（札の期限と比べる）
    pub fn unix_ms(&self) -> u64 {
        self.clock.unix_ms()
    }

    fn revoke_inner(&mut self, gen: u64, device: Option<&DeviceId>) -> Vec<Out> {
        if gen <= self.gen {
            return vec![];
        }
        self.gen = gen;
        let removed: Vec<DeviceId> = match device {
            Some(d) => self.devices.remove(d).map(|_| vec![d.clone()]).unwrap_or_default(),
            None => self.devices.drain().map(|(k, _)| k).collect(),
        };
        for d in &removed {
            self.seats.remove(d.as_str());
        }
        // 許すのを待っている登録も外す（取り消したあとに、前の登録を PC の前で許して戻さない）
        match device {
            Some(d) => self.enrolls.retain(|(k, _)| device_id_for(k).as_ref() != Some(d)),
            None => self.enrolls.clear(),
        }
        let mut gone: Vec<ConnId> = self.conns.iter().filter(|(_, c)| !self.devices.contains_key(&c.device)).map(|(id, _)| id.clone()).collect();
        // 使う台を選ぶの返事を待たせて閉じるところの接続も、その場で閉じる（待たせていた枠は pace が捨てる）
        gone.extend(
            self.outq
                .iter()
                .filter(|(_, q)| q.closing.as_ref().is_some_and(|d| !self.devices.contains_key(d)))
                .map(|(id, _)| id.clone()),
        );
        let mut out = Vec::new();
        for id in gone {
            self.conns.remove(&id);
            out.push(Out::Relay(RelayOut::Close { conn: id, why: CloseWhy::Revoked }));
        }
        self.note(RecordKind::Revoke, None, None, Some(removed.len()), Some(RecordResult::Ok));
        out
    }

    /// RUNner の判定を読み直す。契約が切れても、いまの接続は切らない・登録は消さない。
    /// 期限（UNIX 時刻）は壁時計と比べる（起動からの経過とは比べない）。
    pub fn refresh_plan(&mut self, judge: &dyn RunnerJudge) -> Plan {
        let verdict = judge.judge();
        let plan = classify(verdict, self.clock.unix_ms(), &self.cfg.plan_policy);
        self.plan = plan;
        // 期限も一緒に持つ（読み直す前に期限を過ぎても、新しい接続・登録は無料の扱いにする）
        self.plan_end = verdict.ok().and_then(|v| v.ends_at_ms);
        let r = match plan {
            Plan::Runner => RecordResult::Runner,
            Plan::Undecided => RecordResult::Undecided,
            Plan::Free => RecordResult::Free,
        };
        self.note(RecordKind::Plan, None, None, Some(self.devices.len()), Some(r));
        plan
    }

    /// 無料の扱いで使う台を選ぶ。
    pub fn choose_devices(&mut self, ids: &[&DeviceId]) -> Vec<String> {
        let ids: Vec<&str> = ids.iter().map(|d| d.as_str()).collect();
        self.seats.choose(&ids, &self.cfg.seats)
    }

    // ───────────── 本人の部屋との待機の線 ─────────────

    pub fn owner_beat(&mut self) {
        let back = !self.remote_allowed();
        self.last_beat = Some(self.clock.now_ms());
        if back {
            self.note(RecordKind::OwnerLine, None, None, None, Some(RecordResult::Back));
        }
    }

    /// 遠隔の命令を受けてよいか（一度も線が来ていない間も断る）。
    pub fn remote_allowed(&self) -> bool {
        if !self.limits.remote {
            return false;
        }
        match self.last_beat {
            Some(t) => self.clock.now_ms().saturating_sub(t) < self.cfg.owner_line_timeout_ms,
            None => false,
        }
    }

    /// PC の前での操作。待機の線は見ない（線が切れていても止めない）が、紐付けは遠隔と同じに確かめる。
    /// 紐付けの無い会話・仕事、仕事の番号が要る種類で番号が無いものは、実行せずに `NotAccepted` を返す。
    pub fn local_command(&mut self, cmd: LocalCommand) -> Result<Value, SinkError> {
        if (cmd.kind.needs_job() && cmd.job.is_none()) || !self.sink.is_bound(&cmd.conv, cmd.job.as_ref()) {
            self.note(RecordKind::Command, None, None, None, Some(RecordResult::NotBound));
            return Err(SinkError::NotAccepted);
        }
        let accepted = AcceptedCommand::new(Origin::Local, cmd.conv, cmd.job, cmd.kind, cmd.payload);
        self.sink.execute(&accepted)
    }

    // ───────────── 出来事 ─────────────

    /// 会話に出来事を足し、その会話を見ている接続へ送る。枠が 16KB を超えるなら足さない（分けるのは呼び出し側）。
    pub fn emit(&mut self, conv: &ConvId, data: Value, snapshot: Option<Value>) -> Result<(u64, Vec<RelayOut>), ErrorCode> {
        let next = self.history.head(conv) + 1;
        let text = encode_frame(&Frame::Event { conv: conv.clone(), seq: next, data: data.clone() })?;
        if let Some(s) = &snapshot {
            encode_frame(&Frame::Snapshot { conv: conv.clone(), seq: next, snapshot: s.clone() })?;
        }
        let seq = self.history.push(conv, data, snapshot);
        // 札の期限が過ぎた接続には送らずに閉じる
        let mut out = self.close_expired_conns();
        // 送るのは、いまの共有（会話の紐付けの世代が、resume で選んだときと同じ）を見ている接続だけ
        let now_gen = self.sink.conv_gen(conv);
        let targets: Vec<ConnId> = self
            .conns
            .iter()
            .filter(|(_, c)| c.ready && matches!(c.mode, Some(Mode::Control | Mode::View)) && now_gen.is_some() && c.subs.get(conv) == now_gen.as_ref())
            .map(|(id, _)| id.clone())
            .collect();
        for id in targets {
            out.push(Out::Plain { conn: id, text: text.clone(), conv: now_gen.map(|g| (conv.clone(), g)) });
        }
        Ok((seq, self.pace(out)))
    }

    // ───────────── 送り出しの速さ ─────────────

    /// 中継との線が切れた。中継の側の接続は全部なくなっているので、PC 役の接続と待たせていた枠も全部捨てる
    /// （前の線の鍵で暗号化した枠を、つなぎ直した線へ渡さない）。会話の出来事・命令の台帳・登録はそのまま。
    pub fn relay_line_lost(&mut self) {
        let n = self.conns.len();
        self.conns.clear();
        self.outq.clear();
        self.note(RecordKind::Close, None, None, Some(n), Some(RecordResult::Ok));
    }

    /// 待たせている枠のうち、いま送れるものを返す。中継との線を持つ側が、時間を置いて呼ぶ（`next_flush_in_ms` を目安に）。
    pub fn flush(&mut self) -> Vec<RelayOut> {
        self.pace(vec![])
    }

    /// 次に `flush` で送れるようになるまでのミリ秒（待たせている枠が無ければ None）。
    /// 1 回の `flush` で送るのは、1 本の接続につき多くて 1 枠（間隔を空けるため）。待たせている枠がある間は、
    /// この値のとおりに呼び続ける（遅れて呼んでも、まとめては送らない）。
    pub fn next_flush_in_ms(&self) -> Option<u64> {
        let now = self.clock.now_ms();
        let gap = self.cfg.send_gap_ms;
        self.outq
            .values()
            .filter(|q| !q.pending.is_empty())
            .map(|q| {
                if matches!(q.pending.front(), Some(Out::Relay(RelayOut::Close { .. }))) {
                    return 0;
                }
                let by_window = match self.cfg.send_per_sec {
                    Some(l) if q.sent.len() >= l as usize => q.sent.front().map(|t| (t + 1000).saturating_sub(now)).unwrap_or(0),
                    _ => 0,
                };
                let by_gap = match (gap, q.sent.back()) {
                    (Some(g), Some(t)) => (t + g).saturating_sub(now),
                    _ => 0,
                };
                by_window.max(by_gap)
            })
            .min()
    }


    /// 作った枠を接続ごとの待ち行列に入れ、直近 1 秒の上限と 1 枠ごとの間隔を守って送る。送る順は接続ごとに変えない。
    /// 閉じる（取り消し・失敗・登録が無い）ときは、待たせている枠を捨ててすぐ閉じる。
    /// 「使う台を選ぶ」で閉じるときは、前に入れた返事（choose_devices）を送ってから閉じる。
    /// 平文の枠は、送る直前に暗号化する。会話の出来事は、その共有がいまも同じ（紐付けの世代が同じ）でなければ捨てる。
    fn pace(&mut self, out: Vec<Out>) -> Vec<RelayOut> {
        let mut now_out = Vec::new();
        for o in out {
            match o {
                Out::Relay(RelayOut::Close { conn, why }) if why != CloseWhy::Choose => {
                    self.outq.remove(&conn);
                    now_out.push(RelayOut::Close { conn, why });
                }
                o => self.outq.entry(o.conn().clone()).or_default().pending.push_back(o),
            }
        }
        let now = self.clock.now_ms();
        let limit = self.cfg.send_per_sec.map(|n| n as usize);
        let gap = self.cfg.send_gap_ms;
        let paced = limit.is_some() || gap.is_some();
        let mut done = Vec::new();
        let ids: Vec<ConnId> = self.outq.keys().cloned().collect();
        for id in ids {
            loop {
                let Some(q) = self.outq.get_mut(&id) else { break };
                while q.sent.front().is_some_and(|t| now.saturating_sub(*t) >= 1000) {
                    q.sent.pop_front();
                }
                let Some(front) = q.pending.front() else { break };
                if matches!(front, Out::Relay(RelayOut::Close { .. })) {
                    if let Some(Out::Relay(c)) = q.pending.pop_front() {
                        now_out.push(c);
                    }
                    done.push(id.clone());
                    break;
                }
                // 終わった共有・切り替えた共有の出来事は、送る枠に数えずに捨てる
                if let Out::Plain { conn, conv: Some((c, g)), .. } = front {
                    let live = self.sink.conv_gen(c) == Some(*g) && self.conns.get(conn).is_some_and(|x| x.subs.get(c) == Some(g));
                    if !live {
                        q.pending.pop_front();
                        continue;
                    }
                }
                if limit.is_some_and(|l| q.sent.len() >= l) {
                    break;
                }
                // 1 枠ごとに間を空ける（まとめて渡すと、途中の揺れで中継の1秒に詰まって捨てられる）
                if gap.is_some_and(|g| q.sent.back().is_some_and(|t| now.saturating_sub(*t) < g)) {
                    break;
                }
                let Some(item) = q.pending.pop_front() else { break };
                if paced {
                    q.sent.push_back(now);
                }
                match item {
                    Out::Relay(r) => now_out.push(r),
                    Out::Plain { conn, text, .. } => match self.seal_now(&conn, &text) {
                        Ok(b) => now_out.push(b),
                        Err(close) => {
                            // 暗号化に失敗：その接続を閉じる（待たせていた枠も捨てる）
                            self.outq.remove(&id);
                            now_out.push(close);
                            break;
                        }
                    },
                }
            }
        }
        for id in done {
            self.outq.remove(&id);
        }
        now_out
    }

    /// その接続の待ち行列の平文を、いまの順のまま全部暗号化しておく（接続の一覧から先に外すときに使う）。
    fn seal_queued(&mut self, conn: &ConnId) {
        let Some(q) = self.outq.get_mut(conn) else { return };
        let items: Vec<Out> = q.pending.drain(..).collect();
        let mut kept = VecDeque::new();
        for item in items {
            match item {
                Out::Plain { conn: c, text, conv } => {
                    if let Some((cv, g)) = &conv {
                        let live = self.sink.conv_gen(cv) == Some(*g) && self.conns.get(&c).is_some_and(|x| x.subs.get(cv) == Some(g));
                        if !live {
                            continue;
                        }
                    }
                    match self.seal_now(&c, &text) {
                        Ok(b) => kept.push_back(Out::Relay(b)),
                        Err(close) => {
                            kept.clear();
                            kept.push_back(Out::Relay(close));
                            break;
                        }
                    }
                }
                other => kept.push_back(other),
            }
        }
        if let Some(q) = self.outq.get_mut(conn) {
            q.pending = kept;
        }
    }

    /// 1 通をいま暗号化する。失敗したら、その接続を閉じる知らせを返す。
    fn seal_now(&mut self, conn: &ConnId, text: &str) -> Result<RelayOut, RelayOut> {
        let Some(c) = self.conns.get_mut(conn) else { return Err(RelayOut::Close { conn: conn.clone(), why: CloseWhy::Failed }) };
        match c.link.seal(text.as_bytes()) {
            Ok(b) => Ok(RelayOut::Data { conn: conn.clone(), bytes: b }),
            Err(e) => {
                let mut out = self.fail(conn, e);
                match out.pop() {
                    Some(Out::Relay(close)) => Err(close),
                    _ => Err(RelayOut::Close { conn: conn.clone(), why: CloseWhy::Failed }),
                }
            }
        }
    }

    // ───────────── 中継から ─────────────

    pub fn on_relay(&mut self, input: RelayIn) -> Vec<RelayOut> {
        let out = match input {
            RelayIn::Open { conn, device } => self.on_open(conn, device),
            RelayIn::Data { conn, bytes } => self.on_data(&conn, &bytes),
            RelayIn::Close { conn } => {
                // 中継の側で閉じた：待たせている枠は捨てる
                self.outq.remove(&conn);
                if self.conns.remove(&conn).is_some() {
                    self.note(RecordKind::Close, None, None, None, Some(RecordResult::Ok));
                }
                vec![]
            }
        };
        self.pace(out)
    }

    fn on_open(&mut self, conn: ConnId, device: DeviceId) -> Vec<Out> {
        // 組織が遠隔を止めている：開かない
        if !self.limits.remote {
            self.note(RecordKind::Open, None, None, None, Some(RecordResult::Revoked));
            return vec![Out::Relay(RelayOut::Close { conn, why: CloseWhy::Revoked })];
        }
        if !self.devices.contains_key(&device) {
            self.note(RecordKind::Open, None, None, None, Some(RecordResult::NotRegistered));
            return vec![Out::Relay(RelayOut::Close { conn, why: CloseWhy::NotRegistered })];
        }
        let pro = prologue(&conn, &device, &self.pc_id);
        let link = match ResponderLink::new(&self.keys, &pro) {
            Ok(l) => l,
            Err(_) => return vec![Out::Relay(RelayOut::Close { conn, why: CloseWhy::Failed })],
        };
        // 同じ番号の接続が残っていたら、新しいほうに置き換える（前の線で暗号化して待たせていた枠も捨てる）
        self.outq.remove(&conn);
        self.opens += 1;
        self.conns.insert(conn, Conn { device, opened: self.opens, link, ready: false, mode: None, subs: HashMap::new(), until_ms: None });
        self.note(RecordKind::Open, None, None, Some(self.conns.len()), Some(RecordResult::Ok));
        vec![]
    }

    fn on_data(&mut self, conn: &ConnId, bytes: &[u8]) -> Vec<Out> {
        // 札の期限が過ぎた接続は、中身を受けずに閉じる（中継も閉じるが、PC も自分で見る）
        let now = self.clock.unix_ms();
        if self.conns.get(conn).and_then(|c| c.until_ms).is_some_and(|u| u <= now) {
            self.conns.remove(conn);
            self.outq.remove(conn);
            self.note(RecordKind::Open, None, None, None, Some(RecordResult::Expired));
            return vec![Out::Relay(RelayOut::Close { conn: conn.clone(), why: CloseWhy::Expired })];
        }
        let Some(c) = self.conns.get_mut(conn) else { return vec![] };
        if !c.link.is_transport() {
            // 握手：受けた静的鍵が、この端末の番号で登録した鍵と同じで、番号がその鍵から計算したものと同じこと
            let device = c.device.clone();
            let key = self.devices.get(&device).map(|r| r.key);
            let registered = |remote: &[u8]| key.map(|k| k.as_slice() == remote).unwrap_or(false) && device_id_for(remote).as_ref() == Some(&device);
            return match c.link.on_handshake(bytes, registered) {
                Ok(reply) => {
                    self.note(RecordKind::Handshake, None, Some(bytes.len()), None, Some(RecordResult::Ok));
                    reply.map(|b| vec![Out::Relay(RelayOut::Data { conn: conn.clone(), bytes: b })]).unwrap_or_default()
                }
                Err(e) => self.fail(conn, e),
            };
        }
        let pt = match c.link.open(bytes) {
            Ok(p) => p,
            Err(e) => return self.fail(conn, e),
        };
        let first = !c.ready;
        c.ready = true;
        if first {
            self.note(RecordKind::Connect, None, None, Some(self.ready_conns()), Some(RecordResult::Ok));
        }
        self.frames_in += 1;
        self.on_plain(conn, &pt)
    }

    /// 書き換え・落とし・流し直し・順番の入れ替え・握手の失敗：その接続を閉じる（中身は使わない）。
    fn fail(&mut self, conn: &ConnId, e: NoiseFail) -> Vec<Out> {
        self.crypto_failures += 1;
        self.conns.remove(conn);
        let (why, r) = match e {
            NoiseFail::NotRegistered => (CloseWhy::NotRegistered, RecordResult::NotRegistered),
            NoiseFail::TooBig => (CloseWhy::Failed, RecordResult::TooBig),
            _ => (CloseWhy::Failed, RecordResult::CryptoFailed),
        };
        self.note(RecordKind::Close, None, None, None, Some(r));
        vec![Out::Relay(RelayOut::Close { conn: conn.clone(), why })]
    }

    fn reply(&mut self, conn: &ConnId, frame: &Frame) -> Vec<Out> {
        self.reply_for(conn, frame, None)
    }

    /// `conv`＝会話の出来事・まとめなら (会話, 紐付けの世代)。送る直前に、その共有がいまも同じかを確かめる。
    fn reply_for(&mut self, conn: &ConnId, frame: &Frame, conv: Option<(ConvId, u64)>) -> Vec<Out> {
        let text = match encode_frame(frame) {
            Ok(t) => t,
            Err(code) => {
                // 返事が 16KB を超える：暗号化せず、短い「大きすぎる」に置き換える（分けて送るのは次の段）
                let id = match frame {
                    Frame::Result { command_id, .. } => Some(command_id.clone()),
                    _ => None,
                };
                encode_frame(&Frame::Error { code, command_id: id, conv: None }).unwrap_or_default()
            }
        };
        if !self.conns.contains_key(conn) {
            return vec![];
        }
        vec![Out::Plain { conn: conn.clone(), text, conv }]
    }

    fn error(&mut self, conn: &ConnId, code: ErrorCode, command_id: Option<&CommandId>, size: usize) -> Vec<Out> {
        self.note(RecordKind::Frame, command_id.map(|c| c.as_str()), Some(size), None, Some(code_result(code)));
        self.reply(conn, &Frame::Error { code, command_id: command_id.cloned(), conv: None })
    }

    /// 購読の返事は履歴や他端末へ載せない。つなぎ直した同名の線も拒む。
    pub(super) fn desk_send(&mut self, conn: ConnId, opened: u64, device: DeviceId, conv: ConvId, msg: Value) -> Option<Vec<RelayOut>> {
        let c = self.conns.get(&conn)?;
        let gen = self.sink.conv_gen(&conv)?;
        if !c.ready || c.opened!=opened || c.device!=device || !self.devices.contains_key(&device)
            || !matches!(c.mode,Some(Mode::Control|Mode::View)) || c.subs.get(&conv)!=Some(&gen)
            || c.until_ms.is_some_and(|end| self.clock.unix_ms()>=end) { return None }
        let text=serde_json::json!({"t":"desk","conv":conv.as_str(),"msg":msg}).to_string();
        if text.len()>super::protocol::MAX_FRAME_BYTES { return None }
        Some(self.pace(vec![Out::Plain { conn,text,conv:Some((conv,gen)) }]))
    }

    fn on_plain(&mut self, conn: &ConnId, pt: &[u8]) -> Vec<Out> {
        let size = pt.len();
        // 既存の認証済みの線だけで扱う。購読からは命令を実行できない。
        if size <= super::protocol::MAX_FRAME_BYTES && pt.starts_with(br#"{"t":"desk","#) {
            if let Ok(v) = serde_json::from_slice::<Value>(pt) {
                if let (Some(c), Some(cv), Some(msg)) = (self.conns.get(conn),
                    v["conv"].as_str().and_then(ConvId::parse), v.get("msg")) {
                    if c.ready && matches!(c.mode,Some(Mode::Control|Mode::View)) &&
                        self.devices.contains_key(&c.device) && self.watches(conn,&cv) &&
                        matches!(msg["t"].as_str(),Some("watch"|"read")) &&
                        self.sink.desk(serde_json::json!({"scope":cv.as_str(),"conn":conn.as_str(),
                            "opened":c.opened,"device":c.device.as_str(),"control":c.mode==Some(Mode::Control)
                            && self.limits.control && self.sink.allows_control(&cv),"msg":msg})) {
                        return vec![];
                    }
                }
            }
            return self.error(conn,ErrorCode::NotBound,None,size);
        }
        let frame = match std::str::from_utf8(pt).map_err(|_| ErrorCode::BadFrame).and_then(parse_frame) {
            Ok(f) => f,
            Err(code) => return self.error(conn, code, None, size),
        };
        let Some(c) = self.conns.get(conn) else { return vec![] };
        let device = c.device.clone();
        let mode = c.mode;
        match (frame, mode) {
            (Frame::Hello(h), _) => self.on_hello(conn, &device, h),
            // 相手からのエラーには返事をしない（行き来が止まらなくなるのを避ける）
            (Frame::Error { .. }, _) => vec![],
            (Frame::Command(c), None) => self.error(conn, ErrorCode::HelloRequired, Some(&c.command_id), size),
            (Frame::Query { command_id }, None) => self.error(conn, ErrorCode::HelloRequired, Some(&command_id), size),
            (_, None) => self.error(conn, ErrorCode::HelloRequired, None, size),
            (Frame::Resume { conv, last_seq }, Some(m)) => self.on_resume(conn, m, conv, last_seq, size),
            (Frame::Command(c), Some(m)) => self.on_command(conn, &device, m, c, size),
            (Frame::Query { command_id }, Some(m)) => {
                if m != Mode::Control {
                    return self.error(conn, ErrorCode::ReadOnly, Some(&command_id), size);
                }
                let now = self.clock.now_ms();
                let sink = &self.sink;
                self.ledger.prune(now, |c, j| sink.binding_gen(c, j));
                let o = self.ledger.status(&device, &command_id, now);
                self.note(RecordKind::Query, Some(command_id.as_str()), Some(size), None, Some(state_result(o.state)));
                self.reply(conn, &Frame::Result { command_id, state: o.state, duplicate: false, result: o.result })
            }
            // PC から端末へ向かう種類が端末から来た
            (Frame::Event { .. } | Frame::Snapshot { .. } | Frame::Result { .. }, Some(_)) => self.error(conn, ErrorCode::BadFrame, None, size),
        }
    }

    fn on_hello(&mut self, conn: &ConnId, device: &DeviceId, h: Hello) -> Vec<Out> {
        let mut ours = Hello::ours();
        if h.caps.iter().any(|s| s == "desk.v1") { ours.caps.push("desk.v1".to_owned()); }
        let neg = negotiate(&ours, &h);
        let already = self.conns.get(conn).map(|c| c.mode.is_some()).unwrap_or(false);
        // 新しい接続だけ台数を見る（いまの接続は、契約が切れても切らない）
        if !already && self.seats.admit_new(device.as_str(), self.plan(), &self.cfg.seats) == Admit::Choose {
            self.note(RecordKind::Hello, None, None, None, Some(RecordResult::Choose));
            // 接続の一覧から外す前に、待たせている枠とこの返事を、送る順のまま暗号化しておく
            self.seal_queued(conn);
            let text = encode_frame(&Frame::Error { code: ErrorCode::ChooseDevices, command_id: None, conv: None }).unwrap_or_default();
            let mut out = match self.seal_now(conn, &text) {
                Ok(b) => vec![Out::Relay(b)],
                Err(close) => return vec![Out::Relay(close)],
            };
            self.conns.remove(conn);
            // 待たせているあいだに取り消されたら、その場で閉じる（revoke_inner）
            self.outq.entry(conn.clone()).or_default().closing = Some(device.clone());
            out.push(Out::Relay(RelayOut::Close { conn: conn.clone(), why: CloseWhy::Choose }));
            return out;
        }
        // 見るだけで登録した端末は、能力の取り決めが control でも view にする
        let mode = match (neg.mode, self.devices.get(device).map(|r| r.access)) {
            (Mode::Control, Some(DeviceAccess::View)) => Mode::View,
            (m, _) => m,
        };
        if let Some(c) = self.conns.get_mut(conn) {
            c.mode = Some(mode);
        }
        self.note(RecordKind::Hello, None, None, None, Some(mode_result(mode)));
        self.reply(conn, &Frame::Hello(ours))
    }

    fn on_resume(&mut self, conn: &ConnId, mode: Mode, conv: ConvId, last: Option<u64>, size: usize) -> Vec<Out> {
        if mode == Mode::None {
            return self.error(conn, ErrorCode::Unsupported, None, size);
        }
        let gen = match self.sink.conv_gen(&conv) {
            Some(g) if self.sink.is_bound(&conv, None) => g,
            _ => return self.error(conn, ErrorCode::NotBound, None, size),
        };
        if let Some(c) = self.conns.get_mut(conn) {
            c.subs.insert(conv.clone(), gen);
        }
        let tag = Some((conv.clone(), gen));
        match self.history.resume(&conv, last) {
            ResumePlan::Delta { events, .. } => {
                self.note(RecordKind::Resume, None, Some(size), Some(events.len()), Some(RecordResult::Delta));
                let mut out = Vec::new();
                for (seq, data) in events {
                    out.extend(self.reply_for(conn, &Frame::Event { conv: conv.clone(), seq, data }, tag.clone()));
                }
                out
            }
            ResumePlan::Snapshot { seq, snapshot, events } => {
                // まとめ（まとめを作った時点の番号）→そのあとの続き、の順に送る
                self.note(RecordKind::Resume, None, Some(size), Some(events.len()), Some(RecordResult::Snapshot));
                let mut out = self.reply_for(conn, &Frame::Snapshot { conv: conv.clone(), seq, snapshot }, tag.clone());
                for (seq, data) in events {
                    out.extend(self.reply_for(conn, &Frame::Event { conv: conv.clone(), seq, data }, tag.clone()));
                }
                out
            }
            ResumePlan::Lost { .. } => {
                // 続きもまとめも出せない：黙って新しい番号から流さず、戻れないことを伝える
                self.note(RecordKind::Resume, None, Some(size), None, Some(RecordResult::Lost));
                self.reply(conn, &Frame::Error { code: ErrorCode::HistoryLost, command_id: None, conv: Some(conv) })
            }
        }
    }

    fn on_command(&mut self, conn: &ConnId, device: &DeviceId, mode: Mode, c: CommandFrame, size: usize) -> Vec<Out> {
        let id = c.command_id.clone();
        let answer = |state: CommandState, duplicate: bool, result: Option<Value>| Frame::Result { command_id: id.clone(), state, duplicate, result };
        // 見るだけの端末・見るだけにした共有（組織の制限など）の会話への命令は断る
        if mode != Mode::Control || !self.sink.allows_control(&c.conv) || !self.limits.control {
            return self.error(conn, ErrorCode::ReadOnly, Some(&id), size);
        }
        if !self.devices.contains_key(device) {
            self.note(RecordKind::Command, Some(id.as_str()), Some(size), None, Some(RecordResult::Revoked));
            return self.reply(conn, &answer(CommandState::Revoked, false, None));
        }
        let now = self.clock.now_ms();
        let sink = &self.sink;
        self.ledger.prune(now, |c, j| sink.binding_gen(c, j));
        match self.ledger.seen(device, &id, now) {
            Seen::New => {}
            Seen::Again(o) => {
                // 同じ番号：実行せず前の結果を返す（受け付けたあとに失敗したものも、再送では実行しない）
                self.note(RecordKind::Command, Some(id.as_str()), Some(size), None, Some(RecordResult::Duplicate));
                return self.reply(conn, &answer(o.state, true, o.result));
            }
            Seen::OtherDevice => {
                // 別の端末が使った番号：前の結果は見せず、実行もしない
                self.note(RecordKind::Command, Some(id.as_str()), Some(size), None, Some(RecordResult::Failed));
                return self.reply(conn, &answer(CommandState::Failed, false, None));
            }
        }
        if !self.remote_allowed() {
            self.note(RecordKind::Command, Some(id.as_str()), Some(size), None, Some(RecordResult::Offline));
            return self.reply(conn, &answer(CommandState::Offline, false, None));
        }
        // 紐付けの無い会話・仕事の番号だけでは実行しない。この接続が見ている会話（resume で選んだ会話）でなければ実行しない
        // （停止も、認証済みでいまつながっている接続から、その接続の対象にだけ通す）
        if !self.watches(conn, &c.conv) || !self.sink.is_bound(&c.conv, c.job.as_ref()) {
            self.note(RecordKind::Command, Some(id.as_str()), Some(size), None, Some(RecordResult::NotBound));
            return self.reply(conn, &answer(CommandState::Rejected, false, None));
        }
        let opened = self.conns.get(conn).map(|c| c.opened).unwrap_or(0);
        let accepted = AcceptedCommand::new(Origin::Remote { device: device.clone(), command_id: id.clone() }, c.conv, c.job, c.kind, c.payload).from_line(conn, opened);
        let stop_gen = match self.ledger.begin(&self.sink, &accepted, now) {
            Begin::Prev(o) => {
                self.note(RecordKind::Command, Some(id.as_str()), Some(size), None, Some(RecordResult::Duplicate));
                return self.reply(conn, &answer(o.state, true, o.result));
            }
            Begin::NotRemote => return self.reply(conn, &answer(CommandState::Rejected, false, None)),
            Begin::Go { stop_gen } => stop_gen,
        };
        let ticket = if self.pending.len() < MAX_PENDING { new_ticket() } else { None };
        let dispatched = match &ticket {
            Some(t) => self.sink.dispatch(&accepted, t),
            None => Dispatch::Done(Err(SinkError::NotAccepted)),
        };
        match (dispatched, ticket) {
            (Dispatch::Pending, Some(ticket)) => {
                // 窓へ渡した：返事は後で届く（`window_reply`）。そのあいだも PC 役は止まらない
                let job_gen = accepted.job().and_then(|j| self.sink.binding_gen(accepted.conv(), j));
                let conv_gen = self.sink.conv_gen(accepted.conv());
                let deadline_ms = now + self.cfg.window_wait_ms;
                self.pending.insert(
                    ticket,
                    Pending { cmd: accepted, conn: conn.clone(), opened, device: device.clone(), command_id: id, stop_gen, job_gen, conv_gen, deadline_ms, claimed: false, size },
                );
                vec![]
            }
            (Dispatch::Pending, None) | (Dispatch::Done(_), None) => {
                let o = self.ledger.finish(&accepted, stop_gen, Err(SinkError::NotAccepted), now);
                self.note(RecordKind::Command, Some(id.as_str()), Some(size), None, Some(state_result(o.state)));
                self.reply(conn, &answer(o.state, false, o.result))
            }
            (Dispatch::Done(r), Some(_)) => {
                let o = self.ledger.finish(&accepted, stop_gen, r, now);
                self.note(RecordKind::Command, Some(id.as_str()), Some(size), None, Some(state_result(o.state)));
                self.reply(conn, &answer(o.state, false, o.result))
            }
        }
    }

    /// その接続が、いまの共有のその会話を見ているか（段2：resume で選んだ会話で、紐付けの世代がいまと同じ）。
    fn watches(&self, conn: &ConnId, conv: &ConvId) -> bool {
        if !self.cfg.commands_need_target {
            return true;
        }
        let now_gen = self.sink.conv_gen(conv);
        now_gen.is_some() && self.conns.get(conn).is_some_and(|x| x.subs.get(conv) == now_gen.as_ref())
    }

    // ───────────── 窓へ渡した命令（段2） ─────────────

    /// 試験だけ：窓の返事を待つ時間を変える
    #[cfg(test)]
    pub fn cfg_window_wait_for_test(&mut self, ms: u64) {
        self.cfg.window_wait_ms = ms;
    }

    /// 窓へ渡して返事を待っている命令の数
    pub fn pending_commands(&self) -> usize {
        self.pending.len()
    }

    /// 窓が会話へ入れる直前に呼ぶ確かめ。通すのは、その命令を出した接続がいまも生きていて（認証済み・操作の取り決め・
    /// 端末が取り消されていない・その会話を見ている）、紐付けが渡したときと同じ世代で、期限の内で、本人の部屋との線が来ているときだけ。
    /// 1 つの札は 1 回だけ通す。通さなかった札は、そのあとも通さない。
    pub fn claim(&mut self, ticket: &str) -> bool {
        let now = self.clock.now_ms();
        let unix = self.clock.unix_ms();
        let ok = match self.pending.get(ticket) {
            Some(p) if !p.claimed && now < p.deadline_ms => {
                // 同じ接続の番号・同じ端末で開き直した接続は、命令を出した接続ではない（切れた接続の命令を新しい接続で通さない）
                let conn_live = self.conns.get(&p.conn).is_some_and(|c| c.device == p.device && c.opened == p.opened && c.ready && c.mode == Some(Mode::Control) && c.until_ms.is_none_or(|u| u > unix));
                let conv = p.cmd.conv();
                let bound = self.sink.is_bound(conv, p.cmd.job())
                    && p.cmd.job().and_then(|j| self.sink.binding_gen(conv, j)) == p.job_gen
                    && self.sink.conv_gen(conv) == p.conv_gen;
                conn_live
                    && self.devices.get(&p.device).is_some_and(|r| r.access == DeviceAccess::Control)
                    && self.sink.allows_control(conv)
                    && self.limits.control
                    && self.watches(&p.conn, conv)
                    && bound
                    && self.remote_allowed()
            }
            _ => false,
        };
        match self.pending.get_mut(ticket) {
            Some(p) if ok => p.claimed = true,
            // 通さなかった札は、もう通さない（期限まで待たずに「入れていない」で終える）
            Some(p) if !p.claimed => p.deadline_ms = 0,
            _ => {}
        }
        ok
    }

    /// 窓の返事。`ok`＝会話へ入れた。確かめ（`claim`）を通していない札の「入れた」は、入ったか分からない扱いにする。
    pub fn window_reply(&mut self, ticket: &str, ok: bool) -> Vec<RelayOut> {
        let Some(claimed) = self.pending.get(ticket).map(|p| p.claimed) else { return vec![] };
        let r = match (ok, claimed) {
            (true, true) => Ok(serde_json::json!({ "ok": true })),
            (true, false) => Err(SinkError::AfterAccept),
            (false, _) => Err(SinkError::NotAccepted),
        };
        let out = self.finish_pending(ticket, r);
        self.pace(out)
    }

    /// 返事の期限を過ぎた命令を終える。確かめを通したもの＝入ったか分からない（再送では実行しない）。
    /// 確かめを通していないもの＝入れていない（札はもう通らないので、送り直せる）。
    pub fn expire(&mut self) -> Vec<RelayOut> {
        let now = self.clock.now_ms();
        let due: Vec<(String, bool)> = self.pending.iter().filter(|(_, p)| now >= p.deadline_ms).map(|(t, p)| (t.clone(), p.claimed)).collect();
        // 札の期限が過ぎた接続も閉じる（端末が何も送らずに見ているだけでも、期限で止まる）
        let mut out = self.close_expired_conns();
        for (t, claimed) in due {
            out.extend(self.finish_pending(&t, Err(if claimed { SinkError::AfterAccept } else { SinkError::NotAccepted })));
        }
        self.pace(out)
    }

    /// 次に `expire` で終わる命令・札の期限が切れる接続までのミリ秒（どちらも無ければ None）。
    pub fn next_deadline_in_ms(&self) -> Option<u64> {
        let now = self.clock.now_ms();
        let unix = self.clock.unix_ms();
        let cmds = self.pending.values().map(|p| p.deadline_ms.saturating_sub(now));
        let conns = self.conns.values().filter_map(|c| c.until_ms).map(|u| u.saturating_sub(unix));
        cmds.chain(conns).min()
    }

    /// 札の期限が過ぎた接続を閉じる。
    fn close_expired_conns(&mut self) -> Vec<Out> {
        let now = self.clock.unix_ms();
        let gone: Vec<ConnId> = self.conns.iter().filter(|(_, c)| c.until_ms.is_some_and(|u| u <= now)).map(|(id, _)| id.clone()).collect();
        let mut out = Vec::new();
        for conn in gone {
            self.conns.remove(&conn);
            self.outq.remove(&conn);
            self.note(RecordKind::Open, None, None, None, Some(RecordResult::Expired));
            out.push(Out::Relay(RelayOut::Close { conn, why: CloseWhy::Expired }));
        }
        out
    }

    fn finish_pending(&mut self, ticket: &str, r: Result<Value, SinkError>) -> Vec<Out> {
        let Some(p) = self.pending.remove(ticket) else { return vec![] };
        let now = self.clock.now_ms();
        let o = self.ledger.finish(&p.cmd, p.stop_gen, r, now);
        self.note(RecordKind::Command, Some(p.command_id.as_str()), Some(p.size), None, Some(state_result(o.state)));
        // 結果は、その命令を出した接続がまだあれば返す（切れていれば、端末は照会で知る）
        if self.conns.get(&p.conn).is_some_and(|c| c.device == p.device) {
            return self.reply(&p.conn, &Frame::Result { command_id: p.command_id, state: o.state, duplicate: false, result: o.result });
        }
        vec![]
    }
}

/// 窓へ渡す札（32 バイトの乱数・base64url）。
fn new_ticket() -> Option<String> {
    let mut raw = [0u8; 32];
    getrandom::fill(&mut raw).ok()?;
    Some(URL_SAFE_NO_PAD.encode(raw))
}
