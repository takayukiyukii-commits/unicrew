//! コマンドは認証専用。端末・AI・共有の実行ヘルパーにはつながない。
use super::model::{Item, Phase};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command};
use zeroize::Zeroizing;

const LIMIT: usize = 4096;
const INPUT: &str = include_str!("fill.js");

pub(super) fn check_form(address: &str) -> Result<String, &'static str> {
    let check = serde_json::to_string(&(address, (), ())).map_err(|_| super::model::INVALID)?;
    Ok(format!("{INPUT}({check})"))
}

// 本人が選んだ場所は今回の起動中だけ有効。署名の確認は選択時と利用のたびに行う。
static SELECTED: tokio::sync::Mutex<Option<PathBuf>> = tokio::sync::Mutex::const_new(None);

async fn verified(path: Option<PathBuf>) -> Result<super::trusted::Verified, &'static str> {
    tokio::task::spawn_blocking(move || match path {
        Some(path) => super::trusted::verify(&path).ok_or("BROWSER_AUTH_UNTRUSTED"),
        None => super::trusted::discover().ok_or("BROWSER_AUTH_MISSING"),
    })
    .await
    .map_err(|_| "BROWSER_AUTH_UNAVAILABLE")?
}

pub(super) async fn version(path: &Path) -> Result<String, &'static str> {
    const ERROR: &str = "BROWSER_AUTH_VERSION";
    let mut child = process(path)
        .map_err(|_| ERROR)?
        .arg("--version")
        .spawn()
        .map_err(|_| ERROR)?;
    tokio::time::timeout(Duration::from_secs(5), async move {
        let mut output = child.stdout.take().ok_or(ERROR)?.take(64);
        let mut data = Vec::new();
        output.read_to_end(&mut data).await.map_err(|_| ERROR)?;
        if data.len() >= 64 || !child.wait().await.is_ok_and(|s| s.success()) {
            return Err(ERROR);
        }
        let version = std::str::from_utf8(&data).map_err(|_| ERROR)?.trim();
        if !version.starts_with("2.")
            || version.split('.').count() != 3
            || !version
                .split('.')
                .all(|n| !n.is_empty() && n.len() <= 5 && n.bytes().all(|b| b.is_ascii_digit()))
        {
            return Err(ERROR);
        }
        Ok(version.to_owned())
    })
    .await
    .map_err(|_| ERROR)?
}

pub(super) async fn choose(path: Option<PathBuf>) -> Result<String, &'static str> {
    let exe = verified(path).await?;
    let result = version(&exe.path).await?;
    *SELECTED.lock().await = Some(exe.path);
    Ok(result)
}

enum Field {
    Username,
    Password,
}

fn process(path: &Path) -> Result<Command, Phase> {
    let mut child = Command::new(path);
    child
        .current_dir(path.parent().ok_or(Phase::Unavailable)?)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .kill_on_drop(true);
    // OP_SESSION / サービスアカウント / デバッグ指定や汎用ツールの環境を継承しない。
    for key in [
        "SystemRoot",
        "WINDIR",
        "LOCALAPPDATA",
        "APPDATA",
        "USERPROFILE",
        "TEMP",
        "TMP",
        "ProgramData",
    ] {
        if let Some(value) = std::env::var_os(key) {
            child.env(key, value);
        }
    }
    child.env("OP_BIOMETRIC_UNLOCK_ENABLED", "true");
    Ok(child)
}

fn command(path: &Path, item: &Item, field: Field) -> Result<Command, Phase> {
    if !item.valid() || !path.is_absolute() {
        return Err(Phase::Unavailable);
    }
    let field = match field {
        Field::Username => "username",
        Field::Password => "password",
    };
    let reference = format!("op://{}/{}/{}", item.vault, item.item, field);
    let mut child = process(path)?;
    child.args([
        "read",
        "--no-newline",
        "--account",
        &item.account,
        &reference,
    ]);
    Ok(child)
}

async fn bounded(mut pipe: impl AsyncReadExt + Unpin) -> Result<Zeroizing<Vec<u8>>, Phase> {
    let mut data = Zeroizing::new(vec![0u8; LIMIT + 1]);
    let mut n = 0;
    while n <= LIMIT {
        let next = pipe
            .read(&mut data[n..])
            .await
            .map_err(|_| Phase::LockedOrDenied)?;
        if next == 0 {
            break;
        }
        n += next;
    }
    if n > LIMIT {
        return Err(Phase::LockedOrDenied);
    }
    data.truncate(n);
    Ok(data)
}

async fn read(path: &Path, item: &Item, field: Field) -> Result<Zeroizing<Vec<u8>>, Phase> {
    let mut child = command(path, item, field)?
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| Phase::Unavailable)?;
    let out = child.stdout.take().ok_or(Phase::Unavailable)?;
    let err = child.stderr.take().ok_or(Phase::Unavailable)?;
    let (data, diagnostic) = tokio::try_join!(bounded(out), bounded(err))?;
    if !child.wait().await.is_ok_and(|s| s.success()) {
        // 既知の未設定エラーだけを分類。生の診断には保管庫名などが含まれ得る。
        let needs_setup = [
            b"no accounts configured".as_slice(),
            b"desktop app integration is not enabled",
            b"enable the integration",
            b"connect to 1Password app",
        ]
        .iter()
        .any(|s| {
            diagnostic
                .windows(s.len())
                .any(|v| v.eq_ignore_ascii_case(s))
        });
        return Err(if needs_setup {
            Phase::SetupRequired
        } else {
            Phase::LockedOrDenied
        });
    }
    if data.is_empty()
        || std::str::from_utf8(&data).map_or(true, |value| value.chars().any(char::is_control))
    {
        return Err(Phase::LockedOrDenied);
    }
    Ok(data)
}

async fn prepare(path: &Path, item: &Item, address: &str) -> Result<Zeroizing<Vec<u8>>, Phase> {
    let user = read(path, item, Field::Username).await?;
    let password = read(path, item, Field::Password).await?;
    let user = std::str::from_utf8(&user).map_err(|_| Phase::LockedOrDenied)?;
    let password = std::str::from_utf8(&password).map_err(|_| Phase::LockedOrDenied)?;
    // 一般の画面操作やIPCへ返さず、専用WebViewで一度だけ評価する。値をコードとして解釈しない。
    let mut action = Zeroizing::new(Vec::with_capacity(
        INPUT.len() + 6 * (user.len() + password.len() + address.len()) + 32,
    ));
    action.extend_from_slice(INPUT.as_bytes());
    action.push(b'(');
    serde_json::to_writer(&mut *action, &(address, user, password))
        .map_err(|_| Phase::Unavailable)?;
    action.push(b')');
    Ok(action)
}

pub(super) async fn input(item: &Item, address: &str) -> Result<Zeroizing<Vec<u8>>, Phase> {
    let selected = SELECTED.lock().await.clone();
    let exe = verified(selected).await.map_err(|_| Phase::Unavailable)?;
    version(&exe.path).await.map_err(|_| Phase::Unavailable)?;
    tokio::time::timeout(Duration::from_secs(60), prepare(&exe.path, item, address))
        .await
        .map_err(|_| Phase::LockedOrDenied)?
}

#[cfg(test)]
pub(super) async fn synthetic(
    path: &Path,
    item: &Item,
    address: &str,
) -> Result<Zeroizing<Vec<u8>>, Phase> {
    prepare(path, item, address).await
}
