//! 外部のアプリが使う入口は内部の会話用と分ける。ネットワークは待ち受けない。
//! 設定に渡すのは場所と公開鍵だけ。標準入力を読む前に、今回のアプリの署名を確かめる。
#[cfg(any(test, windows))]
use super::super::transport::random;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use ring::signature::{Ed25519KeyPair, KeyPair, UnparsedPublicKey, ED25519};
use std::io;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::time::{timeout, Duration};

const FLAG: &str = "--unicrew-mcp";
const PROOF: &[u8] = b"unicrew:outside:v1:";
const LIMIT: Duration = Duration::from_secs(8);
pub(in crate::local_tools) fn requested() -> bool {
    std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new(FLAG))
}
fn public_key(text: &str) -> io::Result<[u8; 32]> {
    B64.decode(text)
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or_else(|| io::ErrorKind::InvalidInput.into())
}
fn proof(challenge: &[u8; 32]) -> Vec<u8> {
    [PROOF, challenge.as_slice()].concat()
}
async fn verify(
    stream: &mut (impl AsyncRead + AsyncWrite + Unpin),
    key: &[u8; 32],
) -> io::Result<()> {
    let mut challenge = [0; 32];
    getrandom::fill(&mut challenge).map_err(|_| io::ErrorKind::Other)?;
    stream.write_all(&challenge).await?;
    let mut signature = [0; 64];
    stream.read_exact(&mut signature).await?;
    UnparsedPublicKey::new(&ED25519, key)
        .verify(&proof(&challenge), &signature)
        .map_err(|_| io::ErrorKind::PermissionDenied.into())
}
async fn sign(
    stream: &mut (impl AsyncRead + AsyncWrite + Unpin),
    key: &Ed25519KeyPair,
) -> io::Result<()> {
    let mut challenge = [0; 32];
    stream.read_exact(&mut challenge).await?;
    stream
        .write_all(key.sign(&proof(&challenge)).as_ref())
        .await
}

#[cfg(windows)]
const PREFIX: &str = r"\\.\pipe\unicrew-outside-";
#[cfg(windows)]
struct Socket(tokio::net::windows::named_pipe::NamedPipeServer);
#[cfg(windows)]
impl Socket {
    fn listen() -> io::Result<(Self, String)> {
        let path = format!("{PREFIX}{}", random().map_err(|_| io::ErrorKind::Other)?);
        let pipe = tokio::net::windows::named_pipe::ServerOptions::new()
            .first_pipe_instance(true)
            .max_instances(1)
            .reject_remote_clients(true)
            .create(&path)?;
        Ok((Self(pipe), path))
    }
    async fn accept(self) -> io::Result<impl AsyncRead + AsyncWrite + Unpin> {
        self.0.connect().await?;
        Ok(self.0)
    }
    async fn connect(path: &str) -> io::Result<impl AsyncRead + AsyncWrite + Unpin> {
        let tail = path
            .strip_prefix(PREFIX)
            .ok_or(io::ErrorKind::InvalidInput)?;
        public_key(tail)?;
        tokio::net::windows::named_pipe::ClientOptions::new().open(path)
    }
}

#[cfg(unix)]
const PREFIX: &str = "uc-outside-";
#[cfg(unix)]
struct Socket(tokio::net::UnixListener, tempfile::TempDir);
#[cfg(unix)]
impl Socket {
    fn listen() -> io::Result<(Self, String)> {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::Builder::new().prefix(PREFIX).tempdir()?;
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700))?;
        let path = dir.path().join("outside");
        let socket = tokio::net::UnixListener::bind(&path)?;
        Ok((
            Self(socket, dir),
            path.to_str().ok_or(io::ErrorKind::InvalidInput)?.into(),
        ))
    }
    async fn accept(self) -> io::Result<impl AsyncRead + AsyncWrite + Unpin> {
        Ok(self.0.accept().await?.0)
    }
    async fn connect(path: &str) -> io::Result<impl AsyncRead + AsyncWrite + Unpin> {
        let file = std::path::Path::new(path);
        if !file.is_absolute()
            || !file.ends_with("outside")
            || !file
                .parent()
                .and_then(|p| p.file_name())
                .is_some_and(|s| s.to_string_lossy().starts_with(PREFIX))
            || file
                .components()
                .any(|p| p == std::path::Component::ParentDir)
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        tokio::net::UnixStream::connect(path).await
    }
}
pub(super) struct Endpoint(Socket, Ed25519KeyPair);
impl Endpoint {
    pub(super) fn open() -> io::Result<(Self, [String; 3])> {
        let (socket, path) = Socket::listen()?;
        let doc = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new())
            .map_err(|_| io::ErrorKind::Other)?;
        let key = Ed25519KeyPair::from_pkcs8(doc.as_ref()).map_err(|_| io::ErrorKind::Other)?;
        let public = B64.encode(key.public_key());
        Ok((Self(socket, key), [FLAG.into(), path, public]))
    }
    pub(super) async fn accept(self) -> io::Result<impl AsyncRead + AsyncWrite + Unpin> {
        let mut conn = self.0.accept().await?;
        timeout(LIMIT, sign(&mut conn, &self.1)).await??;
        Ok(conn)
    }
}
async fn checked(path: &str, key: &str) -> io::Result<impl AsyncRead + AsyncWrite + Unpin> {
    let key = public_key(key)?;
    let mut conn = Socket::connect(path).await?;
    verify(&mut conn, &key).await?;
    Ok(conn)
}
pub(in crate::local_tools) async fn stdio() -> io::Result<()> {
    let args = std::env::args_os().skip(2).collect::<Vec<_>>();
    let [path, key] = args.as_slice() else {
        return Err(io::ErrorKind::InvalidInput.into());
    };
    let socket = timeout(
        LIMIT,
        checked(path.to_str().unwrap_or(""), key.to_str().unwrap_or("")),
    )
    .await??;
    let (mut rx, mut tx) = tokio::io::split(socket);
    let mut stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    tokio::select! {
        n = tokio::io::copy(&mut stdin, &mut tx) => n.map(|_|()),
        n = tokio::io::copy(&mut rx, &mut stdout) => n.map(|_|()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn connect_only_to_the_displayed_server() {
        for original in [true, false] {
            let (listener, [_, path, key]) = Endpoint::open().unwrap();
            let verify_key = if original { key } else { random().unwrap() };
            let (server, client) = tokio::join!(listener.accept(), checked(&path, &verify_key));
            assert!(server.is_ok());
            assert_eq!(client.is_ok(), original);
            assert!(checked(&path, &verify_key).await.is_err());
        }
    }
    #[tokio::test]
    async fn private_channel_is_not_an_outside_target() {
        let (_listener, internal) = super::super::super::transport::Listener::new().unwrap();
        assert!(Socket::connect(&internal).await.is_err());
    }
}
