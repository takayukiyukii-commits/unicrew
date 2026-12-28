//! 中継の行き先（wss）の決まり。
//!
//! PC は、決めた名前の範囲（自社のドメイン）の中継にだけ、TLS でつなぐ。行き先の文字列を受け取った所でここを通し、
//! 通ったものだけが `SecureDest` になる（`ws::connect_tls` は `SecureDest` しか受け取らない）。
//! - 形：`wss://<名前>[:<番号>]/pc` だけ。利用者の名前・問い合わせ・かけら・ほかの道は受け付けない
//!   （つなぐときは、その先に自分の PC の番号を付けて `/pc/<PC の番号>` にする。付けるのは `line` で、行き先の文字列には書かせない）
//! - 名前：小文字の英数字と `-` を `.` でつないだもの。数字だけの最後の区切り（IP の番地の形）は受け付けない
//! - 範囲：許可の一覧の名前そのもの、またはその下の名前（`a.example.jp` は `example.jp` の下。`evil-example.jp` は違う）
//! - 配布用の一覧は例外として完全一致かつ標準ポートに限る。
use std::sync::Arc;
use tokio_rustls::rustls::pki_types::pem::PemObject;
use tokio_rustls::rustls::pki_types::CertificateDer;
use tokio_rustls::rustls::{ClientConfig, RootCertStore};

/// 配布版が接続する中継。
pub const RELAY_HOSTS: &[&str] = &["relay.zuboland.jp"];

/// 決まりを通った行き先。中身はここでしか作れない。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SecureDest {
    host: String,
    port: u16,
}

impl SecureDest {
    pub fn host(&self) -> &str {
        &self.host
    }
    pub fn port(&self) -> u16 {
        self.port
    }
}

fn label_ok(l: &str) -> bool {
    !l.is_empty()
        && l.len() <= 63
        && l.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !l.starts_with('-')
        && !l.ends_with('-')
}

fn host_ok(h: &str) -> bool {
    h.len() <= 253 && h.split('.').all(label_ok) && h.rsplit('.').next().is_some_and(|last| !last.bytes().all(|b| b.is_ascii_digit()))
}

fn in_range(host: &str, allow: &[&str]) -> bool {
    allow.iter().any(|a| host_ok(a) && (host == *a || host.strip_suffix(a).is_some_and(|rest| rest.ends_with('.'))))
}

/// 行き先を読む。形・名前・範囲のどれかが合わなければ None。
pub fn parse_wss(url: &str, allow: &[&str]) -> Option<SecureDest> {
    let rest = url.strip_prefix("wss://")?.strip_suffix("/pc")?;
    let (host, port) = match rest.split_once(':') {
        None => (rest, 443u16),
        Some((h, p)) => {
            if p.is_empty() || p.len() > 5 || p.starts_with('0') || !p.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            (h, p.parse().ok()?)
        }
    };
    if allow == RELAY_HOSTS && (port != 443 || !allow.contains(&host)) { return None; }
    (host_ok(host) && in_range(host, allow)).then(|| SecureDest { host: host.to_string(), port })
}

/// 信頼する証明書（PEM）だけを入れた TLS の設定を作る。読める証明書が1つも無ければ None。
/// 暗号は rustls の既定（aws-lc-rs）のまま。TLS 1.2 と 1.3。
pub fn tls_config(roots_pem: &[u8]) -> Option<Arc<ClientConfig>> {
    let mut roots = RootCertStore::empty();
    for c in CertificateDer::pem_slice_iter(roots_pem) {
        roots.add(c.ok()?).ok()?;
    }
    if roots.is_empty() {
        return None;
    }
    with_roots(roots)
}

/// 管理の返事から追加の証明書を受け取らない。信頼元の読み込みは rustls-native-certs に任せる。
pub fn system_tls_config() -> Option<Arc<ClientConfig>> {
    let loaded = rustls_native_certs::load_native_certs();
    let mut roots = RootCertStore::empty();
    roots.add_parsable_certificates(loaded.certs);
    if roots.is_empty() {
        return None;
    }
    with_roots(roots)
}

