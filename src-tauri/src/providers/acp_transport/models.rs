//! 接続が公表した候補だけを返す。名前・説明・ほかの設定や過去の発言を混ぜない。
use serde_json::Value;

pub(crate) fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 100
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-/:".contains(&c))
        && !id.contains("..")
        && !id.contains("//")
        && !id.split(['/', ':']).any(|word| {
            let lower = word.to_ascii_lowercase();
            [
                "sk-",
                "ghp_",
                "github_pat_",
                "xoxb-",
                "aiza",
                "aq.",
                "bearer",
                "eyjh",
            ]
            .iter()
            .any(|head| lower.starts_with(head))
                || word.split(['-', '.', '_']).any(|part| {
                    part.len() > 30
                        && part.bytes().any(|c| c.is_ascii_digit())
                        && part.bytes().any(|c| c.is_ascii_alphabetic())
                })
        })
}

pub(super) fn option(reply: &Value) -> Option<&Value> {
    let all = reply["configOptions"].as_array()?;
    all.iter().find(|item| item["id"] == "model").or_else(|| {
        all.iter().find(|item| {
            item["category"] == "model"
                && item["type"] == "select"
                && item["id"].as_str().is_some_and(valid_id)
        })
    })
}

pub(super) fn current(reply: &Value) -> Option<&str> {
    option(reply)
        .and_then(|item| item["currentValue"].as_str())
        .or_else(|| reply["models"]["currentModelId"].as_str())
}

/// OpenCode のプロバイダー/モデル表記。接続先を確かめられない場合は切り替えない。
pub(crate) fn same_provider(current: Option<&str>, wanted: &str) -> bool {
    fn destination(id: &str) -> Option<&str> {
        let (provider, model) = id.split_once('/')?;
        (valid_id(id) && !model.is_empty()).then_some(provider)
    }
    current
        .and_then(destination)
        .is_some_and(|here| destination(wanted) == Some(here))
}

#[test]
fn restrict_destination_to_verified_provider() {
    assert!(same_provider(Some("company/a"), "company/b"));
    for current in [
        None,
        Some("company"),
        Some("company/"),
        Some("other/a"),
        Some("../a"),
    ] {
        assert!(!same_provider(current, "company/b"));
    }
    assert!(!same_provider(Some("company/a"), "company/../b"));
}

/// Qwen は欄に「モデル名(接続方式)」を返す。括弧を許すのはこの接尾辞だけ。
/// CLI の引数にせず、同じ接続方式の一覧と照合して ACP の値として往復させる。
fn qwen_route(id: &str) -> Option<&str> {
    let (name, route) = id.strip_suffix(')')?.rsplit_once('(')?;
    (id.len() <= 100 && valid_id(name) && matches!(route,
        "openai" | "qwen-oauth" | "gemini" | "vertex-ai" | "anthropic")).then_some(route)
}

pub(super) fn valid_choice(id: &str, qwen: bool) -> bool {
    valid_id(id) || (qwen && qwen_route(id).is_some())
}

pub(crate) fn choices(reply: &Value) -> Vec<String> {
    choices_for(reply, false)
}

pub(super) fn choices_for(reply: &Value, qwen: bool) -> Vec<String> {
    let now = current(reply);
    let accepts = |id: &str| valid_choice(id, qwen) &&
        (!qwen || now.is_some_and(|current| valid_choice(current,true) && qwen_route(current) == qwen_route(id))
            || (now.is_none() && valid_id(id)));
    let mut result = Vec::new();
    let mut add = |value: Option<&str>| {
        if let Some(id) = value.filter(|id| accepts(id)) {
            if result.len() < 256 && !result.iter().any(|v| v == id) {
                result.push(id.to_owned());
            }
        }
    };
    add(current(reply));
    if let Some(item) = option(reply) {
        if item["type"] == "select" {
            for choice in item["options"].as_array().into_iter().flatten() {
                add(choice["value"].as_str());
                for inner in choice["options"].as_array().into_iter().flatten() {
                    add(inner["value"].as_str());
                }
            }
        }
    } else {
        for entry in reply["models"]["availableModels"]
            .as_array()
            .into_iter()
            .flatten()
        {
            add(entry["modelId"].as_str());
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn only_model_identifiers_from_the_negotiated_option() {
        let list = json!({"configOptions":[
            {"type":"select","id":"account","currentValue":"hidden","options":[{"value":"private"}]},
            {"id":"chat_model","category":"model","type":"select","currentValue":"example/a","options":[
              {"value":"example/b","name":"do not use"}, {"options":[{"value":"example/a"},{"value":"local/abc:7b"}]},
              {"value":"sk-example"},{"value":"other/key?secret"},{"value":"https://test"},{"value":"x\nhidden"}]}],
            "models":{"currentModelId":"older","availableModels":[{"modelId":"wrong"}]}});
        assert_eq!(choices(&list), ["example/a", "example/b", "local/abc:7b"]);
        assert_eq!(option(&list).unwrap()["id"], "chat_model");
    }
    #[test]
    fn supports_an_older_catalogue_and_caps_its_size() {
        let models: Vec<_> = (0..450)
            .map(|i| json!({"modelId":format!("test-{i}")}))
            .collect();
        let list =
            choices(&json!({"models":{"currentModelId":"test-400","availableModels":models}}));
        assert_eq!(list.len(), 256);
        assert_eq!(list[0], "test-400");
        assert_eq!(list[1], "test-0");
    }
}
