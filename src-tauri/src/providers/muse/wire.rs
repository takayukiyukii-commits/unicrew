//! Muse Code の公式 CLI に、標準入出力の MSP だけで接続する。
use super::{types::PermissionMode, Result, Running, BROKEN};
use crate::local_tools::read_line;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::path::Path;
use std::process::Stdio;
use tokio::io::{AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio::sync::mpsc;
use tokio::time::{timeout, Duration};

const LIMIT: usize = 4 * 1024 * 1024;

pub(super) fn command(folder: &Path, mode: PermissionMode, catalog: bool) -> Command {
    let mut cmd = crate::build_silent_command("muse");
    cmd.current_dir(folder)
        .args(["serve", "--contributor-mode", "off"])
        .env_remove("META_API_KEY")
        .env_remove("MUSE_API_KEY")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // 確認モードだけでは作業内の直接編集は止まらない。許可不要の書き込みも閉じる。
    if catalog || mode != PermissionMode::AcceptEdits {
        cmd.arg("--disable-write");
    }
    if catalog || mode == PermissionMode::Plan {
        cmd.arg("--disable-shell");
    }
    if catalog {
        cmd.arg("--no-session-log");
    }
    cmd
}

pub(super) struct Wire {
    input: ChildStdin,
    messages: mpsc::Receiver<Value>,
    saved: VecDeque<Value>,
    serial: u64,
}

fn listen(stdout: impl AsyncRead + Unpin + Send + 'static) -> mpsc::Receiver<Value> {
    // 行の途中で止める操作が来ても、読みかけの返事を捨てない。
    let (tx, rx) = mpsc::channel(16);
    tokio::spawn(async move {
        let mut reader = BufReader::new(stdout);
        while let Ok(Some(line)) = read_line(&mut reader, LIMIT).await {
            let Ok(obj) = serde_json::from_slice::<Value>(&line) else {
                break;
            };
            if obj["jsonrpc"] != "2.0" || tx.send(obj).await.is_err() {
                break;
            }
        }
    });
    rx
}

impl Wire {
    pub(super) fn open(cmd: &mut Command) -> Result<(Running, Self)> {
        let mut process = Running::launch(cmd).map_err(|_| BROKEN)?;
        let input = process.child.stdin.take().ok_or(BROKEN)?;
        let messages = listen(process.child.stdout.take().ok_or(BROKEN)?);
        Ok((
            process,
            Self {
                input,
                messages,
                saved: VecDeque::new(),
                serial: 0,
            },
        ))
    }

    async fn send(&mut self, event: Value) -> Result<()> {
        let mut line = serde_json::to_vec(&event).map_err(|_| BROKEN)?;
        if line.len() > LIMIT {
            return Err(BROKEN);
        }
        line.push(b'\n');
        self.input.write_all(&line).await.map_err(|_| BROKEN)?;
        self.input.flush().await.map_err(|_| BROKEN)
    }

    pub(super) async fn initialize(&mut self) -> Result<()> {
        let info=self.request("initialize",json!({
            "clientInfo":{"name":"unicrew","title":"UNICREW","version":env!("CARGO_PKG_VERSION")}
        })).await?;
        if info["schema"]["version"] != 1 {
            return Err(BROKEN);
        }
        self.send(json!({"jsonrpc":"2.0","method":"initialized"}))
            .await
    }

    pub(super) async fn next(&mut self) -> Result<Value> {
        if let Some(v) = self.saved.pop_front() {
            return Ok(v);
        }
        self.messages.recv().await.ok_or(BROKEN)
    }

    pub(super) async fn received(&mut self, id: &Value) -> Result<()> {
        if !id.is_string() && !id.is_u64() {
            return Err(BROKEN);
        }
        // これは画面への引き渡しの受領だけ。許否や回答は必ず別の判断で送る。
        self.send(json!({"jsonrpc":"2.0","id":id,"result":{}}))
            .await
    }

    pub(super) async fn request(&mut self, method: &str, params: Value) -> Result<Value> {
        timeout(Duration::from_secs(35), async {
            self.serial += 1;
            self.send(json!({"jsonrpc":"2.0","id":self.serial,"method":method,"params":params}))
                .await?;
            let mut size = 0;
            loop {
                let message = self.messages.recv().await.ok_or(BROKEN)?;
                if message["method"].is_string() {
                    // 開始の返事より先に届いた出力は、依頼番号を照合できるまで置く。
                    size += message.to_string().len();
                    if self.saved.len() >= 256 || size > LIMIT * 2 {
                        return Err(BROKEN);
                    }
                    self.saved.push_back(message);
                    continue;
                }
                if message["id"] != self.serial || message.get("error").is_some() {
                    return Err(BROKEN);
                }
                return message.get("result").cloned().ok_or(BROKEN);
            }
        })
        .await
        .map_err(|_| BROKEN)?
    }
}
