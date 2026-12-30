//! Claude CLI driver。
//!
//! `claude` CLI（Anthropic公式）を `--input-format stream-json --output-format stream-json --verbose`
//! のヘッドレスモードで spawn し、永続セッションとして使う。
//!
//! つなぎ方は2つ（計画 4.7・設定1つで切り替え）：既定は Agent SDK のつなぎ役（claude_sdk.rs）、
//! もう1つはこの CLI を直接起動する形。どちらも下で組む同じ引数・環境を使う。
//!
//! ToS 遵守メモ:
//!  - OAuth トークンは UNICREW 側で読み書きしない（CLI が `~/.claude/credentials` 等で自前管理）
//!  - サブスクモード時は `ANTHROPIC_API_KEY` を env から外して CLI のサブスク認証経路に乗せる

use crate::providers::images::InputImage;
use crate::providers::types::{AuthMode, NormalizedEvent, PermissionMode, ProviderError, SpawnOpts};
use crate::providers::claude_sdk::Connection;
use crate::providers::{stream_parser, CliProvider, Running, SessionHandle};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::Arc;
use tokio::sync::Mutex;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::ChildStdin;
use tokio::sync::mpsc::UnboundedSender;
use tokio::task::JoinHandle;

/// 返信を同じ要求に限るために、元の操作名と入力・提案を保持する。
/// stdout 読み取りタスクが書き、承認ボタンが押されたときにセッション側が読む。
#[derive(Default)]
struct Pending {
    permissions: HashMap<String, stream_parser::PermissionAsk>,
    tools: follow_up::Tools,
}
type PendingPermissions = Arc<Mutex<Pending>>;

mod background;
mod follow_up;

/// `--permission-prompt-tool stdio` を安全に渡せる claude CLI の下限。
///
/// この値を知らない CLI は `Error: MCP tool stdio (passed via --permission-prompt-tool) not found`
/// を出して**終了コード1で即死する**（2026-09-01 実測）。つまり付け方を誤ると
/// Claude セッションが1本も起動しなくなるので、実機で通ることを確認できた版だけに絞る。
/// 実測で通ったのは 2.1.246 / 2.1.251 / 2.1.252。下限を下げるときは必ず実機で確かめること。
const MIN_VERSION_FOR_STDIO_PERMISSION_PROMPT: (u32, u32, u32) = (2, 1, 246);

/// `claude --version` の先頭トークンから (major, minor, patch) を取り出す。
/// 例: "2.1.252 (Claude Code)" → (2, 1, 252)
fn parse_cli_semver(text: &str) -> Option<(u32, u32, u32)> {
    let token = text.trim().split_whitespace().next()?;
    let mut parts = token.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch: String = parts
        .next()?
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    Some((major, minor, patch.parse().ok()?))
}

/// `claude --version` をプロセス内で1回だけ実行して結果を使い回す。
/// 取れない・読めないときは None を返し、呼び出し側は新しい引数を付けない側（＝従来動作）に倒す。
async fn claude_cli_version() -> Option<(u32, u32, u32)> {
    static CACHE: tokio::sync::OnceCell<Option<(u32, u32, u32)>> =
        tokio::sync::OnceCell::const_new();
    if crate::cli_profile::selected("claude") {
        let out = crate::model_catalog::probe("claude", &["--version"]).await.ok()?;
        return parse_cli_semver(&String::from_utf8_lossy(&out));
    }
    *CACHE
        .get_or_init(|| async {
            let out = crate::build_silent_command("claude")
                .arg("--version")
                .output()
                .await
                .ok()?;
            parse_cli_semver(&String::from_utf8_lossy(&out.stdout))
        })
        .await
}

fn reply_to(mut ask: stream_parser::PermissionAsk, decision: &str) -> serde_json::Value {
    if ask.mcp_form {
        return super::mcp_form::claude_response(&ask.input, decision);
    }
    if ask.tool_name == "AskUserQuestion" {
        if let Some(answers) = super::questions::answers(&ask.input, decision, false) {
            ask.input["answers"] = answers;
            return serde_json::json!({"behavior":"allow","updatedInput":ask.input});
        }
    } else if matches!(decision, "allow_once" | "allow") {
        return build_permission_decision(decision, ask.input, ask.suggestions);
    } else if let Some(note) = decision.strip_prefix("deny_with_note:") {
        let note = note.trim();
        if !note.is_empty() && note.encode_utf16().count() <= 2000
            && !note.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')) {
            return serde_json::json!({
                "behavior": "deny",
                "message": format!("ユーザーが操作を断りました。代わりの指示です。\n{note}"),
            });
        }
    }
    build_permission_decision("deny", serde_json::Value::Null, serde_json::Value::Null)
}

