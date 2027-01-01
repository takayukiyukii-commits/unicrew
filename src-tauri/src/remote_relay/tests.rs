//! 端末接続の PC 役の試験。端末役は snow の initiator（この試験の中だけ）。鍵はすべて試験の中で作る合成の値。
//! 中継は、RemotePc::on_relay に渡す・返ってきたものを端末へ渡す、を手で行う（落とす・書き換える・流し直すもここで作る）。

use super::clock::ManualClock;
use super::clock::Clock;
use super::commands::{Ledger, LocalCommand, Outcome, SinkError};
use super::history::{History, ResumePlan};
use super::entitlement::{classify, Admit, JudgeError, Plan, PlanPolicy, RunnerStatus, RunnerVerdict, SeatBook, SeatPolicy};
use super::mock::{MockJudge, MockSink};
use super::noise::{device_id_for, prologue, NoiseFail, PcKeys, ResponderLink, NOISE_PARAMS, TAG_LEN};
use super::line;
use super::pc::{CloseWhy, DeviceAccess, OrgLimits, OwnerState, RelayConfig, RelayIn, RelayOut, RegisterError, RemotePc, MAX_ENROLLS};
use super::ticket::Trust;
use super::protocol::{
    encode_frame, negotiate, parse_frame, CommandFrame, CommandId, CommandKind, CommandState, ConnId, ConvId, DeviceId, ErrorCode,
    Frame, Hello, JobId, Mode, PcId, CAPABILITIES, MAX_FRAME_BYTES,
};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde_json::{json, Value};

// ───────────── 道具 ─────────────

fn conv(s: &str) -> ConvId {
    ConvId::parse(s).unwrap()
}
fn job(s: &str) -> JobId {
    JobId::parse(s).unwrap()
}
fn conn(s: &str) -> ConnId {
    ConnId::parse(s).unwrap()
}
fn cid(n: u64) -> CommandId {
    CommandId::parse(&format!("00000000-0000-4000-8000-{n:012x}")).unwrap()
}

/// 決まった並びの乱数（試験を毎回同じにする）
struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0 >> 33
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

enum Link {
    None,
    Hs(Box<snow::HandshakeState>),
    T(Box<snow::TransportState>),
}

/// 端末役（initiator）。
struct Dev {
    private: Vec<u8>,
    public: Vec<u8>,
    id: DeviceId,
    link: Link,
}

impl Dev {
    fn new() -> Self {
        let kp = snow::Builder::new(NOISE_PARAMS.parse().unwrap()).generate_keypair().unwrap();
        let id = device_id_for(&kp.public).unwrap();
        Self { private: kp.private, public: kp.public, id, link: Link::None }
    }

    /// 別の鍵で、他人の番号を名乗る端末（札を盗んだ者・中継のなりすまし）
    fn impostor_of(other: &Dev) -> Self {
        let mut d = Self::new();
        d.id = other.id.clone();
        d
    }

    /// 握手の1通目を作る。prologue は端末が思っている接続番号・自分の番号・PC の番号。
    fn start(&mut self, conn: &ConnId, pc: &PcId, pc_pub: &[u8]) -> Vec<u8> {
        let pro = prologue(conn, &self.id, pc);
        let mut hs = snow::Builder::new(NOISE_PARAMS.parse().unwrap())
            .local_private_key(&self.private)
            .unwrap()
            .remote_public_key(pc_pub)
            .unwrap()
            .prologue(&pro)
            .unwrap()
            .build_initiator()
            .unwrap();
        let mut buf = vec![0u8; 65535];
        let n = hs.write_message(&[], &mut buf).unwrap();
        self.link = Link::Hs(Box::new(hs));
        buf[..n].to_vec()
    }

    fn finish(&mut self, msg2: &[u8]) -> Result<(), ()> {
        let Link::Hs(mut hs) = std::mem::replace(&mut self.link, Link::None) else { return Err(()) };
        let mut buf = vec![0u8; 65535];
        hs.read_message(msg2, &mut buf).map_err(|_| ())?;
        self.link = Link::T(Box::new(hs.into_transport_mode().map_err(|_| ())?));
        Ok(())
    }

    fn seal_raw(&mut self, pt: &[u8]) -> Vec<u8> {
        let Link::T(t) = &mut self.link else { panic!("握手の前") };
        let mut buf = vec![0u8; pt.len() + TAG_LEN];
        let n = t.write_message(pt, &mut buf).unwrap();
        buf.truncate(n);
        buf
    }

    /// 枠を暗号化する。16KB を超えるものは暗号化する前に断る（encode_frame）。
    fn seal(&mut self, f: &Frame) -> Result<Vec<u8>, ErrorCode> {
        let text = encode_frame(f)?;
        Ok(self.seal_raw(text.as_bytes()))
    }

    fn open(&mut self, ct: &[u8]) -> Result<Frame, ()> {
        let Link::T(t) = &mut self.link else { return Err(()) };
        let mut buf = vec![0u8; ct.len()];
        match t.read_message(ct, &mut buf) {
            Ok(n) => parse_frame(std::str::from_utf8(&buf[..n]).map_err(|_| ())?).map_err(|_| ()),
            Err(_) => {
                // 端末も、復号に失敗したらその線を捨てる
                self.link = Link::None;
                Err(())
            }
        }
    }
}

type Pc = RemotePc<ManualClock, MockSink>;

struct World {
    pc: Pc,
    clock: ManualClock,
    pc_id: PcId,
    pc_pub: [u8; 32],
    /// つなぐ道具が、つないでいる接続でない接続宛てに受け取った枠（試験が take_held で取り出す）
    held: Vec<RelayOut>,
}

fn world_with(cfg: RelayConfig) -> World {
    // 段1の試験は resume をせずに命令を送る。段2の「接続が見ている会話にだけ命令を通す」守りは、下の段2の試験と e2e.rs で確かめる
    world_raw(RelayConfig { commands_need_target: false, ..cfg })
}

fn world_raw(cfg: RelayConfig) -> World {
    // 戻らない時計と壁時計に、わざと違う起点を持たせる（混ぜて比べたら試験で分かるように）
    let clock = ManualClock::with_unix(1_000_000, 1_790_000_000_000);
    let mut sink = MockSink::default();
    sink.bind("conv-1", &["job-1", "job-2"]);
    sink.bind("conv-2", &["job-9"]);
    let pc_id = PcId::parse("pc-1").unwrap();
    let mut pc = RemotePc::new(pc_id.clone(), PcKeys::generate().unwrap(), cfg, clock.clone(), sink);
    pc.owner_beat();
    let pc_pub = pc.public_key();
    World { pc, clock, pc_id, pc_pub, held: vec![] }
}

/// 多くの試験は、送り出しの速さの上限を外して、返事をすぐ受け取る（速さの上限の試験は world_with(RelayConfig::default()) を使う）。
fn world() -> World {
    world_with(RelayConfig { send_per_sec: None, send_gap_ms: None, ..RelayConfig::default() })
}

/// 中継が PC へ1通渡したときの、端末宛ての返事（開いた枠）と、閉じられたか。
struct Got {
    frames: Vec<Frame>,
    closed: Option<CloseWhy>,
    dev_failed: bool,
}

fn deliver(w: &mut World, dev: &mut Dev, c: &ConnId, bytes: Vec<u8>) -> Got {
    let out = w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes });
    collect(dev, c, out)
}

fn collect(dev: &mut Dev, c: &ConnId, out: Vec<RelayOut>) -> Got {
    let mut g = Got { frames: vec![], closed: None, dev_failed: false };
    for o in out {
        match o {
            RelayOut::Data { conn, bytes } if &conn == c => match dev.open(&bytes) {
                Ok(f) => g.frames.push(f),
                Err(()) => g.dev_failed = true,
            },
            RelayOut::Close { conn, why } if &conn == c => g.closed = Some(why),
            _ => {}
        }
    }
    g
}

/// この接続宛ての枠だけを返す。ほかの接続宛ての枠は w.held に預ける（捨てると、その接続の端末が次の枠を開けない）。
fn mine(w: &mut World, c: &ConnId, out: Vec<RelayOut>) -> Vec<RelayOut> {
    let (mine, other): (Vec<RelayOut>, Vec<RelayOut>) = out.into_iter().partition(|o| match o {
        RelayOut::Data { conn, .. } | RelayOut::Close { conn, .. } => conn == c,
    });
    w.held.extend(other);
    mine
}

/// つなぐ（Open → 握手 → hello）。返り値＝hello の返事まで済んだか。
fn connect_with_hello(w: &mut World, dev: &mut Dev, c: &ConnId, hello: Hello) -> Result<Frame, String> {
    let out = w.pc.on_relay(RelayIn::Open { conn: c.clone(), device: dev.id.clone() });
    let out = mine(w, c, out);
    if let Some(RelayOut::Close { why, .. }) = out.first() {
        return Err(format!("open: {why:?}"));
    }
    let msg1 = dev.start(c, &w.pc_id, &w.pc_pub);
    let out = w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: msg1 });
    let out = mine(w, c, out);
    let msg2 = match out.first() {
        Some(RelayOut::Data { bytes, .. }) => bytes.clone(),
        Some(RelayOut::Close { why, .. }) => return Err(format!("handshake: {why:?}")),
        None => return Err("返事なし".into()),
    };
    dev.finish(&msg2).map_err(|_| "端末が握手を終えられない".to_string())?;
    let ct = dev_seal(dev, &Frame::Hello(hello));
    let out = w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: ct });
    let out = mine(w, c, out);
    let mut g = collect(dev, c, out);
    // 送り出しの間隔で hello の返事が待たされた：この接続の返事が来るまで、時計を進めて flush する（ほかの接続の枠は預ける）
    for _ in 0..1000 {
        if !g.frames.is_empty() || g.closed.is_some() || w.pc.queued(c) == 0 {
            break;
        }
        w.clock.advance(w.pc.next_flush_in_ms().unwrap_or(0).max(1));
        let out = w.pc.flush();
        let out = mine(w, c, out);
        g = collect(dev, c, out);
    }
    if let Some(why) = g.closed {
        let first = g.frames.first().cloned();
        return Err(format!("hello: {why:?} {first:?}"));
    }
    g.frames.into_iter().next().ok_or_else(|| "hello の返事なし".into())
}

fn connect(w: &mut World, dev: &mut Dev, c: &ConnId) -> Result<(), String> {
    match connect_with_hello(w, dev, c, Hello::ours())? {
        Frame::Hello(_) => Ok(()),
        other => Err(format!("{other:?}")),
    }
}

fn dev_seal(dev: &mut Dev, f: &Frame) -> Vec<u8> {
    dev.seal(f).unwrap()
}

fn send_cmd(w: &mut World, dev: &mut Dev, c: &ConnId, id: &CommandId, kind: CommandKind, conv_id: &str, job_id: Option<&str>, payload: Option<Value>) -> Got {
    let f = Frame::Command(CommandFrame { command_id: id.clone(), conv: conv(conv_id), job: job_id.map(job), kind, payload });
    let ct = dev_seal(dev, &f);
    deliver(w, dev, c, ct)
}

fn text(t: &str) -> Option<Value> {
    Some(json!({ "text": t }))
}

fn result_of(g: &Got) -> (CommandState, bool, Option<Value>) {
    match g.frames.first() {
        Some(Frame::Result { state, duplicate, result, .. }) => (*state, *duplicate, result.clone()),
        other => panic!("結果でない: {other:?} closed={:?}", g.closed),
    }
}

fn query(w: &mut World, dev: &mut Dev, c: &ConnId, id: &CommandId) -> CommandState {
    let ct = dev_seal(dev, &Frame::Query { command_id: id.clone() });
    result_of(&deliver(w, dev, c, ct)).0
}

fn resume(w: &mut World, dev: &mut Dev, c: &ConnId, conv_id: &str, last: Option<u64>) -> Got {
    let ct = dev_seal(dev, &Frame::Resume { conv: conv(conv_id), last_seq: last });
    deliver(w, dev, c, ct)
}

fn event_seqs(frames: &[Frame]) -> Vec<u64> {
    frames.iter().filter_map(|f| if let Frame::Event { seq, .. } = f { Some(*seq) } else { None }).collect()
}

// ───────────── 約束事（TS と同じ例） ─────────────

const VECTORS: &str = include_str!("../../../lib/remote/protocol-vectors.json");

fn hello_of(v: &Value) -> Hello {
    Hello {
        version: v["v"].as_u64().unwrap() as u32,
        min_version: v["min"].as_u64().unwrap() as u32,
        caps: v["caps"].as_array().unwrap().iter().map(|c| c.as_str().unwrap().to_string()).collect(),
    }
}

#[test]
fn protocol_vectors_match_typescript() {
    let v: Value = serde_json::from_str(VECTORS).unwrap();
    let mut n = 0;
    for f in v["frames"].as_array().unwrap() {
        let name = f["name"].as_str().unwrap();
        let want = f["expect"].as_str().unwrap();
        let got = match parse_frame(f["text"].as_str().unwrap()) {
            Ok(fr) => {
                // 書いて読み直しても同じ
                let again = parse_frame(&encode_frame(&fr).unwrap()).unwrap();
                assert_eq!(again, fr, "{name}");
                super::protocol::frame_to_value(&fr)["t"].as_str().unwrap().to_string()
            }
            Err(code) => code.as_str().to_string(),
        };
        assert_eq!(got, want, "{name}");
        n += 1;
    }
    for c in v["negotiate"].as_array().unwrap() {
        let (a, b) = (hello_of(&c["local"]), hello_of(&c["remote"]));
        let r = negotiate(&a, &b);
        assert_eq!(r, negotiate(&b, &a), "{}", c["name"]);
        assert_eq!(r.mode.as_str(), c["mode"].as_str().unwrap(), "{}", c["name"]);
        assert_eq!(r.version as u64, c["version"].as_u64().unwrap(), "{}", c["name"]);
        n += 1;
    }
    for i in v["ids"].as_array().unwrap() {
        let s = i["value"].as_str().unwrap();
        let ok = match i["kind"].as_str().unwrap() {
            "command" => CommandId::parse(s).is_some(),
            "device" => DeviceId::parse(s).is_some(),
            "pc" => PcId::parse(s).is_some(),
            "conv" => ConvId::parse(s).is_some(),
            "job" => JobId::parse(s).is_some(),
            k => panic!("{k}"),
        };
        assert_eq!(ok, i["ok"].as_bool().unwrap(), "{} {s}", i["kind"]);
        n += 1;
    }
    assert!(n >= 40, "例が少ない: {n}");
}

#[test]
fn too_big_is_refused_before_encryption() {
    let base = Frame::Command(CommandFrame { command_id: cid(1), conv: conv("conv-1"), job: None, kind: CommandKind::Send, payload: text("") });
    let room = MAX_FRAME_BYTES - encode_frame(&base).unwrap().len();
    let fits = Frame::Command(CommandFrame { command_id: cid(1), conv: conv("conv-1"), job: None, kind: CommandKind::Send, payload: text(&"a".repeat(room)) });
    assert_eq!(encode_frame(&fits).unwrap().len(), MAX_FRAME_BYTES);
    let over = Frame::Command(CommandFrame { command_id: cid(1), conv: conv("conv-1"), job: None, kind: CommandKind::Send, payload: text(&"a".repeat(room + 1)) });
    assert_eq!(encode_frame(&over), Err(ErrorCode::TooBig));

    // 端末は暗号化する前に断る（線の番号が進まない＝そのあとも使える）
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-big");
    connect(&mut w, &mut d, &c).unwrap();
    assert_eq!(d.seal(&over), Err(ErrorCode::TooBig));
    assert_eq!(query(&mut w, &mut d, &c, &cid(1)), CommandState::None);

    // PC も 16KB を超える出来事は足さない・送らない
    let head_before = event_seqs(&resume(&mut w, &mut d, &c, "conv-1", Some(0)).frames).len();
    assert_eq!(w.pc.emit(&conv("conv-1"), json!("x".repeat(MAX_FRAME_BYTES)), None).unwrap_err(), ErrorCode::TooBig);
    assert_eq!(event_seqs(&resume(&mut w, &mut d, &c, "conv-1", Some(0)).frames).len(), head_before);

    // 暗号化する前に断らない端末が 16KB を超えるものを送ってきたら、PC は開かずに閉じる
    let raw = vec![b'{'; MAX_FRAME_BYTES + 1];
    let ct = d.seal_raw(&raw);
    let g = deliver(&mut w, &mut d, &c, ct);
    assert_eq!(g.closed, Some(CloseWhy::Failed));
    assert_eq!(w.pc.sink().execs(), 0);

    // PC の線も 16KB を超える平文は暗号化しない
    let keys = PcKeys::generate().unwrap();
    let mut link = ResponderLink::new(&keys, b"x").unwrap();
    assert_eq!(link.seal(&vec![0u8; MAX_FRAME_BYTES + 1]), Err(NoiseFail::TooBig));
}

// ───────────── 握手 ─────────────

#[test]
fn handshake_hello_and_ready_after_first_ciphertext() {
    let mut w = world();
    let mut d = Dev::new();
    assert_eq!(w.pc.register_device(&d.public).unwrap(), d.id);
    let c = conn("c-1");
    w.pc.on_relay(RelayIn::Open { conn: c.clone(), device: d.id.clone() });
    let msg1 = d.start(&c, &w.pc_id, &w.pc_pub);
    let out = w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: msg1 });
    let RelayOut::Data { bytes, .. } = &out[0] else { panic!("{out:?}") };
    d.finish(bytes).unwrap();
    // 握手が終わっても、最初の暗号文を受けるまでは「つながった」に数えない
    assert_eq!(w.pc.ready_conns(), 0);
    let ct = dev_seal(&mut d, &Frame::Hello(Hello::ours()));
    let g = deliver(&mut w, &mut d, &c, ct);
    assert!(matches!(g.frames.first(), Some(Frame::Hello(h)) if h.caps.len() == CAPABILITIES.len()));
    assert_eq!(w.pc.ready_conns(), 1);
}

#[test]
fn unregistered_key_is_refused() {
    let mut w = world();
    let real = Dev::new();
    w.pc.register_device(&real.public).unwrap();

    // 番号は本物（登録済み）。静的鍵だけ違う
    let mut fake = Dev::impostor_of(&real);
    let c = conn("c-imp");
    let err = connect(&mut w, &mut fake, &c).unwrap_err();
    assert!(err.contains("NotRegistered"), "{err}");
    assert_eq!(w.pc.ready_conns(), 0);
    assert!(!w.pc.has_conn(&c));
    assert_eq!(w.pc.crypto_failures(), 1);

    // 番号そのものが登録されていない端末は、握手の前に閉じる
    let mut other = Dev::new();
    let err = connect(&mut w, &mut other, &conn("c-unk")).unwrap_err();
    assert!(err.starts_with("open: NotRegistered"), "{err}");

    // 鍵の形が違うものは登録しない
    assert_eq!(w.pc.register_device(&[1u8; 31]), Err(RegisterError::BadKey));
    assert_eq!(w.pc.sink().execs(), 0);
}

