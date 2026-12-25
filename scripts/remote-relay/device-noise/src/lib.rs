//! 端末側（ブラウザ）の Noise。PC 側（src-tauri/src/remote_relay/noise.rs）の相手役。
//!
//! - 型は PC 側と同じ `Noise_IK_25519_ChaChaPoly_BLAKE2s`。端末が始める側（initiator）。
//! - 握手・鍵・暗号化は snow がする。ここは「使う順番を守らせる」「大きさの上限を見る」「失敗したら閉じる」だけ。
//! - 1 通の平文は 16KB まで（lib/remote/protocol.ts の MAX_FRAME_BYTES と同じ）。
//! - 開けなかった（改ざん・順番違い）あとは、その接続では何もできない（つなぎ直す）。
//! - 失敗の理由に、鍵や本文は入れない（種類の名前だけ）。

use zeroize::Zeroizing;

pub const NOISE_PARAMS: &str = "Noise_IK_25519_ChaChaPoly_BLAKE2s";
/// 1 通の平文の上限（protocol の MAX_FRAME_BYTES）
pub const MAX_PLAIN: usize = 16 * 1024;
/// ChaChaPoly の印の長さ
pub const TAG_LEN: usize = 16;
/// Noise の 1 通の上限
const NOISE_MAX: usize = 65535;
const KEY_LEN: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fail {
    /// 鍵の長さが違う
    Key,
    /// 握手が通らない（相手の鍵が違う・prologue の食い違い・形が違う）
    Handshake,
    /// 使う順番が違う（握手の前に送る・握手を 2 回する・閉じたあとに使う）
    State,
    /// 大きすぎる
    TooBig,
    /// 開けない（改ざん・順番違い・別の接続の暗号文）
    Open,
}

impl Fail {
    pub fn name(self) -> &'static str {
        match self {
            Fail::Key => "key",
            Fail::Handshake => "handshake",
            Fail::State => "state",
            Fail::TooBig => "too_big",
            Fail::Open => "open",
        }
    }
}

fn params() -> snow::params::NoiseParams {
    NOISE_PARAMS.parse().expect("Noise の型")
}

/// 端末の静的鍵を新しく作る（秘密鍵・公開鍵）
pub fn generate() -> Result<(Zeroizing<Vec<u8>>, Vec<u8>), Fail> {
    let kp = snow::Builder::new(params()).generate_keypair().map_err(|_| Fail::Key)?;
    Ok((Zeroizing::new(kp.private), kp.public))
}

enum Phase {
    /// 1 通目を作る前
    Start(Box<snow::HandshakeState>),
    /// 1 通目を送り、返事を待っている
    Sent(Box<snow::HandshakeState>),
    Transport(Box<snow::TransportState>),
    Closed,
}

/// 端末の側の 1 接続ぶんの握手と暗号化
pub struct Session {
    phase: Phase,
}

impl Session {
    /// `private`＝端末の静的秘密鍵、`remote_public`＝PC の静的公開鍵（どちらも 32 バイト）、`prologue`＝接続・端末・PC の番号から作る前置き
    pub fn new(private: &[u8], remote_public: &[u8], prologue: &[u8]) -> Result<Session, Fail> {
        if private.len() != KEY_LEN || remote_public.len() != KEY_LEN {
            return Err(Fail::Key);
        }
        let hs = snow::Builder::new(params())
            .local_private_key(private)
            .and_then(|b| b.remote_public_key(remote_public))
            .and_then(|b| b.prologue(prologue))
            .and_then(|b| b.build_initiator())
            .map_err(|_| Fail::Key)?;
        Ok(Session { phase: Phase::Start(Box::new(hs)) })
    }

    /// 握手の 1 通目（中身は空）
    pub fn first(&mut self) -> Result<Vec<u8>, Fail> {
        let Phase::Start(mut hs) = std::mem::replace(&mut self.phase, Phase::Closed) else { return Err(Fail::State) };
        let mut buf = vec![0u8; NOISE_MAX];
        let n = hs.write_message(&[], &mut buf).map_err(|_| Fail::Handshake)?;
        buf.truncate(n);
        self.phase = Phase::Sent(hs);
        Ok(buf)
    }

