//! 公式 CLI に、選べるモデルと契約の残りだけを聞く。問い合わせに利用者の文を渡さない。
use super::Running;
use serde_json::Value;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};

const FAILED: &str = "MODEL_UNAVAILABLE";
/// 問い合わせの番号と中身。最初に必ず CATALOG を送る（CLI は、これに答えるまでほかを受け付けない）。
const CATALOG: (&str, &str) = ("catalog", r#"{"subtype":"initialize"}"#);
/// この PC の会話の記録は調べさせない（大きいと何十秒もかかる。使うのは契約の残りだけ）。
const USAGE: (&str, &str) = ("usage", r#"{"subtype":"get_usage","skip_behaviors":true}"#);
const MAX: u64 = 2 * 1024 * 1024;

fn request((id, body): (&str, &str)) -> String {
    format!("{{\"type\":\"control_request\",\"request_id\":\"{id}\",\"request\":{body}}}\n")
}

/// 1つずつ聞いて、最後の答えを返す。
async fn exchange(
    mut input: impl AsyncWrite + Unpin,
    output: impl AsyncRead + Unpin,
    asks: &[(&str, &str)],
) -> Result<Value, String> {
    let mut lines = BufReader::new(output.take(MAX)).lines();
    let mut answer = Value::Null;
    for ask in asks {
        input.write_all(request(*ask).as_bytes()).await.map_err(|_| FAILED)?;
        input.flush().await.map_err(|_| FAILED)?;
        answer = loop {
            let line = lines.next_line().await.map_err(|_| FAILED)?.ok_or(FAILED)?;
            let Ok(mut data) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if data["type"] == "control_request" {
                return Err(FAILED.into());
            }
            if data["type"] == "control_response" && data["response"]["request_id"] == ask.0 {
                if data["response"]["subtype"] != "success" {
                    return Err(FAILED.into());
                }
                break data["response"]["response"].take();
            }
        };
    }
    Ok(answer)
}

pub(crate) async fn connected() -> Result<Vec<Value>, String> {
    let mut answer = ask(&[CATALOG]).await?;
    let rows = answer["models"]
        .as_array_mut()
        .filter(|rows| rows.len() <= 256)
        .ok_or(FAILED)?;
    Ok(std::mem::take(rows))
}

/// 契約の枠と残り。モデルには何も送らない。
pub(crate) async fn usage() -> Result<Value, String> {
    ask(&[CATALOG, USAGE]).await
}

async fn ask(asks: &[(&str, &str)]) -> Result<Value, String> {
    let empty = tempfile::tempdir().map_err(|_| FAILED)?;
    let mut cmd = crate::build_silent_command("claude");
    cmd.args([
        "-p",
        "--verbose",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--tools",
        "",
        "--permission-mode",
        "dontAsk",
        // 本人が入れたフックを、聞くたびに動かさない。
        "--settings",
        r#"{"disableAllHooks":true}"#,
    ])
    .current_dir(empty.path())
    .env("DISABLE_AUTOUPDATER", "1")
    .env("DISABLE_TELEMETRY", "1")
    .env("DISABLE_ERROR_REPORTING", "1")
    .env("ENABLE_CLAUDEAI_MCP_SERVERS", "false")
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    let mut process = Running::launch(&mut cmd).map_err(|_| FAILED)?;
    let result = match (process.child.stdin.take(), process.child.stdout.take()) {
        (Some(input), Some(output)) => {
            tokio::time::timeout(Duration::from_secs(25), exchange(input, output, asks))
                .await
                .unwrap_or_else(|_| Err(FAILED.to_owned()))
        }
        _ => Err(FAILED.to_owned()),
    };
    process.stop().await.map_err(|_| FAILED)?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn only_initialization_can_be_sent() {
        let messages = concat!(
            "{\"type\":\"system\",\"subtype\":\"init\",\"models\":[{\"value\":\"no\"}]}\n",
            "{\"type\":\"control_response\",\"response\":{\"request_id\":\"old\",\"subtype\":\"success\",\"response\":{\"models\":[]}}}\n",
            "{\"type\":\"control_response\",\"response\":{\"request_id\":\"catalog\",\"subtype\":\"success\",\"response\":{\"models\":[{\"value\":\"opus\"}]}}}\n");
        let mut sent = Vec::new();
        let answer = exchange(&mut sent, messages.as_bytes(), &[CATALOG]).await.unwrap();
        assert_eq!(String::from_utf8(sent).unwrap(),
            "{\"type\":\"control_request\",\"request_id\":\"catalog\",\"request\":{\"subtype\":\"initialize\"}}\n");
        assert_eq!(answer["models"], serde_json::json!([{"value":"opus"}]));
        for out in ["", "{\"type\":\"control_request\"}\n", "{\"type\":\"control_response\",\"response\":{\"request_id\":\"catalog\",\"subtype\":\"error\"}}\n"] {
            assert_eq!(exchange(Vec::new(), out.as_bytes(), &[CATALOG]).await.unwrap_err(), FAILED);
        }
    }

    #[tokio::test]
    async fn limits_are_asked_after_the_start_without_a_message() {
        let start = "{\"type\":\"control_response\",\"response\":{\"request_id\":\"catalog\",\"subtype\":\"success\",\"response\":{\"account\":{\"email\":\"private\"}}}}\n";
        let limits = "{\"type\":\"control_response\",\"response\":{\"request_id\":\"usage\",\"subtype\":\"success\",\"response\":{\"rate_limits_available\":true}}}\n";
        let mut sent = Vec::new();
        let answer = exchange(&mut sent, format!("{start}{limits}").as_bytes(), &[CATALOG, USAGE]).await.unwrap();
        // 始めの答えに入っている本人の情報は、返さない。
        assert_eq!(answer, serde_json::json!({"rate_limits_available":true}));
        let sent = String::from_utf8(sent).unwrap();
        assert_eq!(sent, request(CATALOG) + &request(USAGE));
        assert!(serde_json::from_str::<Value>(sent.lines().last().unwrap()).unwrap()["request"]["skip_behaviors"] == true);
        assert!(!sent.contains("\"user\""));
        // 始めの答えだけで終わったら、残りが読めたことにしない。
        assert_eq!(exchange(Vec::new(), start.as_bytes(), &[CATALOG, USAGE]).await.unwrap_err(), FAILED);
    }

    #[tokio::test]
    #[ignore = "手元の公式 CLI で、ログイン済みの Claude の契約の利用枠だけを確認する"]
    async fn live_claude_limits() {
        let answer = usage().await.expect("利用枠を取得できなかった");
        println!("{}", answer["rate_limits"]);
        assert!(answer["rate_limits_available"].is_boolean());
    }
}
