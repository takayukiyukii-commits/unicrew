//! 中継との線（段2）。PC 役（`RemotePc`）を1つ持ち、中継の `/pc/<自分の PC の番号>` へ WebSocket でつなぐ
//! （中継は道の名前で、その PC の部屋を選ぶ。札に書かれた PC と違う道では、名乗りを断られる）。
//!
//! - つなぐと、PC 用の札・失効の世代・許した端末の一覧で名乗る（`register`）。`registered` が返ったら線が来たとみなす。
//! - 待たせている枠は、`next_flush_in_ms` のとおりに `flush` して渡す（PC 役が 1 枠ごとに間を空ける）。
//! - 中継へ `beat_every` ごとに ping を送り、pong が返るたびに `owner_beat`（本人の部屋との線）を打つ。
//!   pong が来なくなって 20 秒（`RelayConfig::owner_line_timeout_ms`）たつと、PC 役が遠隔の命令を `offline` で断る。
//! - 線が切れたら、PC 役の接続と待たせていた枠を全部捨て（`relay_line_lost`）、間を空けてつなぎ直す（倍々・上限あり）。
//!   切れている間も、会話の出来事は PC 役の記録に足す（端末がつなぎ直して続きを頼めば、欠けなく戻る）。
//! - PC 役は、この線を作り直しても作り直さない（命令の台帳・失効の世代・登録を、つなぎ直しで巻き戻さない）。
//! - 命令を窓へ渡しても、返事は待たない（`WindowSink` は渡すだけ）。窓の確かめ（`Ctl::Check`）と返事（`Ctl::Reply`）は
//!   この糸に届き、PC 役が札ごとに当てはめる。待つあいだも、端末の切断・取り消し・出来事・ping はその場で受ける。
//! - 中継から close が来たら、close を返してから線を閉じる（RFC 6455 §5.5.1）。
//! - 端末の札は、中継が確かめたあとに PC も自分で確かめる（`ticket::verify_ticket`：署名・PC の番号・端末・行き先の中継・世代・期限）。
//!   期限は接続ごとに持ち、中身を受けるたび・出来事を送る前・期限の時刻に見る（見ているだけの端末も期限で止まる）。同じ接続のまま札を取り替えられる（`{t:"ticket", conn, ticket}`）。
//!   信頼の一覧（`LineConfig::trust`）が空の PC は、端末の接続を開かない。信頼の一覧は中継からは受けない（`Ctl::Trust` で本体が渡す）。
//! - 本人の部屋の知らせ（取り消し・組織の制限・端末の登録）は、署名（`jws`）の中身だけを使う。署名の無い・通らない知らせは数えて捨てる。
//! - PC の札も同じ線のまま取り替える（`Ctl::PcTicket`）。
//!
//! 値（札・鍵・本文）は記録・画面・ログに出さない（数だけを `LineStatus` に持つ）。

use super::clock::{Clock, SystemClock};
use super::commands::CommandSink;
use super::noise::{device_id_for, PcKeys};
use super::pc::{CloseWhy, DeviceAccess, OrgLimits, OwnerState, RelayConfig, RelayIn, RelayOut, RemotePc};
use super::protocol::{encode_frame, ConnId, ConvId, DeviceId, Frame, PcId};
use super::ticket::{self, Trust};
use super::ws::{self, WsMsg, WsWriter};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddrV4;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, oneshot};
use tokio::time::{sleep, sleep_until, Instant};
use zeroize::Zeroizing;

pub struct LineConfig {
    pub addr: SocketAddrV4,
    /// TLS でつなぐ中継（あればこちらを使い、`addr` は使わない）。行き先は `dest` の決まりを通ったものだけ
    pub secure: Option<ws::SecureRelay>,
    pub ticket: Zeroizing<String>,
    /// ping を送る間（pong が返るたびに本人の部屋との線を打つ）
    pub beat_every: Duration,
    /// つなぎ直すまでの最初の間と上限
    pub retry_min: Duration,
    pub retry_max: Duration,
    /// つないでから名乗りの返事（registered）を待つ時間
    pub register_wait: Duration,
    /// まとめ（snapshot）を必ず渡す間（出来事の数）。PC 役の直近の件数より小さくする（超える前に渡す）。枠に収まるまとめは、この間を待たずに毎回渡す
    pub snapshot_every: usize,
    pub relay: RelayConfig,
    /// 札と本人の部屋の知らせを確かめる鍵の一覧（JWKS から作る）。空なら端末の接続を開かない
    pub trust: Trust,
    /// 札に書かれているべき行き先の中継。None＝PC の札（署名を確かめたもの）に書かれた中継
    pub relay_id: Option<String>,
    /// 本人の部屋との前後関係（番号・世代・組織の制限・待っている登録・登録した端末）を残すファイル。None＝残さない（起動し直すと 0 から）
    pub state_path: Option<PathBuf>,
    /// 本人がすべて取り消した回数。以前の線の遅い書き込みで許可を戻さない。
    pub authority: Option<u64>,
    /// PC の札の送り元（`{"ticket": …}` の JSON。本番では UNIHUB の別の線。手元では中継の台本が書き直す）。None＝取り替えない
    pub pc_ticket_file: Option<PathBuf>,
    /// 送り元を読む間
    pub pc_ticket_poll: Duration,
}

impl LineConfig {
    pub fn new(addr: SocketAddrV4, ticket: Zeroizing<String>) -> Self {
        let relay = RelayConfig::default();
        Self {
            addr,
            secure: None,
            ticket,
            beat_every: Duration::from_secs(5),
            retry_min: Duration::from_millis(500),
            retry_max: Duration::from_secs(30),
            register_wait: Duration::from_secs(5),
            snapshot_every: (relay.keep_events / 4).max(1),
            relay,
            trust: Trust::default(),
            relay_id: None,
            state_path: None,
            authority: None,
            pc_ticket_file: None,
            pc_ticket_poll: Duration::from_secs(20),
        }
    }
}

/// 待っている登録と組織の制限（PC の前の画面に出すもの。公開鍵と範囲だけで秘密ではない）
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnerView {
    pub devices: Vec<([u8;32],DeviceAccess)>,
    pub online: Vec<DeviceId>,
    pub enrollments: Vec<([u8; 32], DeviceAccess)>,
    pub limits: OrgLimits,
    /// 端末を外した回数（失効の世代）。まだ許していない端末を外したときも増える
    pub gen: u64,
}

/// 残した状態を読む。無い・読めない・形が違う・別の PC の状態なら None（0 から始める）。
#[cfg(test)]
pub(super) fn load_owner_state(path: &Path, pc: &PcId) -> Option<OwnerState> {
    load_at(path, pc, None)
}

pub(super) fn load_at(path: &Path, pc: &PcId, authority: Option<u64>) -> Option<OwnerState> {
    let raw = std::fs::read(path).ok()?;
    if raw.len() > 64 * 1024 {
        return None;
    }
    let value: Value = serde_json::from_slice(&raw).ok()?;
    let mut saved = OwnerState::from_json(&value, pc)?;
    if value.get("authority").and_then(Value::as_u64) != authority {
        saved.gen = saved.gen.saturating_add(1);
        saved.devices.clear();
        saved.enrolls.clear();
    }
    Some(saved)
}