#[test]
fn prologue_mismatch_is_refused() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    // 中継は「c-1」と言ったが、端末は「c-2」のつもりで握手する
    let c = conn("c-1");
    w.pc.on_relay(RelayIn::Open { conn: c.clone(), device: d.id.clone() });
    let msg1 = d.start(&conn("c-2"), &w.pc_id, &w.pc_pub);
    let out = w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: msg1 });
    assert_eq!(out, vec![RelayOut::Close { conn: c.clone(), why: CloseWhy::Failed }]);

    // 端末が思っている PC の番号が違う
    let c3 = conn("c-3");
    w.pc.on_relay(RelayIn::Open { conn: c3.clone(), device: d.id.clone() });
    let msg1 = d.start(&c3, &PcId::parse("pc-other").unwrap(), &w.pc_pub);
    let out = w.pc.on_relay(RelayIn::Data { conn: c3.clone(), bytes: msg1 });
    assert_eq!(out, vec![RelayOut::Close { conn: c3, why: CloseWhy::Failed }]);
    assert_eq!(w.pc.crypto_failures(), 2);
    assert_eq!(w.pc.ready_conns(), 0);
}

#[test]
fn replayed_first_handshake_message_does_not_connect() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    w.pc.on_relay(RelayIn::Open { conn: c.clone(), device: d.id.clone() });
    let msg1 = d.start(&c, &w.pc_id, &w.pc_pub);
    let out = w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: msg1.clone() });
    let RelayOut::Data { bytes, .. } = &out[0] else { panic!() };
    d.finish(bytes).unwrap();
    let ct_hello = dev_seal(&mut d, &Frame::Hello(Hello::ours()));
    deliver(&mut w, &mut d, &c, ct_hello.clone());
    let ct_cmd = dev_seal(&mut d, &Frame::Command(CommandFrame { command_id: cid(7), conv: conv("conv-1"), job: None, kind: CommandKind::Send, payload: text("本文") }));
    let g = deliver(&mut w, &mut d, &c, ct_cmd.clone());
    assert_eq!(result_of(&g).0, CommandState::Done);
    assert_eq!(w.pc.sink().execs(), 1);

    // 1) 別の接続番号で流し直す：prologue が接続番号を縛っているので通らない
    let other = conn("replay-1");
    w.pc.on_relay(RelayIn::Open { conn: other.clone(), device: d.id.clone() });
    let out = w.pc.on_relay(RelayIn::Data { conn: other.clone(), bytes: msg1.clone() });
    assert_eq!(out, vec![RelayOut::Close { conn: other, why: CloseWhy::Failed }]);

    // 2) 同じ接続番号で流し直す（元の接続が閉じたあと）：握手の返事までは出るが、流し直した者は暗号文を作れない
    w.pc.on_relay(RelayIn::Close { conn: c.clone() });
    w.pc.on_relay(RelayIn::Open { conn: c.clone(), device: d.id.clone() });
    let out = w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: msg1 });
    assert!(matches!(out.first(), Some(RelayOut::Data { .. })));
    assert_eq!(w.pc.ready_conns(), 0, "最初の暗号文を受けるまでは、つながったに数えない");
    // 前の線の暗号文を流しても開けない（新しい握手は鍵が違う）
    let out = w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: ct_hello });
    assert_eq!(out, vec![RelayOut::Close { conn: c.clone(), why: CloseWhy::Failed }]);
    w.pc.on_relay(RelayIn::Open { conn: c.clone(), device: d.id.clone() });
    let msg1b = Dev { private: d.private.clone(), public: d.public.clone(), id: d.id.clone(), link: Link::None }.start(&c, &w.pc_id, &w.pc_pub);
    w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: msg1b });
    let out = w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: ct_cmd });
    assert_eq!(out, vec![RelayOut::Close { conn: c, why: CloseWhy::Failed }]);
    assert_eq!(w.pc.sink().execs(), 1, "流し直しで命令を実行しない");
    assert_eq!(w.pc.ready_conns(), 0);
}

// ───────────── 改ざん・落とし ─────────────

#[test]
fn tamper_twenty_times_closes_every_time() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let mut rng = Lcg(20261223);
    let mut caught = 0;
    for i in 0..20u64 {
        let c = conn(&format!("c-{i}"));
        connect(&mut w, &mut d, &c).unwrap();
        let execs = w.pc.sink().execs();
        let fails = w.pc.crypto_failures();
        if i % 2 == 0 {
            // 端末→PC の1通を書き換える：PC は受けずに閉じ、命令は実行しない
            let mut ct = dev_seal(&mut d, &Frame::Command(CommandFrame { command_id: cid(100 + i), conv: conv("conv-1"), job: None, kind: CommandKind::Send, payload: text("x") }));
            let at = rng.below(ct.len());
            ct[at] ^= 1 << rng.below(8);
            let g = deliver(&mut w, &mut d, &c, ct);
            if g.closed == Some(CloseWhy::Failed) && w.pc.sink().execs() == execs && w.pc.crypto_failures() == fails + 1 && !w.pc.has_conn(&c) {
                caught += 1;
            }
        } else {
            // PC→端末の1通を書き換える：端末は受けずに線を捨て、中継が PC へ「閉じた」を伝える
            let ct = dev_seal(&mut d, &Frame::Command(CommandFrame { command_id: cid(100 + i), conv: conv("conv-1"), job: None, kind: CommandKind::Send, payload: text("x") }));
            let out = w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: ct });
            let RelayOut::Data { mut bytes, .. } = out.into_iter().next().unwrap() else { panic!() };
            let at = rng.below(bytes.len());
            bytes[at] ^= 1 << rng.below(8);
            if d.open(&bytes).is_err() {
                w.pc.on_relay(RelayIn::Close { conn: c.clone() });
                // 命令は実行済み。照会で結果を受け取り、再送しても実行しない
                let c2 = conn(&format!("c-{i}-again"));
                connect(&mut w, &mut d, &c2).unwrap();
                let again = result_of(&send_cmd(&mut w, &mut d, &c2, &cid(100 + i), CommandKind::Send, "conv-1", None, text("x")));
                if again.0 == CommandState::Done && again.1 && w.pc.sink().execs() == execs + 1 && !w.pc.has_conn(&c) {
                    caught += 1;
                }
            }
        }
    }
    assert_eq!(caught, 20);
    // つなぎ直せば使える
    let c = conn("c-after");
    connect(&mut w, &mut d, &c).unwrap();
    assert_eq!(query(&mut w, &mut d, &c, &cid(100)), CommandState::None);
}

#[test]
fn dropped_message_closes_and_resume_restores_delta() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    assert!(resume(&mut w, &mut d, &c, "conv-1", None).frames.iter().all(|f| matches!(f, Frame::Event { .. })));
    let mut shown = vec![];
    for i in 1..=3 {
        let (_, out) = w.pc.emit(&conv("conv-1"), json!(format!("出来事{i}")), Some(json!({ "upTo": i }))).unwrap();
        shown.extend(event_seqs(&collect(&mut d, &c, out).frames));
    }
    assert_eq!(shown, vec![1, 2, 3]);

    // 中継が PC→端末の出来事を1通落とす：次の1通で端末は復号できず、線を捨てる
    let (_, lost) = w.pc.emit(&conv("conv-1"), json!("出来事4"), None).unwrap();
    assert_eq!(lost.len(), 1);
    let (_, out) = w.pc.emit(&conv("conv-1"), json!("出来事5"), None).unwrap();
    let g = collect(&mut d, &c, out);
    assert!(g.dev_failed && g.frames.is_empty());
    w.pc.on_relay(RelayIn::Close { conn: c.clone() });

    // つなぎ直して、最後に受けた番号（3）から続きだけを受ける（取りこぼし0・重複0）
    let c2 = conn("c-2");
    connect(&mut w, &mut d, &c2).unwrap();
    let got = event_seqs(&resume(&mut w, &mut d, &c2, "conv-1", Some(3)).frames);
    assert_eq!(got, vec![4, 5]);
    shown.extend(got);
    assert_eq!(shown, vec![1, 2, 3, 4, 5]);

    // 中継が端末→PC の1通を落とす：次の1通で PC は復号できず閉じる。どちらの命令も実行しない
    let _dropped = dev_seal(&mut d, &Frame::Command(CommandFrame { command_id: cid(1), conv: conv("conv-1"), job: None, kind: CommandKind::Send, payload: text("a") }));
    let ct = dev_seal(&mut d, &Frame::Command(CommandFrame { command_id: cid(2), conv: conv("conv-1"), job: None, kind: CommandKind::Send, payload: text("b") }));
    let g = deliver(&mut w, &mut d, &c2, ct);
    assert_eq!(g.closed, Some(CloseWhy::Failed));
    assert_eq!(w.pc.sink().execs(), 0);
    let c3 = conn("c-3");
    connect(&mut w, &mut d, &c3).unwrap();
    assert_eq!(query(&mut w, &mut d, &c3, &cid(1)), CommandState::None);
    assert_eq!(query(&mut w, &mut d, &c3, &cid(2)), CommandState::None);

    // 古すぎる番号から：まとめを送る
    let mut small = world_with(RelayConfig { keep_events: 2, send_per_sec: None, send_gap_ms: None, ..RelayConfig::default() });
    let mut d2 = Dev::new();
    small.pc.register_device(&d2.public).unwrap();
    for i in 1..=5 {
        small.pc.emit(&conv("conv-1"), json!(i), Some(json!({ "upTo": i }))).unwrap();
    }
    let c4 = conn("c-4");
    connect(&mut small, &mut d2, &c4).unwrap();
    let g = resume(&mut small, &mut d2, &c4, "conv-1", Some(1));
    assert_eq!(g.frames, vec![Frame::Snapshot { conv: conv("conv-1"), seq: 5, snapshot: json!({ "upTo": 5 }) }]);
    assert_eq!(event_seqs(&resume(&mut small, &mut d2, &c4, "conv-1", Some(3)).frames), vec![4, 5]);
}

#[test]
fn ten_thousand_round_trips_without_loss() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-bulk");
    connect(&mut w, &mut d, &c).unwrap();
    let before = w.pc.frames_in();
    let mut got = 0u64;
    for i in 0..10_000u64 {
        let ct = dev_seal(&mut d, &Frame::Query { command_id: cid(i) });
        let g = deliver(&mut w, &mut d, &c, ct);
        assert!(g.closed.is_none() && !g.dev_failed, "{i}");
        match g.frames.as_slice() {
            [Frame::Result { command_id, state: CommandState::None, .. }] if *command_id == cid(i) => got += 1,
            other => panic!("{i}: {other:?}"),
        }
    }
    assert_eq!(got, 10_000);
    assert_eq!(w.pc.frames_in() - before, 10_000);
    assert_eq!(w.pc.crypto_failures(), 0);
}

// ───────────── 命令 ─────────────

#[test]
fn same_command_id_thousand_times_executes_once() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    let id = cid(42);
    let first = result_of(&send_cmd(&mut w, &mut d, &c, &id, CommandKind::Send, "conv-1", None, text("テスト")));
    assert_eq!(first, (CommandState::Done, false, Some(json!({ "done": "send" }))));
    for _ in 1..1000 {
        let again = result_of(&send_cmd(&mut w, &mut d, &c, &id, CommandKind::Send, "conv-1", None, text("テスト")));
        assert_eq!(again, (CommandState::Done, true, Some(json!({ "done": "send" }))));
    }
    // 切れてつなぎ直しても同じ
    w.pc.on_relay(RelayIn::Close { conn: c });
    let c2 = conn("c-2");
    connect(&mut w, &mut d, &c2).unwrap();
    assert!(result_of(&send_cmd(&mut w, &mut d, &c2, &id, CommandKind::Send, "conv-1", None, text("テスト"))).1);
    assert_eq!(w.pc.sink().execs_of(CommandKind::Send), 1);

    // 別の端末が同じ番号を使っても、前の結果を見せず実行もしない
    let mut e = Dev::new();
    w.pc.register_device(&e.public).unwrap();
    let c3 = conn("c-3");
    connect(&mut w, &mut e, &c3).unwrap();
    assert_eq!(result_of(&send_cmd(&mut w, &mut e, &c3, &id, CommandKind::Send, "conv-1", None, text("テスト"))), (CommandState::Failed, false, None));
    assert_eq!(query(&mut w, &mut e, &c3, &id), CommandState::None);
    assert_eq!(w.pc.sink().execs(), 1);

    // 覚えるのは24時間。過ぎた番号は新しい命令として扱う
    w.clock.advance(24 * 60 * 60 * 1000 - 1);
    w.pc.owner_beat();
    assert!(result_of(&send_cmd(&mut w, &mut d, &c2, &id, CommandKind::Send, "conv-1", None, text("テスト"))).1);
    w.clock.advance(1);
    w.pc.owner_beat();
    assert!(!result_of(&send_cmd(&mut w, &mut d, &c2, &id, CommandKind::Send, "conv-1", None, text("テスト"))).1);
    assert_eq!(w.pc.sink().execs(), 2);
}

#[test]
fn failure_after_accept_is_unknown_and_not_rerun() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    let boom = Some(json!({ "text": "x", "fail": "after_accept" }));
    let r = result_of(&send_cmd(&mut w, &mut d, &c, &cid(9), CommandKind::Send, "conv-1", None, boom.clone()));
    assert_eq!(r, (CommandState::Unknown, false, None));
    let again = result_of(&send_cmd(&mut w, &mut d, &c, &cid(9), CommandKind::Send, "conv-1", None, boom));
    assert_eq!(again, (CommandState::Unknown, true, None));
    assert_eq!(query(&mut w, &mut d, &c, &cid(9)), CommandState::Unknown);
    assert_eq!(w.pc.sink().execs(), 1);

    // 受け付ける前に断られたものは覚えない（実行していない）
    let refuse = Some(json!({ "text": "x", "fail": "refuse" }));
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(10), CommandKind::Send, "conv-1", None, refuse)).0, CommandState::Rejected);
    assert_eq!(query(&mut w, &mut d, &c, &cid(10)), CommandState::None);
    assert_eq!(w.pc.sink().execs(), 1);
}

#[test]
fn stop_returns_the_same_result_however_many_times() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    let first = result_of(&send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Stop, "conv-1", Some("job-1"), None));
    assert_eq!(first.0, CommandState::Done);
    for n in 2..50 {
        // 番号が違っても、同じ仕事への停止は同じ結果（実行しない）
        let r = result_of(&send_cmd(&mut w, &mut d, &c, &cid(n), CommandKind::Stop, "conv-1", Some("job-1"), None));
        assert_eq!((r.0, r.2.clone()), (first.0, first.2.clone()));
    }
    assert_eq!(w.pc.sink().execs_of(CommandKind::Stop), 1);
    // 別の仕事の停止は別
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(99), CommandKind::Stop, "conv-1", Some("job-2"), None)).0, CommandState::Done);
    assert_eq!(w.pc.sink().execs_of(CommandKind::Stop), 2);
}

#[test]
fn commands_need_a_binding() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    // 知らない会話
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Send, "conv-x", None, text("x"))).0, CommandState::Rejected);
    // 別の会話の仕事
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(2), CommandKind::Stop, "conv-1", Some("job-9"), None)).0, CommandState::Rejected);
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(3), CommandKind::Approve, "conv-2", Some("job-1"), None)).0, CommandState::Rejected);
    assert_eq!(w.pc.sink().execs(), 0);
    // 知らない会話は見られない
    assert!(matches!(resume(&mut w, &mut d, &c, "conv-x", None).frames.as_slice(), [Frame::Error { code: ErrorCode::NotBound, .. }]));
    // 紐付けがあれば実行する
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(4), CommandKind::Approve, "conv-2", Some("job-9"), None)).0, CommandState::Done);
}

#[test]
fn capabilities_decide_whether_commands_are_allowed() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    // 握手の前の命令は断る
    let c0 = conn("c-0");
    w.pc.on_relay(RelayIn::Open { conn: c0.clone(), device: d.id.clone() });
    let m1 = d.start(&c0, &w.pc_id, &w.pc_pub);
    let out = w.pc.on_relay(RelayIn::Data { conn: c0.clone(), bytes: m1 });
    let RelayOut::Data { bytes, .. } = &out[0] else { panic!() };
    d.finish(bytes).unwrap();
    let g = send_cmd(&mut w, &mut d, &c0, &cid(1), CommandKind::Send, "conv-1", None, text("x"));
    assert!(matches!(g.frames.as_slice(), [Frame::Error { code: ErrorCode::HelloRequired, .. }]));

    // 命令の形を分からない端末：見るだけ（命令は断る）
    let c = conn("c-1");
    let view = Hello { version: 1, min_version: 1, caps: vec!["events.v1".into(), "resume.v2".into(), "snapshot.v1".into()] };
    connect_with_hello(&mut w, &mut d, &c, view).unwrap();
    let g = send_cmd(&mut w, &mut d, &c, &cid(2), CommandKind::Send, "conv-1", None, text("x"));
    assert!(matches!(g.frames.as_slice(), [Frame::Error { code: ErrorCode::ReadOnly, .. }]));
    assert!(resume(&mut w, &mut d, &c, "conv-1", None).frames.iter().all(|f| !matches!(f, Frame::Error { .. })));

    // 新しい版だけを話す端末：話せない
    let c2 = conn("c-2");
    let newer = Hello { version: 2, min_version: 2, caps: CAPABILITIES.iter().map(|s| s.to_string()).collect() };
    connect_with_hello(&mut w, &mut d, &c2, newer.clone()).unwrap();
    assert_eq!(negotiate(&Hello::ours(), &newer).mode, Mode::None);
    let g = send_cmd(&mut w, &mut d, &c2, &cid(3), CommandKind::Send, "conv-1", None, text("x"));
    assert!(matches!(g.frames.as_slice(), [Frame::Error { code: ErrorCode::ReadOnly, .. }]));
    assert!(matches!(resume(&mut w, &mut d, &c2, "conv-1", None).frames.as_slice(), [Frame::Error { code: ErrorCode::Unsupported, .. }]));
    assert_eq!(w.pc.sink().execs(), 0);
}

// ───────────── 待機の線・取り消し ─────────────

#[test]
fn owner_line_down_for_twenty_seconds_refuses_remote_commands() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    w.pc.owner_beat();
    w.clock.advance(19_999);
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Send, "conv-1", None, text("x"))).0, CommandState::Done);
    w.clock.advance(1);
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(2), CommandKind::Send, "conv-1", None, text("x"))).0, CommandState::Offline);
    assert_eq!(w.pc.sink().execs(), 1);
    // PC の前での操作は止めない
    let local = LocalCommand { conv: conv("conv-1"), job: None, kind: CommandKind::Send, payload: text("x") };
    assert!(w.pc.local_command(local).is_ok());
    assert_eq!(w.pc.sink().execs(), 2);
    // 線が戻れば受ける（断ったものは覚えていないので、同じ番号で送り直せる）
    w.pc.owner_beat();
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(2), CommandKind::Send, "conv-1", None, text("x"))).0, CommandState::Done);

    // 値は設定できる
    let mut w5 = world_with(RelayConfig { owner_line_timeout_ms: 5_000, ..RelayConfig::default() });
    let mut e = Dev::new();
    w5.pc.register_device(&e.public).unwrap();
    let c5 = conn("c-5");
    connect(&mut w5, &mut e, &c5).unwrap();
    w5.clock.advance(5_000);
    assert_eq!(result_of(&send_cmd(&mut w5, &mut e, &c5, &cid(1), CommandKind::Send, "conv-1", None, text("x"))).0, CommandState::Offline);
    assert_eq!(w5.pc.sink().execs(), 0);

    // 一度も線が来ていない PC は、遠隔の命令を受けない
    let clock = ManualClock::new(0);
    let mut sink = MockSink::default();
    sink.bind("conv-1", &[]);
    let fresh = RemotePc::new(PcId::parse("pc-2").unwrap(), PcKeys::generate().unwrap(), RelayConfig::default(), clock, sink);
    assert!(!fresh.remote_allowed());
}

