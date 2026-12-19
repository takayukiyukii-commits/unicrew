//! Gemini CLI driver。
//!
//! Google 公式 `gemini`（@google/gemini-cli）を subprocess として呼ぶ。
//!
//! 実装方針:
//!  - 依頼ごとに `gemini -p ... --output-format stream-json` を起動する。
//!  - 利用者の発言やツールの中身を返信として表示せず、最後の集計だけを使用量に渡す。
//!  - 永続セッションは gemini-cli の checkpoint 機能を使わず、
//!    ハンドル内に "ユーザー発言/応答" の履歴を保持して毎ターン丸ごと渡し直す
//!    （gemini-cli 側がstatelessなため）
//!
//! ToS / 認証:
//!  - サブスクモード: gemini-cli が `~/.config/google/...` 等の認証を握る前提で env 干渉しない
//!  - APIキー: `GEMINI_API_KEY` を env で渡す
//!
use crate::providers::types::{NormalizedEvent, ProviderError, SpawnOpts};
use crate::providers::{CliProvider, Running, SessionHandle};
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::{oneshot, Mutex};

/// 画面なしで起動すると、依頼を読む前に決まった終了コードで終わることがある（gemini-cli 0.41.2 と 0.73.0 の packages/core/src/utils/errors.ts）。
/// 画面が次にすることを案内するための印（lib/office/agent-failure.ts と同じ文字）に直す。
fn refused(code: Option<i32>) -> Option<&'static str> {
    match code? {
        // FatalAuthenticationError：ログインも API キーも無い
        41 => Some("gemini_login_error"),
        // FatalUntrustedWorkspaceError：作業フォルダをまだ信頼していない。
        // 代わりに信頼する指定（--skip-trust など）は付けない。フォルダの中の設定や道具が勝手に動くため。
        55 => Some("gemini_untrusted_error"),
        _ => None,
    }
}

/// プランモードの決まり。利用者が「常に許可」にした編集やコマンドは、--approval-mode では止まらない
/// （gemini-cli 0.41.2 の判定の部品で確認）。管理者用の段で渡すと、利用者の許可より優先される。
const PLAN_RULES: &str = include_str!("gemini_plan.toml");

/// 会社などが PC に置いた決まりがあると、Gemini CLI は --admin-policy を読まない。読み取り専用を確かめられないので始めない。
fn managed_rules(dir: &std::path::Path) -> bool {
    match std::fs::read_dir(dir) {
        Ok(files) => files.flatten().any(|file| file.file_name().to_string_lossy().ends_with(".toml")),
        Err(error) => error.kind() != std::io::ErrorKind::NotFound,
    }
}

/// 会社の設定ファイルが別の場所の決まりを指しているときも、--admin-policy を渡すと読まれなくなる。
fn managed_elsewhere(dir: &std::path::Path) -> bool {
    // 空の一覧は、決まりが無いのと同じ。注釈つきなどで読み解けない設定は、名前があれば「ある」とみなす。
    fn named(value: &serde_json::Value) -> bool {
        match value {
            serde_json::Value::Object(map) => map.iter().any(|(key, value)| match (key.as_str(), value) {
                ("adminPolicyPaths", serde_json::Value::Array(paths)) => !paths.is_empty(),
                ("adminPolicyPaths", value) => !value.is_null(),
                (_, value) => named(value),
            }),
            serde_json::Value::Array(rows) => rows.iter().any(named),
            _ => false,
        }
    }
    ["settings.json", "system-defaults.json"].iter().any(|name| match std::fs::read(dir.join(name)) {
        Ok(text) => match serde_json::from_slice(&text) {
            Ok(value) => named(&value),
            Err(_) => text.windows(16).any(|part| part == b"adminPolicyPaths"),
        },
        Err(error) => error.kind() != std::io::ErrorKind::NotFound,
    })
}

/// 会社などが PC に置いた決まりがあるか。会話を開いたあとに配られることもあるので、依頼のたびに見る。
fn managed() -> bool {
    let shared = if cfg!(windows) {
        r"C:\ProgramData\gemini-cli"
    } else if cfg!(target_os = "macos") {
        "/Library/Application Support/GeminiCli"
    } else {
        "/etc/gemini-cli"
    };
    // 置き場を変える指定があるときは、どこを読むか確かめられない。
    let shared = std::path::Path::new(shared);
    managed_rules(&shared.join("policies")) || managed_elsewhere(shared) ||
        ["GEMINI_CLI_SYSTEM_SETTINGS_PATH", "GEMINI_CLI_SYSTEM_DEFAULTS_PATH"].iter().any(|name| std::env::var_os(name).is_some())
}