/// 承認ダイアログの決定を、CLI が受け取れる control_response の中身に変換する。
///
/// 実測で CLI が受け入れた形（2026-09-01）:
///   allow      → {"behavior":"allow","updatedInput":{...},"updatedPermissions":[...]}
///   allow_once → {"behavior":"allow","updatedInput":{...}}
///   deny       → {"behavior":"deny","message":"..."}
///
/// `updatedPermissions` を返すのは「許可」のときだけ。これを返すと CLI が自分の設定に
/// 覚えて次回から聞かなくなる（実測で2回目は聞いてこなくなった）。UNICREW は設定ファイルを書かない。
fn build_permission_decision(
    decision: &str,
    input: serde_json::Value,
    suggestions: serde_json::Value,
) -> serde_json::Value {
    if decision == "deny" {
        return serde_json::json!({
            "behavior": "deny",
            "message": "ユーザーが許可しませんでした",
        });
    }
    let mut body = serde_json::Map::new();
    body.insert("behavior".into(), serde_json::Value::String("allow".into()));
    // 入力を控えられていないとき（再起動を挟んだ等）は updatedInput を付けない。
    // 空オブジェクトを送るとツールの引数を潰してしまうため。
    if !input.is_null() {
        body.insert("updatedInput".into(), input);
    }
    if decision == "allow" {
        if let Some(arr) = suggestions.as_array() {
            if !arr.is_empty() {
                body.insert(
                    "updatedPermissions".into(),
                    serde_json::Value::Array(arr.clone()),
                );
            }
        }
    }
    serde_json::Value::Object(body)
}

/// 承認を画面に回せない起動で、CLI が道具を断ったターンの終わり（result）に出す案内文。
/// 断られた道具が無い・result 以外の行なら None。
fn old_cli_permission_notice(
    v: &serde_json::Value,
    cli_version: Option<(u32, u32, u32)>,
) -> Option<String> {
    if v.get("type").and_then(|x| x.as_str()) != Some("result") {
        return None;
    }
    let denials = v.get("permission_denials")?.as_array()?;
    let mut tools: Vec<&str> = denials
        .iter()
        .filter_map(|d| d.get("tool_name").and_then(|x| x.as_str()))
        .collect();
    if tools.is_empty() {
        return None;
    }
    tools.sort();
    tools.dedup();
    let (a, b, c) = MIN_VERSION_FOR_STDIO_PERMISSION_PROMPT;
    let reason = match cli_version {
        Some((x, y, z)) => format!(
            "お使いの Claude（{x}.{y}.{z}）は古いため、UNICREW が許可を確認する画面を出せません（{a}.{b}.{c} 以上が必要です）。"
        ),
        None => "Claude のバージョンを確認できなかったため、UNICREW が許可を確認する画面を出せません。".to_string(),
    };
    Some(format!(
        "

---
⚠️ 次の道具は許可を確認できず、使われませんでした：{}
{}
PowerShell などで `claude update` を実行して Claude を更新し、UNICREW を再起動してください。",
        tools.join("、"),
        reason
    ))
}

pub struct ClaudeProvider;

impl ClaudeProvider {
    pub fn new() -> Self {
        Self
    }
}

#[async_trait::async_trait]
impl CliProvider for ClaudeProvider {
    fn id(&self) -> &'static str {
        "claude"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        let mut cmd = crate::build_silent_command("claude");
        if opts.permission_mode == PermissionMode::Plan {
            // 公式の計画モードでもシェルを使える版がある。資料の読み取りだけに絞る。
            cmd.args(["--tools=Read,Glob,Grep", "--strict-mcp-config", "--disable-slash-commands"]);
        } else {
            opts.tool_switches.claude_servers(&mut cmd).map_err(ProviderError::Session)?;
        }

        // ヘッドレス stream-json モード。
        // --include-partial-messages で、書いている途中の文も受け取る。確定した文も同じ番号で届くので、
        // 二重に出さないのは parse_claude_line の役目。
        cmd.args([
            "-p",
            "--output-format",
            "stream-json",
            "--input-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
        ]);

        // 既存セッションを再開（任意）。
        // CLI 側の session_id を渡せば、Claude が前回の会話履歴をロードして継続する。
        // セッションが消えていた場合は CLI が起動時にエラーで落ちるが、
        // 上位のフォールバック（新規セッションで再起動）はフロント側で判断する。
        if let Some(sid) = &opts.resume_cli_session_id {
            cmd.arg("--resume").arg(sid);
        }