#[test]
fn revocation_drops_the_key_and_closes_the_connection() {
    let mut w = world();
    let mut a = Dev::new();
    let mut b = Dev::new();
    w.pc.register_device(&a.public).unwrap();
    w.pc.register_device(&b.public).unwrap();
    let (ca, cb) = (conn("c-a"), conn("c-b"));
    // 線を開いただけ（握手の前）では、つながっている端末に数えない
    w.pc.on_relay(RelayIn::Open { conn: ca.clone(), device: a.id.clone() });
    assert_eq!(w.pc.online_devices(), vec![]);
    w.pc.on_relay(RelayIn::Close { conn: ca.clone() });
    connect(&mut w, &mut a, &ca).unwrap();
    assert_eq!(w.pc.online_devices(), vec![a.id.clone()]);
    connect(&mut w, &mut b, &cb).unwrap();
    assert_eq!(w.pc.online_devices().len(), 2);

    let out = w.pc.revoke(1, Some(&a.id));
    assert_eq!(w.pc.online_devices(), vec![b.id.clone()]);
    assert_eq!(out, vec![RelayOut::Close { conn: ca.clone(), why: CloseWhy::Revoked }]);
    assert!(!w.pc.is_registered(&a.id));
    assert!(!w.pc.has_conn(&ca));
    assert!(w.pc.has_conn(&cb));
    // 同じ鍵でつなぎ直しても通らない
    let err = connect(&mut w, &mut a, &conn("c-a2")).unwrap_err();
    assert!(err.starts_with("open: NotRegistered"), "{err}");
    // 古い世代（同じ値・小さい値）の取り消しを流し直されても何もしない
    assert!(w.pc.revoke(1, Some(&b.id)).is_empty());
    assert!(w.pc.revoke(0, None).is_empty());
    assert!(w.pc.has_conn(&cb));
    // 世代を上げて全部を取り消す
    let out = w.pc.revoke(2, None);
    assert_eq!(out, vec![RelayOut::Close { conn: cb, why: CloseWhy::Revoked }]);
    assert_eq!(w.pc.generation(), 2);
    assert_eq!(w.pc.open_conns(), 0);
    assert_eq!(w.pc.sink().execs(), 0);
}

#[test]
fn owner_room_revocation_is_numbered_and_never_replayed() {
    let mut w = world();
    let mut a = Dev::new();
    let mut b = Dev::new();
    let mut c = Dev::new();
    w.pc.register_device(&a.public).unwrap();
    w.pc.register_device(&b.public).unwrap();
    w.pc.register_device(&c.public).unwrap();
    let (ca, cb, cc) = (conn("c-a"), conn("c-b"), conn("c-c"));
    connect(&mut w, &mut a, &ca).unwrap();
    connect(&mut w, &mut b, &cb).unwrap();
    connect(&mut w, &mut c, &cc).unwrap();

    // 本人の部屋の1台の取り消し：その端末だけ閉じ、失効の世代を上げる
    let out = w.pc.owner_revoke(1, Some(&a.id)).expect("新しい番号なのに当てはめない");
    assert_eq!(out, vec![RelayOut::Close { conn: ca.clone(), why: CloseWhy::Revoked }]);
    assert!(!w.pc.is_registered(&a.id));
    assert_eq!((w.pc.generation(), w.pc.owner_seq()), (1, 1));
    let err = connect(&mut w, &mut a, &conn("c-a2")).unwrap_err();
    assert!(err.starts_with("open: NotRegistered"), "{err}");

    // 同じ番号・古い番号は、全部の取り消しでも当てはめない（流し直し）
    assert!(w.pc.owner_revoke(1, None).is_none());
    assert!(w.pc.owner_revoke(0, None).is_none());
    assert!(w.pc.has_conn(&cb) && w.pc.has_conn(&cc));
    assert_eq!(w.pc.generation(), 1);

    // PC の前の取り消しで世代が先に進んでいても、本人の部屋の新しい番号は捨てない（数え方が別）
    assert!(w.pc.revoke(5, Some(&a.id)).is_empty());
    let out = w.pc.owner_revoke(2, Some(&b.id)).expect("PC の世代より小さい番号でも、本人の部屋の新しい番号は当てはめる");
    assert_eq!(out, vec![RelayOut::Close { conn: cb, why: CloseWhy::Revoked }]);
    assert_eq!((w.pc.generation(), w.pc.owner_seq()), (6, 2));

    // 全部の取り消し
    let out = w.pc.owner_revoke(9, None).unwrap();
    assert_eq!(out, vec![RelayOut::Close { conn: cc, why: CloseWhy::Revoked }]);
    assert!(w.pc.registered_devices().is_empty());
    assert_eq!(w.pc.open_conns(), 0);
    assert_eq!(w.pc.sink().execs(), 0);
    // 記録に端末の番号の生の値が出ない
    for line in w.pc.record_lines() {
        for id in [&a.id, &b.id, &c.id] {
            assert!(!line.contains(id.as_str()), "{line}");
        }
    }
}

// ───────────── 記録 ─────────────

#[test]
fn records_never_contain_bodies_keys_or_raw_ids() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-secret-conn");
    connect(&mut w, &mut d, &c).unwrap();
    resume(&mut w, &mut d, &c, "conv-1", None);
    let (_, out) = w.pc.emit(&conv("conv-1"), json!("出来事の本文ZZZ"), Some(json!("まとめの本文ZZZ"))).unwrap();
    assert_eq!(event_seqs(&collect(&mut d, &c, out).frames), vec![1]);
    let id = cid(0xabcdef);
    send_cmd(&mut w, &mut d, &c, &id, CommandKind::Send, "conv-1", None, text("命令の本文ZZZ"));
    send_cmd(&mut w, &mut d, &c, &id, CommandKind::Send, "conv-1", None, text("命令の本文ZZZ"));
    send_cmd(&mut w, &mut d, &c, &cid(5), CommandKind::Stop, "conv-1", Some("job-1"), None);
    query(&mut w, &mut d, &c, &id);
    w.pc.refresh_plan(&MockJudge::new(Err(JudgeError)));
    let mut imp = Dev::impostor_of(&d);
    let _ = connect(&mut w, &mut imp, &conn("c-imp"));
    w.pc.revoke(1, Some(&d.id));

    let lines = w.pc.record_lines();
    let all = lines.join("\n");
    let markers = [
        "本文ZZZ".to_string(),
        id.as_str().to_string(),
        d.id.as_str().to_string(),
        URL_SAFE_NO_PAD.encode(&d.public),
        URL_SAFE_NO_PAD.encode(w.pc_pub),
        "conv-1".to_string(),
        "job-1".to_string(),
        "c-secret-conn".to_string(),
        "pc-1".to_string(),
    ];
    for m in &markers {
        assert!(!all.contains(m.as_str()), "記録に {m} が出た");
    }
    // 項目は許可した一覧だけ
    for line in &lines {
        let v: Value = serde_json::from_str(line).unwrap();
        for k in v.as_object().unwrap().keys() {
            assert!(["at", "kind", "id", "size", "count", "result"].contains(&k.as_str()), "{k}");
        }
        if let Some(i) = v.get("id") {
            assert_eq!(i.as_str().unwrap().len(), 12);
        }
    }
    let kinds: std::collections::HashSet<String> = lines.iter().map(|l| serde_json::from_str::<Value>(l).unwrap()["kind"].as_str().unwrap().to_string()).collect();
    for k in ["register", "open", "handshake", "connect", "hello", "resume", "command", "query", "plan", "close", "revoke"] {
        assert!(kinds.contains(k), "{k} が記録されていない");
    }
}

// ───────────── RUNner の判定と台数 ─────────────

fn verdict(status: RunnerStatus) -> Result<RunnerVerdict, JudgeError> {
    Ok(RunnerVerdict { status, ends_at_ms: None })
}

#[test]
fn runner_judgement_classes() {
    let p = PlanPolicy::default();
    assert_eq!(classify(verdict(RunnerStatus::Active), 0, &p), Plan::Runner);
    assert_eq!(classify(verdict(RunnerStatus::PastDue), 0, &p), Plan::Runner);
    assert_eq!(classify(verdict(RunnerStatus::Trial), 0, &p), Plan::Undecided);
    assert_eq!(classify(verdict(RunnerStatus::Comp), 0, &p), Plan::Undecided);
    assert_eq!(classify(verdict(RunnerStatus::Expired), 0, &p), Plan::Free);
    assert_eq!(classify(Err(JudgeError), 0, &p), Plan::Free);
    // 期限を過ぎた契約は無料の扱い
    assert_eq!(classify(Ok(RunnerVerdict { status: RunnerStatus::Active, ends_at_ms: Some(10) }), 10, &p), Plan::Free);
    assert_eq!(classify(Ok(RunnerVerdict { status: RunnerStatus::Active, ends_at_ms: Some(10) }), 9, &p), Plan::Runner);
    // trial・comp の扱いは差し替えられる
    let open = PlanPolicy { trial: Plan::Runner, comp: Plan::Free };
    assert_eq!(classify(verdict(RunnerStatus::Trial), 0, &open), Plan::Runner);
    assert_eq!(classify(verdict(RunnerStatus::Comp), 0, &open), Plan::Free);

    // 台数：無料・未決は3台、利用中は上限なし（どちらも設定値）
    let seats = SeatPolicy::default();
    assert_eq!(seats.limit(Plan::Free), Some(3));
    assert_eq!(seats.limit(Plan::Undecided), Some(3));
    assert_eq!(seats.limit(Plan::Runner), None);
    let mut book = SeatBook::default();
    for id in ["a", "b", "c"] {
        book.register(id, Plan::Free, &seats).unwrap();
    }
    assert!(book.register("d", Plan::Undecided, &seats).is_err());
    let five = SeatPolicy { free_seats: 5, runner_seats: Some(10) };
    book.register("d", Plan::Free, &five).unwrap();
    assert_eq!(book.admit_new("d", Plan::Free, &seats), Admit::Choose);
    assert_eq!(book.admit_new("d", Plan::Free, &five), Admit::Ok);
}

#[test]
fn lapsed_contract_keeps_connections_and_registrations() {
    let mut w = world();
    let judge = MockJudge::new(verdict(RunnerStatus::Active));
    assert_eq!(w.pc.refresh_plan(&judge), Plan::Runner);
    // 利用中は上限なし
    let mut devs: Vec<Dev> = (0..5).map(|_| Dev::new()).collect();
    for d in &devs {
        w.pc.register_device(&d.public).unwrap();
    }
    for (i, d) in devs.iter_mut().enumerate() {
        connect(&mut w, d, &conn(&format!("c-{i}"))).unwrap();
    }
    assert_eq!(w.pc.ready_conns(), 5);

    // 契約が切れた：いまの接続は切らない・登録は消さない
    judge.set(verdict(RunnerStatus::Expired));
    assert_eq!(w.pc.refresh_plan(&judge), Plan::Free);
    assert_eq!(w.pc.ready_conns(), 5);
    assert!(devs.iter().all(|d| w.pc.is_registered(&d.id)));
    let r = result_of(&send_cmd(&mut w, &mut devs[4], &conn("c-4"), &cid(1), CommandKind::Send, "conv-1", None, text("x")));
    assert_eq!(r.0, CommandState::Done);

    // 4台目以降への新しい接続は「使う3台を選ぶ」
    let err = connect(&mut w, &mut devs[3], &conn("c-3-new")).unwrap_err();
    assert!(err.contains("Choose") && err.contains("ChooseDevices"), "{err}");
    assert!(!w.pc.has_conn(&conn("c-3-new")));
    assert!(w.pc.has_conn(&conn("c-3")), "いまの接続は残る");
    // 3台目までの新しい接続は通る
    connect(&mut w, &mut devs[0], &conn("c-0-new")).unwrap();
    // 無料の扱いでは新しい登録は3台まで
    assert_eq!(w.pc.register_device(&Dev::new().public), Err(RegisterError::Limit));

    // 使う3台を選び直す
    let chosen = { let ids = [&devs[3].id, &devs[4].id, &devs[1].id]; w.pc.choose_devices(&ids) };
    assert_eq!(chosen.len(), 3);
    connect(&mut w, &mut devs[3], &conn("c-3-again")).unwrap();
    assert!(connect(&mut w, &mut devs[0], &conn("c-0-again")).unwrap_err().contains("Choose"));

    // trial は未決：自動で利用中にしない
    judge.set(verdict(RunnerStatus::Trial));
    assert_eq!(w.pc.refresh_plan(&judge), Plan::Undecided);
    assert!(connect(&mut w, &mut devs[2], &conn("c-2-trial")).unwrap_err().contains("Choose"));
    // 判定先が落ちたら無料の扱い
    judge.set(Err(JudgeError));
    assert_eq!(w.pc.refresh_plan(&judge), Plan::Free);
    // 支払いの再試行中は利用中
    judge.set(verdict(RunnerStatus::PastDue));
    assert_eq!(w.pc.refresh_plan(&judge), Plan::Runner);
    connect(&mut w, &mut devs[2], &conn("c-2-runner")).unwrap();
}

#[test]
fn local_command_error_passes_through() {
    let mut w = world();
    let cmd = LocalCommand { conv: conv("conv-1"), job: None, kind: CommandKind::Send, payload: Some(json!({ "text": "x", "fail": "after_accept" })) };
    assert_eq!(w.pc.local_command(cmd), Err(SinkError::AfterAccept));
}

// ───────────── 見直しの指摘（2026-12-23・Codex の仕様照合）の回帰試験 ─────────────

/// 受けたまとめが、付いている番号の時点のものであること（本文の "at" ＝作った時点の番号）。
fn snapshots_are_labelled_correctly(frames: &[Frame]) -> bool {
    frames.iter().all(|f| match f {
        Frame::Snapshot { seq, snapshot, .. } => snapshot["at"].as_u64() == Some(*seq),
        _ => true,
    })
}

#[test]
fn review_stale_snapshot_is_never_labelled_with_the_latest_seq() {
    // 連番1にまとめ、2〜4はまとめ無し。直近は2件だけ持つ。最後に受けた番号が1の端末が戻ってくる
    let mut w = world_with(RelayConfig { keep_events: 2, send_per_sec: None, send_gap_ms: None, ..RelayConfig::default() });
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    w.pc.emit(&conv("conv-1"), json!(1), Some(json!({ "at": 1 }))).unwrap();
    for i in 2..=4 {
        w.pc.emit(&conv("conv-1"), json!(i), None).unwrap();
    }
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    let g = resume(&mut w, &mut d, &c, "conv-1", Some(1));
    assert!(!g.dev_failed, "端末が読めない返事");
    assert!(snapshots_are_labelled_correctly(&g.frames), "古いまとめに新しい番号が付いた: {:?}", g.frames);
    // 2 はもう持っていないので、続きもまとめも出せない（端末は欠けを知る必要がある）
    assert!(!g.frames.iter().any(|f| matches!(f, Frame::Snapshot { .. } | Frame::Event { .. })), "{:?}", g.frames);
    assert_eq!(g.frames, vec![Frame::Error { code: ErrorCode::HistoryLost, command_id: None, conv: Some(conv("conv-1")) }]);
    assert!(g.closed.is_none(), "戻れないだけで、線は切らない");
    // 新しいまとめが来れば、そこから戻れる（戻れないと言ったあとも、この会話の新しい出来事は届く）
    let (_, out) = w.pc.emit(&conv("conv-1"), json!(5), Some(json!({ "at": 5 }))).unwrap();
    assert_eq!(event_seqs(&collect(&mut d, &c, out).frames), vec![5]);
    let g = resume(&mut w, &mut d, &c, "conv-1", Some(1));
    assert!(matches!(g.frames.as_slice(), [Frame::Snapshot { seq: 5, .. }]), "{:?}", g.frames);
    assert!(snapshots_are_labelled_correctly(&g.frames));
}

#[test]
fn review_history_edge_cases() {
    let c1 = conv("conv-1");
    let snap = |seq, at: u64, events: Vec<u64>| ResumePlan::Snapshot { seq, snapshot: json!({ "at": at }), events: events.into_iter().map(|n| (n, json!(n))).collect() };
    let mut h = History::new(3);
    // 知らない会話：まだ何も受けていない端末は空の続き。先にいる端末は空の状態から
    assert_eq!(h.resume(&c1, None), ResumePlan::Delta { events: vec![], head: 0 });
    assert_eq!(h.resume(&c1, Some(0)), ResumePlan::Delta { events: vec![], head: 0 });
    assert_eq!(h.resume(&c1, Some(7)), ResumePlan::Snapshot { seq: 0, snapshot: Value::Null, events: vec![] });
    // まとめ無しで 1〜3（全部持っている）
    for n in 1..=3 {
        h.push(&c1, json!(n), None);
    }
    assert_eq!(h.resume(&c1, None), ResumePlan::Delta { events: vec![(1, json!(1)), (2, json!(2)), (3, json!(3))], head: 3 });
    assert_eq!(h.resume(&c1, Some(9)), ResumePlan::Snapshot { seq: 0, snapshot: Value::Null, events: vec![(1, json!(1)), (2, json!(2)), (3, json!(3))] });
    // 4 を足して 1 を捨てた。まとめが無いので、0 からは戻れない
    h.push(&c1, json!(4), None);
    assert_eq!(h.resume(&c1, Some(0)), ResumePlan::Lost { head: 4 });
    assert_eq!(h.resume(&c1, None), ResumePlan::Lost { head: 4 });
    assert_eq!(h.resume(&c1, Some(1)), ResumePlan::Delta { events: vec![(2, json!(2)), (3, json!(3)), (4, json!(4))], head: 4 });
    // 5 にまとめ：まだ何も受けていない端末はまとめから。古い端末もまとめから（番号は 5）
    h.push(&c1, json!(5), Some(json!({ "at": 5 })));
    assert_eq!(h.resume(&c1, None), snap(5, 5, vec![]));
    assert_eq!(h.resume(&c1, Some(0)), snap(5, 5, vec![]));
    h.push(&c1, json!(6), None);
    h.push(&c1, json!(7), None);
    assert_eq!(h.resume(&c1, Some(1)), snap(5, 5, vec![6, 7]));
    assert_eq!(h.resume(&c1, Some(5)), ResumePlan::Delta { events: vec![(6, json!(6)), (7, json!(7))], head: 7 });
    // まとめ（5）のすぐあとの 6 を捨てた：もう戻れない
    h.push(&c1, json!(8), None);
    h.push(&c1, json!(9), None);
    assert_eq!(h.resume(&c1, Some(1)), ResumePlan::Lost { head: 9 });
    assert_eq!(h.resume(&c1, Some(6)), ResumePlan::Delta { events: vec![(7, json!(7)), (8, json!(8)), (9, json!(9))], head: 9 });
}

