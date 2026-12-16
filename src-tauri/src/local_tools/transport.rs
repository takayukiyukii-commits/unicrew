//! 端末内の親アプリと、その AI が起動した標準入出力の窓口だけをつなぐ。
// Windows はローカルの名前付きパイプ、Unix は利用者専用の一時フォルダ内のソケットを使う。
use super::{catalog::serve, Context, FAILED};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use std::{io, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader},
    process::Command,
    sync::watch,
    time::timeout,
};

pub(super) const ENDPOINT: &str = "UNICREW_TOOLS_CHANNEL";
pub(super) const NONCE: &str = "UNICREW_TOOLS_NONCE";
pub(super) const MAX_FRAME: usize = 256 * 1024;

pub(super) fn random() -> Result<String, String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| FAILED)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

// read_line で改行を待ち続けてメモリを使い切らないよう、取り込む量を先に決める。
pub(crate) async fn line(
    reader: &mut (impl AsyncBufRead + Unpin),
    limit: usize,
) -> io::Result<Option<Vec<u8>>> {
    let mut bytes = Vec::new();
    loop {
        let part = reader.fill_buf().await?;
        if part.is_empty() {
            return if bytes.is_empty() {
                Ok(None)
            } else {
                Err(io::ErrorKind::UnexpectedEof.into())
            };
        }
        let end = part.iter().position(|c| *c == b'\n');
        let n = end.unwrap_or(part.len());
        if bytes.len() + n > limit {
            return Err(io::ErrorKind::InvalidData.into());
        }
        bytes.extend_from_slice(&part[..n]);
        reader.consume(n + usize::from(end.is_some()));
        if end.is_some() {
            if bytes.last() == Some(&b'\r') {
                bytes.pop();
            }
            return Ok(Some(bytes));
        }
    }
}

/// line が長すぎると返した行の残りを捨て、次の行から読めるようにする。
pub(crate) async fn skip_line(reader: &mut (impl AsyncBufRead + Unpin)) -> io::Result<()> {
    loop {
        let part = reader.fill_buf().await?;
        if part.is_empty() {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        let end = part.iter().position(|c| *c == b'\n');
        let n = end.map_or(part.len(), |at| at + 1);
        reader.consume(n);
        if end.is_some() {
            return Ok(());
        }
    }
}

#[cfg(windows)]
pub(super) struct Listener(tokio::net::windows::named_pipe::NamedPipeServer);
#[cfg(windows)]
impl Listener {
    pub(super) fn new() -> Result<(Self, String), String> {
        let path = format!(r"\\.\pipe\unicrew-{}", random()?);
        let server = tokio::net::windows::named_pipe::ServerOptions::new()
            .first_pipe_instance(true)
            .max_instances(1)
            .reject_remote_clients(true)
            .create(&path)
            .map_err(|_| FAILED)?;
        Ok((Self(server), path))
    }

    async fn run(self, hash: [u8; 32], context: Arc<Context>) {
        report(match self.0.connect().await {
            Ok(()) => handle(self.0, hash, context).await,
            Err(error) => Err(error),
        });
    }
}

#[cfg(unix)]
pub(super) struct Listener(tokio::net::UnixListener, tempfile::TempDir);
#[cfg(unix)]
impl Listener {
    pub(super) fn new() -> Result<(Self, String), String> {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::Builder::new()
            .prefix("uc-")
            .tempdir()
            .map_err(|_| FAILED)?;
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700))
            .map_err(|_| FAILED)?;
        let path = dir.path().join("app");
        let server = tokio::net::UnixListener::bind(&path).map_err(|_| FAILED)?;
        Ok((Self(server, dir), path.to_str().ok_or(FAILED)?.to_owned()))
    }

    async fn run(self, hash: [u8; 32], context: Arc<Context>) {
        report(match self.0.accept().await {
            Ok((socket, _)) => handle(socket, hash, context).await,
            Err(error) => Err(error),
        });
    }
}

