//! 端末との暗号の線。Noise_IK_25519_ChaChaPoly_BLAKE2s を snow の公開 API のまま使う（方式は自分で作らない）。
//!
//! - 端末が initiator（登録のときに PC の静的公開鍵を知っている）。PC は responder。
//! - prologue＝`uc-remote-noise-v1` 0 接続番号 0 端末の番号 0 PC の番号。中継が PC に伝えた接続番号・端末の番号と、
//!   端末が思っているものが違えば握手が通らない（握手の1通目を別の接続へ流し直しても通らない）。
//! - 握手で受けた端末の静的鍵は、呼び出し側が渡す照合（登録済みの鍵か）に通す。
//! - 握手のあとは snow の transport mode（暗黙の nonce）。1通でも落ちる・書き換わる・流し直されると復号に失敗する。
//!   失敗したら、呼び出し側がその接続を閉じる（この型は失敗を返すだけで、中身は使わない）。
//! - 平文は 16KB まで。超えるものは暗号化する前に断る。

use super::protocol::{ConnId, DeviceId, PcId, MAX_FRAME_BYTES};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub const NOISE_PARAMS: &str = "Noise_IK_25519_ChaChaPoly_BLAKE2s";
pub const PROLOGUE_TAG: &[u8] = b"uc-remote-noise-v1";
/// ChaChaPoly の印の長さ。
pub const TAG_LEN: usize = 16;
/// Noise の1通の上限。
pub const NOISE_MAX: usize = 65535;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoiseFail {
    /// 握手が通らない（prologue の食い違い・形が違う・相手の鍵が違う）
    Handshake,
    /// 握手で受けた静的鍵が登録と違う
    NotRegistered,
    /// 復号に失敗した（落とし・書き換え・流し直し・順番の入れ替え）
    Decrypt,
    /// 平文が 16KB を超える（暗号化しない）
    TooBig,
    /// 握手が終わる前に暗号文が来た・終わったあとに握手が来た
    State,
}

/// 端末の番号＝静的公開鍵（32バイト）の SHA-256 を base64url（パディングなし）にしたもの。
pub fn device_id_for(public: &[u8]) -> Option<DeviceId> {
    if public.len() != 32 {
        return None;
    }
    DeviceId::parse(&URL_SAFE_NO_PAD.encode(Sha256::digest(public)))
}

pub fn prologue(conn: &ConnId, device: &DeviceId, pc: &PcId) -> Vec<u8> {
    let mut t = PROLOGUE_TAG.to_vec();
    for part in [conn.as_str(), device.as_str(), pc.as_str()] {
        t.push(0);
        t.extend_from_slice(part.as_bytes());
    }
    t
}

fn params() -> snow::params::NoiseParams {
    // 定数なので失敗しない（失敗したら snow の機能の絞り方が間違っている）
    NOISE_PARAMS.parse().expect("Noise の型")
}

/// PC の静的鍵。秘密鍵は落とすときに消す。置き場は `keystore`（ここでは保存しない）。
pub struct PcKeys {
    public: [u8; 32],
    private: Zeroizing<Vec<u8>>,
}

impl PcKeys {
    pub fn generate() -> Result<Self, NoiseFail> {
        let kp = snow::Builder::new(params()).generate_keypair().map_err(|_| NoiseFail::State)?;
        let public: [u8; 32] = kp.public.as_slice().try_into().map_err(|_| NoiseFail::State)?;
        Ok(Self { public, private: Zeroizing::new(kp.private) })
    }

    /// 置き場から読んだ秘密鍵で作り直す。公開鍵は snow の同じ道具で出す（長さが違えば受け付けない）。
    pub fn from_private(private: Zeroizing<Vec<u8>>) -> Result<Self, NoiseFail> {
        use snow::resolvers::{CryptoResolver, DefaultResolver};
        let mut dh = DefaultResolver.resolve_dh(&params().dh).ok_or(NoiseFail::State)?;
        if private.len() != dh.priv_len() {
            return Err(NoiseFail::State);
        }
        dh.set(&private);
        let public: [u8; 32] = dh.pubkey().try_into().map_err(|_| NoiseFail::State)?;
        Ok(Self { public, private })
    }