#[test]
fn review_snapshot_is_sent_with_its_own_seq_and_the_events_after_it() {
    // 連番2にまとめ。直近は3・4だけ。最後に受けた番号が0の端末：まとめ(2)＋3・4で戻れる
    let mut w = world_with(RelayConfig { keep_events: 2, send_per_sec: None, send_gap_ms: None, ..RelayConfig::default() });
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    w.pc.emit(&conv("conv-1"), json!(1), None).unwrap();
    w.pc.emit(&conv("conv-1"), json!(2), Some(json!({ "at": 2 }))).unwrap();
    w.pc.emit(&conv("conv-1"), json!(3), None).unwrap();
    w.pc.emit(&conv("conv-1"), json!(4), None).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    let g = resume(&mut w, &mut d, &c, "conv-1", Some(0));
    assert!(snapshots_are_labelled_correctly(&g.frames), "{:?}", g.frames);
    assert!(matches!(g.frames.first(), Some(Frame::Snapshot { seq: 2, .. })), "{:?}", g.frames);
    assert_eq!(event_seqs(&g.frames), vec![3, 4]);
}

#[test]
fn review_contract_end_is_compared_on_the_wall_clock() {
    // 本番の時計：期限（UNIX ミリ秒）が1時間前の契約は、無料の扱い
    let now_unix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
    let mut sink = MockSink::default();
    sink.bind("conv-1", &[]);
    let mut pc = RemotePc::new(PcId::parse("pc-w").unwrap(), PcKeys::generate().unwrap(), RelayConfig::default(), super::clock::SystemClock::new(), sink);
    let past = MockJudge::new(Ok(RunnerVerdict { status: RunnerStatus::Active, ends_at_ms: Some(now_unix - 3_600_000) }));
    assert_eq!(pc.refresh_plan(&past), Plan::Free, "期限を過ぎた契約が利用中のまま");
    let future = MockJudge::new(Ok(RunnerVerdict { status: RunnerStatus::Active, ends_at_ms: Some(now_unix + 3_600_000) }));
    assert_eq!(pc.refresh_plan(&future), Plan::Runner);

    // 手で進める時計：戻らない時計（1,000,000）と壁時計（1,790,000,000,000）の起点が違っても、期限は壁時計で見る
    let mut w = world();
    let end = w.clock.unix_ms() + 10;
    let judge = MockJudge::new(Ok(RunnerVerdict { status: RunnerStatus::Active, ends_at_ms: Some(end) }));
    assert_eq!(w.pc.refresh_plan(&judge), Plan::Runner);
    w.clock.advance(9);
    assert_eq!(w.pc.refresh_plan(&judge), Plan::Runner);
    w.clock.advance(1);
    assert_eq!(w.pc.refresh_plan(&judge), Plan::Free, "壁時計で期限を過ぎた");
    // 戻らない時計の値（1,000,000）と同じ期限は、UNIX 時刻では 1970 年。とうに過ぎている
    judge.set(Ok(RunnerVerdict { status: RunnerStatus::Active, ends_at_ms: Some(w.clock.now_ms()) }));
    assert_eq!(w.pc.refresh_plan(&judge), Plan::Free, "UNIX 時刻で 1970 年の期限は過ぎている");
    judge.set(Ok(RunnerVerdict { status: RunnerStatus::Trial, ends_at_ms: Some(w.clock.unix_ms() + 60_000) }));
    assert_eq!(w.pc.refresh_plan(&judge), Plan::Undecided);
}

#[test]
fn review_stop_runs_once_per_job_even_after_command_ids_expire() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Stop, "conv-1", Some("job-1"), None)).0, CommandState::Done);
    // 命令の番号を覚える期間（24時間）を過ぎても、紐付けが残っている仕事への停止は実行しない
    w.clock.advance(24 * 60 * 60 * 1000 + 1);
    w.pc.owner_beat();
    let again = result_of(&send_cmd(&mut w, &mut d, &c, &cid(2), CommandKind::Stop, "conv-1", Some("job-1"), None));
    assert_eq!((again.0, again.1), (CommandState::Done, true));
    assert_eq!(w.pc.sink().execs_of(CommandKind::Stop), 1, "同じ仕事への停止が2回実行された");
    // 送る命令の番号は期限で忘れる（同じ番号でも、24時間を過ぎたら新しい命令）
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(3), CommandKind::Send, "conv-1", None, text("x"))).0, CommandState::Done);
    w.clock.advance(24 * 60 * 60 * 1000);
    w.pc.owner_beat();
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(3), CommandKind::Send, "conv-1", None, text("x"))).1, false);
    assert_eq!(w.pc.sink().execs_of(CommandKind::Send), 2);

    // 台帳：停止の結果は、紐付けが無くなったときだけ捨てる
    let mut l = Ledger::new(10);
    let done = Outcome { state: CommandState::Done, result: None };
    l.record_stop(&conv("conv-1"), &job("job-1"), 7, done.clone());
    l.prune(1_000_000, |_, _| Some(7));
    assert_eq!(l.stop_result(&conv("conv-1"), &job("job-1"), 7), Some(done.clone()));
    // 世代が違えば返さない・捨てる
    assert_eq!(l.stop_result(&conv("conv-1"), &job("job-1"), 8), None);
    l.prune(1_000_000, |_, _| Some(8));
    assert_eq!(l.stop_result(&conv("conv-1"), &job("job-1"), 7), None);
    l.record_stop(&conv("conv-1"), &job("job-1"), 7, done);
    l.prune(1_000_000, |_, _| None);
    assert_eq!(l.stop_result(&conv("conv-1"), &job("job-1"), 7), None);
}

#[test]
fn review_query_forgets_after_the_dedupe_period() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Send, "conv-1", None, text("x"))).0, CommandState::Done);
    w.clock.advance(24 * 60 * 60 * 1000 - 1);
    assert_eq!(query(&mut w, &mut d, &c, &cid(1)), CommandState::Done);
    w.clock.advance(1);
    assert_eq!(query(&mut w, &mut d, &c, &cid(1)), CommandState::None, "期限を過ぎた番号の結果を返した");
    // 台帳だけでも：捨てる前でも、期限を過ぎた番号は見せない
    let mut l = Ledger::new(100);
    let dev = Dev::new().id;
    l.record(&dev, &cid(5), Outcome { state: CommandState::Done, result: None }, 1_000);
    assert_eq!(l.status(&dev, &cid(5), 1_099).state, CommandState::Done);
    assert_eq!(l.status(&dev, &cid(5), 1_100).state, CommandState::None);
    assert!(matches!(l.seen(&dev, &cid(5), 1_100), super::commands::Seen::New));
}

#[test]
fn review_local_command_needs_a_binding() {
    let mut w = world();
    let unbound = LocalCommand { conv: conv("conv-x"), job: None, kind: CommandKind::Send, payload: text("x") };
    assert_eq!(w.pc.local_command(unbound), Err(SinkError::NotAccepted));
    let stray = LocalCommand { conv: conv("conv-1"), job: Some(job("job-9")), kind: CommandKind::Stop, payload: None };
    assert_eq!(w.pc.local_command(stray), Err(SinkError::NotAccepted));
    let no_job = LocalCommand { conv: conv("conv-1"), job: None, kind: CommandKind::Stop, payload: None };
    assert_eq!(w.pc.local_command(no_job), Err(SinkError::NotAccepted));
    assert_eq!(w.pc.sink().execs(), 0, "紐付けの無い PC の前の命令を実行した");
    let ok = LocalCommand { conv: conv("conv-1"), job: Some(job("job-1")), kind: CommandKind::Stop, payload: None };
    assert!(w.pc.local_command(ok).is_ok());
    assert_eq!(w.pc.sink().execs(), 1);
}

// ───────────── 2回目の見直し（5677958b の照合・Codex）の回帰試験 ─────────────

/// 試験用の中継の毎秒50通（scripts/remote-relay/relay.mjs の rate と同じ数え方）。超えた分は運ばない。
struct RelayRate {
    /// 中継の秒の区切りを、PC の時計からずらす（ms）
    offset: u64,
    window: i64,
    count: u32,
    per_sec: u32,
    dropped: u32,
}
impl RelayRate {
    fn new(per_sec: u32) -> Self {
        Self::shifted(per_sec, 0)
    }
    fn shifted(per_sec: u32, offset: u64) -> Self {
        Self { offset, window: -1, count: 0, per_sec, dropped: 0 }
    }
    fn pass(&mut self, now_ms: u64) -> bool {
        let sec = ((now_ms + self.offset) / 1000) as i64;
        if sec != self.window {
            self.window = sec;
            self.count = 0;
        }
        self.count += 1;
        if self.count > self.per_sec {
            self.dropped += 1;
            return false;
        }
        true
    }
}

/// 中継（毎秒50通）を通して端末へ渡す。返り値＝端末が開けた枠。
fn through_relay(w: &World, rate: &mut RelayRate, dev: &mut Dev, c: &ConnId, out: Vec<RelayOut>) -> Vec<Frame> {
    let mut got = vec![];
    for o in out {
        if let RelayOut::Data { conn, bytes } = o {
            if &conn == c && rate.pass(w.clock.now_ms()) {
                got.push(dev.open(&bytes).expect("端末が開けない（途中が捨てられた）"));
            }
        }
    }
    got
}

#[test]
fn review2_resume_burst_fits_the_relay_rate() {
    // 差分が 52 件：同じ秒に一度に渡すと、中継が 51・52 番を捨てる
    let mut w = world_with(RelayConfig::default());
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    for i in 1..=52 {
        w.pc.emit(&conv("conv-1"), json!(i), None).unwrap();
    }
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    w.clock.advance(1000);
    let mut rate = RelayRate::new(50);
    let ct = dev_seal(&mut d, &Frame::Resume { conv: conv("conv-1"), last_seq: Some(0) });
    let out = w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: ct });
    let mut got = through_relay(&w, &mut rate, &mut d, &c, out);
    // PC は直近1秒に 40 枠までしか渡さない。残りは時間を置いて flush で渡す
    assert!(got.len() <= 40, "{}", got.len());
    let mut rounds = 0;
    while got.len() < 52 && rounds < 100 {
        w.clock.advance(w.pc.next_flush_in_ms().expect("待たせている枠がある").max(1));
        let out = w.pc.flush();
        got.extend(through_relay(&w, &mut rate, &mut d, &c, out));
        rounds += 1;
    }
    assert_eq!(rate.dropped, 0, "中継が捨てた");
    assert_eq!(event_seqs(&got), (1..=52).collect::<Vec<u64>>());
    assert_eq!(w.pc.queued(&c), 0);
    assert_eq!(w.pc.next_flush_in_ms(), None);

    // 中継の秒の区切りと PC の秒の区切りがずれていても、中継の1秒に 50 を超えない（PC の直近1秒の数え方）。
    // start＝PC の秒の中で送り始める位置、shift＝中継の秒の区切りを PC の時計からずらす量
    for (start, shift) in [0u64, 1, 499, 999].into_iter().flat_map(|s| [0u64, 250, 500, 750].map(|o| (s, o))) {
        let mut w = world_with(RelayConfig::default());
        let mut d = Dev::new();
        w.pc.register_device(&d.public).unwrap();
        for i in 1..=200 {
            w.pc.emit(&conv("conv-1"), json!(i), None).unwrap();
        }
        let c = conn("c-1");
        connect(&mut w, &mut d, &c).unwrap();
        w.clock.advance(1000 + start);
        let mut rate = RelayRate::shifted(50, shift);
        let ct = dev_seal(&mut d, &Frame::Resume { conv: conv("conv-1"), last_seq: Some(0) });
        let out = w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: ct });
        let mut got = through_relay(&w, &mut rate, &mut d, &c, out);
        for _ in 0..2000 {
            if got.len() == 200 {
                break;
            }
            w.clock.advance(37);
            let out = w.pc.flush();
            got.extend(through_relay(&w, &mut rate, &mut d, &c, out));
        }
        assert_eq!((rate.dropped, got.len()), (0, 200), "起点 {start}・中継の区切りのずれ {shift}");
    }
}

#[test]
fn review2_paced_queue_keeps_order_and_closes_at_once_on_revoke() {
    let mut w = world_with(RelayConfig::default());
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    w.clock.advance(1000);
    assert!(resume(&mut w, &mut d, &c, "conv-1", Some(0)).frames.is_empty());
    let mut seqs = vec![];
    for i in 1..=60 {
        let (_, out) = w.pc.emit(&conv("conv-1"), json!(i), None).unwrap();
        seqs.extend(event_seqs(&collect(&mut d, &c, out).frames));
    }
    assert!(seqs.len() < 60 && w.pc.queued(&c) > 0);
    for _ in 0..1000 {
        let Some(ms) = w.pc.next_flush_in_ms() else { break };
        w.clock.advance(ms.max(1));
        let out = w.pc.flush();
        seqs.extend(event_seqs(&collect(&mut d, &c, out).frames));
    }
    assert_eq!(seqs, (1..=60).collect::<Vec<u64>>(), "順番が変わった・欠けた");
    // 待たせている枠があっても、取り消しはすぐ閉じる（待たせていた枠は送らない）
    for i in 61..=120 {
        w.pc.emit(&conv("conv-1"), json!(i), None).unwrap();
    }
    assert!(w.pc.queued(&c) > 0);
    let out = w.pc.revoke(1, Some(&d.id));
    assert!(out.iter().any(|o| matches!(o, RelayOut::Close { why: CloseWhy::Revoked, .. })));
    assert!(out.iter().all(|o| !matches!(o, RelayOut::Data { .. })));
    assert_eq!(w.pc.queued(&c), 0);
    w.clock.advance(5000);
    assert!(w.pc.flush().is_empty());
}

#[test]
fn review2_encode_refuses_nesting_deeper_than_the_peer_can_read() {
    fn nest(n: usize) -> Value {
        (0..n).fold(json!([]), |v, _| json!([v]))
    }
    // 外側の枠＝1段。data の配列が 126 段でちょうど 127 段
    let fits = Frame::Event { conv: conv("conv-1"), seq: 1, data: nest(125) };
    let deep = Frame::Event { conv: conv("conv-1"), seq: 1, data: nest(126) };
    let text = encode_frame(&fits).unwrap();
    assert!(parse_frame(&text).is_ok());
    assert_eq!(encode_frame(&deep), Err(ErrorCode::BadFrame));
    // PC が出来事を足すときも同じ（足さない）
    let mut w = world();
    assert_eq!(w.pc.emit(&conv("conv-1"), nest(126), None).map(|r| r.0), Err(ErrorCode::BadFrame));
    assert_eq!(w.pc.emit(&conv("conv-1"), nest(125), None).map(|r| r.0), Ok(1));
}

#[test]
fn review2_plan_lapses_at_its_end_without_refresh() {
    let mut w = world();
    let end = w.clock.unix_ms() + 10_000;
    let judge = MockJudge::new(Ok(RunnerVerdict { status: RunnerStatus::Active, ends_at_ms: Some(end) }));
    assert_eq!(w.pc.refresh_plan(&judge), Plan::Runner);
    let mut devs: Vec<Dev> = (0..5).map(|_| Dev::new()).collect();
    for d in &devs {
        w.pc.register_device(&d.public).unwrap();
    }
    for (i, d) in devs.iter_mut().enumerate() {
        connect(&mut w, d, &conn(&format!("c-{i}"))).unwrap();
    }
    // 判定を読み直さないまま、期限を過ぎた
    w.clock.advance(10_000);
    assert_eq!(w.pc.plan(), Plan::Free);
    let err = connect(&mut w, &mut devs[3], &conn("c-3-new")).unwrap_err();
    assert!(err.contains("Choose"), "{err}");
    connect(&mut w, &mut devs[0], &conn("c-0-new")).unwrap();
    assert!(w.pc.has_conn(&conn("c-4")), "いまの接続は残る");
    assert!(devs.iter().all(|d| w.pc.is_registered(&d.id)), "登録は残る");
    assert_eq!(w.pc.register_device(&Dev::new().public), Err(RegisterError::Limit));
}

#[test]
fn review2_stop_result_does_not_survive_unbind_and_rebind() {
    let mut w = world();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    assert_eq!(result_of(&send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Stop, "conv-1", Some("job-1"), None)).0, CommandState::Done);
    // 命令も照会も来ないうちに、仕事を外して付け直した（同じ番号の別の仕事）
    w.pc.sink_mut().unbind("conv-1", "job-1");
    w.pc.sink_mut().bind("conv-1", &["job-1"]);
    let r = result_of(&send_cmd(&mut w, &mut d, &c, &cid(2), CommandKind::Stop, "conv-1", Some("job-1"), None));
    assert!(!r.1, "付け直した仕事に、前の停止の結果を返した");
    assert_eq!(w.pc.sink().execs_of(CommandKind::Stop), 2);
}

#[test]
fn review2_devices_that_cannot_read_history_lost_do_not_agree() {
    // 5677958b より前の端末（history_lost とまとめのあとの続きを知らない）
    let old = Hello { version: 1, min_version: 1, caps: vec!["events.v1".into(), "resume.v1".into(), "snapshot.v1".into(), "command.v1".into(), "query.v1".into()] };
    assert_eq!(negotiate(&Hello::ours(), &old).mode, Mode::None);
    assert_eq!(negotiate(&old, &Hello::ours()).mode, Mode::None);
    assert_eq!(negotiate(&Hello::ours(), &Hello::ours()).mode, Mode::Control);
}

// ───────────── 3回目の見直し（78d9edef の照合・Codex）と、525fcc58 の毒味で足した試験 ─────────────

/// 送り出しの枠（直近1秒 40）を使い切った接続を作る。返り値＝待たせている枠の数。
fn fill_send_window(w: &mut World, d: &mut Dev, c: &ConnId) -> usize {
    connect(w, d, c).unwrap();
    w.clock.advance(1000);
    resume(w, d, c, "conv-1", Some(0));
    for i in 1..=60 {
        w.pc.emit(&conv("conv-1"), json!(i), None).unwrap();
    }
    w.pc.queued(c)
}

