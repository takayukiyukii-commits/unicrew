//! GitHub へのサインイン。gh が出す1回限りの番号を画面へ渡し、本人がブラウザーで入れ終わるのを待つ。
//! 鍵は gh が OS の保管場所に入れる。UNICREW は受け取らず、番号のほかの出力も画面や記録に残さない。
use super::{gh, start};
use std::{process::Stdio, sync::{mpsc, Mutex}, time::Duration};
use tauri::{AppHandle, Emitter};
use tokio::{io::{AsyncBufReadExt, AsyncRead, BufReader}, sync::oneshot};

const FAILED: &str = "GITHUB_SIGNIN_FAILED";
/// 番号が使えるのは15分。gh が終わらないときも、ここで打ち切る。
const WAIT: Duration = Duration::from_secs(16 * 60);
/// アプリを閉じるときに、gh が片づくのを待つ時間。
const LEAVE: Duration = Duration::from_millis(500);
static WAITING: Mutex<Option<Attempt>> = Mutex::new(None);

struct Attempt {
    stop: oneshot::Sender<()>,
    /// 何も届かない。相手が消えたら、gh まで片づいている。
    gone: mpsc::Receiver<()>,
}

/// 前の待ちがあれば終え、次の待ちに入れ替える。片づいたかを見届けたい呼び手には、前の分の合図を返す。
fn replace(next: Option<Attempt>) -> Option<mpsc::Receiver<()>> {
    let before = std::mem::replace(&mut *WAITING.lock().unwrap_or_else(|e| e.into_inner()), next)?;
    let _ = before.stop.send(());
    Some(before.gone)
}

/// アプリが終わるとき。待たずに終わると、gh だけが番号の切れるまで残る。
pub(crate) fn leave() {
    if let Some(gone) = replace(None) {
        let _ = gone.recv_timeout(LEAVE);
    }
}

fn code(line: &str) -> Option<&str> {
    // gh 2.108 からは「One-time code (1A2B-C3D4) copied to clipboard」と、かっこに入れて出す。
    line.split_whitespace().map(|word| word.trim_matches(|c: char| !c.is_ascii_alphanumeric())).find(|word| {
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
    // 先に置いた物ほど後に消える。gh を持つ work が消えてから、片づいた合図になる。
    let (_here, gone) = mpsc::channel();
    replace(Some(Attempt { stop, gone }));
    let work = async {
        let command = || {
            let mut command = gh(&["auth", "login", "--hostname", "github.com", "--web"].map(str::to_owned));
            command.stderr(Stdio::piped());
            command
        };
        let mut child = start(command).await.map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => "GITHUB_MISSING",
            _ => FAILED,
        })?;
        read(child.stderr.take().ok_or(FAILED)?, |code| {
            let _ = app.emit("github_sign_in:code", serde_json::json!({ "id": id, "code": code }));
        })
        .await;
        if child.wait().await.is_ok_and(|status| status.success()) { Ok(()) } else { Err(FAILED) }
    };
    tokio::select! {
        done = tokio::time::timeout(WAIT, work) => done.unwrap_or(Err(FAILED)).map_err(str::to_owned),
        // 閉じた・押し直した。gh は work と一緒に終わる。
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
            token gho_EXAMPLE0000\nabcd-1234 12345-678 1A2B-C3D45\n\
            ! One-time code (5E6F-G7H8) copied to clipboard\n";
        let mut found = Vec::new();
        read(output.as_bytes(), |code| found.push(code.to_owned())).await;
        assert_eq!(found, ["1A2B-C3D4", "5E6F-G7H8"]);
    }

    // 待ちの置き場はアプリに1つなので、これを使う確かめは1本にまとめる。
    #[test]
    fn a_new_attempt_closing_and_leaving_end_the_previous_wait() {
        let attempt = || {
            let (stop, stopped) = oneshot::channel::<()>();
            let (here, gone) = mpsc::channel();
            (Attempt { stop, gone }, stopped, here)
        };
        let (first, ended, _first) = attempt();
        replace(Some(first));
        let (second, still, _second) = attempt();
        replace(Some(second));
        assert!(ended.blocking_recv().is_ok());
        replace(None);
        assert!(still.blocking_recv().is_ok());
        // 片づいたら、決めた時間いっぱいまでは待たない。
        let (third, stopped, here) = attempt();
        replace(Some(third));
        let work = std::thread::spawn(move || {
            let _ = stopped.blocking_recv();
            std::thread::sleep(Duration::from_millis(30));
            drop(here);
        });
        let begin = std::time::Instant::now();
        leave();
        let waited = begin.elapsed();
        assert!(waited >= Duration::from_millis(30) && waited < LEAVE, "{waited:?}");
        work.join().unwrap();
        // 片づかなくても、アプリの終わりを止めない。待ちが無ければすぐ戻る。
        let (stuck, _stopped, _here) = attempt();
        replace(Some(stuck));
        let begin = std::time::Instant::now();
        leave();
        leave();
        assert!(begin.elapsed() < LEAVE * 2);
    }

    #[tokio::test]
    async fn a_missing_tool_is_told_apart_and_a_stopped_one_does_not_stay() {
        let gone = start(|| tokio::process::Command::new("unicrew-no-such-tool")).await.unwrap_err();
        assert_eq!(gone.kind(), std::io::ErrorKind::NotFound);
        // gh の代わりに、番号を出してから長く待つ道具で、やめたときに残らないことを見る。
        let command = || {
            #[cfg(windows)]
            let mut slow = {
                let mut slow = tokio::process::Command::new("ping");
                slow.args(["-n", "60", "127.0.0.1"]);
                slow
            };
            #[cfg(not(windows))]
            let mut slow = {
                let mut slow = tokio::process::Command::new("sleep");
                slow.arg("60");
                slow
            };
            slow.stdout(Stdio::piped()).kill_on_drop(true);
            slow
        };
        let mut child = start(command).await.unwrap();
        let mut output = child.stdout.take().unwrap();
        drop(child);
        // 相手が終わったときだけ、出力が閉じる。
        let end = tokio::time::timeout(LEAVE * 4, tokio::io::copy(&mut output, &mut tokio::io::sink())).await;
        assert!(end.is_ok());
    }
}
