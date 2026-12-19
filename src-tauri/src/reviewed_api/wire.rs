//! 本人が選んだサービスと用途ごとに宛先・形式を固定する。返事のうち必要な部分だけを画面に戻す。
use super::{Outcome, Request, Route, Slot, INVALID, UNCERTAIN};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::{
    header::{HeaderValue, CONTENT_TYPE},
    multipart, Client,
};
use serde_json::{json, Value};
use std::time::Duration;

pub(super) fn wav(body: &str) -> Outcome<Vec<u8>> {
    // 端末で作った16kHz、1チャンネル、16bit PCMのWAVだけ。録音機器や元ファイルの情報を含めない。
    let bytes = STANDARD.decode(body).map_err(|_| INVALID)?;
    let n = bytes.len();
    if !(46..=9_600_044).contains(&n)
        || n % 2 != 0
        || &bytes[..4] != b"RIFF"
        || &bytes[4..8] != ((n - 8) as u32).to_le_bytes()
        || &bytes[8..24] != b"WAVEfmt \x10\0\0\0\x01\0\x01\0"
        || &bytes[24..28] != 16000u32.to_le_bytes()
        || &bytes[28..32] != 32000u32.to_le_bytes()
        || &bytes[32..40] != b"\x02\0\x10\0data"
        || &bytes[40..44] != ((n - 44) as u32).to_le_bytes()
    {
        return Err(INVALID);
    }
    Ok(bytes)
}

fn address(route: Route) -> &'static str {
    match route{
        Route::OpenaiAudio=>"https://api.openai.com/v1/audio/transcriptions",
        Route::GrokAudio=>"https://api.x.ai/v1/stt",
        Route::Scribe=>"https://api.elevenlabs.io/v1/speech-to-text",
        Route::RouterScribe|Route::RouterWhisper=>"https://openrouter.ai/api/v1/audio/transcriptions",
        Route::ElevenVoice=>"https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb?output_format=mp3_44100_128",
        Route::GrokVoice=>"https://api.x.ai/v1/tts",
        Route::RouterVoice=>"https://openrouter.ai/api/v1/audio/speech",
        Route::OpenaiText=>"https://api.openai.com/v1/responses",
        Route::ClaudeText=>"https://api.anthropic.com/v1/messages",
    }
}

pub(super) fn prepare(client: &Client, request: &Request, key: &str) -> Outcome<reqwest::Request> {
    let route = request.route;
    let mut header = HeaderValue::from_str(key).map_err(|_| INVALID)?;
    header.set_sensitive(true);
    let post = client.post(address(route));
    let post = match route.slot() {
        Slot::Anthropic => post
            .header("anthropic-version", "2023-06-01")
            .header("x-api-key", header),
        Slot::Elevenlabs => post.header("xi-api-key", header),
        _ => post.bearer_auth(key),
    };
    let model = route.model();
    let body = &request.body;
    let voice = &request.voice;
    let post = match route {
        Route::OpenaiAudio | Route::GrokAudio | Route::Scribe => {
            let file = multipart::Part::bytes(wav(body)?)
                .file_name("recording.wav")
                .mime_str("audio/wav")
                .map_err(|_| INVALID)?;
            let form = multipart::Form::new().part("file", file);
            post.multipart(if route == Route::Scribe {
                form.text("model_id", model)
                    .text("tag_audio_events", "false")
            } else {
                form.text("model", model)
            })
        }
        Route::RouterWhisper | Route::RouterScribe => {
            let provider = if route == Route::RouterScribe {
                "elevenlabs"
            } else {
                "groq"
            };
            post.json(
                &json!({"model":model, "input_audio":{"data":body,"format":"wav"},
                "provider":{"only":[provider],"allow_fallbacks":false}}),
            )
        }
        Route::ElevenVoice => post.json(&json!({"model_id":model,"text":body})),
        Route::RouterVoice => post.json(
            &json!({"model":model,"input":body,"voice":voice,"response_format":"mp3",
            "provider":{"only":["elevenlabs"],"allow_fallbacks":false}}),
        ),
        Route::GrokVoice => post.json(&json!({"text":body,"language":"auto","voice_id":voice})),
        Route::OpenaiText => {
            post.json(&json!({"model":model,"input":body,"max_output_tokens":256,"store":false}))
        }
        Route::ClaudeText => post.json(
            &json!({"model":model,"messages":[{"role":"user","content":body}],"max_tokens":256}),
        ),
    };
    post.build().map_err(|_| INVALID)
}

