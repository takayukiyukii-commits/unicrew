//! 相手の端末との一時鍵。秘密鍵・平文はUNIHUBの管理口にも渡さない。
use super::{Access, LinkResult, DENIED};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use ring::{aead, agreement, hkdf, rand::SystemRandom};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub(crate) fn random() -> LinkResult<String> {
    let mut bytes = Zeroizing::new([0u8; 32]);
    getrandom::fill(bytes.as_mut()).map_err(|_| DENIED)?;
    Ok(B64.encode(bytes.as_slice()))
}

pub struct Handshake(agreement::EphemeralPrivateKey);
impl Handshake {
    pub fn new() -> LinkResult<(Self, String)> {
        let key =
            agreement::EphemeralPrivateKey::generate(&agreement::ECDH_P256, &SystemRandom::new())
                .map_err(|_| DENIED)?;
        let public = key.compute_public_key().map_err(|_| DENIED)?;
        Ok((Self(key), B64.encode(public.as_ref())))
    }

    pub fn finish(
        self,
        peer: &str,
        grant: &str,
        generation: &str,
        access: Access,
    ) -> LinkResult<Channel> {
        if !super::valid_id(grant) || !super::valid_id(generation) || peer.len() != 87 {
            return Err(DENIED);
        }
        let bytes = B64.decode(peer).map_err(|_| DENIED)?;
        let other = agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, bytes);
        agreement::agree_ephemeral(self.0, &other, |secret| {
            Channel::derive(secret, grant, generation, access)
        })
        .map_err(|_| DENIED)?
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Packet {
    pub id: String,
    pub seq: u32,
    pub content: String,
}

pub struct Channel {
    id: String,
    key: aead::LessSafeKey,
    counter: u32,
    pending: Option<u32>,
}
fn nonce(seq: u32, reply: bool) -> aead::Nonce {
    let mut bytes = [0; 12];
    bytes[3] = u8::from(reply);
    bytes[8..].copy_from_slice(&seq.to_be_bytes());
    aead::Nonce::assume_unique_for_key(bytes)
}
impl Channel {
    fn derive(secret: &[u8], grant: &str, generation: &str, access: Access) -> LinkResult<Self> {
        let salt = hkdf::Salt::new(hkdf::HKDF_SHA256, grant.as_bytes());
        let prk = salt.extract(secret);
        let info = format!("UNICREW/v1/{generation}/{}", access.label());
        let mut bytes = Zeroizing::new([0u8; 32]);
        prk.expand(&[info.as_bytes()], &aead::AES_256_GCM)
            .map_err(|_| DENIED)?
            .fill(bytes.as_mut())
            .map_err(|_| DENIED)?;
        let key =
            aead::UnboundKey::new(&aead::AES_256_GCM, bytes.as_slice()).map_err(|_| DENIED)?;
        Ok(Self {
            id: grant.to_owned(),
            key: aead::LessSafeKey::new(key),
            counter: 0,
            pending: None,
        })
    }
    fn seal(&self, seq: u32, reply: bool, mut data: Vec<u8>) -> LinkResult<Packet> {
        self.key
            .seal_in_place_append_tag(
                nonce(seq, reply),
                aead::Aad::from(self.id.as_bytes()),
                &mut data,
            )
            .map_err(|_| DENIED)?;
        Ok(Packet {
            id: self.id.clone(),
            seq,
            content: B64.encode(data),
        })
    }
    fn open(&self, packet: Packet, reply: bool) -> LinkResult<Vec<u8>> {
        if packet.id != self.id || packet.content.len() > 768 * 1024 {
            return Err(DENIED);
        }
        let mut buf = B64.decode(packet.content).map_err(|_| DENIED)?;
        let size = self
            .key
            .open_in_place(
                nonce(packet.seq, reply),
                aead::Aad::from(self.id.as_bytes()),
                &mut buf,
            )
            .map_err(|_| DENIED)?
            .len();
        buf.truncate(size);
        Ok(buf)
    }
    // 通信失敗時も同じ番号で別の内容を送らない。再試行は利用者が判断する。
    pub(super) fn request(&mut self, data: Vec<u8>) -> LinkResult<Packet> {
        self.counter = self.counter.checked_add(1).ok_or(DENIED)?;
        self.seal(self.counter, false, data)
    }
    pub(super) fn receive(&self, response: Packet) -> LinkResult<Vec<u8>> {
        if response.seq == 0 || self.counter != response.seq {
            return Err(DENIED);
        }
        self.open(response, true)
    }
    pub(super) fn verify(&mut self, packet: Packet) -> LinkResult<Vec<u8>> {
        if packet.seq <= self.counter {
            return Err(DENIED);
        }
        let seq = packet.seq;
        let data = self.open(packet, false)?;
        self.counter = seq;
        self.pending = Some(seq);
        Ok(data)
    }
    pub(super) fn reply(&mut self, seq: u32, data: Vec<u8>) -> LinkResult<Packet> {
        if self.pending != Some(seq) {
            return Err(DENIED);
        }
        self.pending = None;
        self.seal(seq, true, data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "45a852ee-a490-4fb1-89a8-e2ab3646b451";
    const SCOPE: &str = "f306e87a-446f-40f0-aef7-39784083c5c9";
    #[test]
    fn grant_is_single_use_and_bound_to_the_channel() {
        let (a, x) = Handshake::new().unwrap();
        let (b, y) = Handshake::new().unwrap();
        let mut viewer = a.finish(&y, ID, SCOPE, Access::View).unwrap();
        let mut host = b.finish(&x, ID, SCOPE, Access::View).unwrap();
        let p = viewer.request(b"view".to_vec()).unwrap();
        let duplicate = serde_json::to_vec(&p).unwrap();
        assert_eq!(host.verify(p).unwrap(), b"view");
        assert!(host
            .verify(serde_json::from_slice(&duplicate).unwrap())
            .is_err());
        let reply = host.reply(1, b"answer".to_vec()).unwrap();
        assert!(host.reply(1, b"second".to_vec()).is_err());
        assert_eq!(viewer.receive(reply).unwrap(), b"answer");
        let mut p = viewer.request(b"view".to_vec()).unwrap();
        p.seq = 3;
        assert!(host.verify(p).is_err());
        assert!(host.reply(3, vec![]).is_err());
        assert!(host.verify(viewer.request(vec![]).unwrap()).is_ok());
    }
    #[test]
    fn no_reuse_for_changed_scope_or_permissions() {
        for (id, generation, access) in [
            (SCOPE, SCOPE, Access::View),
            (ID, ID, Access::View),
            (ID, SCOPE, Access::Control),
        ] {
            let (a, x) = Handshake::new().unwrap();
            let (b, y) = Handshake::new().unwrap();
            let mut viewer = a.finish(&y, ID, SCOPE, Access::View).unwrap();
            let mut host = b.finish(&x, id, generation, access).unwrap();
            assert!(host.verify(viewer.request(vec![]).unwrap()).is_err());
        }
    }
}
