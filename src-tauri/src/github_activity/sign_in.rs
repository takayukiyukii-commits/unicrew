//! GitHub へのサインイン。gh が出す1回限りの番号を画面へ渡し、本人がブラウザーで入れ終わるのを待つ。
//! 鍵は gh が OS の保管場所に入れる。UNICREW は受け取らず、番号のほかの出力も画面や記録に残さない。
use super::{gh, start};
use std::{process::Stdio, sync::{mpsc, Mutex, MutexGuard}, time::Duration};
use tauri::{AppHandle, Emitter};
use tokio::{io::{AsyncBufReadExt, AsyncRead, BufReader}, process::Command, sync::oneshot};

const FAILED: &str = "GITHUB_SIGNIN_FAILED";
const STOPPED: &str = "GITHUB_SIGNIN_STOPPED";
/// 番号が使えるのは15分。gh が終わらないときも、ここで打ち切る。
const WAIT: Duration = Duration::from_secs(16 * 60);
/// アプリを閉じるときに、gh が片づくのを待つ時間。
const LEAVE: Duration = Duration::from_millis(500);
/// 始まる前にやめた待ちを、いくつまで覚えておくか。
const STOPS: usize = 16;
static WAITING: Mutex<Waiting> = Mutex::new(Waiting { now: None, stopped: Vec::new() });

struct Waiting {
    now: Option<Attempt>,
    /// 始まる前にやめた待ちの名前。画面からの「始める」が「やめる」より後に届いても、始めない。
    stopped: Vec<String>,
}

struct Attempt {
    id: String,
    stop: oneshot::Sender<()>,
    /// 何も届かない。相手が消えたら、gh まで片づいている。
    gone: mpsc::Receiver<()>,
}

fn waiting() -> MutexGuard<'static, Waiting> {
    WAITING.lock().unwrap_or_else(|e| e.into_inner())
}

/// 前の待ちを終えて、次の待ちを置く。もうやめた待ちなら置かない。
fn begin(next: Attempt) -> bool {
    let mut waiting = waiting();
    if let Some(at) = waiting.stopped.iter().position(|id| *id == next.id) {
        waiting.stopped.remove(at);
        return false;
    }
    if let Some(before) = waiting.now.replace(next) {
        let _ = before.stop.send(());
    }
    true
}

/// この待ちだけをやめる。前の待ちをやめる頼みが遅れて届いても、いまの待ちは続ける。
fn stop(id: String) {
    let mut waiting = waiting();
    if let Some(now) = waiting.now.take_if(|now| now.id == id) {
        let _ = now.stop.send(());
        return;
    }
    if waiting.stopped.len() == STOPS {
        waiting.stopped.remove(0);
    }
    waiting.stopped.push(id);
}

/// アプリが終わるとき。待たずに終わると、gh だけが番号の切れるまで残る。
pub(crate) fn leave() {
    let now = waiting().now.take();
    if let Some(now) = now {
        let _ = now.stop.send(());
        let _ = now.gone.recv_timeout(LEAVE);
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

/// 道具を起こして番号を渡し、終わるか、やめるまで待つ。
async fn wait(id: String, command: impl FnOnce() -> Command + Send + 'static, found: impl FnMut(&str)) -> Result<(), &'static str> {
    let (stop, stopped) = oneshot::channel();
    // 先に置いた物ほど後に消える。道具を持つ work が消えてから、片づいた合図になる。
    let (_here, gone) = mpsc::channel();
    if !begin(Attempt { id, stop, gone }) {
        return Err(STOPPED);
    }
    let work = async {
        let mut child = start(command).await.map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => "GITHUB_MISSING",
            _ => FAILED,
        })?;
        read(child.stderr.take().ok_or(FAILED)?, found).await;
        if child.wait().await.is_ok_and(|status| status.success()) { Ok(()) } else { Err(FAILED) }
    };
    tokio::select! {
        done = tokio::time::timeout(WAIT, work) => done.unwrap_or(Err(FAILED)),
        // 閉じた・押し直した。道具は work と一緒に終わる。
        _ = stopped => Err(STOPPED),
    }
}

#[tauri::command]
pub(crate) async fn github_sign_in(app: AppHandle, id: String) -> Result<(), &'static str> {
    let command = || {
        let mut command = gh(&["auth", "login", "--hostname", "github.com", "--web"].map(str::to_owned));
        command.stderr(Stdio::piped());
        command
    };
    wait(id.clone(), command, |code| {
        let _ = app.emit("github_sign_in:code", serde_json::json!({ "id": id, "code": code }));
    })
    .await
}

#[tauri::command]
pub(crate) fn github_sign_in_stop(id: String) {
    stop(id);
}

