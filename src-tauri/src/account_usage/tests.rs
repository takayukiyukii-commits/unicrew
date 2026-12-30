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

#[test]
fn codex_credit_cap_is_its_own_row() {
    let response = json!({"rateLimits":{
        "primary":{"usedPercent":10,"windowDurationMins":300,"resetsAt":400},
        "individualLimit":{"remainingPercent":62.5,"resetsAt":500},
    }});
    assert_eq!(
        serde_json::to_value(codex_rows(&response, 200).unwrap()).unwrap(),
        json!([{"remaining":90.0,"minutes":300,"resetsAt":400000},{"remaining":62.5,"resetsAt":500000,"extra":true}])
    );
}

#[test]
fn claude_shows_every_window_the_company_reports() {
    let now = 1767225600; // 2026-01-01T00:00:00Z
    let response = json!({
        "rate_limits_available": true,
        "subscription_type": "private",
        "rate_limits": {
            "five_hour": {"utilization":54,"utilization_precise":54.3,"resets_at":"2026-01-01T03:00:00Z"},
            "seven_day": {"utilization":18.5,"resets_at":"2026-01-05T09:00:00+00:00"},
            "seven_day_opus": {"utilization":3,"resets_at":null},
            "model_scoped": [
                {"display_name":"Fable","utilization":100,"utilization_precise":99.8,"resets_at":"2026-01-05T09:00:00Z"},
                {"display_name":"Ghost","utilization":null,"resets_at":null},
                {"display_name":"me@example.com","utilization":5,"resets_at":null},
            ],
            "extra_usage": {"is_enabled":true,"monthly_limit":5000,"used_credits":1000,"utilization":20,"currency":"USD"},
        },
        "session": {"total_cost_usd": 1},
    });
    let rows = serde_json::to_value(claude_rows(&response, now).unwrap()).unwrap();
    assert_eq!(
        rows,
        json!([
            {"remaining":45.7,"minutes":300,"resetsAt":1767236400000i64},
            {"remaining":81.5,"minutes":10080,"resetsAt":1767603600000i64},
            {"remaining":0.0,"minutes":10080,"resetsAt":1767603600000i64,"name":"Fable"},
            {"remaining":80.0,"extra":true},
        ])
    );
    // モデルごとの枠の一覧が無い版の CLI。追加の利用を止めている人には、その上限を出さない。
    let older = json!({"rate_limits":{
        "five_hour":null,
        "seven_day":{"utilization":120,"resets_at":"2025-12-31T00:00:00Z"},
        "seven_day_opus":{"utilization":3,"resets_at":null},
        "extra_usage":{"is_enabled":false,"utilization":10},
    }});
    assert_eq!(
        serde_json::to_value(claude_rows(&older, now).unwrap()).unwrap(),
        json!([{"remaining":0.0,"minutes":10080},{"remaining":97.0,"minutes":10080,"name":"Opus"}])
    );
    assert!(claude_rows(&json!({"rate_limits_available":true,"rate_limits":null}), now).is_none());
    assert_eq!(claude_rows(&json!({"rate_limits":{}}), now), Some(vec![]));
}

#[test]
fn a_claude_without_limits_is_either_signed_out_or_without_a_plan() {
    assert_eq!(no_plan(br#"{"loggedIn": false, "authMethod": "none"}"#), LOGIN);
    for other in [&br#"{"loggedIn": true, "authMethod": "api_key"}"#[..], b"{}", b"unknown command", b""] {
        assert_eq!(no_plan(other), NONE);
    }
}

fn buckets(rows: Value) -> Value {
    json!({"command":{"data":{"groups":[{"name":"Gemini","buckets":rows}],"account":"hidden"}}})
}

#[test]
fn reads_personal_quota_as_fractions_and_never_returns_the_account() {
    let a = buckets(
        json!([{"remaining_fraction":0.7656,"id":"private","window":"5h","reset_time":"2026-01-01T01:00:00Z"},
            {"remaining_fraction":1.0,"window":"weekly","reset_time":"1970-01-01T00:00:00Z"},{"remaining_fraction":0.5,"window":"new"}]),
    );
    let rows = google_rows(&a, 1767225600).unwrap();
    assert_eq!(rows[0].resets_at, Some(1767229200000));
    assert!((rows[0].remaining - 76.56).abs() < 1e-6);
    assert_eq!(rows.iter().map(|r| r.minutes).collect::<Vec<_>>(), [Some(300), Some(10080), None]);
    assert!(rows.iter().all(|r| r.name.as_deref() == Some("Gemini")));
    assert_eq!((rows[1].remaining, rows[1].resets_at), (100.0, None));
    let shown = serde_json::to_string(&rows).unwrap();
    assert!(!shown.contains("private") && !shown.contains("hidden"));
    let mut account = a.clone();
    account["command"]["data"]["groups"][0]["name"] = json!("me@example.com");
    assert!(google_rows(&account, 1767225600).unwrap().iter().all(|r| r.name.is_none()));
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
#[ignore = "手元の公式 CLI で、ログイン済みの契約の枠だけを読む（AI へは何も送らない）"]
async fn live_quota() {
    for provider in ["claude", "codex"] {
        let rows = read(provider).await.expect(provider);
        println!("{provider} {rows:#?}");
        assert!(!rows.is_empty() && rows.iter().all(|r| (0.0..=100.0).contains(&r.remaining)));
    }
}

#[tokio::test]
#[ignore = "手元の公式 CLI を、ログインの入っていない空の設定フォルダ（CLAUDE_CONFIG_DIR・CODEX_HOME）で動かす"]
async fn live_signed_out() {
    for provider in ["claude", "codex"] {
        assert_eq!(read(provider).await, Err(LOGIN), "{provider}");
    }
}
