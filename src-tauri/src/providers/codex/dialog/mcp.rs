//! Codex がツールを呼ぶ前に出す、入力欄のない確認。外部サーバー自身の質問とは区別する。
use super::Events;
use serde_json::{json, Value};

/// 画面上の説明だけでは判定しない。同じターンで実際に開始した未完了の操作と一対一で照合する。
pub(super) fn approval(p: &Value, state: &Events) -> Option<(String, Value)> {
    let meta = &p["_meta"];
    let schema = &p["requestedSchema"];
    if meta["codex_approval_kind"] != "mcp_tool_call"
        || p["mode"] != "form"
        || !p["url"].is_null()
        || p["isSecret"] == true
        || schema["type"] != "object"
        || schema["properties"] != json!({})
        || (!schema["required"].is_null() && schema["required"] != json!([]))
    {
        return None;
    }
    let server = p["serverName"].as_str()?;
    let name = meta["tool_name"].as_str()?;
    let args = &meta["tool_params"];
    if !crate::mcp_names::valid("codex", server)
        || name.is_empty()
        || name.len() > 128
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".-_".contains(&c))
        || !args.is_object()
    {
        return None;
    }
    let mut matching = state.items.values().filter(|item| {
        item["type"] == "mcpToolCall"
            && item["server"] == server
            && item["tool"] == name
            && &item["arguments"] == args
    });
    matching.next()?;
    if matching.next().is_some() {
        return None;
    }
    Some((
        format!("mcp__{server}__{name}"),
        json!({"server":server, "tool":name, "arguments":args}),
    ))
}

pub(super) fn answer(allow: bool) -> Value {
    // 以後の許可は決して要求しない。空の回答をこの呼び出し一回だけ返す。
    if allow {
        json!({"action":"accept","content":{},"_meta":null})
    } else {
        super::form::decline()
    }
}

#[cfg(test)]
mod tests {
    use super::super::{tests::test_connection, Event};
    use super::*;

    fn request() -> (Value, Events) {
        let mut state = Events::default();
        let args = json!({"name":"task_status","arguments":{"taskId":"t-example-3"}});
        state.items.insert("one".into(),json!({"type":"mcpToolCall","server":"unicrew-chat","tool":"tool_call","arguments":args}));
        let p = json!({"serverName":"unicrew-chat","mode":"form","requestedSchema":{"type":"object","properties":{}},
            "_meta":{"codex_approval_kind":"mcp_tool_call","tool_name":"tool_call","tool_params":args,"persist":["session","always"]}});
        (p, state)
    }

    #[test]
    fn require_the_matching_call_without_other_fields() {
        let (p, mut state) = request();
        assert!(approval(&p, &state).is_some());
        for key in ["serverName", "mode", "_meta", "requestedSchema"] {
            let mut change = p.clone();
            change[key] = Value::Null;
            assert!(approval(&change, &state).is_none());
        }
        for key in ["tool_name", "tool_params", "codex_approval_kind"] {
            let mut change = p.clone();
            change["_meta"][key] = json!("different");
            assert!(approval(&change, &state).is_none());
        }
        let mut other = p.clone();
        other["_meta"]["tool_params"]["arguments"]["taskId"] = json!("other");
        assert!(approval(&other, &state).is_none());
        other = p.clone();
        other["requestedSchema"]["properties"]["anything"] = json!({"type":"string"});
        assert!(approval(&other, &state).is_none());
        state.items.insert("two".into(), state.items["one"].clone());
        assert!(approval(&p, &state).is_none());
        state.items.clear();
        assert!(approval(&p, &state).is_none());
    }

    #[tokio::test]
    async fn codex_mcp_decisions_are_once_and_include_the_actual_arguments() {
        let (conn, control, mut rx) = test_connection();
        for allow in [true, false] {
            let (p, state) = request();
            let respond = async {
                let Event::PermissionRequest {
                    request_id,
                    tool_name,
                    input,
                    ..
                } = rx.recv().await.unwrap()
                else {
                    panic!()
                };
                assert_eq!(tool_name, "mcp__unicrew-chat__tool_call");
                assert_eq!(input["arguments"], p["_meta"]["tool_params"]);
                assert!(control.answer(&request_id, "allow_always").await.is_err());
                control
                    .answer(&request_id, if allow { "allow_once" } else { "deny" })
                    .await
                    .unwrap();
                assert!(control.answer(&request_id, "allow_once").await.is_err());
            };
            let (result, ()) = tokio::join!(
                conn.request("mcpServer/elicitation/request", &p, &state),
                respond
            );
            assert_eq!(result.unwrap(), answer(allow));
            assert!(answer(allow)["_meta"].is_null());
        }
    }
}
