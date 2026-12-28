//! 手元の中継（scripts/remote-relay/relay-server.mjs）との線に使う、最小の WebSocket（RFC 6455 のうち平文の文字の枠だけ）。
//!
//! - 平文（`connect`）でつなげるのは 127.0.0.1 だけ（先に断る）。
//! - TLS（`connect_tls`）でつなげるのは、`dest` の決まりを通った行き先だけ。TLS は rustls（tokio-rustls）に任せ、証明書と名前の確かめを外さない。
//! - 送る枠は文字（text）・ping・pong・close だけ。受ける枠は文字・ping・pong・close（分けて届いた文字の枠もつなぐ）。
//!   分けて届いた文字の途中に制御の枠（ping など）が来ても、組み立て中の文字は捨てない（RFC 6455 §5.4）。
//! - 1 通の上限は `MAX_MESSAGE`（中継の PC の線の受信の上限と同じ 1MB）。超えたら線を閉じる。数えるのは文字の枠だけ
//!   （制御の枠は 125 バイトまでの別の決まりで見る。§5.5）。
//! - 相手から close が来たら、こちらも close を返してから閉じる（§5.5.1。返すのは線を持つ側＝line.rs）。
//! - 暗号の方式ではない（中身は Noise で暗号化した枠を base64url にしたもの）。握手の確かめに使う SHA-1 は RFC 6455 の決まりの値。

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::io;
use std::net::SocketAddrV4;
use super::dest::SecureDest;
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_rustls::rustls::pki_types::ServerName;
use tokio_rustls::rustls::ClientConfig;
use tokio_rustls::TlsConnector;
use tokio::sync::mpsc;

/// 1 通の上限（バイト）。
pub const MAX_MESSAGE: usize = 1024 * 1024;
const HEAD_MAX: usize = 8 * 1024;
const GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

#[derive(Debug, PartialEq, Eq)]
pub enum WsMsg {
    Text(String),
    Ping(Vec<u8>),
    Pong(Vec<u8>),
    Close,
}

fn bad(what: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, what)
}

fn accept_for(key: &str) -> String {
    let d = ring::digest::digest(&ring::digest::SHA1_FOR_LEGACY_USE_ONLY, format!("{key}{GUID}").as_bytes());
    STANDARD.encode(d.as_ref())
}

/// 書く側。
type ReadHalf = Box<dyn AsyncRead + Send + Unpin>;
type WriteHalf = Box<dyn AsyncWrite + Send + Unpin>;

pub struct WsWriter {
    w: WriteHalf,
}

impl WsWriter {
    async fn frame(&mut self, opcode: u8, payload: &[u8]) -> io::Result<()> {
        let mut mask = [0u8; 4];
        getrandom::fill(&mut mask).map_err(|_| bad("乱数"))?;
        let mut out = Vec::with_capacity(payload.len() + 14);
        out.push(0x80 | opcode);
        match payload.len() {
            n if n < 126 => out.push(0x80 | n as u8),
            n if n <= 0xFFFF => {
                out.push(0x80 | 126);
                out.extend_from_slice(&(n as u16).to_be_bytes());
            }
            n => {
                out.push(0x80 | 127);
                out.extend_from_slice(&(n as u64).to_be_bytes());
            }
        }
        out.extend_from_slice(&mask);
        out.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
        self.w.write_all(&out).await
    }

    pub async fn text(&mut self, s: &str) -> io::Result<()> {
        if s.len() > MAX_MESSAGE {
            return Err(bad("大きすぎる"));
        }
        self.frame(0x1, s.as_bytes()).await
    }

    pub async fn ping(&mut self, p: &[u8]) -> io::Result<()> {
        self.frame(0x9, &p[..p.len().min(125)]).await
    }

    pub async fn pong(&mut self, p: &[u8]) -> io::Result<()> {
        self.frame(0xA, &p[..p.len().min(125)]).await
    }

    pub async fn close(&mut self) -> io::Result<()> {
        let r = self.frame(0x8, &1000u16.to_be_bytes()).await;
        let _ = self.w.shutdown().await;
        r
    }
}

/// 読む側。枠を読み、`WsMsg` にして返す。
pub struct WsReader {
    r: ReadHalf,
    buf: Vec<u8>,
    /// 分けて届いている途中の文字（制御の枠を返すあいだも持ち続ける）
    partial: Option<Vec<u8>>,
}

