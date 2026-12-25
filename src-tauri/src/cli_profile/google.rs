//! Google で料金が発生し得る接続は本人が登録したものに限定する。
//! 通常の個人ログインとの相互切り替え、環境の鍵や指定されていないプロジェクトの継承はしない。
use super::*;
use crate::providers::{acp_transport, antigravity};
use crate::ui_lang::tr;

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Google {
    Gemini,
    Platform { project: String, location: String },
}

fn cloud_label(s: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&s.len())
        && s.as_bytes()[0].is_ascii_lowercase()
        && !s.ends_with('-')
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
impl Google {
    pub(super) fn valid(&self) -> bool {
        match self {
            Self::Gemini => true,
            Self::Platform { project, location } => {
                cloud_label(project, 6, 30)
                    && (location == "global"
                        || (cloud_label(location, 4, 35)
                            && location.contains('-')
                            && location.as_bytes().last().is_some_and(u8::is_ascii_digit)))
            }
        }
    }
    pub(super) fn kind(&self) -> &'static str {
        match self {
            Self::Gemini => "gemini",
            Self::Platform { .. } => "platform",
        }
    }
    pub(super) fn label(&self) -> String {
        match self {
            Self::Gemini => "Gemini API".into(),
            Self::Platform { project, location } => {
                format!("Google Cloud · {project} · {location}")
            }
        }
    }
    fn method(&self) -> &'static str {
        match self {
            Self::Gemini => "gemini-api-key",
            Self::Platform { .. } => "agent-platform",
        }
    }
    fn apply(&self, cmd: &mut Command, folder: &Path, key: Option<&str>) -> Result<(), String> {
        if !self.valid() || !folder.is_absolute() {
            return Err(FAILED.into());
        }
        cmd.arg("--gemini-dir")
            .arg(folder)
            .args([
                "--app-data-dir",
                "antigravity-acp",
                "--include-default-customizations=false",
            ])
            .env("GEMINI_HOME", folder);
        match (self, key) {
            (Self::Gemini, Some(secret)) if !secret.is_empty() => {
                cmd.env("GEMINI_API_KEY", secret);
            }
            (Self::Platform { project, location }, None) => {
                cmd.env("GOOGLE_CLOUD_PROJECT", project)
                    .env("GOOGLE_CLOUD_LOCATION", location);
            }
            _ => return Err(FAILED.into()),
        }
        Ok(())
    }
}

pub(super) fn eligible(provider: &str, google: Option<&Google>, custom: bool) -> bool {
    match (provider, google) {
        ("antigravity", Some(route)) => !custom && route.valid(),
        ("codex" | "claude", None) => true,
        _ => false,
    }
}

pub(crate) async fn command() -> Result<(Command, &'static str), String> {
    let profile = SELECTED.try_with(Clone::clone).ok();
    let mut cmd = antigravity::acp_command();
    let Some(profile) = profile else {
        if crate::provider_account::signed_in().await != Some(true) {
            return Err("LOGIN".into());
        }
        return Ok((cmd, antigravity::AUTH_METHOD));
    };
    let google = profile.google.as_ref().ok_or(FAILED)?;
    let key = if matches!(google, Google::Gemini) {
        Some(
            crate::user_keys::resolve(crate::user_keys::Slot::Gemini)
                .await
                .map_err(|_| "CLI_PROFILE_KEY")?,
        )
    } else {
        None
    };
    profile.verify()?;
    google.apply(&mut cmd, &profile.folder, key.as_ref().map(|k| k.as_str()))?;
    Ok((cmd, google.method()))
}

fn model_id(model: &str) -> Result<&str, String> {
    model
        .strip_prefix("uc-acp:")
        .filter(|m| acp_transport::models::valid_id(m))
        .ok_or_else(|| "CLI_PROFILE_MODEL".into())
}

async fn review(window: &WebviewWindow, profile: &Profile, detail: String) -> Result<(), String> {
    let google = profile.google.as_ref().ok_or(FAILED)?;
    if !cfg!(desktop) || window.label() != "main" {
        return Err("CLI_PROFILE_PAID".into());
    }
    let target = google.label();
    let verified = lookup(&store_file(window)?, "antigravity", &profile.id)?;
    if verified != *profile {
        return Err(FAILED.into());
    }
    let msg = format!(
        "{}\n{}\n\n{}",
        target,
        tr(
            "契約に応じて料金が発生します。公式 CLI で Google に接続します。",
            "The official CLI will connect to Google. Charges may apply under your plan."
        ),
        detail
    );
    manage::confirm(window, profile, msg).await?;
    if lookup(&store_file(window)?, "antigravity", &profile.id)? != verified {
        return Err(FAILED.into());
    }
    Ok(())
}

