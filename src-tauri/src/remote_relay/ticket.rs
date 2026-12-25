//! 札と、本人の部屋の知らせの署名を PC が自分で確かめる（段2）。
//!
//! - 形は JWS compact（RFC 7515）＋ EdDSA/Ed25519（RFC 8037）。管理（本番では UNIHUB の側）が署名し、PC は検証だけをする。
//!   検証は `ring` の Ed25519 を使い、暗号の方式は自分で作らない。
//! - header の `alg` は "EdDSA" だけ・`typ` は決めた値（札＝"uc-ticket"、本人の部屋の知らせ＝"uc-owner"）だけ・
//!   `kid` は信頼の一覧（JWKS）にあるものだけを受ける。札を知らせとして、知らせを札として使うことはできない。
//! - 信頼の一覧は中継から受け取らない（中継が鍵を差し込めると、確かめが意味を失う）。本体が UNIHUB との別の線で受けて渡す。
//! - 札・鍵の値は記録・画面・ログに出さない。
//!
//! 共通の試験ベクトル：`scripts/remote-relay/ticket-vectors.json`（Node が作り、Node と Rust の両方の試験が読む）。

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde_json::Value;
use std::collections::HashMap;

pub const TICKET_TYP: &str = "uc-ticket";
pub const OWNER_TYP: &str = "uc-owner";
const ALG: &str = "EdDSA";
/// 札・知らせの文字数の上限（形を確かめる前に断る）
pub const MAX_TOKEN: usize = 2048;
/// JavaScript の安全な整数の上限（中継・管理と同じ範囲だけを受ける）
const MAX_SAFE: u64 = 9_007_199_254_740_991;

/// 信頼する鍵の一覧（kid → Ed25519 の公開鍵）。
#[derive(Clone, Default)]
pub struct Trust {
    keys: HashMap<String, [u8; 32]>,
}

impl Trust {
    /// JWKS から作る。形の違う鍵（OKP/Ed25519 でない・alg が EdDSA でない・kid が無い・x が 32 バイトでない）と、
    /// 同じ kid が2つある鍵は入れない。
    pub fn from_jwks(v: &Value) -> Trust {
        let mut keys = HashMap::new();
        let mut dup = std::collections::HashSet::new();
        for k in v.get("keys").and_then(Value::as_array).into_iter().flatten() {
            let s = |name: &str| k.get(name).and_then(Value::as_str);
            if s("kty") != Some("OKP") || s("crv") != Some("Ed25519") {
                continue;
            }
            if k.get("alg").is_some() && s("alg") != Some(ALG) {
                continue;
            }
            let Some(kid) = s("kid").filter(|k| !k.is_empty()) else { continue };
            let Some(x) = s("x").and_then(|x| URL_SAFE_NO_PAD.decode(x).ok()).and_then(|b| <[u8; 32]>::try_from(b.as_slice()).ok()) else {
                continue;
            };
            if keys.insert(kid.to_string(), x).is_some() {
                dup.insert(kid.to_string());
            }
        }
        for kid in dup {
            keys.remove(&kid);
        }
        Trust { keys }
    }
    pub fn len(&self) -> usize {
        self.keys.len()
    }
    pub fn is_empty(&self) -> bool {
        self.keys.is_empty()
    }
}

/// 署名を確かめ、中身（payload）を返す。None＝形・署名・型・kid のどれかが違う。
pub fn verify_jws(trust: &Trust, token: &str, typ: &str) -> Option<Value> {
    if token.len() > MAX_TOKEN {
        return None;
    }
    let mut parts = token.split('.');
    let (h, p, s) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || h.is_empty() || p.is_empty() || s.is_empty() {
        return None;
    }
    let header: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(h).ok()?).ok()?;
    if header.get("alg").and_then(Value::as_str) != Some(ALG) || header.get("typ").and_then(Value::as_str) != Some(typ) {
        return None;
    }
    let key = trust.keys.get(header.get("kid").and_then(Value::as_str)?)?;
    let sig = URL_SAFE_NO_PAD.decode(s).ok()?;
    if sig.len() != 64 {
        return None;
    }
    let input = format!("{h}.{p}");
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, key).verify(input.as_bytes(), &sig).ok()?;
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(p).ok()?).ok()
}

/// 札の中身。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Claims {
    pub pc: String,
    pub relay: String,
    pub device: String,
    pub gen: u64,
    /// 期限（UNIX 時刻のミリ秒）
    pub exp_ms: i64,
    /// "pc"＝PC 用の札。端末の札は None
    pub role: Option<String>,
}

/// 札を断った理由（中継と同じ言葉）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    BadTicket,
    WrongRelay,
    Expired,
    OldGen,
}

impl Why {
    pub fn as_str(self) -> &'static str {
        match self {
            Why::BadTicket => "bad_ticket",
            Why::WrongRelay => "wrong_relay",
            Why::Expired => "expired",
            Why::OldGen => "old_gen",
        }
    }
}

