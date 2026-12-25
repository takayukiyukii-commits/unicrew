//! 作業場所に届いた処理を読み、内容を毎回表示して、承認した1件だけを起動する。
//! 画面からは本文を受け取らない。承認も出力もディスクや会話には残さない。
mod process;
mod source;
pub(crate) use source::overlaps;

use process::{Outcome, Task};
use serde::Serialize;
use source::{Choice, Location, Review};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::sync::{oneshot, Mutex};

const CHANGED: &str = "ACTION_CHANGED";
const BUSY: &str = "ACTION_BUSY";
const INVALID: &str = "ACTION_INVALID";
const APPROVAL: &str = "ACTION_APPROVAL";
const APPROVAL_TTL: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Running,
    Stopping,
    Succeeded,
    Failed,
    Stopped,
    Unknown,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    job_id: String,
    revision: String,
    script_id: String,
    phase: Phase,
    exit_code: Option<i32>,
    output: String,
    truncated: bool,
}

struct Permit {
    owner: String,
    choice: Choice,
    created: Instant,
}

struct Job {
    folder: String,
    status: Status,
    stop: Option<oneshot::Sender<()>>,
}

impl Job {
    fn active(&self) -> bool {
        matches!(self.status.phase, Phase::Running | Phase::Stopping)
    }

    fn complete(&mut self, result: std::io::Result<Outcome>) {
        self.stop.take();
        match result {
            Ok(ended) => {
                self.status.phase = if self.status.phase == Phase::Stopping {
                    Phase::Stopped
                } else {
                    ended.phase
                };
                self.status.exit_code = ended.code;
                self.status.output = ended.output;
                self.status.truncated = ended.truncated;
            }
            Err(_) => self.status.phase = Phase::Unknown,
        }
    }

    fn request_stop(&mut self) {
        if let Some(stop) = self.stop.take() {
            // 既に終了していれば監視側で確かめた終了状態を使う。
            if stop.send(()).is_ok() {
                self.status.phase = Phase::Stopping;
            }
        }
    }
}

#[derive(Default)]
struct Book {
    permits: Vec<Permit>,
    jobs: Vec<Job>,
}

static BOOK: Mutex<Book> = Mutex::const_new(Book {
    permits: Vec::new(),
    jobs: Vec::new(),
});

impl Book {
    fn active_folders(&self) -> Vec<String> {
        self.jobs
            .iter()
            .filter(|job| job.active())
            .map(|job| job.folder.clone())
            .collect()
    }

    fn find(&mut self, id: &str) -> Option<&mut Job> {
        self.jobs.iter_mut().find(|job| job.status.job_id == id)
    }

    fn allow(&mut self, owner: &str, choice: Choice) {
        self.permits
            .retain(|p| p.owner != owner && p.created.elapsed() < APPROVAL_TTL);
        self.permits.push(Permit {
            owner: owner.to_string(),
            choice,
            created: Instant::now(),
        });
    }

    fn consume(&mut self, owner: &str, choice: &Choice) -> Result<(), String> {
        let index = self
            .permits
            .iter()
            .position(|p| p.owner == owner)
            .ok_or(APPROVAL)?;
        let permit = self.permits.swap_remove(index);
        if permit.created.elapsed() >= APPROVAL_TTL || &permit.choice != choice {
            return Err(APPROVAL.into());
        }
        Ok(())
    }

    fn available(&self, dir: &Path, id: &str) -> Result<(), String> {
        if self.jobs.iter().any(|job| {
            job.status.job_id == id || (job.active() && source::overlaps(dir, &job.folder))
        }) {
            return Err(BUSY.into());
        }
        Ok(())
    }

    fn prune(&mut self) {
        while self.jobs.len() > 64 {
            let Some(index) = self.jobs.iter().position(|job| !job.active()) else {
                break;
            };
            self.jobs.remove(index);
        }
    }
}

pub(super) fn active_folders() -> Result<Vec<String>, String> {
    Ok(BOOK.try_lock().map_err(|_| BUSY)?.active_folders())
}

pub(super) fn ensure_idle(dir: &Path) -> Result<(), String> {
    check_folders(dir, active_folders()?)
}

/// 一覧の読み取り同士の競合を、作業中のフォルダと取り違えない。
/// ブランチ変更中は WRITE で新規の起動を止めている。パスの照合前に一覧の錠を離す。
pub(super) async fn check_switch(dir: &Path) -> Result<(), String> {
    check_switch_in(&BOOK, dir).await
}

