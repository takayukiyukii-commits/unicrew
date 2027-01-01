//! 遠隔の命令の受け口と、重複の扱い。
//!
//! - 同じ命令の番号は実行せず、前の結果を返す。番号は 24 時間覚える（時計は差し替えられる）。期限を過ぎた番号は、照会でも「知らない」を返す。
//! - 受け付けたあとに失敗した命令は、再送されても実行しない。照会には「分からない」を返す。
//! - 停止は、同じ仕事に何度届いても（番号が違っても）同じ結果を返す。2回目からは実行しない。
//!   停止の結果は番号の期限（24時間）では捨てず、その仕事の紐付けが残っている間は持つ。
//!   紐付けには世代（`CommandSink::binding_gen`）があり、外して付け直した仕事は別の仕事として扱う（前の停止の結果を返さない）。
//! - 命令を実際に会話へ渡すのは `CommandSink`。この段では模擬（mock.rs）だけで、本体の会話にはつながない。
//! - `AcceptedCommand` は、紐付けを確かめた PC 役（pc.rs）だけが作る。項目は外から書けない（読むだけ）。

use super::protocol::{CommandId, CommandKind, CommandState, ConnId, ConvId, DeviceId, JobId};
use serde_json::Value;
use std::collections::HashMap;

/// 命令の出どころ。
#[derive(Clone, Debug, PartialEq)]
pub enum Origin {
    /// 端末から（命令の番号つき）
    Remote { device: DeviceId, command_id: CommandId },
    /// PC の前での操作
    Local,
}

/// 紐付けを確かめたあとの命令。作れるのは remote_relay の中（PC 役）だけ。
#[derive(Clone, Debug, PartialEq)]
pub struct AcceptedCommand {
    origin: Origin,
    conv: ConvId,
    job: Option<JobId>,
    kind: CommandKind,
    payload: Option<Value>,
    /// 命令が届いた接続と、その接続をつないだ回。同じ端末が画面を2つ開いていることがあるので、窓へ一緒に渡す
    line: Option<(ConnId, u64)>,
}

impl AcceptedCommand {
    /// 紐付けを確かめた呼び出し側だけが使う。
    pub(super) fn new(origin: Origin, conv: ConvId, job: Option<JobId>, kind: CommandKind, payload: Option<Value>) -> Self {
        Self { origin, conv, job, kind, payload, line: None }
    }
    /// 届いた接続を付ける。中継が付けた番号だけを使う（端末が名乗った番号ではない）。
    pub(super) fn from_line(mut self, conn: &ConnId, opened: u64) -> Self {
        self.line = Some((conn.clone(), opened));
        self
    }
    pub fn line(&self) -> Option<&(ConnId, u64)> {
        self.line.as_ref()
    }
    pub fn origin(&self) -> &Origin {
        &self.origin
    }
    pub fn conv(&self) -> &ConvId {
        &self.conv
    }
    pub fn job(&self) -> Option<&JobId> {
        self.job.as_ref()
    }
    pub fn kind(&self) -> CommandKind {
        self.kind
    }
    pub fn payload(&self) -> Option<&Value> {
        self.payload.as_ref()
    }
}