    pub fn public(&self) -> &[u8; 32] {
        &self.public
    }

    /// 置き場へ渡すためだけに使う（記録・画面・開発用の情報には出さない）。
    pub(super) fn private(&self) -> &[u8] {
        &self.private
    }
}

enum Phase {
    Handshake(Box<snow::HandshakeState>),
    Transport(Box<snow::TransportState>),
    Closed,
}

/// PC 側（responder）の1本の線。
pub struct ResponderLink {
    phase: Phase,
}

impl ResponderLink {
    pub fn new(keys: &PcKeys, prologue: &[u8]) -> Result<Self, NoiseFail> {
        let hs = snow::Builder::new(params())
            .local_private_key(&keys.private)
            .and_then(|b| b.prologue(prologue))
            .and_then(|b| b.build_responder())
            .map_err(|_| NoiseFail::State)?;
        Ok(Self { phase: Phase::Handshake(Box::new(hs)) })
    }

    pub fn is_transport(&self) -> bool {
        matches!(self.phase, Phase::Transport(_))
    }

    /// 握手の1通を読む。相手の静的鍵が分かった時点で `registered` に通し、違えば失敗。
    /// 返り値＝返す1通（IK では responder が2通目を返して握手が終わる）。
    pub fn on_handshake(&mut self, msg: &[u8], registered: impl Fn(&[u8]) -> bool) -> Result<Option<Vec<u8>>, NoiseFail> {
        let Phase::Handshake(hs) = &mut self.phase else {
            self.phase = Phase::Closed;
            return Err(NoiseFail::State);
        };
        let mut buf = vec![0u8; NOISE_MAX];
        if hs.read_message(msg, &mut buf).is_err() {
            self.phase = Phase::Closed;
            return Err(NoiseFail::Handshake);
        }
        let ok = hs.get_remote_static().map(&registered).unwrap_or(false);
        if !ok {
            self.phase = Phase::Closed;
            return Err(NoiseFail::NotRegistered);
        }
        let mut reply = None;
        if !hs.is_handshake_finished() && hs.is_my_turn() {
            let n = hs.write_message(&[], &mut buf).map_err(|_| NoiseFail::Handshake)?;
            reply = Some(buf[..n].to_vec());
        }
        if hs.is_handshake_finished() {
            let Phase::Handshake(hs) = std::mem::replace(&mut self.phase, Phase::Closed) else { unreachable!() };
            let t = hs.into_transport_mode().map_err(|_| NoiseFail::Handshake)?;
            self.phase = Phase::Transport(Box::new(t));
        }
        Ok(reply)
    }

    /// 暗号文を開く。失敗したら線を閉じた状態にする（以後は使えない）。
    pub fn open(&mut self, ct: &[u8]) -> Result<Vec<u8>, NoiseFail> {
        let Phase::Transport(t) = &mut self.phase else {
            self.phase = Phase::Closed;
            return Err(NoiseFail::State);
        };
        if ct.len() > MAX_FRAME_BYTES + TAG_LEN {
            self.phase = Phase::Closed;
            return Err(NoiseFail::TooBig);
        }
        let mut buf = vec![0u8; ct.len()];
        match t.read_message(ct, &mut buf) {
            Ok(n) => {
                buf.truncate(n);
                Ok(buf)
            }
            Err(_) => {
                self.phase = Phase::Closed;
                Err(NoiseFail::Decrypt)
            }
        }
    }

    /// 平文を暗号化する。16KB を超えるものは暗号化しない。
    pub fn seal(&mut self, pt: &[u8]) -> Result<Vec<u8>, NoiseFail> {
        if pt.len() > MAX_FRAME_BYTES {
            return Err(NoiseFail::TooBig);
        }
        let Phase::Transport(t) = &mut self.phase else { return Err(NoiseFail::State) };
        let mut buf = vec![0u8; pt.len() + TAG_LEN];
        let n = t.write_message(pt, &mut buf).map_err(|_| NoiseFail::State)?;
        buf.truncate(n);
        Ok(buf)
    }
}