pub(crate) async fn start(
    window: &WebviewWindow,
    profile: Option<&Profile>,
    req: &crate::AgentStartRequest,
) -> Result<(), String> {
    let Some(profile) = profile.filter(|p| p.google.is_some()) else {
        return Ok(());
    };
    if req.permission_mode != "ask"
        || req.auth_mode != "subscription"
        || !req.tool_switches.empty()
        || req.prompt_suggestions
        || req.mcp_apps
        || req.wsl_distro.is_some()
    {
        return Err("CLI_PROFILE_PAID".into());
    }
    let model = model_id(&req.model)?;
    let folder = req
        .workspace
        .as_ref()
        .filter(|s| Path::new(s.as_str()).is_absolute())
        .ok_or(FAILED)?;
    let extra = if req.resume_cli_session_id.is_some() {
        tr(
            "この接続先の会話を再開します。",
            "Resume the conversation on this connection.",
        )
    } else {
        tr("新しい会話を開きます。", "Start a new conversation.")
    };
    review(
        window,
        profile,
        format!(
            "{model}\n{folder}\n{extra}\n{}",
            tr(
                "依頼の送信前にもう一度確認します。",
                "You’ll be asked again before sending."
            )
        ),
    )
    .await
}

pub(crate) async fn send(
    window: &WebviewWindow,
    profile: Option<&Profile>,
    text: &str,
    plain: bool,
) -> Result<(), String> {
    let Some(profile) = profile.filter(|p| p.google.is_some()) else {
        return Ok(());
    };
    if !plain || text.trim().is_empty() {
        return Err("CLI_PROFILE_PAID".into());
    }
    let n = text.chars().count();
    review(window,profile,tr("担当への指示・作業場所の情報を含む今回の依頼（{n}文字）を送りますか？ このやり取り中に道具を許可すると、その結果も共有されます。",
        "Send this request ({n} characters), including instructions and workspace information? Results of tools you approve during this turn are shared too.").replace("{n}",&n.to_string())).await
}

/// 本人が確かめた従量制の依頼。会話・接続先（設定の中身まで）・本文が同じで、確かめてから短い間だけ使え、1回で使い切る。
/// 確かめ（review_send）と書き込み（agent_send）を分け、その間に画面側が仕事・版・宛先をもう一度照合できるようにする
/// （確認の窓を待つ間に仕事が取り消されたり付け替えられたりしても、古い答えを書き込まない）。
/// 許しの持ち主（Rust が作った接続そのもの）。同じ番号で開き直した別の接続には使わせない（弱い参照なので、持ち主が残る間は番地も使い回されない）。
pub(crate) type Owner = std::sync::Arc<dyn std::any::Any + Send + Sync>;

struct Permit {
    owner: std::sync::Weak<dyn std::any::Any + Send + Sync>,
    profile: Profile,
    text: String,
    at: std::time::Instant,
}

const PERMIT_TTL: std::time::Duration = std::time::Duration::from_secs(10);

fn permits() -> &'static std::sync::Mutex<std::collections::HashMap<String, Permit>> {
    static PERMITS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, Permit>>> = std::sync::OnceLock::new();
    PERMITS.get_or_init(Default::default)
}

fn put_permit(session: &str, permit: Option<Permit>) {
    let mut all = permits().lock().unwrap_or_else(|e| e.into_inner());
    match permit {
        Some(p) => { all.insert(session.to_string(), p); }
        None => { all.remove(session); }
    }
}

/// 確かめた依頼と同じか（取り出したら、合っていなくても捨てる）。
fn take_permit(session: &str, owner: &Owner, profile: &Profile, text: &str, now: std::time::Instant) -> bool {
    let taken = permits().lock().unwrap_or_else(|e| e.into_inner()).remove(session);
    taken.is_some_and(|p| p.owner.upgrade().is_some_and(|o| std::sync::Arc::ptr_eq(&o, owner)) &&
        p.profile == *profile && p.text == text && now.saturating_duration_since(p.at) <= PERMIT_TTL)
}

