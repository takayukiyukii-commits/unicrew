//! AI の CLI が持つログインの確認・開始・ログアウト。
//! CLI の出力・認証ファイル・鍵は読まない。分かるのは終了コードだけ。

use crate::process_group::ProcessGroup;
use crate::providers::antigravity;
use crate::{build_silent_command, status_output, AgentSession, AgentState};
use serde::Serialize;
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::process::Command;

const STATUS_WAIT: Duration = Duration::from_secs(8);
const LOGIN_WAIT: Duration = Duration::from_secs(5 * 60);
const LOGOUT_WAIT: Duration = Duration::from_secs(30);

/// 終わるまで待ち、終了コードだけを返す。出力は捨てる。時間切れは止めてから Err。
async fn run_quietly(mut cmd: Command, limit: Duration) -> Result<Option<i32>, &'static str> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    // 起動用の npm の包みごと止められるよう、まとまりで扱う。
    let (mut child, group) = ProcessGroup::task(&mut cmd).map_err(|_| "FAILED")?;
    match tokio::time::timeout(limit, child.wait()).await {
        Ok(status) => status.map(|s| s.code()).map_err(|_| "FAILED"),
        Err(_) => {
            let _ = group.stop();
            let _ = child.start_kill();
            Err("TIMEOUT")
        }
    }
}

/// `agy login --status` の読み方。0＝済み、1＝まだ。ほかは分からない（未ログインと言い切らない）。
fn login_state(code: Result<Option<i32>, &'static str>) -> Option<bool> {
    match code {
        Ok(Some(0)) => Some(true),
        Ok(Some(1)) => Some(false),
        _ => None,
    }
}

/// Antigravity にログイン済みか。
pub(crate) async fn signed_in() -> Option<bool> {
    login_state(run_quietly(antigravity::command(&["login", "--status"]), STATUS_WAIT).await)
}

/// 手元の作業場所に依存しない照会専用。ログイン操作は行わない。
pub(crate) async fn signed_in_at(dir: &std::path::Path) -> Option<bool> {
    let mut cmd = antigravity::command(&["login", "--status"]);
    cmd.current_dir(dir).env("BROWSER","none").env("DO_NOT_TRACK","1");
    login_state(run_quietly(cmd, STATUS_WAIT).await)
}

#[derive(Serialize)]
pub(crate) struct AntigravityStatus {
    installed: bool,
    version: Option<String>,
    /// null は「分からない」。
    logged_in: Option<bool>,
}

#[tauri::command]
pub(crate) async fn antigravity_status() -> Result<AntigravityStatus, String> {
    let version = match status_output(&mut antigravity::command(&["--version"])).await? {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout).trim().to_owned(),
        _ => return Ok(AntigravityStatus { installed: false, version: None, logged_in: None }),
    };
    Ok(AntigravityStatus { installed: true, version: Some(version), logged_in: signed_in().await })
}

// 画面へ送るのは、どの操作の知らせかと結果だけ。リンクや出力の行は送らない。
fn opened_event(id: &Option<String>) -> serde_json::Value {
    serde_json::json!({ "id": id })
}
fn done_event(id: &Option<String>, success: bool) -> serde_json::Value {
    serde_json::json!({ "id": id, "success": success })
}

/// ブラウザーは CLI が開く（`agy login --help`。UNICREW は開かない＝二重に開かない）。
#[tauri::command]
pub(crate) async fn start_antigravity_login(app: AppHandle, attempt_id: Option<String>) -> Result<(), String> {
    let mut cmd = antigravity::command(&["login"]);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    // UNICREW を閉じたら CLI も終わる。CLI が開いたブラウザーは閉じない。
    #[cfg(windows)]
    let (mut child, group) = ProcessGroup::alone(&mut cmd).map_err(|_| "FAILED")?;
    #[cfg(not(windows))]
    let mut child = cmd.spawn().map_err(|_| "FAILED")?;
    let _ = app.emit("antigravity_login:browser_opened", opened_event(&attempt_id));
    tauri::async_runtime::spawn(async move {
        #[cfg(windows)]
        let _group = group;
        // 入力を閉じると、貼り付けを待つ CLI が終わることがある。終わるまで持っておく。
        let _input = child.stdin.take();
        if tokio::time::timeout(LOGIN_WAIT, child.wait()).await.is_err() {
            let _ = child.start_kill();
            let _ = child.wait().await;
        }
        // 終了コードではなく、今ログインしているかで決める。
        let success = signed_in().await == Some(true);
        let _ = app.emit("antigravity_login:done", done_event(&attempt_id, success));
    });
    Ok(())
}