/// 状態を残す（一時ファイルに書いてから名前を替える。途中で落ちても半端なファイルを残さない）。
/// 書けなかったら、前のファイルを消す（古い状態で起動すると、PC の前で取り消した端末が戻るため。消えていれば 0 から始まり、
/// 本人の部屋の台帳が全部の取り消しから渡し直す＝広げない側）。消せたかを返す。
#[cfg(test)]
pub(super) fn save_owner_state(path: &Path, pc: &PcId, st: &OwnerState) -> Result<(), bool> {
    save_at(path, pc, st, None)
}

pub(super) fn save_at(path: &Path, pc: &PcId, st: &OwnerState, authority: Option<u64>) -> Result<(), bool> {
    let tmp = path.with_extension("json.tmp");
    let mut value = st.to_json(pc);
    if let Some(n) = authority { value["authority"] = json!(n); }
    let body = value.to_string();
    let wrote = std::fs::write(&tmp, body.as_bytes()).and_then(|_| std::fs::rename(&tmp, path));
    if wrote.is_ok() {
        return Ok(());
    }
    let _ = std::fs::remove_file(&tmp);
    Err(match std::fs::remove_file(path) {
        Ok(()) => true,
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    })
}

/// 送り元から PC の札を読む（`{"ticket": …}`）。読めなければ None。
fn read_pc_ticket(path: &Path) -> Option<Zeroizing<String>> {
    let raw = Zeroizing::new(std::fs::read(path).ok()?);
    if raw.len() > 8 * 1024 {
        return None;
    }
    let v: Value = serde_json::from_slice(&raw).ok()?;
    let t = v.get("ticket")?.as_str()?;
    (!t.is_empty() && t.len() <= 2048).then(|| Zeroizing::new(t.to_string()))
}

/// 線へ頼むこと。
pub enum Ctl {
    Desk { conn: ConnId, opened: u64, device: DeviceId, conv: ConvId, msg: Value, reply: oneshot::Sender<bool> },
    /// 会話の表示が変わった。`data` は前の出来事からの差分、`full` はこの出来事のあとの表示全体（まとめに使う）
    Emit { conv: ConvId, data: Value, full: Value },
    /// 端末を取り消す（None＝全部）。失効の世代を上げ、中継にも許した端末の一覧を渡し直す
    Revoke { device: Option<DeviceId> },
    /// 端末を登録する
    Register { public: [u8; 32], access: DeviceAccess },
    /// 試験だけ：中継との線をこちらから切る
    DropLine,
    /// 試験だけ：pong が来ても本人の部屋との線を打たない（線は生きているのに、本人の部屋の返事が来ない形）
    Beats(bool),
    /// 窓が会話へ入れる直前の確かめ（`RemotePc::claim`）。答えを `reply` に返す
    Check { ticket: String, reply: oneshot::Sender<bool> },
    /// 窓の返事（会話へ入れたか）
    Reply { ticket: String, ok: bool },
    /// 札と知らせを確かめる鍵の一覧を替える（鍵の取り替え。本体が UNIHUB との別の線で受けたもの）
    Trust(Trust),
    /// PC の札を取り替える（線があれば同じ線のまま中継へ渡す。次の名乗りもこの札で）
    PcTicket(Zeroizing<String>),
    /// PC の前で「この端末を許す」を押した（本人の部屋で登録して、許すのを待っている端末だけ）
    Approve { public: [u8; 32], reply: oneshot::Sender<bool> },
    /// PC の前で「断る」を押した（待っている一覧から外し、中継にも伝える＝スマホが待ち続けない）
    Decline { public: [u8; 32], reply: oneshot::Sender<bool> },
    /// 許すのを待っている端末の一覧と組織の制限（公開鍵と範囲。秘密ではない）
    Enrollments { reply: oneshot::Sender<OwnerView> },
    Stop,
}

/// 線の様子（数だけ。値は持たない）。
#[derive(Default)]
pub struct LineStatus {
    pub connect_failed: AtomicBool,
    pub tls_failed: AtomicBool,
    pub connected: AtomicBool,
    /// 名乗りまで済んだ線の数（つなぎ直すたびに増える）
    pub lines: AtomicU64,
    pub emitted: AtomicU64,
    pub emit_failed: AtomicU64,
    /// 中継が運ばなかった（refused）数
    pub refused: AtomicU64,
    /// いまの失効の世代（取り消すたびに上がる）
    pub gen: AtomicU64,
    /// PC が自分で確かめて断った端末の札（開くとき・取り替えのとき）
    pub tickets_refused: AtomicU64,
    /// 署名の無い・通らない・自分宛てでない本人の部屋の知らせ
    pub owner_refused: AtomicU64,
    /// 中継が PC の札の取り替えを断った
    pub pc_ticket_refused: AtomicU64,
    /// 組織が遠隔を止めている／操作を止めている（本人の部屋から届いた制限）
    pub org_remote_off: AtomicBool,
    pub org_control_off: AtomicBool,
    /// 許すのを待っている端末の数
    pub enrollments: AtomicU64,
    /// 本人の部屋との前後関係を残せなかった（そのとき前のファイルを消したか：消せなければ `state_stale`）
    pub state_save_failed: AtomicU64,
    pub state_stale: AtomicBool,
    /// 起動の時に、前の状態を読んで当てはめたか
    pub state_restored: AtomicBool,
    /// PC の札を取り替えた（中継が受けた）数
    pub pc_ticket_swapped: AtomicU64,
}

pub struct LineHandle {
    // 接続・名乗りの最中は命令の列をまだ読めないため、停止を別にも知らせる。
    closing: tokio::sync::watch::Sender<()>,
    tx: mpsc::UnboundedSender<Ctl>,
    pub status: Arc<LineStatus>,
    pc_public: [u8; 32],
    thread: Option<std::thread::JoinHandle<()>>,
}