/// PC の前での操作の依頼（まだ紐付けを確かめていない）。`RemotePc::local_command` に渡す。
#[derive(Clone, Debug, PartialEq)]
pub struct LocalCommand {
    pub conv: ConvId,
    pub job: Option<JobId>,
    pub kind: CommandKind,
    pub payload: Option<Value>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SinkError {
    /// 受け付ける前に断った（実行していない。再送されたら、そのとき改めて確かめる）
    NotAccepted,
    /// 受け付けたあとに失敗した（実行されたか分からない。再送されても実行しない）
    AfterAccept,
}

/// 窓へ渡したあとの返事を待つ形の受け口（段2の `WindowSink`）が返すもの。
#[derive(Clone, Debug, PartialEq)]
pub enum Dispatch {
    /// その場で結果が出た
    Done(Result<Value, SinkError>),
    /// 渡した。結果は後で `RemotePc::window_reply`（か期限切れ）で届く。PC 役の糸は待たない
    Pending,
}

/// 命令を会話へ渡す受け口。
pub trait CommandSink {
    /// 会話（と仕事）の紐付けがあるか。job が Some なら、その仕事がその会話のものであること。実行はしない。
    /// 操作を伴わない、登録済みの端末からの購読。返事はその接続だけに渡す。
    fn desk(&self, _msg: Value) -> bool { false }
    fn is_bound(&self, conv: &ConvId, job: Option<&JobId>) -> bool;
    /// 仕事の紐付けの世代。紐付けが無ければ None。外して付け直したら、前と違う値を返すこと。
    fn binding_gen(&self, conv: &ConvId, job: &JobId) -> Option<u64>;
    /// 実行する。
    fn execute(&mut self, cmd: &AcceptedCommand) -> Result<Value, SinkError>;
    /// その会話の共有が操作を許しているか（組織の制限などで見るだけにしたときは false）。
    /// false の会話への遠隔の命令は、見るだけの端末と同じく `read_only` で断る。紐付けの無い会話は true（紐付けの確かめで断る）。
    fn allows_control(&self, _conv: &ConvId) -> bool {
        true
    }
    /// 会話の紐付けの世代（その会話が共有に現れるたびに新しくなる）。端末の購読（resume）と送り待ちの枠はこの値を覚え、
    /// 違えば（共有が終わった・切り替わった）捨てる。紐付けの無い会話は None。
    fn conv_gen(&self, conv: &ConvId) -> Option<u64> {
        self.is_bound(conv, None).then_some(0)
    }
    /// 端末からの命令を渡す。既定はその場で `execute` する。`ticket` は、後で結果を届けるときの札（PC 役が作る）。
    fn dispatch(&mut self, cmd: &AcceptedCommand, _ticket: &str) -> Dispatch {
        Dispatch::Done(self.execute(cmd))
    }
}

/// `Ledger::begin` の結果。
pub enum Begin {
    /// 前の結果を返す（同じ仕事への停止）
    Prev(Outcome),
    /// 実行してよい。結果は `Ledger::finish` に渡す
    Go { stop_gen: Option<u64> },
    /// 端末からの命令でない
    NotRemote,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Outcome {
    pub state: CommandState,
    pub result: Option<Value>,
}

struct Entry {
    device: DeviceId,
    outcome: Outcome,
    at_ms: u64,
}

/// 命令の番号の台帳。
pub struct Ledger {
    ttl_ms: u64,
    entries: HashMap<CommandId, Entry>,
    /// 停止の結果（会話・仕事ごと・紐付けの世代つき）。番号の期限では捨てず、紐付けが無くなったか世代が変わったら捨てる
    stops: HashMap<(ConvId, JobId), (u64, Outcome)>,
}

/// 台帳を引いた結果。
pub enum Seen {
    /// 初めての番号
    New,
    /// 同じ端末の同じ番号（前の結果）
    Again(Outcome),
    /// 別の端末が使った番号（中身は見せない）
    OtherDevice,
}

impl Ledger {
    pub fn new(ttl_ms: u64) -> Self {
        Self { ttl_ms, entries: HashMap::new(), stops: HashMap::new() }
    }

    fn live(&self, e: &Entry, now_ms: u64) -> bool {
        now_ms.saturating_sub(e.at_ms) < self.ttl_ms
    }

    /// 覚える期間を過ぎた番号と、紐付けが無くなった（世代が変わった）仕事の停止の結果を捨てる。
    pub fn prune(&mut self, now_ms: u64, gen_of: impl Fn(&ConvId, &JobId) -> Option<u64>) {
        let ttl = self.ttl_ms;
        self.entries.retain(|_, e| now_ms.saturating_sub(e.at_ms) < ttl);
        self.stops.retain(|(c, j), (g, _)| gen_of(c, j) == Some(*g));
    }

    /// 期限を過ぎた番号は、捨てる前でも初めての番号として扱う。
    pub fn seen(&self, device: &DeviceId, id: &CommandId, now_ms: u64) -> Seen {
        match self.entries.get(id) {
            Some(e) if !self.live(e, now_ms) => Seen::New,
            None => Seen::New,
            Some(e) if &e.device == device => Seen::Again(e.outcome.clone()),
            Some(_) => Seen::OtherDevice,
        }
    }

    pub fn record(&mut self, device: &DeviceId, id: &CommandId, outcome: Outcome, now_ms: u64) {
        self.entries.insert(id.clone(), Entry { device: device.clone(), outcome, at_ms: now_ms });
    }

    /// 受け付ける前に断ったもの：覚えない（再送のときに改めて確かめる）。
    pub fn forget(&mut self, id: &CommandId) {
        self.entries.remove(id);
    }

    /// 同じ世代の紐付けの仕事への停止の結果。
    pub fn stop_result(&self, conv: &ConvId, job: &JobId, gen: u64) -> Option<Outcome> {
        self.stops.get(&(conv.clone(), job.clone())).filter(|(g, _)| *g == gen).map(|(_, o)| o.clone())
    }

