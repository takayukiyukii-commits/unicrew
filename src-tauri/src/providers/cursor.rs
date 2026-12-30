//! Cursor Agent CLI（`cursor-agent`）プロバイダ。
//!
//! ## 実測（2026-08-27・cursor-agent 2026.08.25-3e8eec8 / WSL Ubuntu）
//!
//! - 毎回確認とモデル取得には `cursor-agent acp` を使う。公式 CLI が提示した場合だけ
//!   `cursor_login` で認証を確かめる。以下はそれ以外の stream-json 経路の記録。
//! - `cursor-agent -p --output-format stream-json --trust` は NDJSON を吐く:
//!   ```text
//!   {"type":"system","subtype":"init","apiKeySource":"login","cwd":..,"session_id":..,"model":..}
//!   {"type":"user","message":{...}}
//!   {"type":"thinking","subtype":"delta","text":..}          // docs 未記載・実測で確認
//!   {"type":"assistant","message":{"content":[{"type":"text","text":".."}]}}
//!   {"type":"tool_call","subtype":"started","call_id":..,"tool_call":{"editToolCall":{"args":{..}}}}
//!   {"type":"tool_call","subtype":"completed","call_id":..,"tool_call":{"editToolCall":{"args":..,"result":{"success":{..}}}}}
//!   {"type":"result","subtype":"success","result":..,"session_id":..,"usage":{..}}
//!   ```
//! - 継続は `--resume <chatId>`（session_id を渡す。履歴は CLI 側が保持。実測で
//!   2ターン目の inputTokens が差分のみ＝79 だった）
//! - prompt は **stdin パイプ**で渡す（改行安全・実測済み）。`-p` は付けたまま
//! - 🚨 **Windows ネイティブバイナリが存在しない**（インストーラが Linux/Darwin 限定・
//!   ダウンロード URL も 403）。Windows では **WSL フォールバック**で
//!   `wsl.exe -d <利用者の WSL> -e bash -lc 'exec cursor-agent ...'` を起動する（cwd は wsl.exe が
//!   /mnt/<drive>/... に自動変換する。実測済み）
//!
//! ## 認証 / trust
//!
//! - 認証は CLI 側（`cursor-agent login` か env `CURSOR_API_KEY`）。UNICREW は持たない
//! - `--trust` を付ける: UNICREW 側で workspace は TrustPromptModal / pickWorkspaceWithTrust
//!   により承認済みのものしか渡ってこないため（未承認 dir では CLI が非対話で
//!   即エラー終了することを実測済み。--trust なしだと一切動かない）
//!
//! ## アーキテクチャ
//!
//! gemini.rs と同型の「1ターン=1プロセス」。ただし履歴は `--resume` で CLI 側に
//! 持たせる（gemini のような全文再送はしない）。

use crate::providers::types::{NormalizedEvent, PermissionMode, ProviderError, SpawnOpts};
use crate::providers::{CliProvider, Running, SessionHandle};
use serde_json::Value;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::Mutex;

pub struct CursorProvider;

impl CursorProvider {
    pub fn new() -> Self {
        Self
    }
}

/// 外部入力を引数に埋めてよいか検証する（英数と . _ - のみ）。
/// resume の chatId（UUID）・model 名が対象。シェル経由（WSL フォールバック）でも
/// 安全なトークンだけを通す。
fn is_safe_token(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// cursor-agent の起動コマンドを OS 別に組む。
///
/// - 非 Windows: `cursor-agent` を直接
/// - Windows: WSL フォールバック。`bash -lc 'exec ... "$@"' cursor-agent <args...>` 形式で
///   引数は "$@" 経由で渡す（シェル文字列に外部入力を埋め込まない）
pub(super) fn build_cursor_command(
    #[cfg(target_os = "windows")] distro: &str,
    extra_args: &[String],
) -> tokio::process::Command {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = crate::build_silent_command("wsl.exe");
        cmd.arg("-d").arg(distro);
        cmd.arg("-e").arg("bash").arg("-lc").arg(
            // login shell でも PATH に無い環境があるため ~/.local/bin をフォールバック
            r#"exec "$(command -v cursor-agent || echo "$HOME/.local/bin/cursor-agent")" "$@""#,
        );
        // bash -c の第1引数は $0。以降が "$@" に入る。
        cmd.arg("cursor-agent");
        for a in extra_args {
            cmd.arg(a);
        }
        cmd
    }
    #[cfg(not(target_os = "windows"))]
    {
        let mut cmd = crate::build_silent_command("cursor-agent");
        for a in extra_args {
            cmd.arg(a);
        }
        cmd
    }
}