impl LineHandle {
    pub fn send(&self, c: Ctl) -> bool {
        if matches!(c, Ctl::Stop) { self.closing.send_replace(()); }
        self.tx.send(c).is_ok()
    }
    /// 線へ頼む口（窓の返事を、別の糸から渡すため）
    pub fn sender(&self) -> mpsc::UnboundedSender<Ctl> {
        self.tx.clone()
    }
    /// PC の静的公開鍵（端末に渡す。秘密ではない）
    pub fn pc_public(&self) -> [u8; 32] {
        self.pc_public
    }
    pub fn connected(&self) -> bool {
        self.status.connected.load(Ordering::Acquire)
    }
    /// 止めて、糸が終わるのを待つ。
    pub fn stop(mut self) {
        let _ = self.send(Ctl::Stop);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for LineHandle {
    fn drop(&mut self) {
        let _ = self.send(Ctl::Stop);
    }
}

/// 線を専用の糸で始める。PC 役はここで1つだけ作る。
pub fn start<S: CommandSink + Send + 'static>(
    cfg: LineConfig,
    pc_id: PcId,
    keys: PcKeys,
    devices: Vec<([u8; 32], DeviceAccess)>,
    sink: S,
) -> std::io::Result<LineHandle> {
    let (tx, rx) = mpsc::unbounded_channel();
    let (closing, closed) = tokio::sync::watch::channel(());
    let status = Arc::new(LineStatus::default());
    let pc_public = *keys.public();
    let st = status.clone();
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    let thread = std::thread::Builder::new().name("remote-relay-line".into()).spawn(move || {
        let mut pc = RemotePc::new(pc_id, keys, cfg.relay, SystemClock::new(), sink);
        if let Some(s) = cfg.state_path.as_deref().and_then(|p| load_at(p, pc.pc_id(), cfg.authority)) {
            pc.restore_owner_state(s);
            st.state_restored.store(true, Ordering::Release);
            st.org_remote_off.store(!pc.limits().remote, Ordering::Release);
            st.org_control_off.store(!pc.limits().control, Ordering::Release);
            st.enrollments.store(pc.enrollments().len() as u64, Ordering::Release);
            st.gen.store(pc.generation(), Ordering::Release);
        }
        for (public, access) in &devices {
            let _ = pc.register_device_as(public, *access);
        }
        rt.block_on(drive(cfg, pc, rx, st, closed));
    })?;
    Ok(LineHandle { tx, closing, status, pc_public, thread: Some(thread) })
}

#[derive(PartialEq, Eq, Debug)]
pub(super) enum End {
    Lost,
    Stop,
}

enum Applied {
    Out(Vec<RelayOut>, Option<Value>),
    Drop,
    Stop,
}

fn why_str(w: CloseWhy) -> &'static str {
    match w {
        CloseWhy::NotRegistered | CloseWhy::Revoked => "revoked",
        CloseWhy::Failed | CloseWhy::Choose => "failed",
        CloseWhy::Expired => "expired",
        CloseWhy::BadTicket => "bad_ticket",
        CloseWhy::OldGen => "old_gen",
    }
}

fn relay_json(o: &RelayOut) -> Value {
    match o {
        RelayOut::Data { conn, bytes } => json!({ "t": "data", "conn": conn.as_str(), "d": URL_SAFE_NO_PAD.encode(bytes) }),
        RelayOut::Close { conn, why } => json!({ "t": "close", "conn": conn.as_str(), "why": why_str(*why) }),
    }
}

/// 本人の部屋の取り消しの番号の上限（JavaScript の Number.MAX_SAFE_INTEGER）。
const MAX_OWNER_SEQ: u64 = 9_007_199_254_740_991;

fn devices_json<C: Clock, S: CommandSink>(pc: &RemotePc<C, S>) -> Value {
    let ids: Vec<String> = pc.registered_devices().iter().map(|d| d.as_str().to_string()).collect();
    // owner_seq＝この一覧に当てはめ済みの、本人の部屋の取り消しの番号（中継は、それより新しい取り消しを重ねてから一覧を使う）
    json!({ "t": "devices", "gen": pc.generation(), "owner_seq": pc.owner_seq(), "devices": ids })
}

/// PC の前で断った・外した端末を添えた一覧。中継は、その端末を本人の部屋の登録からも外す。
fn dropped_json<C: Clock, S: CommandSink>(pc: &RemotePc<C, S>, device: &DeviceId) -> Value {
    let mut v = devices_json(pc);
    v["drop"] = json!(device.as_str());
    v
}

pub(super) struct Driver<C: Clock, S: CommandSink> {
    cfg: LineConfig,
    pc: RemotePc<C, S>,
    status: Arc<LineStatus>,
    /// 会話ごとの、前のまとめから足した出来事の数（無ければ、次の出来事でまとめを必ず渡す）
    since_snapshot: HashMap<ConvId, usize>,
    beats: bool,
    /// 最後に残した状態（変わったときだけ書く）
    saved: Option<OwnerState>,
    /// 中継へ渡して返事を待っている PC の札（中継が受けたら使う札にする。断られたら捨てる）
    pc_ticket_offer: Option<Zeroizing<String>>,
    /// 管理から受け取って使っている札の期限。線が静かなときも PC 側で接続表示を戻す。
    pc_expires: Option<u64>,
}

impl<C: Clock, S: CommandSink> Driver<C, S> {
    /// 試験から線の処理を直接動かすため（線の糸は `start` が作る）
    pub(super) fn new(cfg: LineConfig, pc: RemotePc<C, S>, status: Arc<LineStatus>) -> Self {
        let saved = cfg.state_path.as_ref().map(|_| pc.owner_state());
        let mut driver = Driver { cfg, pc, status, since_snapshot: HashMap::new(), beats: true, saved, pc_ticket_offer: None, pc_expires: None };
        driver.read_deadline();
        driver
    }

    #[cfg(test)]
    pub(super) fn pc_mut(&mut self) -> &mut RemotePc<C, S> {
        &mut self.pc
    }

    fn read_deadline(&mut self) {
        if self.cfg.authority.is_some() && !self.cfg.trust.is_empty() {
            self.pc_expires = Some(ticket::verify_jws(&self.cfg.trust, &self.cfg.ticket, ticket::TICKET_TYP)
                .and_then(|v| v.get("exp")?.as_u64()).unwrap_or(0));
        }
    }

    fn expired(&self) -> bool {
        self.pc_expires.is_some_and(|end| self.pc.unix_ms() >= end)
    }

    /// 本人の部屋との前後関係が変わっていたら残す（ファイルの道が無ければ何もしない）。
    pub(super) fn persist(&mut self) {
        let Some(path) = self.cfg.state_path.clone() else { return };
        let now = self.pc.owner_state();
        if self.saved.as_ref() == Some(&now) {
            return;
        }
        match save_at(&path, self.pc.pc_id(), &now, self.cfg.authority) {
            Ok(()) => {
                self.status.state_stale.store(false, Ordering::Release);
                self.saved = Some(now);
            }
            Err(removed) => {
                self.status.state_save_failed.fetch_add(1, Ordering::Relaxed);
                self.status.state_stale.store(!removed, Ordering::Release);
                // 次に変わったときに、もう一度書く
                self.saved = None;
            }
        }
    }

    /// PC の札の候補を、中継へ渡す前に自分で確かめる：署名・PC 用・自分の番号・期限の内・いまの札と同じ中継。
    fn pc_ticket_ok(&self, t: &str) -> bool {
        let Some(c) = ticket::verify_jws(&self.cfg.trust, t, ticket::TICKET_TYP) else { return false };
        let relay = c.get("relay").and_then(Value::as_str);
        c.get("role").and_then(Value::as_str) == Some("pc")
            && c.get("pc").and_then(Value::as_str) == Some(self.pc.pc_id().as_str())
            && c.get("exp").and_then(Value::as_i64).is_some_and(|e| e > self.pc.unix_ms() as i64)
            && relay.is_some()
            && self.expected_relay().is_none_or(|r| Some(r.as_str()) == relay)
    }

