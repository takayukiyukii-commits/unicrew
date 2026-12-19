//! CLI が同じ接続、同じモデルについて明示した思考の強さだけを選ぶ。
//! どの欄を変えるかは提供元ごとに固定する。
use serde_json::Value;

pub(super) fn key(provider: &str) -> Option<&'static str> {
    match provider {
        "antigravity" => Some("thought_level"),
        "codex-acp" => Some("reasoning_effort"),
        "goose" => Some("thinking_effort"),
        _ => None,
    }
}

fn known(provider: &str, value: &str) -> bool {
    match provider {
        "antigravity" => matches!(value, "none" | "low" | "medium" | "high" | "xhigh" | "max"),
        "codex-acp" => matches!(
            value,
            "none" | "minimal" | "low" | "medium" | "high" | "xhigh"
        ),
        "goose" => matches!(
            value,
            "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
        ),
        _ => false,
    }
}

pub(crate) fn valid(provider: &str, model: &str, effort: Option<&str>) -> bool {
    // 旧画面の未指定や共通の別名はモデル指定として扱わない。
    match model.strip_prefix("uc-acp:") {
        Some(id) => super::models::valid_id(id) && effort.is_none_or(|v| known(provider, v)),
        None => effort.is_none() && !model.starts_with("uc-"),
    }
}

fn option<'a>(provider: &str, reply: &'a Value) -> Option<&'a Value> {
    let id = key(provider)?;
    let mut options = reply["configOptions"]
        .as_array()?
        .iter()
        .filter(|item| item["id"] == id);
    let first = options.next()?;
    (first["type"] == "select" && options.next().is_none()).then_some(first)
}

pub(super) fn levels(provider: &str, reply: &Value) -> Vec<String> {
    let mut ids = Vec::new();
    let Some(option) = option(provider, reply) else {
        return ids;
    };
    for item in option["options"].as_array().into_iter().flatten() {
        if let Some(value) = item["value"].as_str().filter(|v| known(provider, v)) {
            if !ids.iter().any(|v| v == value) {
                ids.push(value.to_owned());
            }
        }
    }
    ids
}

pub(super) fn confirmed(
    provider: &str,
    reply: &Value,
    expected: Option<&str>,
    level: &str,
) -> bool {
    expected.is_some()
        && super::models::current(reply) == expected
        && option(provider, reply).is_some_and(|item| item["currentValue"] == level)
        && levels(provider, reply).iter().any(|id| id == level)
}

/// Goose は接続先の変更とモデルの変更を別々に提供する。後者で前者が変わったら送らない。
pub(super) fn same_destination(before: &Value, after: &Value) -> bool {
    fn value(reply: &Value) -> Result<Option<&str>, ()> {
        let mut entries = reply["configOptions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|item| item["id"] == "provider");
        let Some(entry) = entries.next() else {
            return Ok(None);
        };
        if entries.next().is_some() {
            return Err(());
        }
        entry["currentValue"]
            .as_str()
            .filter(|v| super::models::valid_id(v))
            .map(Some)
            .ok_or(())
    }
    matches!((value(before),value(after)),(Ok(a),Ok(b)) if a==b)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn thought_choice_requires_exact_model_and_an_offered_level() {
        let mut reply = json!({"configOptions":[
            {"id":"model","type":"select","currentValue":"demo"},
            {"id":"thought_level","type":"select","currentValue":"low",
                "options":[{"value":"low"},{"value":"low"},{"value":"high"},{"value":"unknown"}]}
        ]});
        assert_eq!(levels("antigravity", &reply), ["low", "high"]);
        assert!(confirmed("antigravity", &reply, Some("demo"), "low"));
        assert!(!confirmed("antigravity", &reply, Some("other"), "low"));
        assert!(!confirmed("antigravity", &reply, Some("demo"), "high"));
        reply["configOptions"][1]["currentValue"] = json!("max");
        assert!(!confirmed("antigravity", &reply, Some("demo"), "max"));
        let duplicate = reply["configOptions"][1].clone();
        reply["configOptions"]
            .as_array_mut()
            .unwrap()
            .push(duplicate);
        assert!(levels("antigravity", &reply).is_empty());
    }

    #[test]
    fn only_send_levels_with_explicit_model() {
        assert!(valid("antigravity", "uc-acp:demo-4", Some("low")));
        assert!(valid("antigravity", "uc-acp:demo-4", None));
        assert!(valid("antigravity", "", None));
        assert!(!valid("antigravity", "", Some("low")));
        assert!(!valid("antigravity", "uc-acp:demo-4", Some("persistent")));
        assert!(!valid("antigravity", "uc-acp:../x", Some("low")));
    }

    #[test]
    fn connection_and_control_are_not_interchangeable() {
        let mut r = json!({"configOptions":[
            {"type":"select","id":"provider","currentValue":"ollama"},
            {"type":"select","id":"model","currentValue":"test"},
            {"type":"select","id":"thinking_effort","currentValue":"off",
             "options":[{"value":"off"},{"value":"high"},{"value":"other"}]}
        ]});
        assert_eq!(levels("goose", &r), ["off", "high"]);
        assert!(levels("codex-acp", &r).is_empty());
        assert!(confirmed("goose", &r, Some("test"), "off"));
        let first = r.clone();
        assert!(same_destination(&first, &r));
        r["configOptions"][0]["currentValue"] = json!("other");
        assert!(!same_destination(&first, &r));
        assert!(!same_destination(&first, &json!({})));
        r["configOptions"][2]["id"] = json!("reasoning_effort");
        assert_eq!(levels("codex-acp", &r), ["high"]);
        assert!(!confirmed("codex-acp", &r, Some("test"), "off"));
        assert!(!valid("codex-acp", "uc-acp:test", Some("off")));
        assert!(!valid("goose", "uc-acp:test", Some("none")));
    }
}