/// WSL の中の Cursor の版。入っていなければ None。
///
/// 止まっている WSL は起きるまで数十秒かかることがある（実測31秒）。画面は3秒だけ待ち、間に合わなければ
/// 「確かめられない」を返す。調べるのは裏で続け、見つかったら覚えて次の確認に使う（そのたびに WSL を起こさない）。
#[cfg(target_os = "windows")]
pub async fn version_in_wsl() -> Result<Option<String>, String> {
    use std::sync::atomic::{AtomicBool, Ordering};
    static SEEN: std::sync::Mutex<Option<(String, String)>> = std::sync::Mutex::new(None);
    static LOOKING: AtomicBool = AtomicBool::new(false);
    let Ok(distro) = crate::wsl::wsl_user_distro().await else {
        return Ok(None);
    };
    let seen = SEEN.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some((_, version)) = seen.filter(|(at, _)| *at == distro) {
        return Ok(Some(version));
    }
    let late = || "PROVIDER_STATUS_TIMEOUT".to_string();
    if LOOKING.swap(true, Ordering::SeqCst) {
        return Err(late());
    }
    let looking = tokio::spawn(async move {
        let mut cmd = build_cursor_command(&distro, &["--version".into()]);
        cmd.stdin(Stdio::null()).kill_on_drop(true);
        let out = tokio::time::timeout(std::time::Duration::from_secs(120), cmd.output()).await;
        LOOKING.store(false, Ordering::SeqCst);
        let out = out.map_err(|_| "PROVIDER_STATUS_TIMEOUT".to_string())?.map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Ok(None);
        }
        let version = String::from_utf8_lossy(&out.stdout).trim().to_string();
        *SEEN.lock().unwrap_or_else(|e| e.into_inner()) = Some((distro, version.clone()));
        Ok(Some(version))
    });
    match tokio::time::timeout(std::time::Duration::from_secs(3), looking).await {
        Ok(done) => done.map_err(|e| e.to_string())?,
        Err(_) => Err(late()),
    }
}

/// Cursor の入力合計は再利用分と新たに保存した分を含む。
/// Claude のように足し直さないよう、内訳は合計に加算しない名前にそろえる。
fn cursor_usage(raw: &Value) -> Option<Value> {
    let fields = raw.as_object()?;
    let mut usage = serde_json::Map::new();
    for (key, normalized) in [
        ("inputTokens", "input_tokens"),
        ("outputTokens", "output_tokens"),
        ("cacheReadTokens", "cached_input_tokens"),
        ("cacheWriteTokens", "cache_write_tokens"),
    ] {
        // 同じ合計が異なる表記で届いても一度だけ数える。別の AI 用の加算項目は通さない。
        let number = |name: &str| fields.get(name).and_then(Value::as_u64);
        let count = number(key).or_else(|| number(normalized)).or_else(|| {
            if key == "cacheReadTokens" {
                number("cache_read_tokens")
            } else {
                None
            }
        });
        if let Some(n) = count {
            usage.insert(normalized.into(), Value::from(n));
        }
    }
    if !usage.contains_key("input_tokens") && !usage.contains_key("output_tokens") {
        return None;
    }
    Some(Value::Object(usage))
}

