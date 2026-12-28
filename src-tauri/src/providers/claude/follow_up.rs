//! 「いま追加」の送り方は画面から指定させない。SDK の実接続、起動した CLI の版、
//! この接続で実行中と確認できた道具を突き合わせる。未対応での now は中断になる。
//! https://code.claude.com/docs/en/agent-sdk/typescript#sdkusermessage
use super::{NormalizedEvent, ProviderError};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

type Version = (u32, u32, u32);

#[derive(Default)]
pub(super) struct Tools {
    version: Option<Version>,
    active: HashMap<String, Tool>,
    submitted: bool,
}

struct Tool {
    name: String,
    running: bool,
    eligible: bool,
    task: Option<String>,
}

fn can_continue(name: &str, v: Version) -> bool {
    // 同梱のつなぎ役がサポートする版より古い場合も優先指定しない。
    if v < (2, 1, 346) {
        return false;
    }
    match name {
        // WebFetch / WebSearch の結果は応答終了後に遅着する場合がある。
        "Bash" | "PowerShell" | "Agent" | "Task" => true,
        _ => name
            .strip_prefix("mcp__")
            .and_then(|s| s.split_once("__"))
            .is_some_and(|(server, tool)| !server.is_empty() && !tool.is_empty()),
    }
}

fn activity(line: &str) -> bool {
    line.contains("\"tool_progress\"")
        || line.contains("\"claude_code_version\"")
        || line.contains("\"task_started\"")
        || line.contains("\"task_updated\"")
        || line.contains("\"task_notification\"")
}

impl Tools {
    pub(super) fn new_request(&mut self) {
        self.submitted = false;
    }

    pub(super) fn observes(line: &str, events: &[NormalizedEvent]) -> bool {
        activity(line)
            || events.iter().any(|ev| {
                matches!(
                    ev,
                    NormalizedEvent::ToolUse { .. }
                        | NormalizedEvent::ToolResult { .. }
                        | NormalizedEvent::Result { .. }
                        | NormalizedEvent::Error { .. }
                )
            })
    }

