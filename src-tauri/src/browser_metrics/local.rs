use super::{protocol, Provider, Read, DENIED, UNAVAILABLE};
use crate::{providers::ProcessGroup, ui_lang::tr};
use chrono::{NaiveDate, Utc};
use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult};
use serde_json::Value;
use std::{
    fs::{self, File, OpenOptions},
    os::windows::fs::OpenOptionsExt,
    path::{Component, Path, PathBuf, Prefix},
    process::Stdio,
    time::Duration,
};
use tauri::WebviewWindow;
use tokio::{io::BufReader, process::Command, sync::Mutex};
use tokio_util::sync::CancellationToken;
use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, FILE_SHARE_READ};

static ACTIVE: Mutex<Option<(String, CancellationToken)>> = Mutex::const_new(None);

fn uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}

pub(super) fn validate(r: &Read, now: i64) -> Result<Duration, &'static str> {
    if !r.no_additional_charge {
        return Err("cost");
    }
    let left = r.expires_at.saturating_sub(now);
    if !(1..=120_000).contains(&left) {
        return Err("expired");
    }
    if r.profile_id != "public"
        || !uuid(&r.job_id)
        || !uuid(&r.request_id)
        || r.site.len() > 300
        || !crate::browser_surface::destination(&r.site).is_ok_and(|url| {
            url.scheme() == "https" && url.origin().ascii_serialization() == r.site
        })
        || !r.resource_id.bytes().all(|b| b.is_ascii_digit())
        || match r.provider {
            Provider::Ga4 => {
                !(1..=20).contains(&r.resource_id.len()) || r.resource_id.starts_with('0')
            }
            Provider::GoogleAds => r.resource_id.len() != 10,
        }
    {
        return Err(DENIED);
    }
    if r.time_zone.is_empty()
        || r.time_zone.len() > 64
        || !r
            .time_zone
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_-+".contains(&b))
        || !matches!(r.days, 7 | 28)
    {
        return Err("timeZone");
    }
    let day = |v: &str| {
        NaiveDate::parse_from_str(v, "%Y-%m-%d")
            .ok()
            .filter(|d| d.to_string() == v)
            .ok_or("timeZone")
    };
    let end = day(&r.end_date)?;
    let start = day(&r.start_date)?;
    // 期間は画面で対象地域の暦日から算出し、結果の時間帯と再照合する。
    // ここでも現地の昨日になり得る日だけに絞る（UTC−12〜UTC＋14）。
    let at = chrono::DateTime::from_timestamp_millis(now).ok_or("timeZone")?;
    let earliest = (at - chrono::Duration::hours(12)).date_naive();
    let latest = (at + chrono::Duration::hours(14)).date_naive();
    if (end - start).num_days() != i64::from(r.days) - 1
        || end < earliest.pred_opt().ok_or("timeZone")?
        || end >= latest
    {
        return Err("timeZone");
    }
    Ok(Duration::from_millis(left as u64))
}

fn disk(p: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = p.components().next() else {
        return false;
    };
    let (Prefix::Disk(d) | Prefix::VerbatimDisk(d)) = prefix.kind() else {
        return false;
    };
    let root = [d as u16, b':' as u16, b'\\' as u16, 0];
    p.is_absolute() && unsafe { GetDriveTypeW(root.as_ptr()) == 3 }
}

// 本人が別途導入した pipx の標準配置だけ。作業フォルダー、PATH、シェル、個別指定は使わない。
// 署名で発行元が分かる形式ではないので、実行ファイルの場所も毎回本人に表示する。
fn installed(provider: Provider) -> Option<(PathBuf, File)> {
    from_home(provider, &dirs::home_dir()?)
}

pub(super) fn from_home(provider: Provider, home: &Path) -> Option<(PathBuf, File)> {
    let name = match provider {
        Provider::Ga4 => "analytics-mcp",
        Provider::GoogleAds => "google-ads-mcp",
    };
    let mut found = None;
    for folder in ["AppData/Local/pipx/pipx", "pipx", ".local/pipx"] {
        let path = home
            .join(folder)
            .join("venvs")
            .join(name)
            .join("Scripts")
            .join(format!("{name}.exe"));
        if !disk(&path) || !path.try_exists().ok()? {
            continue;
        }
        let real = fs::canonicalize(&path).ok()?;
        let expected = fs::canonicalize(home)
            .ok()?
            .join(path.strip_prefix(home).ok()?);
        if !disk(&real) || real != expected || found.is_some() {
            return None;
        }
        let file = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&real)
            .ok()?;
        found = Some((real, file));
    }
    found
}

