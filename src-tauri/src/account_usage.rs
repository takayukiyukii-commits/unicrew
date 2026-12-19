//! 設定画面で本人が選んだ契約だけを、公式 CLI のログインで一度照会する。
//! 会話には書き込まず、自動の再開にも使わない。画面に返すのは残量と時刻だけ。
use crate::{
    cli_profile,
    process_group::ProcessGroup,
    providers::{antigravity, codex},
    ui_lang::tr,
};
use serde::Serialize;
use serde_json::Value;
use std::{path::Path, process::Stdio, time::Duration};
use tauri::WebviewWindow;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::{
    io::{AsyncReadExt, BufReader},
    process::Command,
    sync::Mutex,
    time::timeout,
};

const ERROR: &str = "QUOTA_UNAVAILABLE";
const CANCEL: &str = "QUOTA_CANCELLED";
const MAX_ROWS: usize = 48;
static BUSY: Mutex<()> = Mutex::const_new(());

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Quota {
    remaining: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    minutes: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resets_at: Option<i64>,
}

fn valid_time(seconds: i64, now: i64, minutes: Option<i64>) -> Option<i64> {
    let length = minutes.unwrap_or(366 * 24 * 60);
    (seconds > now && seconds <= now + length * 60 + 60).then_some(seconds * 1000)
}

fn codex_rows(response: &Value, now: i64) -> Option<Vec<Quota>> {
    // 複数の製品を持つ場合でも Codex の契約以外の残量やクレジットを混ぜない。
    let limits = match &response["rateLimitsByLimitId"] {
        Value::Null => &response["rateLimits"],
        map => map.get("codex")?,
    };
    if !limits["limitId"].is_null() && limits["limitId"] != "codex" {
        return None;
    }
    let mut rows = vec![];
    for name in ["primary", "secondary"] {
        let row = &limits[name];
        if row.is_null() {
            continue;
        }
        let used = row["usedPercent"]
            .as_f64()
            .filter(|n| (0.0..=100.0).contains(n))?;
        let minutes = row["windowDurationMins"]
            .as_i64()
            .filter(|n| (1..=527040).contains(n));
        let resets_at = match &row["resetsAt"] {
            Value::Null => None,
            v => Some(valid_time(v.as_i64()?, now, minutes)?),
        };
        rows.push(Quota {
            remaining: 100.0 - used,
            minutes,
            resets_at,
        });
    }
    (!rows.is_empty()).then_some(rows)
}

fn google_rows(response: &Value, now: i64) -> Option<Vec<Quota>> {
    if response
        .get("num_turns")
        .is_some_and(|v| !v.is_null() && v.as_u64() != Some(0))
    {
        return None;
    }
    let groups = response["command"]["data"]["groups"].as_array()?;
    let mut rows = vec![];
    for group in groups {
        for item in group["buckets"].as_array()? {
            if rows.len() >= MAX_ROWS {
                return None;
            }
            let left = item["remaining_fraction"]
                .as_f64()
                .filter(|v| (0.0..=1.0).contains(v))?;
            // 時刻の形式が分からないときは推測しない。
            let resets_at = item["reset_time"]
                .as_str()
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                .and_then(|t| valid_time(t.timestamp(), now, None));
            rows.push(Quota {
                remaining: left * 100.0,
                minutes: None,
                resets_at,
            });
        }
    }
    (!rows.is_empty()).then_some(rows)
}

