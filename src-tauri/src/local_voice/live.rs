//! 話している間の文字。Whisper を1回だけ起動し、届いた音を順に渡して、途中の文字を返す。
//! 止めた後は、同じ裏方が全体を変換し直す（条件は recognize.rs の CLI と同じ）。外へは送らない。
use super::{
    models::{executable, Model},
    recognize::{clean, local_only, pcm16, shut, MAX_BYTES},
    Job, Language, Result, ACTIVE,
};
use crate::process_group::ProcessGroup;
use serde::{Deserialize, Serialize};
use std::{
    future::Future,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines, Take},
    process::{ChildStdin, ChildStdout, Command},
    sync::{mpsc, oneshot},
    time::{timeout, timeout_at, Instant},
};

const WORKER: &str = include_str!("live_worker.py");
/// 裏方が返す文字の合計の上限（1件の上限は clean が見る）
const MAX_REPLIES: u64 = 4_000_000;

#[derive(Clone, Copy)]
struct Limits {
    ready: Duration,
    talk: Duration,
    last: Duration,
}
const LIMITS: Limits = Limits {
    ready: Duration::from_secs(45),
    talk: Duration::from_secs(60),
    last: Duration::from_secs(180),
};

pub(super) enum Msg {
    Push(Vec<u8>, oneshot::Sender<LivePart>),
    Finish(Vec<u8>),
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct LivePart {
    text: String,
    state: &'static str,
}

/// 話し始めから、止めた後の全体の文字を返すまで終わらない。
#[tauri::command]
pub(crate) async fn voice_live(
    window: tauri::WebviewWindow,
    id: String,
    model: Model,
    language: Language,
) -> Result<String> {
    super::run(window.label(), &id, |stop| async move {
        let (tx, rx) = mpsc::channel(4);
        if let Some(job) = ACTIVE.lock().await.as_mut() {
            job.live = Some(tx);
        }
        let python = executable("whisper")
            .and_then(|p| interpreter(&p))
            .ok_or("tools")?;
        let start = |model: &Path, dir: &Path| command(&python, model, dir, language);
        serve(model.verified(), start, rx, stop, LIMITS).await
    })
    .await
}

#[tauri::command]
pub(crate) async fn voice_live_push(
    window: tauri::WebviewWindow,
    id: String,
    pcm: String,
) -> Result<LivePart> {
    let to = sender(window.label(), &id).await?;
    let (reply, got) = oneshot::channel();
    to.send(Msg::Push(pcm16(&pcm)?, reply))
        .await
        .map_err(|_| "recognize")?;
    got.await.map_err(|_| "recognize")
}

#[tauri::command]
pub(crate) async fn voice_live_finish(
    window: tauri::WebviewWindow,
    id: String,
    pcm: String,
) -> Result<()> {
    let to = sender(window.label(), &id).await?;
    to.send(Msg::Finish(pcm16(&pcm)?))
        .await
        .map_err(|_| "recognize")
}

async fn sender(owner: &str, id: &str) -> Result<mpsc::Sender<Msg>> {
    let active = ACTIVE.lock().await;
    active
        .as_ref()
        .and_then(|job| job.live(owner, id))
        .ok_or("changed")
}

impl Job {
    /// 始めた窓の、その録音だけが音を渡せる
    fn live(&self, owner: &str, id: &str) -> Option<mpsc::Sender<Msg>> {
        (self.owner == owner && self.id == id)
            .then(|| self.live.clone())
            .flatten()
    }
}

/// whisper が使っている python。起動ファイルに書かれた場所だけを見る
/// （PATH の python は、whisper の入っていない別の物かもしれないため探さない）。
fn interpreter(whisper: &Path) -> Option<PathBuf> {
    let mut file = std::fs::File::open(whisper).ok()?;
    if cfg!(windows) {
        // pip の .exe は、末尾が「#!python の場所」＋改行＋zip になっている
        let len = file.metadata().ok()?.len();
        file.seek(SeekFrom::Start(len.saturating_sub(64 * 1024)))
            .ok()?;
    }
    let mut bytes = Vec::new();
    file.take(64 * 1024).read_to_end(&mut bytes).ok()?;
    let line = if cfg!(windows) {
        let zip = bytes.windows(5).position(|w| w == b"\nPK\x03\x04")?;
        let start = bytes[..zip].windows(2).rposition(|w| w == b"#!")?;
        &bytes[start + 2..zip]
    } else {
        bytes.strip_prefix(b"#!")?.split(|&b| b == b'\n').next()?
    };
    let path = PathBuf::from(std::str::from_utf8(line).ok()?.trim().trim_matches('"'));
    let name = path.file_name()?.to_str()?.to_ascii_lowercase();
    (path.is_absolute() && name.starts_with("python") && path.is_file()).then_some(path)
}

fn command(python: &Path, model: &Path, dir: &Path, language: Language) -> Command {
    let mut cmd = Command::new(python);
    local_only(&mut cmd);
    // -c は今いる場所から部品を読むので、空のフォルダで動かす。-E は利用者の PYTHON～ の設定を読まない
    cmd.current_dir(dir)
        .args(["-E", "-X", "utf8", "-c", WORKER])
        .arg(model)
        .arg(match language {
            Language::Ja => "ja",
            Language::En => "en",
            Language::Auto => "auto",
            Language::Translate => "translate",
        })
        .stdout(std::process::Stdio::piped());
    cmd
}

/// 裏方の返事。1行に1つ
#[derive(Deserialize)]
struct Reply {
    #[serde(default)]
    ready: bool,
    #[serde(default)]
    text: String,
}

/// 起動した裏方とのやり取り。1つ渡したら1行返るまで、次を渡さない。
struct Worker {
    stdin: ChildStdin,
    lines: Lines<BufReader<Take<ChildStdout>>>,
}

impl Worker {
    async fn reply(&mut self) -> Result<Reply> {
        let line = self
            .lines
            .next_line()
            .await
            .ok()
            .flatten()
            .ok_or("recognize")?;
        serde_json::from_str(&line).map_err(|_| "recognize")
    }

