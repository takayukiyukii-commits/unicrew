//! 公式 CLI の初期化応答から選択肢だけを読む。問い合わせに利用者の文を渡さない。
use super::Running;
use serde_json::Value;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};

const FAILED: &str = "MODEL_UNAVAILABLE";
const REQUEST: &[u8] = b"{\"type\":\"control_request\",\"request_id\":\"catalog\",\"request\":{\"subtype\":\"initialize\"}}\n";
const MAX: u64 = 2 * 1024 * 1024;

async fn exchange(
    mut input: impl AsyncWrite + Unpin,
    output: impl AsyncRead + Unpin,
) -> Result<Vec<Value>, String> {
    input.write_all(REQUEST).await.map_err(|_| FAILED)?;
    input.flush().await.map_err(|_| FAILED)?;
    let mut lines = BufReader::new(output.take(MAX)).lines();
    while let Some(line) = lines.next_line().await.map_err(|_| FAILED)? {
        let Ok(data) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if data["type"] == "control_request" {
            return Err(FAILED.into());
        }
        if data["type"] == "control_response" && data["response"]["request_id"] == "catalog" {
            if data["response"]["subtype"] != "success" {
                return Err(FAILED.into());
            }
            let mut content = data["response"]["response"]["models"].clone();
            let rows = content
                .as_array_mut()
                .filter(|rows| rows.len() <= 256)
                .ok_or(FAILED)?;
            return Ok(std::mem::take(rows));
        }
    }
    Err(FAILED.into())
}

pub(crate) async fn connected() -> Result<Vec<Value>, String> {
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
    ])
    .current_dir(empty.path())
    .env("DISABLE_AUTOUPDATER", "1")
    .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    let mut process = Running::launch(&mut cmd).map_err(|_| FAILED)?;
    let result = match (process.child.stdin.take(), process.child.stdout.take()) {
        (Some(input), Some(output)) => {
            tokio::time::timeout(Duration::from_secs(25), exchange(input, output))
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
        let rows = exchange(&mut sent, messages.as_bytes()).await.unwrap();
        assert_eq!(sent, REQUEST);
        assert_eq!(rows, [serde_json::json!({"value":"opus"})]);
        for out in ["", "{\"type\":\"control_request\"}\n", "{\"type\":\"control_response\",\"response\":{\"request_id\":\"catalog\",\"subtype\":\"error\"}}\n"] {
            assert_eq!(exchange(Vec::new(),out.as_bytes()).await.unwrap_err(), FAILED);
        }
    }
}