/// --admin-policy を知らない古い版は、使い方の誤りとして標準エラーに指定の名前を出して終わる。文は残さず、あったかだけを見る。
async fn note_unknown_flag(mut from: impl tokio::io::AsyncRead + Unpin, seen: &std::sync::atomic::AtomicBool) -> std::io::Result<()> {
    let (mut text, mut part) = (Vec::new(), [0; 4096]);
    loop {
        let size = tokio::io::AsyncReadExt::read(&mut from, &mut part).await?;
        if size == 0 { return Ok(()); }
        text.extend_from_slice(&part[..size]);
        if String::from_utf8_lossy(&text).lines().any(|line| line.contains("Unknown argument") && line.contains("admin-policy")) {
            seen.store(true, std::sync::atomic::Ordering::Release);
        }
        // 区切りをまたぐ分だけ残す。
        if text.len() > 8192 { text.drain(..text.len() - 1024); }
    }
}

fn plan_rules() -> Result<tempfile::TempDir, ProviderError> {
    let unavailable = || ProviderError::Session("ACP_PERMISSION_UNAVAILABLE".into());
    if managed() {
        return Err(unavailable());
    }
    let dir = tempfile::Builder::new().prefix("unicrew-gemini-").tempdir().map_err(|_| unavailable())?;
    std::fs::write(dir.path().join("plan.toml"), PLAN_RULES).map_err(|_| unavailable())?;
    Ok(dir)
}

pub struct GeminiProvider;

impl GeminiProvider {
    pub fn new() -> Self {
        Self
    }
}

#[async_trait::async_trait]
impl CliProvider for GeminiProvider {
    fn id(&self) -> &'static str {
        "gemini"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        if opts.permission_mode == super::types::PermissionMode::Ask {
            return super::acp_transport::interactive::start("gemini", opts, event_sender).await;
        }
        let plan_rules = (opts.permission_mode == super::types::PermissionMode::Plan)
            .then(plan_rules)
            .transpose()?;
        // 対話せずに動く場合は、依頼ごとに起動する。
        let _ = event_sender.send(NormalizedEvent::Ready {
            session_id: opts.session_id.clone(),
        });
        Ok(Box::new(GeminiSessionHandle {
            session_id: opts.session_id,
            workspace: opts.workspace,
            model: opts.model,
            system_prompt: opts.system_prompt,
            plan_rules,
            history: Arc::new(Mutex::new(Vec::new())),
            event_sender,
            stopped: false,
            unconfirmed: false,
            running: None,
        }))
    }
}

pub struct GeminiSessionHandle {
    session_id: String,
    workspace: Option<String>,
    model: String,
    system_prompt: String,
    /// プランモードで渡す決まりの置き場。会話が終わると消える。
    plan_rules: Option<tempfile::TempDir>,
    /// (user, assistant) ペアの履歴。毎ターン丸ごと再送する。
    history: Arc<Mutex<Vec<(String, String)>>>,
    event_sender: UnboundedSender<NormalizedEvent>,
    stopped: bool,
    unconfirmed: bool,
    // 起動ごとに停止の宛先を分ける。終了した依頼が次のプロセスを回収しない。
    running: Option<(oneshot::Sender<()>, tokio::task::JoinHandle<Result<(), ProviderError>>)>,
}

#[derive(Default)]
struct GeminiTurn {
    answer: String,
    status: Option<bool>,
    usage: Option<serde_json::Value>,
    invalid: bool,
    failed: bool,
}