/// 1行の cursor stream-json を 0..n 個の NormalizedEvent に変換する（純関数・テスト対象）。
pub fn parse_cursor_line(session_id: &str, line: &str) -> Vec<NormalizedEvent> {
    let line = line.trim();
    if line.is_empty() {
        return vec![];
    }
    let v: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(_) => {
            // 認証エラー等は JSON でないプレーン行で出る（実測: "Error: Authentication required...")
            return vec![NormalizedEvent::Error {
                session_id: session_id.to_string(),
                message: line.to_string(),
            }];
        }
    };
    let ty = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
    match ty {
        "system" => {
            let mut out = vec![];
            if let Some(sid) = v.get("session_id").and_then(|s| s.as_str()) {
                if !sid.is_empty() {
                    out.push(NormalizedEvent::CliSessionId {
                        session_id: session_id.to_string(),
                        cli_session_id: sid.to_string(),
                        on_this_pc: false,
                   });
                }
            }
            out
        }
        "assistant" => {
            let mut text = String::new();
            if let Some(items) = v
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(|c| c.as_array())
            {
                for item in items {
                    if item.get("type").and_then(|t| t.as_str()) == Some("text") {
                        if let Some(t) = item.get("text").and_then(|t| t.as_str()) {
                            text.push_str(t);
                        }
                    }
                }
            }
            if text.is_empty() {
                vec![]
            } else {
                vec![NormalizedEvent::AssistantText {
                    session_id: session_id.to_string(),
                    text,
                }]
            }
        }
        // thinking はプレビューノイズになるので流さない（実測で delta/completed を確認）
        "thinking" => vec![],
        "tool_call" => {
            let subtype = v.get("subtype").and_then(|s| s.as_str()).unwrap_or("");
            let call_id = v
                .get("call_id")
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string();
            // tool_call オブジェクトの先頭キーがツール名（例: editToolCall / readToolCall）
            let tool_obj = v.get("tool_call").and_then(|t| t.as_object());
            let (tool_name, inner) = match tool_obj.and_then(|o| {
                o.iter()
                    .find(|(k, val)| k.ends_with("ToolCall") && val.is_object())
            }) {
                Some((k, val)) => (k.clone(), val.clone()),
                None => ("unknown".to_string(), Value::Null),
            };
            match subtype {
                "started" => vec![NormalizedEvent::ToolUse {
                    session_id: session_id.to_string(),
                    tool_use_id: call_id,
                    tool_name,
                    tool_input: inner.get("args").cloned().unwrap_or(Value::Null),
                }],
                "completed" => {
                    let result = inner.get("result").cloned().unwrap_or(Value::Null);
                    let is_error = !result
                        .as_object()
                        .map(|o| o.contains_key("success"))
                        .unwrap_or(false);
                    vec![NormalizedEvent::ToolResult {
                        session_id: session_id.to_string(),
                        tool_use_id: call_id,
                        is_error,
                        content: result,
                    }]
                }
                _ => vec![],
            }
        }
        "result" => {
            let subtype = v
                .get("subtype")
                .and_then(|s| s.as_str())
                .unwrap_or("success")
                .to_string();
            vec![NormalizedEvent::Result {
                session_id: session_id.to_string(),
                subtype,
                cost_usd: None,
                usage: v.get("usage").and_then(cursor_usage),
            }]
        }
        _ => vec![],
    }
}

#[async_trait::async_trait]
impl CliProvider for CursorProvider {
    fn id(&self) -> &'static str {
        "cursor"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        if opts.permission_mode == PermissionMode::Ask {
            return super::acp_transport::interactive::start("cursor", opts, event_sender).await;
        }
        // 対話せずに動く場合は、依頼ごとに起動する。
        let _ = event_sender.send(NormalizedEvent::Ready {
            session_id: opts.session_id.clone(),
        });
        Ok(Box::new(CursorSessionHandle {
            session_id: opts.session_id,
            workspace: opts.workspace,
            model: opts.model,
            system_prompt: opts.system_prompt,
            permission_mode: opts.permission_mode,
            // アプリ再起動をまたぐ再開: thread に保存された CLI session_id から始める
            cli_chat_id: Arc::new(Mutex::new(opts.resume_cli_session_id)),
            event_sender,
            stopped: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            running: Arc::new(Mutex::new(None)),
            turn: Arc::default(),
        }))
    }
}