    /// PC の返事（握手の 2 通目）を読み、暗号化できる状態にする。通らなければ閉じる
    pub fn finish(&mut self, reply: &[u8]) -> Result<(), Fail> {
        let Phase::Sent(mut hs) = std::mem::replace(&mut self.phase, Phase::Closed) else { return Err(Fail::State) };
        if reply.len() > NOISE_MAX {
            return Err(Fail::TooBig);
        }
        let mut buf = vec![0u8; NOISE_MAX];
        hs.read_message(reply, &mut buf).map_err(|_| Fail::Handshake)?;
        let t = hs.into_transport_mode().map_err(|_| Fail::Handshake)?;
        self.phase = Phase::Transport(Box::new(t));
        Ok(())
    }

    /// 平文を暗号化する
    pub fn seal(&mut self, plain: &[u8]) -> Result<Vec<u8>, Fail> {
        if plain.len() > MAX_PLAIN {
            return Err(Fail::TooBig);
        }
        let Phase::Transport(t) = &mut self.phase else { return Err(Fail::State) };
        let mut buf = vec![0u8; plain.len() + TAG_LEN];
        match t.write_message(plain, &mut buf) {
            Ok(n) => {
                buf.truncate(n);
                Ok(buf)
            }
            Err(_) => {
                self.phase = Phase::Closed;
                Err(Fail::State)
            }
        }
    }

    /// 暗号文を開ける。開けなければ閉じる（そのあとは何もできない）
    pub fn open(&mut self, sealed: &[u8]) -> Result<Vec<u8>, Fail> {
        if !matches!(self.phase, Phase::Transport(_)) {
            return Err(Fail::State);
        }
        if sealed.len() > MAX_PLAIN + TAG_LEN {
            self.phase = Phase::Closed;
            return Err(Fail::TooBig);
        }
        let Phase::Transport(t) = &mut self.phase else { return Err(Fail::State) };
        let mut buf = vec![0u8; sealed.len()];
        match t.read_message(sealed, &mut buf) {
            Ok(n) => {
                buf.truncate(n);
                Ok(buf)
            }
            Err(_) => {
                self.phase = Phase::Closed;
                Err(Fail::Open)
            }
        }
    }

    /// 暗号化できる状態か
    pub fn ready(&self) -> bool {
        matches!(self.phase, Phase::Transport(_))
    }
}

#[cfg(target_arch = "wasm32")]
mod web {
    use super::{Fail, Session};
    use wasm_bindgen::prelude::*;

    fn err(f: Fail) -> JsError {
        JsError::new(f.name())
    }

    /// 新しい静的鍵。秘密鍵は、呼んだ側（ページ）がしまう
    #[wasm_bindgen]
    pub struct Keypair {
        private: zeroize::Zeroizing<Vec<u8>>,
        public: Vec<u8>,
    }

    #[wasm_bindgen]
    impl Keypair {
        #[wasm_bindgen(js_name = privateKey)]
        pub fn private_key(&self) -> Vec<u8> {
            self.private.to_vec()
        }
        #[wasm_bindgen(js_name = publicKey)]
        pub fn public_key(&self) -> Vec<u8> {
            self.public.clone()
        }
    }

    #[wasm_bindgen(js_name = generateKeypair)]
    pub fn generate_keypair() -> Result<Keypair, JsError> {
        let (private, public) = super::generate().map_err(err)?;
        Ok(Keypair { private, public })
    }

    #[wasm_bindgen]
    pub struct Initiator(Session);