/// 接続を閉じたら、その会話の許しを捨てる。
pub(crate) fn drop_permit(session: &str) {
    put_permit(session, None);
}

/// 従量制の接続なら、送る本文を本人に確かめる（書き込まない）。確かめたら true。従量制でなければ何もせず false。
pub(crate) async fn review_send(
    window: &WebviewWindow,
    profile: Option<&Profile>,
    session: &str,
    owner: &Owner,
    text: &str,
) -> Result<bool, String> {
    let Some(profile) = profile.filter(|p| p.google.is_some()) else {
        return Ok(false);
    };
    // 前に確かめたものは使わせない（確かめ直しが断られたら、何も残らない）
    put_permit(session, None);
    send(window, Some(profile), text, true).await?;
    put_permit(session, Some(Permit { owner: std::sync::Arc::downgrade(owner), profile: profile.clone(), text: text.to_string(), at: std::time::Instant::now() }));
    Ok(true)
}

#[derive(Debug, PartialEq, Eq)]
enum Gate {
    /// 確かめた同じ依頼。窓を出さずに書き込む
    Pass,
    /// 確かめた本文として送るはずが、許しが揃わない（期限切れ・使い済み・本文や接続先が違う）。書き込まない
    Stale,
    /// 確かめを経ていない送信（前からの経路）。ここで窓を出す
    Review,
}

/// 許しを使うのは、確かめた本文として送る経路（reviewed）だけ。前からの経路は許しを使わず、毎回ここで窓を出す。
fn gate(permit_ok: bool, reviewed: bool) -> Gate {
    match (reviewed, permit_ok) {
        (true, true) => Gate::Pass,
        (true, false) => Gate::Stale,
        (false, _) => Gate::Review,
    }
}

/// 書き込む直前の確かめ。直前に review_send で確かめた同じ依頼ならそれを使う。
/// reviewed（確かめた本文として送る）のに許しが揃わなければ、窓を出し直さず断る（窓を待ったあと照合せずに書き込まない）。
/// reviewed でない送信（前からの経路）は、前と同じくここで窓を出す。
pub(crate) async fn send_checked(
    window: &WebviewWindow,
    profile: Option<&Profile>,
    session: &str,
    owner: &Owner,
    text: &str,
    plain: bool,
    reviewed: bool,
) -> Result<(), String> {
    let Some(paid) = profile.filter(|p| p.google.is_some()) else {
        return Ok(());
    };
    // 許しを取り出す（使い切る）のは reviewed の送信だけ。前からの経路は許しに触れない
    let ok = reviewed && plain && !text.trim().is_empty() && take_permit(session, owner, paid, text, std::time::Instant::now());
    match gate(ok, reviewed) {
        Gate::Pass => Ok(()),
        Gate::Stale => Err("CLI_PROFILE_REVIEW_STALE".into()),
        Gate::Review => send(window, Some(paid), text, plain).await,
    }
}

pub(super) async fn inspect(
    window: &WebviewWindow,
    profile: Profile,
    folder: PathBuf,
    model: Option<String>,
) -> Result<Vec<String>, String> {
    if model
        .as_deref()
        .is_some_and(|m| !acp_transport::models::valid_id(m))
        || !folder.is_absolute()
        || !folder.is_dir()
    {
        return Err(FAILED.into());
    }
    let name = model.as_deref().unwrap_or("");
    review(
        window,
        &profile,
        format!(
            "{}\n{}\n{name}",
            folder.display(),
            tr(
                "この場所でモデルの候補を調べます。依頼文は送りません。",
                "Check model options in this folder. No prompt will be sent."
            )
        ),
    )
    .await?;
    let _guard = crate::cli_maintenance::start("antigravity")?;
    scope(
        Some(profile),
        acp_transport::manage::antigravity_choices(folder, model),
    )
    .await
}

#[tauri::command]
pub(crate) async fn google_choices(
    window: WebviewWindow,
    id: String,
    workspace: String,
    model: Option<String>,
) -> Result<Vec<String>, String> {
    let profile = lookup(&store_file(&window)?, "antigravity", &id)?;
    inspect(&window, profile, PathBuf::from(workspace), model).await
}

#[cfg(test)]
mod tests;
