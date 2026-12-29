//! この窓で開いた開発用URLか端末に表示されたURLだけの起動確認。
//! 接続先はループバック固定。HTTP・Cookie・ページ内容を送らない。
pub(crate) mod page;
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    time::Duration,
};
use tauri::WebviewWindow;
use tokio::{net::TcpStream, time::timeout};

const INVALID: &str = "PREVIEW_LOCAL";
fn address(value: &str) -> Result<(u16, bool), String> {
    let link = tauri::Url::parse(value).map_err(|_| INVALID)?;
    let host = link.host_str().ok_or(INVALID)?;
    let port = link.port().filter(|p| *p >= 1024).ok_or(INVALID)?;
    if !matches!(host, "localhost" | "127.0.0.1" | "[::1]")
        || !matches!(link.scheme(), "http" | "https")
        || link.origin().ascii_serialization() != value
    {
        return Err(INVALID.into());
    }
    Ok((port, host == "localhost"))
}

async fn available(endpoint: SocketAddr) -> bool {
    matches!(
        timeout(Duration::from_millis(350), TcpStream::connect(endpoint)).await,
        Ok(Ok(_))
    )
}

async fn live(origins: Vec<String>) -> Result<Vec<String>, String> {
    if origins.len() > 8 || origins.iter().any(|s| s.len() > 64 || address(s).is_err()) {
        return Err(INVALID.into());
    }
    let mut found = Vec::new();
    for origin in origins {
        let (port, both) = address(&origin)?;
        let ipv6 = IpAddr::V6(Ipv6Addr::LOCALHOST);
        let host = if origin.contains("[::1]") {
            ipv6
        } else {
            IpAddr::V4(Ipv4Addr::LOCALHOST)
        };
        if available(SocketAddr::new(host, port)).await
            || both && available(SocketAddr::new(ipv6, port)).await
        {
            found.push(origin);
        }
    }
    Ok(found)
}

#[tauri::command]
pub(crate) async fn preview_services(
    window: WebviewWindow,
    origins: Vec<String>,
) -> Result<Vec<String>, String> {
    if window.label() != "main" {
        return Err(INVALID.into());
    }
    live(origins).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn only_local_development_origins_and_no_request_data() {
        for item in [
            "http://other.test:3000",
            "http://localhost.evil:3000",
            "http://[::2]:3000",
            "http://localhost:3000/",
            "http://localhost:3000?private=1",
            "http://localhost:80",
            "https://user@localhost:9443",
            "http://127.1:5000",
            "ws://127.0.0.1:4000",
            "file:///tmp/page",
        ] {
            assert!(address(item).is_err());
        }
        assert!(address("http://[::1]:5000").is_ok());
        // 解放直後のポートは並行する別の試験が使える。確保したまま、同じ宛先の
        // 待ち受け開始前と開始後を比べる。開始前の結果が残っていないことも確かめる。
        let socket = tokio::net::TcpSocket::new_v4().unwrap();
        socket.bind((Ipv4Addr::LOCALHOST, 0).into()).unwrap();
        let origin = format!("http://127.0.0.1:{}", socket.local_addr().unwrap().port());
        assert!(live(vec![origin.clone(); 9]).await.is_err());
        assert!(live(vec![origin.clone()]).await.unwrap().is_empty());
        let socket = socket.listen(1).unwrap();
        assert_eq!(live(vec![origin.clone()]).await.unwrap(), [origin.clone()]);
        let (mut stream, _) = socket.accept().await.unwrap();
        use tokio::io::AsyncReadExt;
        // 閉じ方は、混んだ Windows では「切断された」になることがある。どちらも、何も送られていない
        match stream.read(&mut [0u8; 1]).await {
            Ok(n) => assert_eq!(n, 0),
            Err(e) => assert_eq!(e.kind(), std::io::ErrorKind::ConnectionReset),
        }
    }
}
