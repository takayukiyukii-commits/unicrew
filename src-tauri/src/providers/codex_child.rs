//! Codex は依頼ごとに起動し、道具を使わない対話の直後だけ次の依頼を待てる。同じ会話で起動したものだけを停止対象にする。
use std::{io, time::Duration};
use tokio::{process::Child, sync::oneshot, task::JoinHandle};

#[async_trait::async_trait]
trait Process: Send + 'static {
    async fn wait(&mut self) -> io::Result<()>;
    async fn stop(&mut self) -> io::Result<()>;
}

#[cfg(windows)]
pub(super) mod windows;

pub(super) struct Request {
    pub(super) child: Child,
    // CLI が非同期で読み終わるまで、この依頼だけの一時画像を保持する。
    pub(super) images: Vec<tempfile::NamedTempFile>,
    pub(super) completed: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub(super) wsl: Option<crate::wsl::Turn>,
    group: std::sync::Arc<super::Group>,
}

impl Request {
    pub(super) fn launch(cmd: &mut tokio::process::Command, wsl: Option<crate::wsl::Turn>) -> io::Result<Self> {
        let super::Running { child, group, completed } = super::AIS.start(cmd, super::Group::launch, wsl.clone())?;
        Ok(Self { child, images: Vec::new(), completed, wsl, group })
    }
}

#[async_trait::async_trait]
impl Process for Request {
    async fn wait(&mut self) -> io::Result<()> {
        self.child.wait().await?;
        while !self.completed.load(std::sync::atomic::Ordering::Acquire)
            && self.group.left()? != 0
        {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Ok(())
    }

    async fn stop(&mut self) -> io::Result<()> {
        // 正常に結果を受け取った依頼が立ち上げた開発サーバー等は後から止めない。
        // 起動用の処理自体が終了しない場合は、呼び出し側の時間制限で未確認を返す。
        if self.completed.load(std::sync::atomic::Ordering::Acquire) {
            return self.wait().await;
        }
        // Running::stop と同じ。Children::stop の3秒の中で、残った物を終えるところまで済む。
        #[cfg(unix)]
        if self.group.ask_to_end().is_ok() && matches!(tokio::time::timeout(super::END_WAIT, self.wait()).await, Ok(Ok(()))) {
            return Ok(());
        }
        if let Err(error) = self.group.stop_ai() {
            // macOS は、終わって片付けを待つだけの物しか残っていないときにも断る。
            if self.child.try_wait()?.is_none() {
                return Err(error);
            }
        }
        if let Some(turn) = &self.wsl {
            turn.end().await?;
        }
        self.wait().await
    }
}

struct Task {
    cancel: Option<oneshot::Sender<()>>,
    result: JoinHandle<io::Result<()>>,
}

#[derive(Default)]
pub(super) struct Children {
    tasks: Vec<Task>,
    unconfirmed: bool,
}

impl Children {
    pub(super) async fn track(&mut self, child: Request) {
        self.watch(child).await;
    }

    async fn watch(&mut self, mut child: impl Process) {
        for i in (0..self.tasks.len()).rev() {
            if self.tasks[i].result.is_finished() {
                let finished = self.tasks.swap_remove(i);
                self.unconfirmed |= !matches!(finished.result.await, Ok(Ok(())));
            }
        }
        let (cancel, requested) = oneshot::channel();
        let result = tokio::spawn(async move {
            let outcome = tokio::select! {
                biased;
                ended = child.wait() => ended,
                request = requested => {
                    if request.is_ok() { child.stop().await } else { child.wait().await }
                }
            };
            if outcome.is_err() {
                eprintln!("[unicrew/codex] この会話で起動した処理の終了を確認できませんでした");
            }
            outcome
        });
        self.tasks.push(Task { cancel: Some(cancel), result });
    }

    pub(super) async fn stop(&mut self) -> Result<(), String> {
        self.stop_with_limit(Duration::from_secs(3)).await
    }