    pub fn record_stop(&mut self, conv: &ConvId, job: &JobId, gen: u64, outcome: Outcome) {
        self.stops.insert((conv.clone(), job.clone()), (gen, outcome));
    }

    /// 照会：同じ端末の番号の結果を見るだけ（実行しない）。知らない番号・別の端末の番号・期限を過ぎた番号は None。
    pub fn status(&self, device: &DeviceId, id: &CommandId, now_ms: u64) -> Outcome {
        match self.entries.get(id) {
            Some(e) if &e.device == device && self.live(e, now_ms) => e.outcome.clone(),
            _ => Outcome { state: CommandState::None, result: None },
        }
    }

    /// 遠隔の命令の流れ（本人の部屋との線・取り消し・紐付けの確かめは呼び出し側が先に済ませる）。
    /// 返り値＝(結果, 重複か, 実行したか)。端末からの命令（`Origin::Remote`）だけを受ける。
    pub fn run(&mut self, sink: &mut dyn CommandSink, cmd: AcceptedCommand, now_ms: u64) -> (Outcome, bool, bool) {
        match self.begin(sink, &cmd, now_ms) {
            Begin::NotRemote => (Outcome { state: CommandState::Rejected, result: None }, false, false),
            Begin::Prev(prev) => (prev, true, false),
            Begin::Go { stop_gen } => {
                let r = sink.execute(&cmd);
                let ran = !matches!(r, Err(SinkError::NotAccepted));
                (self.finish(&cmd, stop_gen, r, now_ms), false, ran)
            }
        }
    }

    /// 実行の前半：同じ仕事への停止なら前の結果、そうでなければ「受け付けた（途中）」として残す。
    /// 停止は、結果が出る前から「途中」として仕事に残す（窓の返事を待つあいだに別の番号の停止が来ても、2回は渡さない）。
    pub fn begin(&mut self, sink: &dyn CommandSink, cmd: &AcceptedCommand, now_ms: u64) -> Begin {
        let Origin::Remote { device, command_id } = cmd.origin.clone() else {
            // PC の前の操作は台帳に載せない（番号が無い）
            return Begin::NotRemote;
        };
        // 停止：同じ仕事（同じ世代の紐付け）への停止は、番号が違っても前の結果を返す（2回目からは実行しない）
        let stop_gen = match (&cmd.job, cmd.kind) {
            (Some(job), CommandKind::Stop) => sink.binding_gen(&cmd.conv, job),
            _ => None,
        };
        if let (Some(job), Some(gen)) = (&cmd.job, stop_gen) {
            if let Some(prev) = self.stop_result(&cmd.conv, job, gen) {
                self.record(&device, &command_id, prev.clone(), now_ms);
                return Begin::Prev(prev);
            }
        }
        // 実行の前に「受け付けた（途中）」として残す。途中で落ちても、再送では実行しない
        let pending = Outcome { state: CommandState::Unknown, result: None };
        self.record(&device, &command_id, pending.clone(), now_ms);
        if let (Some(job), Some(gen)) = (&cmd.job, stop_gen) {
            self.record_stop(&cmd.conv, job, gen, pending);
        }
        Begin::Go { stop_gen }
    }

    /// 実行の後半：結果を残す。受け付ける前に断ったものは覚えない（停止の「途中」も外す）。
    pub fn finish(&mut self, cmd: &AcceptedCommand, stop_gen: Option<u64>, r: Result<Value, SinkError>, now_ms: u64) -> Outcome {
        let Origin::Remote { device, command_id } = cmd.origin.clone() else {
            return Outcome { state: CommandState::Rejected, result: None };
        };
        let outcome = match r {
            Ok(v) => Outcome { state: CommandState::Done, result: Some(v) },
            Err(SinkError::AfterAccept) => Outcome { state: CommandState::Unknown, result: None },
            Err(SinkError::NotAccepted) => {
                self.forget(&command_id);
                if let (Some(job), Some(gen)) = (&cmd.job, stop_gen) {
                    let key = (cmd.conv.clone(), job.clone());
                    if self.stops.get(&key).is_some_and(|(g, _)| *g == gen) {
                        self.stops.remove(&key);
                    }
                }
                return Outcome { state: CommandState::Rejected, result: None };
            }
        };
        self.record(&device, &command_id, outcome.clone(), now_ms);
        if let (Some(job), Some(gen)) = (&cmd.job, stop_gen) {
            self.record_stop(&cmd.conv, job, gen, outcome.clone());
        }
        outcome
    }
}