async fn check_switch_in(book: &Mutex<Book>, dir: &Path) -> Result<(), String> {
    let active = book.lock().await.active_folders();
    check_folders(dir, active)
}

fn check_folders(dir: &Path, active: Vec<String>) -> Result<(), String> {
    if !active.is_empty() {
        let dir = dir.canonicalize().map_err(|_| BUSY)?;
        if active.iter().any(|other| source::overlaps(&dir, other)) {
            return Err(BUSY.into());
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn project_actions(location: Location) -> Result<Review, String> {
    location.review().await
}

#[tauri::command]
pub(crate) async fn project_action_approve(
    window: tauri::WebviewWindow,
    choice: Choice,
    english: bool,
) -> Result<bool, String> {
    let (review, script) = choice.verify().await?;
    BOOK.lock()
        .await
        .available(Path::new(&review.folder), &choice.job_id)?;
    let (title, warning, ok, cancel) = if english {
        ("Run this command once?", "This command runs with your permissions. It can change files and send data externally. Check the entire command.", "Run once", "Cancel")
    } else {
        ("このコマンドを1回実行しますか？","あなたの権限でファイルの変更や外部への送信ができます。コマンド全体を確認してください。","1回実行","キャンセル")
    };
    let branch = review
        .branch
        .as_ref()
        .map(|s| format!("\nGit: {s}"))
        .unwrap_or_default();
    let message = format!(
        "{warning}\n\n{}\n{}{branch}\n\n{}  [{}]\n{}",
        review.shell, review.folder, script.name, script.id, script.command
    );
    let (send, receive) = oneshot::channel();
    window
        .dialog()
        .message(message)
        .parent(&window)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            ok.into(),
            cancel.into(),
        ))
        .show(move |approved| {
            let _ = send.send(approved);
        });
    if !receive.await.map_err(|_| APPROVAL)? {
        return Ok(false);
    }
    // 人の確認中は会話や Git の鍵を握らない。確認後に画面と実行側でそれぞれ照合する。
    choice.verify().await?;
    BOOK.lock().await.allow(window.label(), choice);
    Ok(true)
}

#[tauri::command]
pub(crate) async fn project_action_start(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::AgentState>,
    choice: Choice,
) -> Result<Status, String> {
    BOOK.lock().await.consume(window.label(), &choice)?;
    let _write = crate::branch_switch::WRITE.try_lock().map_err(|_| BUSY)?;
    let (review, script) = choice.verify().await?;
    // AI の送信と同じ順序で鍵を取り、送信と起動がすれ違わないようにする。
    let sessions = state.sessions.try_lock().map_err(|_| BUSY)?;
    let dir = Path::new(&review.folder);
    if crate::working_in(&sessions, dir) {
        return Err(BUSY.into());
    }
    let mut book = BOOK.try_lock().map_err(|_| BUSY)?;
    book.available(dir, &choice.job_id)?;
    let task = Task::launch(dir, &script.command).map_err(|_| "ACTION_LAUNCH")?;
    let (stop, receive) = oneshot::channel();
    let id = choice.job_id;
    let status = Status {
        job_id: id.clone(),
        script_id: script.id,
        revision: review.revision,
        phase: Phase::Running,
        exit_code: None,
        output: String::new(),
        truncated: false,
    };
    book.jobs.push(Job {
        folder: review.folder,
        status: status.clone(),
        stop: Some(stop),
    });
    book.prune();
    tauri::async_runtime::spawn(async move {
        let ended = task.finish(receive).await;
        let mut book = BOOK.lock().await;
        if let Some(job) = book.find(&id) {
            job.complete(ended);
        }
        book.prune();
    });
    Ok(status)
}

#[tauri::command]
pub(crate) async fn project_action_status(job_id: String) -> Option<Status> {
    BOOK.lock()
        .await
        .find(&job_id)
        .map(|job| job.status.clone())
}

#[tauri::command]
pub(crate) async fn project_action_stop(job_id: String) -> Option<Status> {
    let mut book = BOOK.lock().await;
    let job = book.find(&job_id)?;
    job.request_stop();
    Some(job.status.clone())
}

#[cfg(test)]
mod tests;
