//! GitHub へのサインイン。gh が出す1回限りの番号を画面へ渡し、本人がブラウザーで入れ終わるのを待つ。
//! 鍵は gh が OS の保管場所に入れる。UNICREW は受け取らず、番号のほかの出力も画面や記録に残さない。
use super::gh;
use std::{process::Stdio, sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter};
use tokio::{io::{AsyncBufReadExt, AsyncRead, BufReader}, sync::oneshot};

const FAILED: &str = "GITHUB_SIGNIN_FAILED";
/// 番号が使えるのは15分。gh が終わらないときも、ここで打ち切る。
const WAIT: Duration = Duration::from_secs(16 * 60);
static WAITING: Mutex<Option<oneshot::Sender<()>>> = Mutex::new(None);

/// 前の待ちがあれば終える。次の待ちを渡せば入れ替える。
fn replace(next: Option<oneshot::Sender<()>>) {
    let mut waiting = WAITING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(before) = std::mem::replace(&mut *waiting, next) {
        let _ = before.send(());
    }
}

fn code(line: &str) -> Option<&str> {
    line.split_whitespace().find(|word| {
        word.len() == 9
            && word.bytes().enumerate().all(|(i, b)| if i == 4 { b == b'-' } else { b.is_ascii_uppercase() || b.is_ascii_digit() })
    })
}

/// 途中で読むのをやめると gh が書けなくなるので、最後まで読む。
async fn read(output: impl AsyncRead + Unpin, mut found: impl FnMut(&str)) {
    let mut lines = BufReader::new(output).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if let Some(code) = code(&line) {
            found(code);
        }
    }
}

#[tauri::command]
pub(crate) async fn github_sign_in(app: AppHandle, id: String) -> Result<(), String> {
    let (stop, stopped) = oneshot::channel();
    replace(Some(stop));
    let args = ["auth", "login", "--hostname", "github.com", "--web"].map(str::to_owned);
    let mut child = gh(&args).stderr(Stdio::piped()).spawn().map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => "GITHUB_MISSING",
        _ => FAILED,
    })?;
    let output = child.stderr.take().ok_or(FAILED)?;
    let work = async {
        read(output, |code| {
            let _ = app.emit("github_sign_in:code", serde_json::json!({ "id": id, "code": code }));
        })
        .await;
        child.wait().await.map(|status| status.success()).unwrap_or(false)
    };
    tokio::select! {
        done = tokio::time::timeout(WAIT, work) => match done {
            Ok(true) => Ok(()),
            _ => Err(FAILED.into()),
        },
        // 閉じた・押し直した。gh は child と一緒に終わる。
        _ = stopped => Err("GITHUB_SIGNIN_STOPPED".into()),
    }
}

#[tauri::command]
pub(crate) fn github_sign_in_stop() {
    replace(None);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_the_one_time_code_reaches_the_screen() {
        let output = "\n! First copy your one-time code: 1A2B-C3D4\n\
            Open this URL to continue in your web browser: https://github.com/login/device\n\
            token gho_EXAMPLE0000\nabcd-1234 12345-678 1A2B-C3D45\n";
        let mut found = Vec::new();
        read(output.as_bytes(), |code| found.push(code.to_owned())).await;
        assert_eq!(found, ["1A2B-C3D4"]);
    }

    #[tokio::test]
    async fn a_new_attempt_or_closing_ends_the_previous_wait() {
        let (first, ended) = oneshot::channel();
        replace(Some(first));
        let (second, still) = oneshot::channel();
        replace(Some(second));
        assert!(ended.await.is_ok());
        replace(None);
        assert!(still.await.is_ok());
    }
}