/// ログアウトの命令。確かめた物だけを書く（3つとも `logout --help` で確認）。
/// いまの Kimi Code に `kimi logout` は無い（画面の中の /logout だけ）。
/// 画面に出す AI は lib/provider-registry.ts の canLogout（試験で突き合わせている）。
fn logout_command(provider: &str) -> Option<Command> {
    Some(match provider {
        "antigravity" => antigravity::command(&["logout"]),
        "grok" => logout("grok"),
        // codex-acp は Codex と同じログインを使う。
        "codex-acp" => logout("codex"),
        _ => return None,
    })
}

fn logout(program: &str) -> Command {
    let mut cmd = build_silent_command(program);
    cmd.arg("logout");
    cmd
}

/// ログアウトすると、CLI が代わりに使い始める API キーの環境変数。確かめた物だけを書く。
/// - grok：説明書に「ログインが優先。キーに戻すには grok logout」とあり、キーだけで会話を開けた（2026-12-15 実測）
/// - codex-acp・kimi：ログインが無いと、キーがあっても会話を開かない（同日 確認）
///   昔の名前 GROK_CODE_XAI_API_KEY も同じ鍵として読む（Grok の説明書 11-custom-models.md）
fn fallback_keys(provider: &str) -> &'static [&'static str] {
    if provider == "grok" { &["XAI_API_KEY", "GROK_CODE_XAI_API_KEY"] } else { &[] }
}

/// 鍵は有無だけを見る。値はどこにも渡さない。
#[tauri::command]
pub(crate) fn provider_key_present(provider: String) -> bool {
    fallback_keys(&provider).iter().any(|name| std::env::var_os(name).is_some_and(|v| !v.is_empty()))
}

/// 同じログインで作業中の AI があるか。
fn in_use(sessions: &HashMap<String, Arc<AgentSession>>, provider: &str) -> bool {
    sessions.values().any(|s| {
        s.busy() && (s.provider == provider || (provider == "codex-acp" && s.provider == "codex"))
    })
}

