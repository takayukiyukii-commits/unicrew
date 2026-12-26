use super::{
    local::validate,
    protocol::{report, totals},
    *,
};
use chrono::DateTime;
use serde_json::json;

fn sample(provider: Provider) -> (Read, i64) {
    let now = DateTime::parse_from_rfc3339("2026-12-26T03:00:00Z")
        .unwrap()
        .timestamp_millis();
    (
        Read {
            provider,
            request_id: "aa8d8f04-2346-4f35-b198-db96dee83fb2".into(),
            job_id: "dacdcc90-5a6b-4aae-84c0-dcfb02b910ac".into(),
            profile_id: "public".into(),
            site: "https://example.org".into(),
            resource_id: "1234567890".into(),
            time_zone: "Asia/Tokyo".into(),
            days: 7,
            start_date: "2026-12-19".into(),
            end_date: "2026-12-25".into(),
            expires_at: now + 120_000,
            no_additional_charge: true,
        },
        now,
    )
}

fn ga() -> Value {
    json!({"metadata":{"time_zone":"Asia/Tokyo","sampling_metadatas":[]},
        "metric_headers":[{"name":"sessions"},{"name":"keyEvents"}],"row_count":1,
        "rows":[{"metric_values":[{"value":"32"},{"value":"1.25"}]}],"unrelated":"OMIT"})
}
fn ads() -> Value {
    json!({"customer.time_zone":"Asia/Tokyo","metrics.impressions":"24","metrics.clicks":0,"metrics.conversions":0.25,"other":"OMIT"})
}

#[test]
fn only_one_standard_pipx_installation_is_selected() {
    use std::fs;
    let home = tempfile::tempdir().unwrap();
    let pick = || super::local::from_home(Provider::Ga4, home.path());
    assert!(pick().is_none());
    for (index, folder) in ["AppData/Local/pipx/pipx", "pipx"].iter().enumerate() {
        let dir = home.path().join(folder).join("venvs/analytics-mcp/Scripts");
        fs::create_dir_all(&dir).unwrap();
        // 実行しない空ファイルで場所と重複判定だけ確かめる。
        fs::write(dir.join("analytics-mcp.exe"), []).unwrap();
        assert_eq!(pick().is_some(), index == 0);
    }
    assert!(super::local::from_home(Provider::GoogleAds, home.path()).is_none());
}

#[tokio::test(start_paused = true)]
async fn confirmation_and_read_have_distinct_limits() {
    use super::local::with_confirmation;
    use tokio::time::{sleep, Duration};
    let confirm = |s| async move {
        sleep(Duration::from_secs(s)).await;
        true
    };
    let report = |s| async move {
        sleep(Duration::from_secs(s)).await;
        Ok(1)
    };
    assert_eq!(with_confirmation(confirm(85), report(28)).await, Ok(1));
    assert_eq!(
        with_confirmation(confirm(2), report(31)).await,
        Err("timeout")
    );
    let never = || async { panic!("確認前の集計を実行した") };
    assert_eq!(
        with_confirmation::<u8>(confirm(91), never()).await,
        Err("timeout")
    );
    assert_eq!(
        with_confirmation::<u8>(async { false }, never()).await,
        Err("cancelled")
    );
}

#[test]
fn validates_target_cost_and_dates_at_each_end() {
    let (mut r, now) = sample(Provider::GoogleAds);
    assert!(validate(&r, now).is_ok());
    assert_eq!(validate(&r, r.expires_at), Err("expired"));
    assert_eq!(validate(&r, now - 1), Err("expired"));
    r.no_additional_charge = false;
    assert_eq!(validate(&r, now), Err("cost"));
    r.no_additional_charge = true;
    r.resource_id = "123-456-7890".into();
    assert!(validate(&r, now).is_err());
    r.resource_id = "1234567890".into();
    r.start_date = "2026-11-28".into();
    assert_eq!(validate(&r, now), Err("timeZone"));
    r.days = 28;
    assert!(validate(&r, now).is_ok());
    r.site.push_str("/private");
    assert_eq!(validate(&r, now), Err(DENIED));
}

#[test]
fn rejects_scope_changes_and_unsupported_operations() {
    let (mut r, now) = sample(Provider::Ga4);
    r.profile_id = "work".into();
    assert_eq!(validate(&r, now), Err(DENIED));
    r.profile_id = "public".into();
    r.job_id.clear();
    assert_eq!(validate(&r, now), Err(DENIED));
    let bad = json!({"provider":"meta-ads","action":"other"});
    assert!(serde_json::from_value::<Read>(bad).is_err());
    assert!(serde_json::from_str::<Provider>("\"meta-ads\"").is_err());
}