pub struct CursorSessionHandle {
    session_id: String,
    workspace: Option<String>,
    model: String,
    system_prompt: String,
    permission_mode: PermissionMode,
    /// cursor-agent 側の chat id（system.init の session_id）。2ターン目以降 --resume に使う。
    cli_chat_id: Arc<Mutex<Option<String>>>,
    event_sender: UnboundedSender<NormalizedEvent>,
    /// 停止フラグ（監査R1: 停止後に stdout/stderr task からイベントが流れ続けるのを止める）
    stopped: Arc<std::sync::atomic::AtomicBool>,
    /// 実行中の cursor-agent（監査R1: stop() で実プロセスを kill できるよう保持する。
    /// --trust で走るため「停止したのにファイル操作が続く」を許さない）
    running: Arc<Mutex<Option<Running>>>,
    /// 何回目の依頼か。前の依頼の遅い終わりで、次の依頼の印や処理に触らないための番号。
    turn: Arc<std::sync::atomic::AtomicU64>,
}

/// 1回の依頼の出力を最後まで読む。結果（result）が出たかを返す。
async fn read_cursor_output(
    stdout: impl tokio::io::AsyncRead + Unpin,
    session_id: &str,
    sender: &UnboundedSender<NormalizedEvent>,
    chat_id: &Mutex<Option<String>>,
    stopped: &std::sync::atomic::AtomicBool,
    completed: &std::sync::atomic::AtomicBool,
) -> bool {
    let mut reader = BufReader::new(stdout).lines();
    let mut finished = false;
    while let Ok(Some(line)) = reader.next_line().await {
        if stopped.load(std::sync::atomic::Ordering::SeqCst) {
            break;
        }
        for ev in parse_cursor_line(session_id, &line) {
            // chat id は次ターンの --resume 用に保持
            if let NormalizedEvent::CliSessionId { cli_session_id, .. } = &ev {
                let mut guard = chat_id.lock().await;
                *guard = Some(cli_session_id.clone());
            }
            finished |= ev.ends_turn();
            completed.store(finished, std::sync::atomic::Ordering::Release);
            if sender.send(ev).is_err() {
                break;
            }
        }
    }
    finished
}