impl WsReader {
    async fn fill(&mut self, n: usize) -> io::Result<()> {
        while self.buf.len() < n {
            let mut chunk = [0u8; 8192];
            let k = self.r.read(&mut chunk).await?;
            if k == 0 {
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "閉じた"));
            }
            self.buf.extend_from_slice(&chunk[..k]);
        }
        Ok(())
    }

    fn take(&mut self, n: usize) -> Vec<u8> {
        self.buf.drain(..n).collect()
    }

    /// 1 通読む。分けて届いた文字の枠はつないで返す（途中に来た制御の枠は先に返し、組み立て中の文字は持ち続ける）。
    pub async fn next(&mut self) -> io::Result<WsMsg> {
        loop {
            self.fill(2).await?;
            let (b0, b1) = (self.buf[0], self.buf[1]);
            let fin = b0 & 0x80 != 0;
            let opcode = b0 & 0x0F;
            if b0 & 0x70 != 0 {
                return Err(bad("拡張の印"));
            }
            // 中継（server）からの枠は覆い（mask）を付けない決まり
            if b1 & 0x80 != 0 {
                return Err(bad("覆いのある枠"));
            }
            let control = opcode & 0x08 != 0;
            let (len, head) = match b1 & 0x7F {
                // 制御の枠は 125 バイトまで（長さの続きを使えない）
                126 | 127 if control => return Err(bad("受けない枠")),
                126 => {
                    self.fill(4).await?;
                    (u16::from_be_bytes([self.buf[2], self.buf[3]]) as usize, 4)
                }
                127 => {
                    self.fill(10).await?;
                    let mut b = [0u8; 8];
                    b.copy_from_slice(&self.buf[2..10]);
                    (usize::try_from(u64::from_be_bytes(b)).unwrap_or(usize::MAX), 10)
                }
                n => (n as usize, 2),
            };
            if control {
                // 制御の枠は分けられない・125 バイトまで（1 通の上限には数えない）
                if !fin || len > 125 {
                    return Err(bad("受けない枠"));
                }
            } else {
                let so_far = self.partial.as_ref().map(|t| t.len()).unwrap_or(0);
                if len > MAX_MESSAGE || so_far.saturating_add(len) > MAX_MESSAGE {
                    return Err(bad("大きすぎる"));
                }
            }
            self.fill(head + len).await?;
            self.take(head);
            let payload = self.take(len);
            match opcode {
                0x1 if self.partial.is_none() => {
                    if fin {
                        return String::from_utf8(payload).map(WsMsg::Text).map_err(|_| bad("UTF-8 でない"));
                    }
                    self.partial = Some(payload);
                }
                0x0 if self.partial.is_some() => {
                    if let Some(t) = self.partial.as_mut() {
                        t.extend_from_slice(&payload);
                    }
                    if fin {
                        let t = self.partial.take().unwrap_or_default();
                        return String::from_utf8(t).map(WsMsg::Text).map_err(|_| bad("UTF-8 でない"));
                    }
                }
                // 制御の枠は、文字の枠の途中にも来てよい。組み立て中の文字は self.partial に残る
                0x8 => return Ok(WsMsg::Close),
                0x9 => return Ok(WsMsg::Ping(payload)),
                0xA => return Ok(WsMsg::Pong(payload)),
                // 2 進の枠・知らない種類・順の違う文字の枠は受けない
                _ => return Err(bad("受けない枠")),
            }
        }
    }

    /// 読んだ枠を送り続ける（線が閉じる・誤りで終わる）。読む側を select! の外に置くため。
    pub fn spawn(mut self) -> mpsc::Receiver<io::Result<WsMsg>> {
        let (tx, rx) = mpsc::channel(256);
        tokio::spawn(async move {
            loop {
                let m = self.next().await;
                let end = !matches!(m, Ok(WsMsg::Text(_) | WsMsg::Ping(_) | WsMsg::Pong(_)));
                if tx.send(m).await.is_err() || end {
                    break;
                }
            }
        });
        rx
    }
}

/// 道の名前の形：`/` で始まり、英数字と `/`・`-`・`_` だけ（道に PC の番号を入れるので、番号に使える字を通す）。
/// 空白・改行・`?`・`#`・`%`・`.`・`:` は通さない＝握手の1行目に、別の行や問い合わせを混ぜられない。
fn path_ok(path: &str) -> bool {
    path.starts_with('/') && path.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_'))
}