async fn confirmed(window: &WebviewWindow, r: &Read, path: &Path) -> bool {
    let name = match r.provider {
        Provider::Ga4 => tr(
            "GA4 のセッションとキーイベント",
            "GA4 sessions and key events",
        ),
        Provider::GoogleAds => tr(
            "Google 広告の表示、クリック、コンバージョン",
            "Google Ads impressions, clicks and conversions",
        ),
    };
    let prompt=tr("下記のプログラムを信頼できる場合だけ続けてください。この PC の Google 接続で、指定した対象の集計を1回読みます。点検サイトとの対応はご自身で確認してください。広告は変更しません。",
        "Proceed only if you trust this program. It will use the Google connection on this PC to read totals once. Check that the account matches the site. Ads will not be changed.");
    AsyncMessageDialog::new()
        .set_parent(window)
        .set_title(tr("この集計を1回読みますか？", "Read these totals once?"))
        .set_description(format!(
            "{name}\n{}   ID {}\n{} – {} ({})\n\n{prompt}\n{}",
            r.site,
            r.resource_id,
            r.start_date,
            r.end_date,
            r.time_zone,
            path.display()
        ))
        .set_buttons(MessageButtons::OkCancel)
        .show()
        .await
        == MessageDialogResult::Ok
}

fn start(exe: &Path, dir: &Path) -> Result<(tokio::process::Child, ProcessGroup), &'static str> {
    let mut cmd = Command::new(exe);
    // 公式 CLI が本人の既定の認証を解決する。別製品の環境や任意の設定ファイルを継承しない。
    cmd.current_dir(dir)
        .env_clear()
        .env("PYTHONNOUSERSITE", "1")
        .env("PYTHONSAFEPATH", "1")
        .env("PYTHONUTF8", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    for var in [
        "SystemRoot",
        "WINDIR",
        "LOCALAPPDATA",
        "APPDATA",
        "USERPROFILE",
        "TEMP",
        "TMP",
        "ProgramData",
    ] {
        if let Some(val) = std::env::var_os(var) {
            cmd.env(var, val);
        }
    }
    ProcessGroup::task(&mut cmd).map_err(|_| UNAVAILABLE)
}

// 確認中はツールを起動しない。取得に使う30秒は本人が許可してから数える。
pub(super) async fn with_confirmation<T>(
    decision: impl std::future::Future<Output = bool>,
    execute: impl std::future::Future<Output = Result<T, &'static str>>,
) -> Result<T, &'static str> {
    if !tokio::time::timeout(Duration::from_secs(90), decision)
        .await
        .map_err(|_| "timeout")?
    {
        return Err("cancelled");
    }
    tokio::time::timeout(Duration::from_secs(30), execute)
        .await
        .map_err(|_| "timeout")?
}

async fn perform(
    window: &WebviewWindow,
    r: &Read,
    cancel: &CancellationToken,
) -> Result<Value, &'static str> {
    let (path, _handle) = installed(r.provider).ok_or("disconnected")?;
    with_confirmation(
        confirmed(window, r, &path),
        collect(window, r, cancel, &path),
    )
    .await
}

async fn collect(
    window: &WebviewWindow,
    r: &Read,
    cancel: &CancellationToken,
    path: &Path,
) -> Result<Value, &'static str> {
    if cancel.is_cancelled() {
        return Err("cancelled");
    }
    validate(r, Utc::now().timestamp_millis())?;
    if !window.is_visible().unwrap_or(false)
        || window.is_minimized().unwrap_or(true)
        || crate::browser_auth::authenticating()
    {
        return Err(DENIED);
    }
    let dir = tempfile::tempdir().map_err(|_| UNAVAILABLE)?;
    let (mut child, group) = start(path, dir.path())?;
    let input = child.stdin.take().ok_or(UNAVAILABLE)?;
    let output = child.stdout.take().ok_or(UNAVAILABLE)?;
    let result = protocol::report(r, input, BufReader::new(output)).await;
    // 正常終了では標準入力を閉じて終了状態も照合する。停止・期限切れ時はこの子のグループだけ終了。
    if result.is_err() || !child.wait().await.is_ok_and(|s| s.success()) {
        group.stop().map_err(|_| UNAVAILABLE)?;
        return result.and(Err(UNAVAILABLE));
    }
    validate(r, Utc::now().timestamp_millis())?;
    result
}

pub(super) async fn read(window: &WebviewWindow, r: Read) -> Result<Value, &'static str> {
    let left = validate(&r, Utc::now().timestamp_millis())?;
    let cancel = CancellationToken::new();
    {
        let mut slot = ACTIVE.lock().await;
        if slot.is_some() {
            return Err(UNAVAILABLE);
        }
        *slot = Some((r.request_id.clone(), cancel.clone()));
    }
    let result = tokio::select! {
        biased;
        _=cancel.cancelled()=>Err("cancelled"),
        _=tokio::time::sleep(left)=>Err("expired"),
        result=perform(window,&r,&cancel)=>result,
    };
    *ACTIVE.lock().await = None;
    result
}

pub(super) async fn stop(id: &str) {
    if let Some((key, cancel)) = ACTIVE.lock().await.as_ref() {
        if key == id {
            cancel.cancel();
        }
    }
}