#[test]
fn review3_revoking_a_device_waiting_for_choose_devices_closes_at_once() {
    // 4 台目が、使う台を選ぶ（choose_devices）の返事を待たされているうちに、取り消された
    let mut w = world_with(RelayConfig::default());
    let end = w.clock.unix_ms() + 10_000;
    w.pc.refresh_plan(&MockJudge::new(Ok(RunnerVerdict { status: RunnerStatus::Active, ends_at_ms: Some(end) })));
    let mut devs: Vec<Dev> = (0..4).map(|_| Dev::new()).collect();
    for d in &devs {
        w.pc.register_device(&d.public).unwrap();
    }
    for (i, d) in devs.iter_mut().enumerate().take(3) {
        connect(&mut w, d, &conn(&format!("c-{i}"))).unwrap();
    }
    w.clock.advance(10_000);
    assert_eq!(w.pc.plan(), Plan::Free);
    let c = conn("c-3");
    let d = &mut devs[3];
    assert!(w.pc.on_relay(RelayIn::Open { conn: c.clone(), device: d.id.clone() }).is_empty());
    let msg1 = d.start(&c, &w.pc_id, &w.pc_pub);
    let msg2 = match w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: msg1 }).first() {
        Some(RelayOut::Data { bytes, .. }) => bytes.clone(),
        other => panic!("握手の返事なし {other:?}"),
    };
    d.finish(&msg2).unwrap();
    // hello の前の枠への返事（hello_required）で、送り出しの枠を使い切る
    for _ in 0..45 {
        let ct = dev_seal(d, &Frame::Query { command_id: cid(1) });
        w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: ct });
    }
    let ct = dev_seal(d, &Frame::Hello(Hello::ours()));
    assert!(w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: ct }).is_empty(), "枠を使い切っているのに送った");
    assert!(w.pc.queued(&c) > 0);
    let id = d.id.clone();
    let out = w.pc.revoke(1, Some(&id));
    assert!(out.iter().any(|o| matches!(o, RelayOut::Close { conn, why: CloseWhy::Revoked } if conn == &c)), "その場で閉じない {out:?}");
    assert_eq!(w.pc.queued(&c), 0);
    w.clock.advance(5000);
    let later = w.pc.flush();
    assert!(
        later.iter().all(|o| !matches!(o, RelayOut::Data { conn, .. } | RelayOut::Close { conn, .. } if conn == &c)),
        "取り消した端末へ、あとから枠を渡した {later:?}"
    );
}

#[test]
fn review3_paced_queue_is_dropped_when_the_line_closes_or_reopens() {
    // 中継の側で閉じた：待たせていた枠は捨てる（あとで閉じた線へ渡さない）
    let mut w = world_with(RelayConfig::default());
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    assert!(fill_send_window(&mut w, &mut d, &c) > 0);
    w.pc.on_relay(RelayIn::Close { conn: c.clone() });
    assert_eq!(w.pc.queued(&c), 0);
    assert_eq!(w.pc.next_flush_in_ms(), None);
    w.clock.advance(2000);
    assert!(w.pc.flush().is_empty());

    // 同じ番号で開き直した：前の線の鍵で暗号化して待たせていた枠は、新しい線へ渡さない
    let mut w = world_with(RelayConfig::default());
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    assert!(fill_send_window(&mut w, &mut d, &c) > 0);
    connect(&mut w, &mut d, &c).unwrap();
    assert_eq!(w.pc.queued(&c), 0);
    w.clock.advance(2000);
    let g = collect(&mut d, &c, w.pc.flush());
    assert!(!g.dev_failed && g.frames.is_empty(), "前の線の枠を、新しい線へ渡した");
}

#[test]
fn review3_a_new_verdict_without_an_end_replaces_the_old_end() {
    let mut w = world();
    let end = w.clock.unix_ms() + 10_000;
    w.pc.refresh_plan(&MockJudge::new(Ok(RunnerVerdict { status: RunnerStatus::Active, ends_at_ms: Some(end) })));
    // 読み直した判定には期限が無い（前の期限を持ち越さない）
    let plan = w.pc.refresh_plan(&MockJudge::new(Ok(RunnerVerdict { status: RunnerStatus::Active, ends_at_ms: None })));
    assert_eq!(plan, Plan::Runner);
    w.clock.advance(20_000);
    assert_eq!(w.pc.plan(), Plan::Runner, "前の判定の期限が残った");
}

#[test]
fn review3_encode_refuses_history_lost_without_conv() {
    let f = Frame::Error { code: ErrorCode::HistoryLost, command_id: None, conv: None };
    assert_eq!(encode_frame(&f), Err(ErrorCode::BadFrame));
    let f = Frame::Error { code: ErrorCode::HistoryLost, command_id: None, conv: Some(conv("conv-1")) };
    assert!(encode_frame(&f).is_ok());
}

// ───────────── 網の揺れ（40 枠と 50 通の差）の模擬 ─────────────

/// 揺れの模擬に使う、種を固定した乱数（xorshift64）。毎回同じ揺れ方になる
struct Rng(u64);
impl Rng {
    fn upto(&mut self, n: u64) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x % (n + 1)
    }
}

/// 差分の復元で n 件を返すとき、PC が中継へ渡した時刻（PC の時計）。`flush` は `next_flush_in_ms` のとおりに呼ぶ。
/// 端末が全部を順に開けることも確かめる。
fn send_times_of_resume(start: u64, n: u64) -> Vec<u64> {
    let mut w = world_with(RelayConfig::default());
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    for i in 1..=n {
        w.pc.emit(&conv("conv-1"), json!(i), None).unwrap();
    }
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    w.clock.advance(1000 + start);
    let ct = dev_seal(&mut d, &Frame::Resume { conv: conv("conv-1"), last_seq: Some(0) });
    let mut out = w.pc.on_relay(RelayIn::Data { conn: c.clone(), bytes: ct });
    let (mut times, mut got) = (vec![], vec![]);
    for _ in 0..10_000 {
        for o in out {
            if let RelayOut::Data { conn, bytes } = o {
                if conn == c {
                    times.push(w.clock.now_ms());
                    got.push(d.open(&bytes).expect("端末が開けない"));
                }
            }
        }
        if got.len() as u64 == n {
            break;
        }
        w.clock.advance(w.pc.next_flush_in_ms().expect("待たせている枠がある").max(1));
        out = w.pc.flush();
    }
    assert_eq!(event_seqs(&got), (1..=n).collect::<Vec<u64>>());
    times
}

/// 中継に着いた時刻（マイクロ秒）。線の上の順は保たれる（先の枠が遅れれば、後の枠はその後に着く）
fn arrivals(sends_us: &[u64], delay_us: impl Fn(usize) -> u64) -> Vec<u64> {
    let mut last = 0;
    sends_us.iter().enumerate().map(|(i, s)| {
        last = last.max(s + delay_us(i));
        last
    }).collect()
}

/// 中継（毎秒 50 通・秒の区切りを shift_us ずらす）が捨てる通数。時刻はマイクロ秒
fn relay_drops(arr_us: &[u64], shift_us: u64) -> u32 {
    let mut count: std::collections::BTreeMap<u64, u32> = Default::default();
    for a in arr_us {
        *count.entry((a + shift_us) / 1_000_000).or_default() += 1;
    }
    count.values().map(|n| n.saturating_sub(50)).sum()
}

#[test]
fn review3_network_jitter_does_not_make_the_relay_drop_frames() {
    let mut rng = Rng(0x5eed_2026_1223);
    let mut worst = (0u32, String::new());
    for start in [0u64, 1, 499, 999] {
        let sends_ms = send_times_of_resume(start, 200);
        // PC の時計はミリ秒の切り捨て：本当の送った時刻は、読んだ値より 1ms 未満あと（先頭だけ 0.9ms あと・全部をばらばらに）
        let lead: Vec<u64> = (0..sends_ms.len()).map(|i| if i == 0 { 900 } else { 0 }).collect();
        let spread: Vec<u64> = (0..sends_ms.len()).map(|_| rng.upto(999)).collect();
        for (fname, frac) in [("先頭だけ 0.9ms", &lead), ("1ms 未満ばらばら", &spread)] {
            let sends: Vec<u64> = sends_ms.iter().zip(frac).map(|(m, f)| m * 1000 + f).collect();
            let shifts = (0..1000u64).step_by(50).flat_map(|x| [x * 1000, x * 1000 + 500, (x * 1000 + 999_500) % 1_000_000]);
            for shift in shifts {
                let mut note = |n: u32, what: String| {
                    if n > worst.0 {
                        worst = (n, format!("起点 {start}・{fname}・区切りのずれ {shift}us・{what}"));
                    }
                };
                // 前のまとまりだけ遅れて（混雑が晴れて）、あとの枠と続けて着く
                for lag in [0u64, 50, 100, 250] {
                    for k in (0..sends.len()).step_by(5) {
                        note(relay_drops(&arrivals(&sends, |i| if i < k { lag * 1000 } else { 0 }), shift), format!("{k} 枠目までが {lag}ms 遅れた"));
                    }
                }
                // まとまりの遅れと、1 枠ごとの 0〜20ms の揺れを同時に（遅れの差は合わせて 250ms まで）
                for lag in [0u64, 50, 100, 230] {
                    for k in (0..sends.len()).step_by(10) {
                        let jitter: Vec<u64> = (0..sends.len()).map(|_| rng.upto(20_000)).collect();
                        note(
                            relay_drops(&arrivals(&sends, |i| (if i < k { lag * 1000 } else { 0 }) + jitter[i]), shift),
                            format!("{k} 枠目までが {lag}ms 遅れ、1 枠ごとに 0〜20ms 揺れた"),
                        );
                    }
                }
            }
        }
    }
    assert_eq!(worst.0, 0, "中継が {} 通捨てた（{}）", worst.0, worst.1);
}

/// 別の接続の枠を、つなぐ道具が預かったもの（試験が取り出して、その接続の端末へ渡す）
fn take_held(w: &mut World) -> Vec<RelayOut> {
    std::mem::take(&mut w.held)
}

#[test]
fn review4_the_one_second_cap_holds_without_the_gap() {
    // 間隔を外しても、直近1秒に 40 枠の上限は別に効く
    let mut w = world_with(RelayConfig { send_gap_ms: None, ..RelayConfig::default() });
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    w.clock.advance(1000);
    assert!(resume(&mut w, &mut d, &c, "conv-1", Some(0)).frames.is_empty());
    let mut seqs = vec![];
    for i in 1..=60 {
        let (_, out) = w.pc.emit(&conv("conv-1"), json!(i), None).unwrap();
        seqs.extend(event_seqs(&collect(&mut d, &c, out).frames));
    }
    assert_eq!(seqs.len(), 40, "直近1秒に 40 枠を超えて渡した");
    assert_eq!(w.pc.queued(&c), 20);
    assert_eq!(w.pc.next_flush_in_ms(), Some(1000));
    w.clock.advance(999);
    assert!(w.pc.flush().is_empty(), "1 秒たつ前に渡した");
    w.clock.advance(1);
    seqs.extend(event_seqs(&collect(&mut d, &c, w.pc.flush()).frames));
    assert_eq!(seqs, (1..=60).collect::<Vec<u64>>());
}

#[test]
fn review4_connecting_one_line_does_not_eat_frames_of_another() {
    // A の線は待ち行列を持ったまま。その途中で B をつなぐ（B の hello の返事は間隔で待たされる）
    let mut w = world_with(RelayConfig::default());
    let (mut a, mut b) = (Dev::new(), Dev::new());
    w.pc.register_device(&a.public).unwrap();
    w.pc.register_device(&b.public).unwrap();
    let (ca, cb) = (conn("c-a"), conn("c-b"));
    connect(&mut w, &mut a, &ca).unwrap();
    w.clock.advance(1000);
    resume(&mut w, &mut a, &ca, "conv-1", Some(0));
    let mut seqs = vec![];
    let mut failed = false;
    for i in 1..=60 {
        let (_, out) = w.pc.emit(&conv("conv-1"), json!(i), None).unwrap();
        let g = collect(&mut a, &ca, out);
        failed |= g.dev_failed;
        seqs.extend(event_seqs(&g.frames));
    }
    assert!(w.pc.queued(&ca) > 0);
    w.clock.advance(10);
    connect(&mut w, &mut b, &cb).unwrap();
    let mut out = take_held(&mut w);
    for _ in 0..1000 {
        let g = collect(&mut a, &ca, out);
        failed |= g.dev_failed;
        seqs.extend(event_seqs(&g.frames));
        let Some(ms) = w.pc.next_flush_in_ms() else { break };
        w.clock.advance(ms.max(1));
        out = w.pc.flush();
    }
    assert!(!failed, "A の端末が開けない枠があった（途中の枠が捨てられた）");
    assert_eq!(seqs, (1..=60).collect::<Vec<u64>>());
}

// ───────────── 段2：本物の受け口につなぐ前の守り ─────────────

/// 段2の守りを入れたままの世界（命令は、接続が見ている会話にだけ通す）。速さの上限は外す。
fn world2() -> World {
    world_raw(RelayConfig { send_per_sec: None, send_gap_ms: None, ..RelayConfig::default() })
}

fn error_code(g: &Got) -> Option<ErrorCode> {
    g.frames.iter().find_map(|f| if let Frame::Error { code, .. } = f { Some(*code) } else { None })
}

#[test]
fn stage2_view_only_devices_are_read_only_even_with_control_caps() {
    use super::pc::DeviceAccess;
    let mut w = world2();
    let (mut v, mut c) = (Dev::new(), Dev::new());
    w.pc.register_device_as(&v.public, DeviceAccess::View).unwrap();
    w.pc.register_device_as(&c.public, DeviceAccess::Control).unwrap();
    let (cv, cc) = (conn("c-v"), conn("c-c"));
    connect(&mut w, &mut v, &cv).unwrap();
    connect(&mut w, &mut c, &cc).unwrap();
    resume(&mut w, &mut v, &cv, "conv-1", None);
    resume(&mut w, &mut c, &cc, "conv-1", None);
    for (i, kind) in [CommandKind::Send, CommandKind::Stop, CommandKind::Approve, CommandKind::Deny].into_iter().enumerate() {
        let g = send_cmd(&mut w, &mut v, &cv, &cid(10 + i as u64), kind, "conv-1", Some("job-1"), text("見るだけ"));
        assert_eq!(error_code(&g), Some(ErrorCode::ReadOnly), "{kind:?}");
    }
    let q = dev_seal(&mut v, &Frame::Query { command_id: cid(10) });
    assert_eq!(error_code(&deliver(&mut w, &mut v, &cv, q)), Some(ErrorCode::ReadOnly));
    assert_eq!(w.pc.sink().execs(), 0);
    // 見るだけの端末も、出来事は受ける
    let (_, out) = w.pc.emit(&conv("conv-1"), json!({"n":1}), None).unwrap();
    assert_eq!(event_seqs(&collect(&mut v, &cv, out.clone()).frames), vec![1]);
    assert_eq!(event_seqs(&collect(&mut c, &cc, out).frames), vec![1]);
    // 操作を許した端末は通る
    let g = send_cmd(&mut w, &mut c, &cc, &cid(20), CommandKind::Send, "conv-1", None, text("依頼"));
    assert_eq!(result_of(&g).0, CommandState::Done);
    assert_eq!(w.pc.sink().execs(), 1);
    // 登録し直すと範囲だけ置き換わる（新しい接続から効く）
    w.pc.register_device_as(&c.public, DeviceAccess::View).unwrap();
    let mut c2 = Dev { private: c.private.clone(), public: c.public.clone(), id: c.id.clone(), link: Link::None };
    let cc2 = conn("c-c2");
    connect(&mut w, &mut c2, &cc2).unwrap();
    resume(&mut w, &mut c2, &cc2, "conv-1", None);
    let g = send_cmd(&mut w, &mut c2, &cc2, &cid(21), CommandKind::Send, "conv-1", None, text("依頼"));
    assert_eq!(error_code(&g), Some(ErrorCode::ReadOnly));
    assert_eq!(w.pc.sink().execs(), 1);
}

#[test]
fn stage2_commands_only_reach_the_conversation_the_line_watches() {
    let mut w = world2();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    // まだどの会話も見ていない：紐付けがあっても実行しない（覚えないので、あとで同じ番号を送り直せる）
    let g = send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Stop, "conv-1", Some("job-1"), None);
    assert_eq!(result_of(&g), (CommandState::Rejected, false, None));
    assert_eq!(w.pc.sink().execs(), 0);
    resume(&mut w, &mut d, &c, "conv-1", None);
    let g = send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Stop, "conv-1", Some("job-1"), None);
    assert_eq!(result_of(&g).0, CommandState::Done);
    // 紐付けのある別の会話でも、この接続が見ていなければ実行しない
    for (i, kind) in [CommandKind::Send, CommandKind::Stop, CommandKind::Approve, CommandKind::Deny].into_iter().enumerate() {
        let g = send_cmd(&mut w, &mut d, &c, &cid(30 + i as u64), kind, "conv-2", Some("job-9"), text("別の会話"));
        assert_eq!(result_of(&g).0, CommandState::Rejected, "{kind:?}");
    }
    assert_eq!(w.pc.sink().execs(), 1);
    // 別の接続（同じ端末）が見ている会話も、この接続からは通らない
    let mut d2 = Dev { private: d.private.clone(), public: d.public.clone(), id: d.id.clone(), link: Link::None };
    let c2 = conn("c-2");
    connect(&mut w, &mut d2, &c2).unwrap();
    resume(&mut w, &mut d2, &c2, "conv-2", None);
    let g = send_cmd(&mut w, &mut d, &c, &cid(40), CommandKind::Stop, "conv-2", Some("job-9"), None);
    assert_eq!(result_of(&g).0, CommandState::Rejected);
    let g = send_cmd(&mut w, &mut d2, &c2, &cid(41), CommandKind::Stop, "conv-2", Some("job-9"), None);
    assert_eq!(result_of(&g).0, CommandState::Done);
    assert_eq!(w.pc.sink().execs(), 2);
}

#[test]
fn stage2_view_only_shares_refuse_commands_as_read_only() {
    let mut w = world2();
    w.pc.sink_mut().view_only.push(conv("conv-1"));
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    resume(&mut w, &mut d, &c, "conv-1", None);
    resume(&mut w, &mut d, &c, "conv-2", None);
    let g = send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Stop, "conv-1", Some("job-1"), None);
    assert_eq!(error_code(&g), Some(ErrorCode::ReadOnly));
    let g = send_cmd(&mut w, &mut d, &c, &cid(2), CommandKind::Stop, "conv-2", Some("job-9"), None);
    assert_eq!(result_of(&g).0, CommandState::Done);
    assert_eq!(w.pc.sink().execs(), 1);
}