fn safe_int(v: Option<&Value>) -> Option<i64> {
    let v = v?;
    let n = v.as_i64()?;
    (n.unsigned_abs() <= MAX_SAFE).then_some(n)
}

/// 札を確かめる（中継の `verifyTicket` と同じ順と同じ理由）。
pub fn verify_ticket(trust: &Trust, ticket: &str, now_ms: u64, relay: &str, gen: u64) -> Result<Claims, Why> {
    let c = verify_jws(trust, ticket, TICKET_TYP).ok_or(Why::BadTicket)?;
    let s = |name: &str| c.get(name).and_then(Value::as_str).map(str::to_string);
    let (Some(pc), Some(device), Some(rel)) = (s("pc"), s("device"), s("relay")) else { return Err(Why::BadTicket) };
    let Some(g) = safe_int(c.get("gen")).filter(|g| *g >= 0) else { return Err(Why::BadTicket) };
    let Some(exp_ms) = safe_int(c.get("exp")) else { return Err(Why::BadTicket) };
    let role = match c.get("role") {
        None => None,
        Some(Value::String(r)) => Some(r.clone()),
        Some(_) => return Err(Why::BadTicket),
    };
    if rel != relay {
        return Err(Why::WrongRelay);
    }
    if exp_ms <= now_ms.min(i64::MAX as u64) as i64 {
        return Err(Why::Expired);
    }
    if (g as u64) < gen {
        return Err(Why::OldGen);
    }
    Ok(Claims { pc, relay: rel, device, gen: g as u64, exp_ms, role })
}

/// 本人の部屋の知らせの中身（署名の中身。外側の値は使わない）。pc が自分でなければ None。
pub fn verify_owner(trust: &Trust, jws: Option<&str>, pc: &str) -> Option<Value> {
    let v = verify_jws(trust, jws?, OWNER_TYP)?;
    (v.get("pc").and_then(Value::as_str) == Some(pc)).then_some(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vectors() -> Value {
        serde_json::from_str(include_str!("../../../scripts/remote-relay/ticket-vectors.json")).unwrap()
    }

    #[test]
    fn the_shared_vectors_pass_and_fail_the_same_way_as_node() {
        let v = vectors();
        let trust = Trust::from_jwks(&v["jwks"]);
        assert_eq!(trust.len(), 1);
        let now = v["now"].as_u64().unwrap();
        let relay = v["relay"].as_str().unwrap();
        let gen = v["gen"].as_u64().unwrap();
        let cases = v["cases"].as_array().unwrap();
        assert!(cases.len() >= 15);
        for c in cases {
            let name = c["name"].as_str().unwrap();
            let got = match verify_ticket(&trust, c["ticket"].as_str().unwrap(), now, relay, gen) {
                Ok(claims) => {
                    assert_eq!(claims.role.as_deref(), c.get("role").and_then(Value::as_str), "{name}");
                    "ok"
                }
                Err(w) => w.as_str(),
            };
            assert_eq!(got, c["want"].as_str().unwrap(), "{name}");
        }
        for c in v["owner"].as_array().unwrap() {
            let name = c["name"].as_str().unwrap();
            let got = verify_owner(&trust, c["jws"].as_str(), "pc-1").is_some();
            assert_eq!(got, c["want"] == "ok", "{name}");
            // 自分でない PC 宛ての知らせは受けない
            assert!(verify_owner(&trust, c["jws"].as_str(), "pc-2").is_none(), "{name}");
        }
        assert!(verify_owner(&trust, None, "pc-1").is_none(), "署名の無い知らせは受けない");
    }

    #[test]
    fn keys_of_the_wrong_shape_or_with_a_duplicate_kid_are_not_trusted() {
        let v = vectors();
        let k = v["jwks"]["keys"][0].clone();
        let with = |f: &dyn Fn(&mut Value)| {
            let mut x = k.clone();
            f(&mut x);
            Trust::from_jwks(&serde_json::json!({ "keys": [x] })).len()
        };
        assert_eq!(with(&|_| {}), 1);
        assert_eq!(with(&|x| x["crv"] = "X25519".into()), 0);
        assert_eq!(with(&|x| x["kty"] = "EC".into()), 0);
        assert_eq!(with(&|x| x["alg"] = "ES256".into()), 0);
        assert_eq!(with(&|x| x["kid"] = "".into()), 0);
        assert_eq!(with(&|x| x["x"] = "AAAA".into()), 0);
        assert_eq!(Trust::from_jwks(&serde_json::json!({ "keys": [k.clone(), k.clone()] })).len(), 0);
        assert!(Trust::from_jwks(&serde_json::json!({})).is_empty());
        // 信頼の一覧が空なら、正しい札も通らない
        let good = v["cases"][0]["ticket"].as_str().unwrap();
        assert_eq!(verify_ticket(&Trust::default(), good, v["now"].as_u64().unwrap(), "relay-0", 2), Err(Why::BadTicket));
    }
}