    /// PC の札の候補を受けた（本体から・送り元のファイルから）。確かめて、通れば中継へ渡す（返事を待ってから使う札にする）。
    fn offer_pc_ticket(&mut self, t: Zeroizing<String>) -> Option<Value> {
        if t.as_str() == self.cfg.ticket.as_str() || self.pc_ticket_offer.as_ref().is_some_and(|o| o.as_str() == t.as_str()) {
            return None;
        }
        if !self.pc_ticket_ok(&t) {
            self.status.pc_ticket_refused.fetch_add(1, Ordering::Relaxed);
            return None;
        }
        let msg = json!({ "t": "ticket", "ticket": t.as_str() });
        self.pc_ticket_offer = Some(t);
        Some(msg)
    }

    /// 送り元のファイルを読み、新しい札なら線のまま取り替える。
    fn poll_pc_ticket(&mut self) -> Option<Value> {
        let t = read_pc_ticket(self.cfg.pc_ticket_file.as_deref()?)?;
        self.offer_pc_ticket(t)
    }

    /// つなぎ直す前：送り元の札が新しく確かめられれば、それで名乗る（線が無いので中継の返事は待たない。名乗りで断られたら次も読む）。
    fn refresh_pc_ticket_for_register(&mut self) {
        // 切断中に管理から届いた札や、返事を待っている間に切れた札を、再照合して名乗りに使う。
        // 断られた札は返事を受けた時点で取り除かれている。
        if let Some(t) = self.pc_ticket_offer.take() {
            if self.pc_ticket_ok(&t) {
                self.cfg.ticket = t;
                self.read_deadline();
            }
        }
        let Some(t) = self.cfg.pc_ticket_file.as_deref().and_then(read_pc_ticket) else { return };
        if t.as_str() != self.cfg.ticket.as_str() && self.pc_ticket_ok(&t) {
            self.cfg.ticket = t;
            self.read_deadline();
            self.pc_ticket_offer = None;
        }
    }

    pub(super) fn pc(&self) -> &RemotePc<C, S> {
        &self.pc
    }

    fn apply(&mut self, c: Ctl) -> Applied {
        match c {
            Ctl::Desk { conn, opened, device, conv, msg, reply } => {
                let out=self.pc.desk_send(conn,opened,device,conv,msg);
                let _=reply.send(out.is_some());
                Applied::Out(out.unwrap_or_default(),None)
            }
            Ctl::Emit { conv, data, full } => {
                let since = self.since_snapshot.get(&conv).copied();
                let due = since.is_none_or(|n| n + 1 >= self.cfg.snapshot_every);
                // まとめは、枠に収まる限り毎回渡す（つなぎ直した端末が、抜けた分を 1 件ずつ受けずに済む）。
                // 収まらないときは、渡す番が来るまで出来事だけを足す（まとめのせいで出来事を落とす場合を増やさない）
                let attach = due || encode_frame(&Frame::Snapshot { conv: conv.clone(), seq: u64::MAX, snapshot: full.clone() }).is_ok();
                match self.pc.emit(&conv, data, attach.then_some(full)) {
                    Ok((_, out)) => {
                        self.status.emitted.fetch_add(1, Ordering::Relaxed);
                        self.since_snapshot.insert(conv, if attach { 0 } else { since.unwrap_or(0) + 1 });
                        Applied::Out(out, None)
                    }
                    Err(_) => {
                        // 16KB を超える（分けるのは次の段）。足さない
                        self.status.emit_failed.fetch_add(1, Ordering::Relaxed);
                        Applied::Out(vec![], None)
                    }
                }
            }
            Ctl::Revoke { device } => {
                let out = self.pc.revoke(self.pc.generation() + 1, device.as_ref());
                self.status.gen.store(self.pc.generation(), Ordering::Release);
                Applied::Out(out, Some(device.map_or_else(|| devices_json(&self.pc), |d| dropped_json(&self.pc, &d))))
            }
            Ctl::Check { ticket, reply } => {
                let _ = reply.send(self.pc.claim(&ticket));
                Applied::Out(vec![], None)
            }
            Ctl::Reply { ticket, ok } => Applied::Out(self.pc.window_reply(&ticket, ok), None),
            Ctl::Register { public, access } => {
                let _ = self.pc.register_device_as(&public, access);
                Applied::Out(vec![], Some(devices_json(&self.pc)))
            }
            Ctl::Trust(t) => {
                self.cfg.trust = t;
                Applied::Out(vec![], None)
            }
            Ctl::PcTicket(t) => Applied::Out(vec![], self.offer_pc_ticket(t)),
            Ctl::Approve { public, reply } => {
                let ok = self.pc.approve_enroll(&public).is_ok();
                let _ = reply.send(ok);
                self.status.enrollments.store(self.pc.enrollments().len() as u64, Ordering::Release);
                Applied::Out(vec![], ok.then(|| devices_json(&self.pc)))
            }
            Ctl::Decline { public, reply } => {
                let gone = self.pc.decline_enroll(&public);
                let _ = reply.send(gone);
                self.status.enrollments.store(self.pc.enrollments().len() as u64, Ordering::Release);
                let told = device_id_for(&public).filter(|_| gone).map(|d| dropped_json(&self.pc, &d));
                Applied::Out(vec![], told)
            }
            Ctl::Enrollments { reply } => {
                let _ = reply.send(OwnerView { devices:self.pc.owner_state().devices, online: self.pc.online_devices(), enrollments: self.pc.enrollments(), limits: self.pc.limits(), gen: self.pc.generation() });
                Applied::Out(vec![], None)
            }
            Ctl::DropLine => Applied::Drop,
            Ctl::Beats(on) => {
                self.beats = on;
                Applied::Out(vec![], None)
            }
            Ctl::Stop => Applied::Stop,
        }
    }

    pub(super) fn on_relay_text(&mut self, text: &str) -> (Vec<RelayOut>, Option<Value>) {
        let Ok(v) = serde_json::from_str::<Value>(text) else { return (vec![], None) };
        if matches!(v.get("t").and_then(Value::as_str), Some("revoke" | "limits" | "enroll")) {
            return self.on_owner(&v);
        }
        (self.on_relay_conn(&v), None)
    }

    /// 本人の部屋の知らせ。外側の値は使わず、署名（jws）の中身だけを当てはめる（中継が書き換えた・作った知らせを受けない）。
    fn on_owner(&mut self, v: &Value) -> (Vec<RelayOut>, Option<Value>) {
        let Some(p) = ticket::verify_owner(&self.cfg.trust, v.get("jws").and_then(Value::as_str), self.pc.pc_id().as_str()) else {
            self.status.owner_refused.fetch_add(1, Ordering::Relaxed);
            return (vec![], None);
        };
        match p.get("t").and_then(Value::as_str) {
            Some("revoke") => self.on_owner_revoke(&p),
            Some("limits") => self.on_owner_limits(&p),
            Some("enroll") => self.on_owner_enroll(&p),
            _ => {
                self.status.owner_refused.fetch_add(1, Ordering::Relaxed);
                (vec![], None)
            }
        }
    }