        // システムプロンプト（仕事の指示と依頼・報告の決まり）。
        //
        // Windows で `claude` が `.cmd` シムに resolve される環境（npm install 経由など）だと、
        // Rust 1.77+ の CVE-2024-24576 対策で、改行入りの引数が "batch file arguments are invalid"
        // で弾かれる。multi-line system_prompt はメモリ注入機能で更に確実に複数行になるため、
        // 安全側に倒して `--append-system-prompt-file <path>` で渡す。
        // これは `claude --help` には出ない隠しオプションだが、`--bare` の説明で言及されてる。
        let mut sysprompt_temp_path: Option<std::path::PathBuf> = None;
        if !opts.system_prompt.is_empty() {
            let mut path = std::env::temp_dir();
            // session_id だけだと「停止→同スレッドへ即再送」で旧セッションの
            // Drop が新セッションの同名ファイルを削除し、新 claude が
            // --append-system-prompt-file を読めず終了コード1で即死する。
            // spawn ごとに一意な連番を付けて衝突を根絶する。
            use std::sync::atomic::{AtomicU64, Ordering};
            static SYSPROMPT_SEQ: AtomicU64 = AtomicU64::new(0);
            let nonce = SYSPROMPT_SEQ.fetch_add(1, Ordering::Relaxed);
            path.push(format!(
                "unicrew-claude-sysprompt-{}-{}.txt",
                opts.session_id, nonce
            ));
            match std::fs::write(&path, &opts.system_prompt) {
                Ok(()) => {
                    cmd.arg("--append-system-prompt-file").arg(&path);
                    sysprompt_temp_path = Some(path);
                }
                Err(e) => {
                    eprintln!(
                        "[unicrew/claude] system_prompt の一時ファイル書き出しに失敗、argv 渡しにフォールバック: {}",
                        e
                    );
                    cmd.arg("--append-system-prompt").arg(&opts.system_prompt);
                }
            }
        }

        // 新規と --resume の両方に、今回のモデルと推論の強さを指定する。
        crate::model_catalog::set_claude_model(&mut cmd, &opts.model, opts.effort.as_deref());
        crate::model_catalog::set_claude_window(&mut cmd, opts.auto_compact_window.as_deref());
        opts.claude_details.unwrap_or_default().apply(&mut cmd, &opts.tool_switches);

        // ワークスペース
        if let Some(ws) = &opts.workspace {
            cmd.current_dir(ws);
        }
        // スマホから届いた資料。CLI 側の定義が可変長なので、`=` で1つにつなぐ（後ろの引数を飲み込ませない）。
        if let Some(papers) = &opts.papers {
            let mut arg = std::ffi::OsString::from("--add-dir=");
            arg.push(papers);
            cmd.arg(arg);
        }

        // 認証モードに応じた env 制御
        match opts.auth_mode {
            AuthMode::Subscription => {
                // CLI の OAuth トークンを使わせるため API_KEY 系を必ず外す
                cmd.env_remove("ANTHROPIC_API_KEY");
                cmd.env_remove("ANTHROPIC_AUTH_TOKEN");
            }
            AuthMode::ApiKey => {
                if let Some(k) = opts.api_key.as_ref() {
                    cmd.env_remove("ANTHROPIC_AUTH_TOKEN");
                    cmd.env_remove("ANTHROPIC_BASE_URL");
                    cmd.env("ANTHROPIC_API_KEY", k);
                }
            }
        }

        // パーミッション：Shift+Tab でフロントが切り替えた値をそのまま CLI に渡す。
        // - Ask: 公式 CLI の既定の問い合わせを画面で受け取る
        // - AcceptEdits: 編集を自動許可
        // - Plan: 公式の計画モード。上で組み込みの道具も制限する。
        let permission_mode_arg = match opts.permission_mode {
            PermissionMode::Ask => "default",
            PermissionMode::AcceptEdits => "acceptEdits",
            PermissionMode::Plan => "plan",
        };
        cmd.arg("--permission-mode").arg(permission_mode_arg);

        // 検索と取得の事前許可は自動編集の設定でのみ有効にする。
        //
        // 注1: --allowedTools は「自動承認する道具の一覧」であって、道具立てを絞る指定ではない
        //      （絞るのは --tools / --disallowedTools）。既存で使えていた道具は減らない。
        // 注2: `--allowedTools=A,B` と `=` 連結した 1 引数で渡すこと。CLI 側の定義が
        //      可変長引数 <tools...> なので `--allowedTools A` と分けると後続の引数まで飲み込む。
        if opts.permission_mode == PermissionMode::AcceptEdits {
            cmd.arg("--allowedTools=WebSearch,WebFetch");
        }