    #[wasm_bindgen]
    impl Initiator {
        #[wasm_bindgen(constructor)]
        pub fn new(private: &[u8], remote_public: &[u8], prologue: &[u8]) -> Result<Initiator, JsError> {
            Session::new(private, remote_public, prologue).map(Initiator).map_err(err)
        }
        pub fn first(&mut self) -> Result<Vec<u8>, JsError> {
            self.0.first().map_err(err)
        }
        pub fn finish(&mut self, reply: &[u8]) -> Result<(), JsError> {
            self.0.finish(reply).map_err(err)
        }
        pub fn seal(&mut self, plain: &[u8]) -> Result<Vec<u8>, JsError> {
            self.0.seal(plain).map_err(err)
        }
        pub fn open(&mut self, sealed: &[u8]) -> Result<Vec<u8>, JsError> {
            self.0.open(sealed).map_err(err)
        }
        pub fn ready(&self) -> bool {
            self.0.ready()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PRO: &[u8] = b"uc-remote-noise-v1\0conn\0device\0pc";

    /// PC 役（snow の responder）。端末の静的公開鍵を返す
    fn pc(private: &[u8], pro: &[u8]) -> snow::HandshakeState {
        snow::Builder::new(params()).local_private_key(private).unwrap().prologue(pro).unwrap().build_responder().unwrap()
    }

    fn pair() -> (Session, snow::TransportState, Vec<u8>) {
        let (dpriv, dpub) = generate().unwrap();
        let (ppriv, ppub) = generate().unwrap();
        let mut d = Session::new(&dpriv, &ppub, PRO).unwrap();
        let mut p = pc(&ppriv, PRO);
        let mut buf = vec![0u8; NOISE_MAX];
        let m1 = d.first().unwrap();
        p.read_message(&m1, &mut buf).unwrap();
        assert_eq!(p.get_remote_static().unwrap(), &dpub[..], "PC は握手で端末の静的鍵を受け取る");
        let n = p.write_message(&[], &mut buf).unwrap();
        d.finish(&buf[..n]).unwrap();
        (d, p.into_transport_mode().unwrap(), dpub)
    }

    #[test]
    fn 握手が通り_両向きに_順番どおり_読める() {
        let (mut d, mut p, _) = pair();
        let mut buf = vec![0u8; MAX_PLAIN + TAG_LEN];
        for i in 0..200u32 {
            let text = format!("端末→PC {i}");
            let c = d.seal(text.as_bytes()).unwrap();
            assert_ne!(&c[..c.len() - TAG_LEN], text.as_bytes(), "暗号文は平文と違う");
            let n = p.read_message(&c, &mut buf).unwrap();
            assert_eq!(&buf[..n], text.as_bytes());
            let text = format!("PC→端末 {i}");
            let mut c = vec![0u8; text.len() + TAG_LEN];
            let n = p.write_message(text.as_bytes(), &mut c).unwrap();
            assert_eq!(d.open(&c[..n]).unwrap(), text.as_bytes());
        }
    }

    #[test]
    fn 改ざんした暗号文は開けず_そのあとは何もできない() {
        let (mut d, mut p, _) = pair();
        let mut c = vec![0u8; 5 + TAG_LEN];
        let n = p.write_message(b"hello", &mut c).unwrap();
        c[0] ^= 1;
        assert_eq!(d.open(&c[..n]), Err(Fail::Open));
        assert!(!d.ready());
        assert_eq!(d.seal(b"x"), Err(Fail::State));
        assert_eq!(d.open(&c[..n]), Err(Fail::State));
    }

    #[test]
    fn 順番を入れ替えた暗号文は開けない() {
        let (mut d, mut p, _) = pair();
        let mut a = vec![0u8; 1 + TAG_LEN];
        let mut b = vec![0u8; 1 + TAG_LEN];
        p.write_message(b"a", &mut a).unwrap();
        p.write_message(b"b", &mut b).unwrap();
        assert_eq!(d.open(&b), Err(Fail::Open));
    }

    #[test]
    fn 相手の鍵や前置きが違えば握手が通らない() {
        let (dpriv, _) = generate().unwrap();
        let (ppriv, ppub) = generate().unwrap();
        let (_, other) = generate().unwrap();
        let mut buf = vec![0u8; NOISE_MAX];
        // 端末が思っている PC の鍵が違う：PC は 1 通目を読めない
        let mut d = Session::new(&dpriv, &other, PRO).unwrap();
        assert!(pc(&ppriv, PRO).read_message(&d.first().unwrap(), &mut buf).is_err());
        // 前置き（接続・端末・PC の番号）が違う：PC は 1 通目を読めない
        let mut d = Session::new(&dpriv, &ppub, b"uc-remote-noise-v1\0conn\0device\0other-pc").unwrap();
        assert!(pc(&ppriv, PRO).read_message(&d.first().unwrap(), &mut buf).is_err());
        // 別の PC が返事をした：端末は読めず、閉じる
        let mut d = Session::new(&dpriv, &ppub, PRO).unwrap();
        let m1 = d.first().unwrap();
        let mut real = pc(&ppriv, PRO);
        real.read_message(&m1, &mut buf).unwrap();
        let n = real.write_message(&[], &mut buf).unwrap();
        let mut bad = buf[..n].to_vec();
        let last = bad.len() - 1;
        bad[last] ^= 1;
        assert_eq!(d.finish(&bad), Err(Fail::Handshake));
        assert_eq!(d.finish(&buf[..n]), Err(Fail::State), "失敗した握手はやり直せない（つなぎ直す）");
    }

    #[test]
    fn 使う順番と大きさを守らせる() {
        let (dpriv, _) = generate().unwrap();
        let (_, ppub) = generate().unwrap();
        assert_eq!(Session::new(&dpriv[..31], &ppub, PRO).err(), Some(Fail::Key));
        assert_eq!(Session::new(&dpriv, &ppub[..31], PRO).err(), Some(Fail::Key));
        let mut d = Session::new(&dpriv, &ppub, PRO).unwrap();
        assert_eq!(d.seal(b"x"), Err(Fail::State), "握手の前は送れない");
        assert_eq!(d.open(&[0u8; 32]), Err(Fail::State));
        let mut d = Session::new(&dpriv, &ppub, PRO).unwrap();
        d.first().unwrap();
        assert_eq!(d.first(), Err(Fail::State), "1 通目は 1 回だけ");
        let (mut d, _, _) = pair();
        assert_eq!(d.seal(&vec![0u8; MAX_PLAIN + 1]), Err(Fail::TooBig));
        assert!(d.ready(), "大きすぎる平文を断っても、接続は続く");
        assert_eq!(d.seal(&vec![0u8; MAX_PLAIN]).unwrap().len(), MAX_PLAIN + TAG_LEN);
        assert_eq!(d.open(&vec![0u8; MAX_PLAIN + TAG_LEN + 1]), Err(Fail::TooBig));
        assert!(!d.ready(), "大きすぎる暗号文を受けたら閉じる（PC 側と同じ）");
    }

    #[test]
    fn 鍵は毎回違い_握手の_1_通目も毎回違う() {
        let (a, ap) = generate().unwrap();
        let (b, bp) = generate().unwrap();
        assert_ne!(*a, *b);
        assert_ne!(ap, bp);
        let first = |_: u8| Session::new(&a, &bp, PRO).unwrap().first().unwrap();
        assert_ne!(first(0), first(1), "使い捨ての鍵は握手のたびに作る");
    }

    #[test]
    fn 型と部品は_pc_側と同じ() {
        // PC 側（src-tauri）の Cargo.toml の snow の行と、型の名前が同じこと
        let ours = include_str!("../Cargo.toml");
        let theirs = include_str!("../../../../src-tauri/Cargo.toml");
        let line = |t: &str| t.lines().find(|l| l.starts_with("snow = ")).map(str::to_string).expect("snow の行");
        assert_eq!(line(ours), line(theirs));
        let noise = include_str!("../../../../src-tauri/src/remote_relay/noise.rs");
        assert!(noise.contains(&format!("pub const NOISE_PARAMS: &str = \"{NOISE_PARAMS}\";")));
    }

    #[test]
    fn 暗号の部品の版は_pc_側の_cargo_lock_と同じ() {
        // snow と、snow が使う暗号の部品（握手の計算・暗号化・ハッシュ・乱数）は、PC 側と同じ版でそろえる
        fn versions(lock: &str, name: &str) -> Vec<String> {
            let lock = lock.replace("\r\n", "\n");
            let mut v: Vec<String> = lock
                .split("\n[[package]]\n")
                .filter(|b| b.starts_with(&format!("name = \"{name}\"\n")))
                .filter_map(|b| b.lines().find_map(|l| l.strip_prefix("version = \"")).map(|l| l.trim_end_matches('"').to_string()))
                .collect();
            v.sort();
            v
        }
        let ours = include_str!("../Cargo.lock");
        let theirs = include_str!("../../../../src-tauri/Cargo.lock");
        for name in ["snow", "chacha20poly1305", "chacha20", "poly1305", "curve25519-dalek", "blake2", "subtle"] {
            let o = versions(ours, name);
            assert_eq!(o.len(), 1, "{name}");
            assert!(versions(theirs, name).contains(&o[0]), "{name} {o:?}");
        }
        // 乱数（getrandom）は、snow が使う 0.4 の系統が PC 側にもあること
        let g: Vec<String> = versions(ours, "getrandom").into_iter().filter(|v| v.starts_with("0.4.")).collect();
        assert_eq!(g.len(), 1);
        assert!(versions(theirs, "getrandom").contains(&g[0]), "getrandom {g:?}");
    }
}
