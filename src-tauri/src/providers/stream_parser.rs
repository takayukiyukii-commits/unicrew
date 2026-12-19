//! `claude --output-format stream-json` の出力を `NormalizedEvent` に変換する。
//!
//! claude CLI の stream-json 仕様（公式 cli.js より、2026-05 時点）:
//!
//! ```text
//! {"type":"system","subtype":"init", session_id, model, ...}
//! {"type":"user","message":{"role":"user","content":[{"type":"text","text":"..."}]}}
//! {"type":"assistant","message":{"id":..,"content":[{type:"text",text}|{type:"tool_use",id,name,input}], "usage":{...}}}
//! {"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id","content","is_error"}]}}
//! {"type":"stream_event","event":{type:"content_block_delta", delta:{type:"text_delta",text}}}  // --include-partial-messages 時のみ
//! {"type":"result","subtype":"success", result, total_cost_usd, usage, session_id, num_turns, ...}
//! ```
//!
//! 本パーサーは行単位 JSON を受け取って `Vec<NormalizedEvent>` を返す
//! （1行が複数の React イベントに分解されることがあるため Vec）。

use crate::providers::types::NormalizedEvent;
use serde_json::Value;

mod ledger;
mod tasks;

/// 1行の stream-json を 0..n 個の NormalizedEvent に変換する。
pub fn parse_line(session_id: &str, line: &str) -> Vec<NormalizedEvent> {
    let line = line.trim();
    if line.is_empty() {
        return vec![];
    }
    let v: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => {
            return vec![NormalizedEvent::Error {
                session_id: session_id.to_string(),
                message: format!("stream-json parse error at {}:{}", e.line(), e.column()),
            }];
        }
    };

    parse_record(session_id, v)
}

/// 返事が終わるまで、行をまたいで覚えておくこと。
#[derive(Default)]
pub struct ClaudeReply {
    /// 同じ会話の使用量が累計へ繰り越されている可能性がある。
    previous: bool,
    /// result まで覚えておく失敗の種類。
    problem: Option<String>,
    /// いま書いている文の番号。
    writing: Option<String>,
    /// 書いている途中から渡した文の番号。確定した文が同じ番号で届いたら、重ねて渡さない。
    streamed: Option<String>,
}

impl ClaudeReply {
    pub fn new(resume: bool) -> Self {
        Self { previous: resume, ..Self::default() }
    }
}

/// Claude の1行を読む。返事の失敗（ログイン切れ・利用枠・通信など）は、英語の1行が AI の文として届いてから
/// result で終わる。その文は返事に混ぜず、result に「claude_error:種類:HTTP の番号:元の文」として付ける
/// （言葉にするのは lib/office/agent-failure.ts）。
/// 書いている途中の文は stream_event で少しずつ届き、書き終わると同じ番号の assistant でもう一度まとめて届く。
pub fn parse_claude_line(session_id: &str, line: &str, reply: &mut ClaudeReply) -> Vec<NormalizedEvent> {
    let Ok(mut v) = serde_json::from_str::<Value>(line.trim()) else {
        return parse_line(session_id, line);
    };
    let mine = v["parent_tool_use_id"].is_null();
    let drop_text = match v["type"].as_str() {
        Some("stream_event") => {
            // Claude が呼んだ別の担当の文は、この返事に混ぜない。番号の無い文は、確定した物だけを使う。
            if !mine {
                return vec![];
            }
            if v["event"]["type"] == "message_start" {
                reply.writing = v["event"]["message"]["id"].as_str().map(str::to_owned);
            }
            let events = if reply.writing.is_some() { parse_record(session_id, v) } else { vec![] };
            if !events.is_empty() {
                reply.streamed = reply.writing.clone();
            }
            return events;
        }
        Some("assistant") => {
            let error = v["error"].as_str().map(str::to_owned);
            let failed = error.is_some();
            // 途中で持ち直した失敗や、Claude が呼んだ別の担当の失敗を、この返事の理由にしない。
            if mine {
                reply.problem = error;
            }
            failed || (reply.streamed.is_some() && v["message"]["id"].as_str() == reply.streamed.as_deref())
        }
        _ => false,
    };
    let reason = (v["type"] == "result").then(|| claude_error(&v, reply.problem.take())).flatten();
    if v["type"] == "result" {
        ledger::mark(&mut v, !reply.previous);
        reply.previous = true;
    }
    let mut events = parse_record(session_id, v);
    if drop_text {
        events.retain(|e| !matches!(e, NormalizedEvent::AssistantText { .. }));
    }
    if let (Some(reason), [NormalizedEvent::Result { subtype, .. }]) = (reason, &mut events[..]) {
        *subtype = reason;
    }
    events
}