    async fn stop_with_limit(&mut self, limit: Duration) -> Result<(), String> {
        // すべてに一度だけ依頼する。時間切れで終了確認の手段を捨てない。
        for task in &mut self.tasks {
            if let Some(cancel) = task.cancel.take() {
                let _ = cancel.send(());
            }
        }
        let wait = async {
            while let Some(task) = self.tasks.last_mut() {
                self.unconfirmed |= !matches!((&mut task.result).await, Ok(Ok(())));
                self.tasks.pop();
            }
        };
        if tokio::time::timeout(limit, wait).await.is_ok() && !self.unconfirmed {
            Ok(())
        } else {
            Err("Codex の処理が終了したことを確認できませんでした".to_owned())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    struct Simulated {
        stops: Arc<AtomicUsize>,
        ended: bool,
        fail: bool,
    }

    #[async_trait::async_trait]
    impl Process for Simulated {
        async fn wait(&mut self) -> io::Result<()> {
            if self.ended {
                Ok(())
            } else {
                std::future::pending().await
            }
        }
        async fn stop(&mut self) -> io::Result<()> {
            self.stops.fetch_add(1, Ordering::SeqCst);
            if self.fail {
                Err(io::Error::other("試験"))
            } else {
                Ok(())
            }
        }
    }

    #[tokio::test]
    async fn stops_only_active_children_of_the_requested_conversation_once() {
        let first = Arc::new(AtomicUsize::new(0));
        let second = Arc::new(AtomicUsize::new(0));
        let mut a = Children::default();
        let mut b = Children::default();
        for ended in [true, false, false] {
            a.watch(Simulated {
                stops: first.clone(),
                ended,
                fail: false,
            })
            .await;
        }
        b.watch(Simulated {
            stops: second.clone(),
            ended: false,
            fail: false,
        })
        .await;
        a.stop().await.unwrap();
        a.stop().await.unwrap();
        assert_eq!(first.load(Ordering::SeqCst), 2);
        assert_eq!(second.load(Ordering::SeqCst), 0);
        b.stop().await.unwrap();
        assert_eq!(second.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn reports_failed_stop_and_still_notifies_other_children() {
        let count = Arc::new(AtomicUsize::new(0));
        let mut tasks = Children::default();
        for fail in [true, false] {
            tasks
                .watch(Simulated {
                    stops: count.clone(),
                    ended: false,
                    fail,
                })
                .await;
        }
        assert!(tasks.stop().await.is_err());
        assert!(tasks.stop().await.is_err());
        assert_eq!(count.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn late_exit_can_be_confirmed_after_the_first_timeout() {
        let mut group = Children::default();
        let (cancel, requested) = oneshot::channel();
        let (exit, ended) = oneshot::channel();
        let result = tokio::spawn(async move {
            requested.await.unwrap();
            ended.await.unwrap();
            Ok(())
        });
        group.tasks.push(Task { cancel: Some(cancel), result });
        assert!(group.stop_with_limit(Duration::from_millis(2)).await.is_err());
        assert_eq!(group.tasks.len(), 1);
        assert!(group.tasks[0].cancel.is_none());
        exit.send(()).unwrap();
        group.stop().await.unwrap();
        assert!(group.tasks.is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stopping_lets_codex_clean_up_first_and_stays_within_the_limit() {
        for stubborn in [false, true] {
            let (mut tool, mut cmd) = super::super::tests::ai_with_a_tool(stubborn);
            let mut request = Request::launch(&mut cmd, None).unwrap();
            tokio::io::AsyncReadExt::read_u8(request.child.stdout.as_mut().unwrap()).await.unwrap();
            let group = request.group.clone();
            let mut tasks = Children::default();
            tasks.track(request).await;
            let began = std::time::Instant::now();
            tasks.stop().await.unwrap();
            assert_eq!(began.elapsed() >= super::super::END_WAIT, stubborn);
            assert_eq!(group.active().unwrap(), 0);
            if !stubborn {
                tokio::time::timeout(Duration::from_secs(1), tool.wait()).await.expect("道具が残っている").unwrap();
            }
        }
    }

    /// 無い WSL を相手にする。後始末は必ず失敗するので、待ったかどうかが結果で分かる。
    #[cfg(windows)]
    #[tokio::test]
    async fn stopping_before_codex_starts_in_wsl_does_not_wait_for_wsl() {
        use std::process::Stdio;
        for started in [false, true] {
            let mut cmd = tokio::process::Command::new("cmd.exe");
            cmd.args(["/d", "/q", "/k"]).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
            let turn = crate::wsl::Turn::new("unicrew-no-such-distro").unwrap();
            turn.started.store(started, Ordering::Release);
            let mut request = Request::launch(&mut cmd, Some(turn)).unwrap();
            // アプリの終了・更新で止める一覧にも、WSL の印ごと入っている。
            assert!(super::super::AIS.0.lock().unwrap().as_ref().unwrap().iter().any(|ai| ai.wsl.is_some()
                && std::ptr::eq(ai.group.as_ptr(), Arc::as_ptr(&request.group))
                && Arc::ptr_eq(&ai.completed, &request.completed)));
            assert_eq!(request.stop().await.is_ok(), !started);
            assert!(request.child.try_wait().unwrap().is_some());
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_stops_the_wrapper_and_its_child_but_not_another_request() {
        use std::process::Stdio;
        async fn pair() -> (Request, tokio::process::ChildStdin) {
            // 試験専用の二つのコマンド画面を非表示で起動し、標準入力で待たせる。
            let mut cmd = tokio::process::Command::new("cmd.exe");
            cmd.args(["/d", "/q", "/c", "cmd.exe", "/d", "/q", "/k"])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            let mut request = Request::launch(&mut cmd, None).unwrap();
            let input = request.child.stdin.take().unwrap();
            tokio::time::timeout(Duration::from_secs(4), async {
                while request.group.active().unwrap() < 2 {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            })
            .await
            .unwrap();
            (request, input)
        }
        let (mut a, _a_input) = pair().await;
        let (mut b, _b_input) = pair().await;
        tokio::time::timeout(Duration::from_secs(4), a.stop())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(a.group.active().unwrap(), 0);
        assert!(b.group.active().unwrap() >= 2);
        // 正常終了の報告が先に来たときは、後から同じ会話を止めても終了を待つだけ。
        b.completed.store(true, Ordering::Release);
        assert!(tokio::time::timeout(Duration::from_millis(150), b.stop())
            .await
            .is_err());
        assert!(b.group.active().unwrap() >= 2);
        drop(_b_input);
        tokio::time::timeout(Duration::from_secs(4), b.wait())
            .await
            .unwrap()
            .unwrap();
        // 正常終了時は起動用の処理が先に戻る。ジョブの件数に反映されるまで待つ。
        tokio::time::timeout(Duration::from_secs(4), async {
            while b.group.active().unwrap() != 0 {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
    }
}