#[cfg(test)]
mod tests {
    use super::{super::tool, *};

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

    /// 番号を待っている gh の代わりに、長く動き続ける道具。
    fn slow(output: std::io::PipeWriter) -> Command {
        let mut slow = if cfg!(windows) {
            tool("ping", &["-n", "60", "127.0.0.1"])
        } else {
            tool("sh", &["-c", "echo; exec sleep 60"])
        };
        slow.stdout(output).stderr(Stdio::piped());
        slow
    }

    // 待ちの置き場はアプリに1つなので、これを使う確かめは1本にまとめる。
    #[test]
    fn a_wait_ends_when_it_is_replaced_stopped_or_left_and_nothing_stays() {
        let attempt = |id: &str| {
            let (stop, stopped) = oneshot::channel::<()>();
            let (here, gone) = mpsc::channel();
            (Attempt { id: id.into(), stop, gone }, stopped, here)
        };
        let (first, ended, _first) = attempt("first");
        assert!(begin(first));
        let (second, mut still, _second) = attempt("second");
        assert!(begin(second));
        assert!(ended.blocking_recv().is_ok());
        // 押し直した後に、前の分をやめる頼みが届いた。
        stop("first".into());
        assert!(still.try_recv().is_err_and(|e| e == oneshot::error::TryRecvError::Empty));
        stop("second".into());
        assert!(still.blocking_recv().is_ok());
        // 始める頼みより先に、やめる頼みが届いた。次に押した分は始める。
        stop("early".into());
        assert!(!begin(attempt("early").0));
        assert!(waiting().now.is_none());
        // 番号が出ないうちに、2回押して2回やめた。遅れて届いたどちらも始めず、その後に押した分も止めない。
        stop("early".into());
        stop("again".into());
        let (later, mut still, _later) = attempt("later");
        assert!(begin(later));
        assert!(!begin(attempt("early").0) && !begin(attempt("again").0));
        assert!(still.try_recv().is_err_and(|e| e == oneshot::error::TryRecvError::Empty));
        stop("later".into());
        assert!(waiting().now.is_none());
        // 始まらなかった分が、溜まり続けない。
        (0..STOPS * 3).for_each(|n| stop(n.to_string()));
        assert_eq!(waiting().stopped.len(), STOPS);
        assert!(!begin(attempt(&(STOPS * 3 - 1).to_string()).0));

        // 動いている道具も、やめたら残らない。
        let run = |id: &'static str| {
            let (mut output, writer) = std::io::pipe().unwrap();
            let work = std::thread::spawn(move || {
                tokio::runtime::Runtime::new().unwrap().block_on(wait(id.into(), move || slow(writer), |_| {}))
            });
            // 何か書いたら、動き始めている。
            assert_eq!(std::io::Read::read(&mut output, &mut [0]).unwrap(), 1);
            (work, output)
        };
        let ended = |mut output: std::io::PipeReader| {
            // 書く側が終わったときだけ、最後まで読める。読むのに失敗しただけなら、終わったことにしない。
            let (done, end) = mpsc::channel();
            std::thread::spawn(move || {
                let _ = done.send(std::io::copy(&mut output, &mut std::io::sink()).is_ok());
            });
            end.recv_timeout(LEAVE * 4) == Ok(true)
        };
        let (work, output) = run("one");
        stop("one".into());
        assert_eq!(work.join().unwrap(), Err(STOPPED));
        assert!(ended(output));
        let (work, output) = run("two");
        leave();
        assert!(ended(output));
        assert_eq!(work.join().unwrap(), Err(STOPPED));

        // 片づいたら、決めた時間いっぱいまでは待たない。
        let (third, stopped, here) = attempt("third");
        assert!(begin(third));
        let work = std::thread::spawn(move || {
            let _ = stopped.blocking_recv();
            std::thread::sleep(Duration::from_millis(30));
            drop(here);
        });
        let clock = std::time::Instant::now();
        leave();
        let waited = clock.elapsed();
        assert!(waited >= Duration::from_millis(30) && waited < LEAVE, "{waited:?}");
        work.join().unwrap();
        // 片づかなくても、アプリの終わりを止めない。待ちが無ければすぐ戻る。
        let (stuck, _stopped, _here) = attempt("stuck");
        assert!(begin(stuck));
        let clock = std::time::Instant::now();
        leave();
        leave();
        assert!(clock.elapsed() < LEAVE * 2);
    }

    #[tokio::test]
    async fn a_missing_tool_is_told_apart() {
        let gone = start(|| Command::new("unicrew-no-such-tool")).await.unwrap_err();
        assert_eq!(gone.kind(), std::io::ErrorKind::NotFound);
    }
}
