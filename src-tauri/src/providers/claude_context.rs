//! T3 Code 64fe9a63 の apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts を
//! stream-json に合わせて変更。Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)

use serde_json::Value;

// 再利用された量だけから期限は推測しない。新たに保存した分の期限が明示されたときだけ読む。
pub(super) fn cache_minutes(usage: &Value) -> Option<u8> {
    let creation = usage.get("cache_creation")?;
    let one_hour = creation
        .get("ephemeral_1h_input_tokens")
        .map_or(Some(0), Value::as_u64)?;
    let five_minutes = creation
        .get("ephemeral_5m_input_tokens")
        .map_or(Some(0), Value::as_u64)?;
    let n = one_hour.checked_add(five_minutes)?;
    if n == 0 || n > (1 << 53) - 1 || usage.get("cache_creation_input_tokens")?.as_u64()? != n {
        return None;
    }
    Some(if one_hour > 0 { 60 } else { 5 })
}

// 相談先を含む合計では、同じ文脈が二度入る場合がある。
// iterations があるときは、最後に返事を作った回だけを見る。読めないときは 0 で案内を控える。
pub(super) fn last_iteration_input(usage: &Value) -> Option<u64> {
    let iterations = usage.get("iterations")?;
    if iterations.is_null() {
        return None;
    }
    let count = || {
        let row = iterations
            .as_array()?
            .iter()
            .rev()
            .find(|item| item["type"] == "message")?;
        row.get("input_tokens")?
            .as_u64()?
            .checked_add(
                row.get("cache_read_input_tokens")
                    .map_or(Some(0), Value::as_u64)?,
            )?
            .checked_add(
                row.get("cache_creation_input_tokens")
                    .map_or(Some(0), Value::as_u64)?,
            )
    };
    Some(count().filter(|&n| n <= (1 << 53) - 1).unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use super::super::stream_parser::parse_record;
    use super::*;
    use serde_json::json;

    #[test]
    fn time_is_only_known_for_a_reported_creation() {
        let usage = |hour: u64, short: u64| {
            json!({
                "cache_creation_input_tokens": hour + short,
                "cache_creation": {
                    "ephemeral_1h_input_tokens": hour,
                    "ephemeral_5m_input_tokens": short,
                },
            })
        };
        assert_eq!(cache_minutes(&usage(0, 45)), Some(5));
        assert_eq!(cache_minutes(&usage(1, 0)), Some(60));
        assert_eq!(cache_minutes(&usage(1, 5)), Some(60));
        assert_eq!(cache_minutes(&usage(0, 0)), None);
        assert_eq!(
            cache_minutes(&json!({"cache_read_input_tokens":500000})),
            None
        );
        let mut changed = usage(0, 10);
        changed["cache_creation_input_tokens"] = json!(20);
        assert_eq!(cache_minutes(&changed), None);
    }

    #[test]
    fn message_size_is_independent_of_billed_usage() {
        let events = parse_record(
            "a",
            json!({
                "type":"assistant",
                "message":{"content":[],"usage":{
                    "input_tokens":399999, "cache_creation_input_tokens":12,
                    "cache_creation":{"ephemeral_5m_input_tokens":12},
                    "iterations":[
                        {"type":"message","input_tokens":300000},
                        {"type":"message","input_tokens":10,"cache_read_input_tokens":199977,"cache_creation_input_tokens":12},
                        {"type":"advisor","input_tokens":200001}
                    ]
                }}
            }),
        );
        let event = serde_json::to_value(&events[0]).unwrap();
        assert_eq!(event["input_tokens"], 399999);
        assert_eq!(event["iteration_input_tokens"], 199999);
        assert_eq!(event["cache_ttl_minutes"], 5);
        assert_eq!(last_iteration_input(&json!({})), None);
        assert_eq!(last_iteration_input(&json!({"iterations":null})), None);
        for raw in [
            json!({}),
            json!([{"type":"advisor","input_tokens":200000}]),
            json!([{"type":"message","input_tokens":-1}]),
            json!([{"type":"message","input_tokens":u64::MAX,"cache_read_input_tokens":1}]),
        ] {
            assert_eq!(last_iteration_input(&json!({"iterations":raw})), Some(0));
        }
    }
}