/// 127.0.0.1 の `path` へつなぐ。ほかの宛先は、つなぐ前に断る。
pub async fn connect(addr: SocketAddrV4, path: &str) -> io::Result<(WsReader, WsWriter)> {
    if !addr.ip().is_loopback() || *addr.ip() != std::net::Ipv4Addr::LOCALHOST {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "127.0.0.1 だけ"));
    }
    if !path_ok(path) {
        return Err(bad("行き先の形"));
    }
    let stream = TcpStream::connect(addr).await?;
    stream.set_nodelay(true)?;
    let (r, w) = stream.into_split();
    handshake(Box::new(r), Box::new(w), &addr.to_string(), path).await
}

/// TLS でつなぐ先。行き先は `dest::parse_wss` を通ったものだけ。
#[derive(Clone)]
pub struct SecureRelay {
    dest: SecureDest,
    tls: Arc<ClientConfig>,
    /// 試験だけ：名前を引かずに、この番地へつなぐ（証明書の名前の確かめは `dest` の名前のまま）
    at: Option<SocketAddr>,
}

impl SecureRelay {
    pub fn new(dest: SecureDest, tls: Arc<ClientConfig>) -> Self {
        Self { dest, tls, at: None }
    }

    #[cfg(test)]
    pub(crate) fn at(mut self, addr: SocketAddr) -> Self {
        self.at = Some(addr);
        self
    }
}

/// TLS で `path` へつなぐ。証明書が信頼の一覧につながらない・名前が違うときは、握手の前に失敗する。
pub async fn connect_tls(to: &SecureRelay, path: &str) -> io::Result<(WsReader, WsWriter)> {
    let name = ServerName::try_from(to.dest.host().to_string()).map_err(|_| bad("行き先の名前"))?;
    let stream = match to.at {
        Some(addr) => TcpStream::connect(addr).await?,
        None => TcpStream::connect((to.dest.host(), to.dest.port())).await?,
    };
    stream.set_nodelay(true)?;
    let tls = TlsConnector::from(to.tls.clone()).connect(name, stream).await
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, TlsFailure))?;
    let (r, w) = tokio::io::split(tls);
    let host = if to.dest.port() == 443 { to.dest.host().to_string() } else { format!("{}:{}", to.dest.host(), to.dest.port()) };
    handshake(Box::new(r), Box::new(w), &host, path).await
}

/// WebSocket の握手（RFC 6455 §4）。`host` は Host の行に入れる値。
#[derive(Debug)]
struct TlsFailure;
impl std::fmt::Display for TlsFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("中継との TLS 接続に失敗しました")
    }
}
impl std::error::Error for TlsFailure {}
pub(super) fn tls_failed(e: &io::Error) -> bool {
    e.get_ref().is_some_and(|cause| cause.is::<TlsFailure>())
}

/// アプリの名乗り（版と OS の種類だけ。機器の識別子や利用者名は入れない）。UNIHUB と中継の両方に同じ形で送る。
/// 名乗りの無い通信は、中継の手前にある Cloudflare の「ブラウザの整合性チェック」で断られることがある。
pub(crate) fn user_agent() -> String {
    format!("UNICREW/{} ({})", env!("CARGO_PKG_VERSION"), std::env::consts::OS)
}

