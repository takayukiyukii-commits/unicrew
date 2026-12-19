use crate::providers::types::{NormalizedEvent, ProviderTask};
use serde_json::Value;
use std::collections::HashSet;

fn opaque(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| {
        (1..=128).contains(&id.len())
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
    })
}

/// 開始と完了の通知の前後関係には頼らない。形式が壊れた一覧を「すべて終了」にしない。
pub(super) fn snapshot(session_id: &str, value: &Value) -> Option<NormalizedEvent> {
    let entries = value["tasks"].as_array()?;
    if entries.len() > 512 {
        return None;
    }
    let mut seen = HashSet::new();
    let mut tasks = Vec::new();
    for item in entries {
        let id = opaque(&item["task_id"])?;
        if !seen.insert(id) {
            return None;
        }
        let run = match &item["run_id"] {
            Value::Null => None,
            raw => Some(opaque(raw)?.to_owned()),
        };
        let kind = item["task_type"].as_str()?;
        let ambient = match &item["ambient"] {
            Value::Null => false,
            raw => raw.as_bool()?,
        };
        tasks.push(ProviderTask {
            id: id.to_owned(),
            run,
            command: kind == "local_bash",
            ambient,
        });
    }
    Some(NormalizedEvent::ProviderTasks {
        session_id: session_id.into(),
        tasks,
    })
}

#[cfg(test)]
mod tests {
    use super::super::{parse_claude_line, ClaudeReply};
    use super::*;
    use serde_json::json;

    #[test]
    fn a_level_replaces_the_entire_list_and_never_exposes_tool_content() {
        let mut reply = ClaudeReply::default();
        let row = json!({"type":"system","subtype":"background_tasks_changed","tasks":[
            {"task_id":"bl_92","task_type":"local_bash","run_id":"r.2","description":"PRIVATE1"},
            {"task_id":"agent","task_type":"local_agent","ambient":true,"parent_task_id":"PRIVATE2"}
        ]});
        let events = parse_claude_line("s", &row.to_string(), &mut reply);
        assert!(!serde_json::to_string(&events).unwrap().contains("PRIVATE"));
        let [NormalizedEvent::ProviderTasks { session_id, tasks }] = &events[..] else {
            panic!("処理の一覧を受信できません");
        };
        assert_eq!(session_id, "s");
        assert_eq!(tasks.len(), 2);
        assert!(tasks[0].command && !tasks[0].ambient);
        assert_eq!(tasks[0].run.as_deref(), Some("r.2"));
        assert!(!tasks[1].command && tasks[1].ambient);
        let empty = parse_claude_line(
            "s",
            r#"{"type":"system","subtype":"background_tasks_changed","tasks":[]}"#,
            &mut reply,
        );
        assert!(matches!(&empty[..], [NormalizedEvent::ProviderTasks { tasks, .. }] if tasks.is_empty()));
    }

    #[test]
    fn missing_duplicate_or_unsafe_entries_do_not_clear_live_work() {
        let entry = json!({"task_id":"x","task_type":"local_bash"});
        for tasks in [
            Value::Null,
            json!([entry, entry]),
            json!([{"task_id":"a/b","task_type":"local_bash"}]),
            json!([{"task_id":"a","task_type":"local_bash","run_id":"a\nb"}]),
            json!([{"task_id":"a","task_type":"local_bash","ambient":"true"}]),
        ] {
            assert!(snapshot("s", &json!({"tasks":tasks})).is_none());
        }
    }
}
