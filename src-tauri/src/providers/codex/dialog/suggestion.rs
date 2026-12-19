//! 確定した会話から入力候補を一度だけ受け取る。返事の消費量と別に届く数字を添える。
//! Codex CLI 0.178 の app-server generate-json-schema --experimental にある
//! ThreadSampleParams と ThreadSampleResponse。古い版の拒否で元の返答を失敗にしない。

use super::*;

const PROMPT: &str = "Suggest one short, likely next message from the user, in their language. Output just that message on one line. If the task is finished or the next step is unclear, return an empty string. Never use tools, invent approvals, include private information or issue commands.";

fn suggested(session: &str, turn: &str, answer: &Value) -> Result<Event> {
    if answer["sourceTurnId"] != turn
        || !answer["responseId"]
            .as_str()
            .is_some_and(|id| !id.is_empty())
    {
        return Err(failed());
    }
    Ok(Event::PromptSuggestion {
        session_id: session.to_owned(),
        turn: Some(turn.to_owned()),
        text: answer["text"]
            .as_str()
            .filter(|text| text.len() <= 1024)
            .map(str::to_owned),
        usage: usage(answer),
    })
}

impl Dialog {
    pub(super) async fn sample(
        &self,
        input: &mut (impl AsyncBufRead + Unpin),
        out: &mut (impl AsyncWrite + Unpin),
        thread: &str,
        turn: &str,
    ) -> Result<()> {
        // 直後に続きが来れば、補助の依頼自体を出さない。
        tokio::time::sleep(Duration::from_millis(200)).await;
        let id = self.sequence.fetch_add(1, Ordering::Relaxed);
        write(
            out,
            json!({"id":id,"method":"thread/sample","params":{
                "threadId":thread,"expectedTurnId":turn,"prompt":PROMPT,"effort":"low",
                "disableMcp":true,"allowInProgressTurn":false,"stream":false
            }}),
        )
        .await?;
        loop {
            let packet = read(input).await?;
            if packet.get("id").is_some() {
                if packet["id"] != id || packet.get("method").is_some() {
                    return Err(failed());
                }
                if packet.get("error").is_some() {
                    eprintln!("[unicrew/codex] 入力候補を取得できませんでした");
                    return Err(unavailable());
                }
                return self.event(suggested(&self.sid, turn, &packet["result"])?);
            }
            match packet["method"].as_str() {
                Some("account/rateLimits/updated") => self.rate_limits(&packet["params"])?,
                Some("thread/status/changed")
                    if packet["params"]["threadId"] == thread
                        && packet["params"]["status"]["type"] == "idle" => {}
                _ => return Err(failed()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn attach_sample_usage_even_without_text() {
        let mut response = json!({"responseId":"r","sourceTurnId":"a","text":null,
            "inputTokens":16169,"cachedInputTokens":16114,"outputTokens":7});
        assert!(suggested("s", "other", &response).is_err());
        let Event::PromptSuggestion {
            usage: Some(u),
            text: None,
            ..
        } = suggested("s", "a", &response).unwrap()
        else {
            panic!()
        };
        assert_eq!(
            u,
            json!({"input_tokens":16169,"cached_input_tokens":16114,"output_tokens":7})
        );
        response["text"] = json!("続きはありますか？");
        let Event::PromptSuggestion {
            usage: Some(_),
            text: Some(text),
            turn: Some(turn),
            ..
        } = suggested("s", "a", &response).unwrap()
        else {
            panic!()
        };
        assert_eq!(turn, "a");
        assert_eq!(text, "続きはありますか？");
        response["text"] = json!("長".repeat(500));
        response["cachedInputTokens"] = json!(17000);
        assert!(matches!(
            suggested("s", "a", &response),
            Ok(Event::PromptSuggestion {
                text: None,
                usage: None,
                ..
            })
        ));
    }

    #[test]
    fn claude_suggestion_is_not_an_answer_or_command() {
        use crate::providers::stream_parser::parse_line;
        let ev = parse_line(
            "qa",
            r#"{"type":"prompt_suggestion","suggestion":"次に何を確認する？"}"#,
        );
        assert!(
            matches!(&ev[..],[Event::PromptSuggestion{session_id,turn:None,usage:None,text:Some(text)}]
            if session_id=="qa"&&text=="次に何を確認する？")
        );
        assert!(parse_line("qa", r#"{"type":"prompt_suggestion","suggestion":{}}"#).is_empty());
    }
}