fn answer(route: Route, v: &Value) -> Outcome<Value> {
    if route.audio() {
        let text = v["text"]
            .as_str()
            .filter(|t| t.len() <= 128 * 1024)
            .ok_or(UNCERTAIN)?;
        return Ok(json!({"text":text}));
    }
    let usage = &v["usage"];
    let input = usage["input_tokens"].as_u64();
    let output = usage["output_tokens"].as_u64();
    let (text, read, write) = match route {
        Route::ClaudeText if v["stop_reason"] == "end_turn" && v["role"] == "assistant" => {
            let text = v["content"]
                .as_array()
                .ok_or(UNCERTAIN)?
                .iter()
                .filter(|part| part["type"] == "text")
                .filter_map(|part| part["text"].as_str())
                .collect::<String>();
            (
                text,
                usage["cache_read_input_tokens"].as_u64().unwrap_or(0),
                usage["cache_creation_input_tokens"].as_u64().unwrap_or(0),
            )
        }
        Route::OpenaiText if v["status"] == "completed" => {
            let text = v["output"]
                .as_array()
                .ok_or(UNCERTAIN)?
                .iter()
                .filter(|row| row["type"] == "message" && row["role"] == "assistant")
                .filter_map(|row| row["content"].as_array())
                .flatten()
                .filter(|part| part["type"] == "output_text")
                .filter_map(|part| part["text"].as_str())
                .collect::<String>();
            (
                text,
                usage["input_tokens_details"]["cached_tokens"]
                    .as_u64()
                    .unwrap_or(0),
                0,
            )
        }
        _ => return Err(UNCERTAIN),
    };
    let total = if route == Route::ClaudeText {
        input
            .and_then(|n| n.checked_add(read))
            .and_then(|n| n.checked_add(write))
    } else {
        input
    };
    if text.trim().is_empty() || text.len() > 8192 {
        return Err(UNCERTAIN);
    }
    Ok(json!({"text":text,"input":total,"output":output,"read":read,"write":write}))
}

pub(super) async fn complete(
    client: &Client,
    request: reqwest::Request,
    route: Route,
    key: &str,
) -> Outcome<Value> {
    let mut reply = client.execute(request).await.map_err(|_| UNCERTAIN)?;
    if reply.status() != reqwest::StatusCode::OK {
        return Err(UNCERTAIN);
    }
    let kind = reply
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .ok_or(UNCERTAIN)?
        .trim()
        .to_ascii_lowercase();
    let limit = if route.speech() {
        if !matches!(
            kind.as_str(),
            "audio/mpeg" | "audio/mp3" | "application/octet-stream"
        ) {
            return Err(UNCERTAIN);
        }
        16 * 1024 * 1024
    } else {
        if kind != "application/json" {
            return Err(UNCERTAIN);
        }
        2 * 1024 * 1024
    };
    let mut bytes = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| UNCERTAIN)? {
        if bytes.len() + chunk.len() > limit {
            return Err(UNCERTAIN);
        }
        bytes.extend_from_slice(&chunk);
    }
    if key.is_empty() || bytes.windows(key.len()).any(|s| s == key.as_bytes()) {
        return Err(UNCERTAIN);
    }
    if route.speech() {
        if bytes.len() < 128
            || !(bytes.starts_with(b"ID3") || bytes[0] == 0xff && bytes[1] & 0xe0 == 0xe0)
        {
            return Err(UNCERTAIN);
        }
        return Ok(json!({"audio":STANDARD.encode(bytes)}));
    }
    let parsed: Value = serde_json::from_slice(&bytes).map_err(|_| UNCERTAIN)?;
    let result = answer(route, &parsed)?;
    if result["text"].as_str().is_some_and(|s| s.contains(key)) {
        return Err(UNCERTAIN);
    }
    Ok(result)
}

pub(super) fn client() -> Outcome<Client> {
    Client::builder()
        .timeout(Duration::from_secs(90))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| INVALID)
}

pub(super) async fn exchange(work: &Request, key: &str) -> Outcome<Value> {
    let client = client()?;
    let req = prepare(&client, work, key)?;
    complete(&client, req, work.route, key).await
}
