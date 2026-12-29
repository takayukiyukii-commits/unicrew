//! 表示するPCではなく、開発しているPCで選択した宛先だけを読む。
//! 別PCからはURL、ヘッダー、パス、ポート番号を指定できない。
use super::{address, INVALID};
use crate::owned_link;
use reqwest::{header, redirect, retry, Client, Response, StatusCode};
use std::{
    net::{Ipv4Addr, Ipv6Addr, SocketAddr},
    time::Duration,
};

const LIMIT: usize = 384 * 1024;
type ReadResult<T> = Result<T, &'static str>;

fn check_origin(origin: &str) -> ReadResult<u16> {
    if origin.len() > 64 {
        return Err(INVALID);
    }
    address(origin).map(|v| v.0).map_err(|_| INVALID)
}

async fn consume(mut res: Response) -> ReadResult<String> {
    if res.status() != StatusCode::OK
        || res.content_length().is_some_and(|n| n > LIMIT as u64)
        || !res.remote_addr().is_some_and(|v| v.ip().is_loopback())
        || [
            header::SET_COOKIE,
            header::CONTENT_DISPOSITION,
            header::CONTENT_ENCODING,
            header::WWW_AUTHENTICATE,
        ]
        .iter()
        .any(|h| res.headers().contains_key(h))
    {
        return Err(INVALID);
    }
    let kind = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .ok_or(INVALID)?;
    let mut parts = kind.split(';').map(str::trim);
    if !parts
        .next()
        .is_some_and(|s| s.eq_ignore_ascii_case("text/html"))
        || parts.any(|p| {
            !p.is_empty()
                && !p.eq_ignore_ascii_case("charset=utf-8")
                && !p.eq_ignore_ascii_case("charset=\"utf-8\"")
        })
    {
        return Err(INVALID);
    }
    let mut buf = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| INVALID)? {
        if buf.len() + chunk.len() > LIMIT {
            return Err(INVALID);
        }
        buf.extend_from_slice(&chunk);
    }
    if buf.is_empty() || buf.contains(&0) {
        return Err(INVALID);
    }
    String::from_utf8(buf).map_err(|_| INVALID)
}

async fn get(origin: &str) -> ReadResult<String> {
    let port = check_origin(origin)?;
    let ips = [
        SocketAddr::from((Ipv4Addr::LOCALHOST, port)),
        SocketAddr::from((Ipv6Addr::LOCALHOST, port)),
    ];
    let client = Client::builder()
        .resolve_to_addrs("localhost", &ips)
        .http1_only()
        .no_proxy()
        .redirect(redirect::Policy::none())
        .retry(retry::never())
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(6))
        .build()
        .map_err(|_| INVALID)?;
    let res = client
        .get(format!("{origin}/"))
        .header(header::ACCEPT, "text/html")
        .header(header::CACHE_CONTROL, "no-store")
        .send()
        .await
        .map_err(|_| INVALID)?;
    consume(res).await
}

pub(crate) async fn read(
    state: &owned_link::OwnerState,
    id: &str,
    scope: &str,
    origin: &str,
) -> ReadResult<String> {
    if !owned_link::valid_id(id) || !owned_link::valid_id(scope) || !state.outside_allowed() {
        return Err(INVALID);
    }
    state.verify_transfer(id, scope).await?;
    let html = get(origin).await?;
    if !state.outside_allowed() {
        return Err(INVALID);
    }
    state.verify_transfer(id, scope).await?;
    Ok(html)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    #[test]
    fn local_origin_only() {
        for host in ["127.0.0.1", "localhost", "[::1]"] {
            assert_eq!(check_origin(&format!("http://{host}:5173")), Ok(5173));
        }
        for host in [
            "http://127.0.0.2:5173",
            "http://localhost:5173/test",
            "https://localhost:3000/",
            "http://localhost:5173?path=/",
            "http://user@localhost:3000",
            "file:///demo.html",
            "http://example.org:8080",
        ] {
            assert!(check_origin(host).is_err())
        }
    }
    async fn sample(status: &str, extra: &str) -> ReadResult<String> {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://localhost:{}", listener.local_addr().unwrap().port());
        // Windows で切断のタイミングに左右されないよう、本文の終端を明示する。
        // 過大な長さを拒否するケースでは指定された値だけを送る。
        let body = "<p>test</p>";
        let length = if extra.starts_with("Content-Length:") {
            String::new()
        } else {
            format!("Content-Length: {}\r\n", body.len())
        };
        let reply = format!(
            "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=UTF-8\r\n{extra}{length}Connection: close\r\n\r\n{body}"
        );
        let response = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut raw = Vec::new();
            while raw.len() < 4096 && !raw.ends_with(b"\r\n\r\n") {
                raw.push(s.read_u8().await.unwrap())
            }
            let req = String::from_utf8(raw).unwrap().to_lowercase();
            assert!(req.starts_with("get / http/1.1\r\n"));
            for name in ["cookie:", "authorization:", "referer:", "origin:"] {
                assert!(!req.contains(name))
            }
            s.write_all(reply.as_bytes()).await.unwrap();
            s.shutdown().await.unwrap();
        });
        let result = get(&origin).await;
        response.await.unwrap();
        result
    }

    #[tokio::test]
    async fn one_public_page_no_session_or_redirect() {
        assert_eq!(sample("200 OK", "").await.unwrap(), "<p>test</p>");
        assert!(sample("302 Found", "Location: /other\r\n").await.is_err());
        for field in [
            "Set-Cookie: test=sample\r\n",
            "Content-Length: 500000\r\n",
            "Content-Disposition: attachment\r\n",
            "Content-Encoding: deflate\r\n",
        ] {
            assert!(sample("200 OK", field).await.is_err());
        }
    }
}