    pub(super) fn observe(
        &mut self,
        line: &str,
        events: &[NormalizedEvent],
        probe: Option<Version>,
    ) {
        use NormalizedEvent::*;
        if events
            .iter()
            .any(|ev| matches!(ev, Result { .. } | Error { .. }))
        {
            self.active.clear();
            return;
        }
        // 道具の実行結果（大きな本文を含む）は再度解析しない。
        for event in events {
            if let ToolResult { tool_use_id, .. } = event {
                self.active.remove(tool_use_id);
            }
        }
        if !activity(line) && !events.iter().any(|ev| matches!(ev, ToolUse { .. })) {
            return;
        }
        let Ok(row) = serde_json::from_str::<Value>(line) else {
            return;
        };
        let main = row["parent_tool_use_id"].is_null();
        if main && row["type"] == "system" && row["subtype"] == "init" {
            self.active.clear();
            self.version =
                probe.filter(|(a, b, c)| row["claude_code_version"] == format!("{a}.{b}.{c}"));
        } else if main && row["type"] == "system" && row["subtype"] == "task_started" {
            // 長い処理の定期通知を待たず、前面で開始した合図も採用する。
            if let Some(tool) = row["tool_use_id"]
                .as_str()
                .and_then(|id| self.active.get_mut(id))
            {
                let kind = row["task_type"].as_str().unwrap_or_default();
                let matched = matches!(
                    (kind, tool.name.as_str()),
                    ("local_bash", "Bash" | "PowerShell") | ("local_agent", "Agent" | "Task")
                );
                tool.task = row["task_id"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .map(str::to_owned);
                tool.running = matched && tool.task.is_some() && row["is_backgrounded"] == false;
                if row["is_backgrounded"] == true || kind == "mcp_task" {
                    tool.eligible = false;
                }
            }
        } else if row["type"] == "system"
            && (row["subtype"] == "task_notification"
                || (row["subtype"] == "task_updated"
                    && (row["patch"]["is_backgrounded"] == true
                        || row["patch"]["status"]
                            .as_str()
                            .is_some_and(|s| s != "running"))))
        {
            if let Some(id) = row["task_id"].as_str() {
                for tool in self
                    .active
                    .values_mut()
                    .filter(|t| t.task.as_deref() == Some(id))
                {
                    tool.eligible = false;
                }
            }
        } else if main && row["type"] == "tool_progress" {
            if let Some(tool) = row["tool_use_id"]
                .as_str()
                .and_then(|id| self.active.get_mut(id))
            {
                let task = row["task_id"].as_str();
                tool.running = row["tool_name"] == tool.name
                    && (task.is_none() || tool.task.is_none() || task == tool.task.as_deref());
                if tool.task.is_none() {
                    tool.task = task.map(str::to_owned);
                }
            }
        }
        for event in events {
            if let ToolUse {
                tool_use_id,
                tool_name,
                tool_input,
                ..
            } = event
            {
                self.active.insert(
                    tool_use_id.clone(),
                    Tool {
                        name: tool_name.clone(),
                        running: false,
                        task: None,
                        eligible: main
                            && tool_input["run_in_background"] != true
                            && self.version.is_some_and(|v| can_continue(tool_name, v)),
                    },
                );
            }
        }
    }

    pub(super) fn payload(
        &mut self,
        text: &str,
        ids: &[String],
        sdk: bool,
    ) -> Result<(Value, bool), ProviderError> {
        let unavailable = || ProviderError::Session("STEER_UNAVAILABLE".into());
        if ids.is_empty()
            || ids.len() != self.active.len()
            || ids.len() > 128
            || ids
                .iter()
                .any(|id| id.is_empty() || !self.active.contains_key(id))
            || ids.iter().collect::<HashSet<_>>().len() != ids.len()
        {
            return Err(unavailable());
        }
        let (mut payload, _) = crate::providers::images::build_user_payload(text, &[]);
        let now = sdk
            && !self.submitted
            && self
                .active
                .values()
                .all(|tool| tool.eligible && tool.running);
        if now {
            let mut bytes = [0u8; 16];
            getrandom::fill(&mut bytes).map_err(|_| unavailable())?;
            bytes[6] = (bytes[6] & 0x0f) | 0x40;
            bytes[8] = (bytes[8] & 0x3f) | 0x80;
            let hex = format!("{:032x}", u128::from_be_bytes(bytes));
            payload["uuid"] = json!(format!(
                "{}-{}-{}-{}-{}",
                &hex[..8],
                &hex[8..12],
                &hex[12..16],
                &hex[16..20],
                &hex[20..]
            ));
            payload["priority"] = json!("now");
            payload["origin"] = json!({"kind":"human"});
        }
        // 背景の担当から別の道具に替わっても、先の通常送信を追い越さない。
        // 再び優先できるのは、本人の次の依頼を新しく書き込んだ後だけ。
        self.submitted = true;
        Ok((payload, now))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::stream_parser::{parse_claude_line, ClaudeReply};

    fn deliver(tools: &mut Tools, row: Value) {
        let line = row.to_string();
        let events = parse_claude_line("wire", &line, &mut ClaudeReply::new(false));
        if Tools::observes(&line, &events) {
            tools.observe(&line, &events, Some((2, 1, 346)));
        }
    }

    fn start(v: &str, name: &str) -> Tools {
        let mut tools = Tools::default();
        deliver(
            &mut tools,
            json!({"type":"system","subtype":"init","claude_code_version":v}),
        );
        deliver(
            &mut tools,
            json!({"type":"assistant","message":{"content":[
            {"type":"tool_use","id":"a","name":name,"input":{}}]}}),
        );
        tools
    }

    fn progress(tools: &mut Tools, name: &str) {
        deliver(
            tools,
            json!({"type":"tool_progress","tool_use_id":"a","tool_name":name,
            "parent_tool_use_id":null,"elapsed_time_seconds":4}),
        );
    }

    #[test]
    fn only_confirmed_sdk_tools_get_unique_human_priority() {
        let mut uuids = HashSet::new();
        for tool in ["Bash", "PowerShell", "Agent", "Task", "mcp__docs__read"] {
            let mut tools = start("2.1.346", tool);
            let ids = &["a".into()];
            progress(&mut tools, tool);
            let (p, now) = tools.payload("本人", ids, true).unwrap();
            assert!(now);
            assert_eq!(p["message"]["content"], "本人");
            assert_eq!(p["priority"], "now");
            assert_eq!(p["origin"], json!({"kind":"human"}));
            let uuid = p["uuid"].as_str().unwrap();
            assert_eq!(uuid.len(), 36);
            assert_eq!(uuid.as_bytes()[14], b'4');
            assert!(uuids.insert(uuid.to_string()));
            progress(&mut tools, tool);
            assert!(!tools.payload("続き", ids, true).unwrap().1);
        }
    }

    #[test]
    fn foreground_start_does_not_wait_for_a_heartbeat_or_overtake_prior_messages() {
        let ids = &["a".into()];
        for state in ["foreground", "background", "ended", "queued", "direct"] {
            let mut tools = start("2.1.346", "Bash");
            if state == "queued" {
                assert!(!tools.payload("実行前", ids, true).unwrap().1);
            }
            deliver(
                &mut tools,
                json!({"type":"system","subtype":"task_started","task_type":"local_bash",
                "task_id":"cmd","tool_use_id":"a","is_backgrounded":state=="background"}),
            );
            if state == "ended" {
                deliver(
                    &mut tools,
                    json!({"type":"system","subtype":"task_updated","task_id":"cmd",
                    "patch":{"is_backgrounded":true}}),
                );
                progress(&mut tools, "Bash");
            }
            assert_eq!(
                tools.payload("追加", ids, state != "direct").unwrap().1,
                state == "foreground",
                "{state}"
            );
        }
    }

    #[test]
    fn unknown_tool_version_parent_and_missing_progress_stay_on_normal_input() {
        for (version, name) in [
            ("2.1.346", "WebSearch"),
            ("2.1.346", "WebFetch"),
            ("2.1.346", "Read"),
            ("2.1.346", "mcp__bad"),
            ("", "Bash"),
            ("2.1.285", "Bash"),
            ("2.1.346-dev", "Agent"),
            ("2.1.347", "Bash"),
        ] {
            let mut tools = start(version, name);
            progress(&mut tools, name);
            let (p, now) = tools.payload("従来", &["a".into()], true).unwrap();
            assert!(!now);
            assert_eq!(
                p,
                crate::providers::images::build_user_payload("従来", &[]).0
            );
        }
        let mut tools = start("2.1.346", "Bash");
        deliver(
            &mut tools,
            json!({"type":"tool_progress","tool_use_id":"a","tool_name":"Bash","parent_tool_use_id":"other"}),
        );
        assert!(!tools.payload("別担当", &["a".into()], true).unwrap().1);
        progress(&mut tools, "other");
        assert!(!tools.payload("別道具", &["a".into()], true).unwrap().1);
    }

    #[test]
    fn background_follow_up_keeps_its_place_when_the_next_tool_starts() {
        let mut tools = start("2.1.346", "Agent");
        deliver(
            &mut tools,
            json!({"type":"system","subtype":"task_started","task_type":"local_agent",
            "task_id":"bg","tool_use_id":"a","is_backgrounded":true}),
        );
        assert!(!tools.payload("先の通常", &["a".into()], true).unwrap().1);
        deliver(
            &mut tools,
            json!({"type":"user","message":{"content":[
            {"type":"tool_result","tool_use_id":"a","content":"ok"}]}}),
        );
        let start_bash = |tools: &mut Tools| {
            deliver(
                tools,
                json!({"type":"assistant","message":{"content":[
                {"type":"tool_use","id":"b","name":"Bash","input":{}}]}}),
            );
            deliver(
                tools,
                json!({"type":"tool_progress","tool_use_id":"b","tool_name":"Bash","parent_tool_use_id":null}),
            );
        };
        start_bash(&mut tools);
        assert!(!tools.payload("次も通常", &["b".into()], true).unwrap().1);
        deliver(&mut tools, json!({"type":"result","subtype":"success"}));
        tools.new_request();
        start_bash(&mut tools);
        assert!(tools.payload("別の依頼", &["b".into()], true).unwrap().1);
    }

    #[test]
    fn web_and_shell_mixed_never_get_priority_or_allow_partial_selection() {
        for name in ["WebSearch", "WebFetch"] {
            let mut tools = start("2.1.346", name);
            progress(&mut tools, name);
            deliver(
                &mut tools,
                json!({"type":"assistant","message":{"content":[
                {"type":"tool_use","id":"b","name":"Bash","input":{}}]}}),
            );
            deliver(
                &mut tools,
                json!({"type":"tool_progress","tool_use_id":"b","tool_name":"Bash","parent_tool_use_id":null}),
            );
            assert!(tools.payload("不一致", &["b".into()], true).is_err());
            let (value, now) = tools
                .payload("全件", &["a".into(), "b".into()], true)
                .unwrap();
            assert!(!now && value.get("priority").is_none());
        }
    }

    #[test]
    fn stale_ids_finished_tools_and_mixed_parallel_work() {
        let mut tools = start("2.1.346", "Bash");
        progress(&mut tools, "Bash");
        deliver(
            &mut tools,
            json!({"type":"assistant","message":{"content":[
            {"type":"tool_use","id":"b","name":"Write","input":{}}]}}),
        );
        assert!(tools.payload("不足", &["a".into()], true).is_err());
        assert!(tools
            .payload("重複", &["a".into(), "a".into()], true)
            .is_err());
        assert!(
            !tools
                .payload("並行", &["b".into(), "a".into()], true)
                .unwrap()
                .1
        );
        deliver(
            &mut tools,
            json!({"type":"user","message":{"content":[
            {"type":"tool_result","tool_use_id":"a","content":"ok"}]}}),
        );
        assert!(tools.payload("古い", &["a".into()], true).is_err());
        deliver(&mut tools, json!({"type":"result","subtype":"success"}));
        assert!(tools.payload("終了", &["b".into()], true).is_err());
        assert!(tools.payload("空", &[], true).is_err());
    }

    /// 課金も外部通信もしない。ビルド済みのつなぎ役とNodeがある検査機でだけ動かす。
    #[tokio::test]
    #[ignore = "node とビルド済みの SDK つなぎ役が必要"]
    async fn bundled_bridge_to_fixture_cli() {
        use std::process::Stdio;
        use tokio::time::{timeout, Duration, Instant};
        use tokio::{
            io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
            process::Command,
        };
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let bridge = root.join("resources/claude-sdk/bridge.mjs");
        let fixture = root
            .parent()
            .unwrap()
            .join("scripts/fixtures/claude-steer.mjs");
        assert!(fixture.is_file() && bridge.is_file());
        for fast in [false, true] {
            let mut node = Command::new("node")
                .arg(&bridge)
                .kill_on_drop(true)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let mut input = node.stdin.take().unwrap();
            let mut lines = BufReader::new(node.stdout.take().unwrap()).lines();
            let start = json!({"type":"unicrew_start","claude":fixture,"argv":["-p","--verbose"],"apps":false});
            input
                .write_all(format!("{start}\n").as_bytes())
                .await
                .unwrap();
            let mut tools = Tools::default();
            let mut sent = None;
            let mut arrived = None;
            timeout(Duration::from_secs(15),async {
                while let Some(line) = lines.next_line().await.unwrap() {
                    let row: Value = serde_json::from_str(&line).unwrap();
                    deliver(&mut tools, row.clone());
                    match row["type"].as_str() {
                        Some("unicrew_ready") => {
                            input.write_all(b"{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"start\"}}\n").await.unwrap();
                        }
                        Some("system") if row["subtype"] == "task_started" => {
                            let (packet, now) = if fast {
                                tools.payload("追加", &["id-1".into()], true).unwrap()
                            } else {
                                (crate::providers::images::build_user_payload("追加",&[]).0,false)
                            };
                            assert_eq!(now,fast);
                            sent = Some(Instant::now());
                            input.write_all(format!("{packet}\n").as_bytes()).await.unwrap();
                        }
                        Some("system") if row["fixture"] == "received" => {
                            arrived = Some(sent.unwrap().elapsed());
                            assert_eq!(row["now"],fast);
                        }
                        Some("result") => {
                            let elapsed = sent.unwrap().elapsed();
                            println!("STEER_METRIC sdk_fast={fast} roundtrip_us={} simulated_ms={:.2}",
                                arrived.unwrap().as_micros(), elapsed.as_secs_f64() * 1000.0);
                            assert_eq!(elapsed < Duration::from_millis(350),fast);
                            return;
                        }
                        _ => {}
                    }
                }
                panic!("模擬 CLI の結果が未着");
            }).await.unwrap();
            drop(input);
            timeout(Duration::from_secs(5), node.wait())
                .await
                .unwrap()
                .unwrap();
        }
    }
}