#[async_trait::async_trait]
impl SessionHandle for CursorSessionHandle {
    async fn send_user_message(&mut self, text: &str) -> Result<(), ProviderError> {
        if self.stopped.load(std::sync::atomic::Ordering::SeqCst) {
            return Ok(());
        }

        // 監査R2: --trust を常時付与するため、workspace 未設定のまま起動すると
        // UNICREW プロセスの cwd（インストール先等）を「信頼済み」として
        // cursor-agent に渡してしまう。承認済み workspace が無ければ起動を拒否する。
        let workspace = match self.workspace.as_ref().filter(|w| !w.trim().is_empty()) {
            Some(w) => w.clone(),
            None => {
                return Err(ProviderError::Session(
                    "Cursor はワークスペース必須です。ワークスペースを開いてから送信してください（--trust を未承認ディレクトリに付けないための制約）".into(),
                ));
            }
        };

        let mut args: Vec<String> = vec![
            "-p".into(),
            "--output-format".into(),
            "stream-json".into(),
            "--trust".into(),
        ];
        // Plan モード: 読み取り・提案のみ（cursor-agent ネイティブの --mode plan に射影）
        if matches!(self.permission_mode, PermissionMode::Plan) {
            args.push("--mode".into());
            args.push("plan".into());
        }
        if !self.model.is_empty() && is_safe_token(&self.model) {
            args.push("--model".into());
            args.push(self.model.clone());
        }
        let resume_id = self.cli_chat_id.lock().await.clone();
        let is_first_turn = resume_id.is_none();
        if let Some(id) = resume_id.as_ref().filter(|s| is_safe_token(s)) {
            args.push("--resume".into());
            args.push(id.clone());
        }

        // system_prompt は初回ターンだけ前置（履歴は CLI 側が --resume で保持する）
        let full_prompt = if is_first_turn && !self.system_prompt.is_empty() {
            format!("# System instructions\n{}\n\n{}", self.system_prompt, text)
        } else {
            text.to_string()
        };

        #[cfg(target_os = "windows")]
        let mut cmd = {
            let distro = crate::wsl::wsl_user_distro().await.map_err(ProviderError::SpawnFailed)?;
            build_cursor_command(&distro, &args)
        };
        #[cfg(not(target_os = "windows"))]
        let mut cmd = build_cursor_command(&args);
        // Windows では wsl.exe が cwd を /mnt/<drive>/... に自動変換する（実測済み）
        cmd.current_dir(&workspace);
        cmd.stdin(Stdio::piped());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        let mut running = Running::request(&mut cmd).map_err(|e| {
            ProviderError::SpawnFailed(format!(
                "cursor-agent を起動できませんでした（macOS/Linux はネイティブ、Windows は WSL + cursor-agent が必要）: {}",
                e
            ))
        })?;

        // prompt は stdin で流して close（改行安全・シェルクォート不要）
        if let Some(mut stdin) = running.child.stdin.take() {
            let bytes = full_prompt.into_bytes();
            tokio::spawn(async move {
                let _ = stdin.write_all(&bytes).await;
                let _ = stdin.shutdown().await;
            });
        }

        let stdout = running.child.stdout.take().ok_or_else(|| {
            ProviderError::Session("cursor subprocess の stdout が取得できません".into())
        })?;
        let stderr = running.child.stderr.take().ok_or_else(|| {
            ProviderError::Session("cursor subprocess の stderr が取得できません".into())
        })?;

        // 監査R1: stop() が実プロセスを kill できるよう handle に保持する。
        // 前ターンの分が残っていれば reap 済みか完了済みのはずだが、
        // 念のため置換前に止める（1スレッド=1ターンの前提を強制）。
        let completed = running.completed.clone();
        let turn = {
            let mut guard = self.running.lock().await;
            if let Some(mut old) = guard.take() {
                let _ = old.stop().await;
            }
            *guard = Some(running);
            self.turn.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1
        };

        let session_id = self.session_id.clone();
        let event_sender = self.event_sender.clone();
        let chat_id_store = Arc::clone(&self.cli_chat_id);
        let stopped_flag = Arc::clone(&self.stopped);
        let running_for_reap = Arc::clone(&self.running);
        let latest = Arc::clone(&self.turn);

        // stdout: NDJSON を1行ずつ NormalizedEvent へ
        tokio::spawn(async move {
            let finished = read_cursor_output(stdout, &session_id, &event_sender, &chat_id_store, &stopped_flag, &completed).await;
            let mut guard = running_for_reap.lock().await;
            if latest.load(std::sync::atomic::Ordering::SeqCst) != turn {
                return;
            }
            // 結果を出さずに終わった（失敗・途中で落ちた）ときも、返事の終わりを伝える。
            if !finished {
                let _ = event_sender.send(NormalizedEvent::TurnEnded);
            }
            // ゾンビ防止: 出力終端（プロセス終了）後にここで reap する。
            // stop() が先に take していれば None → no-op。
            if let Some(mut ch) = guard.take() {
                let _ = ch.child.wait().await;
            }
        });

        // stderr: エラーらしき行だけ Error イベントへ（gemini と同方針）
        let session_id_err = self.session_id.clone();
        let event_sender_err = self.event_sender.clone();
        let stopped_flag_err = Arc::clone(&self.stopped);
        tokio::spawn(async move {
            let mut reader = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                if stopped_flag_err.load(std::sync::atomic::Ordering::SeqCst) {
                    break;
                }
                // WSL フォールバック時、wsl.exe 自身が cursor-agent 以前に吐く
                // 既知の無害警告は Error にしない（実測 2026-08-27:
                // "wsl: Failed to start the systemd user session for 'root'" が
                // 毎回出る環境があり、"failed" フィルタで誤って Error 表示になる）
                if line.contains("Failed to start the systemd user session") {
                    continue;
                }
                let lower = line.to_lowercase();
                if lower.contains("error")
                    || lower.contains("failed")
                    || lower.contains("authentication")
                {
                    let _ = event_sender_err.send(NormalizedEvent::Error {
                        session_id: session_id_err.clone(),
                        message: line,
                    });
                }
            }
        });

