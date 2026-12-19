use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use http_body_util::{BodyExt, Full};
use hyper::{
    body::{Bytes, Incoming},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use serde_json::json;

fn request(route: Route) -> Request {
    let voice = match route {
        Route::GrokVoice => Some("eve"),
        Route::ElevenVoice | Route::RouterVoice => Some("george"),
        _ => None,
    };
    let body = if route.audio() {
        let mut wav=b"RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\x02\0\0\0\x55\xaa".to_vec();
        let data = STANDARD.encode(&wav);
        wav.clear();
        data
    } else {
        "reviewed".to_string()
    };
    Request {
        route,
        model: route.model().into(),
        body,
        voice: voice.map(str::to_owned),
    }
}

#[test]
fn refuse_unknowns_and_embedded_metadata() {
    for raw in [
        json!({"route":"notChosen","model":"a","body":"x"}),
        json!({"route":"scribe","model":"scribe_v2","body":"x","url":"https://example.invalid"}),
    ] {
        assert!(serde_json::from_value::<Request>(raw).is_err());
    }
    let mut work = request(Route::GrokAudio);
    work.validate().unwrap();
    work.body = STANDARD.encode(b"unreviewed");
    assert!(work.validate().is_err());
    let mut audio = request(Route::RouterScribe);
    let mut bytes = STANDARD.decode(&audio.body).unwrap();
    bytes[36..40].copy_from_slice(b"INFO");
    audio.body = STANDARD.encode(bytes);
    assert!(audio.validate().is_err());
    let mut text = request(Route::ClaudeText);
    text.model = "other".into();
    assert!(text.validate().is_err());
    let mut voice = request(Route::GrokVoice);
    voice.voice = Some("unsupported".into());
    assert!(voice.validate().is_err());
    voice.voice = Some("eve".into());
    voice.body = "声".repeat(4001);
    assert!(voice.validate().is_err());
}

#[test]
fn never_double_submit_or_stop_an_unrelated_request() {
    let mut guard = Active::default();
    let id = "00000000-0000-4000-8000-000000000000";
    let other = "00000000-0000-4000-8000-000000000001";
    assert!(guard.begin("secret input").is_err());
    let rx = guard.begin(id).unwrap();
    assert!(guard.begin(id).is_err());
    assert!(matches!(guard.begin(other), Err(BUSY)));
    assert!(!guard.cancel(other));
    assert!(!*rx.borrow());
    assert!(guard.cancel(id));
    assert!(*rx.borrow());
    drop(rx);
    assert!(guard.begin(id).is_err());
    assert!(guard.begin(other).is_ok());
}

async fn round(route: Route, status: u16, body: Vec<u8>) -> Outcome<Value> {
    let work = request(route);
    work.validate().unwrap();
    let client = wire::client().unwrap();
    let credential = "credential-test-marker";
    let mut prepared = wire::prepare(&client, &work, credential).unwrap();
    assert_eq!(prepared.url().scheme(), "https");
    assert!(route
        .destination()
        .contains(prepared.url().host_str().unwrap()));
    assert!(!prepared.url().as_str().contains(credential));
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = socket.local_addr().unwrap().port();
    let target = prepared.url().path().to_owned();
    // 接続先を試験内の受け口へ置き換える。外のネットワークと保管庫は使わない。
    *prepared.url_mut() = format!("http://127.0.0.1:{port}{target}").parse().unwrap();
    let server = tokio::spawn(async move {
        let (stream, _) = socket.accept().await.unwrap();
        let service = service_fn(move |req: hyper::Request<Incoming>| {
            let target = target.clone();
            let body = body.clone();
            async move {
                assert_eq!(req.method(), "POST");
                assert_eq!(req.uri().path(), target);
                let names = ["authorization", "x-api-key", "xi-api-key"];
                let expected = match route.slot() {
                    Slot::Anthropic => "x-api-key",
                    Slot::Elevenlabs => "xi-api-key",
                    _ => "authorization",
                };
                for name in names {
                    assert_eq!(req.headers().contains_key(name), name == expected);
                }
                let bytes = req.into_body().collect().await.unwrap().to_bytes();
                assert!(!String::from_utf8_lossy(&bytes).contains("credential-test-marker"));
                match route {
                    Route::OpenaiAudio | Route::GrokAudio | Route::Scribe => {
                        assert!(bytes.windows(4).any(|b| b == b"RIFF"));
                        assert!(String::from_utf8_lossy(&bytes).contains(route.model()));
                    }
                    _ => {
                        let sent: Value = serde_json::from_slice(&bytes).unwrap();
                        match route {
                            Route::RouterWhisper | Route::RouterScribe => {
                                assert_eq!(sent["input_audio"]["data"], request(route).body);
                                assert_eq!(sent["provider"]["allow_fallbacks"], false);
                                assert_eq!(
                                    sent["provider"]["only"],
                                    json!([if route == Route::RouterWhisper {
                                        "groq"
                                    } else {
                                        "elevenlabs"
                                    }])
                                );
                            }
                            Route::RouterVoice => {
                                assert_eq!(sent["provider"]["only"], json!(["elevenlabs"]));
                                assert_eq!(sent["input"], "reviewed");
                            }
                            Route::OpenaiText => {
                                assert_eq!(sent["input"], "reviewed");
                                assert_eq!(sent["store"], false);
                            }
                            Route::ClaudeText => assert_eq!(
                                sent["messages"],
                                json!([{"role":"user","content":"reviewed"}])
                            ),
                            _ => assert_eq!(sent["text"], "reviewed"),
                        }
                    }
                }
                let content = if route.speech() {
                    "audio/mpeg"
                } else {
                    "application/json"
                };
                let reply = hyper::Response::builder()
                    .status(status)
                    .header("Content-Type", content)
                    .header("Location", "/repeat")
                    .body(Full::new(Bytes::from(body)))
                    .unwrap();
                Ok::<_, std::convert::Infallible>(reply)
            }
        });
        http1::Builder::new()
            .keep_alive(false)
            .serve_connection(TokioIo::new(stream), service)
            .await
            .unwrap();
    });
    let result = wire::complete(&client, prepared, route, credential).await;
    server.await.unwrap();
    result
}

#[tokio::test]
async fn local_audio_routes_and_no_unrequested_fields() {
    for route in [
        Route::OpenaiAudio,
        Route::GrokAudio,
        Route::Scribe,
        Route::RouterScribe,
        Route::RouterWhisper,
    ] {
        let answer = round(
            route,
            200,
            br#"{"text":"spoken","private":"drop"}"#.to_vec(),
        )
        .await
        .unwrap();
        assert_eq!(answer, json!({"text":"spoken"}));
    }
    for route in [Route::ElevenVoice, Route::RouterVoice, Route::GrokVoice] {
        let bytes = [b"ID3".to_vec(), vec![0u8; 190]].concat();
        assert_eq!(
            round(route, 200, bytes.clone()).await.unwrap(),
            json!({"audio":STANDARD.encode(bytes)})
        );
    }
}

#[tokio::test]
async fn text_replies_count_cache_only_once() {
    let openai = json!({"status":"completed","output":[{"type":"reasoning","content":[{"type":"output_text","text":"private"}]},
        {"type":"message","role":"assistant","content":[{"type":"output_text","text":"short"}]}],
        "usage":{"input_tokens":12,"output_tokens":2,"input_tokens_details":{"cached_tokens":4}}});
    let claude = json!({"stop_reason":"end_turn","role":"assistant","content":[{"type":"text","text":"short"}],
        "usage":{"input_tokens":8,"cache_read_input_tokens":4,"output_tokens":2}});
    for (route, answer) in [(Route::OpenaiText, openai), (Route::ClaudeText, claude)] {
        let result = round(route, 200, serde_json::to_vec(&answer).unwrap())
            .await
            .unwrap();
        assert_eq!(
            result,
            json!({"text":"short","input":12,"output":2,"read":4,"write":0})
        );
    }
}

#[tokio::test]
async fn no_forwarding_no_retry_no_private_error_message() {
    for code in [200, 307, 400, 429, 503] {
        assert_eq!(
            round(
                Route::OpenaiAudio,
                code,
                br#"{"text":"credential-test-marker"}"#.to_vec()
            )
            .await,
            Err(UNCERTAIN)
        );
    }
    assert_eq!(
        round(Route::RouterVoice, 200, b"not music".to_vec()).await,
        Err(UNCERTAIN)
    );
    assert_eq!(
        round(
            Route::OpenaiText,
            200,
            br#"{"status":"incomplete"}"#.to_vec()
        )
        .await,
        Err(UNCERTAIN)
    );
}