#[test]
fn stage2_line_lost_forgets_every_connection_but_keeps_history() {
    let mut w = world_raw(RelayConfig::default());
    let (mut a, mut b) = (Dev::new(), Dev::new());
    w.pc.register_device(&a.public).unwrap();
    w.pc.register_device(&b.public).unwrap();
    let (ca, cb) = (conn("c-a"), conn("c-b"));
    connect(&mut w, &mut a, &ca).unwrap();
    w.clock.advance(100);
    connect(&mut w, &mut b, &cb).unwrap();
    w.clock.advance(100);
    let _ = take_held(&mut w);
    resume(&mut w, &mut a, &ca, "conv-1", None);
    for i in 1..=10 {
        let _ = w.pc.emit(&conv("conv-1"), json!(i), None).unwrap();
    }
    assert!(w.pc.queued(&ca) > 0);
    w.pc.relay_line_lost();
    assert_eq!(w.pc.open_conns(), 0);
    assert_eq!(w.pc.queued(&ca), 0);
    assert_eq!(w.pc.next_flush_in_ms(), None);
    // 線が無い間の出来事も記録に足す（送る先は無い）
    let (seq, out) = w.pc.emit(&conv("conv-1"), json!(11), None).unwrap();
    assert_eq!(seq, 11);
    assert!(out.is_empty());
    // つなぎ直して続きを頼むと、欠けも重なりもなく戻る
    let mut a2 = Dev { private: a.private.clone(), public: a.public.clone(), id: a.id.clone(), link: Link::None };
    let ca2 = conn("c-a");
    connect(&mut w, &mut a2, &ca2).unwrap();
    let mut seqs = event_seqs(&resume(&mut w, &mut a2, &ca2, "conv-1", Some(3)).frames);
    for _ in 0..100 {
        let Some(ms) = w.pc.next_flush_in_ms() else { break };
        w.clock.advance(ms.max(1));
        let out = w.pc.flush();
        seqs.extend(event_seqs(&collect(&mut a2, &ca2, out).frames));
    }
    assert_eq!(seqs, (4..=11).collect::<Vec<u64>>());
}

#[test]
fn stage2_reported_judge_only_passes_material_through() {
    use super::entitlement::{ReportedJudge, RunnerJudge};
    let j = ReportedJudge::default();
    let pol = PlanPolicy::default();
    let now = 1_790_000_000_000;
    assert_eq!(classify(j.judge(), now, &pol), Plan::Free);
    j.report(Some(RunnerVerdict { status: RunnerStatus::Active, ends_at_ms: None }));
    assert_eq!(classify(j.judge(), now, &pol), Plan::Runner);
    // trial・comp は未決のまま（ここでは決めない）
    for s in [RunnerStatus::Trial, RunnerStatus::Comp] {
        j.report(Some(RunnerVerdict { status: s, ends_at_ms: None }));
        assert_eq!(classify(j.judge(), now, &pol), Plan::Undecided);
    }
    j.report(Some(RunnerVerdict { status: RunnerStatus::Active, ends_at_ms: Some(now - 1) }));
    assert_eq!(classify(j.judge(), now, &pol), Plan::Free);
    j.report(None);
    assert_eq!(classify(j.judge(), now, &pol), Plan::Free);
}

// ───────────── 段2（r38）：窓の返事を待たない・会話へ入れる直前の確かめ・終わった共有の送り待ち ─────────────

/// 窓の代わりに札だけを覚える世界（MockSink の defer）
fn world2_deferred() -> World {
    let mut w = world2();
    w.pc.sink_mut().defer = true;
    w
}

fn last_ticket(w: &World) -> String {
    w.pc.sink().deferred.last().expect("窓へ渡していない").0.clone()
}

/// 窓が会話へ入れる流れ：確かめ（claim）が通ったときだけ入れて、返事をする
fn window_acts(w: &mut World, ticket: &str) -> (bool, Vec<RelayOut>) {
    let ok = w.pc.claim(ticket);
    if ok {
        let cmd = w.pc.sink().deferred.iter().find(|(t, _)| t == ticket).unwrap().1.clone();
        w.pc.sink_mut().ran(&cmd);
    }
    let out = w.pc.window_reply(ticket, ok);
    (ok, out)
}

#[test]
fn r38_window_replies_do_not_hold_the_pc_and_results_come_later() {
    let mut w = world2_deferred();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    resume(&mut w, &mut d, &c, "conv-1", None);
    // 命令は窓へ渡すだけで、返事はまだ来ない
    let g = send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Stop, "conv-1", Some("job-1"), None);
    assert!(g.frames.is_empty());
    assert_eq!(w.pc.pending_commands(), 1);
    // 窓の返事を待つあいだも、PC 役は出来事・照会を受ける
    let (_, out) = w.pc.emit(&conv("conv-1"), json!({"n":1}), None).unwrap();
    assert_eq!(event_seqs(&collect(&mut d, &c, out).frames), vec![1]);
    assert_eq!(query(&mut w, &mut d, &c, &cid(1)), CommandState::Unknown);
    // 同じ仕事への別の番号の停止は、窓へ2回渡さない（途中の結果を返す）
    let g = send_cmd(&mut w, &mut d, &c, &cid(2), CommandKind::Stop, "conv-1", Some("job-1"), None);
    assert_eq!(result_of(&g), (CommandState::Unknown, true, None));
    assert_eq!(w.pc.sink().deferred.len(), 1);
    // 窓が確かめて入れた：結果が届く
    let t = last_ticket(&w);
    let (ok, out) = window_acts(&mut w, &t);
    assert!(ok);
    let g = collect(&mut d, &c, out);
    assert_eq!(result_of(&g).0, CommandState::Done);
    assert_eq!(w.pc.sink().execs(), 1);
    assert_eq!(w.pc.pending_commands(), 0);
    // 同じ札は2回は通らない
    assert!(!w.pc.claim(&t));
    // 停止はそのあとも1回だけ
    let g = send_cmd(&mut w, &mut d, &c, &cid(3), CommandKind::Stop, "conv-1", Some("job-1"), None);
    assert_eq!(result_of(&g), (CommandState::Done, true, Some(json!({"ok":true}))));
}

#[test]
fn r38_stop_does_not_enter_the_conversation_after_the_device_is_gone() {
    // 端末が切れた・取り消された・共有が終わった・仕事が替わった・本人の部屋との線が切れた・期限を過ぎた・
    // 同じ接続の番号に別の端末が入った：どれも、窓が会話へ入れる直前の確かめで止まり、停止は会話に入らない
    type Cut = fn(&mut World, &ConnId, &Dev);
    let cases: [(&str, Cut); 8] = [
        ("端末が切れた", |w, c, _| {
            let _ = w.pc.on_relay(RelayIn::Close { conn: c.clone() });
        }),
        ("端末を取り消した", |w, _, d| {
            let _ = w.pc.revoke(w.pc.generation() + 1, Some(&d.id));
        }),
        ("中継との線が切れた", |w, _, _| w.pc.relay_line_lost()),
        ("共有が終わった", |w, _, _| w.pc.sink_mut().end_share("conv-1")),
        ("仕事が外れて付け直された", |w, _, _| {
            w.pc.sink_mut().unbind("conv-1", "job-1");
            w.pc.sink_mut().bind("conv-1", &["job-1"]);
        }),
        ("期限を過ぎた", |w, _, _| w.clock.advance(8_000)),
        // 中継が接続の番号を使い回しても、命令を出した端末とは別の端末なので通さない（購読はいまの世代のまま）
        ("同じ接続の番号に別の端末が入った", |w, c, _| {
            let _ = w.pc.on_relay(RelayIn::Close { conn: c.clone() });
            let mut d2 = Dev::new();
            w.pc.register_device(&d2.public).unwrap();
            connect(w, &mut d2, c).unwrap();
            resume(w, &mut d2, c, "conv-1", None);
        }),
        // 同じ端末が同じ接続の番号で開き直しても、命令を出した接続ではないので通さない（r45）
        ("同じ端末が同じ接続の番号で開き直した", |w, c, d| {
            let _ = w.pc.on_relay(RelayIn::Close { conn: c.clone() });
            let mut again = Dev { private: d.private.clone(), public: d.public.clone(), id: d.id.clone(), link: Link::None };
            connect(w, &mut again, c).unwrap();
            resume(w, &mut again, c, "conv-1", None);
        }),
    ];
    for (name, cut) in cases {
        let mut w = world2_deferred();
        let mut d = Dev::new();
        w.pc.register_device(&d.public).unwrap();
        let c = conn("c-1");
        connect(&mut w, &mut d, &c).unwrap();
        resume(&mut w, &mut d, &c, "conv-1", None);
        let g = send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Stop, "conv-1", Some("job-1"), None);
        assert!(g.frames.is_empty(), "{name}");
        let t = last_ticket(&w);
        // 窓の処理が遅れているあいだに切れる
        cut(&mut w, &c, &d);
        let (ok, _) = window_acts(&mut w, &t);
        assert!(!ok, "{name}：確かめが通ってしまった");
        assert_eq!(w.pc.sink().execs(), 0, "{name}：停止が会話に入った");
    }
    // 本人の部屋との線が切れた（20 秒）ときも通さない
    let mut w = world2_deferred();
    w.pc.cfg_window_wait_for_test(60_000);
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    resume(&mut w, &mut d, &c, "conv-1", None);
    send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Stop, "conv-1", Some("job-1"), None);
    let t = last_ticket(&w);
    w.clock.advance(20_000);
    assert!(!window_acts(&mut w, &t).0);
    assert_eq!(w.pc.sink().execs(), 0);
}

#[test]
fn r38_expired_commands_end_rejected_or_unknown() {
    let mut w = world2_deferred();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    resume(&mut w, &mut d, &c, "conv-1", None);
    // 窓が確かめないまま期限：入れていない（送り直せる）
    send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Send, "conv-1", Some("job-1"), text("続き"));
    assert_eq!(w.pc.next_deadline_in_ms(), Some(8_000));
    w.clock.advance(8_000);
    let g = collect(&mut d, &c, w.pc.expire());
    assert_eq!(result_of(&g).0, CommandState::Rejected);
    assert_eq!(query(&mut w, &mut d, &c, &cid(1)), CommandState::None);
    // 確かめたあとに返事が無いまま期限：入ったか分からない（送り直しても窓へは渡さない）
    send_cmd(&mut w, &mut d, &c, &cid(2), CommandKind::Send, "conv-1", Some("job-1"), text("続き"));
    let t = last_ticket(&w);
    assert!(w.pc.claim(&t));
    // 同じ札は、返事の前でも2回は通らない
    assert!(!w.pc.claim(&t), "同じ札が2回通った");
    w.clock.advance(8_000);
    let g = collect(&mut d, &c, w.pc.expire());
    assert_eq!(result_of(&g).0, CommandState::Unknown);
    let before = w.pc.sink().deferred.len();
    let g = send_cmd(&mut w, &mut d, &c, &cid(2), CommandKind::Send, "conv-1", Some("job-1"), text("続き"));
    assert_eq!(result_of(&g), (CommandState::Unknown, true, None));
    assert_eq!(w.pc.sink().deferred.len(), before);
    // 確かめを通していない札の「入れた」は、分からない扱い
    send_cmd(&mut w, &mut d, &c, &cid(3), CommandKind::Send, "conv-1", Some("job-1"), text("続き"));
    let t = last_ticket(&w);
    let g = collect(&mut d, &c, w.pc.window_reply(&t, true));
    assert_eq!(result_of(&g).0, CommandState::Unknown);
    // 待つ数の上限（8）を超えた命令は、受け付ける前に断る
    for i in 0..8 {
        send_cmd(&mut w, &mut d, &c, &cid(100 + i), CommandKind::Send, "conv-1", Some("job-1"), text("続き"));
    }
    assert_eq!(w.pc.pending_commands(), 8);
    let g = send_cmd(&mut w, &mut d, &c, &cid(200), CommandKind::Send, "conv-1", Some("job-1"), text("続き"));
    assert_eq!(result_of(&g).0, CommandState::Rejected);
}

#[test]
fn r38_an_ended_share_drops_its_queued_events_and_subscriptions() {
    // 速さの上限を入れたまま（送り待ちができる）
    let mut w = world_raw(RelayConfig::default());
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    w.clock.advance(100);
    let _ = take_held(&mut w);
    let mut got = resume(&mut w, &mut d, &c, "conv-1", None).frames;
    for i in 1..=10 {
        let (_, out) = w.pc.emit(&conv("conv-1"), json!(i), None).unwrap();
        got.extend(collect(&mut d, &c, out).frames);
    }
    assert!(w.pc.queued(&c) > 0, "送り待ちができていない");
    // 共有が終わる（同じ番号で付け直しても、前の共有の購読と送り待ちは届かない）
    w.pc.sink_mut().end_share("conv-1");
    w.pc.sink_mut().bind("conv-1", &["job-1"]);
    let mut after = Vec::new();
    for _ in 0..100 {
        let Some(ms) = w.pc.next_flush_in_ms() else { break };
        w.clock.advance(ms.max(1));
        let g = collect(&mut d, &c, w.pc.flush());
        assert!(!g.dev_failed, "端末が枠を開けない（暗号の番号が飛んだ）");
        after.extend(g.frames);
    }
    assert!(event_seqs(&after).is_empty(), "終わった共有の出来事が届いた: {:?}", event_seqs(&after));
    assert_eq!(w.pc.queued(&c), 0);
    let (_, out) = w.pc.emit(&conv("conv-1"), json!(11), None).unwrap();
    assert!(collect(&mut d, &c, out).frames.is_empty(), "前の購読のまま届いた");
    // 新しい共有を選び直すと、続きが届き、端末は枠を開ける（捨てた枠は暗号化していない）
    w.clock.advance(2_000);
    let mut again = resume(&mut w, &mut d, &c, "conv-1", Some(11)).frames;
    let (_, out) = w.pc.emit(&conv("conv-1"), json!(12), None).unwrap();
    let g = collect(&mut d, &c, out);
    assert!(!g.dev_failed);
    again.extend(g.frames);
    for _ in 0..100 {
        let Some(ms) = w.pc.next_flush_in_ms() else { break };
        w.clock.advance(ms.max(1));
        again.extend(collect(&mut d, &c, w.pc.flush()).frames);
    }
    assert_eq!(event_seqs(&again), vec![12]);
    // 命令も、前の購読では通らない（選び直した購読で通る）
    w.pc.sink_mut().end_share("conv-1");
    w.pc.sink_mut().bind("conv-1", &["job-1"]);
    w.clock.advance(2_000);
    let g = send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Stop, "conv-1", Some("job-1"), None);
    let mut frames = g.frames;
    for _ in 0..100 {
        if !frames.is_empty() {
            break;
        }
        let Some(ms) = w.pc.next_flush_in_ms() else { break };
        w.clock.advance(ms.max(1));
        frames.extend(collect(&mut d, &c, w.pc.flush()).frames);
    }
    assert!(matches!(frames.first(), Some(Frame::Result { state: CommandState::Rejected, .. })), "{frames:?}");
    assert_eq!(w.pc.sink().execs(), 0);
}