impl GeminiTurn {
    fn line(&mut self, line: &str) -> Option<String> {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
            // 起動時の案内は返信に混ぜず、途中で切れた JSON は成功扱いしない。
            self.invalid |= line.trim_start().starts_with('{');
            return None;
        };
        match value["type"].as_str()? {
            "message" if value["role"] == "assistant" => {
                let Some(text) = value["content"].as_str() else {
                    self.invalid = true;
                    return None;
                };
                if self.status.is_some() {
                    self.invalid = true;
                    return None;
                }
                self.answer.push_str(text);
                return Some(text.to_owned());
            }
            // 回数上限などで中断しても、CLI が最後に success を出すことがある。
            "error"
                if value["severity"] != "warning"
                    || value["message"] == "Loop detected, stopping execution" =>
            {
                self.failed = true
            }
            "tool_result" if value["error"]["type"] == "stop_execution" => self.failed = true,
            "result" if self.status.is_none() => {
                self.status = Some(value["status"] == "success");
                self.usage = super::prompt_usage::gemini(&value["stats"]);
            }
            "result" => self.invalid = true,
            _ => {}
        }
        None
    }

    fn subtype(&self, exit_ok: bool) -> &'static str {
        if self.invalid || self.status.is_none() {
            "gemini_stream_error"
        } else if self.failed || !exit_ok || self.status != Some(true) {
            "gemini_run_error"
        } else if self.answer.trim().is_empty() {
            "gemini_empty_error"
        } else {
            "success"
        }
    }
}

impl GeminiSessionHandle {
    // 通信を終えたことと、起動した処理が終了したことを分ける。
    async fn finish(&mut self, stop: bool) -> Result<(), ProviderError> {
        if let Some((cancel, task)) = self.running.as_ref() {
            if !stop && !cancel.is_closed() && !task.is_finished() {
                return Err(ProviderError::Session("Gemini は前の依頼に回答中です。".into()));
            }
        }
        if let Some((cancel, task)) = self.running.take() {
            if stop {
                let _ = cancel.send(());
            }
            self.unconfirmed = true;
            task.await.map_err(|e| ProviderError::Session(e.to_string()))??;
            self.unconfirmed = false;
        }
        if self.unconfirmed {
            return Err(ProviderError::Session("Gemini の終了を確認できませんでした。".into()));
        }
        Ok(())
    }

    /// gemini-cli に渡す最終プロンプトを構築する。
    /// system_prompt + 過去履歴 + 今回のユーザー発言をプレーンテキストで合成。
    async fn build_full_prompt(&self, user_text: &str) -> String {
        let history = self.history.lock().await;
        let mut out = String::new();
        if !self.system_prompt.is_empty() {
            out.push_str("# システム指示\n");
            out.push_str(&self.system_prompt);
            out.push_str("\n\n");
        }
        for (i, (user, assistant)) in history.iter().enumerate() {
            out.push_str(&format!("## ターン{} ユーザー\n{}\n\n", i + 1, user));
            out.push_str(&format!(
                "## ターン{} あなたの回答\n{}\n\n",
                i + 1,
                assistant
            ));
        }
        out.push_str("## 今回のユーザーからの依頼\n");
        out.push_str(user_text);
        out
    }

