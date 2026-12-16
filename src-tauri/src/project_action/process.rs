//! 承認済みの1行を1組の子プロセスで実行する。会話や手順の本文・回答は渡さない。
use super::Phase;
use std::{io, path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::{Child, Command},
    sync::oneshot,
};

use crate::process_group::ProcessGroup;

pub(super) struct Task {
    child: Child,
    group: ProcessGroup,
}

pub(super) struct Outcome {
    pub phase: Phase,
    pub code: Option<i32>,
    pub output: String,
    pub truncated: bool,
}

// 画面に出す分だけ保持する。上限を超えた後も読み切って相手を待たせない。
const CAP: usize = 8192;
async fn capture(mut pipe: impl AsyncRead + Unpin) -> io::Result<(String, bool)> {
    let mut saved = Vec::new();
    let mut buf = [0u8; 4096];
    let mut truncated = false;
    loop {
        let n = pipe.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        let keep = n.min(CAP - saved.len());
        truncated |= n > keep;
        saved.extend_from_slice(&buf[..keep]);
    }
    let text = crate::strip_ansi_simple(&String::from_utf8_lossy(&saved));
    let text = text
        .chars()
        .filter(|&c| c == '\n' || c == '\t' || super::source::visible(c))
        .collect::<String>();
    Ok((text, truncated))
}

impl Task {
    pub(super) fn launch(dir: &Path, command: &str) -> io::Result<Self> {
        #[cfg(windows)]
        let mut cmd = {
            let root = std::env::var_os("SystemRoot")
                .ok_or_else(|| io::Error::other("Windows の場所が不明です"))?;
            let mut cmd = Command::new(Path::new(&root).join("System32").join("cmd.exe"));
            // 外側の一組だけを /S で外す。表示・確認した1行をそのまま渡す。
            cmd.args(["/D", "/S", "/C"])
                .raw_arg(format!("\"{command}\""));
            cmd
        };
        #[cfg(unix)]
        let mut cmd = {
            let mut cmd = Command::new("/bin/sh");
            cmd.arg("-c").arg(command);
            cmd
        };
        cmd.current_dir(dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let (child, group) = ProcessGroup::task(&mut cmd)?;
        Ok(Self { child, group })
    }

    async fn supervise(
        &mut self,
        mut stop: oneshot::Receiver<()>,
    ) -> io::Result<(Phase, Option<i32>)> {
        // 親が先に終了した場合も、同じ処理が起動した子が残る間は停止操作を受け付ける。
        let wait = async {
            let status = self.child.wait().await?;
            while self.group.active()? != 0 {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Ok((
                if status.success() {
                    Phase::Succeeded
                } else {
                    Phase::Failed
                },
                status.code(),
            ))
        };
        tokio::select! {
            result=wait=>result,
            _=&mut stop=>{
                self.group.stop()?;
                tokio::time::timeout(Duration::from_secs(5),async{
                    self.child.wait().await?;
                    while self.group.active()?!=0 { tokio::time::sleep(Duration::from_millis(40)).await; }
                    Ok((Phase::Stopped,None))
                }).await.map_err(|_|io::Error::other("停止の確認ができません"))?
            }
        }
    }

    pub(super) async fn finish(mut self, stop: oneshot::Receiver<()>) -> io::Result<Outcome> {
        let pipe = || io::Error::other("出力を読み取れません");
        let stdout = self.child.stdout.take().ok_or_else(pipe)?;
        let stderr = self.child.stderr.take().ok_or_else(pipe)?;
        let ((phase, code), (out, cut1), (err, cut2)) =
            tokio::try_join!(self.supervise(stop), capture(stdout), capture(stderr))?;
        let output = [out, err]
            .into_iter()
            .filter(|s| !s.trim().is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        Ok(Outcome {
            phase,
            code,
            output,
            truncated: cut1 || cut2,
        })
    }
}