#[tauri::command]
pub(crate) async fn provider_logout(state: State<'_, AgentState>, provider: String) -> Result<(), String> {
    let cmd = logout_command(&provider).ok_or("UNSUPPORTED")?;
    if in_use(&*state.sessions.lock().await, &provider) {
        return Err("BUSY".into());
    }
    if provider == "codex-acp" { crate::providers::codex::login_changed(); }
    let result = run_quietly(cmd, LOGOUT_WAIT).await;
    if provider == "codex-acp" { crate::providers::codex::login_changed(); }
    match result? {
        Some(0) => Ok(()),
        _ => Err("FAILED".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::types::ProviderError;
    use std::sync::atomic::{AtomicBool, Ordering};

    struct Idle;
    #[async_trait::async_trait]
    impl crate::providers::SessionHandle for Idle {
        async fn send_user_message(&mut self, _: &str) -> Result<(), ProviderError> { Ok(()) }
        async fn send_permission_response(&mut self, _: &str, _: &str) -> Result<(), ProviderError> { Ok(()) }
        async fn stop(&mut self) -> Result<(), ProviderError> { Ok(()) }
    }

    fn session(provider: &str, working: bool) -> HashMap<String, Arc<AgentSession>> {
        HashMap::from([("s".to_owned(), Arc::new(AgentSession {
            profile_id: None,
            may_compact: false,
            asks: false,
            provider: provider.into(),
            local_tools: None,
            mcp_apps: None,
            control: crate::agent_session::Control::new("main".into(), Box::new(Idle)),
            span: tokio::sync::Mutex::new(None),
            folder: None,
            working: Arc::new(AtomicBool::new(working)),
        }))])
    }

    /// 試験の本体をもう一度起動して、決まった終わり方をする CLI の代わりにする。
    fn stand_in(args: &[&str]) -> Command {
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.args(args);
        cmd
    }

    #[test]
    #[ignore = "ほかの試験が、終わらない CLI の代わりに起動する"]
    fn never_ends() {
        std::thread::sleep(Duration::from_secs(60));
    }

    #[tokio::test]
    async fn only_the_exit_code_is_read_and_a_hanging_cli_is_stopped() {
        let long = Duration::from_secs(30);
        assert_eq!(run_quietly(stand_in(&["--list"]), long).await, Ok(Some(0)));
        let refused = run_quietly(stand_in(&["--no-such-flag"]), long).await.unwrap();
        assert!(refused.is_some_and(|code| code != 0));
        assert_eq!(run_quietly(Command::new("unicrew-no-such-program"), long).await, Err("FAILED"));
        let started = std::time::Instant::now();
        let hang = stand_in(&["--ignored", "--exact", "provider_account::tests::never_ends"]);
        assert_eq!(run_quietly(hang, Duration::from_secs(1)).await, Err("TIMEOUT"));
        assert!(started.elapsed() < Duration::from_secs(20));
    }

    #[test]
    fn anything_but_0_and_1_is_unknown_not_signed_out() {
        assert_eq!(login_state(Ok(Some(0))), Some(true));
        assert_eq!(login_state(Ok(Some(1))), Some(false));
        for unknown in [Ok(Some(2)), Ok(None), Err("TIMEOUT"), Err("FAILED")] {
            assert_eq!(login_state(unknown), None);
        }
    }

    #[test]
    fn sign_in_events_carry_only_the_attempt_and_the_result() {
        let id = Some("a".to_owned());
        assert_eq!(opened_event(&id), serde_json::json!({"id":"a"}));
        assert_eq!(done_event(&id, false), serde_json::json!({"id":"a","success":false}));
    }

    #[test]
    fn unknown_names_start_nothing() {
        for name in ["", "codex", "codex; x", "claude", "gemini", "goose", "kimi", "Grok", "grok logout"] {
            assert!(logout_command(name).is_none(), "{name}");
        }
        for name in ["antigravity", "grok", "codex-acp"] {
            let cmd = logout_command(name).unwrap();
            assert_eq!(cmd.as_std().get_args().collect::<Vec<_>>(), ["logout"], "{name}");
        }
        let cmd = logout_command("antigravity").unwrap();
        assert!(cmd.as_std().get_envs().any(|e| e == ("GEMINI_API_KEY".as_ref(), None)));
    }

    #[test]
    fn only_grok_falls_back_to_a_paid_key() {
        assert_eq!(fallback_keys("grok"), ["XAI_API_KEY", "GROK_CODE_XAI_API_KEY"]);
        for name in ["codex-acp", "codex", "kimi", "antigravity", ""] {
            assert!(fallback_keys(name).is_empty(), "{name}");
        }
        // 試験の環境に鍵があっても無くても、答えは有無だけ。
        let there = |name| std::env::var_os(name).is_some_and(|v| !v.is_empty());
        assert_eq!(provider_key_present("grok".into()), there("XAI_API_KEY") || there("GROK_CODE_XAI_API_KEY"));
        assert!(!provider_key_present("kimi".into()));
    }

    #[test]
    fn a_working_ai_keeps_its_sign_in() {
        assert!(in_use(&session("grok", true), "grok"));
        assert!(!in_use(&session("grok", false), "grok"), "手が空いていれば押せる");
        assert!(!in_use(&session("claude", true), "grok"), "関係のない AI は止めない");
        // Codex と Codex-ACP は同じログイン。
        assert!(in_use(&session("codex", true), "codex-acp"));
        assert!(in_use(&session("codex-acp", true), "codex-acp"));
        let sessions = session("kimi", false);
        sessions["s"].working.store(true, Ordering::Release);
        assert!(in_use(&sessions, "kimi"));
    }

    /// ログインの CLI が開いたブラウザーは、CLI が終わっても・止めても閉じない。
    #[cfg(windows)]
    #[tokio::test]
    async fn the_browser_outlives_the_sign_in_cli() {
        async fn inside(launch: fn(&mut Command) -> std::io::Result<(tokio::process::Child, ProcessGroup)>) -> u32 {
            let mut cmd = Command::new("cmd.exe");
            cmd.args(["/d", "/q", "/c", "cmd.exe", "/d", "/q", "/k"])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            let (mut child, group) = launch(&mut cmd).unwrap();
            let input = child.stdin.take();
            tokio::time::sleep(Duration::from_secs(1)).await;
            let count = group.active().unwrap();
            drop(input);
            let _ = tokio::time::timeout(Duration::from_secs(5), child.wait()).await;
            count
        }
        assert!(inside(ProcessGroup::task).await >= 2);
        assert_eq!(inside(ProcessGroup::alone).await, 1);
    }
}