        // 承認フローを stdio に引き出す。
        //
        // これを渡すと CLI は「許可が要る道具」を勝手に諦めず、stdout に
        // control_request(can_use_tool) を出して stdin の返事を待つようになる。
        // 受け口は stream_parser と send_permission_response、UI は既存の
        // PermissionPromptModal（ACP 系プロバイダ用に作ってあったもの）をそのまま使う。
        //
        // これが無いと、acceptEdits が面倒を見ない道具（MCP ツールなど）は
        // 「Claude requested permissions ... but you haven't granted it yet.」で黙って落ち、
        // ユーザーには「出るはずの許可ダイアログが出ない」としか見えない。
        //
        // 🚨 値 "stdio" を知らない古い CLI は起動即死（終了コード1）する。
        //    そのため実機で確認が取れている版だけに限定する。取れなければ付けない＝従来動作。
        let cli_version = claude_cli_version().await;
        // このオプションを実機で確認した版から。古い版で会話自体が起動しなくなるのを避ける。
        if opts.prompt_suggestions && matches!(cli_version, Some(v) if v >= (2, 1, 348))
            && opts.permission_mode == PermissionMode::Ask && opts.auth_mode == AuthMode::Subscription
        {
            cmd.args(["--prompt-suggestions", "true"]);
        }
        let stdio_permission_prompt =
            matches!(cli_version, Some(v) if v >= MIN_VERSION_FOR_STDIO_PERMISSION_PROMPT);
        if stdio_permission_prompt {
            cmd.arg("--permission-prompt-tool").arg("stdio");
        } else if opts.permission_mode == PermissionMode::Ask {
            return Err(ProviderError::Session(crate::ui_lang::tr(
                "Claude の許可を確認できる版が必要です。CLI を更新してください。",
                "Update the Claude CLI to a version that supports approval prompts.")));
        }

        crate::cli_profile::conversation_options("claude", &mut cmd);
        cmd.stdin(Stdio::piped());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        // SDK で動かせないとき（Node が無い・つなぎ役が始まらずに終わった等）は、同じ引数のまま CLI で起動する。
        let sdk = if opts.claude_connection == Connection::Sdk {
            match super::claude_sdk::launch(&cmd, cli_version, opts.apps.is_some()).await {
                Ok(launched) => Some(launched),
                Err(reason) => {
                    eprintln!("[unicrew/claude] SDK で起動できないため CLI で動かします（{reason}）");
                    super::claude_sdk::note(Connection::Cli, Some(reason));
                    None
                }
            }
        } else {
            None
        };
        let via_sdk = sdk.is_some();
        let background_enabled = via_sdk && background::enabled(opts.workspace.as_deref()).await;
        let (mut running, stdin, stdout) = match sdk {
            Some(launched) => {
                super::claude_sdk::note(Connection::Sdk, None);
                (launched.running, launched.stdin, launched.stdout)
            }
            None => {
                if opts.claude_connection == Connection::Cli {
                    super::claude_sdk::note(Connection::Cli, None);
                }
                let mut running = Running::launch(&mut cmd).map_err(|e| {
                    ProviderError::SpawnFailed(format!(
                        "claude CLI を起動できませんでした（インストール / PATH を確認してください）: {}",
                        e
                    ))
                })?;
                let stdin = running.child.stdin.take().ok_or_else(|| {
                    ProviderError::Session("claude subprocess の stdin が取得できません".into())
                })?;
                let stdout = running.child.stdout.take().ok_or_else(|| {
                    ProviderError::Session("claude subprocess の stdout が取得できません".into())
                })?;
                (running, stdin, BufReader::new(stdout))
            }
        };
        let stderr = running.child.stderr.take().ok_or_else(|| {
            ProviderError::Session("claude subprocess の stderr が取得できません".into())
        })?;

        let session_id = opts.session_id.clone();
        let pending_permissions: PendingPermissions = Default::default();
        let pending_for_stdout = pending_permissions.clone();
        let session_id_for_stdout = session_id.clone();
        let event_sender_stdout = event_sender.clone();
        let apps = opts.apps.clone().filter(|_| via_sdk);
        let stdout_handle = tokio::spawn(read_claude_output(
            stdout, session_id_for_stdout, event_sender_stdout, pending_for_stdout,
            stdio_permission_prompt, cli_version, apps, opts.resume_cli_session_id.is_some(),
        ));

        // stderr は内部ログとして emit（デバッグ用）
        let session_id_for_stderr = session_id.clone();
        let event_sender_stderr = event_sender.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                if line.trim().is_empty() {
                    continue;
                }
                // stderr の "Error:" だけ React に通知。それ以外はノイズなのでドロップ。
                let lower = line.to_lowercase();
                if lower.contains("error") || lower.contains("failed") {
                    let _ = event_sender_stderr.send(NormalizedEvent::Error {
                        session_id: session_id_for_stderr.clone(),
                        message: line,
                    });
                }
            }
        });

        Ok(Box::new(ClaudeSessionHandle {
            session_id,
            stdin: Some(stdin),
            running,
            via_sdk,
            background_enabled,
            _stdout_handle: stdout_handle,
            sysprompt_temp_path,
            pending_permissions,
        }))
    }
}