/// 失敗で終わった返事の理由。API の失敗は subtype が "success" のままなので、is_error で見分ける。
fn claude_error(v: &Value, problem: Option<String>) -> Option<String> {
    if v["is_error"] != true {
        return None;
    }
    let errors = v["errors"].as_array().into_iter().flatten().filter_map(Value::as_str).collect::<Vec<_>>().join("\n");
    let text = [v["result"].as_str(), Some(&*errors), v["subtype"].as_str()]
        .into_iter()
        .flatten()
        .find(|text| !text.trim().is_empty())
        .unwrap_or_default();
    let status = v["api_error_status"].as_u64().map(|n| n.to_string()).unwrap_or_default();
    Some(format!("claude_error:{}:{status}:{text}", problem.as_deref().unwrap_or("unknown")))
}

pub(super) fn parse_record(session_id: &str, v: Value) -> Vec<NormalizedEvent> {
    let event_type = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
    match event_type {
        "system" => parse_system(session_id, &v),
        "assistant" => parse_assistant(session_id, &v),
        "user" => parse_user(session_id, &v),
        "stream_event" => parse_stream_event(session_id, &v),
        "result" => parse_result(session_id, &v),
        "prompt_suggestion" => v["suggestion"].as_str().filter(|s| s.len() <= 1024 && v["parent_tool_use_id"].is_null())
            .map(|text| NormalizedEvent::PromptSuggestion {
                session_id: session_id.to_owned(), turn: None,
                text: Some(text.to_owned()), usage: None,
            }).into_iter().collect(),
        // CLI が通知した枠の数字だけを渡す。載っていない率は 0 とみなさない。
        "rate_limit_event" => ["five_hour", "seven_day"]
            .into_iter()
            .filter_map(|window| {
                let info = v.get("rate_limit_info")?;
                let row = info.get("unifiedWindows").and_then(|w| w.get(window))
                    .or_else(|| (info.get("rateLimitType")?.as_str()? == window).then_some(info))?;
                let utilization = row.get("utilization")?.as_f64()?;
                let resets_at = row.get("resetsAt")?.as_u64()?;
                if !(0.0..=1.0).contains(&utilization) || resets_at == 0 {
                    return None;
                }
                Some(NormalizedEvent::RateLimit {
                    session_id: session_id.to_owned(),
                    window: window.to_owned(),
                    utilization,
                    resets_at,
                    source: None,
                    observed_at: None,
                })
            })
            .collect(),
        // 承認要求。`--permission-prompt-tool stdio` を渡したときだけ流れてくる。
        // 渡していなければ CLI は control_request を出さないので、この分岐は素通りする。
        "control_request" => match extract_permission_request(&v) {
            Some(ask) => vec![NormalizedEvent::PermissionRequest {
                session_id: session_id.to_string(),
                request_id: ask.request_id,
                input: if ask.tool_name == "AskUserQuestion" && !super::questions::plain(&ask.input) {
                    Value::Null
                } else { ask.input },
                tool_name: ask.tool_name,
            }],
            None => vec![],
        },
        // それ以外の error 等は CLI 側で stderr に出るので、stdout には基本来ない
        _ => vec![],
    }
}