        Ok(())
    }

    async fn send_permission_response(
        &mut self,
        _request_id: &str,
        _decision: &str,
    ) -> Result<(), ProviderError> {
        // -p モードは許可プロンプトを出さない（--trust / --mode plan で制御）
        Ok(())
    }

    async fn stop(&mut self) -> Result<(), ProviderError> {
        self.stopped
            .store(true, std::sync::atomic::Ordering::SeqCst);
        // 監査R1: 実行中の cursor-agent を実際に止める（--trust で走るため、
        // 停止後もツール実行が続くことを許さない）。
        super::stop_running(&self.running).await
    }
}

// ---------- パーサ単体テスト（実測フィクスチャ） ----------
#[cfg(test)]
mod parse_tests {
    use super::*;

    #[cfg(target_os = "windows")]
    #[test]
    fn wsl_is_always_named_and_no_shell_reads_our_arguments() {
        let cmd = build_cursor_command("My Linux", &["--model".into(), "$(x)".into()]);
        let args: Vec<_> = cmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(args[..5], ["-d", "My Linux", "-e", "bash", "-lc"]);
        assert_eq!(args[6..], ["cursor-agent", "--model", "$(x)"]);
    }

    /// 手で動かす：この PC の WSL の Cursor を見つける（利用枠は使わない）
    #[cfg(target_os = "windows")]
    #[tokio::test]
    #[ignore = "WSL の中の cursor-agent がある PC だけ"]
    async fn finds_cursor_in_the_users_wsl() {
        let start = std::time::Instant::now();
        loop {
            match version_in_wsl().await {
                Ok(found) => {
                    println!("CURSOR {found:?} {:?}", start.elapsed());
                    assert!(found.is_some());
                    break;
                }
                Err(e) => {
                    assert_eq!(e, "PROVIDER_STATUS_TIMEOUT");
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                }
            }
        }
        let again = std::time::Instant::now();
        assert!(version_in_wsl().await.unwrap().is_some());
        println!("CURSOR again {:?}", again.elapsed());
    }