/// 1つのブラウザーで RUNner を2つのタブに開くと、同じ端末の接続が2本になる。窓は、購読と操作を同じ接続の物として受ける
#[test]
fn an_operation_names_the_same_line_as_the_subscription_of_its_screen() {
    let mut w = world2_deferred();
    w.pc.sink_mut().bind("conv-1", &["desk_v1"]);
    let mut a = Dev::new();
    w.pc.register_device(&a.public).unwrap();
    let mut b = Dev { private: a.private.clone(), public: a.public.clone(), id: a.id.clone(), link: Link::None };
    for (n, d) in [&mut a, &mut b].into_iter().enumerate() {
        let c = conn(&format!("c-{n}"));
        connect(&mut w, d, &c).unwrap();
        resume(&mut w, d, &c, "conv-1", None);
        let watch = d.seal_raw(br#"{"t":"desk","conv":"conv-1","msg":{"t":"watch","on":[]}}"#);
        assert!(deliver(&mut w, d, &c, watch).frames.is_empty());
        send_cmd(&mut w, d, &c, &cid(n as u64), CommandKind::Send, "conv-1", Some("desk_v1"), Some(json!({"text":"","desk":{"op":"chat.send","args":{}}})));
    }
    let sink = w.pc.sink();
    let watched: Vec<_> = sink.desks.borrow().iter().map(|m| (conn(m["conn"].as_str().unwrap()), m["opened"].as_u64().unwrap())).collect();
    let sent: Vec<_> = sink.deferred.iter().map(|(_, cmd)| cmd.line().unwrap().clone()).collect();
    assert_eq!(watched.len(), 2);
    assert_ne!(watched[0], watched[1]);
    assert_eq!(sent, watched);
}

// ───────────── 段2：窓への受け渡し（WindowSink） ─────────────

mod window_sink {
    use super::super::commands::{AcceptedCommand, CommandSink, Dispatch, Origin, SinkError};
    use super::super::protocol::{CommandId, CommandKind, ConnId, ConvId, DeviceId, JobId};
    use super::super::window::{Bindings, SharedConv, WindowPort, WindowSink};
    use serde_json::{json, Value};
    use std::sync::{Arc, Mutex};

    const STAMP: &str = "3f2b8a52-2a0e-4c55-9d5c-6c0f2b7c1a10";
    const PROMPT: &str = "7d6a0c1e-8f4b-4e2a-b1c3-5a9e2d4f6b70";
    const TICKET: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

    /// 試験の窓：渡された件を覚える（broken＝渡せない）。
    struct FakeWindow {
        seen: Mutex<Vec<Value>>,
        broken: bool,
    }
    impl WindowPort for FakeWindow {
        fn request(&self, msg: Value) -> Result<(), ()> {
            if self.broken {
                return Err(());
            }
            self.seen.lock().unwrap().push(msg);
            Ok(())
        }
    }

    fn setup(broken: bool) -> (WindowSink, Arc<FakeWindow>, Arc<Bindings>) {
        let bindings = Arc::new(Bindings::default());
        bindings.set(&[SharedConv {
            conv: ConvId::parse("share-1").unwrap(),
            jobs: vec![JobId::parse(STAMP).unwrap(), JobId::parse(PROMPT).unwrap()],
            control: true,
        }]);
        let w = Arc::new(FakeWindow { seen: Mutex::new(vec![]), broken });
        let sink = WindowSink::new(bindings.clone(), w.clone());
        (sink, w, bindings)
    }

    fn device() -> DeviceId {
        DeviceId::parse("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8").unwrap()
    }

    fn cmd(n: u64, kind: CommandKind, job: Option<&str>, payload: Option<Value>) -> AcceptedCommand {
        let id = CommandId::parse(&format!("00000000-0000-4000-8000-{n:012x}")).unwrap();
        AcceptedCommand::new(Origin::Remote { device: device(), command_id: id }, ConvId::parse("share-1").unwrap(), job.map(|j| JobId::parse(j).unwrap()), kind, payload)
    }

    #[test]
    fn commands_reach_the_window_in_the_owner_link_shape_without_waiting() {
        let (mut sink, w, _) = setup(false);
        let cases = [
            (CommandKind::Send, STAMP, Some(json!({"text":"続きを","extra":1})), json!({"action":"send","text":"続きを","stamp":STAMP})),
            (CommandKind::Stop, STAMP, None, json!({"action":"stop","stamp":STAMP})),
            (CommandKind::Approve, PROMPT, None, json!({"action":"answer","prompt":PROMPT,"allow":true})),
            (CommandKind::Deny, PROMPT, None, json!({"action":"answer","prompt":PROMPT,"allow":false})),
        ];
        for (i, (kind, job, payload, want)) in cases.into_iter().enumerate() {
            // 渡すだけで、返事は待たない
            assert_eq!(sink.dispatch(&cmd(i as u64, kind, Some(job), payload), TICKET), Dispatch::Pending, "{kind:?}");
            let seen = w.seen.lock().unwrap().last().cloned().unwrap();
            assert_eq!(seen["request"], want, "{kind:?}");
            assert_eq!(seen["scope"], "share-1");
            assert_eq!(seen["ticket"], TICKET);
            // 窓へ渡すのは札・共有・命令だけ（端末の番号・命令の番号・接続の番号は渡さない）
            assert_eq!(seen.as_object().unwrap().len(), 3);
        }
        // PC の前での操作は、この道では渡さない
        assert_eq!(sink.execute(&cmd(9, CommandKind::Stop, Some(STAMP), None)), Err(SinkError::NotAccepted));
    }

    #[test]
    fn runner_operations_reach_the_window_with_their_device_and_line() {
        let (mut sink, w, _) = setup(false);
        let call = json!({"op":"chat.send","args":{"id":"a","text":"続き"}});
        let op = cmd(7, CommandKind::Send, Some("desk_v1"), Some(json!({ "text": "", "desk": call })));
        // どの画面から届いたか分からない操作は、渡さない
        assert_eq!(sink.dispatch(&op, TICKET), Dispatch::Done(Err(SinkError::NotAccepted)));
        assert_eq!(sink.dispatch(&op.from_line(&ConnId::parse("c-1").unwrap(), 3), TICKET), Dispatch::Pending);
        assert_eq!(*w.seen.lock().unwrap(), [json!({
            "scope": "share-1", "conn": "c-1", "opened": 3, "device": device().as_str(), "ticket": TICKET,
            "request": { "action": "do", "id": "00000000-0000-4000-8000-000000000007", "call": call }
        })]);
    }

    #[test]
    fn only_requests_the_owner_link_would_accept_reach_the_window() {
        let (mut sink, w, _) = setup(false);
        let bad = [
            (CommandKind::Send, Some(STAMP), Some(json!({"text":"\u{0007}鳴らす"}))),
            (CommandKind::Send, Some(STAMP), Some(json!({"text":"   "}))),
            (CommandKind::Send, Some(STAMP), Some(json!({"text":"あ".repeat(4001)}))),
            (CommandKind::Send, Some(STAMP), Some(json!({"body":"形が違う"}))),
            // 表示の印が無い送る（既存の決まりでは、送るにも表示の印が要る）
            (CommandKind::Send, None, Some(json!({"text":"印なし"}))),
            // 表示の印・確認の番号は UUID（v4）
            (CommandKind::Stop, Some("job-1"), None),
            (CommandKind::Approve, Some("00000000-0000-1000-8000-000000000000"), None),
        ];
        for (i, (kind, job, payload)) in bad.into_iter().enumerate() {
            assert_eq!(sink.dispatch(&cmd(100 + i as u64, kind, job, payload), TICKET), Dispatch::Done(Err(SinkError::NotAccepted)), "{i}");
        }
        assert!(w.seen.lock().unwrap().is_empty(), "窓へ渡してしまった");
        // 窓へ渡せなかった：受け付ける前に断った
        let (mut sink, _, _) = setup(true);
        assert_eq!(sink.dispatch(&cmd(1, CommandKind::Stop, Some(STAMP), None), TICKET), Dispatch::Done(Err(SinkError::NotAccepted)));
    }

    #[test]
    fn bindings_come_only_from_the_shared_conversation() {
        let (sink, _, b) = setup(false);
        let share = ConvId::parse("share-1").unwrap();
        assert!(sink.is_bound(&share, None));
        assert!(sink.is_bound(&share, Some(&JobId::parse(STAMP).unwrap())));
        assert!(!sink.is_bound(&share, Some(&JobId::parse("job-1").unwrap())));
        assert!(!sink.is_bound(&ConvId::parse("other").unwrap(), None));
        let g = sink.binding_gen(&share, &JobId::parse(STAMP).unwrap()).unwrap();
        let cg = sink.conv_gen(&share).unwrap();
        b.set(&[]);
        assert!(!sink.is_bound(&share, None));
        assert_eq!(sink.conv_gen(&share), None);
        b.set(&[SharedConv { conv: share.clone(), jobs: vec![JobId::parse(STAMP).unwrap()], control: false }]);
        assert!(sink.binding_gen(&share, &JobId::parse(STAMP).unwrap()).unwrap() > g);
        assert!(sink.conv_gen(&share).unwrap() > cg);
        assert!(!sink.allows_control(&share));
        // その共有だけを外す（ほかの共有は残る）
        b.set(&[SharedConv { conv: share.clone(), jobs: vec![], control: true }, SharedConv { conv: ConvId::parse("share-2").unwrap(), jobs: vec![], control: true }]);
        b.remove(&share);
        assert!(!sink.is_bound(&share, None));
        assert!(sink.is_bound(&ConvId::parse("share-2").unwrap(), None));
    }
}

// ───────────── 段2の本番の部品の手元版（費用0）：札の期限・組織の制限・端末の登録・確かめの前の当てはめ ─────────────

#[test]
fn a_connection_whose_ticket_has_expired_is_closed_before_its_data_is_read() {
    let mut w = world2();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    let now = w.pc.unix_ms();
    assert!(w.pc.set_conn_until(&c, now + 1_000));
    resume(&mut w, &mut d, &c, "conv-1", None);
    assert!(!w.pc.set_conn_until(&conn("c-9"), now + 1_000), "無い接続に期限を付けた");
    w.clock.advance(1_000);
    let g = send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Send, "conv-1", Some("job-1"), text("期限のあと"));
    assert_eq!(g.closed, Some(CloseWhy::Expired), "札の期限を過ぎた接続が閉じない");
    assert!(w.pc.conn_device(&c).is_none());
    assert!(w.pc.sink().executed.is_empty(), "期限を過ぎた接続の命令を実行した");
}

/// r47 高1・高2・中4：端末が何も送らずに見ているだけでも、札の期限で止まる（出来事を送らない・窓の確かめを通さない・
/// 期限の過ぎた接続は取り替えで延ばさない）。期限は次に起きる時に入り、`expire` が閉じる。
#[test]
fn a_device_that_only_watches_stops_getting_events_when_its_ticket_expires() {
    let mut w = world2_deferred();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    let now = w.pc.unix_ms();
    assert!(w.pc.set_conn_until(&c, now + 6_000));
    resume(&mut w, &mut d, &c, "conv-1", None);
    assert_eq!(w.pc.next_deadline_in_ms(), Some(6_000), "札の期限が次に起きる時に入らない");
    // 期限の内に渡した命令：札の期限のあと（命令の返事の期限 8 秒の内）の確かめは通さない
    send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Send, "conv-1", Some("job-1"), text("期限の前"));
    let t = last_ticket(&w);
    w.clock.advance(3_000);
    let (_, out) = w.pc.emit(&conv("conv-1"), json!("期限の内"), None).unwrap();
    assert_eq!(event_seqs(&collect(&mut d, &c, out).frames), vec![1], "期限の内の出来事が届かない");
    w.clock.advance(3_000);
    // ここは送ってから 6 秒（命令の返事の期限 8 秒の内）。通さない理由は札の期限だけ
    assert_eq!(w.pc.pending_commands(), 1);
    assert!(!w.pc.claim(&t), "札の期限のあとに窓の確かめが通った");
    // 期限の過ぎた接続は、取り替えでは延ばさない
    let now = w.pc.unix_ms();
    assert!(!w.pc.set_conn_until(&c, now + 60_000), "期限の過ぎた接続を取り替えで延ばした");
    // 見ているだけの接続にも、期限のあとの出来事は送らずに閉じる
    let (_, out) = w.pc.emit(&conv("conv-1"), json!("期限のあと"), None).unwrap();
    assert!(out.iter().any(|o| matches!(o, RelayOut::Close { conn, why: CloseWhy::Expired } if *conn == c)), "期限の過ぎた接続を閉じない");
    assert!(!out.iter().any(|o| matches!(o, RelayOut::Data { conn, .. } if *conn == c)), "期限の過ぎた接続へ出来事を送った");
    assert!(w.pc.conn_device(&c).is_none());
    // 出来事が無くても、expire が期限の過ぎた接続を閉じる
    let c2 = conn("c-2");
    let mut d2 = Dev { private: d.private.clone(), public: d.public.clone(), id: d.id.clone(), link: Link::None };
    connect(&mut w, &mut d2, &c2).unwrap();
    let now = w.pc.unix_ms();
    assert!(w.pc.set_conn_until(&c2, now + 1_000));
    w.clock.advance(1_000);
    let out = w.pc.expire();
    assert!(out.iter().any(|o| matches!(o, RelayOut::Close { conn, why: CloseWhy::Expired } if *conn == c2)), "expire が期限の過ぎた接続を閉じない");
    assert!(w.pc.conn_device(&c2).is_none());
}

/// r47 中5：取り消しは、PC の前で許すのを待っている登録も外す（取り消したあとに前の登録を許して戻さない）。
#[test]
fn a_revocation_also_drops_the_enrollment_that_was_waiting() {
    let mut w = world2();
    let d = Dev::new();
    let key: [u8; 32] = d.public.clone().try_into().unwrap();
    let other = Dev::new();
    let other_key: [u8; 32] = other.public.clone().try_into().unwrap();
    assert!(w.pc.owner_enroll(1, key, DeviceAccess::Control));
    assert!(w.pc.owner_enroll(2, other_key, DeviceAccess::View));
    assert!(w.pc.owner_revoke(3, Some(&d.id)).is_some());
    assert_eq!(w.pc.enrollments(), vec![(other_key, DeviceAccess::View)], "取り消した端末の登録が待つ一覧に残る（ほかの端末は残す）");
    assert_eq!(w.pc.approve_enroll(&key), Err(RegisterError::NotPending), "取り消したあとに前の登録を許せた");
    assert!(w.pc.owner_revoke(4, None).is_some());
    assert!(w.pc.enrollments().is_empty(), "全部の取り消しで待つ一覧が残る");
}

#[test]
fn org_limits_from_the_owner_room_narrow_and_share_one_number_with_revocations() {
    let mut w = world2();
    let mut d = Dev::new();
    w.pc.register_device(&d.public).unwrap();
    let c = conn("c-1");
    connect(&mut w, &mut d, &c).unwrap();
    resume(&mut w, &mut d, &c, "conv-1", None);
    // 操作を止める：命令は見るだけの扱い
    assert!(w.pc.owner_limits(1, OrgLimits { remote: true, control: false }).is_some());
    let g = send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Send, "conv-1", Some("job-1"), text("止めたあと"));
    assert_eq!(error_code(&g), Some(ErrorCode::ReadOnly));
    // 番号は取り消しと1本：同じ番号以下の取り消し・制限は流し直しとして捨てる
    assert!(w.pc.owner_revoke(1, None).is_none());
    assert!(w.pc.owner_limits(1, OrgLimits::default()).is_none());
    assert_eq!(w.pc.limits(), OrgLimits { remote: true, control: false });
    // 遠隔を止める：接続を閉じ、開かない。remote を止めると control も止まる。登録は消さない
    let out = w.pc.owner_limits(2, OrgLimits { remote: false, control: true }).unwrap();
    assert!(out.iter().any(|o| matches!(o, RelayOut::Close { conn, why: CloseWhy::Revoked } if *conn == c)));
    assert_eq!(w.pc.limits(), OrgLimits { remote: false, control: false });
    assert!(!w.pc.remote_allowed());
    let out = w.pc.on_relay(RelayIn::Open { conn: conn("c-2"), device: d.id.clone() });
    assert!(matches!(out.as_slice(), [RelayOut::Close { why: CloseWhy::Revoked, .. }]));
    assert_eq!(w.pc.registered_devices().len(), 1);
    // 戻すと開く
    assert!(w.pc.owner_limits(3, OrgLimits::default()).is_some());
    let mut d2 = Dev { private: d.private.clone(), public: d.public.clone(), id: d.id.clone(), link: Link::None };
    connect(&mut w, &mut d2, &conn("c-3")).unwrap();
    assert!(w.pc.sink().executed.is_empty());
}

#[test]
fn an_enrolled_device_waits_for_the_person_at_the_pc_and_keeps_the_access_the_owner_room_chose() {
    let mut w = world2();
    let mut d = Dev::new();
    let key: [u8; 32] = d.public.clone().try_into().unwrap();
    assert!(w.pc.owner_enroll(1, key, DeviceAccess::View));
    assert!(!w.pc.owner_enroll(1, key, DeviceAccess::Control), "流し直しを当てはめた");
    assert_eq!(w.pc.enrollments(), vec![(key, DeviceAccess::View)]);
    // 許す前はつながらない
    let c = conn("c-1");
    assert!(connect(&mut w, &mut d, &c).is_err(), "許す前につながった");
    assert_eq!(w.pc.approve_enroll(&[9u8; 32]), Err(RegisterError::NotPending));
    let id = w.pc.approve_enroll(&key).unwrap();
    assert_eq!(id, d.id);
    assert!(w.pc.enrollments().is_empty());
    let mut d2 = Dev { private: d.private.clone(), public: d.public.clone(), id: d.id.clone(), link: Link::None };
    connect(&mut w, &mut d2, &conn("c-2")).unwrap();
    resume(&mut w, &mut d2, &conn("c-2"), "conv-1", None);
    let g = send_cmd(&mut w, &mut d2, &conn("c-2"), &cid(1), CommandKind::Send, "conv-1", Some("job-1"), text("見るだけ"));
    assert_eq!(error_code(&g), Some(ErrorCode::ReadOnly), "本人の部屋で決めた範囲を広げた");
    // 登録済みの鍵は待つ一覧に入れ直さない。待つ一覧は上限まで（古いものから外す）
    assert!(w.pc.owner_enroll(2, key, DeviceAccess::Control));
    assert!(w.pc.enrollments().is_empty());
    for i in 0..(MAX_ENROLLS as u8 + 2) {
        assert!(w.pc.owner_enroll(3 + i as u64, [100 + i; 32], DeviceAccess::Control));
    }
    let e = w.pc.enrollments();
    assert_eq!(e.len(), MAX_ENROLLS);
    assert_eq!(e[0].0, [102u8; 32]);
}

/// 窓口の指示（2026-12-24）：本人の部屋との前後関係は、番号だけでなく制限・待っている登録・許した端末と一緒に残す。
/// 読むのは同じ PC の・形の合うものだけ。番号と世代は戻さない（大きいほう）。
#[test]
fn the_owner_order_survives_a_restart_together_with_limits_enrollments_and_devices() {
    let mut w = world2();
    let d = Dev::new();
    let waiting = Dev::new();
    let wkey: [u8; 32] = waiting.public.clone().try_into().unwrap();
    let dkey: [u8; 32] = d.public.clone().try_into().unwrap();
    assert!(w.pc.owner_limits(1, OrgLimits { remote: true, control: false }).is_some());
    assert!(w.pc.owner_enroll(2, dkey, DeviceAccess::View));
    w.pc.approve_enroll(&dkey).unwrap();
    assert!(w.pc.owner_enroll(3, wkey, DeviceAccess::Control));
    let st = w.pc.owner_state();
    let pc = PcId::parse("pc-1").unwrap();
    let json = st.to_json(&pc);
    assert!(!json.to_string().contains("private"), "秘密を書いた");
    assert_eq!(OwnerState::from_json(&json, &pc), Some(st.clone()));
    // 別の PC・版の違い・範囲の外・形の違う鍵は使わない
    assert_eq!(OwnerState::from_json(&json, &PcId::parse("pc-2").unwrap()), None);
    for (k, v) in [("v", json!(2)), ("owner_seq", json!(9_007_199_254_740_992u64)), ("gen", json!(-1)), ("devices", json!([{"key":"AA","access":"view"}])), ("enrolls", json!([{"key":URL_SAFE_NO_PAD.encode([1u8;32]),"access":"admin"}]))] {
        let mut bad = json.clone();
        bad[k] = v;
        assert_eq!(OwnerState::from_json(&bad, &pc), None, "{k} の形が違うのに読んだ");
    }
    // 起動し直した PC に当てはめる：制限・待っている登録・許した端末・番号が戻る。流し直しは捨てる
    let mut w2 = world2();
    w2.pc.restore_owner_state(OwnerState::from_json(&json, &pc).unwrap());
    assert_eq!(w2.pc.limits(), OrgLimits { remote: true, control: false });
    assert_eq!(w2.pc.enrollments(), vec![(wkey, DeviceAccess::Control)]);
    assert_eq!(w2.pc.owner_seq(), 3);
    assert_eq!(w2.pc.registered_devices(), vec![d.id.clone()]);
    assert!(w2.pc.owner_limits(1, OrgLimits::default()).is_none(), "起動し直したあとに古い番号を当てはめた");
    // 番号と世代は戻さない（いまのほうが大きければそのまま）
    let mut w3 = world2();
    assert!(w3.pc.owner_revoke(10, None).is_some());
    let gen = w3.pc.generation();
    w3.pc.restore_owner_state(st);
    assert_eq!((w3.pc.owner_seq(), w3.pc.generation()), (10, gen));
}

/// 残せなかったときは前のファイルを消す（古い状態で起動すると、PC の前で取り消した端末が戻るため）。
#[test]
fn when_the_owner_state_cannot_be_saved_the_old_file_is_removed() {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    let dir = std::env::temp_dir().join(format!("uc-owner-state-{nanos}"));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("owner.json");
    let pc = PcId::parse("pc-1").unwrap();
    let w = world2();
    let st = w.pc.owner_state();
    assert_eq!(line::save_owner_state(&path, &pc, &st), Ok(()));
    assert_eq!(line::load_owner_state(&path, &pc), Some(st.clone()));
    assert!(!path.with_extension("json.tmp").exists(), "一時ファイルが残った");
    // 一時ファイルの場所に書けない（同じ名前のフォルダがある）：前のファイルを消して、消せたことを返す
    std::fs::create_dir(path.with_extension("json.tmp")).unwrap();
    assert_eq!(line::save_owner_state(&path, &pc, &st), Err(true));
    assert!(!path.exists(), "残せなかったのに前の状態が残った");
    assert_eq!(line::load_owner_state(&path, &pc), None);
    // 壊れたファイルは使わない
    std::fs::remove_dir(path.with_extension("json.tmp")).unwrap();
    std::fs::write(&path, b"{not json").unwrap();
    assert_eq!(line::load_owner_state(&path, &pc), None);
    let _ = std::fs::remove_dir_all(&dir);
}

/// 試験の鍵（ticket-vectors.json と同じ固定の種・kid "vec-1"。秘密ではない）で、本人の部屋の知らせに署名する
fn sign_owner(payload: &Value) -> String {
    let kp = ring::signature::Ed25519KeyPair::from_seed_unchecked(&[7u8; 32]).unwrap();
    let h = URL_SAFE_NO_PAD.encode(json!({"alg":"EdDSA","kid":"vec-1","typ":"uc-owner"}).to_string());
    let p = URL_SAFE_NO_PAD.encode(payload.to_string());
    let sig = kp.sign(format!("{h}.{p}").as_bytes());
    format!("{h}.{p}.{}", URL_SAFE_NO_PAD.encode(sig.as_ref()))
}