    fn launch(
        &mut self,
        mut cmd: tokio::process::Command,
        text: &str,
        full_prompt: String,
    ) -> Result<(), ProviderError> {
        // stdin で本文を流す → close（drop で EOF）
        cmd.stdin(Stdio::piped());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        let mut running = Running::request(&mut cmd).map_err(|e| {
            ProviderError::SpawnFailed(format!(
                "gemini CLI を起動できませんでした（インストール / PATH を確認してください）: {}",
                e
            ))
        })?;

        let mut stdin = running
            .child
            .stdin
            .take()
            .ok_or_else(|| ProviderError::Session("Gemini に依頼を渡せませんでした。".into()))?;
        let stdout = running
            .child
            .stdout
            .take()
            .ok_or_else(|| ProviderError::Session("Gemini の返信を読めませんでした。".into()))?;
        let mut stderr = running.child.stderr.take().ok_or_else(|| {
            ProviderError::Session("Gemini の実行結果を読めませんでした。".into())
        })?;
        let (cancel, mut cancelled) = oneshot::channel();
        let session_id = self.session_id.clone();
        let sender = self.event_sender.clone();
        let history = Arc::clone(&self.history);
        let question = text.to_owned();
        let worker = tokio::spawn(async move {
            let mut turn = GeminiTurn::default();
            let completed = running.completed.clone();
            let write = async move {
                stdin.write_all(full_prompt.as_bytes()).await?;
                stdin.shutdown().await
            };
            let read = async {
                let mut lines = BufReader::new(stdout).lines();
                while let Some(line) = lines.next_line().await? {
                    let text = turn.line(&line);
                    if turn.status.is_some() {
                        completed.store(true, std::sync::atomic::Ordering::Release);
                    }
                    if let Some(text) = text {
                        sender
                            .send(NormalizedEvent::AssistantText {
                                session_id: session_id.clone(),
                                text,
                            })
                            .map_err(|_| std::io::Error::from(std::io::ErrorKind::BrokenPipe))?;
                    }
                }
                Ok::<_, std::io::Error>(())
            };
            // 標準エラーには環境依存の診断も流れる。本文や履歴に入れず、
            // 返信の終了通知とプロセスの終了結果を両方確認して一度だけ完了を伝える。
            let outdated = std::sync::atomic::AtomicBool::new(false);
            let refused = |code: Option<i32>| refused(code).or_else(|| (code == Some(1) &&
                outdated.load(std::sync::atomic::Ordering::Acquire)).then_some("gemini_update_error"));
            let result = tokio::select! {
                biased;
                _ = &mut cancelled => {
                    return running.stop().await;
                }
                result = async {
                    tokio::try_join!(write, read, note_unknown_flag(&mut stderr, &outdated), running.child.wait())
                } => result,
            };
            let mut ended = Ok(());
            let subtype = match result {
                Ok((_, _, _, status)) => refused(status.code()).unwrap_or_else(|| turn.subtype(status.success())),
                Err(err) => {
                    // 依頼を読まずに終わると、終了より先に書き込みが切れることがある。終わり方を少しだけ待って見る。
                    let exit = tokio::time::timeout(std::time::Duration::from_secs(2), async {
                        let _ = note_unknown_flag(&mut stderr, &outdated).await;
                        running.child.wait().await
                    }).await;
                    if let Some(mark) = exit.ok().and_then(Result::ok).and_then(|status| refused(status.code())) {
                        mark
                    } else {
                        eprintln!(
                            "[unicrew/gemini] 入出力を完了できませんでした ({:?})",
                            err.kind()
                        );
                        ended = running.stop().await;
                        "gemini_io_error"
                    }
                }
            };
            let mut saved = history.lock().await;
            if cancelled.try_recv() != Err(oneshot::error::TryRecvError::Empty) {
                return ended;
            }
            drop(cancelled);
            if subtype == "success" {
                saved.push((question, turn.answer));
            }
            let _ = sender.send(NormalizedEvent::Result {
                session_id,
                subtype: subtype.into(),
                cost_usd: None,
                usage: turn.usage,
            });
            ended
        });
        self.running = Some((cancel, worker));

        Ok(())
    }
}

#[async_trait::async_trait]
impl SessionHandle for GeminiSessionHandle {
    async fn send_user_message(&mut self, text: &str) -> Result<(), ProviderError> {
        if self.stopped {
            return Ok(());
        }

        self.finish(false).await?;
        let full_prompt = self.build_full_prompt(text).await;
        let mut cmd = crate::build_silent_command("gemini");
        // Windows の gemini.cmd へ multi-line 引数を渡すと、Rust 1.77+ が CVE-2024-24576
        // 対策で改行入りの引数を弾く（"batch file arguments are invalid"）。
        // Gemini CLI は `-p` arg を stdin 入力に追記する仕様（"Appended to input on stdin"）なので、
        // 本文は全て stdin に流し、`-p` には短い placeholder を置く。
        // 履歴は UNICREW 側が握って毎ターン丸ごと再送する。
        cmd.arg("-p")
            .arg("(prompt provided via stdin above)")
            .args(["--output-format", "stream-json"]);
        if self.plan_rules.is_some() && managed() {
            return Err(ProviderError::Session("ACP_PERMISSION_UNAVAILABLE".into()));
        }
        if let Some(rules) = &self.plan_rules {
            // 対話しない起動では、確認の要る道具が使われない。さらに読む・探す以外を、利用者の許可があっても断る。
            // この指定を知らない古い版は、依頼を読む前に使い方の誤りとして終わる。
            cmd.args(["--approval-mode", "default", "--admin-policy"])
                .arg(rules.path().join("plan.toml"));
        }
        if !self.model.is_empty() {
            cmd.arg("-m").arg(&self.model);
        }
        if let Some(ws) = &self.workspace {
            cmd.current_dir(ws);
        }

        // 認証は gemini-cli に任せる。本人が環境変数に置いた GEMINI_API_KEY もそのまま使わせる
        // （設定画面が「環境変数で使える」と案内しているため。UNICREW は値を読まない）。
        self.launch(cmd, text, full_prompt)
    }