fn with_roots(roots: RootCertStore) -> Option<Arc<ClientConfig>> {
    let provider = Arc::new(tokio_rustls::rustls::crypto::aws_lc_rs::default_provider());
    let cfg = ClientConfig::builder_with_provider(provider).with_safe_default_protocol_versions().ok()?.with_root_certificates(roots).with_no_client_auth();
    Some(Arc::new(cfg))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALLOW: &[&str] = &["relay.example.jp", "localhost"];

    #[test]
    fn 決めた名前とその下の名前だけを受け付ける() {
        let d = parse_wss("wss://relay.example.jp/pc", ALLOW).unwrap();
        assert_eq!((d.host(), d.port()), ("relay.example.jp", 443));
        let d = parse_wss("wss://tokyo-1.relay.example.jp:8443/pc", ALLOW).unwrap();
        assert_eq!((d.host(), d.port()), ("tokyo-1.relay.example.jp", 8443));
        assert!(parse_wss("wss://localhost:9000/pc", ALLOW).is_some());
        // 似た名前・上の名前・別の名前
        for bad in [
            "wss://evilrelay.example.jp/pc",
            "wss://example.jp/pc",
            "wss://relay.example.jp.evil.test/pc",
            "wss://relay.example.jp-evil.test/pc",
            "wss://xrelay.example.jp/pc",
            "wss://evil.test/pc",
        ] {
            assert!(parse_wss(bad, ALLOW).is_none(), "{bad}");
        }
    }

    #[test]
    fn 形の違う行き先は受け付けない() {
        for bad in [
            "ws://relay.example.jp/pc",
            "https://relay.example.jp/pc",
            "wss://relay.example.jp",
            "wss://relay.example.jp/",
            "wss://relay.example.jp/device",
            "wss://relay.example.jp/pc/",
            "wss://relay.example.jp/pc?x=1",
            "wss://relay.example.jp/pc#x",
            "wss://user@relay.example.jp/pc",
            "wss://user:pw@relay.example.jp/pc",
            "wss://relay.example.jp:/pc",
            "wss://relay.example.jp:0/pc",
            "wss://relay.example.jp:08443/pc",
            "wss://relay.example.jp:65536/pc",
            "wss://relay.example.jp:84a3/pc",
            "wss://relay.example.jp:1:2/pc",
            "wss://Relay.example.jp/pc",
            "wss://relay.example.jp./pc",
            "wss://.relay.example.jp/pc",
            "wss://a..relay.example.jp/pc",
            "wss://-a.relay.example.jp/pc",
            "wss://a-.relay.example.jp/pc",
            "wss://a_b.relay.example.jp/pc",
            "wss://a b.relay.example.jp/pc",
            "wss://a/b.relay.example.jp/pc",
            "wss://xn--.relay.example.jp/../pc",
            "wss://[::1]/pc",
            "wss://127.0.0.1/pc",
            "wss:///pc",
            " wss://relay.example.jp/pc",
            "wss://relay.example.jp/pc ",
            "",
        ] {
            assert!(parse_wss(bad, ALLOW).is_none(), "{bad:?}");
        }
        let long = format!("wss://{}.relay.example.jp/pc", "a".repeat(64));
        assert!(parse_wss(&long, ALLOW).is_none());
    }

    #[test]
    fn 番地の形の名前は_許可の一覧にあっても受け付けない() {
        assert!(parse_wss("wss://127.0.0.1:9000/pc", &["127.0.0.1"]).is_none());
        assert!(parse_wss("wss://10.0.0.1/pc", &["0.0.1", "1"]).is_none());
    }

    #[test]
    fn production_is_one_exact_origin() {
        assert!(parse_wss("wss://relay.zuboland.jp/pc",RELAY_HOSTS).is_some());
        for bad in ["a.relay.zuboland.jp","relay.zuboland.jp.evil.test","evilrelay.zuboland.jp","zuboland.jp","relay.zuboland.jp:8443"] {
            assert!(parse_wss(&format!("wss://{bad}/pc"),RELAY_HOSTS).is_none());
        }
        assert!(parse_wss("wss://relay.example.jp/pc", RELAY_HOSTS).is_none());
        assert!(parse_wss("wss://localhost/pc", RELAY_HOSTS).is_none());
    }

    #[test]
    fn 証明書の無い_読めない入力からは設定を作らない() {
        assert!(tls_config(b"").is_none());
        assert!(tls_config(b"not a pem").is_none());
        assert!(tls_config(b"-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n").is_none());
    }
}