    async fn ask(&mut self, kind: u8, pcm: &[u8]) -> Result<String> {
        let mut frame = Vec::with_capacity(5 + pcm.len());
        frame.push(kind);
        frame.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
        frame.extend_from_slice(pcm);
        self.stdin
            .write_all(&frame)
            .await
            .map_err(|_| "recognize")?;
        self.stdin.flush().await.map_err(|_| "recognize")?;
        clean(&self.reply().await?.text)
    }
}

/// 裏方へ渡す前の音。準備の間に届いた分はためておく。
struct Inbox {
    rx: mpsc::Receiver<Msg>,
    held: Vec<u8>,
    total: usize,
    last: Option<Vec<u8>>,
}

impl Inbox {
    fn hold(&mut self, pcm: &[u8]) -> bool {
        self.total += pcm.len();
        if self.total > MAX_BYTES {
            return false;
        }
        self.held.extend_from_slice(pcm);
        true
    }

    /// 準備が終わるのを待つ。その間に届いた音には、すぐに返事をする。
    async fn during<T>(&mut self, work: impl Future<Output = Result<T>>) -> Result<T> {
        tokio::pin!(work);
        while self.last.is_none() {
            let msg = tokio::select! {
                biased;
                done = &mut work => return done,
                msg = self.rx.recv() => msg,
            };
            match msg {
                Some(Msg::Push(pcm, reply)) => {
                    if self.hold(&pcm) {
                        let _ = reply.send(LivePart {
                            text: String::new(),
                            state: "loading",
                        });
                    }
                }
                Some(Msg::Finish(pcm)) => self.last = Some(pcm),
                None => break,
            }
        }
        work.await
    }

