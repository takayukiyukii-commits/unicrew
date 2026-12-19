//! 会話の本文と計測値だけを扱う。思考・内部の指示・別会話のイベントは転記しない。
use super::{NormalizedEvent as Event, Result, Value, BROKEN};
use serde_json::json;
use std::collections::{HashMap, HashSet};

#[derive(Default)]
pub(super) struct Stream {
    replies: HashMap<String, String>,
    finished: HashSet<String>,
    tools: HashSet<String>,
    measured: bool,
    prompt: u64,
    output: u64,
    cached: Option<u64>,
    children: HashMap<String, (u64, u64)>,
}

impl Stream {
    pub(super) fn record(
        &mut self,
        method: &str,
        p: &Value,
        session: &str,
    ) -> Result<Option<Event>> {
        let session_id = session.to_owned();
        if method == "session/tokenUsage" {
            // promptTokens はキャッシュの数え方を接続先が調整済み。生の入力との二重加算を避ける。
            let (Some(input), Some(output), Some(total)) = (
                p["promptTokens"].as_u64(),
                p["usage"]["outputTokens"].as_u64(),
                p["totalTokens"].as_u64(),
            ) else {
                return Ok(None);
            };
            if input.checked_add(output) != Some(total) {
                return Err(BROKEN);
            }
            if let Some(read) = p["usage"]["cachedTokens"].as_u64().filter(|v| *v <= input) {
                self.cached = Some(self.cached.unwrap_or_default().saturating_add(read));
            }
            self.prompt = self.prompt.saturating_add(input);
            self.output = self.output.saturating_add(output);
            self.measured = true;
            return Ok(None);
        }
        if method == "item/delta" && p.get("field").is_none_or(|v| v == "text") {
            let id = p["itemId"].as_str().ok_or(BROKEN)?;
            if let Some(reply) = self.replies.get_mut(id) {
                let text = p["delta"].as_str().ok_or(BROKEN)?;
                if reply.len().saturating_add(text.len()) > 8 * 1024 * 1024 {
                    return Err(BROKEN);
                }
                reply.push_str(text);
                return Ok(Some(Event::AssistantText {
                    session_id,
                    text: text.to_owned(),
                }));
            }
            return Ok(None);
        }
        if !matches!(method, "item/started" | "item/completed" | "item/updated") {
            return Ok(None);
        }
        let item = &p["item"];
        let id = item["itemId"].as_str().ok_or(BROKEN)?;
        if self.finished.contains(id) {
            return Ok(None);
        }
        if method == "item/completed" {
            self.finished.insert(id.to_owned());
        }
        match item["kind"].as_str() {
            Some("agentMessage") => {
                let text = item["text"].as_str().unwrap_or("");
                let old = self.replies.entry(id.to_owned()).or_default();
                let extra = text.strip_prefix(old.as_str()).ok_or(BROKEN)?.to_owned();
                *old = text.to_owned();
                if method == "item/completed" {
                    self.replies.remove(id);
                }
                if !extra.is_empty() {
                    return Ok(Some(Event::AssistantText {
                        session_id,
                        text: extra,
                    }));
                }
            }
            Some("toolCall") => {
                let tool_use_id = id.to_owned();
                if method == "item/completed" {
                    if self.tools.remove(id) {
                        return Ok(Some(Event::ToolResult {
                            session_id,
                            tool_use_id,
                            is_error: item["status"] != "completed",
                            content: Value::Null,
                        }));
                    }
                } else if self.tools.insert(id.to_owned()) {
                    // 元の引数は許可するときのみに見せる。呼び出しの記録へは入れない。
                    let tool_name = item["tool"]
                        .as_str()
                        .filter(|s| super::valid_name(s))
                        .unwrap_or("Muse")
                        .to_owned();
                    return Ok(Some(Event::ToolUse {
                        session_id,
                        tool_use_id,
                        tool_name,
                        tool_input: json!({}),
                    }));
                }
            }
            Some("subagent") => {
                let usage = &item["usage"];
                if let (Some(input), Some(output)) = (
                    usage["inputTokens"].as_u64(),
                    usage["outputTokens"].as_u64(),
                ) {
                    // この項目は孫を含む最新の合計で届く。更新のたびに過去分を足し直さない。
                    self.children.insert(id.to_owned(), (input, output));
                }
            }
            _ => {}
        }
        Ok(None)
    }

    pub(super) fn usage(&self) -> Option<Value> {
        if !self.measured {
            return None;
        }
        let (input, output) = self
            .children
            .values()
            .fold((self.prompt, self.output), |(a, b), (x, y)| {
                (a.saturating_add(*x), b.saturating_add(*y))
            });
        let mut usage = json!({"input_tokens":input,"output_tokens":output});
        if self.children.is_empty() {
            if let Some(read) = self.cached {
                usage["cached_input_tokens"] = read.into()
            }
        }
        Some(usage)
    }
}