/// CLI が stdout に流してくる承認要求（`can_use_tool`）から、UI 表示と返信に要る値を取り出す。
///
/// 実物の形（2026-09-01 実測）:
/// ```text
/// {"type":"control_request","request_id":"...","request":{
///    "subtype":"can_use_tool","tool_name":"mcp__probe__ping","display_name":"Ping",
///    "input":{},"tool_use_id":"toolu_...",
///    "permission_suggestions":[{"type":"addRules","rules":[{"toolName":"mcp__probe__ping"}],
///                              "behavior":"allow","destination":"localSettings"}]}}
/// ```
/// `suggestions` は「次回から聞かないでいい」を CLI 自身に覚えさせるための材料。
/// UNICREW が設定ファイルを書くわけではなく、そのまま返すと CLI が書く。
pub struct PermissionAsk {
    pub mcp_form: bool,
    pub request_id: String,
    pub tool_name: String,
    pub input: Value,
    pub suggestions: Value,
}

pub fn extract_permission_request(v: &Value) -> Option<PermissionAsk> {
    if v.get("type").and_then(|x| x.as_str()) != Some("control_request") {
        return None;
    }
    let request_id = v.get("request_id").and_then(|x| x.as_str())?.to_string();
    let req = v.get("request")?;
    if req["subtype"] == "elicitation" {
        return Some(PermissionAsk {
            request_id, mcp_form:true, tool_name:"AskUserQuestion".into(),
            input:super::mcp_form::claude(req), suggestions:Value::Null,
        });
    }
    if req.get("subtype").and_then(|x| x.as_str()) != Some("can_use_tool") {
        return None;
    }
    // 表示名があればそちらを優先（MCP ツールは tool_name が mcp__server__tool で読みにくい）
    let tool_name = req
        .get("tool_name")
        .and_then(|x| x.as_str())
        .unwrap_or("permission")
        .to_string();
    Some(PermissionAsk {
        mcp_form: false,
        request_id,
        tool_name,
        input: req.get("input").cloned().unwrap_or(Value::Null),
        suggestions: req
            .get("permission_suggestions")
            .cloned()
            .unwrap_or(Value::Null),
    })
}

fn parse_system(session_id: &str, v: &Value) -> Vec<NormalizedEvent> {
    if v["subtype"] == "background_tasks_changed" {
        return tasks::snapshot(session_id, v).into_iter().collect();
    }
    if v["subtype"] == "compact_boundary" {
        return vec![NormalizedEvent::ContextCompacted {session_id:session_id.to_owned()}];
    }
    // init イベントは UI 側で特別扱いせず、Ready で代替。
    // ただし `system.init` 内に CLI 側の本物 session_id があれば、
    // 永続化用に CliSessionId イベントも一緒に送る。
    let mut out = vec![NormalizedEvent::Ready {
        session_id: session_id.to_string(),
    }];
    if let Some(cli_sid) = v.get("session_id").and_then(|s| s.as_str()) {
        if !cli_sid.is_empty() {
            out.push(NormalizedEvent::CliSessionId {
                session_id: session_id.to_string(),
                cli_session_id: cli_sid.to_string(),
                on_this_pc: false,
           });
        }
    }
    out
}