/// 標準出力を最後まで読む。返事が結果（result）なしで終わっても、処理が終わればここで返事の終わりを伝える。
async fn read_claude_output(
    stdout: impl AsyncBufRead + Unpin,
    session_id: String,
    sender: UnboundedSender<NormalizedEvent>,
    pending: PendingPermissions,
    stdio_permission_prompt: bool,
    cli_version: Option<(u32, u32, u32)>,
    apps: Option<std::sync::Arc<crate::mcp_apps::Bridge>>,
    resume: bool,
) {
    let mut reader = stdout.lines();
    let mut reply = stream_parser::ClaudeReply::new(resume);
    // session start で Ready を送る
    let _ = sender.send(NormalizedEvent::Ready {
        session_id: session_id.clone(),
    });
    loop {
        match reader.next_line().await {
            Ok(Some(line)) => {
                if line.starts_with("{\"type\":\"unicrew_bridge_error\"") {
                    let detail = serde_json::from_str::<serde_json::Value>(&line)
                        .ok()
                        .and_then(|v| v["message"].as_str().map(str::to_owned))
                        .unwrap_or_default();
                    let _ = sender.send(NormalizedEvent::Error {
                        session_id: session_id.clone(),
                        message: format!("Claude（SDK）で問題が起きました：{detail}。設定 → AI の「Claude のつなぎ方」で CLI に切り替えられます。"),
                    });
                    continue;
                }
                if let Some(apps) = apps.as_ref().filter(|_| line.starts_with("{\"type\":\"unicrew_app_")) {
                    // 画面の保存はディスクに書くので、ほかの会話を止めない場所で行う。順番は守る。
                    let (apps, id) = (apps.clone(), session_id.clone());
                    let shown = tokio::task::spawn_blocking(move || {
                        apps.receive(&id, &serde_json::from_str(&line).ok()?)
                    }).await;
                    if let Ok(Some(ev)) = shown {
                        let _ = sender.send(ev);
                    }
                    continue;
                }
                // 承認要求だけは、返信に要る生の値（updatedInput 用の入力と
                // permission_suggestions）を先に控える。NormalizedEvent には載せない
                // ＝ React 側の型（PendingPermission）を変えずに済ませるため。
                if line.contains("control_request") {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
                        if let Some(ask) = stream_parser::extract_permission_request(&v) {
                            pending.lock().await.permissions.insert(ask.request_id.clone(), ask);
                        }
                    }
                }
                // 承認を画面に回せない起動（CLI が古い／版が読めない）で、CLI が道具を
                // 黙って断ったときは、ターンの終わりに理由と直し方を出す。
                // 出さないと、利用者には「許可ダイアログが出ない」としか見えない
                // （2026-10-05 利用者報告＝CLI 2.1.231 で KUZIRA の道具が全部断られた）。
                if !stdio_permission_prompt && line.contains("permission_denials") {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
                        if let Some(text) = old_cli_permission_notice(&v, cli_version) {
                            let _ = sender.send(NormalizedEvent::AssistantText {
                                session_id: session_id.clone(),
                                text,
                            });
                        }
                    }
                }
                let events = stream_parser::parse_claude_line(&session_id, &line, &mut reply);
                if follow_up::Tools::observes(&line, &events) {
                    pending.lock().await.tools.observe(&line, &events, cli_version);
                }
                if events.into_iter().any(|ev| sender.send(ev).is_err()) {
                    break;
                }
            }
            Ok(None) => break,
            Err(_) => break,
        }
    }
    // どの終わり方でも、道具の画面の待ちを残さない。
    if let Some(apps) = apps {
        apps.close();
    }
    pending.lock().await.tools = Default::default();
    let _ = sender.send(NormalizedEvent::TurnEnded);
}

pub struct ClaudeSessionHandle {
    session_id: String,
    /// 止めるときに手放して、相手に入力の終わり（EOF）を届ける。
    stdin: Option<ChildStdin>,
    running: Running,
    /// SDK のつなぎ役（node）で起動した。止めるときは中の claude ごと終わらせる。
    via_sdk: bool,
    background_enabled: bool,
    _stdout_handle: JoinHandle<()>,
    /// `--append-system-prompt-file` 用に書き出した一時ファイル。Drop で削除する。
    sysprompt_temp_path: Option<std::path::PathBuf>,
    /// 返事待ちの承認要求。stdout タスクが入れ、承認ボタンで取り出す。
    pending_permissions: PendingPermissions,
}