    fn owner_seq_of(&self, p: &Value) -> Option<u64> {
        let seq = p.get("seq").and_then(Value::as_u64).filter(|s| *s <= MAX_OWNER_SEQ);
        if seq.is_none() {
            self.status.refused.fetch_add(1, Ordering::Relaxed);
        }
        seq
    }

    /// 組織の制限（`remote`・`control`。真偽値でなければ止める側に倒す）。
    fn on_owner_limits(&mut self, p: &Value) -> (Vec<RelayOut>, Option<Value>) {
        let Some(seq) = self.owner_seq_of(p) else { return (vec![], None) };
        let flag = |name: &str| p.get(name).and_then(Value::as_bool).unwrap_or(false);
        match self.pc.owner_limits(seq, OrgLimits { remote: flag("remote"), control: flag("control") }) {
            Some(out) => {
                let l = self.pc.limits();
                self.status.org_remote_off.store(!l.remote, Ordering::Release);
                self.status.org_control_off.store(!l.control, Ordering::Release);
                // 番号を進めたことを中継へ（一覧と一緒に当てはめた番号を渡す）
                (out, Some(devices_json(&self.pc)))
            }
            None => (vec![], None),
        }
    }

    /// 端末の登録（本人の部屋で登録したもの）。許すのを待つ一覧に入れるだけで、PC の前で許すまで接続は開かない。
    /// 公開鍵の形が違うときは番号だけ進める。範囲が分からないときは見るだけ（狭い側）。
    fn on_owner_enroll(&mut self, p: &Value) -> (Vec<RelayOut>, Option<Value>) {
        let Some(seq) = self.owner_seq_of(p) else { return (vec![], None) };
        let access = if p.get("access").and_then(Value::as_str) == Some("control") { DeviceAccess::Control } else { DeviceAccess::View };
        let key = p.get("public").and_then(Value::as_str).and_then(|k| URL_SAFE_NO_PAD.decode(k).ok()).and_then(|k| <[u8; 32]>::try_from(k.as_slice()).ok());
        let stepped = match key {
            Some(k) => self.pc.owner_enroll(seq, k, access),
            None => {
                self.status.owner_refused.fetch_add(1, Ordering::Relaxed);
                self.pc.owner_enroll_skip(seq)
            }
        };
        self.status.enrollments.store(self.pc.enrollments().len() as u64, Ordering::Release);
        (vec![], stepped.then(|| devices_json(&self.pc)))
    }

    /// 端末の札を確かめる。返り値＝期限（UNIX 時刻のミリ秒）か、閉じる理由。
    fn check_device_ticket(&self, t: Option<&Value>, device: &DeviceId) -> Result<u64, CloseWhy> {
        let Some(t) = t.and_then(Value::as_str) else { return Err(CloseWhy::BadTicket) };
        let Some(relay) = self.expected_relay() else { return Err(CloseWhy::BadTicket) };
        match ticket::verify_ticket(&self.cfg.trust, t, self.pc.unix_ms(), &relay, self.pc.generation()) {
            Ok(c) if c.role.is_none() && c.pc == self.pc.pc_id().as_str() && c.device == device.as_str() => Ok(c.exp_ms as u64),
            Ok(_) => Err(CloseWhy::BadTicket),
            Err(ticket::Why::Expired) => Err(CloseWhy::Expired),
            Err(ticket::Why::OldGen) if self.pc.registered_devices().contains(device) => Err(CloseWhy::OldGen),
            Err(ticket::Why::OldGen) => Err(CloseWhy::Revoked),
            Err(_) => Err(CloseWhy::BadTicket),
        }
    }

    /// 札に書かれているべき中継：設定、無ければ PC の札（署名を確かめたもの）に書かれた中継
    fn expected_relay(&self) -> Option<String> {
        if let Some(r) = &self.cfg.relay_id {
            return Some(r.clone());
        }
        let c = ticket::verify_jws(&self.cfg.trust, self.cfg.ticket.as_str(), ticket::TICKET_TYP)?;
        (c.get("role").and_then(Value::as_str) == Some("pc") && c.get("pc").and_then(Value::as_str) == Some(self.pc.pc_id().as_str()))
            .then(|| c.get("relay").and_then(Value::as_str).map(str::to_string))
            .flatten()
    }

    /// 本人の部屋からの取り消し（`{t:"revoke", seq, device}`。device が無い・null なら全部）。
    /// 番号の無いものは、流し直しを見分けられないので当てはめない（数えるだけ）。端末の番号の形が違うときは、
    /// 全部を取り消す（広げない側）。当てはめたら、許した端末の一覧を中継へ渡し直す。
    fn on_owner_revoke(&mut self, v: &Value) -> (Vec<RelayOut>, Option<Value>) {
        // 番号は JavaScript の安全な整数の範囲だけ（中継・本人の部屋と同じ範囲。範囲の外の値で番号を進めない）
        let Some(seq) = self.owner_seq_of(v) else { return (vec![], None) };
        let device = match v.get("device") {
            None | Some(Value::Null) => None,
            Some(d) => d.as_str().and_then(DeviceId::parse),
        };
        match self.pc.owner_revoke(seq, device.as_ref()) {
            Some(out) => {
                self.status.gen.store(self.pc.generation(), Ordering::Release);
                (out, Some(devices_json(&self.pc)))
            }
            None => (vec![], None),
        }
    }

    fn on_relay_conn(&mut self, v: &Value) -> Vec<RelayOut> {
        let conn = v.get("conn").and_then(Value::as_str).and_then(ConnId::parse);
        match (v.get("t").and_then(Value::as_str), conn) {
            (Some("open"), Some(conn)) => match v.get("device").and_then(Value::as_str).and_then(DeviceId::parse) {
                // 中継が確かめた札を、PC も自分で確かめてから開く
                Some(device) => match self.check_device_ticket(v.get("ticket"), &device) {
                    Ok(until) => {
                        let out = self.pc.on_relay(RelayIn::Open { conn: conn.clone(), device });
                        self.pc.set_conn_until(&conn, until);
                        out
                    }
                    Err(why) => {
                        self.status.tickets_refused.fetch_add(1, Ordering::Relaxed);
                        vec![RelayOut::Close { conn, why }]
                    }
                },
                // 形の違う端末の番号：この接続は閉じる
                None => vec![RelayOut::Close { conn, why: CloseWhy::NotRegistered }],
            },
            // 同じ接続のまま札を取り替えた（中継が確かめたもの）。同じ端末の札だけで期限を延ばす。通らなければ閉じる
            (Some("ticket"), Some(conn)) => {
                let Some(device) = self.pc.conn_device(&conn).cloned() else { return vec![] };
                match self.check_device_ticket(v.get("ticket"), &device) {
                    Ok(until) if self.pc.set_conn_until(&conn, until) => vec![],
                    // いまの札の期限がもう過ぎていた：取り替えでは延ばさずに閉じる
                    Ok(_) => self.pc.refuse_conn(&conn, CloseWhy::Expired),
                    Err(why) => {
                        self.status.tickets_refused.fetch_add(1, Ordering::Relaxed);
                        self.pc.refuse_conn(&conn, why)
                    }
                }
            }
            // PC の札の取り替えへの中継の返事
            (Some("ticket"), None) => {
                let offer = self.pc_ticket_offer.take();
                if v.get("ok").and_then(Value::as_bool) == Some(true) {
                    // 中継が受けた札を、次の名乗りにも使う
                    if let Some(t) = offer {
                        self.cfg.ticket = t;
                        self.read_deadline();
                        self.status.pc_ticket_swapped.fetch_add(1, Ordering::Relaxed);
                    }
                } else {
                    self.status.pc_ticket_refused.fetch_add(1, Ordering::Relaxed);
                }
                vec![]
            }
            (Some("data"), Some(conn)) => match v.get("d").and_then(Value::as_str).and_then(|d| URL_SAFE_NO_PAD.decode(d).ok()) {
                Some(bytes) => self.pc.on_relay(RelayIn::Data { conn, bytes }),
                None => vec![],
            },
            (Some("close"), Some(conn)) => self.pc.on_relay(RelayIn::Close { conn }),
            (Some("refused"), _) => {
                self.status.refused.fetch_add(1, Ordering::Relaxed);
                vec![]
            }
            _ => vec![],
        }
    }

