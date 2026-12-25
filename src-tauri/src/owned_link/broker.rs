use super::{crypto, valid_id, LinkResult, DENIED};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{header::HeaderValue, redirect::Policy, Client};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::time::Duration;
use zeroize::Zeroizing;

pub const ORIGIN: &str = "https://hub.uni-core.jp";
const DEVICE: &str = "https://hub.uni-core.jp/api/unicrew/device";
pub const OFFLINE: &str = "CONNECTION_OFFLINE";
pub const BUSY: &str = "CONNECTION_BUSY";

// 運営の経路では、保護設定が確認できた応答だけを使う。端末間の暗号と本人確認も別に必要。
pub(super) fn filtered(headers: &reqwest::header::HeaderMap) -> bool {
    let values = headers.get_all("x-unicrew-edge");
    let mut marks = values.iter();
    marks.next().is_some_and(|v| v == "v1")
        && marks.next().is_none()
        && headers.get("x-content-type-options").is_some_and(|v| v == "nosniff")
        && !headers.contains_key("set-cookie")
        && !headers.contains_key("location")
}

pub fn domain(id: &str) -> LinkResult<String> {
    if !valid_id(id) {
        return Err(DENIED);
    }
    Ok(format!("uc-{}.uni-core.jp", id.replace('-', "")))
}
#[cfg(test)]
#[test]
fn shared_links_require_a_single_filtered_response() {
    let mut fields = reqwest::header::HeaderMap::new();
    assert!(!filtered(&fields));
    fields.insert("x-unicrew-edge", HeaderValue::from_static("v1"));
    assert!(!filtered(&fields));
    fields.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    assert!(filtered(&fields));
    for name in ["set-cookie", "location", "x-unicrew-edge"] {
        let mut unexpected = fields.clone();
        unexpected.append(name, HeaderValue::from_static("v1"));
        assert!(!filtered(&unexpected));
    }
}
pub struct Account {
    client: Client,
    proof: Zeroizing<String>,
    host: String,
}

pub(super) async fn response<T: DeserializeOwned>(
    mut res: reqwest::Response,
    limit: usize,
) -> LinkResult<T> {
    let status = res.status();
    if matches!(status.as_u16(), 408 | 429) {
        return Err(OFFLINE);
    }
    if res.content_length().is_some_and(|n| n > limit as u64) {
        return Err(DENIED);
    }
    let mut body = Zeroizing::new(Vec::new());
    while let Some(chunk) = res.chunk().await.map_err(|_| OFFLINE)? {
        if body.len() + chunk.len() > limit {
            return Err(DENIED);
        }
        body.extend_from_slice(&chunk);
    }
    if !status.is_success() {
        let data: Value = serde_json::from_slice(body.as_slice()).unwrap_or(Value::Null);
        return Err(match data.get("reason").and_then(Value::as_str) {
            Some("disabled") => "CONNECTION_DISABLED",
            Some("capacity") => "CONNECTION_LIMIT",
            Some("cleanup") => "CONNECTION_CLEANUP",
            Some("route") => "CONNECTION_ROUTE",
            Some("label") => "CONNECTION_NAME",
            _ if status.is_server_error() => OFFLINE,
            _ => DENIED,
        });
    }
    serde_json::from_slice(&body).map_err(|_| OFFLINE)
}

pub fn http() -> LinkResult<Client> {
    Client::builder()
        .https_only(true)
        .redirect(Policy::none())
        .no_proxy()
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| OFFLINE)
}
impl Account {
    pub async fn begin(label: &str) -> LinkResult<(Self, Value)> {
        if label.trim().is_empty()
            || label.encode_utf16().count() > 40
            || label
                .chars()
                .any(|ch| ch.is_control() || "<>/\\:@".contains(ch))
        {
            return Err("CONNECTION_NAME");
        }
        let mut account = Self {
            client: http()?,
            proof: Zeroizing::new(crypto::random()?),
            host: String::new(),
        };
        let reply = account
            .post(json!({"action":"begin","label":label}))
            .await?;
        let host = reply["host"]
            .as_str()
            .filter(|s| valid_id(s))
            .ok_or(DENIED)?;
        let code = reply["code"]
            .as_str()
            .filter(|s| s.len() == 8 && s.bytes().all(|b| b.is_ascii_digit()))
            .ok_or(DENIED)?;
        account.host = host.to_owned();
        Ok((account, json!({"host":host,"code":code})))
    }
    pub fn id(&self) -> &str {
        &self.host
    }
    pub async fn post(&self, mut request: Value) -> LinkResult<Value> {
        if !self.host.is_empty() {
            request["host"] = json!(self.host);
        }
        let mut header = HeaderValue::from_str(self.proof.as_str()).map_err(|_| DENIED)?;
        header.set_sensitive(true);
        let mut call = self
            .client
            .post(DEVICE)
            // 接続の知らせにはOSの種類だけを使い、機器の識別子やユーザー名は送らない。
            .header(
                "user-agent",
                format!(
                    "UNICREW/{} ({})",
                    env!("CARGO_PKG_VERSION"),
                    std::env::consts::OS
                ),
            )
            .header("x-unicrew-device", header)
            .json(&request);
        if matches!(
            request["action"].as_str(),
            Some("prepare" | "stop" | "signout" | "endSession")
        ) {
            call = call.timeout(Duration::from_secs(55));
        }
        let result: Value = response(call.send().await.map_err(|_| OFFLINE)?, 64 * 1024).await?;
        if result["ok"] != true {
            return Err(DENIED);
        }
        Ok(result)
    }
}

pub(super) fn valid_public(value: &str) -> bool {
    value.len() == 87
        && URL_SAFE_NO_PAD
            .decode(value)
            .is_ok_and(|data| data.len() == 65 && data[0] == 4)
}