impl ClaudeSessionHandle {
    async fn write_user(&mut self, payload: &serde_json::Value) -> Result<(), ProviderError> {
        let mut line = serde_json::to_string(payload)?;
        line.push('\n');
        // 書き込み失敗の多くは claude が起動直後に終了しているケース
        // （未ログイン/未認証/CLI未インストール等）。生のパイプエラー
        // （Windows: os error 232「パイプを閉じています」）は分かりにくいので、
        // 子プロセスの終了状態を見て実用的な案内へ置き換える。
        let Some(stdin) = self.stdin.as_mut() else {
            return Err(ProviderError::Session("Claude の入力はもう閉じています".into()));
        };
        let w = stdin.write_all(line.as_bytes()).await;
        let f = if w.is_ok() {
            stdin.flush().await
        } else {
            Ok(())
        };
        if let Err(e) = w.and(f) {
            if let Ok(Some(status)) = self.running.child.try_wait() {
                let code = status
                    .code()
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "不明".into());
                return Err(ProviderError::Session(format!(
                    "Claude が起動直後に終了しました（終了コード {code}）。停止直後の再送と競合したか、未ログインの可能性があります。少し待ってから再送し、改善しなければ設定 → アカウントで Claude のログインを確認してください。"
                )));
            }
            return Err(ProviderError::Io(e));
        }
        Ok(())
    }
}

impl Drop for ClaudeSessionHandle {
    fn drop(&mut self) {
        if let Some(p) = self.sysprompt_temp_path.take() {
            let _ = std::fs::remove_file(p);
        }
    }
}

#[async_trait::async_trait]
impl SessionHandle for ClaudeSessionHandle {
    async fn compact_context(&mut self) -> Result<(), ProviderError> {
        self.send_user_message("/compact").await
    }

    async fn send_user_message(&mut self, text: &str) -> Result<(), ProviderError> {
        self.send_user_message_with_images(text, &[]).await
    }

    /// 添付画像を **本物の画像として** CLI に渡す。
    ///
    /// claude CLI は `--input-format stream-json` の user メッセージで
    /// content 配列 + image ブロック（base64）を受け取れる（2026-09-01 実測。
    /// 画像のピクセルにしか無い単語を読ませて正答させた）。
    /// これにより「ワークスペース外のファイルを読む許可」の問題ごと消える。
    ///
    /// 画像が1枚も無いときは従来どおり `content` を **文字列** のまま送る。
    /// 形を変えないほうが安全（既存の全経路がこの形で通っている）。
    async fn send_user_message_with_images(
        &mut self,
        text: &str,
        images: &[InputImage],
    ) -> Result<(), ProviderError> {
        // 組み立ては images::build_user_payload に一本化してある。
        // ユニットテストも実機検証（examples/print_user_payload.rs）も
        // **この同じ関数**を通るので、「テストは通るが実物は違う」が起きない。
        let (payload, skipped) =
            crate::providers::images::build_user_payload(text, images);
        if skipped > 0 {
            eprintln!(
                "[unicrew/claude] 添付画像 {} 件はインライン化を見送りました（形式・サイズ・枚数のいずれか）。本文のパス経由で従来どおり処理されます",
                skipped
            );
        }

        self.pending_permissions.lock().await.tools.new_request();
        self.write_user(&payload).await
    }

    async fn follow_up(&mut self, text: &str, tools: &[String], wait: bool) -> Result<bool, ProviderError> {
        // 待ち合わせで古くなった実行には渡さない。パイプの書き出し中は出力を塞がない。
        let (payload, now) = {
            let mut pending = self.pending_permissions.lock().await;
            if !pending.permissions.is_empty() {
                return Err(ProviderError::Session("STEER_UNAVAILABLE".into()));
            }
            let priority = self.via_sdk && self.background_enabled && !wait;
            pending.tools.payload(text, tools, priority)?
        };
        self.write_user(&payload).await?;
        Ok(now)
    }

    async fn send_permission_response(
        &mut self,
        request_id: &str,
        decision: &str,
    ) -> Result<(), ProviderError> {
        // `--permission-prompt-tool stdio` を付けて起動した場合、CLI は
        // control_request(can_use_tool) を出したあと **stdin の返事が来るまで止まる**。
        // ここで返さないとセッションが固まるので、必ず1回返す。
        //
        // 返す形（2026-09-01 実測）:
        //   {"type":"control_response","response":{"subtype":"success","request_id":"...",
        //     "response":{"behavior":"allow","updatedInput":{...}}}}
        let saved = self.pending_permissions.lock().await.permissions.remove(request_id)
            .ok_or_else(|| ProviderError::Session(crate::ui_lang::tr(
                "この確認はすでに終了しました", "This request has ended.").into()))?;
        let body = reply_to(saved, decision);

        let payload = serde_json::json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": request_id,
                "response": body,
            }
        });
        let mut line = serde_json::to_string(&payload)?;
        line.push('\n');
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| ProviderError::Session("Claude の入力はもう閉じています".into()))?;
        stdin.write_all(line.as_bytes()).await?;
        stdin.flush().await?;
        Ok(())
    }

    async fn send_app_line(&mut self, line: &str) -> Result<(), ProviderError> {
        let stdin = self.stdin.as_mut().filter(|_| self.via_sdk)
            .ok_or_else(|| ProviderError::Session(crate::mcp_apps::OFF.into()))?;
        stdin.write_all(format!("{line}\n").as_bytes()).await?;
        stdin.flush().await?;
        Ok(())
    }

    async fn close_input(&mut self) {
        // 入力を手放すと相手に終わり（EOF）が届く。tokio の shutdown では管が閉じないため。
        drop(self.stdin.take());
    }

    async fn stop(&mut self) -> Result<(), ProviderError> {
        let _ = &self.session_id;
        if self.via_sdk {
            // 入力を閉じるとつなぎ役が Claude を止めて終わる。終わらなければ下でまとめて止める。
            // Mac・Linux は、下で Claude に片付ける間（2秒）を与えるので、合わせて3秒に収まるよう短く待つ。
            let wait = std::time::Duration::from_millis(if cfg!(windows) { 3_000 } else { 800 });
            let _ = tokio::time::timeout(wait, self.running.child.wait()).await;
        }
        self.running.stop().await
    }
}