fn vector_trust() -> Trust {
    let v: Value = serde_json::from_str(include_str!("../../../scripts/remote-relay/ticket-vectors.json")).unwrap();
    Trust::from_jwks(&v["jwks"])
}

/// 試験の鍵で札に署名する（`sign_owner` と同じ鍵・型だけ札）
fn sign_ticket(payload: &Value) -> String {
    let kp = ring::signature::Ed25519KeyPair::from_seed_unchecked(&[7u8; 32]).unwrap();
    let h = URL_SAFE_NO_PAD.encode(json!({"alg":"EdDSA","kid":"vec-1","typ":"uc-ticket"}).to_string());
    let p = URL_SAFE_NO_PAD.encode(payload.to_string());
    let sig = kp.sign(format!("{h}.{p}").as_bytes());
    format!("{h}.{p}.{}", URL_SAFE_NO_PAD.encode(sig.as_ref()))
}

/// PC の札の候補（本体・送り元のファイルから）は、PC が自分で確かめてから中継へ渡す。中継が受けてから使う札にする。
#[tokio::test]
async fn a_new_pc_ticket_is_checked_by_the_pc_and_used_only_after_the_relay_accepts_it() {
    use super::line::{Ctl, Driver, LineConfig, LineStatus};
    use super::ws::{self, WsMsg};
    use std::net::{Ipv4Addr, SocketAddrV4};
    use std::sync::atomic::Ordering;
    use std::sync::Arc;
    use tokio::sync::mpsc;
    let w = world2();
    let now = w.pc.unix_ms() as i64;
    let pc_ticket = |pc: &str, relay: &str, exp: i64| sign_ticket(&json!({"pc":pc,"relay":relay,"device":"-","role":"pc","gen":0,"exp":exp}));
    let (port, server) = super::ws::tests::fake_server().await;
    let (_unused, mut writer) = ws::connect(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), "/pc").await.unwrap();
    let _server = server.await.unwrap();
    let mut cfg = LineConfig::new(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), zeroize::Zeroizing::new(pc_ticket("pc-1", "relay-1", now + 60_000)));
    cfg.trust = vector_trust();
    let status = Arc::new(LineStatus::default());
    let mut drv = Driver::new(cfg, w.pc, status.clone());
    let (tx, mut reader) = mpsc::channel::<std::io::Result<WsMsg>>(8);
    std::mem::forget(tx);
    let refused = || status.pc_ticket_refused.load(Ordering::Acquire);
    let swapped = || status.pc_ticket_swapped.load(Ordering::Acquire);
    // 確かめられない候補は中継へ渡さない：端末の札・別の PC・期限切れ・別の中継・署名なし
    let bad = [
        sign_ticket(&json!({"pc":"pc-1","relay":"relay-1","device":"dev-a","gen":0,"exp":now + 60_000})),
        pc_ticket("pc-2", "relay-1", now + 60_000),
        pc_ticket("pc-1", "relay-1", now),
        pc_ticket("pc-1", "relay-2", now + 60_000),
        "a.b.c".to_string(),
    ];
    for (i, t) in bad.into_iter().enumerate() {
        assert!(drv.on_ctl(Some(Ctl::PcTicket(zeroize::Zeroizing::new(t))), &mut reader, &mut writer).await.is_ok());
        assert_eq!(refused(), i as u64 + 1, "確かめられない候補 {i} を中継へ渡した");
    }
    // 通る候補：中継へ渡す。中継が受けるまでは使う札にしない
    let good = pc_ticket("pc-1", "relay-1", now + 120_000);
    assert!(drv.on_ctl(Some(Ctl::PcTicket(zeroize::Zeroizing::new(good.clone()))), &mut reader, &mut writer).await.is_ok());
    assert_eq!((refused(), swapped()), (5, 0));
    // 中継が断った：使わない
    drv.on_relay_text(&json!({"t":"ticket","ok":false,"why":"expired"}).to_string());
    assert_eq!((refused(), swapped()), (6, 0));
    // もう一度渡して、中継が受けた：使う札にする
    assert!(drv.on_ctl(Some(Ctl::PcTicket(zeroize::Zeroizing::new(good.clone()))), &mut reader, &mut writer).await.is_ok());
    drv.on_relay_text(&json!({"t":"ticket","ok":true}).to_string());
    assert_eq!((refused(), swapped()), (6, 1));
    // 同じ札をもう一度渡しても、何もしない。渡していないのに届いた「受けた」も数えない
    assert!(drv.on_ctl(Some(Ctl::PcTicket(zeroize::Zeroizing::new(good))), &mut reader, &mut writer).await.is_ok());
    drv.on_relay_text(&json!({"t":"ticket","ok":true}).to_string());
    assert_eq!((refused(), swapped()), (6, 1));
}

/// 1台を外して世代が上がった直後に、前の札が届いたとき：外した端末だけに取り消しと返す。
/// 残る端末にも取り消しと返すと、つなぎ直さずにそこで終わってしまう。
#[test]
fn an_old_ticket_means_revoked_only_for_the_removed_device() {
    use super::line::{Driver, LineConfig, LineStatus};
    use std::net::{Ipv4Addr, SocketAddrV4};
    let mut w = world2();
    let (kept, gone) = (Dev::new(), Dev::new());
    w.pc.register_device(&kept.public).unwrap();
    w.pc.register_device(&gone.public).unwrap();
    w.pc.revoke(1, Some(&gone.id));
    let exp = w.pc.unix_ms() as i64 + 60_000;
    let pc_ticket = sign_ticket(&json!({"pc":"pc-1","relay":"relay-1","device":"-","role":"pc","gen":1,"exp":exp}));
    let mut cfg = LineConfig::new(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 9), zeroize::Zeroizing::new(pc_ticket));
    cfg.trust = vector_trust();
    let mut line = Driver::new(cfg, w.pc, std::sync::Arc::new(LineStatus::default()));
    let mut open = |d: &Dev, gen: u64| {
        let ticket = sign_ticket(&json!({"pc":"pc-1","relay":"relay-1","device":d.id.as_str(),"gen":gen,"exp":exp}));
        line.on_relay_text(&json!({"t":"open","conn":"c-1","device":d.id.as_str(),"ticket":ticket}).to_string()).0
    };
    let closed = |why| vec![RelayOut::Close { conn: conn("c-1"), why }];
    assert_eq!(open(&kept, 0), closed(CloseWhy::OldGen));
    assert_eq!(open(&gone, 0), closed(CloseWhy::Revoked));
    // 取り直した札：残る端末は開き、外した端末は開かない
    assert_eq!(open(&kept, 1), vec![]);
    assert_eq!(open(&gone, 1), closed(CloseWhy::NotRegistered));
}

/// 確かめの前に、中継から届いて待っている取り消しを当てはめる（r46 の低4・窓口の指摘）。
/// 同時刻の競争を狙うのではなく、読み手に取り消しを積んだ状態を作り、そのあとで確かめを渡す（決まった順の機能試験）。
#[tokio::test]
async fn a_revocation_that_already_arrived_is_applied_before_the_window_check() {
    use super::line::{Ctl, Driver, End, LineConfig, LineStatus};
    use super::ws::{self, WsMsg};
    use std::net::{Ipv4Addr, SocketAddrV4};
    use std::sync::Arc;
    use tokio::sync::{mpsc, oneshot};
    // queued＝取り消しを先に積む／closed＝読み手が終わっている（待つ分も無い）
    for (queued, closed, want) in [(false, false, Some(true)), (true, false, Some(false)), (false, true, None)] {
        let mut w = world2_deferred();
        let mut d = Dev::new();
        w.pc.register_device(&d.public).unwrap();
        let c = conn("c-1");
        connect(&mut w, &mut d, &c).unwrap();
        resume(&mut w, &mut d, &c, "conv-1", None);
        let g = send_cmd(&mut w, &mut d, &c, &cid(1), CommandKind::Stop, "conv-1", Some("job-1"), None);
        assert!(g.frames.is_empty());
        let t = last_ticket(&w);
        let (port, server) = super::ws::tests::fake_server().await;
        let (_unused, mut writer) = ws::connect(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), "/pc").await.unwrap();
        let _server = server.await.unwrap();
        let mut cfg = LineConfig::new(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), zeroize::Zeroizing::new(String::new()));
        cfg.trust = vector_trust();
        let mut drv = Driver::new(cfg, w.pc, Arc::new(LineStatus::default()));
        let (tx, mut reader) = mpsc::channel::<std::io::Result<WsMsg>>(8);
        if queued {
            let p = json!({"pc":"pc-1","t":"revoke","seq":1,"device":null});
            let m = json!({"t":"revoke","seq":1,"device":null,"jws":sign_owner(&p)});
            tx.send(Ok(WsMsg::Text(m.to_string()))).await.unwrap();
        }
        if closed {
            drop(tx);
        } else {
            std::mem::forget(tx);
        }
        let (rtx, rrx) = oneshot::channel();
        let r = drv.on_ctl(Some(Ctl::Check { ticket: t, reply: rtx }), &mut reader, &mut writer).await;
        match want {
            Some(ok) => {
                assert!(r.is_ok(), "queued={queued}");
                assert_eq!(rrx.await.unwrap(), ok, "queued={queued}：取り消しを当てはめる前に確かめた");
            }
            None => {
                assert_eq!(r.err(), Some(End::Lost), "読み手が終わっているのに確かめた");
                assert!(rrx.await.is_err(), "読み手が終わっているのに確かめの答えを返した");
            }
        }
        if queued {
            assert_eq!(drv.pc().generation(), 1, "取り消しを当てはめていない");
        }
    }
}

// ───────────── つなぎ直し・途中参加は、小さいほう（続きか、まとめ）で追いつく ─────────────

/// 番号 `n` の出来事（約 3KB）と、その時点の表示全体（約 9KB）。返事が伸びている間の実際の形に近い大きさ
fn long_view(n: u64) -> (Value, Value) {
    (json!({ "n": n, "text": "x".repeat(3000) }), json!({ "at": n, "text": "y".repeat(9000) }))
}

/// 返す内容に欠けが無いこと：端末の番号 `last`（まとめがあればその番号）から、いまの番号までが1つずつ続く
fn covers(plan: &ResumePlan, last: Option<u64>, head: u64) -> bool {
    let (from, events) = match plan {
        ResumePlan::Delta { events, .. } => (last.unwrap_or(0), events),
        ResumePlan::Snapshot { seq, snapshot, events } if snapshot.is_null() || snapshot["at"] == json!(seq) => (*seq, events),
        _ => return false,
    };
    events.iter().map(|e| e.0).eq(from + 1..=head)
}

#[test]
fn resume_sends_the_snapshot_only_when_it_is_smaller_than_the_missed_events() {
    let c1 = conv("conv-1");
    let mut h = History::new(200);
    for n in 1..=10 {
        let (data, full) = long_view(n);
        h.push(&c1, data, Some(full));
    }
    let snap = |events: Vec<(u64, Value)>| ResumePlan::Snapshot { seq: 10, snapshot: long_view(10).1, events };
    // 抜けた分が大きい：いちばん新しいまとめだけ。抜けた分が小さい：今までどおり続き
    assert_eq!(h.resume(&c1, Some(2)), snap(vec![]));
    assert_eq!(h.resume(&c1, None), snap(vec![]));
    assert_eq!(h.resume(&c1, Some(8)), ResumePlan::Delta { events: vec![(9, long_view(9).0), (10, long_view(10).0)], head: 10 });
    assert_eq!(h.resume(&c1, Some(10)), ResumePlan::Delta { events: vec![], head: 10 });
    // まとめの無い出来事が続いた：まとめのあとの続きも必ず付ける。まとめより先にいる端末は、前のまとめへ戻さない
    for n in 11..=15 {
        h.push(&c1, long_view(n).0, None);
    }
    let rest: Vec<(u64, Value)> = (11..=15).map(|n| (n, long_view(n).0)).collect();
    assert_eq!(h.resume(&c1, Some(2)), snap(rest.clone()));
    assert_eq!(h.resume(&c1, Some(10)), ResumePlan::Delta { events: rest.clone(), head: 15 });
    assert_eq!(h.resume(&c1, Some(11)), ResumePlan::Delta { events: rest[1..].to_vec(), head: 15 });
    // どの番号から戻っても、欠けない
    for last in (0..=15).map(Some).chain([None]) {
        assert!(covers(&h.resume(&c1, last), last, 15), "{last:?}");
    }
    // 確かめ方の毒味：1 件欠けた続き・古いまとめに新しい番号を付けたものは、欠けと数える
    assert!(!covers(&snap(rest[1..].to_vec()), Some(2), 15));
    assert!(!covers(&ResumePlan::Snapshot { seq: 15, snapshot: long_view(10).1, events: vec![] }, Some(2), 15));

    // 小さな出来事だけなら、件数があってもそのまま続きを送る
    let c2 = conv("conv-2");
    for n in 1..=30u64 {
        h.push(&c2, json!(n), Some(json!({ "at": n })));
    }
    assert!(matches!(h.resume(&c2, Some(1)), ResumePlan::Delta { events, .. } if events.len() == 29));
}

/// 線の処理を通した形：抜けた分が大きい端末は、いちばん新しい表示 1 つで追いつき、次の出来事はその続きの番号で届く。
/// 見るだけの端末にも同じ物だけが届き、共有を終えたあとは、まとめも届かない。
#[tokio::test]
async fn a_returning_device_gets_the_latest_view_once_and_then_the_next_event() {
    use super::line::{Ctl, Driver, LineConfig, LineStatus};
    use super::pc::DeviceAccess;
    use super::ws::{self, tests::read_client_frame, WsMsg};
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine;
    use std::net::{Ipv4Addr, SocketAddrV4};
    let mut w = world2();
    let (mut v, mut d) = (Dev::new(), Dev::new());
    w.pc.register_device_as(&v.public, DeviceAccess::View).unwrap();
    w.pc.register_device_as(&d.public, DeviceAccess::Control).unwrap();
    let (cv, cd) = (conn("c-v"), conn("c-d"));
    connect(&mut w, &mut v, &cv).unwrap();
    connect(&mut w, &mut d, &cd).unwrap();
    let (port, server) = ws::tests::fake_server().await;
    let (_unused, mut writer) = ws::connect(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), "/pc").await.unwrap();
    let mut relay = server.await.unwrap();
    let (_tx, mut reader) = tokio::sync::mpsc::channel::<std::io::Result<WsMsg>>(8);
    let cfg = LineConfig::new(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), zeroize::Zeroizing::new(String::new()));
    let mut line = Driver::new(cfg, w.pc, std::sync::Arc::new(LineStatus::default()));
    // 120 件：前の形では、まとめは 1・51・101 件目だけだった
    for n in 1..=120 {
        let (data, full) = long_view(n);
        assert!(line.on_ctl(Some(Ctl::Emit { conv: conv("conv-1"), data, full }), &mut reader, &mut writer).await.is_ok());
    }
    let ask = |line: &mut Driver<ManualClock, MockSink>, dev: &mut Dev, c: &ConnId, last: Option<u64>| {
        let ct = dev_seal(dev, &Frame::Resume { conv: conv("conv-1"), last_seq: last });
        let (out, _) = line.on_relay_text(&json!({ "t": "data", "conn": c.as_str(), "d": URL_SAFE_NO_PAD.encode(ct) }).to_string());
        collect(dev, c, out).frames
    };
    let latest = vec![Frame::Snapshot { conv: conv("conv-1"), seq: 120, snapshot: long_view(120).1 }];
    // 30 件抜けた端末と、途中から見始めた端末（見るだけの端末も同じ）
    assert_eq!(ask(&mut line, &mut d, &cd, Some(90)), latest);
    assert_eq!(ask(&mut line, &mut v, &cv, None), latest);
    assert_eq!(ask(&mut line, &mut v, &cv, Some(90)), latest);
    // 次の出来事は、まとめの次の番号で、1 件だけ届く
    let (data, full) = long_view(121);
    assert!(line.on_ctl(Some(Ctl::Emit { conv: conv("conv-1"), data: data.clone(), full }), &mut reader, &mut writer).await.is_ok());
    for _ in 0..2 {
        let (_, raw) = read_client_frame(&mut relay).await;
        let m: Value = serde_json::from_slice(&raw).unwrap();
        let ct = URL_SAFE_NO_PAD.decode(m["d"].as_str().unwrap()).unwrap();
        let dev = if m["conn"] == json!("c-d") { &mut d } else { &mut v };
        assert_eq!(dev.open(&ct), Ok(Frame::Event { conv: conv("conv-1"), seq: 121, data: data.clone() }));
    }
    // 共有していない会話の表示は、まとめでも出さない
    line.pc_mut().sink_mut().end_share("conv-1");
    for (dev, c) in [(&mut d, &cd), (&mut v, &cv)] {
        assert!(matches!(ask(&mut line, dev, c, Some(90)).as_slice(), [Frame::Error { code: ErrorCode::NotBound, .. }]));
    }
}

/// 表示全体が 1 枠に収まらないあいだも、出来事は落とさない（まとめを毎回持つことで、出来事を足せない場合を増やさない）。
#[tokio::test]
async fn a_view_too_big_for_one_frame_does_not_drop_events_before_the_snapshot_is_due() {
    use super::line::{Ctl, Driver, LineConfig, LineStatus};
    use super::ws::{self, WsMsg};
    use std::net::{Ipv4Addr, SocketAddrV4};
    use std::sync::atomic::Ordering;
    let w = world2();
    let (port, server) = ws::tests::fake_server().await;
    let (_unused, mut writer) = ws::connect(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), "/pc").await.unwrap();
    let _relay = server.await.unwrap();
    let (_tx, mut reader) = tokio::sync::mpsc::channel::<std::io::Result<WsMsg>>(8);
    let cfg = LineConfig::new(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), zeroize::Zeroizing::new(String::new()));
    let every = cfg.snapshot_every as u64;
    let status = std::sync::Arc::new(LineStatus::default());
    let mut line = Driver::new(cfg, w.pc, status.clone());
    let count = || (status.emitted.load(Ordering::Relaxed), status.emit_failed.load(Ordering::Relaxed));
    let huge = json!({ "at": 0, "text": "y".repeat(MAX_FRAME_BYTES) });
    for n in 1..=every {
        let (data, full) = long_view(n);
        let full = if n == 1 { full } else { huge.clone() };
        assert!(line.on_ctl(Some(Ctl::Emit { conv: conv("conv-1"), data, full }), &mut reader, &mut writer).await.is_ok());
    }
    assert_eq!(count(), (every, 0));
    // 渡す番が来ても収まらない：今までどおり、その出来事は足さない。収まれば、また足す
    let (data, full) = long_view(every + 1);
    assert!(line.on_ctl(Some(Ctl::Emit { conv: conv("conv-1"), data: data.clone(), full: huge }), &mut reader, &mut writer).await.is_ok());
    assert_eq!(count(), (every, 1));
    assert!(line.on_ctl(Some(Ctl::Emit { conv: conv("conv-1"), data, full }), &mut reader, &mut writer).await.is_ok());
    assert_eq!(count(), (every + 1, 1));
}
