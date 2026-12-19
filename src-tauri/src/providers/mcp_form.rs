//! MCP の操作確認。入力欄、別サイトでのログイン、以後の許可は扱わない。
//! https://developers.google.com/workspace/guides/mcp-elicitation
use super::questions;
use crate::ui_lang::tr;
use serde_json::{json, Value};

const ALLOW: &str = "ALLOW_ONCE";
const DENY: &str = "DENY_ONCE";
const CHOICE: &str = "approval_choice";

pub(super) fn decline() -> Value {
    json!({"action":"decline","content":null,"_meta":null})
}

pub(super) fn question(p: &Value) -> Option<Value> {
    if p["mode"] != "form" || !p["url"].is_null() || p["isSecret"] == true {
        return None;
    }
    let server = p["serverName"].as_str()?;
    if !crate::mcp_names::valid("codex", server) {
        return None;
    }
    let schema = &p["requestedSchema"];
    if schema["type"] != "object"
        || schema["properties"].as_object()?.len() != 1
        || (!schema["required"].is_null() && schema["required"] != json!([CHOICE]))
    {
        return None;
    }
    let field = &schema["properties"][CHOICE];
    if field["type"] != "string" || field["isSecret"] == true || !field["format"].is_null() {
        return None;
    }
    let options = field["enum"].as_array()?;
    let names = field["enumNames"].as_array()?;
    if options.len() != names.len() || !(2..=12).contains(&options.len()) {
        return None;
    }
    let label = |value: &str| -> Option<&str> {
        let mut positions = options.iter().enumerate().filter(|(_, id)| id == &value);
        let (index, _) = positions.next()?;
        if positions.next().is_some() {
            return None;
        }
        let text = names[index].as_str()?;
        (questions::visible(text) && text.encode_utf16().count() <= 180).then_some(text)
    };
    let title = field["title"].as_str()?;
    let message = p["message"].as_str()?;
    let text = format!("{title}\n{message}");
    if !questions::visible(&text)
        || title.trim().is_empty()
        || message.trim().is_empty()
        || text.encode_utf16().count() > 1200
    {
        return None;
    }
    // 一回限りの二択に固定。表示名を使って意味や許可期間を決めない。
    let no = tr("許可しない", "Don't allow");
    let yes = tr("今回だけ許可", "Allow once");
    Some(json!({"mcpForm":true,"questions":[{
        "id":CHOICE, "header":format!("MCP · {server}"), "question":text, "isOther":false,
        "options":[{"label":no,"description":label(DENY)?},{"label":yes,"description":label(ALLOW)?}]
    }]}))
}

pub(super) fn answer(input: &Value, response: &Value) -> Value {
    let Some(chosen) = response["answers"][CHOICE]["answers"]
        .as_array()
        .filter(|a| a.len() == 1)
    else {
        return decline();
    };
    let choices = &input["questions"][0]["options"];
    let Some(text) = chosen[0].as_str() else {
        return decline();
    };
    let choice = if choices[0]["label"] == text {
        DENY
    } else if choices[1]["label"] == text {
        ALLOW
    } else {
        return decline();
    };
    json!({"action":"accept","content":{(CHOICE):choice},"_meta":null})
}

// 生のリンクや非対応の入力欄を画面に送らず、断るために必要な要求番号だけを残す。
pub(super) fn claude(request: &Value) -> Value {
    if !request["url"].is_null() || request["isSecret"] == true || request["is_secret"] == true {
        return Value::Null;
    }
    let normalized = json!({
        "mode":request["mode"].as_str().unwrap_or("form"),
        "serverName":request["mcp_server_name"],
        "message":request["message"],"requestedSchema":request["requested_schema"],
    });
    question(&normalized).unwrap_or(Value::Null)
}
pub(super) fn claude_response(input: &Value, decision: &str) -> Value {
    let Some(choices) = questions::answers(input, decision, true) else {
        return json!({"action":"decline"});
    };
    let mut result = answer(input, &json!({"answers":choices}));
    if let Some(o) = result.as_object_mut() {
        o.remove("_meta");
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request() -> Value {
        json!({"mode":"form","serverName":"docs","message":"Update test document?",
            "requestedSchema":{"type":"object","required":[CHOICE],
            "properties":{"approval_choice":{"type":"string","title":"Test action",
            "enum":["ALLOW_TOOL_ALWAYS",ALLOW,DENY],"enumNames":["Always","Once","Deny"]}}}})
    }
    #[test]
    fn review_is_for_one_action_and_one_turn() {
        let prompt = question(&request()).unwrap();
        assert!(!prompt.to_string().contains("Always"));
        for (pick, expected) in [(0, DENY), (1, ALLOW)] {
            let decision = format!("answer:{}", json!([{"selected":[pick]}]));
            let picked = questions::answers(&prompt, &decision, true).unwrap();
            assert_eq!(
                answer(&prompt, &json!({"answers":picked})),
                json!({"action":"accept","content":{(CHOICE):expected},"_meta":null})
            );
        }
        assert_eq!(answer(&prompt, &json!({"answers":{}})), decline());
        assert!(questions::answers(&prompt, r#"answer:[{"selected":[2]}]"#, true).is_none());
    }
    #[test]
    fn claude_control_request_returns_only_one_selection() {
        let q = request();
        let mut msg = json!({"mcp_server_name":"docs","message":q["message"],"requested_schema":q["requestedSchema"]});
        let input = claude(&msg);
        assert_eq!(input, question(&q).unwrap());
        assert_eq!(
            claude_response(&input, r#"answer:[{"selected":[1]}]"#),
            json!({"action":"accept","content":{(CHOICE):ALLOW}})
        );
        assert_eq!(
            claude_response(&input, "allow"),
            json!({"action":"decline"})
        );
        assert_eq!(
            claude_response(
                &input,
                r#"answer:[{"selected":[],"text":"ALLOW_TOOL_ALWAYS"}]"#
            ),
            json!({"action":"decline"})
        );
        msg["url"] = json!("https://example.test/signin");
        assert_eq!(claude(&msg), Value::Null);
    }

    #[test]
    fn never_open_an_auth_link_or_collect_secrets() {
        for (key, value) in [
            ("mode", json!("url")),
            ("mode", json!("openai/form")),
            ("message", json!(" ")),
            ("serverName", json!("New\nname")),
            ("isSecret", json!(true)),
            ("url", json!("https://example.test/")),
        ] {
            let mut r = request();
            r[key] = value;
            assert_eq!(question(&r), None);
        }
        let mut r = request();
        r["requestedSchema"]["properties"]["password"] = json!({"type":"string"});
        assert_eq!(question(&r), None);
        for (key, value) in [
            ("enumNames", json!(["Yes"])),
            ("enum", json!([ALLOW, ALLOW, DENY])),
            ("type", json!("password")),
            ("format", json!("password")),
            ("enum", json!(["ALLOW_TOOL_ALWAYS", "YES", DENY])),
        ] {
            let mut r = request();
            r["requestedSchema"]["properties"][CHOICE][key] = value;
            assert_eq!(question(&r), None);
        }
    }
}
