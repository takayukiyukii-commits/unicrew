//! 利用者が開始した後の件数・時間だけをメモリで集計する。終了時に破棄する。
//! OTLP/HTTP の宛先は同じ端末の標準ポートだけ。環境変数・認証・自動送信は使わない。
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{watch, Mutex};

const AVAILABLE: bool = cfg!(desktop);
const PORT: u16 = 4318;
fn endpoint(port: u16) -> String {
    format!("http://127.0.0.1:{port}/v1/metrics")
}
const INVALID: &str = "MEASUREMENTS_CHANGED";
const UNCONFIRMED: &str = "MEASUREMENTS_UNCONFIRMED";
type Outcome<T> = Result<T, &'static str>;

#[derive(Default, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct Totals {
    attempts: i64,
    closed: i64,
    failed: i64,
    elapsed_ms: i64,
}

impl Totals {
    fn otlp(&self, timestamp: u64) -> String {
        // 起動中の累計のスナップショット。再確認時も合算されないようゲージを使う。
        let metrics = [
            ("unicrew.session.attempts", "{attempt}", self.attempts),
            ("unicrew.session.closed", "{session}", self.closed),
            ("unicrew.session.start_failures", "{failure}", self.failed),
            ("unicrew.session.elapsed", "ms", self.elapsed_ms),
        ].map(|(name,unit,value)| json!({"name":name,"unit":unit,
            "gauge":{"dataPoints":[{"timeUnixNano":timestamp.to_string(),"asInt":value.to_string()}]}
        }));
        json!({"resourceMetrics":[{
            "resource":{"attributes":[{"key":"service.name","value":{"stringValue":"unicrew"}}]},
            "scopeMetrics":[{"scope":{"name":"unicrew"},"metrics":metrics}]
        }]})
        .to_string()
    }
}

#[derive(Serialize, Clone)]
pub struct Review {
    endpoint: String,
    ticket: String,
    body: String,
    totals: Totals,
}
struct Pending {
    review: Review,
    created: Instant,
}

// 同じ瞬間の件数と時間を読む。終了後に遅れて閉じたセッションは次の集計に含めない。
type Period = Arc<watch::Sender<Totals>>;
#[derive(Default)]
struct Recorder {
    period: Option<Period>,
    pending: Option<Pending>,
}

impl Recorder {
    fn enable(&mut self, active: bool) {
        self.pending = None;
        if !active {
            self.period = None;
        } else if self.period.is_none() {
            self.period = Some(Arc::new(watch::channel(Totals::default()).0));
        }
    }

    fn start(&self) -> SessionSpan {
        if let Some(p) = &self.period {
            p.send_modify(|t| t.attempts = t.attempts.saturating_add(1));
        }
        SessionSpan {
            period: self.period.clone(),
            created: Instant::now(),
        }
    }

    fn prepare(&mut self) -> Outcome<Review> {
        self.pending = None;
        let totals = *self.period.as_ref().ok_or(INVALID)?.borrow();
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| INVALID)?;
        let mut bytes = [0u8; 24];
        getrandom::fill(&mut bytes).map_err(|_| INVALID)?;
        let review = Review {
            endpoint: endpoint(PORT),
            ticket: URL_SAFE_NO_PAD.encode(bytes),
            body: totals.otlp(time.as_nanos().try_into().map_err(|_| INVALID)?),
            totals,
        };
        self.pending = Some(Pending {
            review: review.clone(),
            created: Instant::now(),
        });
        Ok(review)
    }

    fn consume(&mut self, ticket: &str) -> Outcome<String> {
        let pending = self.pending.take().ok_or(INVALID)?;
        if self.period.is_none()
            || pending.created.elapsed() >= Duration::from_secs(90)
            || pending.review.ticket != ticket
        {
            return Err(INVALID);
        }
        Ok(pending.review.body)
    }
}

static RECORDER: Mutex<Recorder> = Mutex::const_new(Recorder {
    period: None,
    pending: None,
});

pub struct SessionSpan {
    period: Option<Period>,
    created: Instant,
}

impl SessionSpan {
    pub fn finish_err(mut self) {
        if let Some(p) = self.period.take() {
            p.send_modify(|t| t.failed = t.failed.saturating_add(1));
        }
    }
}

impl Drop for SessionSpan {
    fn drop(&mut self) {
        if let Some(p) = self.period.take() {
            let ms = self.created.elapsed().as_millis().min(i64::MAX as u128) as i64;
            p.send_modify(|t| {
                t.closed = t.closed.saturating_add(1);
                t.elapsed_ms = t.elapsed_ms.saturating_add(ms);
            });
        }
    }
}

pub async fn start_session_span() -> SessionSpan {
    RECORDER.lock().await.start()
}

async fn post(port: u16, body: String) -> Outcome<()> {
    // 自動再試行しない。応答が消えた場合に受信済みかどうかは判別できない。
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|_| UNCONFIRMED)?;
    let url = endpoint(port);
    let mut reply = client
        .post(url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body)
        .send()
        .await
        .map_err(|_| UNCONFIRMED)?;
    let json_type = reply
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("application/json"));
    if reply.status() != reqwest::StatusCode::OK || !json_type {
        return Err(UNCONFIRMED);
    }
    let mut data = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| UNCONFIRMED)? {
        if data.len() + chunk.len() > 8192 {
            return Err(UNCONFIRMED);
        }
        data.extend_from_slice(&chunk);
    }
    // 部分受理や別の常駐ソフトの応答を正常終了扱いしない。内容をログにも出さない。
    let response: Value = serde_json::from_slice(&data).map_err(|_| UNCONFIRMED)?;
    if !response.as_object().is_some_and(|v| v.is_empty()) {
        return Err(UNCONFIRMED);
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Status {
    available: bool,
    active: bool,
}

#[tauri::command]
pub async fn observability_status(window: tauri::WebviewWindow) -> Status {
    let available = window.label() == "main" && AVAILABLE;
    Status {
        available,
        active: available && RECORDER.lock().await.period.is_some(),
    }
}

#[tauri::command]
pub async fn observability_set(window: tauri::WebviewWindow, active: bool) -> Outcome<()> {
    if window.label() != "main" || !AVAILABLE {
        return Err(INVALID);
    }
    RECORDER.lock().await.enable(active);
    Ok(())
}

#[tauri::command]
pub async fn observability_prepare(window: tauri::WebviewWindow) -> Outcome<Review> {
    if window.label() != "main" || !AVAILABLE {
        return Err(INVALID);
    }
    RECORDER.lock().await.prepare()
}

#[tauri::command]
pub async fn observability_send(window: tauri::WebviewWindow, ticket: String) -> Outcome<()> {
    if window.label() != "main" || !AVAILABLE {
        return Err(INVALID);
    }
    let body = RECORDER.lock().await.consume(&ticket)?;
    post(PORT, body).await
}

#[cfg(test)]
mod tests;