    /// つないで名乗る。返り値＝読む側と書く側。
    async fn open_line(&self) -> std::io::Result<(mpsc::Receiver<std::io::Result<WsMsg>>, WsWriter)> {
        if self.expired() {
            return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "札の更新待ち"));
        }
        let path = format!("/pc/{}", self.pc.pc_id().as_str());
        let (reader, mut writer) = match &self.cfg.secure {
            Some(to) => ws::connect_tls(to, &path).await?,
            None => ws::connect(self.cfg.addr, &path).await?,
        };
        let ids: Vec<String> = self.pc.registered_devices().iter().map(|d| d.as_str().to_string()).collect();
        let hello = json!({ "t": "register", "ticket": self.cfg.ticket.as_str(), "gen": self.pc.generation(), "owner_seq": self.pc.owner_seq(), "devices": ids });
        writer.text(&Zeroizing::new(hello.to_string())).await?;
        let mut rx = reader.spawn();
        loop {
            match rx.recv().await {
                Some(Ok(WsMsg::Text(t))) if serde_json::from_str::<Value>(&t).ok().and_then(|v| v.get("t").cloned()) == Some(json!("registered")) => {
                    return Ok((rx, writer))
                }
                Some(Ok(WsMsg::Ping(p))) => writer.pong(&p).await?,
                Some(Ok(WsMsg::Close)) => {
                    let _ = writer.close().await;
                    return Err(std::io::Error::new(std::io::ErrorKind::ConnectionRefused, "名乗りを断られた"));
                }
                Some(Ok(_)) => {}
                _ => return Err(std::io::Error::new(std::io::ErrorKind::ConnectionRefused, "名乗りを断られた")),
            }
        }
    }

    async fn write_all(writer: &mut WsWriter, out: Vec<RelayOut>, extra: Option<Value>) -> std::io::Result<()> {
        for o in &out {
            writer.text(&relay_json(o).to_string()).await?;
        }
        if let Some(x) = extra {
            writer.text(&x.to_string()).await?;
        }
        Ok(())
    }

    /// 中継から届いた1件を当てはめる。Err＝線を終える（中継が閉じた・読めない）。
    async fn on_ws(&mut self, m: Option<std::io::Result<WsMsg>>, writer: &mut WsWriter) -> Result<std::io::Result<()>, End> {
        match m {
            Some(Ok(WsMsg::Text(t))) => {
                let (out, extra) = self.on_relay_text(&t);
                Ok(Self::write_all(writer, out, extra).await)
            }
            Some(Ok(WsMsg::Ping(p))) => Ok(writer.pong(&p).await),
            Some(Ok(WsMsg::Pong(_))) => {
                if self.beats {
                    self.pc.owner_beat();
                }
                Ok(Ok(()))
            }
            // 中継が閉じる：close を返してから閉じる
            Some(Ok(WsMsg::Close)) => {
                let _ = writer.close().await;
                Err(End::Lost)
            }
            _ => Err(End::Lost),
        }
    }

    /// 線へ頼まれたこと1件。Err＝線を終える。
    /// 窓の「会話へ入れる直前の確かめ」の前に、中継から届いている分（取り消し・切断）を先に当てはめる
    /// （同時に届いたとき、確かめが取り消しより先に通らないように）。
    /// 当てはめるのは、確かめを選んだ時点で待っていた分だけ（受け続けても確かめへ進む）。
    /// 線の読み手が終わっていて待つ分も無ければ、確かめを通さずに線を失ったとして終える。
    pub(super) async fn on_ctl(
        &mut self,
        c: Option<Ctl>,
        reader: &mut mpsc::Receiver<std::io::Result<WsMsg>>,
        writer: &mut WsWriter,
    ) -> Result<std::io::Result<()>, End> {
        if matches!(c, Some(Ctl::Check { .. })) {
            for _ in 0..reader.len() {
                let Ok(m) = reader.try_recv() else { break };
                match self.on_ws(Some(m), writer).await {
                    Ok(Ok(())) => {}
                    Ok(Err(_)) => return Err(End::Lost),
                    Err(end) => return Err(end),
                }
            }
            if reader.is_closed() && reader.is_empty() {
                return Err(End::Lost);
            }
        }
        match c.map(|c| self.apply(c)) {
            None | Some(Applied::Stop) => {
                let _ = writer.close().await;
                Err(End::Stop)
            }
            Some(Applied::Drop) => {
                let _ = writer.close().await;
                Err(End::Lost)
            }
            Some(Applied::Out(out, extra)) => Ok(Self::write_all(writer, out, extra).await),
        }
    }

    async fn run_line(&mut self, rx: &mut mpsc::UnboundedReceiver<Ctl>, mut reader: mpsc::Receiver<std::io::Result<WsMsg>>, mut writer: WsWriter) -> End {
        let mut tick = tokio::time::interval(self.cfg.beat_every);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut ticket_tick = tokio::time::interval(self.cfg.pc_ticket_poll);
        ticket_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let polls = self.cfg.pc_ticket_file.is_some();
        loop {
            self.persist();
            if self.expired() {
                let _ = writer.close().await;
                return End::Lost;
            }
            // 次に起きる時：待たせている枠を送る時か、窓へ渡した命令の期限の早いほう
            let wait = [self.pc.next_flush_in_ms(), self.pc.next_deadline_in_ms()].into_iter().flatten().min().map(Duration::from_millis);
            let r: std::io::Result<()> = tokio::select! {
                m = reader.recv() => match self.on_ws(m, &mut writer).await {
                    Ok(r) => r,
                    Err(end) => return end,
                },
                c = rx.recv() => match self.on_ctl(c, &mut reader, &mut writer).await {
                    Ok(r) => r,
                    Err(end) => return end,
                },
                _ = sleep(wait.unwrap_or(Duration::from_secs(3600))), if wait.is_some() => {
                    let mut out = self.pc.expire();
                    out.extend(self.pc.flush());
                    Self::write_all(&mut writer, out, None).await
                }
                // 眠っていた PC でも、壁時計が期限を越えていれば次の確認で切る。
                _ = sleep(Duration::from_secs(1)), if self.pc_expires.is_some() => Ok(()),
                _ = tick.tick() => writer.ping(b"beat").await,
                _ = ticket_tick.tick(), if polls => match self.poll_pc_ticket() {
                    Some(m) => writer.text(&m.to_string()).await,
                    None => Ok(()),
                },
            };
            if r.is_err() {
                self.persist();
                return End::Lost;
            }
        }
    }
}