fn parse_assistant(session_id: &str, v: &Value) -> Vec<NormalizedEvent> {
    let mut out = Vec::new();
    let Some(message) = v.get("message") else {
        return out;
    };

    if let Some(content) = message.get("content").and_then(|c| c.as_array()) {
        for block in content {
            let block_type = block.get("type").and_then(|x| x.as_str()).unwrap_or("");
            match block_type {
                "text" => {
                    if let Some(text) = block.get("text").and_then(|x| x.as_str()) {
                        out.push(NormalizedEvent::AssistantText {
                            session_id: session_id.to_string(),
                            text: text.to_string(),
                        });
                    }
                }
                "tool_use" => {
                    let tool_use_id = block
                        .get("id")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string();
                    let tool_name = block
                        .get("name")
                        .and_then(|x| x.as_str())
                        .unwrap_or("")
                        .to_string();
                    let tool_input = block.get("input").cloned().unwrap_or(Value::Null);
                    out.push(NormalizedEvent::ToolUse {
                        session_id: session_id.to_string(),
                        tool_use_id,
                        tool_name,
                        tool_input,
                    });
                }
                "thinking" => {
                    // 思考ブロックは現状 UI に流さない（オプション）
                }
                _ => {}
            }
        }
    }

    if let Some(usage) = message.get("usage") {
        let input_tokens = usage.get("input_tokens").and_then(|x| x.as_u64());
        let output_tokens = usage.get("output_tokens").and_then(|x| x.as_u64());
        let cache_read_tokens = usage.get("cache_read_input_tokens").and_then(|x| x.as_u64());
        let cache_creation_tokens = usage.get("cache_creation_input_tokens").and_then(|x| x.as_u64());
        if input_tokens.is_some() || output_tokens.is_some() {
            out.push(NormalizedEvent::UsageDelta {
                session_id: session_id.to_string(),
                input_tokens,
                output_tokens,
                cache_read_tokens,
                cache_creation_tokens,
                cache_ttl_minutes: super::claude_context::cache_minutes(usage),
                iteration_input_tokens: super::claude_context::last_iteration_input(usage),
            });
        }
    }

    out
}

fn parse_user(session_id: &str, v: &Value) -> Vec<NormalizedEvent> {
    // user message のうち、`tool_result` 含むものは ToolResult として出す。
    // 通常のユーザー入力は React 側で既に表示しているのでスキップ。
    let mut out = Vec::new();
    let Some(message) = v.get("message") else {
        return out;
    };
    let Some(content) = message.get("content").and_then(|c| c.as_array()) else {
        return out;
    };
    for block in content {
        let block_type = block.get("type").and_then(|x| x.as_str()).unwrap_or("");
        if block_type == "tool_result" {
            let tool_use_id = block
                .get("tool_use_id")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let is_error = block
                .get("is_error")
                .and_then(|x| x.as_bool())
                .unwrap_or(false);
            let content_val = block
                .get("content")
                .cloned()
                .unwrap_or(Value::Null);
            out.push(NormalizedEvent::ToolResult {
                session_id: session_id.to_string(),
                tool_use_id,
                is_error,
                content: content_val,
            });
        }
    }
    out
}

fn parse_stream_event(session_id: &str, v: &Value) -> Vec<NormalizedEvent> {
    // --include-partial-messages 時の差分イベント。現状は text_delta だけ拾い AssistantText に流す。
    let Some(event) = v.get("event") else {
        return vec![];
    };
    let event_type = event.get("type").and_then(|x| x.as_str()).unwrap_or("");
    if event_type == "content_block_delta" {
        let Some(delta) = event.get("delta") else {
            return vec![];
        };
        if delta.get("type").and_then(|x| x.as_str()) == Some("text_delta") {
            if let Some(text) = delta.get("text").and_then(|x| x.as_str()) {
                if !text.is_empty() {
                    return vec![NormalizedEvent::AssistantText {
                        session_id: session_id.to_string(),
                        text: text.to_string(),
                    }];
                }
            }
        }
    }
    vec![]
}