#[test]
fn sampled_partial_and_wrong_zone_results_are_not_totals() {
    let (r, _) = sample(Provider::Ga4);
    for k in [
        "subject_to_thresholding",
        "data_loss_from_other_row",
        "sampling_metadatas",
    ] {
        let mut data = ga();
        data["metadata"][k] = json!(true);
        assert!(totals(&r, &json!({"structuredContent":data})).is_err());
    }
    let mut data = ga();
    data["rows"][0]["metric_values"][0]["value"] = json!("n/a");
    assert!(totals(&r, &json!({"structuredContent":data})).is_err());
    let (ad, _) = sample(Provider::GoogleAds);
    assert!(totals(&ad, &json!({"structuredContent":{"result":[ads(),ads()]}})).is_err());
    let mut row = ads();
    row["customer.time_zone"] = json!("UTC");
    assert_eq!(
        totals(&ad, &json!({"structuredContent":{"result":[row]}})),
        Err("timeZone")
    );
    assert!(totals(&ad, &json!({"content":[{"type":"text","text":"OMIT"}]})).is_err());
}

async fn exchange(provider: Provider, reply: Value) -> (Result<Value, &'static str>, Vec<Value>) {
    let mut bytes = vec![];
    let started = json!({"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-11-25","capabilities":{"tools":{}}}});
    let stream = format!("{started}\n{reply}\n");
    let out = report(&sample(provider).0, &mut bytes, stream.as_bytes()).await;
    let sent = std::str::from_utf8(&bytes)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    (out, sent)
}

#[tokio::test]
async fn ga_only_sends_report_fields_and_returns_a_projection() {
    let (result, frames) = exchange(
        Provider::Ga4,
        json!({"jsonrpc":"2.0","id":2,"result":{"structuredContent":ga()}}),
    )
    .await;
    let report = result.unwrap();
    assert_eq!(report["rows"][0]["metricValues"][1]["value"], 1.25);
    assert!(!report.to_string().contains("OMIT"));
    assert_eq!(frames.len(), 3);
    assert_eq!(
        frames[2]["params"],
        json!({"name":"run_report","arguments":{
        "property_id":"1234567890","date_ranges":[{"start_date":"2026-12-19","end_date":"2026-12-25"}],
        "metrics":["sessions","keyEvents"],"dimensions":[],"limit":1}})
    );
    for frame in frames {
        assert!(!frame.to_string().contains("example.org"))
    }
}

#[tokio::test]
async fn ads_fixed_query_and_single_row_only() {
    for result in [
        json!({"structuredContent":{"result":[ads()]}}),
        json!({"content":[{"type":"text","text":ads().to_string()}]}),
    ] {
        let (out, frames) = exchange(
            Provider::GoogleAds,
            json!({"jsonrpc":"2.0","id":2,"result":result}),
        )
        .await;
        let totals = out.unwrap();
        assert_eq!(totals["results"][0]["metrics"]["clicks"], 0.0);
        assert!(!totals.to_string().contains("OMIT"));
        assert_eq!(frames[2]["params"]["name"], "search_search");
        assert_eq!(
            frames[2]["params"]["arguments"]["conditions"],
            json!(["segments.date BETWEEN '2026-12-19' AND '2026-12-25'"])
        );
        assert_eq!(frames[2]["params"]["arguments"]["resource"], "customer");
    }
}

#[tokio::test]
async fn malformed_and_error_responses_are_generic_and_do_not_retry() {
    for reply in [
        json!({"jsonrpc":"2.0","id":2,"error":{"message":"OMIT"}}),
        json!({"jsonrpc":"2.0","id":2,"result":{"structuredContent":ga(),"isError":true}}),
        json!({"jsonrpc":"2.0","id":3,"result":{"structuredContent":ga()}}),
        json!({"jsonrpc":"2.0","id":2,"result":{"structuredContent":ga(),"tooLong":"a".repeat(65536)}}),
    ] {
        let (out, frames) = exchange(Provider::Ga4, reply).await;
        assert_eq!(out, Err(UNAVAILABLE));
        assert_eq!(frames.len(), 3);
    }
}
