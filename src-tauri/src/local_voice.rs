//! PC内だけで使う文字起こし。音声も辞書も外に送らない。
//! モデル取得は明示的に選んだ時だけ。録音を扱う処理とは入口も通信先も分ける。
pub(crate) mod live;
mod models;
mod recognize;

use models::{Inventory, Model};
use serde::Deserialize;
use tokio::sync::{mpsc, oneshot, Mutex};

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Language {
    Ja,
    En,
    Auto,
    Translate,
}

struct Job {
    owner: String,
    id: String,
    stop: Option<oneshot::Sender<()>>,
    /// 話している間の音の送り口（途中の文字を出すときだけ）
    live: Option<mpsc::Sender<live::Msg>>,
}

static ACTIVE: Mutex<Option<Job>> = Mutex::const_new(None);

impl Job {
    fn start(current: &mut Option<Self>, owner: &str, id: &str) -> Result<oneshot::Receiver<()>> {
        if !(12..=64).contains(&id.len())
            || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err("invalid");
        }
        if current.is_some() {
            return Err("busy");
        }
        let (stop, stopped) = oneshot::channel();
        *current = Some(Self {
            owner: owner.to_owned(),
            id: id.to_owned(),
            stop: Some(stop),
            live: None,
        });
        Ok(stopped)
    }

    fn cancel(&mut self, owner: &str, id: &str) -> bool {
        if self.owner != owner || self.id != id {
            return false;
        }
        self.stop.take().is_some_and(|send| send.send(()).is_ok())
    }
}

// 停止要求が届いても、先の処理が実際に終わるまでは次を開始させない。
async fn run<T, F, Fut>(owner: &str, id: &str, action: F) -> Result<T>
where
    F: FnOnce(oneshot::Receiver<()>) -> Fut,
    Fut: std::future::Future<Output = Result<T>>,
{
    let stop = Job::start(&mut *ACTIVE.lock().await, owner, id)?;
    let result = action(stop).await;
    *ACTIVE.lock().await = None;
    result
}

#[tauri::command]
pub(crate) async fn voice_models() -> Result<Inventory> {
    tokio::task::spawn_blocking(Inventory::inspect)
        .await
        .map_err(|_| "storage")
}

#[tauri::command]
pub(crate) async fn voice_download_model(
    window: tauri::WebviewWindow,
    id: String,
    model: Model,
) -> Result<()> {
    run(window.label(), &id, |stop| async move {
        tokio::select! {
            biased;
            _ = stop => Err("canceled"),
            result = models::download(model) => result,
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn transcribe_local(
    window: tauri::WebviewWindow,
    id: String,
    model: Model,
    language: Language,
    pcm: String,
) -> Result<String> {
    run(window.label(), &id, |stop| {
        recognize::transcribe(model, language, pcm, stop)
    })
    .await
}

#[tauri::command]
pub(crate) async fn cancel_local_voice(window: tauri::WebviewWindow, id: String) -> bool {
    ACTIVE
        .lock()
        .await
        .as_mut()
        .is_some_and(|job| job.cancel(window.label(), &id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancellation_is_bound_to_window_and_request() {
        let mut active = None;
        let id = "job-1234567890";
        assert!(Job::start(&mut active, "main", "a").is_err());
        let mut stop = Job::start(&mut active, "main", id).unwrap();
        let job = active.as_mut().unwrap();
        assert!(!job.cancel("other", id));
        assert!(!job.cancel("main", "job-1234567891"));
        assert!(stop.try_recv().is_err());
        assert!(job.cancel("main", id));
        assert!(!job.cancel("main", id));
        assert!(stop.await.is_ok());
        assert_eq!(Job::start(&mut active, "main", id).unwrap_err(), "busy");
    }

    #[test]
    fn only_installed_language_options_pass() {
        assert!(serde_json::from_str::<Language>("\"en\"").is_ok());
        assert!(serde_json::from_str::<Language>("\"ja\"").is_ok());
        assert!(serde_json::from_str::<Language>("\"../en\"").is_err());
    }
}
