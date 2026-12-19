use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[test]
fn explicit_period_only_and_no_session_metadata() {
    let mut r = Recorder::default();
    let old = r.start();
    assert!(r.prepare().is_err());
    r.enable(true);
    drop(old);
    let late = r.start();
    let mut closed = r.start();
    closed.created -= Duration::from_millis(400);
    drop(closed);
    r.start().finish_err();
    r.enable(true);
    let v = r.prepare().unwrap();
    assert_eq!(
        (v.totals.attempts, v.totals.closed, v.totals.failed),
        (3, 1, 1)
    );
    assert!(v.totals.elapsed_ms >= 400);
    let body: Value = serde_json::from_str(&v.body).unwrap();
    let row = &body["resourceMetrics"][0];
    assert_eq!(
        row["resource"]["attributes"],
        json!([{"key":"service.name","value":{"stringValue":"unicrew"}}])
    );
    let metrics = row["scopeMetrics"][0]["metrics"].as_array().unwrap();
    assert_eq!(metrics.len(), 4);
    for (m, expected) in metrics.iter().zip([3, 1, 1, v.totals.elapsed_ms]) {
        let point = &m["gauge"]["dataPoints"][0];
        assert_eq!(point.as_object().unwrap().len(), 2);
        assert_eq!(point["asInt"], expected.to_string());
        assert!(point["timeUnixNano"]
            .as_str()
            .unwrap()
            .parse::<u64>()
            .is_ok());
    }
    r.enable(false);
    assert!(r.consume(&v.ticket).is_err());
    r.enable(true);
    drop(late);
    assert_eq!(r.prepare().unwrap().totals.closed, 0);
}

#[test]
fn receipts_bind_one_snapshot_once() {
    let mut r = Recorder::default();
    r.enable(true);
    let a = r.prepare().unwrap();
    drop(r.start());
    assert_eq!(r.consume(&a.ticket).unwrap(), a.body);
    assert!(r.consume(&a.ticket).is_err());
    let b = r.prepare().unwrap();
    assert_ne!(a.body, b.body);
    let c = r.prepare().unwrap();
    assert_ne!(b.ticket, c.ticket);
    assert!(r.consume(&b.ticket).is_err());
    let expired = r.prepare().unwrap();
    r.pending.as_mut().unwrap().created -= Duration::from_secs(91);
    assert!(r.consume(&expired.ticket).is_err());
}

async fn exchange(
    status: &'static str,
    content: &'static str,
    response: &'static str,
) -> Outcome<()> {
    let sock = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = sock.local_addr().unwrap().port();
    let body = Totals::default().otlp(140000000);
    let request = body.clone();
    let receive = tokio::spawn(async move {
        let (mut stream, _) = sock.accept().await.unwrap();
        let mut raw = Vec::new();
        loop {
            let mut buf = [0; 2048];
            let n = stream.read(&mut buf).await.unwrap();
            assert!(n > 0 && raw.len() < 10240);
            raw.extend_from_slice(&buf[..n]);
            if raw.ends_with(request.as_bytes()) {
                break;
            }
        }
        let full = String::from_utf8(raw).unwrap();
        let (headers, payload) = full.split_once("\r\n\r\n").unwrap();
        assert!(headers.starts_with("POST /v1/metrics HTTP/1.1\r\n"));
        assert!(headers
            .to_lowercase()
            .contains("content-type: application/json"));
        assert!(!headers.to_lowercase().contains("authorization"));
        assert_eq!(request, payload);
        let reply=format!("HTTP/1.1 {status}\r\nContent-Type: {content}\r\nLocation: /other\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}",response.len());
        stream.write_all(reply.as_bytes()).await.unwrap();
    });
    let outcome = post(port, body).await;
    receive.await.unwrap();
    outcome
}

#[tokio::test]
async fn loopback_accepts_only_whole_otlp_responses() {
    assert!(
        exchange("200 OK", "application/json; charset=utf-8", "{}\n")
            .await
            .is_ok()
    );
    for (status, kind, contents) in [
        (
            "200 OK",
            "application/json",
            r#"{"partialSuccess":{"rejectedDataPoints":"1"}}"#,
        ),
        ("200 OK", "application/json", r#"{"partialSuccess":{}}"#),
        ("200 OK", "text/html", "{}"),
        ("200 OK", "application/json", ""),
        ("307 Temporary Redirect", "application/json", "{}"),
        ("502 Bad Gateway", "application/json", "{}"),
    ] {
        assert_eq!(exchange(status, kind, contents).await, Err(UNCONFIRMED));
    }
}