fn parse_result(session_id: &str, v: &Value) -> Vec<NormalizedEvent> {
    let subtype = v
        .get("subtype")
        .and_then(|x| x.as_str())
        .unwrap_or("unknown")
        .to_string();
    let cost_usd = v.get("total_cost_usd").and_then(|x| x.as_f64());
    let usage = v.get("usage").cloned();
    vec![NormalizedEvent::Result {
        session_id: session_id.to_string(),
        subtype,
        cost_usd,
        usage,
    }]
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_only_reported_windows() {
        let events = parse_line("one", r#"{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"seven_day":{"utilization":0.37,"resetsAt":1797393600},"five_hour":{"resetsAt":111}}}}"#);
        assert!(matches!(&events[..], [NormalizedEvent::RateLimit { window, utilization, resets_at: 1797393600, .. }] if window == "seven_day" && *utilization == 0.37));
        for line in [
            r#"{"type":"rate_limit_event","rate_limit_info":{"rateLimitType":"five_hour","utilization":1.5,"resetsAt":12}}"#,
            r#"{"type":"rate_limit_event","rate_limit_info":{"rateLimitType":"seven_day","utilization":0.1}}"#,
        ] {
            assert!(parse_line("one", line).is_empty());
        }
    }

    use super::*;

    #[test]
    fn parse_assistant_text_block() {
        let line = r#"{"type":"assistant","message":{"id":"msg_1","content":[{"type":"text","text":"hello"}],"usage":{"input_tokens":10,"output_tokens":5}}}"#;
        let events = parse_line("sess1", line);
        assert_eq!(events.len(), 2); // text + usage
        match &events[0] {
            NormalizedEvent::AssistantText { text, .. } => assert_eq!(text, "hello"),
            _ => panic!("expected AssistantText"),
        }
    }

    #[test]
    fn parse_tool_use_block() {
        let line = r#"{"type":"assistant","message":{"id":"msg_2","content":[{"type":"tool_use","id":"tu_1","name":"Bash","input":{"command":"ls"}}]}}"#;
        let events = parse_line("sess1", line);
        assert_eq!(events.len(), 1);
        match &events[0] {
            NormalizedEvent::ToolUse {
                tool_name,
                tool_use_id,
                ..
            } => {
                assert_eq!(tool_name, "Bash");
                assert_eq!(tool_use_id, "tu_1");
            }
            _ => panic!("expected ToolUse"),
        }
    }

    #[test]
    fn parse_result_event() {
        let line = r#"{"type":"result","subtype":"success","result":"done","total_cost_usd":0.0023,"usage":{"input_tokens":100,"output_tokens":50},"session_id":"abc"}"#;
        let events = parse_line("sess1", line);
        assert_eq!(events.len(), 1);
        match &events[0] {
            NormalizedEvent::Result {
                subtype, cost_usd, ..
            } => {
                assert_eq!(subtype, "success");
                assert_eq!(*cost_usd, Some(0.0023));
            }
            _ => panic!("expected Result"),
        }
    }

    #[test]
    fn only_first_result_without_resume_starts_from_zero() {
        for resumed in [true, false] {
            let mut state = ClaudeReply::new(resumed);
            for first in [true, false] {
                let lines = parse_claude_line("s", r#"{"type":"result","subtype":"success"}"#, &mut state);
                assert!(matches!(&lines[..], [NormalizedEvent::Result { usage:Some(u), .. }]
                    if u["claudeTotals"]["fresh"] == (first && !resumed)));
            }
            let errors = parse_claude_line("s", "private contents", &mut state);
            assert!(matches!(&errors[..], [NormalizedEvent::Error { message, .. }] if !message.contains("private")));
        }
    }

    fn claude_turn(lines: &[&str]) -> Vec<NormalizedEvent> {
        let mut reply = ClaudeReply::default();
        lines.iter().flat_map(|line| parse_claude_line("s", line, &mut reply)).collect()
    }

    fn claude_texts(lines: &[&str]) -> Vec<String> {
        claude_turn(lines).into_iter().filter_map(|e| match e {
            NormalizedEvent::AssistantText { text, .. } => Some(text),
            _ => None,
        }).collect()
    }

    #[test]
    fn a_claude_reply_arrives_while_it_is_written_and_only_once() {
        let start = |id: &str| format!(r#"{{"type":"stream_event","parent_tool_use_id":null,"event":{{"type":"message_start","message":{{"id":"{id}"}}}}}}"#);
        let piece = |text: &str| format!(r#"{{"type":"stream_event","parent_tool_use_id":null,"event":{{"type":"content_block_delta","index":0,"delta":{{"type":"text_delta","text":"{text}"}}}}}}"#);
        let whole = |id: &str, text: &str| format!(r#"{{"type":"assistant","parent_tool_use_id":null,"message":{{"id":"{id}","content":[{{"type":"text","text":"{text}"}}]}}}}"#);
        let texts = |lines: &[String]| claude_texts(&lines.iter().map(String::as_str).collect::<Vec<_>>());
        assert_eq!(texts(&[start("a"), piece("は"), piece("い"), whole("a", "はい")]), ["は", "い"]);
        // 途中の文が届かなかった番号（失敗の知らせ・古い Claude など）は、確定した文を使う。
        assert_eq!(texts(&[start("a"), piece("は"), whole("a", "は"), whole("b", "次")]), ["は", "次"]);
        assert_eq!(texts(&[start("a"), whole("a", "まとめて")]), ["まとめて"]);
        assert_eq!(texts(&[whole("a", "まとめて")]), ["まとめて"]);
        // 1つの依頼で何度も書くときも、番号ごとに見分ける。
        assert_eq!(texts(&[start("a"), piece("1"), whole("a", "1"), start("b"), piece("2"), whole("b", "2")]), ["1", "2"]);
        // 番号が分からないまま届いた途中の文は使わない。確定した文と見分けられず、二重に出るため。
        assert_eq!(texts(&[piece("は"), whole("a", "はい")]), ["はい"]);
    }

    #[test]
    fn the_tools_and_usage_of_a_streamed_claude_message_still_arrive() {
        let events = claude_turn(&[
            r#"{"type":"stream_event","event":{"type":"message_start","message":{"id":"a"}}}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"見ます"}}}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{"}}}"#,
            r#"{"type":"assistant","message":{"id":"a","content":[{"type":"text","text":"見ます"}]}}"#,
            r#"{"type":"assistant","message":{"id":"a","content":[{"type":"tool_use","id":"t","name":"Read","input":{}}],"usage":{"input_tokens":3,"output_tokens":4}}}"#,
        ]);
        assert!(matches!(&events[..], [NormalizedEvent::AssistantText { text, .. }, NormalizedEvent::ToolUse { .. }, NormalizedEvent::UsageDelta { .. }] if text == "見ます"), "{events:?}");
    }

    #[test]
    fn the_words_of_a_helper_do_not_mix_into_the_reply() {
        let texts = claude_texts(&[
            r#"{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"message_start","message":{"id":"a"}}}"#,
            r#"{"type":"stream_event","parent_tool_use_id":"toolu_1","event":{"type":"message_start","message":{"id":"h"}}}"#,
            r#"{"type":"stream_event","parent_tool_use_id":"toolu_1","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"担当の文"}}}"#,
            r#"{"type":"stream_event","parent_tool_use_id":null,"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"本文"}}}"#,
            r#"{"type":"assistant","parent_tool_use_id":null,"message":{"id":"a","content":[{"type":"text","text":"本文"}]}}"#,
        ]);
        assert_eq!(texts, ["本文"]);
    }

    #[test]
    fn a_failed_claude_reply_is_a_failure_with_its_reason_and_not_the_words_of_the_ai() {
        let events = claude_turn(&[
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"途中まで"}]},"parent_tool_use_id":null}"#,
            r#"{"type":"assistant","error":"rate_limit","message":{"content":[{"type":"text","text":"You've hit your limit"}],"usage":{"input_tokens":0,"output_tokens":0}},"parent_tool_use_id":null}"#,
            r#"{"type":"result","subtype":"success","is_error":true,"api_error_status":429,"result":"You've hit your limit","total_cost_usd":0.5,"usage":{"input_tokens":3}}"#,
        ]);
        let texts: Vec<_> = events.iter().filter_map(|e| match e {
            NormalizedEvent::AssistantText { text, .. } => Some(text.as_str()),
            _ => None,
        }).collect();
        assert_eq!(texts, ["途中まで"]);
        // 使用量と料金は、失敗でも数える。
        assert!(matches!(events.last(), Some(NormalizedEvent::Result { subtype, cost_usd: Some(c), usage: Some(_), .. })
            if subtype == "claude_error:rate_limit:429:You've hit your limit" && *c == 0.5));
    }

    #[test]
    fn a_failure_that_claude_recovered_from_is_not_blamed_for_the_reply() {
        let failed = r#"{"type":"assistant","error":"server_error","message":{"content":[{"type":"text","text":"API Error"}]}}"#;
        let fine = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"できました"}]}}"#;
        let helper = r#"{"type":"assistant","error":"authentication_failed","parent_tool_use_id":"toolu_1","message":{"content":[]}}"#;
        let done = r#"{"type":"result","subtype":"success","is_error":false,"result":"できました"}"#;
        let broken = r#"{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["boom","again"]}"#;
        let last = |lines: &[&str]| match claude_turn(lines).pop() {
            Some(NormalizedEvent::Result { subtype, .. }) => subtype,
            other => panic!("{other:?}"),
        };
        assert_eq!(last(&[failed, fine, done]), "success");
        assert_eq!(last(&[failed, done, broken]), "claude_error:unknown::boom\nagain");
        assert_eq!(last(&[failed, fine, helper, broken]), "claude_error:unknown::boom\nagain");
        assert_eq!(last(&[r#"{"type":"result","subtype":"error_max_turns","is_error":false}"#]), "error_max_turns");
        assert_eq!(last(&[r#"{"type":"result","subtype":"error_max_turns","is_error":true}"#]), "claude_error:unknown::error_max_turns");
    }

    #[test]
    fn parse_tool_result_in_user_message() {
        let line = r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu_1","content":"file contents","is_error":false}]}}"#;
        let events = parse_line("sess1", line);
        assert_eq!(events.len(), 1);
        match &events[0] {
            NormalizedEvent::ToolResult {
                tool_use_id,
                is_error,
                ..
            } => {
                assert_eq!(tool_use_id, "tu_1");
                assert!(!*is_error);
            }
            _ => panic!("expected ToolResult"),
        }
    }

    #[test]
    fn parses_can_use_tool_control_request() {
        let line = r#"{"type":"control_request","request_id":"req_7","request":{"subtype":"can_use_tool","tool_name":"mcp__probe__ping","input":{"a":1},"permission_suggestions":[{"type":"addRules","behavior":"allow"}]}}"#;
        let evs = parse_line("s1", line);
        assert_eq!(evs.len(), 1);
        match &evs[0] {
            NormalizedEvent::PermissionRequest {
                request_id,
                tool_name,
                input,
                ..
            } => {
                assert_eq!(request_id, "req_7");
                assert_eq!(tool_name, "mcp__probe__ping");
                assert_eq!(input.get("a").and_then(|x| x.as_i64()), Some(1));
            }
            _ => panic!("expected PermissionRequest"),
        }
    }

    #[test]
    fn ignores_control_requests_that_are_not_permission_asks() {
        // can_use_tool 以外の control_request は無視する（勝手に承認ダイアログを出さない）
        let line = r#"{"type":"control_request","request_id":"req_8","request":{"subtype":"mcp_status"}}"#;
        assert!(parse_line("s1", line).is_empty());
    }

    #[test]
    fn extracts_permission_suggestions_for_persisting() {
        let v: Value = serde_json::from_str(
            r#"{"type":"control_request","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"T","input":{},"permission_suggestions":[{"type":"addRules"}]}}"#,
        )
        .unwrap();
        let ask = extract_permission_request(&v).expect("should extract");
        assert_eq!(ask.request_id, "r1");
        assert!(ask.suggestions.as_array().is_some());
    }
}