    #[tokio::test]
    async fn output_without_a_result_is_told_apart_from_a_finished_reply() {
        for (lines, finished) in [(r#"{"type":"result","subtype":"success"}"#, true),
            (r#"{"type":"result","subtype":"error","is_error":true}"#, true), ("not json", false), ("", false)] {
            let (sender, _events) = tokio::sync::mpsc::unbounded_channel();
            let completed = std::sync::atomic::AtomicBool::default();
            let got = read_cursor_output(lines.as_bytes(), "s", &sender, &Mutex::new(None), &Default::default(), &completed).await;
            assert_eq!((got, completed.into_inner()), (finished, finished), "{lines}");
        }
    }

    #[test]
    fn system_init_yields_cli_session_id() {
        let line = r#"{"type":"system","subtype":"init","apiKeySource":"login","cwd":"/tmp/x","session_id":"1c4cf263-29b3-4cfc-b00f-8da35f14a1a2","model":"Auto","permissionMode":"default"}"#;
        let evs = parse_cursor_line("s1", line);
        assert!(matches!(
            &evs[0],
            NormalizedEvent::CliSessionId { cli_session_id, .. }
            if cli_session_id == "1c4cf263-29b3-4cfc-b00f-8da35f14a1a2"
        ));
    }

    #[test]
    fn assistant_text_is_concatenated() {
        let line = r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"2"}]},"session_id":"x"}"#;
        let evs = parse_cursor_line("s1", line);
        assert!(matches!(
            &evs[0],
            NormalizedEvent::AssistantText { text, .. } if text == "2"
        ));
    }

    #[test]
    fn thinking_is_skipped() {
        let line = r#"{"type":"thinking","subtype":"delta","text":"…","session_id":"x"}"#;
        assert!(parse_cursor_line("s1", line).is_empty());
    }

    #[test]
    fn tool_call_started_and_completed() {
        let started = r#"{"type":"tool_call","subtype":"started","call_id":"tool_1","tool_call":{"editToolCall":{"args":{"path":"/tmp/hello.txt"}}},"session_id":"x"}"#;
        let evs = parse_cursor_line("s1", started);
        assert!(matches!(
            &evs[0],
            NormalizedEvent::ToolUse { tool_name, tool_use_id, .. }
            if tool_name == "editToolCall" && tool_use_id == "tool_1"
        ));
        let completed = r#"{"type":"tool_call","subtype":"completed","call_id":"tool_1","tool_call":{"editToolCall":{"args":{"path":"/tmp/hello.txt"},"result":{"success":{"linesAdded":1}}}},"session_id":"x"}"#;
        let evs = parse_cursor_line("s1", completed);
        assert!(matches!(
            &evs[0],
            NormalizedEvent::ToolResult { is_error: false, .. }
        ));
    }

    #[test]
    fn result_success() {
        let line = r#"{"type":"result","subtype":"success","duration_ms":8277,"is_error":false,"result":"2","session_id":"x","usage":{"inputTokens":7980}}"#;
        let evs = parse_cursor_line("s1", line);
        assert!(matches!(
            &evs[0],
            NormalizedEvent::Result { subtype, usage: Some(u), .. }
                if subtype == "success" && u == &serde_json::json!({"input_tokens": 7980})
        ));
    }

    #[test]
    fn usage_totals_include_cache() {
        let line = r#"{"type":"result","usage":{"inputTokens":100,"cacheReadTokens":60,"cacheWriteTokens":10,"outputTokens":8,"totalTokens":108}}"#;
        let events = parse_cursor_line("s", line);
        assert!(matches!(&events[0], NormalizedEvent::Result { usage: Some(u), .. }
            if u == &serde_json::json!({
                "input_tokens":100, "output_tokens":8, "cached_input_tokens":60, "cache_write_tokens":10
            })));
    }

    #[test]
    fn mixed_names_keep_totals_without_adding_cache_again() {
        let raw = serde_json::json!({
            "inputTokens": 9000, "input_tokens": 8999, "output_tokens": 999,
            "cache_read_input_tokens": 1200, "cache_creation_input_tokens": 100
        });
        let expected = serde_json::json!({"input_tokens": 9000, "output_tokens": 999});
        assert_eq!(cursor_usage(&raw), Some(expected.clone()));
        let common = serde_json::json!({
            "input_tokens": 9000, "output_tokens": 999, "cache_read_input_tokens": 1200
        });
        assert_eq!(cursor_usage(&common), Some(expected));
        let mixed = serde_json::json!({
            "inputTokens": null, "input_tokens": 9000, "outputTokens": -1, "output_tokens": 1000,
            "cache_read_tokens": 80, "cache_write_tokens": 10
        });
        assert_eq!(cursor_usage(&mixed), Some(serde_json::json!({
            "input_tokens": 9000, "output_tokens": 1000, "cached_input_tokens": 80, "cache_write_tokens": 10
        })));
    }

    #[test]
    fn missing_or_invalid_usage_is_not_a_free_reply() {
        let invalid = serde_json::json!({"inputTokens": -1, "outputTokens": "12", "cacheReadTokens": 100});
        assert_eq!(cursor_usage(&invalid), None);
        assert_eq!(cursor_usage(&Value::Null), None);
        let partial = serde_json::json!({"inputTokens": 0, "outputTokens": 1.25});
        assert_eq!(cursor_usage(&partial), Some(serde_json::json!({"input_tokens": 0})));
        let common = serde_json::json!({"input_tokens": 8, "output_tokens": 3});
        assert_eq!(cursor_usage(&common), Some(common));
    }

    #[test]
    fn non_json_line_becomes_error_event() {
        let evs = parse_cursor_line(
            "s1",
            "Error: Authentication required. Please run 'agent login' first",
        );
        assert!(matches!(&evs[0], NormalizedEvent::Error { .. }));
    }

    #[test]
    fn safe_token_validation() {
        assert!(is_safe_token("1c4cf263-29b3-4cfc-b00f-8da35f14a1a2"));
        assert!(is_safe_token("gpt-5.5"));
        assert!(!is_safe_token("a b"));
        assert!(!is_safe_token("x;rm -rf /"));
        assert!(!is_safe_token(""));
    }
}

