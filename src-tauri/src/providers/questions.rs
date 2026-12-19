//! 質問への返事は操作の許可と別に扱う。選択肢は要求元が渡したものを番号で照合する。
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Pick {
    pub(super) selected: Vec<usize>,
    pub(super) text: Option<String>,
}

pub(super) fn visible(text: &str) -> bool {
    !text.trim().is_empty() && text.len() <= 4096 && !text.chars().any(|c|
        (c.is_control() && !matches!(c, '\n' | '\r' | '\t')) ||
        matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'))
}

/// 秘密の回答を必要とする要求は会話にも選択用の画面にも載せない。
pub(super) fn plain(input: &Value) -> bool {
    input["questions"].as_array().is_some_and(|qs| {
        (1..=8).contains(&qs.len())
            && qs
                .iter()
                .all(|q| q.get("isSecret").is_none_or(|v| v == false))
    })
}

pub(super) fn answers(input: &Value, decision: &str, codex: bool) -> Option<Value> {
    if decision.len() > 40_000 || !plain(input) {
        return None;
    }
    let picks: Vec<Pick> = serde_json::from_str(decision.strip_prefix("answer:")?).ok()?;
    let qs = input["questions"].as_array()?;
    if qs.len() != picks.len() {
        return None;
    }
    let mut out = Map::new();
    for (q, pick) in qs.iter().zip(picks) {
        let key = q[if codex { "id" } else { "question" }].as_str()?;
        if !visible(key)
            || matches!(key, "__proto__" | "constructor" | "prototype")
            || out.contains_key(key)
        {
            return None;
        }
        let options = if q["options"].is_null() && codex {
            &[][..]
        } else {
            q["options"].as_array()?.as_slice()
        };
        if options.len() > 12 {
            return None;
        }
        let multi = !codex && q["multiSelect"] == true;
        let mut selected = Vec::new();
        let mut indices = HashSet::new();
        for index in pick.selected {
            let label = options.get(index)?["label"].as_str()?;
            if !indices.insert(index) || !visible(label) {
                return None;
            }
            selected.push(label);
        }
        if let Some(text) = &pick.text {
            if !visible(text) || (!options.is_empty() && codex && q["isOther"] != true) {
                return None;
            }
            selected.push(text.as_str());
        }
        if selected.is_empty() || (!multi && selected.len() != 1) {
            return None;
        }
        let answer = if codex {
            json!({"answers":selected})
        } else {
            json!(selected.join(", "))
        };
        out.insert(key.to_owned(), answer);
    }
    Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn original_labels_only_and_no_session_rule() {
        let q = json!({"questions":[{"question":"色","multiSelect":true,"options":[{"label":"青"},{"label":"黄"}]},
            {"question":"理由","options":[]}]});
        let a = r#"answer:[{"selected":[0,1]},{"selected":[],"text":"よく見える"}]"#;
        assert_eq!(
            answers(&q, a, false),
            Some(json!({"色":"青, 黄","理由":"よく見える"}))
        );
        for invalid in [
            "allow",
            "deny",
            "allow_once",
            "answer:[]",
            r#"answer:[{"selected":[0]},{"selected":[]}]"#,
            r#"answer:[{"selected":[2]},{"selected":[],"text":"a"}]"#,
            r#"answer:[{"selected":[1,1]},{"selected":[],"text":"a"}]"#,
            r#"answer:[{"selected":[0],"updatedPermissions":[]},{"selected":[],"text":"a"}]"#,
        ] {
            assert_eq!(answers(&q, invalid, false), None);
        }
    }

    #[test]
    fn codex_uses_ids_and_rejects_private_and_unoffered_answers() {
        let mut q = json!({"questions":[{"id":"a","options":[{"label":"A"}]}]});
        let choice = r#"answer:[{"selected":[0]}]"#;
        assert_eq!(
            answers(&q, choice, true),
            Some(json!({"a":{"answers":["A"]}}))
        );
        assert!(answers(&q, r#"answer:[{"selected":[],"text":"B"}]"#, true).is_none());
        q["questions"][0]["isSecret"] = json!(true);
        assert!(!plain(&q));
        assert!(answers(&q, choice, true).is_none());
    }
}