    async fn talk(mut self, mut worker: Worker, last: Duration) -> Result<String> {
        loop {
            let msg = match self.last.take() {
                Some(pcm) => Msg::Finish(pcm),
                None => self.rx.recv().await.ok_or("recognize")?,
            };
            match msg {
                Msg::Push(pcm, reply) => {
                    if self.hold(&pcm) {
                        let text = worker.ask(b'a', &std::mem::take(&mut self.held)).await?;
                        let _ = reply.send(LivePart { text, state: "on" });
                    }
                }
                Msg::Finish(pcm) => {
                    let text = timeout(last, worker.ask(b'f', &pcm))
                        .await
                        .map_err(|_| "timeout")??;
                    return if text.is_empty() {
                        Err("silent")
                    } else {
                        Ok(text)
                    };
                }
            }
        }
    }
}

async fn serve(
    verified: impl Future<Output = Result<PathBuf>>,
    start: impl FnOnce(&Path, &Path) -> Command,
    rx: mpsc::Receiver<Msg>,
    mut stop: oneshot::Receiver<()>,
    limits: Limits,
) -> Result<String> {
    let mut inbox = Inbox {
        rx,
        held: Vec::new(),
        total: 0,
        last: None,
    };
    let ready = Instant::now() + limits.ready;
    let model = tokio::select! {
        biased;
        _ = &mut stop => return Err("canceled"),
        path = timeout_at(ready, inbox.during(verified)) => path.map_err(|_| "timeout")??,
    };
    let dir = tempfile::tempdir().map_err(|_| "storage")?;
    let (mut child, group) =
        ProcessGroup::task(&mut start(&model, dir.path())).map_err(|_| "tools")?;
    let pipes = child.stdin.take().zip(child.stdout.take());
    let talk = async {
        let (stdin, stdout) = pipes.ok_or("recognize")?;
        let mut worker = Worker {
            stdin,
            lines: BufReader::new(stdout.take(MAX_REPLIES)).lines(),
        };
        let hello = timeout_at(ready, inbox.during(worker.reply()))
            .await
            .map_err(|_| "timeout")??;
        if !hello.ready {
            return Err("recognize");
        }
        inbox.talk(worker, limits.last).await
    };
    let result = tokio::select! {
        biased;
        _ = stop => Err("canceled"),
        result = timeout(limits.ready + limits.talk + limits.last, talk) => result.unwrap_or(Err("timeout")),
    };
    shut(&mut child, &group).await?;
    dir.close().map_err(|_| "storage")?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Stdio;

    const ID: &str = "job-1234567890";

    #[test]
    fn only_the_window_and_recording_that_started_it_can_send_sound() {
        let (tx, _rx) = mpsc::channel(1);
        let mut active = None;
        let _stop = Job::start(&mut active, "main", ID).unwrap();
        let mut job = active.unwrap();
        assert!(job.live("main", ID).is_none()); // ふつうの文字起こしには渡せない
        job.live = Some(tx);
        assert!(job.live("main", ID).is_some());
        assert!(job.live("other", ID).is_none());
        assert!(job.live("main", "job-1234567891").is_none());
    }

    /// 起動ファイルの中身（Windows は .exe の末尾、ほかは1行目）から python の場所を読む
    #[test]
    fn interpreter_is_read_from_the_launcher_and_nothing_else() {
        let temp = tempfile::tempdir().unwrap();
        let make = |name: &str| {
            let path = temp.path().join(name);
            std::fs::write(&path, "").unwrap();
            path
        };
        let python = make(if cfg!(windows) {
            "Python.exe"
        } else {
            "python3.12"
        });
        let other = make("ruby");
        let launcher = temp.path().join("whisper");
        let read = |line: &str| {
            let text = if cfg!(windows) {
                format!(
                    "MZ #! binary\n{}{line}\nPK\x03\x04 zip #!/nothing\n",
                    " ".repeat(70_000)
                )
            } else {
                format!("{line}\nimport sys\n#!/nothing\n")
            };
            std::fs::write(&launcher, text).unwrap();
            interpreter(&launcher)
        };
        let full = python.to_str().unwrap();
        assert_eq!(read(&format!("#!{full}")), Some(python.clone()));
        assert_eq!(read(&format!("#!\"{full}\"\r")), Some(python.clone()));
        assert_eq!(read(full), None);
        assert_eq!(read("#!python"), None);
        assert_eq!(read("#!Cargo.toml"), None);
        assert_eq!(read(&format!("#!{full}-missing")), None);
        assert_eq!(read(&format!("#!{}", other.display())), None);
        std::fs::write(&launcher, "MZ").unwrap();
        assert_eq!(interpreter(&launcher), None);
        assert_eq!(interpreter(&temp.path().join("none")), None);
    }

    /// 相対の場所でも実在してしまう名前で、絶対の場所だけを通すことを確かめる
    #[test]
    fn interpreter_refuses_a_relative_path_that_exists() {
        let here = tempfile::Builder::new()
            .prefix("python")
            .tempfile_in(".")
            .unwrap();
        let name = here.path().file_name().unwrap().to_str().unwrap();
        assert!(Path::new(name).is_file());
        let temp = tempfile::tempdir().unwrap();
        let launcher = temp.path().join("whisper");
        std::fs::write(&launcher, format!("#!{name}\nPK\x03\x04")).unwrap();
        assert_eq!(interpreter(&launcher), None);
    }

    #[test]
    fn the_last_pass_uses_the_same_settings_as_the_whisper_command() {
        let same = "final = dict(draft, beam_size=5, best_of=5)";
        assert!(WORKER.lines().any(|l| l == same));
        assert!(WORKER.contains("model.transcribe(pcm, **final)"));
        let cmd = command(
            Path::new("python"),
            Path::new("m.pt"),
            Path::new("."),
            Language::Auto,
        );
        let args: Vec<_> = cmd.as_std().get_args().collect();
        assert_eq!(args[..4], ["-E", "-X", "utf8", "-c"]);
        assert_eq!(args[5..], ["m.pt", "auto"]);
        assert!(cmd
            .as_std()
            .get_envs()
            .any(|(k, v)| k == "OPENAI_API_KEY" && v.is_none()));
    }

    /// 偽の裏方。準備ができたと返した後、孫の処理が beat に書き続ける
    fn fake(dir: &Path, ready: bool) -> Command {
        let hello = if ready { "{\"ready\":true}" } else { "" };
        let (shell, name, text) = if cfg!(windows) {
            let text = format!("@echo off\r\nif \"%1\"==\"loop\" goto loop\r\nstart /b cmd /c \"%~f0\" loop <nul >nul 2>nul\r\necho.{hello}\r\nping -n 60 127.0.0.1 >nul\r\nexit\r\n:loop\r\necho x>>\"%~dp0beat\"\r\nping -n 2 -w 200 127.0.0.1 >nul\r\ngoto loop\r\n");
            ("cmd", "fake.cmd", text)
        } else {
            ("sh", "fake.sh", format!("(while :; do echo x >> \"$(dirname \"$0\")/beat\"; sleep 0.2; done) >/dev/null 2>&1 &\necho '{hello}'\nsleep 60\n"))
        };
        let path = dir.join(name);
        std::fs::write(&path, text).unwrap();
        let mut cmd = Command::new(shell);
        if cfg!(windows) {
            cmd.arg("/c");
        }
        cmd.arg(path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        cmd
    }

    async fn run_fake(ready: bool, limits: Limits, cancel: bool) -> (Result<String>, bool) {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().to_owned();
        let beat = dir.join("beat");
        let (tx, rx) = mpsc::channel(4);
        let (stop, stopped) = oneshot::channel();
        let watch = {
            let beat = beat.clone();
            async move {
                // 孫が動き始めてから止める（止まった証拠にするため）
                // （ファイルは中身より先にできる。空のうちに止めると、動いた証拠が残らない）
                let wrote = || std::fs::metadata(&beat).is_ok_and(|m| m.len() > 0);
                for _ in 0..100 {
                    if wrote() {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                assert!(wrote());
                if cancel {
                    stop.send(()).unwrap();
                    return;
                }
                tx.send(Msg::Finish(vec![1; 10_000])).await.unwrap();
                std::future::pending::<()>().await
            }
        };
        let work = serve(
            async { Ok("model".into()) },
            |_, _| fake(&dir, ready),
            rx,
            stopped,
            limits,
        );
        let guard = tokio::spawn(watch);
        let result = work.await;
        guard.abort();
        let size = || std::fs::metadata(&beat).map(|m| m.len()).unwrap_or(0);
        let before = size();
        tokio::time::sleep(Duration::from_millis(2500)).await;
        (result, before > 0 && size() == before)
    }

    #[tokio::test]
    async fn nothing_keeps_running_after_cancel_or_timeout() {
        let secs = Duration::from_secs;
        let long = Limits {
            ready: secs(30),
            talk: secs(30),
            last: secs(30),
        };
        assert_eq!(run_fake(true, long, true).await, (Err("canceled"), true));
        let last = Limits {
            last: secs(2),
            ..long
        };
        assert_eq!(run_fake(true, last, false).await, (Err("timeout"), true));
        // 「準備ができた」と言わない物は使わない
        assert_eq!(run_fake(false, long, false).await.0, Err("recognize"));
    }

    #[tokio::test]
    async fn sound_is_kept_while_loading_and_capped_at_sixty_seconds() {
        let (tx, rx) = mpsc::channel(4);
        let mut inbox = Inbox {
            rx,
            held: Vec::new(),
            total: 0,
            last: None,
        };
        let (done, wait) = oneshot::channel::<()>();
        let send = async {
            let push = async |n: usize| {
                let (reply, got) = oneshot::channel();
                assert!(tx.send(Msg::Push(vec![7; n], reply)).await.is_ok());
                got.await
            };
            let loading = LivePart {
                text: String::new(),
                state: "loading",
            };
            assert_eq!(push(1_000).await.unwrap(), loading);
            assert_eq!(push(MAX_BYTES - 1_000).await.unwrap(), loading);
            assert!(push(2).await.is_err());
            done.send(()).unwrap();
        };
        let (result, ()) = tokio::join!(inbox.during(async { wait.await.map_err(|_| "x") }), send);
        assert!(result.is_ok());
        assert_eq!(inbox.held.len(), MAX_BYTES);
    }

    /// 手で動かす：同じ音で、途中の表示を使った結果が、今までの変換と同じになること
    #[tokio::test]
    #[ignore = "手元のWhisper、FFmpeg、モデル、16kHzの見本（sample*.wav）が必要"]
    async fn the_final_text_matches_the_whisper_command() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let base = PathBuf::from(std::env::var_os("UNICREW_VOICE_TEST_SAMPLES").unwrap());
        let python = interpreter(&executable("whisper").unwrap()).unwrap();
        let pcm =
            |i: u32| std::fs::read(base.join(format!("sample{i}.wav"))).unwrap()[44..].to_vec();
        let mut sounds: Vec<_> = (0..6).map(pcm).collect();
        sounds.push(sounds.concat());
        for model in [Model::Tiny, Model::Base] {
            for (i, sound) in sounds.iter().enumerate() {
                let (tx, rx) = mpsc::channel(4);
                let (_stop, stopped) = oneshot::channel();
                let speak = async {
                    for part in sound.chunks(5 * 32_000) {
                        let (reply, got) = oneshot::channel();
                        tx.send(Msg::Push(part.to_vec(), reply)).await.ok().unwrap();
                        println!("LIVE {model:?} {i} {:?}", got.await.unwrap());
                    }
                    tx.send(Msg::Finish(sound.clone())).await.ok().unwrap();
                };
                let start = |m: &Path, d: &Path| command(&python, m, d, Language::Ja);
                let (live, ()) =
                    tokio::join!(serve(model.verified(), start, rx, stopped, LIMITS), speak);
                let (_stop, stopped) = oneshot::channel();
                let cli = super::super::recognize::transcribe(
                    model,
                    Language::Ja,
                    STANDARD.encode(sound),
                    stopped,
                )
                .await;
                println!("LAST {model:?} {i} {:?} {live:?}", live == cli);
                assert_eq!(live, cli);
            }
        }
    }
}
