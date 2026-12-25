//! 信頼の一覧（札の署名を確かめる鍵）と PC の札を、管理（UNIHUB）から HTTP で受け取る口。
//!
//! これまでは、信頼の一覧は起動のときの環境変数だけ、PC の札は手元のファイルだけから受けていた。
//! ここは、決まった間で取りに行き、変わっていれば線へ渡す（`Ctl::Trust`・`Ctl::PcTicket`）。確かめるのは線の側（署名・PC の番号・行き先）。
//! - 行き先：手元（`http://127.0.0.1:<番号>`。開発用の門の内側だけ）か、`dest` の決まりを通った名前への HTTPS だけ
//! - 転送（リダイレクト）は追わない。プロキシは使わない。待つ時間と、受け取る大きさ（64KB）に上限がある
//! - 取れない・形が違う・鍵が1つも読めないときは、何も渡さない（線は前の一覧・前の札のまま動き続ける）
//! - 札・合い言葉は `Zeroizing` で持ち、記録に出さない
//! - 道の名前（`/hub/jwks`・`/hub/pc-ticket`）と、PC が自分を示す方法（`Authorization: Bearer`）は、手元の偽の管理との間の仮の形。
//!   本番の管理の口と、PC のサインインとの結び付けは、まだ決まっていない
use super::dest::SecureDest;
use super::line::{jittered, Ctl};
use super::protocol::PcId;
use super::ticket::Trust;
use serde_json::Value;
use std::net::{SocketAddr, SocketAddrV4};
use std::time::Duration;
use tokio::sync::mpsc;
use zeroize::Zeroizing;

pub const JWKS_PATH: &str = "/hub/jwks";
pub const TICKET_PATH: &str = "/hub/pc-ticket";
/// 1 回の返事の上限（バイト）。
pub const MAX_BODY: usize = 64 * 1024;

#[derive(Clone)]
pub enum FeedBase {
    /// 手元の偽の管理（平文。127.0.0.1 だけ）
    Local(SocketAddrV4),
    /// 決まりを通った名前への HTTPS
    Secure(SecureDest),
}

pub struct FeedConfig {
    pub base: FeedBase,
    pub pc: PcId,
    /// PC が自分を示す合い言葉（無ければ付けない）
    pub token: Option<Zeroizing<String>>,
    /// 取りに行く間（毎回、その半分から全部までに揺らす）
    pub every: Duration,
    /// 1 回の待ち時間の上限
    pub timeout: Duration,
    /// 試験だけ：この証明書だけを信頼する
    roots_pem: Option<Vec<u8>>,
    /// 試験だけ：名前を引かずに、この番地へつなぐ
    at: Option<SocketAddr>,
}

impl FeedConfig {
    pub fn new(base: FeedBase, pc: PcId) -> Self {
        Self { base, pc, token: None, every: Duration::from_secs(60), timeout: Duration::from_secs(10), roots_pem: None, at: None }
    }

    #[cfg(test)]
    pub(crate) fn pinned(mut self, roots_pem: &str, at: SocketAddr) -> Self {
        self.roots_pem = Some(roots_pem.as_bytes().to_vec());
        self.at = Some(at);
        self
    }

    fn url(&self, path: &str) -> Option<String> {
        match &self.base {
            FeedBase::Local(a) => a.ip().is_loopback().then(|| format!("http://{a}{path}")),
            FeedBase::Secure(d) if d.port() == 443 => Some(format!("https://{}{path}", d.host())),
            FeedBase::Secure(d) => Some(format!("https://{}:{}{path}", d.host(), d.port())),
        }
    }
}