/// つなぎ直しまでの間にゆらぎを足す：`base` の半分から `base` までのどこか。
/// 中継が落ちて戻ったときに、たくさんの PC が同じ瞬間につなぎ直さないようにする。
pub(super) fn jittered(base: Duration, r: u64) -> Duration {
    let ms = u64::try_from(base.as_millis()).unwrap_or(u64::MAX);
    let half = ms / 2;
    Duration::from_millis(half + r % (ms - half + 1))
}

/// OS の乱数（取れなければ 0＝いちばん短い間）。鍵には使わない。
fn random_u64() -> u64 {
    let mut b = [0u8; 8];
    match getrandom::fill(&mut b) {
        Ok(()) => u64::from_le_bytes(b),
        Err(_) => 0,
    }
}

async fn drive<S: CommandSink>(cfg: LineConfig, pc: RemotePc<SystemClock, S>, mut rx: mpsc::UnboundedReceiver<Ctl>, status: Arc<LineStatus>, mut closed: tokio::sync::watch::Receiver<()>) {
    let mut retry = cfg.retry_min;
    let mut d = Driver::new(cfg, pc, status);
    loop {
        d.refresh_pc_ticket_for_register();
        let opened = tokio::select! {
            biased;
            _ = closed.changed() => return,
            result = tokio::time::timeout(d.cfg.register_wait, d.open_line()) => result,
        };
        d.status.tls_failed.store(matches!(&opened, Ok(Err(e)) if ws::tls_failed(e)), Ordering::Release);
        d.status.connect_failed.store(!matches!(&opened, Ok(Ok(_))), Ordering::Release);
        if let Ok(Ok((reader, writer))) = opened {
            retry = d.cfg.retry_min;
            // 名乗りが通った＝本人の部屋との線が来た
            if d.beats {
                d.pc.owner_beat();
            }
            d.status.connected.store(true, Ordering::Release);
            d.status.lines.fetch_add(1, Ordering::Relaxed);
            let end = d.run_line(&mut rx, reader, writer).await;
            d.pc.relay_line_lost();
            d.persist();
            d.status.connected.store(false, Ordering::Release);
            if end == End::Stop {
                return;
            }
        }
        // 間を空けてつなぎ直す。その間も、出来事は会話の記録に足す・取り消しは PC 役に当てはめる（名乗るときに一覧を渡す）
        let until = Instant::now() + jittered(retry, random_u64());
        retry = (retry * 2).min(d.cfg.retry_max);
        loop {
            // 線が無い間も、窓へ渡した命令は期限で終える（接続は無いので、結果は台帳にだけ残る）
            let due = d.pc.next_deadline_in_ms().map(Duration::from_millis);
            tokio::select! {
                _ = sleep_until(until) => break,
                _ = sleep(due.unwrap_or(Duration::from_secs(3600))), if due.is_some() => {
                    let _ = d.pc.expire();
                }
                c = rx.recv() => match c.map(|c| d.apply(c)) {
                    None | Some(Applied::Stop) => {
                        d.persist();
                        return;
                    }
                    _ if d.pc_ticket_offer.is_some() => break,
                    _ => {}
                },
            }
            d.persist();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_relay::mock::MockSink;
    use crate::remote_relay::ws::tests::{fake_server, read_client_frame, server_frame};
    use std::net::Ipv4Addr;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::time::timeout;

    #[test]
    fn 切断中に管理から届いた札は次の名乗りの前に照合して使う() {
        use crate::remote_relay::clock::ManualClock;
        let v: Value = serde_json::from_str(include_str!("../../../scripts/remote-relay/ticket-vectors.json")).unwrap();
        let now = v["now"].as_u64().unwrap();
        let mut cfg = LineConfig::new(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 9), Zeroizing::new("old".into()));
        cfg.relay_id = Some("relay-0".to_owned());
        cfg.trust = Trust::from_jwks(&v["jwks"]);
        let ticket = v["cases"].as_array().unwrap().iter().find(|c| c["name"]=="pc_register").unwrap()["ticket"].as_str().unwrap();
        cfg.authority = Some(0);
        let clock = ManualClock::with_unix(0,now);
        let pc = RemotePc::new(PcId::parse("pc-1").unwrap(), PcKeys::generate().unwrap(), RelayConfig::default(), clock.clone(), MockSink::default());
        let mut d=Driver::new(cfg,pc,Arc::new(LineStatus::default()));
        d.apply(Ctl::PcTicket(Zeroizing::new(ticket.to_owned())));
        d.refresh_pc_ticket_for_register();
        assert!(d.cfg.ticket.as_str()==ticket);
        d.apply(Ctl::PcTicket(Zeroizing::new("invalid".to_owned())));
        d.refresh_pc_ticket_for_register();
        assert!(d.cfg.ticket.as_str()==ticket);
        assert!(!d.expired());
        clock.advance(360_000);
        assert!(d.expired());
        assert!(!d.pc_ticket_ok(ticket));
    }

    /// PC の前で断った・1台だけ外した端末を、中継への一覧に添える（中継が登録から外し、スマホが待ち続けない）。
    #[test]
    fn 断った端末と外した端末を_中継へ伝える() {
        use crate::remote_relay::clock::ManualClock;
        let [kept, gone, waiting] = [(); 3].map(|()| *PcKeys::generate().unwrap().public());
        let id = |k: &[u8; 32]| json!(device_id_for(k).unwrap().as_str());
        let mut pc = RemotePc::new(PcId::parse("pc-1").unwrap(), PcKeys::generate().unwrap(), RelayConfig::default(), ManualClock::with_unix(0, 0), MockSink::default());
        pc.register_device_as(&kept, DeviceAccess::Control).unwrap();
        pc.register_device_as(&gone, DeviceAccess::View).unwrap();
        assert!(pc.owner_enroll(1, waiting, DeviceAccess::Control));
        let cfg = LineConfig::new(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 9), Zeroizing::new(String::new()));
        let mut d = Driver::new(cfg, pc, Arc::new(LineStatus::default()));
        let decline = |d: &mut Driver<ManualClock, MockSink>| {
            let (reply, mut answer) = oneshot::channel();
            let Applied::Out(_, told) = d.apply(Ctl::Decline { public: waiting, reply }) else { panic!("線を閉じた") };
            (answer.try_recv().unwrap(), told)
        };
        // 断る：世代は上げない（つないでいる端末を切らない）
        let (ok, told) = decline(&mut d);
        let told = told.expect("断ったことを中継へ伝えない");
        assert!(ok);
        assert_eq!((&told["t"], &told["gen"], &told["drop"]), (&json!("devices"), &json!(0), &id(&waiting)));
        assert_eq!(told["devices"].as_array().unwrap().len(), 2);
        // もう待っていない端末：何も伝えない
        assert_eq!(decline(&mut d), (false, None));
        // 1台だけ外す：外した端末だけが一覧から消える
        let Applied::Out(_, told) = d.apply(Ctl::Revoke { device: device_id_for(&gone) }) else { panic!("線を閉じた") };
        let told = told.expect("外したことを中継へ伝えない");
        assert_eq!((&told["gen"], &told["devices"], &told["drop"]), (&json!(1), &json!([id(&kept)]), &id(&gone)));
        // UNIHUB で、まだ許していない端末を外した：待っている一覧から消え、外した回数が増えて、PC の画面に渡る
        let seen = |d: &mut Driver<ManualClock, MockSink>| {
            let (reply, mut view) = oneshot::channel();
            let Applied::Out(..) = d.apply(Ctl::Enrollments { reply }) else { panic!("線を閉じた") };
            let view = view.try_recv().unwrap();
            (view.gen, view.devices.len(), view.enrollments.len())
        };
        assert!(d.pc.owner_enroll(2, waiting, DeviceAccess::Control));
        assert_eq!(seen(&mut d), (1, 1, 1));
        d.on_owner_revoke(&json!({ "t": "revoke", "seq": 3, "device": id(&waiting) }));
        assert_eq!(seen(&mut d), (2, 1, 0));
        // 全部を外す：1台の印は付けない
        let Applied::Out(_, told) = d.apply(Ctl::Revoke { device: None }) else { panic!("線を閉じた") };
        assert_eq!(told.expect("外したことを中継へ伝えない").get("drop"), None);
    }

    #[test]
    fn つなぎ直しの間は_半分から全部までのあいだで揺れる() {
        let base = Duration::from_millis(1000);
        assert_eq!(jittered(base, 0), Duration::from_millis(500));
        assert_eq!(jittered(base, 500), Duration::from_millis(1000));
        assert_eq!(jittered(base, 501), Duration::from_millis(500));
        assert_ne!(jittered(base, 7), jittered(base, 8));
        for r in [0u64, 1, 250, 499, 500, 12_345, u64::MAX] {
            let d = jittered(base, r);
            assert!(d >= base / 2 && d <= base, "{d:?}");
        }
        // 端の値：0 と 1 ミリ秒でも止まらない・伸びない
        assert_eq!(jittered(Duration::ZERO, u64::MAX), Duration::ZERO);
        assert!(jittered(Duration::from_millis(1), u64::MAX) <= Duration::from_millis(1));
        // 上限（30 秒）を超えない
        assert!(jittered(Duration::from_secs(30), u64::MAX) <= Duration::from_secs(30));
    }

    #[tokio::test]
    async fn tls_の線でも名乗る() {
        use crate::remote_relay::ws::tests::fake_tls_server;
        let (port, pem, server) = fake_tls_server(&["localhost"]).await;
        let dest = crate::remote_relay::dest::parse_wss(&format!("wss://localhost:{port}/pc"), &["localhost"]).unwrap();
        let tls = crate::remote_relay::dest::tls_config(pem.as_bytes()).unwrap();
        // addr は使われない番号（閉じている）にしておく：TLS の行き先があれば、そちらだけを使う
        let mut cfg = LineConfig::new(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 9), Zeroizing::new("a.b".into()));
        cfg.secure = Some(ws::SecureRelay::new(dest, tls).at(std::net::SocketAddr::from(([127, 0, 0, 1], port))));
        cfg.beat_every = Duration::from_secs(60);
        cfg.retry_min = Duration::from_secs(30);
        let line = start(cfg, PcId::parse("pc-1").unwrap(), PcKeys::generate().unwrap(), vec![], MockSink::default()).unwrap();
        let mut s = timeout(Duration::from_secs(5), server).await.expect("相手役").unwrap().expect("TLS の握手");
        let (op, body) = read_client_frame(&mut s).await;
        assert_eq!(op, 0x1);
        assert_eq!(serde_json::from_slice::<Value>(&body).unwrap()["t"], "register");
        line.stop();
    }

    #[tokio::test]
    async fn the_line_asks_for_the_path_that_carries_its_own_pc_id() {
        // 中継は、道の名前（/pc/<PC の番号>）で、その PC の部屋を選ぶ
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let mut cfg = LineConfig::new(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), Zeroizing::new("a.b".into()));
        cfg.beat_every = Duration::from_secs(60);
        cfg.retry_min = Duration::from_secs(30);
        let line = start(cfg, PcId::parse("pc_1-A").unwrap(), PcKeys::generate().unwrap(), vec![], MockSink::default()).unwrap();
        let (mut s, _) = timeout(Duration::from_secs(5), l.accept()).await.expect("PC がつなぎに来ない").unwrap();
        let mut head = Vec::new();
        while !head.windows(4).any(|x| x == b"\r\n\r\n") {
            let mut chunk = [0u8; 512];
            let k = timeout(Duration::from_secs(5), s.read(&mut chunk)).await.expect("握手の要求が来ない").unwrap();
            assert!(k > 0, "握手の途中で閉じた");
            head.extend_from_slice(&chunk[..k]);
        }
        assert_eq!(String::from_utf8(head).unwrap().lines().next(), Some("GET /pc/pc_1-A HTTP/1.1"));
        line.stop();
    }

    #[tokio::test]
    async fn the_line_answers_a_relay_close_with_a_close() {
        let (port, server) = fake_server().await;
        let mut cfg = LineConfig::new(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), Zeroizing::new("a.b".into()));
        cfg.beat_every = Duration::from_secs(60);
        cfg.retry_min = Duration::from_secs(30);
        let line = start(cfg, PcId::parse("pc-1").unwrap(), PcKeys::generate().unwrap(), vec![], MockSink::default()).unwrap();
        let mut s = server.await.unwrap();
        let (op, body) = read_client_frame(&mut s).await;
        assert_eq!(op, 0x1);
        assert_eq!(serde_json::from_slice::<Value>(&body).unwrap()["t"], "register");
        s.write_all(&server_frame(true, 0x1, br#"{"t":"registered"}"#)).await.unwrap();
        // 中継が閉じる：PC も close を返す（ping は読み飛ばす）
        s.write_all(&server_frame(true, 0x8, &1000u16.to_be_bytes())).await.unwrap();
        let got = timeout(Duration::from_secs(3), async {
            loop {
                let (op, _) = read_client_frame(&mut s).await;
                if op != 0x9 {
                    return op;
                }
            }
        })
        .await
        .expect("close が返らない");
        assert_eq!(got, 0x8);
        line.stop();
    }
}
