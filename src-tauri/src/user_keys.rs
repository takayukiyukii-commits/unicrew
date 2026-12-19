//! 利用者が指定した API 専用の鍵だけを扱う。画面・AI には登録の種類だけを返す。
//! 1Password を選んだ場合、OS の保管庫に残すのは参照先だけ。実行の都度、専用の管で受け取る。
use super::{private_entry::WRITING, KEYRING_SERVICE, KEYRING_USER, KEYRING_USER_OPENAI};
use keyring::Entry;
use serde::{Deserialize, Serialize};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};
use zeroize::Zeroizing;

const KEY_ERROR: &str = "KEY_UNAVAILABLE";
const INVALID: &str = "KEY_INVALID";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Copy, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Slot {
    Anthropic,
    Openai,
    Elevenlabs,
    Openrouter,
    Xai,
    Gemini,
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Registration {
    Empty,
    Device,
    Vault,
}

impl Slot {
    fn name(self) -> &'static str {
        match self {
            Self::Anthropic => KEYRING_USER,
            Self::Openai => KEYRING_USER_OPENAI,
            Self::Elevenlabs => "elevenlabs-api-key",
            Self::Openrouter => "openrouter-api-key",
            Self::Xai => "xai-api-key",
            Self::Gemini => "gemini-api-key",
        }
    }
    fn entry(self) -> Result<Entry> {
        Entry::new(KEYRING_SERVICE, self.name()).map_err(|_| KEY_ERROR)
    }
    fn valid(self, s: &str) -> bool {
        // 別社の鍵、個人のログイン情報や管理用の鍵を誤って渡さない。
        let prefix = match self {
            Self::Anthropic => "sk-ant-api",
            Self::Openai => "sk-proj-",
            Self::Elevenlabs => "sk_",
            Self::Openrouter => "sk-or-v1-",
            Self::Xai => "xai-",
            // AI Studio が発行する認可キーと、用途を制限済みの従来の API キー。
            Self::Gemini if s.starts_with("AQ.") => "AQ.",
            Self::Gemini => "AIza",
        };
        if self == Self::Openai
            && s.strip_prefix("sk-").is_some_and(|tail| {
                tail.len() == 48 && tail.bytes().all(|b| b.is_ascii_alphanumeric())
            })
        {
            return true;
        }
        s.strip_prefix(prefix).is_some_and(|tail| {
            (24..=480).contains(&tail.len())
                && tail
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        })
    }
    pub(crate) fn accepts(self, s: &str) -> bool {
        self.valid(s) || reference(s)
    }
    fn read(self) -> Result<Option<Zeroizing<String>>> {
        match self.entry()?.get_password() {
            Ok(value) => Ok(Some(Zeroizing::new(value))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(KEY_ERROR),
        }
    }
}

// セクションの有無だけを許す。添付、追加の項目指定、ワンタイムコードには対応しない。
fn reference(value: &str) -> bool {
    let Some(path) = value.strip_prefix("op://") else {
        return false;
    };
    let parts: Vec<_> = path.split('/').collect();
    value.len() <= 512
        && (3..=4).contains(&parts.len())
        && parts.iter().all(|s| {
            !s.is_empty()
                && s.trim() == *s
                && !matches!(*s, "." | "..")
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b' ' | b'.' | b'-' | b'_'))
        })
}

fn registration(value: Option<&str>) -> Registration {
    match value {
        None | Some("") => Registration::Empty,
        Some(s) if reference(s) => Registration::Vault,
        _ => Registration::Device,
    }
}

#[tauri::command]
pub(crate) async fn api_key_status(
    window: tauri::WebviewWindow,
    slot: Slot,
) -> Result<Registration> {
    if window.label() != "main" {
        return Err(KEY_ERROR);
    }
    let _guard = WRITING.lock().await;
    let item = slot.read()?;
    Ok(registration(item.as_ref().map(|value| value.as_str())))
}