async fn handshake(mut r: ReadHalf, mut w: WriteHalf, host: &str, path: &str) -> io::Result<(WsReader, WsWriter)> {
    if !path_ok(path) {
        return Err(bad("行き先の形"));
    }
    let mut raw = [0u8; 16];
    getrandom::fill(&mut raw).map_err(|_| bad("乱数"))?;
    let key = STANDARD.encode(raw);
    let req = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: {}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n",
        user_agent()
    );
    w.write_all(req.as_bytes()).await?;
    let mut buf = Vec::new();
    let end = loop {
        let mut chunk = [0u8; 1024];
        let k = r.read(&mut chunk).await?;
        if k == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "握手の途中で閉じた"));
        }
        buf.extend_from_slice(&chunk[..k]);
        if let Some(i) = buf.windows(4).position(|x| x == b"\r\n\r\n") {
            break i + 4;
        }
        if buf.len() > HEAD_MAX {
            return Err(bad("握手の返事が長すぎる"));
        }
    };
    let head = std::str::from_utf8(&buf[..end]).map_err(|_| bad("握手の返事"))?;
    let mut lines = head.split("\r\n");
    let status = lines.next().unwrap_or("");
    if !status.starts_with("HTTP/1.1 101") {
        return Err(bad("握手を断られた"));
    }
    let want = accept_for(&key);
    let ok = lines.any(|l| {
        l.split_once(':').is_some_and(|(k, v)| k.trim().eq_ignore_ascii_case("sec-websocket-accept") && v.trim() == want)
    });
    if !ok {
        return Err(bad("握手の印が違う"));
    }
    let rest = buf[end..].to_vec();
    Ok((WsReader { r, buf: rest, partial: None }, WsWriter { w }))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn accept_value_matches_the_rfc_example() {
        // RFC 6455 1.3 の例
        assert_eq!(accept_for("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    }

    /// 試験の中継の代わり：127.0.0.1 で1本だけ受け、握手を返す。返り値＝(番号, 受けた線)。
    pub(crate) async fn fake_server() -> (u16, tokio::task::JoinHandle<TcpStream>) {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let h = tokio::spawn(async move {
            let (s, _) = l.accept().await.unwrap();
            accept_ws(s).await
        });
        (port, h)
    }

    /// 相手役の握手：要求を読み、101 を返す。
    pub(crate) async fn accept_ws<S: AsyncRead + AsyncWrite + Unpin>(mut s: S) -> S {
        {
            let mut buf = Vec::new();
            loop {
                let mut chunk = [0u8; 1024];
                let k = s.read(&mut chunk).await.unwrap();
                buf.extend_from_slice(&chunk[..k]);
                if buf.windows(4).any(|x| x == b"\r\n\r\n") {
                    break;
                }
            }
            let head = String::from_utf8(buf).unwrap();
            // 名乗りの行は1つだけ・アプリの名前と版が入っている
            let named: Vec<_> = head.lines().filter_map(|l| l.strip_prefix("User-Agent: ")).collect();
            assert_eq!(named, [user_agent()]);
            assert!(named[0].starts_with(concat!("UNICREW/", env!("CARGO_PKG_VERSION"), " (")));
            let key = head.lines().find_map(|l| l.strip_prefix("Sec-WebSocket-Key: ")).unwrap().trim().to_string();
            let res = format!("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n", accept_for(&key));
            s.write_all(res.as_bytes()).await.unwrap();
        }
        s
    }

    /// TLS の受け口と、その証明書（PEM）。証明書はその場で作る（`names` の名前）。秘密鍵は試験の中だけで使い、どこにも書かない。
    pub(crate) fn test_acceptor(names: &[&str]) -> (tokio_rustls::TlsAcceptor, String) {
        use tokio_rustls::rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};
        let ck = rcgen::generate_simple_self_signed(names.iter().map(|n| n.to_string()).collect::<Vec<_>>()).unwrap();
        // PEM の形にする（rcgen の pem の機能は入れていない）
        let pem = format!("-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n", STANDARD.encode(ck.cert.der()));
        let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(ck.signing_key.serialize_der()));
        let provider = Arc::new(tokio_rustls::rustls::crypto::aws_lc_rs::default_provider());
        let cfg = tokio_rustls::rustls::ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![ck.cert.der().clone()], key)
            .unwrap();
        (tokio_rustls::TlsAcceptor::from(Arc::new(cfg)), pem)
    }

    /// TLS の相手役：1本だけ受ける。返り値＝(番号, 証明書の PEM, 受けた線)。
    pub(crate) async fn fake_tls_server(names: &[&str]) -> (u16, String, tokio::task::JoinHandle<Option<tokio_rustls::server::TlsStream<TcpStream>>>) {
        let (acceptor, pem) = test_acceptor(names);
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let h = tokio::spawn(async move {
            let (s, _) = l.accept().await.unwrap();
            // 相手（PC）が証明書を受け付けなければ、ここで失敗する
            let s = acceptor.accept(s).await.ok()?;
            Some(accept_ws(s).await)
        });
        (port, pem, h)
    }

    /// 中継から端末へ向かう形（覆いなし）の枠
    pub(crate) fn server_frame(fin: bool, opcode: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = vec![if fin { 0x80 } else { 0 } | opcode];
        match payload.len() {
            n if n < 126 => out.push(n as u8),
            n if n <= 0xFFFF => {
                out.push(126);
                out.extend_from_slice(&(n as u16).to_be_bytes());
            }
            n => {
                out.push(127);
                out.extend_from_slice(&(n as u64).to_be_bytes());
            }
        }
        out.extend_from_slice(payload);
        out
    }

    /// 端末から届いた（覆いのある）枠を1つ読む。返り値＝(種類, 中身)
    pub(crate) async fn read_client_frame<S: AsyncRead + Unpin>(s: &mut S) -> (u8, Vec<u8>) {
        let mut h = [0u8; 2];
        s.read_exact(&mut h).await.unwrap();
        let len = match h[1] & 0x7F {
            126 => {
                let mut b = [0u8; 2];
                s.read_exact(&mut b).await.unwrap();
                u16::from_be_bytes(b) as usize
            }
            127 => {
                let mut b = [0u8; 8];
                s.read_exact(&mut b).await.unwrap();
                u64::from_be_bytes(b) as usize
            }
            n => n as usize,
        };
        let mut mask = [0u8; 4];
        s.read_exact(&mut mask).await.unwrap();
        let mut p = vec![0u8; len];
        s.read_exact(&mut p).await.unwrap();
        for (i, b) in p.iter_mut().enumerate() {
            *b ^= mask[i % 4];
        }
        (h[0] & 0x0F, p)
    }

    #[tokio::test]
    async fn a_ping_between_text_fragments_keeps_the_text() {
        let (port, server) = fake_server().await;
        let (mut r, _w) = connect(SocketAddrV4::new(std::net::Ipv4Addr::LOCALHOST, port), "/pc").await.unwrap();
        let mut s = server.await.unwrap();
        let mut bytes = server_frame(false, 0x1, b"ab");
        bytes.extend(server_frame(true, 0x9, b"p"));
        bytes.extend(server_frame(false, 0x0, b"cd"));
        bytes.extend(server_frame(true, 0xA, b"q"));
        bytes.extend(server_frame(true, 0x0, b"ef"));
        s.write_all(&bytes).await.unwrap();
        assert_eq!(r.next().await.unwrap(), WsMsg::Ping(b"p".to_vec()));
        assert_eq!(r.next().await.unwrap(), WsMsg::Pong(b"q".to_vec()));
        assert_eq!(r.next().await.unwrap(), WsMsg::Text("abcdef".into()));
    }

    #[tokio::test]
    async fn control_frames_do_not_count_toward_the_message_limit() {
        let (port, server) = fake_server().await;
        let (mut r, _w) = connect(SocketAddrV4::new(std::net::Ipv4Addr::LOCALHOST, port), "/pc").await.unwrap();
        let mut s = server.await.unwrap();
        // ちょうど上限の文字を2つに分け、上限の近くまで来たところで ping を挟む（ping の長さを足すと上限を超える）
        let half = MAX_MESSAGE - 100;
        let writer = tokio::spawn(async move {
            let mut bytes = server_frame(false, 0x1, &vec![b'a'; half]);
            bytes.extend(server_frame(true, 0x9, &[1u8; 125]));
            bytes.extend(server_frame(true, 0x0, &vec![b'b'; MAX_MESSAGE - half]));
            s.write_all(&bytes).await.unwrap();
            s
        });
        assert_eq!(r.next().await.unwrap(), WsMsg::Ping(vec![1u8; 125]));
        match r.next().await.unwrap() {
            WsMsg::Text(t) => assert_eq!(t.len(), MAX_MESSAGE),
            other => panic!("{other:?}"),
        }
        let mut s = writer.await.unwrap();
        // 上限を 1 バイトでも超える文字は断る（読む側は頭だけで断るので、書く側は待たない）
        let big = tokio::spawn(async move {
            let _ = s.write_all(&server_frame(true, 0x1, &vec![b'c'; MAX_MESSAGE + 1])).await;
        });
        assert!(r.next().await.is_err());
        big.abort();
    }

    #[tokio::test]
    async fn malformed_control_frames_are_refused() {
        for bad in [server_frame(false, 0x9, b"x"), server_frame(true, 0x9, &[0u8; 126])] {
            let (port, server) = fake_server().await;
            let (mut r, _w) = connect(SocketAddrV4::new(std::net::Ipv4Addr::LOCALHOST, port), "/pc").await.unwrap();
            let mut s = server.await.unwrap();
            s.write_all(&bad).await.unwrap();
            assert!(r.next().await.is_err());
        }
    }

    fn secure(url: &str, allow: &[&str], roots_pem: &str, port: u16) -> SecureRelay {
        let dest = crate::remote_relay::dest::parse_wss(url, allow).expect("行き先");
        let tls = crate::remote_relay::dest::tls_config(roots_pem.as_bytes()).expect("TLS の設定");
        SecureRelay::new(dest, tls).at(SocketAddr::from(([127, 0, 0, 1], port)))
    }

    #[tokio::test]
    async fn tls_の線で握手し_枠をやり取りできる() {
        let (port, pem, server) = fake_tls_server(&["localhost"]).await;
        let to = secure(&format!("wss://localhost:{port}/pc"), &["localhost"], &pem, port);
        let (mut r, mut w) = connect_tls(&to, "/pc").await.unwrap();
        let mut s = server.await.unwrap().expect("相手役が受けた");
        w.text("こんにちは").await.unwrap();
        let (op, body) = read_client_frame(&mut s).await;
        assert_eq!((op, String::from_utf8(body).unwrap().as_str()), (0x1, "こんにちは"));
        s.write_all(&server_frame(true, 0x1, "はい".as_bytes())).await.unwrap();
        s.flush().await.unwrap();
        assert_eq!(r.next().await.unwrap(), WsMsg::Text("はい".into()));
    }

    #[tokio::test]
    async fn 信頼の一覧に無い証明書の相手にはつながない() {
        let (port, _pem, server) = fake_tls_server(&["localhost"]).await;
        // 別の相手の証明書だけを信頼している PC
        let (_p2, other_pem, _s2) = fake_tls_server(&["localhost"]).await;
        let to = secure(&format!("wss://localhost:{port}/pc"), &["localhost"], &other_pem, port);
        assert!(connect_tls(&to, "/pc").await.is_err());
        assert!(server.await.unwrap().is_none(), "相手役は握手まで進まない");
    }

    #[tokio::test]
    async fn 証明書の名前が行き先と違う相手にはつながない() {
        // 相手の証明書は localhost だけ。行き先は、その下の別の名前（範囲の中だが、証明書には無い）
        let (port, pem, server) = fake_tls_server(&["localhost"]).await;
        let to = secure(&format!("wss://relay.localhost:{port}/pc"), &["localhost"], &pem, port);
        assert!(connect_tls(&to, "/pc").await.is_err());
        assert!(server.await.unwrap().is_none());
    }

    #[tokio::test]
    async fn tls_でない相手には_握手の前に失敗する() {
        let (port, _server) = fake_server().await;
        let (_p, pem, _s) = fake_tls_server(&["localhost"]).await;
        let to = secure(&format!("wss://localhost:{port}/pc"), &["localhost"], &pem, port);
        let got = tokio::time::timeout(std::time::Duration::from_secs(5), connect_tls(&to, "/pc")).await;
        assert!(!matches!(got, Ok(Ok(_))), "TLS でない相手につながってはいけない");
    }

    #[test]
    fn the_path_takes_a_pc_id_but_nothing_that_could_split_the_request_line() {
        for ok in ["/pc", "/pc/pc-1", "/ws/pc_1-A9", "/pc/0"] {
            assert!(path_ok(ok), "{ok}");
        }
        for bad in ["", "pc", "pc/pc-1", "/pc 1", "/pc/a b", "/pc\r\nX-Other: 1", "/pc\n", "/pc?x=1", "/pc#x", "/pc/%2e%2e", "/pc/a.b", "/pc/a:b", "/pc/a@b", "/pc/日本"] {
            assert!(!path_ok(bad), "{bad:?}");
        }
    }

    #[tokio::test]
    async fn a_path_of_the_wrong_shape_is_refused_before_connecting() {
        // 受け口を開けておく：形が違う道では、つなぎに来ない（握手の要求を1文字も送らない）
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let e = connect(SocketAddrV4::new(std::net::Ipv4Addr::LOCALHOST, port), "/pc/a\r\nX-Other: 1").await.err().expect("断る");
        assert_eq!(e.kind(), io::ErrorKind::InvalidData);
        assert!(tokio::time::timeout(std::time::Duration::from_millis(200), l.accept()).await.is_err(), "形が違う道で、つなぎに来た");
    }

    #[tokio::test]
    async fn refuses_anything_but_localhost_before_connecting() {
        for ip in [[127, 0, 0, 2], [0, 0, 0, 0], [10, 0, 0, 1], [192, 168, 0, 1]] {
            let a = SocketAddrV4::new(ip.into(), 9);
            let e = connect(a, "/pc").await.err().expect("断る");
            assert_eq!(e.kind(), io::ErrorKind::PermissionDenied, "{ip:?}");
        }
    }
}