#[cfg(windows)]
async fn connect(path: &str) -> io::Result<impl AsyncRead + AsyncWrite + Unpin> {
    let suffix = path
        .strip_prefix(r"\\.\pipe\unicrew-")
        .ok_or(io::ErrorKind::InvalidInput)?;
    if !valid_key(suffix.as_bytes()) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    tokio::net::windows::named_pipe::ClientOptions::new().open(path)
}
#[cfg(unix)]
async fn connect(path: &str) -> io::Result<impl AsyncRead + AsyncWrite + Unpin> {
    let file = std::path::Path::new(path);
    if !file.is_absolute()
        || !file.ends_with("app")
        || !file
            .parent()
            .and_then(|p| p.file_name())
            .is_some_and(|n| n.to_string_lossy().starts_with("uc-"))
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    tokio::net::UnixStream::connect(path).await
}

// 接続名や入力を含むエラーの全文は記録しない。通常の切断以外は種類を残す。
fn report(result: io::Result<()>) {
    if let Err(error) = result {
        if !matches!(
            error.kind(),
            io::ErrorKind::BrokenPipe
                | io::ErrorKind::ConnectionReset
                | io::ErrorKind::ConnectionAborted
        ) {
            eprintln!(
                "[unicrew] 会話の道具との通信を終了しました ({:?})",
                error.kind()
            );
        }
    }
}

fn valid_key(bytes: &[u8]) -> bool {
    bytes.len() == 43
        && bytes
            .iter()
            .all(|c| c.is_ascii_alphanumeric() || *c == b'-' || *c == b'_')
}

pub(super) async fn handle(
    socket: impl AsyncRead + AsyncWrite + Unpin,
    hash: [u8; 32],
    context: Arc<Context>,
) -> io::Result<()> {
    let (input, mut output) = tokio::io::split(socket);
    let mut reader = BufReader::new(input);
    let key = timeout(Duration::from_secs(4), line(&mut reader, 48))
        .await??
        .ok_or(io::ErrorKind::UnexpectedEof)?;
    if !valid_key(&key) || <[u8; 32]>::from(Sha256::digest(&key)) != hash {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    drop(key);
    serve(&mut reader, &mut output, &context).await
}

pub(super) fn issue(
    cmd: &mut Command,
    context: Arc<Context>,
    turn: &watch::Sender<u64>,
) -> Result<(), String> {
    let (listener, path) = Listener::new()?;
    let key = random()?;
    let hash: [u8; 32] = Sha256::digest(key.as_bytes()).into();
    // 合言葉は引数・設定・ログに書かない。親は引き渡したあとはハッシュだけで照合する。
    cmd.env(ENDPOINT, path).env(NONCE, key);
    turn.send_modify(|n| *n = n.wrapping_add(1));
    let mut live = turn.subscribe();
    tokio::spawn(async move {
        tokio::select! { biased;
            _ = live.changed() => (),
            _ = listener.run(hash,context) => (),
        }
    });
    Ok(())
}

// 公式 CLI から起動される別プロセス。アプリ本体や他の窓、ネットワークを開かない。
pub(super) async fn stdio() -> io::Result<()> {
    let path = std::env::var(ENDPOINT).map_err(|_| io::ErrorKind::InvalidInput)?;
    let key = std::env::var(NONCE).map_err(|_| io::ErrorKind::InvalidInput)?;
    if !valid_key(key.as_bytes()) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let socket = connect(&path).await?;
    let (mut input, mut output) = tokio::io::split(socket);
    output.write_all(key.as_bytes()).await?;
    output.write_all(b"\n").await?;
    drop(key);
    let mut stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    // 端末の読み取り待ちでも、親からの切断ですぐに終了する。
    tokio::select! {
        n = tokio::io::copy(&mut stdin, &mut output) => n.map(|_|()),
        n = tokio::io::copy(&mut input, &mut stdout) => n.map(|_|()),
    }
}
