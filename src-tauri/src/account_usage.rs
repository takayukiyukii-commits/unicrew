//! つないである AI の契約の枠と残りを、公式 CLI のログインで照会する。使用量の画面を開いている間に、自動で取り直す。
//! 会話や作業ファイルは渡さず、会話の自動の再開にも使わない。画面に返すのは、枠の名前・残量・時刻だけ。
use crate::{
    cli_profile,
    process_group::ProcessGroup,
    providers::{antigravity, claude_models, codex},
    short_text::{codex_login, CodexLogin},
};
use serde::Serialize;
use serde_json::Value;
use std::{path::Path, process::Stdio, time::Duration};
use tauri::WebviewWindow;
use tokio::{
    io::{AsyncReadExt, BufReader},
    process::Command,
    sync::Semaphore,
    time::timeout,
};

const ERROR: &str = "QUOTA_UNAVAILABLE";
/// 聞けたが、枠のある契約ではない（API キーで使っているなど）。
const NONE: &str = "QUOTA_NONE";
/// まだログインしていない。
const LOGIN: &str = "QUOTA_LOGIN";
const MAX_ROWS: usize = 48;
const SESSION: i64 = 5 * 60;
const WEEK: i64 = 7 * 24 * 60;
/// 一度に起動する CLI の数。
static TURNS: Semaphore = Semaphore::const_new(3);

#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Quota {
    remaining: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    minutes: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resets_at: Option<i64>,
    /// 一部のモデルだけの枠に、会社が付けた名前（「Opus」「Gemini」など）。
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    /// 契約の枠を使い切った後に、追加で払う分の上限。
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    extra: bool,
}

/// 会社が付けた枠の名前だけを通す。長い文や、メールアドレスのような物は出さない。
fn label(value: &Value) -> Option<String> {
    let name = value.as_str()?.trim();
    let fits = !name.is_empty()
        && name.chars().count() <= 40
        && !name.contains('@')
        && !name.chars().any(char::is_control);
    fits.then(|| name.to_owned())
}

fn when(value: &Value) -> Option<i64> {
    let time = chrono::DateTime::parse_from_rfc3339(value.as_str()?).ok()?;
    Some(time.timestamp())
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
            ..Quota::default()
        });
    }
    let own = &limits["individualLimit"];
    if let Some(left) = own["remainingPercent"].as_f64() {
        rows.push(Quota {
            remaining: left.clamp(0.0, 100.0),
            resets_at: own["resetsAt"].as_i64().and_then(|t| valid_time(t, now, None)),
            extra: true,
            ..Quota::default()
        });
    }
    (!rows.is_empty()).then_some(rows)
}

/// 使った割合（0〜100）で届く。まだ分からない枠（null）は出さない。
fn claude_rows(response: &Value, now: i64) -> Option<Vec<Quota>> {
    let limits = response["rate_limits"].as_object()?;
    let row = |window: &Value, minutes: Option<i64>, name: Option<String>, extra: bool| {
        // 小数までの値は表示用。使い切ったかどうかは utilization が正しい。
        let used = window["utilization"].as_f64()?;
        let shown = window["utilization_precise"].as_f64().filter(|_| used < 100.0);
        Some(Quota {
            remaining: 100.0 - shown.unwrap_or(used).clamp(0.0, 100.0),
            minutes,
            resets_at: when(&window["resets_at"]).and_then(|t| valid_time(t, now, minutes)),
            name,
            extra,
        })
    };
    let get = |key: &str| limits.get(key).unwrap_or(&Value::Null);
    let mut rows = vec![];
    rows.extend(row(get("five_hour"), Some(SESSION), None, false));
    rows.extend(row(get("seven_day"), Some(WEEK), None, false));
    match get("model_scoped").as_array() {
        Some(models) => rows.extend(models.iter().take(MAX_ROWS).filter_map(|model| {
            row(model, Some(WEEK), Some(label(&model["display_name"])?), false)
        })),
        // 前の版の CLI は、モデルごとの枠を決まった名前で返す。
        None => {
            for (key, name) in [("seven_day_opus", "Opus"), ("seven_day_sonnet", "Sonnet")] {
                rows.extend(row(get(key), Some(WEEK), Some(name.into()), false));
            }
        }
    }
    let extra = get("extra_usage");
    if extra["is_enabled"] == true {
        rows.extend(row(extra, None, None, true));
    }
    Some(rows)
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
            rows.push(Quota {
                remaining: left * 100.0,
                minutes: match item["window"].as_str() {
                    Some("5h") => Some(SESSION),
                    Some("weekly") => Some(WEEK),
                    _ => None,
                },
                // 時刻の形式が分からないときは推測しない。まだ使っていない枠は 1970年で届く。
                resets_at: when(&item["reset_time"]).and_then(|t| valid_time(t, now, None)),
                name: label(&group["name"]),
                extra: false,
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

/// Claude の CLI は、未ログインでも API キーでも「枠なし」と答える。聞いたときと同じ環境で、どちらかを確かめる。
async fn claude_reason(folder: &Path) -> &'static str {
    let mut cmd = crate::build_silent_command("claude");
    cmd.args(["auth", "status", "--json"]).current_dir(folder).stdin(Stdio::null());
    match crate::status_output(&mut cmd).await {
        Ok(Ok(out)) => no_plan(&out.stdout),
        _ => NONE,
    }
}

fn no_plan(status: &[u8]) -> &'static str {
    match serde_json::from_slice::<Value>(status) {
        Ok(status) if status["loggedIn"] == false => LOGIN,
        _ => NONE,
    }
}

async fn read(provider: &str) -> Result<Vec<Quota>, &'static str> {
    let folder = tempfile::tempdir().map_err(|_| ERROR)?;
    if provider == "claude" {
        let answer = claude_models::usage().await.map_err(|_| ERROR)?;
        let rows = if answer["rate_limits_available"] == false {
            vec![]
        } else {
            claude_rows(&answer, chrono::Utc::now().timestamp()).ok_or(ERROR)?
        };
        return if rows.is_empty() { Err(claude_reason(folder.path()).await) } else { Ok(rows) };
    }
    let codex = match provider {
        "codex" => match codex_login(folder.path()).await {
            Some(CodexLogin::Plan) => true,
            Some(CodexLogin::Key) => return Err(NONE),
            Some(CodexLogin::Out) => return Err(LOGIN),
            None => return Err(ERROR),
        },
        "antigravity" => match crate::provider_account::signed_in_at(folder.path()).await {
            Some(true) => false,
            Some(false) => return Err(LOGIN),
            None => return Err(ERROR),
        },
        _ => return Err(ERROR),
    };
    let result = query(command(codex, folder.path()), codex).await;
    folder.close().map_err(|_| ERROR)?;
    result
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
    match provider.as_str() {
        "claude" | "codex" => {}
        "antigravity" if id.is_none() => {}
        _ => return Err(ERROR.into()),
    }
    let _turn = TURNS.acquire().await.map_err(|_| ERROR)?;
    let selected = cli_profile::resolve(&window, &provider, id.as_deref()).map_err(|_| ERROR)?;
    let _gate = crate::cli_maintenance::start(&provider).map_err(|_| ERROR)?;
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
