//! 公式ローカル CLI の stdio だけに使う。アドレス、任意のツール名や検索式は受け付けない。
use super::{Provider, Read, UNAVAILABLE};
use serde_json::{json, Value};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt};

type Reply = Result<Value, &'static str>;

fn call(r: &Read) -> Value {
    let (name, arguments) = match r.provider {
        Provider::Ga4 => (
            "run_report",
            json!({
                "property_id":r.resource_id, "dimensions":[], "metrics":["sessions","keyEvents"],
                "date_ranges":[{"start_date":r.start_date,"end_date":r.end_date}], "limit":1
            }),
        ),
        Provider::GoogleAds => (
            "search_search",
            json!({
                "customer_id":r.resource_id, "resource":"customer", "limit":1,
                "fields":["customer.time_zone","metrics.impressions","metrics.clicks","metrics.conversions"],
                "conditions":[format!("segments.date BETWEEN '{}' AND '{}'", r.start_date,r.end_date)]
            }),
        ),
    };
    json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":name,"arguments":arguments}})
}

async fn send(out: &mut (impl AsyncWrite + Unpin), msg: Value) -> Result<(), &'static str> {
    let mut bytes = serde_json::to_vec(&msg).map_err(|_| UNAVAILABLE)?;
    bytes.push(b'\n');
    out.write_all(&bytes).await.map_err(|_| UNAVAILABLE)?;
    out.flush().await.map_err(|_| UNAVAILABLE)
}

// 1行64KiBまで。通知と失敗の原文は破棄し、サーバー発の依頼には応じない。
async fn response(input: &mut (impl AsyncBufRead + Unpin), id: u8) -> Reply {
    use tokio::io::AsyncReadExt;
    for _ in 0..8 {
        let mut buf = Vec::new();
        input
            .take(65536)
            .read_until(b'\n', &mut buf)
            .await
            .map_err(|_| UNAVAILABLE)?;
        if buf.last() != Some(&b'\n') {
            return Err(UNAVAILABLE);
        }
        let mut msg: Value = serde_json::from_slice(&buf).map_err(|_| UNAVAILABLE)?;
        if msg["jsonrpc"] != "2.0" || msg.get("error").is_some() {
            return Err(UNAVAILABLE);
        }
        if msg.get("id").is_none()
            && msg["method"]
                .as_str()
                .is_some_and(|s| s.starts_with("notifications/"))
        {
            continue;
        }
        if msg["id"] != id
            || msg.get("method").is_some()
            || !msg["result"].is_object()
            || msg["result"]["isError"] == true
        {
            return Err(UNAVAILABLE);
        }
        return Ok(msg["result"].take());
    }
    Err(UNAVAILABLE)
}

pub(super) async fn report(
    r: &Read,
    mut out: impl AsyncWrite + Unpin,
    mut input: impl AsyncBufRead + Unpin,
) -> Reply {
    send(&mut out, json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
        "protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"UNICREW","version":env!("CARGO_PKG_VERSION")}
    }})).await?;
    let init = response(&mut input, 1).await?;
    if !init["capabilities"]["tools"].is_object()
        || !matches!(
            init["protocolVersion"].as_str(),
            Some("2025-11-25" | "2025-06-18" | "2025-03-26" | "2024-11-05")
        )
    {
        return Err(UNAVAILABLE);
    }
    send(
        &mut out,
        json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
    )
    .await?;
    send(&mut out, call(r)).await?;
    let result = response(&mut input, 2).await?;
    totals(r, &result)
}

fn one(a: &Value) -> Option<&Value> {
    let rows = a.as_array()?;
    (rows.len() == 1).then(|| &rows[0])
}

// 文字列のまま画面へは戻さない。欠測値と0を区別する。
fn number(v: &Value, whole: bool) -> Option<Value> {
    let n = if let Some(s) = v.as_str() {
        if s.is_empty() || s.len() > 24 || !s.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
            return None;
        }
        s.parse::<f64>().ok()?
    } else {
        v.as_f64()?
    };
    if !(0.0..=9_007_199_254_740_991.0).contains(&n) || (whole && n.fract() != 0.0) {
        return None;
    }
    Some(json!(n))
}

fn field<'a>(data: &'a Value, a: &str, b: &str) -> &'a Value {
    data.get(a).unwrap_or(&data[b])
}

fn check_zone(r: &Read, raw: &Value) -> Result<(), &'static str> {
    if raw.as_str() == Some(r.time_zone.as_str()) {
        Ok(())
    } else {
        Err("timeZone")
    }
}

fn analytics(r: &Read, data: &Value) -> Reply {
    let m = &data["metadata"];
    check_zone(r, field(m, "time_zone", "timeZone"))?;
    let h = field(data, "metric_headers", "metricHeaders")
        .as_array()
        .ok_or(UNAVAILABLE)?;
    let sampling = field(m, "sampling_metadatas", "samplingMetadatas");
    if field(data, "row_count", "rowCount") != 1
        || h.len() != 2
        || h[0]["name"] != "sessions"
        || h[1]["name"] != "keyEvents"
        || !matches!(
            field(m, "subject_to_thresholding", "subjectToThresholding"),
            Value::Null | Value::Bool(false)
        )
        || !matches!(
            field(m, "data_loss_from_other_row", "dataLossFromOtherRow"),
            Value::Null | Value::Bool(false)
        )
        || (!sampling.is_null() && !sampling.as_array().is_some_and(Vec::is_empty))
    {
        return Err(UNAVAILABLE);
    }
    let row = one(&data["rows"]).ok_or(UNAVAILABLE)?;
    let v = field(row, "metric_values", "metricValues")
        .as_array()
        .filter(|v| v.len() == 2)
        .ok_or(UNAVAILABLE)?;
    let sessions = number(&v[0]["value"], true).ok_or(UNAVAILABLE)?;
    let events = number(&v[1]["value"], false).ok_or(UNAVAILABLE)?;
    Ok(json!({"metadata":{"timeZone":r.time_zone},"rowCount":1,
        "metricHeaders":[{"name":"sessions"},{"name":"keyEvents"}],
        "rows":[{"metricValues":[{"value":sessions},{"value":events}]}]}))
}

fn ads(r: &Read, data: &Value) -> Reply {
    // search_search は field mask の各パスをキーにして返す。
    let row = if data.is_array() {
        one(data).ok_or(UNAVAILABLE)?
    } else {
        data
    };
    check_zone(r, &row["customer.time_zone"])?;
    let impressions = number(&row["metrics.impressions"], true).ok_or(UNAVAILABLE)?;
    let clicks = number(&row["metrics.clicks"], true).ok_or(UNAVAILABLE)?;
    let conversions = number(&row["metrics.conversions"], false).ok_or(UNAVAILABLE)?;
    Ok(
        json!({"results":[{"customer":{"timeZone":r.time_zone},"metrics":{
        "impressions":impressions,"clicks":clicks,"conversions":conversions}}]}),
    )
}

pub(super) fn totals(r: &Read, result: &Value) -> Reply {
    let text;
    let raw = if let Some(structured) = result.get("structuredContent").filter(|s| !s.is_null()) {
        structured.get("result").unwrap_or(structured)
    } else {
        let item = one(&result["content"]).ok_or(UNAVAILABLE)?;
        if item["type"] != "text" {
            return Err(UNAVAILABLE);
        }
        text = serde_json::from_str(item["text"].as_str().ok_or(UNAVAILABLE)?)
            .map_err(|_| UNAVAILABLE)?;
        &text
    };
    match r.provider {
        Provider::Ga4 => analytics(r, raw),
        Provider::GoogleAds => ads(r, raw),
    }
}