    async fn send_permission_response(
        &mut self,
        _request_id: &str,
        _decision: &str,
    ) -> Result<(), ProviderError> {
        // gemini -p モードはツール許可UIを出さない（許可フローなし）
        Ok(())
    }

    async fn stop(&mut self) -> Result<(), ProviderError> {
        self.stopped = true;
        self.finish(true).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_rules_deny_everything_but_reading_and_yield_to_a_managed_pc() {
        let rules: toml::Value = toml::from_str(PLAN_RULES).unwrap();
        let rules = rules["rule"].as_array().unwrap();
        let number = |row: &toml::Value| row["priority"].as_integer().unwrap();
        assert_eq!((rules[0]["toolName"].as_str(), rules[0]["decision"].as_str()), (Some("*"), Some("deny")));
        assert!(rules.len() == 2 && number(&rules[1]) > number(&rules[0]));
        // 片方のモードだけの決まりにしない。途中で別のモードに移っても効く。
        assert!(rules.iter().all(|row| row.get("modes").is_none() && row.get("interactive").is_none()));
        let open = rules[1]["toolName"].as_array().unwrap();
        for name in ["write_file", "replace", "run_shell_command", "save_memory", "web_fetch", "invoke_agent", "exit_plan_mode", "*"] {
            assert!(open.iter().all(|allowed| allowed.as_str() != Some(name)), "{name}");
        }
        let dir = tempfile::tempdir().unwrap();
        assert!(!managed_rules(&dir.path().join("none")) && !managed_rules(dir.path()));
        std::fs::write(dir.path().join("company.toml"), "").unwrap();
        assert!(managed_rules(dir.path()));
        assert!(!managed_elsewhere(dir.path()));
        std::fs::write(dir.path().join("settings.json"), r#"{"ui":{"theme":"dark"}}"#).unwrap();
        assert!(!managed_elsewhere(dir.path()));
        std::fs::write(dir.path().join("settings.json"), r#"{"adminPolicyPaths":[],"ui":{"theme":"dark"}}"#).unwrap();
        assert!(!managed_elsewhere(dir.path()), "空の一覧では止めない");
        std::fs::write(dir.path().join("system-defaults.json"), "{\n // 会社の決まり\n \"adminPolicyPaths\": [\"X:/policy.toml\"]\n}").unwrap();
        assert!(managed_elsewhere(dir.path()), "読み解けない設定は、名前があれば止める");
        std::fs::remove_file(dir.path().join("system-defaults.json")).unwrap();
        std::fs::write(dir.path().join("settings.json"), r#"{"adminPolicyPaths":["X:/policy.toml"]}"#).unwrap();
        assert!(managed_elsewhere(dir.path()));
    }

    #[test]
    fn only_assistant_text_is_streamed_and_remembered() {
        let mut turn = GeminiTurn::default();
        let lines = [
            "準備中",
            r#"{"type":"init","session_id":"local"}"#,
            r#"{"type":"message","role":"user","content":"依頼"}"#,
            r#"{"type":"tool_result","content":"読み取り結果"}"#,
            r#"{"type":"message","role":"assistant","content":"前半","delta":true}"#,
            r#"{"type":"message","role":"assistant","content":"\n後半","delta":true}"#,
            r#"{"type":"result","status":"success","stats":{"input_tokens":80,"cached":10,"output_tokens":4}}"#,
        ];
        let streamed = lines
            .iter()
            .filter_map(|line| turn.line(line))
            .collect::<String>();
        assert_eq!(streamed, "前半\n後半");
        assert_eq!(turn.answer, streamed);
        assert_eq!(turn.subtype(true), "success");
        assert_eq!(turn.subtype(false), "gemini_run_error");
        assert_eq!(
            turn.usage.unwrap(),
            serde_json::json!({
                "input_tokens":80,"cached_input_tokens":10,"output_tokens":4
            })
        );
    }

    #[test]
    fn earlier_error_is_not_erased_by_final_success() {
        for (severity, expected) in [("error", "gemini_run_error"), ("warning", "success")] {
            let mut turn = GeminiTurn::default();
            turn.line(r#"{"type":"message","role":"assistant","content":"途中"}"#);
            turn.line(&serde_json::json!({"type":"error","severity":severity}).to_string());
            turn.line(r#"{"type":"result","status":"success","stats":{"input_tokens":5,"output_tokens":2}}"#);
            assert_eq!(turn.subtype(true), expected);
            assert_eq!(turn.usage.unwrap()["input_tokens"], 5);
        }
    }

    #[test]
    fn explicit_stops_are_different_from_recoverable_warnings() {
        for (line, expected) in [
            (
                r#"{"type":"error","severity":"warning","message":"Loop detected, stopping execution"}"#,
                "gemini_run_error",
            ),
            (
                r#"{"type":"tool_result","error":{"type":"stop_execution"}}"#,
                "gemini_run_error",
            ),
            (
                r#"{"type":"tool_result","error":{"type":"TOOL_EXECUTION_ERROR"}}"#,
                "success",
            ),
        ] {
            let mut turn = GeminiTurn::default();
            turn.line(r#"{"type":"message","role":"assistant","content":"途中"}"#);
            turn.line(line);
            turn.line(r#"{"type":"result","status":"success"}"#);
            assert_eq!(turn.subtype(true), expected);
        }
    }

    #[test]
    fn incomplete_failed_or_ambiguous_streams_do_not_succeed() {
        let mut turn = GeminiTurn::default();
        let done = r#"{"type":"result","status":"success"}"#;
        turn.line(done);
        assert_eq!(turn.subtype(true), "gemini_empty_error");
        assert!(turn.usage.is_none());
        for line in ["", "{", r#"{"type":"result","status":"error"}"#, done] {
            let mut turn = GeminiTurn::default();
            turn.line(r#"{"type":"message","role":"assistant","content":"途中"}"#);
            turn.line(line);
            if line == done || line == "{" {
                turn.line(done);
            }
            assert_ne!(turn.subtype(true), "success");
        }
    }

    // テスト実行ファイル自身に決まった応答を出させる。実際の Gemini は起動しない。
    #[test]
    fn local_reply_fixture() {
        let Ok(mode) = std::env::var("UNICREW_GEMINI_TEST_REPLY") else {
            return;
        };
        use std::io::{Read, Write};
        if mode == "old" {
            eprintln!("Unknown arguments: admin-policy, adminPolicy\nUsage: gemini [options]");
            std::process::exit(1);
        }
        if let Ok(code) = mode.parse::<i32>() {
            eprintln!("始める前に終わるときの診断、画面に出さない");
            std::process::exit(code);
        }
        let mut text = String::new();
        std::io::stdin().read_to_string(&mut text).unwrap();
        assert!(text.ends_with("試験の依頼"));
        eprintln!("準備中の診断、本文に混ぜない");
        println!();
        println!(
            "{}",
            r#"{"type":"message","role":"user","content":"入力の控え"}"#
        );
        println!(
            "{}",
            r#"{"type":"message","role":"assistant","content":"試験の返信","delta":true}"#
        );
        std::io::stdout().flush().unwrap();
        if mode == "wait" {
            std::thread::sleep(std::time::Duration::from_secs(15));
        }
        if mode == "error" {
            println!(
                "{}",
                r#"{"type":"error","severity":"error","message":"途中で停止"}"#
            );
        }
        println!(
            "{}",
            r#"{"type":"result","status":"success","stats":{"input_tokens":80,"output_tokens":7,"cached":30}}"#
        );
    }

    #[tokio::test]
    async fn a_failed_exit_cannot_be_retried_as_success() {
        let (cancel, requested) = oneshot::channel();
        let (tx, _) = tokio::sync::mpsc::unbounded_channel();
        let mut session = GeminiSessionHandle {
            session_id: "test".into(),
            workspace: None, model: String::new(),
            plan_rules: None,
            system_prompt: String::new(), history: Default::default(),
            event_sender: tx, stopped: false, unconfirmed: false,
            running: Some((cancel, tokio::spawn(async move {
                requested.await.unwrap();
                Err(ProviderError::Session("試験".into()))
            }))),
        };
        assert!(session.finish(false).await.is_err());
        assert!(session.stop().await.is_err());
        assert!(session.stop().await.is_err());
    }

    #[tokio::test]
    async fn an_early_exit_is_told_apart_even_when_the_request_is_not_read() {
        use tokio::time::{timeout, Duration};
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let mut session = GeminiSessionHandle {
            session_id: "test".into(),
            workspace: None,
            model: String::new(),
            system_prompt: String::new(),
            plan_rules: None,
            history: Default::default(),
            event_sender: tx,
            stopped: false,
            unconfirmed: false,
            running: None,
        };
        // 長い依頼は受け皿に入りきらず、書き込みの途中で相手が終わる。
        for (code, long, expected) in [
            ("55", false, &["gemini_untrusted_error"][..]),
            ("55", true, &["gemini_untrusted_error"]),
            ("41", false, &["gemini_login_error"]),
            ("41", true, &["gemini_login_error"]),
            ("1", false, &["gemini_stream_error", "gemini_io_error"]),
            ("1", true, &["gemini_io_error"]),
            ("old", false, &["gemini_update_error"]),
            ("old", true, &["gemini_update_error"]),
        ] {
            let mut cmd = tokio::process::Command::new(std::env::current_exe().unwrap());
            cmd.args(["--exact", "providers::gemini::tests::local_reply_fixture", "--nocapture"])
                .env("UNICREW_GEMINI_TEST_REPLY", code);
            let prompt = "試験の依頼".repeat(if long { 200_000 } else { 1 });
            session.launch(cmd, "試験の依頼", prompt).unwrap();
            let Some(NormalizedEvent::Result { subtype, usage: None, .. }) =
                timeout(Duration::from_secs(10), rx.recv()).await.unwrap()
            else {
                panic!()
            };
            assert!(expected.contains(&subtype.as_str()), "{code} {long} {subtype}");
            timeout(Duration::from_secs(5), async {
                while session.finish(false).await.is_err() {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
            assert!(rx.try_recv().is_err());
        }
        assert!(session.history.lock().await.is_empty());
    }

    #[tokio::test]
    async fn separate_cli_runs_send_one_result_and_retain_only_successful_history() {
        use tokio::time::{timeout, Duration};
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let mut session = GeminiSessionHandle {
            session_id: "test".into(),
            workspace: None,
            model: String::new(),
            system_prompt: String::new(),
            plan_rules: None,
            history: Default::default(),
            event_sender: tx,
            stopped: false,
            unconfirmed: false,
            running: None,
        };
        let limit = Duration::from_secs(5);
        for mode in ["success", "error", "wait"] {
            let mut cmd = tokio::process::Command::new(std::env::current_exe().unwrap());
            cmd.args([
                "--exact",
                "providers::gemini::tests::local_reply_fixture",
                "--nocapture",
            ])
            .env("UNICREW_GEMINI_TEST_REPLY", mode);
            let prompt = session.build_full_prompt("試験の依頼").await;
            assert_eq!(
                prompt.matches("試験の返信").count(),
                usize::from(mode != "success")
            );
            session.launch(cmd, "試験の依頼", prompt).unwrap();
            let Some(NormalizedEvent::AssistantText { text, .. }) =
                timeout(limit, rx.recv()).await.unwrap()
            else {
                panic!()
            };
            assert_eq!(text, "試験の返信");
            if mode == "wait" {
                timeout(limit, session.stop()).await.unwrap().unwrap();
                assert!(rx.try_recv().is_err());
                break;
            }
            let Some(NormalizedEvent::Result {
                subtype,
                usage: Some(usage),
                ..
            }) = timeout(limit, rx.recv()).await.unwrap()
            else {
                panic!()
            };
            assert_eq!(
                subtype,
                if mode == "success" {
                    "success"
                } else {
                    "gemini_run_error"
                }
            );
            assert_eq!(
                usage,
                serde_json::json!({"input_tokens":80,"output_tokens":7,"cached_input_tokens":30})
            );
        }
        assert_eq!(session.history.lock().await.len(), 1);
    }
}