#[tauri::command]
pub(crate) async fn api_key_store(
    window: tauri::WebviewWindow,
    slot: Slot,
    key: String,
    remove: bool,
) -> Result<Registration> {
    let value = Zeroizing::new(key);
    if window.label() != "main" {
        return Err(KEY_ERROR);
    }
    if remove != value.is_empty() || (!remove && !slot.accepts(&value)) {
        return Err(INVALID);
    }
    let _guard = WRITING.lock().await;
    let entry = slot.entry()?;
    if remove {
        return match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(Registration::Empty),
            Err(_) => Err(KEY_ERROR),
        };
    }
    entry.set_password(&value).map_err(|_| KEY_ERROR)?;
    Ok(registration(Some(&value)))
}

fn cli() -> Result<Command> {
    let file = if cfg!(windows) { "op.exe" } else { "op" };
    let path =
        crate::program_in(&std::env::var_os("PATH").ok_or(KEY_ERROR)?, file).ok_or(KEY_ERROR)?;
    let mut c = crate::build_silent_command(path.to_str().ok_or(KEY_ERROR)?);
    c.current_dir(path.parent().ok_or(KEY_ERROR)?).env_clear();
    for name in [
        "HOME",
        "USER",
        "LOGNAME",
        "USERPROFILE",
        "USERNAME",
        "APPDATA",
        "LOCALAPPDATA",
        "PATH",
        "SystemRoot",
        "WINDIR",
        "TMP",
        "TEMP",
        "TMPDIR",
        "LANG",
        "LC_ALL",
        "XDG_CONFIG_HOME",
        "XDG_RUNTIME_DIR",
        "DBUS_SESSION_BUS_ADDRESS",
        "DISPLAY",
        "WAYLAND_DISPLAY",
    ] {
        if let Some(v) = std::env::var_os(name) {
            c.env(name, v);
        }
    }
    c.arg("inject")
        .arg("--strict")
        .env("OP_BIOMETRIC_UNLOCK_ENABLED", "true")
        .env("OP_CACHE", "false");
    Ok(c)
}

async fn fetch(slot: Slot, source: &str, mut cmd: Command) -> Result<Zeroizing<String>> {
    if !reference(source) {
        return Err(INVALID);
    }
    timeout(Duration::from_secs(45), async {
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| KEY_ERROR)?;
        // 参照名もコマンドの引数に載せない。シェルを介さずファイルにも書かない。
        let mut input = child.stdin.take().ok_or(KEY_ERROR)?;
        for block in ["{{ ", source, " }}"] {
            input
                .write_all(block.as_bytes())
                .await
                .map_err(|_| KEY_ERROR)?;
        }
        drop(input);
        let mut bytes = Zeroizing::new(Vec::with_capacity(514));
        child
            .stdout
            .take()
            .ok_or(KEY_ERROR)?
            .take(514)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| KEY_ERROR)?;
        if bytes.len() > 513 || !child.wait().await.map_err(|_| KEY_ERROR)?.success() {
            return Err(KEY_ERROR);
        }
        let s = std::str::from_utf8(&bytes).map_err(|_| KEY_ERROR)?;
        let value = s
            .strip_suffix("\r\n")
            .or_else(|| s.strip_suffix('\n'))
            .unwrap_or(s);
        if !slot.valid(value) {
            return Err(KEY_ERROR);
        }
        Ok(Zeroizing::new(value.to_owned()))
    })
    .await
    .map_err(|_| KEY_ERROR)?
}

pub(crate) async fn resolve(slot: Slot) -> Result<Zeroizing<String>> {
    let guard = WRITING.lock().await;
    let value = slot.read()?.ok_or(KEY_ERROR)?;
    if slot.valid(&value) {
        return Ok(value);
    }
    if !reference(&value) {
        return Err(INVALID);
    }
    drop(guard);
    let result = fetch(slot, &value, cli()?).await?;
    // 1Password の確認中に登録が変わった場合は、前の鍵で先へ進まない。
    let _guard = WRITING.lock().await;
    if slot
        .read()?
        .as_ref()
        .is_some_and(|current| *current == value)
    {
        Ok(result)
    } else {
        Err(KEY_ERROR)
    }
}

#[cfg(test)]
mod tests;
