use super::*;
use serde_json::json;

#[test]
fn keeps_only_active_codex_windows_no_account_or_credit() {
    let win = json!({"usedPercent":22.5,"resetsAt":400,"windowDurationMins":15,"details":"hidden"});
    let response = json!({
        "rateLimits":{"primary":{"usedPercent":100}},
        "rateLimitsByLimitId":{
            "other":{"primary":{"usedPercent":88}},
            "codex":{"limitId":"codex","primary":win,"secondary":{"usedPercent":100},"credits":{"balance":999},"account":"private"}
        }
    });
    let rows = codex_rows(&response, 200).unwrap();
    assert_eq!(
        serde_json::to_value(rows).unwrap(),
        json!([{"remaining":77.5,"minutes":15,"resetsAt":400000},{"remaining":0.0}])
    );
    assert!(codex_rows(&response, 450).is_none());
    assert!(codex_rows(
        &json!({"rateLimitsByLimitId":{},"rateLimits":{"primary":win}}),
        200
    )
    .is_none());
    assert!(codex_rows(
        &json!({"rateLimits":{"limitId":"extra","primary":win}}),
        200
    )
    .is_none());
    for used in [json!(null), json!("23"), json!(-1), json!(100.001)] {
        assert!(codex_rows(&json!({"rateLimits":{"primary":{"usedPercent":used}}}), 200).is_none());
    }
}

fn buckets(rows: Value) -> Value {
    json!({"command":{"data":{"groups":[{"name":"private","buckets":rows}],"account":"hidden"}}})
}

#[test]
fn reads_personal_quota_as_fractions_and_never_returns_model_or_name() {
    let a = buckets(
        json!([{"remaining_fraction":0.7656,"name":"private","reset_time":"2026-01-01T01:00:00Z"},{"remaining_fraction":1.0}]),
    );
    let rows = google_rows(&a, 1767225600).unwrap();
    assert_eq!(rows[0].resets_at, Some(1767229200000));
    assert!((rows[0].remaining - 76.56).abs() < 1e-6);
    assert_eq!(rows[1].remaining, 100.0);
    assert!(!serde_json::to_string(&rows).unwrap().contains("private"));
    for value in [
        json!({"remaining_fraction":false}),
        json!({}),
        json!({"remaining_fraction":-0.1}),
        json!({"remaining_fraction":1.2}),
    ] {
        assert!(google_rows(&buckets(json!([value])), 200).is_none());
    }
    let mut with_turn = a;
    with_turn["num_turns"] = json!(1);
    assert!(google_rows(&with_turn, 0).is_none());
    assert!(google_rows(&buckets(json!([])), 200).is_none());
    assert!(google_rows(
        &buckets(Value::Array(vec![
            json!({"remaining_fraction":1});
            MAX_ROWS + 1
        ])),
        200
    )
    .is_none());
}

#[test]
fn commands_never_request_account_history_or_a_model() {
    let dir = tempfile::tempdir().unwrap();
    for use_codex in [false, true] {
        let cmd = command(use_codex, dir.path());
        let cli = cmd.as_std();
        assert_eq!(cli.get_current_dir(), Some(dir.path()));
        let args = cli
            .get_args()
            .map(|s| s.to_string_lossy().to_string())
            .collect::<Vec<_>>();
        assert!(if use_codex {
            args.ends_with(&["app-server".into(), "--listen".into(), "stdio://".into()])
        } else {
            args.ends_with(&["usage".into(), "--json".into()])
        });
        assert!(cli.get_envs().any(|(k, v)| k
            == if use_codex {
                "OPENAI_API_KEY"
            } else {
                "GEMINI_API_KEY"
            }
            && v.is_none()));
    }
}

#[tokio::test]
#[ignore = "手元の公式CLIで、ログイン済みの ChatGPT 契約の利用枠だけを確認する"]
async fn live_codex_quota() {
    let rows = read("codex").await.expect("利用枠を取得できなかった");
    assert!((1..=2).contains(&rows.len()));
    assert!(rows.iter().all(|r| (0.0..=100.0).contains(&r.remaining)));
}