#[cfg(test)]
mod plan_test;
#[cfg(test)]
mod question_test;

#[cfg(test)]
mod claude_permission_tests {
    use super::*;

    #[test]
    fn questions_never_authorize_an_action_or_save_rules() {
        let ask = |name: &str| stream_parser::extract_permission_request(&serde_json::json!({
            "type":"control_request","request_id":"qid",
            "request":{"subtype":"can_use_tool","tool_name":name,
                "permission_suggestions":[{"type":"allow"}],
                "input":{"questions":[{"question":"色","header":"例","options":[{"label":"赤"},{"label":"白"}]}]}}
        })).unwrap();
        let choice = r#"answer:[{"selected":[1]}]"#;
        let answer = reply_to(ask("AskUserQuestion"),choice);
        assert_eq!(answer["updatedInput"]["answers"]["色"],"白");
        assert_eq!(answer["updatedInput"]["questions"][0]["header"],"例");
        assert!(answer.get("updatedPermissions").is_none());
        assert_eq!(reply_to(ask("AskUserQuestion"),"allow_once")["behavior"],"deny");
        assert_eq!(reply_to(ask("Bash"),choice)["behavior"],"deny");
        let note = reply_to(ask("Bash"),"deny_with_note:代わりに説明");
        assert_eq!(note["behavior"],"deny");
        assert!(note["message"].as_str().unwrap().ends_with("代わりに説明"));
        assert_eq!(note.as_object().unwrap().len(),2);
        for bad in ["deny_with_note:  ", "deny_with_note:x\0y", "deny_with_note:"] {
            assert_eq!(reply_to(ask("Bash"),bad),reply_to(ask("Bash"),"deny"));
        }
        assert_eq!(reply_to(ask("AskUserQuestion"),"deny_with_note:返事"),
            reply_to(ask("AskUserQuestion"),"deny"));
    }

