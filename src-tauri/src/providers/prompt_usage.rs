//! Gemini の入力合計には、保存済みの入力の再利用分が含まれる。
//! 結果に載る任意の値は渡さず、数字が確かめられた項目だけを共通形式にする。
use serde_json::{json, Value};

const MAX_TOKENS: u64 = 9_007_199_254_740_991;

fn tokens(v: &Value) -> Option<u64> {
    // 画面側でも整数のまま扱える範囲。
    v.as_u64().filter(|n| *n <= MAX_TOKENS)
}

// Gemini は依頼ごとにプロセスを起動する。models の内訳を合計に加えない。
pub(super) fn gemini(stats: &Value) -> Option<Value> {
    let input = tokens(&stats["input_tokens"])?;
    let output = tokens(&stats["output_tokens"])?;
    let mut usage = json!({"input_tokens": input, "output_tokens": output});
    if let Some(read) = tokens(&stats["cached"]).filter(|n| *n <= input) {
        usage["cached_input_tokens"] = Value::from(read);
    }
    Some(usage)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gemini_uses_totals_and_keeps_unknown_cache_unknown() {
        let data = json!({"input_tokens":80, "output_tokens":10, "cached":30, "input":50,
            "models":{"a":{"input_tokens":80}}, "total_tokens":105, "other":"ignored"});
        assert_eq!(
            gemini(&data),
            Some(json!({"input_tokens":80,"output_tokens":10,"cached_input_tokens":30}))
        );
        for cached in [json!(81), json!(-1), json!("30"), Value::Null] {
            assert_eq!(
                gemini(&json!({"input_tokens":80,"output_tokens":10,"cached":cached})),
                Some(json!({"input_tokens":80,"output_tokens":10}))
            );
        }
        for n in [
            json!(9_007_199_254_740_992u64),
            json!(3.5),
            json!(-1),
            Value::Null,
        ] {
            assert!(gemini(&json!({"input_tokens":n,"output_tokens":1})).is_none());
        }
    }
}