fn command(codex: bool, folder: &Path) -> Command {
    let mut cmd = if codex {
        let mut cli = crate::build_silent_command("codex");
        cli.args([
            "-c",
            "analytics.enabled=false",
            "app-server",
            "--listen",
            "stdio://",
        ])
        .env_remove("CODEX_THREAD_ID")
        .env_remove("OPENAI_BASE_URL")
        .env_remove("OPENAI_API_KEY")
        .env_remove("CODEX_API_KEY");
        cli
    } else {
        antigravity::command(&["usage", "--json"])
    };
    cmd.current_dir(folder)
        .env("NO_COLOR", "1")
        .env("DO_NOT_TRACK", "1")
        .env("BROWSER", "none")
        .stdin(if codex { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    cmd
}

async fn query(mut cmd: Command, codex: bool) -> Result<Vec<Quota>, &'static str> {
    let (mut child, group) = ProcessGroup::task(&mut cmd).map_err(|_| ERROR)?;
    let result = timeout(Duration::from_secs(30), async {
        let mut input = BufReader::new(child.stdout.take().ok_or(ERROR)?);
        let data = if codex {
            let mut out = child.stdin.take().ok_or(ERROR)?;
            codex::read_account_limits(&mut input, &mut out)
                .await
                .map_err(|_| ERROR)?
        } else {
            const MAX: u64 = 256 * 1024;
            let mut bytes = Vec::new();
            (&mut input)
                .take(MAX + 1)
                .read_to_end(&mut bytes)
                .await
                .map_err(|_| ERROR)?;
            if bytes.len() > MAX as usize {
                return Err(ERROR);
            }
            serde_json::from_slice(&bytes).map_err(|_| ERROR)?
        };
        drop(input);
        if !child.wait().await.map_err(|_| ERROR)?.success() {
            return Err(ERROR);
        }
        let now = chrono::Utc::now().timestamp();
        if codex {
            codex_rows(&data, now)
        } else {
            google_rows(&data, now)
        }
        .ok_or(ERROR)
    })
    .await
    .unwrap_or(Err(ERROR));
    if result.is_err() {
        let _ = group.stop();
        let _ = child.start_kill();
        let _ = timeout(Duration::from_secs(2), child.wait()).await;
    }
    result
}

async fn read(provider: &str) -> Result<Vec<Quota>, &'static str> {
    let folder = tempfile::tempdir().map_err(|_| ERROR)?;
    let codex = match provider {
        "codex" => {
            crate::short_text::subscription_ready("codex")
                .await
                .map_err(|_| ERROR)?;
            true
        }
        "antigravity" => {
            if crate::provider_account::signed_in_at(folder.path()).await != Some(true) {
                return Err(ERROR);
            }
            false
        }
        _ => return Err(ERROR),
    };
    let result = query(command(codex, folder.path()), codex).await;
    folder.close().map_err(|_| ERROR)?;
    result
}

async fn confirm(window: &WebviewWindow, name: String) -> Result<(), &'static str> {
    let body=tr("公式CLIがこの接続で利用枠を1回問い合わせます。会話や作業ファイルは送らず、残量と時刻はこの画面を閉じるまで表示します。",
                "The CLI will check usage limits for this connection once. No chat or work files will be sent. Amounts and times are shown until you close this view.");
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .message(format!("{name}\n\n{body}"))
        .parent(window)
        .title(tr("利用枠の確認", "Check usage limits"))
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom(
            tr("問い合わせる", "Check limits"),
            tr("キャンセル", "Cancel"),
        ))
        .show(move |v| {
            let _ = tx.send(v);
        });
    if rx.await.map_err(|_| ERROR)? {
        Ok(())
    } else {
        Err(CANCEL)
    }
}

#[tauri::command]
pub(crate) async fn account_usage(
    window: WebviewWindow,
    provider: String,
    id: Option<String>,
) -> Result<Vec<Quota>, String> {
    if window.label() != "main" {
        return Err(ERROR.into());
    }
    let product = match provider.as_str() {
        "codex" => "Codex (ChatGPT)",
        "antigravity" if id.is_none() => "Antigravity (Google)",
        _ => return Err(ERROR.into()),
    };
    let _permit = BUSY.try_lock().map_err(|_| ERROR)?;
    let selected = cli_profile::resolve(&window, &provider, id.as_deref()).map_err(|_| ERROR)?;
    let name = selected
        .as_ref()
        .map(|p| p.display_name().to_owned())
        .unwrap_or_else(|| {
            tr(
                "このパソコンのいつもの接続",
                "Default connection on this computer",
            )
        });
    confirm(&window, format!("{product} · {name}")).await?;
    let _gate = crate::cli_maintenance::start(&provider).map_err(|_| ERROR)?;
    if cli_profile::resolve(&window, &provider, id.as_deref()).map_err(|_| ERROR)? != selected {
        return Err(ERROR.into());
    }
    let rows = cli_profile::scope(selected.clone(), read(&provider))
        .await
        .map_err(|e| e.to_owned())?;
    if cli_profile::resolve(&window, &provider, id.as_deref()).map_err(|_| ERROR)? != selected {
        return Err(ERROR.into());
    }
    Ok(rows)
}

#[cfg(test)]
mod tests;