// ---------- 実機E2E（診断用・CI では #[ignore]） ----------
//
// Windows では WSL + cursor-agent（ログイン済み）が前提。実行:
//   cargo test cursor_e2e -- --ignored --nocapture
#[cfg(test)]
mod cursor_e2e {
    use super::*;
    use crate::providers::types::{AuthMode, SpawnOpts};
    use tokio::sync::mpsc;

    #[test]
    #[ignore = "実機の cursor-agent 導入・ログイン状況に依存する診断用"]
    fn ask_one_question_and_resume() {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let (tx, mut rx) = mpsc::unbounded_channel::<NormalizedEvent>();
            let provider = Arc::new(CursorProvider::new());
            let opts = SpawnOpts {
                session_id: "e2e-cursor".to_string(),
                workspace: Some("D:\\tmp".to_string()),
                system_prompt: String::new(),
                model: String::new(),
                effort: None,
                auto_compact_window: None,
                service_tier: None,
                wsl_distro: None,
                claude_connection: Default::default(),
                apps: None,
                papers: None,
                claude_details: None,
                prompt_suggestions: false,
                tool_switches: Default::default(),
                auth_mode: AuthMode::Subscription,
                api_key: None,
                resume_cli_session_id: None,
                resume_on_this_pc: false,
                history_on_this_pc: false,
                permission_mode: PermissionMode::Plan,
            };
            let mut handle = provider
                .spawn_session(opts, tx)
                .await
                .expect("spawn_session failed");

            // ---- ターン1 ----
            handle
                .send_user_message("1+1の答えを数字1文字だけ返して")
                .await
                .expect("send failed");
            let (text1, chat_id) = collect_turn(&mut rx).await;
            assert!(text1.contains('2'), "turn1 応答に 2 が無い: {:?}", text1);
            assert!(chat_id.is_some(), "CliSessionId が来ていない");

            // ---- ターン2（--resume で履歴が生きているか） ----
            handle
                .send_user_message("さっきの答えに1を足した数字だけ返して")
                .await
                .expect("send2 failed");
            let (text2, _) = collect_turn(&mut rx).await;
            assert!(text2.contains('3'), "turn2 応答に 3 が無い: {:?}", text2);

            let _ = handle.stop().await;
        });
    }

    async fn collect_turn(
        rx: &mut mpsc::UnboundedReceiver<NormalizedEvent>,
    ) -> (String, Option<String>) {
        let mut text = String::new();
        let mut chat_id = None;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(180);
        loop {
            match tokio::time::timeout_at(deadline, rx.recv()).await {
                Ok(Some(NormalizedEvent::AssistantText { text: t, .. })) => {
                    print!("{}", t);
                    text.push_str(&t);
                }
                Ok(Some(NormalizedEvent::CliSessionId { cli_session_id, .. })) => {
                    chat_id = Some(cli_session_id);
                }
                Ok(Some(NormalizedEvent::Result { subtype, .. })) => {
                    println!("\n[turn complete: {}]", subtype);
                    break;
                }
                Ok(Some(NormalizedEvent::Error { message, .. })) => {
                    panic!("provider error: {}", message);
                }
                Ok(Some(_)) => {}
                Ok(None) => panic!("event channel closed"),
                Err(_) => panic!("timeout"),
            }
        }
        (text, chat_id)
    }
}
