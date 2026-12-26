//! 本人が許可した1回の集計だけ。汎用の MCP 接続や AI の道具としては登録しない。
#[cfg(windows)]
mod local;
#[cfg(windows)]
mod protocol;
#[cfg(all(windows, test))]
mod tests;

use serde::Deserialize;
use serde_json::Value;
use tauri::WebviewWindow;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Provider {
    Ga4,
    GoogleAds,
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Read {
    provider: Provider,
    request_id: String,
    job_id: String,
    profile_id: String,
    site: String,
    resource_id: String,
    time_zone: String,
    days: u8,
    start_date: String,
    end_date: String,
    expires_at: i64,
    no_additional_charge: bool,
}

const UNAVAILABLE: &str = "unavailable";
const DENIED: &str = "permission";

#[tauri::command]
pub(crate) async fn read_site_totals(
    window: WebviewWindow,
    request: Read,
) -> Result<Value, &'static str> {
    if window.label() != "main" {
        return Err(DENIED);
    }
    #[cfg(windows)]
    return local::read(&window, request).await;
    #[cfg(not(windows))]
    {
        let _ = request;
        Err(UNAVAILABLE)
    }
}

#[tauri::command]
pub(crate) async fn stop_site_totals(
    window: WebviewWindow,
    request_id: String,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err(DENIED);
    }
    #[cfg(windows)]
    local::stop(&request_id).await;
    #[cfg(not(windows))]
    let _ = request_id;
    Ok(())
}