    /// SDK のつなぎ役も CLI も同じ読み取りを通る。結果が出ない終わり方でも、最後に必ず返事の終わりを伝える。
    #[tokio::test]
    async fn every_ending_is_reported_and_a_warning_alone_is_not_an_ending() {
        for (lines, ends) in [
            (r#"{"type":"result","subtype":"success"}"#, 2),
            (r#"{"type":"result","subtype":"error_during_execution"}"#, 2),
            (r#"{"type":"unicrew_bridge_error","message":"SDK_FAILED"}"#, 1),
            (r#"{"type":"system","subtype":"init","session_id":"c"}"#, 1),
            ("", 1),
        ] {
            let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
            read_claude_output(lines.as_bytes(), "s".into(), sender, Default::default(), true, None, None, false).await;
            let mut seen = Vec::new();
            while let Some(event) = events.recv().await { seen.push(event); }
            assert_eq!(seen.iter().filter(|e| e.ends_turn()).count(), ends, "{lines}");
            assert!(matches!(seen.last(), Some(NormalizedEvent::TurnEnded)));
            assert!(seen.iter().all(|e| !matches!(e, NormalizedEvent::Error { .. }) || !e.ends_turn()));
        }
    }

    /// ログイン切れなどの英語の1行を、AI の返事として流さない。
    #[tokio::test]
    async fn a_failed_reply_reaches_the_screen_as_a_failure() {
        let lines = concat!(
            r#"{"type":"assistant","error":"authentication_failed","message":{"content":[{"type":"text","text":"Please run /login"}]}}"#, "\n",
            r#"{"type":"result","subtype":"success","is_error":true,"result":"Please run /login"}"#,
        );
        let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
        read_claude_output(lines.as_bytes(), "s".into(), sender, Default::default(), true, None, None, false).await;
        let mut seen = Vec::new();
        while let Some(event) = events.recv().await { seen.push(event); }
        assert!(seen.iter().all(|e| !matches!(e, NormalizedEvent::AssistantText { .. })));
        assert!(seen.iter().any(|e| matches!(e, NormalizedEvent::Result { subtype, .. }
            if subtype == "claude_error:authentication_failed::Please run /login")));
    }

    #[test]
    fn semver_is_read_from_version_output() {
        assert_eq!(parse_cli_semver("2.1.252 (Claude Code)"), Some((2, 1, 252)));
        assert_eq!(parse_cli_semver("2.1.246 (Claude Code)"), Some((2, 1, 246)));
        assert_eq!(parse_cli_semver("  2.1.251
"), Some((2, 1, 251)));
        // プレリリース表記でも数字部分まで読めれば良い
        assert_eq!(parse_cli_semver("3.0.1-beta.2 (x)"), Some((3, 0, 1)));
    }

    #[test]
    fn unreadable_version_is_none_so_we_fall_back_to_old_behaviour() {
        // 読めなければ None → 呼び出し側は --permission-prompt-tool を付けない＝従来動作。
        assert_eq!(parse_cli_semver(""), None);
        assert_eq!(parse_cli_semver("unknown"), None);
        assert_eq!(parse_cli_semver("2.1"), None);
    }

    #[test]
    fn version_gate_matches_what_was_verified_on_real_binaries() {
        // 実機で通ったのは 2.1.246 / 2.1.251 / 2.1.252。
        // 未確認の古い版には付けない（付けると終了コード1で即死するため）。
        for v in [(2, 1, 246), (2, 1, 251), (2, 1, 252), (2, 2, 0), (3, 0, 0)] {
            assert!(v >= MIN_VERSION_FOR_STDIO_PERMISSION_PROMPT, "{:?}", v);
        }
        for v in [(2, 1, 245), (2, 0, 999), (1, 9, 9)] {
            assert!(v < MIN_VERSION_FOR_STDIO_PERMISSION_PROMPT, "{:?}", v);
        }
    }

    #[test]
    fn old_cli_denials_produce_update_notice() {
        let v = serde_json::json!({"type":"result","permission_denials":[
            {"tool_name":"mcp__kuzira__kz_navigate","tool_use_id":"t1","tool_input":{}},
            {"tool_name":"mcp__kuzira__kz_navigate","tool_use_id":"t2","tool_input":{}}]});
        let text = old_cli_permission_notice(&v, Some((2, 1, 231))).expect("notice");
        assert!(text.contains("mcp__kuzira__kz_navigate"));
        assert_eq!(text.matches("mcp__kuzira__kz_navigate").count(), 1);
        assert!(text.contains("2.1.231"));
        assert!(text.contains("claude update"));
        // 版が読めないときも案内は出す
        assert!(old_cli_permission_notice(&v, None).is_some());
    }

    #[test]
    fn no_notice_without_denials_or_outside_result() {
        let empty = serde_json::json!({"type":"result","permission_denials":[]});
        assert!(old_cli_permission_notice(&empty, Some((2, 1, 231))).is_none());
        let missing = serde_json::json!({"type":"result"});
        assert!(old_cli_permission_notice(&missing, Some((2, 1, 231))).is_none());
        let other = serde_json::json!({"type":"assistant","permission_denials":[{"tool_name":"X"}]});
        assert!(old_cli_permission_notice(&other, Some((2, 1, 231))).is_none());
    }

    #[test]
    fn allow_echoes_input_and_persists_via_suggestions() {
        let input = serde_json::json!({"query": "ZUBOLAND"});
        let suggestions = serde_json::json!([{"type": "addRules", "behavior": "allow"}]);
        let body = build_permission_decision("allow", input.clone(), suggestions.clone());
        assert_eq!(body["behavior"], "allow");
        assert_eq!(body["updatedInput"], input);
        assert_eq!(body["updatedPermissions"], suggestions);
    }

    #[test]
    fn allow_once_does_not_persist() {
        let body = build_permission_decision(
            "allow_once",
            serde_json::json!({"a": 1}),
            serde_json::json!([{"type": "addRules"}]),
        );
        assert_eq!(body["behavior"], "allow");
        assert!(body.get("updatedPermissions").is_none());
    }

    #[test]
    fn deny_carries_a_reason_and_never_allows() {
        let body = build_permission_decision(
            "deny",
            serde_json::json!({"a": 1}),
            serde_json::json!([{"type": "addRules"}]),
        );
        assert_eq!(body["behavior"], "deny");
        assert!(body.get("updatedInput").is_none());
        assert!(body["message"].as_str().is_some());
    }

    #[test]
    fn missing_input_is_omitted_not_blanked() {
        // 控えが無いときに updatedInput:{} を送るとツールの引数を潰してしまう。
        let body = build_permission_decision(
            "allow",
            serde_json::Value::Null,
            serde_json::Value::Null,
        );
        assert_eq!(body["behavior"], "allow");
        assert!(body.get("updatedInput").is_none());
        assert!(body.get("updatedPermissions").is_none());
    }
}