/// 取りに行く道具を作る。転送は追わない・プロキシは使わない・HTTPS の行き先では HTTPS だけ。
pub fn client(cfg: &FeedConfig) -> Option<reqwest::Client> {
    let mut b = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).no_proxy().timeout(cfg.timeout).connect_timeout(cfg.timeout);
    if let FeedBase::Secure(d) = &cfg.base {
        b = b.https_only(true);
        if let Some(pem) = &cfg.roots_pem {
            b = b.tls_certs_only(reqwest::Certificate::from_pem_bundle(pem).ok()?);
        }
        if let Some(at) = cfg.at {
            b = b.resolve(d.host(), at);
        }
    }
    b.build().ok()
}

/// 1 つ取る。200 で、上限までの大きさのときだけ中身を返す。
async fn get(client: &reqwest::Client, url: &str, token: Option<&Zeroizing<String>>) -> Option<Zeroizing<Vec<u8>>> {
    let mut req = client.get(url);
    if let Some(t) = token {
        req = req.bearer_auth(t.as_str());
    }
    let mut res = req.send().await.ok()?;
    if res.status() != reqwest::StatusCode::OK || res.content_length().is_some_and(|n| n > MAX_BODY as u64) {
        return None;
    }
    let mut body = Zeroizing::new(Vec::new());
    while let Some(chunk) = res.chunk().await.ok()? {
        if body.len() + chunk.len() > MAX_BODY {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    Some(body)
}

/// 札の形（署名の確かめは線がする。ここでは、札として渡してよい文字と長さだけを見る）。
fn ticket_shape(t: &str) -> bool {
    !t.is_empty() && t.len() <= 2048 && t.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// 1 回で受け取ったもの。取れなかったものは None。
pub struct Fetched {
    /// 信頼の一覧と、その元の文字（前と同じかを見るため）
    pub trust: Option<(Trust, Vec<u8>)>,
    pub ticket: Option<Zeroizing<String>>,
}

pub async fn fetch_once(client: &reqwest::Client, cfg: &FeedConfig) -> Fetched {
    let trust = match cfg.url(JWKS_PATH) {
        None => None,
        Some(url) => get(client, &url, None).await.and_then(|raw| {
            let t = Trust::from_jwks(&serde_json::from_slice::<Value>(&raw).ok()?);
            // 鍵が1つも読めない一覧は受け取らない（空の一覧で、いまの鍵を消さない）
            (!t.is_empty()).then(|| (t, raw.to_vec()))
        }),
    };
    let ticket = match cfg.url(TICKET_PATH) {
        None => None,
        Some(url) => get(client, &format!("{url}?pc={}", cfg.pc.as_str()), cfg.token.as_ref()).await.and_then(|raw| {
            let v: Value = serde_json::from_slice(&raw).ok()?;
            let t = v.get("ticket")?.as_str()?;
            ticket_shape(t).then(|| Zeroizing::new(t.to_string()))
        }),
    };
    Fetched { trust, ticket }
}

fn random_u64() -> u64 {
    let mut b = [0u8; 8];
    match getrandom::fill(&mut b) {
        Ok(()) => u64::from_le_bytes(b),
        Err(_) => 0,
    }
}

/// 決まった間で取りに行き、前と変わったものだけを線へ渡す。信頼の一覧を先に渡す（新しい鍵で署名した札を、線が確かめられるように）。
/// 線が終わったら（受け口が閉じたら）終わる。
pub async fn run(cfg: FeedConfig, line: mpsc::UnboundedSender<Ctl>) {
    let Some(client) = client(&cfg) else { return };
    let mut last_trust: Option<Vec<u8>> = None;
    let mut last_ticket: Option<Zeroizing<String>> = None;
    while !line.is_closed() {
        let got = fetch_once(&client, &cfg).await;
        if let Some((trust, raw)) = got.trust {
            if last_trust.as_deref() != Some(raw.as_slice()) {
                if line.send(Ctl::Trust(trust)).is_err() {
                    return;
                }
                last_trust = Some(raw);
            }
        }
        if let Some(t) = got.ticket {
            if last_ticket.as_ref().map(|l| l.as_str()) != Some(t.as_str()) {
                if line.send(Ctl::PcTicket(t.clone())).is_err() {
                    return;
                }
                last_ticket = Some(t);
            }
        }
        tokio::time::sleep(jittered(cfg.every, random_u64())).await;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::remote_relay::dest::parse_wss;
    use std::net::Ipv4Addr;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

    /// 返事：(状態の番号, 足す頭の行, 中身)
    type Answer = (u16, Vec<(&'static str, String)>, Vec<u8>);
    /// 相手役の決まり：(道と問い合わせ, Authorization の値) → 返事
    type Handler = Arc<dyn Fn(&str, Option<&str>) -> Answer + Send + Sync>;

    async fn serve_one<S: AsyncRead + AsyncWrite + Unpin>(mut s: S, h: Handler) {
        let mut buf = Vec::new();
        loop {
            let mut chunk = [0u8; 1024];
            let Ok(k) = s.read(&mut chunk).await else { return };
            if k == 0 {
                return;
            }
            buf.extend_from_slice(&chunk[..k]);
            if buf.windows(4).any(|x| x == b"\r\n\r\n") {
                break;
            }
        }
        let head = String::from_utf8_lossy(&buf).to_string();
        let target = head.lines().next().and_then(|l| l.split(' ').nth(1)).unwrap_or("").to_string();
        let auth = head.lines().find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("authorization")).map(|(_, v)| v.trim().to_string()));
        let (code, extra, body) = h(&target, auth.as_deref());
        let mut out = format!("HTTP/1.1 {code} X\r\nContent-Length: {}\r\nConnection: close\r\n", body.len());
        for (k, v) in extra {
            out.push_str(&format!("{k}: {v}\r\n"));
        }
        out.push_str("\r\n");
        let _ = s.write_all(out.as_bytes()).await;
        let _ = s.write_all(&body).await;
        let _ = s.flush().await;
        let _ = s.shutdown().await;
    }

    /// 平文の相手役（127.0.0.1）。
    async fn plain_hub(h: Handler) -> u16 {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((s, _)) = l.accept().await {
                tokio::spawn(serve_one(s, h.clone()));
            }
        });
        port
    }

    /// HTTPS の相手役。その場で作った証明書（localhost）を使う。返り値＝(番号, 証明書の PEM)。
    async fn tls_hub(h: Handler) -> (u16, String) {
        let (acceptor, pem) = crate::remote_relay::ws::tests::test_acceptor(&["localhost"]);
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((s, _)) = l.accept().await {
                let (acceptor, h) = (acceptor.clone(), h.clone());
                tokio::spawn(async move {
                    if let Ok(s) = acceptor.accept(s).await {
                        serve_one(s, h).await;
                    }
                });
            }
        });
        (port, pem)
    }

    fn jwks(kid: &str) -> Vec<u8> {
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use base64::Engine;
        serde_json::json!({ "keys": [{ "kty": "OKP", "crv": "Ed25519", "alg": "EdDSA", "kid": kid, "x": URL_SAFE_NO_PAD.encode([7u8; 32]) }] }).to_string().into_bytes()
    }

    fn padded(mut body: Vec<u8>) -> Vec<u8> {
        body.resize(MAX_BODY + 1, b' ');
        body
    }

    fn ticket_body(t: &str) -> Vec<u8> {
        serde_json::json!({ "ticket": t }).to_string().into_bytes()
    }

    /// ふつうの相手役：一覧と札を返す。札は合い言葉が合うときだけ。
    fn good(token: &'static str) -> Handler {
        Arc::new(move |target, auth| match target {
            "/hub/jwks" => (200, vec![], jwks("k1")),
            "/hub/pc-ticket?pc=pc-1" if auth == Some(&format!("Bearer {token}")) => (200, vec![], ticket_body("aaa.bbb.ccc")),
            "/hub/pc-ticket?pc=pc-1" => (401, vec![], vec![]),
            _ => (404, vec![], vec![]),
        })
    }

    fn local(port: u16) -> FeedConfig {
        let mut c = FeedConfig::new(FeedBase::Local(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port)), PcId::parse("pc-1").unwrap());
        c.token = Some(Zeroizing::new("tok".into()));
        c.timeout = Duration::from_secs(5);
        c
    }

    fn secure(port: u16, pem: &str) -> FeedConfig {
        let dest = parse_wss(&format!("wss://localhost:{port}/pc"), &["localhost"]).unwrap();
        let mut c = FeedConfig::new(FeedBase::Secure(dest), PcId::parse("pc-1").unwrap()).pinned(pem, SocketAddr::from(([127, 0, 0, 1], port)));
        c.token = Some(Zeroizing::new("tok".into()));
        c.timeout = Duration::from_secs(5);
        c
    }

    async fn once(cfg: &FeedConfig) -> (bool, Option<String>) {
        let got = fetch_once(&client(cfg).unwrap(), cfg).await;
        (got.trust.is_some(), got.ticket.map(|t| t.as_str().to_string()))
    }

    #[tokio::test]
    async fn 手元の管理から_一覧と札を受け取る() {
        let cfg = local(plain_hub(good("tok")).await);
        assert_eq!(once(&cfg).await, (true, Some("aaa.bbb.ccc".into())));
    }

    #[tokio::test]
    async fn https_の管理から_一覧と札を受け取る() {
        let (port, pem) = tls_hub(good("tok")).await;
        assert_eq!(once(&secure(port, &pem)).await, (true, Some("aaa.bbb.ccc".into())));
    }

    #[tokio::test]
    async fn 信頼していない証明書の管理からは_何も受け取らない() {
        let (port, _pem) = tls_hub(good("tok")).await;
        let (_p2, other) = tls_hub(good("tok")).await;
        assert_eq!(once(&secure(port, &other)).await, (false, None));
    }

    #[tokio::test]
    async fn https_の行き先に_平文の相手がいても受け取らない() {
        let port = plain_hub(good("tok")).await;
        let (_p, pem) = tls_hub(good("tok")).await;
        assert_eq!(once(&secure(port, &pem)).await, (false, None));
    }

    #[tokio::test]
    async fn 合い言葉が違えば_札は受け取らない_一覧は受け取る() {
        let mut cfg = local(plain_hub(good("tok")).await);
        cfg.token = Some(Zeroizing::new("wrong".into()));
        assert_eq!(once(&cfg).await, (true, None));
        cfg.token = None;
        assert_eq!(once(&cfg).await, (true, None));
    }

    #[tokio::test]
    async fn 転送は追わない() {
        // 転送先には、受け取れる中身が置いてある。追えば受け取ってしまう
        let target = plain_hub(Arc::new(|t, _| match t {
            "/stolen-jwks" => (200, vec![], jwks("evil")),
            "/stolen-ticket" => (200, vec![], ticket_body("evil.evil.evil")),
            _ => (404, vec![], vec![]),
        }))
        .await;
        let port = plain_hub(Arc::new(move |t, _| {
            let to = if t.starts_with("/hub/jwks") { "stolen-jwks" } else { "stolen-ticket" };
            (302, vec![("Location", format!("http://127.0.0.1:{target}/{to}"))], vec![])
        }))
        .await;
        assert_eq!(once(&local(port)).await, (false, None));
    }

    #[tokio::test]
    async fn 形の違う返事は受け取らない() {
        let cases: Vec<(&str, Answer, Answer)> = vec![
            ("失敗の番号", (500, vec![], jwks("k1")), (503, vec![], ticket_body("aaa.bbb.ccc"))),
            ("JSON でない", (200, vec![], b"<html>".to_vec()), (200, vec![], b"aaa.bbb.ccc".to_vec())),
            ("鍵が1つも読めない一覧・札が文字でない", (200, vec![], br#"{"keys":[{"kty":"RSA","kid":"k"}]}"#.to_vec()), (200, vec![], br#"{"ticket":123}"#.to_vec())),
            ("空の一覧・空の札", (200, vec![], br#"{"keys":[]}"#.to_vec()), (200, vec![], ticket_body(""))),
            ("札に使えない文字", (200, vec![], br#"{}"#.to_vec()), (200, vec![], ticket_body("aaa bbb\r\nX: y"))),
            ("長すぎる札", (200, vec![], br#"[]"#.to_vec()), (200, vec![], ticket_body(&"a".repeat(2049)))),
            // 中身は正しい形で、後ろの空白で上限を超える（大きさの上限が無ければ、受け取ってしまう）
            ("大きすぎる返事", (200, vec![], padded(jwks("k1"))), (200, vec![], padded(ticket_body("aaa.bbb.ccc")))),
        ];
        for (name, j, t) in cases {
            let (j, t) = (Arc::new(Mutex::new(Some(j))), Arc::new(Mutex::new(Some(t))));
            let port = plain_hub(Arc::new(move |target, _| {
                let slot = if target.starts_with("/hub/jwks") { &j } else { &t };
                slot.lock().unwrap().take().unwrap_or((404, vec![], vec![]))
            }))
            .await;
            assert_eq!(once(&local(port)).await, (false, None), "{name}");
        }
    }

    #[tokio::test]
    async fn 相手がいなければ_何も受け取らずに戻る() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        drop(l);
        assert_eq!(once(&local(port)).await, (false, None));
    }

    #[test]
    fn 平文の行き先は_127_0_0_1_だけ() {
        let pc = PcId::parse("pc-1").unwrap();
        let far = FeedConfig::new(FeedBase::Local(SocketAddrV4::new(Ipv4Addr::new(10, 0, 0, 1), 80)), pc.clone());
        assert_eq!(far.url(JWKS_PATH), None);
        let near = FeedConfig::new(FeedBase::Local(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 8123)), pc);
        assert_eq!(near.url(JWKS_PATH).as_deref(), Some("http://127.0.0.1:8123/hub/jwks"));
    }

    #[tokio::test]
    async fn 変わったものだけを_一覧_札の順で線へ渡す() {
        // 1 回目：k1 と札1。2 回目：同じ。3 回目：取れない。4 回目：k2 と札2
        let n = Arc::new(Mutex::new((0u32, 0u32)));
        let port = plain_hub(Arc::new(move |target, _| {
            let mut n = n.lock().unwrap();
            if target.starts_with("/hub/jwks") {
                n.0 += 1;
                match n.0 {
                    1 | 2 => (200, vec![], jwks("k1")),
                    3 => (500, vec![], vec![]),
                    _ => (200, vec![], jwks("k2")),
                }
            } else {
                n.1 += 1;
                match n.1 {
                    1 | 2 => (200, vec![], ticket_body("t1.t1.t1")),
                    3 => (500, vec![], vec![]),
                    _ => (200, vec![], ticket_body("t2.t2.t2")),
                }
            }
        }))
        .await;
        let mut cfg = local(port);
        cfg.every = Duration::from_millis(40);
        let (tx, mut rx) = mpsc::unbounded_channel();
        let task = tokio::spawn(run(cfg, tx));
        let mut seen = Vec::new();
        while seen.len() < 4 {
            let c = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("届かない").expect("閉じた");
            seen.push(match c {
                Ctl::Trust(t) => format!("trust:{}", t.len()),
                Ctl::PcTicket(t) => format!("ticket:{}", t.as_str()),
                _ => "other".into(),
            });
        }
        assert_eq!(seen, ["trust:1", "ticket:t1.t1.t1", "trust:1", "ticket:t2.t2.t2"]);
        // 線が終わったら、取りに行くのもやめる
        drop(rx);
        tokio::time::timeout(Duration::from_secs(5), task).await.expect("終わらない").unwrap();
    }
}
