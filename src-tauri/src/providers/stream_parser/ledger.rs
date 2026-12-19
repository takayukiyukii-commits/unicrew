//! 公式の result のうち、メインの1回分と別に届く全モデルの累計。モデル名・本文は渡さない。
use serde_json::{json, Value};

const JS_MAX: u64 = 9_007_199_254_740_991;

fn totals(value: &Value) -> Option<Value> {
    let models = value.as_object()?;
    if models.is_empty() || models.len() > 256 {
        return None;
    }
    let mut counts = [0u64; 4];
    for row in models.values() {
        for (index, key) in [
            "inputTokens",
            "cacheCreationInputTokens",
            "cacheReadInputTokens",
            "outputTokens",
        ]
        .iter()
        .enumerate()
        {
            counts[index] = counts[index].checked_add(row.get(*key)?.as_u64()?)?;
            if counts[index] > JS_MAX {
                return None;
            }
        }
    }
    (counts[..3].iter().sum::<u64>() <= JS_MAX).then(|| json!(counts))
}

/// 1回の起動で何度も結果が届く。最初の起動と再開を区別し、再開でも前回分を足し直さない。
pub(super) fn mark(record: &mut Value, fresh: bool) {
    let counts = totals(&record["modelUsage"]);
    let mut usage = record["usage"].as_object().cloned().unwrap_or_default();
    usage.insert("claudeTotals".into(), json!({"fresh": fresh, "counts": counts}));
    record["usage"] = Value::Object(usage);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_all_models_once_without_including_private_fields_or_counting_thinking_twice() {
        let mut v = json!({
            "modelUsage": {
                "A": {"inputTokens":3, "cacheCreationInputTokens":8, "cacheReadInputTokens":100,
                      "outputTokens":20, "thinkingTokens":12, "other":"private"},
                "B": {"inputTokens":2, "cacheCreationInputTokens":7, "cacheReadInputTokens":50,
                      "outputTokens":4}
            },
            "usage": {"input_tokens":3}
        });
        mark(&mut v, false);
        assert_eq!(v["usage"], json!({"input_tokens":3,
            "claudeTotals":{"fresh":false, "counts":[5,15,150,24]}}));
    }

    #[test]
    fn incomplete_or_invalid_counters_do_not_hide_the_main_reply() {
        for models in [
            json!({}), Value::Null, json!({"a":{"inputTokens":4}}),
            json!({"a":{"inputTokens":-1, "outputTokens":4, "cacheCreationInputTokens":0, "cacheReadInputTokens":0}}),
            json!({"a":{"inputTokens":JS_MAX, "outputTokens":2, "cacheCreationInputTokens":1, "cacheReadInputTokens":0}}),
        ] {
            let mut v=json!({"modelUsage":models, "usage":{"output_tokens":7}});
            mark(&mut v, true);
            assert_eq!(v["usage"],json!({"output_tokens":7, "claudeTotals":{"fresh":true,"counts":null}}));
        }
    }
}
