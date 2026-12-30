//! Codex CLI driver。
//!
//! 毎回聞く場合は公式 CLI の app-server と標準入出力で対話する。
//! それ以外は単発の exec。会話番号で再開する。app-server は条件を満たすときだけ次の依頼まで短時間残す。
//!
//! ToS 遵守メモ:
//!  - `codex-sdk` Node SDK は import しない
//!  - ChatGPT Plus/Pro の OAuth は CLI 側で完結（UNICREW は触らない）
//!  - サブスク or API キーの切替は CLI が認識する標準 env / 認証ファイルに任せる

use crate::providers::images::InputImage;
use crate::providers::types::{AuthMode, NormalizedEvent, PermissionMode, ProviderError, SpawnOpts};
use crate::providers::{CliProvider, SessionHandle};
use serde_json::Value;
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Arc, LazyLock};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::Mutex;

mod dialog;
pub(crate) use dialog::{login_changed, read_account_limits};

// resume は -C を受け付けない。開始時と再開時で作業場所の基準を変えない。
fn set_native_workspace(cmd: &mut tokio::process::Command, workspace: Option<&str>) -> Result<(), ProviderError> {
    if let Some(folder) = workspace.filter(|s| !s.is_empty()) {
        if !std::path::Path::new(folder).is_absolute() {
            return Err(ProviderError::Session("WORKSPACE_NOT_ABSOLUTE".into()));
        }
        cmd.current_dir(folder);
    }
    Ok(())
}

pub struct CodexProvider;

impl CodexProvider {
    pub fn new() -> Self {
        Self
    }
}

#[async_trait::async_trait]
impl CliProvider for CodexProvider {
    fn id(&self) -> &'static str {
        "codex"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        // Codex は send 時に都度 subprocess を立てるので、ここでは Ready だけ送って
        // ハンドルを返す。実セッション ID は最初の send 後に CLI から取得して保持。
        let _ = event_sender.send(NormalizedEvent::Ready {
            session_id: opts.session_id.clone(),
        });
        // 既存セッションを再開（任意）。
        // 値があれば最初の send から `codex exec resume <sid>` 経路に乗り、
        // 前回の会話履歴を CLI が読み込む。session が消えていた場合は CLI 側が
        // エラーを吐くので、UI 側でハンドリングする。
        let initial_cli_session = opts.resume_cli_session_id.clone();
        Ok(Box::new(CodexSessionHandle {
            session_id: opts.session_id,
            workspace: opts.workspace,
            model: opts.model,
            effort: opts.effort,
            service_tier: opts.service_tier,
            wsl_distro: opts.wsl_distro,
            tool_switches: opts.tool_switches,
            prompt_suggestions: opts.prompt_suggestions,
            auth_mode: opts.auth_mode,
            system_prompt: opts.system_prompt,
            permission_mode: opts.permission_mode,
            cli_session_id: Arc::new(Mutex::new(initial_cli_session)),
            event_sender,
            stopped: false,
            dialog: None,
            children: super::codex_child::Children::default(),
        }))
    }
}

/// `codex` に渡す引数を組み立てる（プログラム名は含まない）。
///
/// # なぜ純粋関数なのか
///
/// ここは「引数を1つ間違えると CLI が exit code 2 で即死し、UI からは
/// 『応答が来ない』としか見えない」場所で、実際に2回それが起きている:
///
/// 1. `-C` を `codex exec resume` に渡していた → 議論モードの2ラリー目から応答が消えた
/// 2. `--ask-for-approval` / `--sandbox` を `resume` にも渡していた
///    → **Plan モードが新規・再開の両方で起動即死**（2026-09-01 実測で発見）
///
/// どちらも「その組み合わせを一度も動かしていない」ことが原因だった。
/// 引数を目で読んで確かめるのをやめて、テストと実機検証が同じ関数を通るようにしてある。
///
/// # 🚨 codex の版差
///
/// `codex exec` と `codex exec resume` で使えるフラグが違う（0.150.1 実測）:
///
/// | | `exec` | `exec resume` |
/// |---|---|---|
/// | `-C, --cd` | ある | **無い** |
/// | `-s, --sandbox` | ある | **無い** |
/// | `--ask-for-approval` | **無い** | **無い** |
/// | `-c, --config` | ある | ある |
/// | `-i, --image` | ある | ある |
/// | `--dangerously-bypass-approvals-and-sandbox` | ある | ある |
///
/// だから両方で通るものだけを使う。読み取り専用は `-c` の設定上書きで表現する。
pub fn build_codex_args(
    resume_sid: Option<&str>,
    permission_mode: PermissionMode,
    model: &str,
    workspace: Option<&str>,
    image_paths: &[String],
) -> Vec<String> {
    build_codex_turn_args(resume_sid, permission_mode, model, None, workspace, image_paths)
}

fn build_codex_turn_args(
    resume_sid: Option<&str>,
    permission_mode: PermissionMode,
    model: &str,
    effort: Option<&str>,
    workspace: Option<&str>,
    image_paths: &[String],
) -> Vec<String> {
    let mut v: Vec<String> = Vec::new();

    if let Some(sid) = resume_sid {
        v.push("exec".into());
        v.push("resume".into());
        v.push(sid.into());
    } else {
        v.push("exec".into());
    }

    // 共通フラグ。
    v.push("--json".into());
    v.push("--skip-git-repo-check".into());

    // パーミッションモード（Shift+Tab トグル）。
    // - AcceptEdits: 初回も再開も作業場所の保護を維持する。対話のない exec では
    //   許可が必要な追加操作を断る。失敗時に保護を外して再試行しない。
    // - Plan: 読み取り・分析専用。書込・実行は静かに拒否し、走査と要約だけ通す。
    //
    // 🚨 Plan は 2026-09-01 まで `--sandbox read-only --ask-for-approval never` を
    //    渡しており、**Codex 経路の Plan モードは起動即死していた**（実測）:
    //      error: unexpected argument '--ask-for-approval' found   → exit code 2
    //    しかも `codex exec resume` には `--sandbox` すら無いので、新規・再開の
    //    どちらも死んでいた。自社コードは1文字も変えていないのに、codex 側が
    //    フラグを整理した時点で壊れた形。
    //
    //    いまは `-c` の設定上書きで同じことを表現している。2026-09-01 実測で
    //    読み取りは通り、書き込みは
    //    「patch rejected: writing is blocked by read-only sandbox」で実際に止まる
    //    （依頼したファイルが作られないことをファイルシステムで確認済み）。
    match permission_mode {
        PermissionMode::AcceptEdits => {
            v.push("-c".into());
            v.push("sandbox_mode=\"workspace-write\"".into());
            v.push("-c".into());
            v.push("sandbox_workspace_write.writable_roots=[]".into());
            v.push("-c".into());
            v.push("approval_policy=\"never\"".into());
        }
        PermissionMode::Plan | PermissionMode::Ask => {
            v.push("-c".into());
            v.push("sandbox_mode=\"read-only\"".into());
            v.push("-c".into());
            v.push("approval_policy=\"never\"".into());
        }
    }

    // 別の AI のモデルが入っていた古い記録は Codex に渡さない。
    if !model.is_empty() && !model.starts_with("claude-") {
        v.push("-m".into());
        v.push(model.into());
        if let Some(level) = effort {
            v.push("-c".into());
            v.push(format!("model_reasoning_effort=\"{}\"", level));
        }
    }

    // 🚨 `-C` は `codex exec` 専用フラグで、`codex exec resume` には存在しない。
    //    resume に渡すと clap が「unexpected argument '-C'」で即 exit code 2 で死ぬ
    //    → 議論モードの2ラリー目以降で Codex の応答が消える原因だった。
    //    resume 時は元セッションの cwd を引き継ぐので -C 不要。新規 exec の時だけ渡す。
    if resume_sid.is_none() {
        if let Some(ws) = workspace {
            v.push("-C".into());
            v.push(ws.into());
        }
    }

    // 添付画像。
    //
    // 🚨 必ず `--image=<path>` と **= 連結の1引数** で渡す。`--image <path>` と
    //    分けると、可変長引数（`<FILE>...`）が直後の `-`（stdin 指定）まで
    //    画像ファイルとして飲み込む。claude の `--allowedTools` と同じ罠。
    for path in image_paths {
        v.push(format!("--image={}", path));
    }

    // Windows の codex.cmd へ argv で渡すと、Rust 1.77+ が CVE-2024-24576 対策で
    // 改行入りの引数を弾く（"batch file arguments are invalid"）。
    // システムプロンプトが必ず複数行なので、`-` を引数に置いて stdin から流す方式にしている。
    // codex exec は引数末尾が `-` のとき stdin を読む。
    v.push("-".into());

    v
}

/// 速さの指定を `-c` で足す。`exec` と `exec resume` の両方にあり、末尾の `-`（標準入力）より前に置く。
fn with_service_tier(mut args: Vec<String>, tier: Option<&str>) -> Vec<String> {
    if let Some(tier) = tier {
        let at = args.len().saturating_sub(1);
        args.splice(at..at, ["-c".to_owned(), format!("service_tier=\"{tier}\"")]);
    }
    args
}

/// Codex 自身のログインを使わせる（環境変数の鍵で、気づかず従量課金になるのを防ぐ）。
fn use_own_login(cmd: &mut tokio::process::Command) {
    cmd.env_remove("OPENAI_API_KEY").env_remove("CODEX_API_KEY");
}

/// WSL の中で Codex が動き出すのを待っている間だけある。
struct Waking {
    started: Arc<std::sync::atomic::AtomicBool>,
    /// 依頼の文を渡してよいという合図。送らずに捨てると、文は渡らない。
    go: tokio::sync::oneshot::Sender<()>,
    until: tokio::time::Instant,
}

/// 利用枠は Windows 側の Codex の記録から読む。WSL で動かした依頼の分はそこに無いので読まない。
fn reads_limits(auth: &AuthMode, wsl: Option<&str>) -> bool {
    *auth == AuthMode::Subscription && wsl.is_none()
}

pub struct CodexSessionHandle {
    /// UNICREW 内部 ID（React 側で使う）
    session_id: String,
    workspace: Option<String>,
    model: String,
    effort: Option<String>,
    service_tier: Option<String>,
    wsl_distro: Option<String>,
    tool_switches: crate::tool_switches::Switches,
    prompt_suggestions: bool,
    auth_mode: AuthMode,
    system_prompt: String,
    permission_mode: PermissionMode,
    /// Codex CLI 側のセッションID（最初の exec で取得）
    cli_session_id: Arc<Mutex<Option<String>>>,
    event_sender: UnboundedSender<NormalizedEvent>,
    stopped: bool,
    dialog: Option<dialog::Control>,
    children: super::codex_child::Children,
}

#[async_trait::async_trait]
impl SessionHandle for CodexSessionHandle {
    fn steer(&mut self, turn: &str, text: &str) -> Result<tokio::sync::oneshot::Receiver<bool>, ProviderError> {
        self.dialog.as_ref().ok_or_else(dialog::expired)?.steer(turn, text)
    }

    async fn compact_context(&mut self) -> Result<(), ProviderError> {
        let previous = self.cli_session_id.lock().await.clone();
        if self.stopped || self.permission_mode != PermissionMode::Ask || previous.is_none() {
            return Err(ProviderError::Session("COMPACT_UNAVAILABLE".into()));
        }
        self.send_interactive("", vec![], vec![], previous, true).await
    }

    async fn send_user_message(&mut self, text: &str) -> Result<(), ProviderError> {
        self.send_user_message_with_images(text, &[]).await
    }

    /// 添付画像を **本物の画像として** codex に渡す。
    ///
    /// codex CLI には公式の受け口がある（2026-09-01 実測で発見）:
    ///   `codex exec --image=<FILE>` / `codex exec resume <sid> --image=<FILE>`
    /// どちらにも `-i, --image` があるので、新規・再開のどちらでも渡せる。
    ///
    /// UNICREW はこれを一度も使っておらず、画像は本文にパスを書いて
    /// 「開いて見て」と頼むだけだった。codex は自力で開けることが多く
    /// claude 経路ほど露骨には壊れていなかったが、読み取り専用の Plan モードや
    /// 権限の外にあるファイルでは同じ壁に当たる。
    ///
    /// 実測（2026-09-01）: `--image=` で渡すと、コマンド実行を1回もせずに
    /// 画像のピクセルにしか無い単語を答えた。
    async fn send_user_message_with_images(
        &mut self,
        text: &str,
        images: &[InputImage],
    ) -> Result<(), ProviderError> {
        if self.stopped {
            return Ok(());
        }

        let files = super::snapshots::codex_files(images).map_err(ProviderError::Session)?;
        let (image_paths, skipped) = if files.is_empty() {
            crate::providers::images::usable_image_paths(images)
        } else {
            let paths = files.iter().map(|file| {
                file.path().to_str().map(str::to_owned)
                    .ok_or_else(|| ProviderError::Session("画像の保存先を読み取れません".into()))
            }).collect::<Result<Vec<_>, _>>()?;
            (paths, 0)
        };
        if skipped > 0 {
            eprintln!(
                "[unicrew/codex] 添付画像 {} 件は添付を見送りました（形式・サイズ・枚数のいずれか）。本文のパス経由で従来どおり処理されます",
                skipped
            );
        }

        let cli_session = self.cli_session_id.lock().await.clone();
        // 毎回確認では dialog 側で、開始・再開の両方に developerInstructions を付ける。
        // exec 経由では初回の本文にだけ決まりを付ける。
        // 画像を添付できたときは、本文に残っているパス行を見て
        // 律儀にファイルを開きに行かないよう一文を足す（claude 経路と同じ扱い）。
        let text_owned = if image_paths.is_empty() {
            text.to_string()
        } else {
            format!(
                "{}{}",
                text,
                crate::providers::images::inline_notice(image_paths.len())
            )
        };
        let text = text_owned.as_str();

        if self.permission_mode == PermissionMode::Ask {
            return self.send_interactive(text, image_paths, files, cli_session, false).await;
        }

        let prompt = if cli_session.is_none() && !self.system_prompt.is_empty() {
            format!("{}\n\n---\n\n{}", self.system_prompt, text)
        } else {
            text.to_string()
        };
        // 新規の exec と、同じ会話の exec resume のたびに選択を渡す。
        let args = with_service_tier(
            build_codex_turn_args(
                cli_session.as_deref(),
                self.permission_mode,
                &self.model,
                self.effort.as_deref(),
                // WSL の中では、台本が作業フォルダへ移ってから起動する
                self.workspace.as_deref().filter(|_| self.wsl_distro.is_none()),
                &image_paths,
            ),
            self.service_tier.as_deref(),
        );
        let turn = match &self.wsl_distro {
            Some(distro) => Some(crate::wsl::Turn::new(distro).map_err(ProviderError::Session)?),
            None => None,
        };
        let (go, ready) = tokio::sync::oneshot::channel();
        let waking = turn.as_ref().map(|turn| Waking {
            started: Arc::clone(&turn.started), go, until: tokio::time::Instant::now() + crate::wsl::WAKE,
        });
        let mut cmd = if let Some(turn) = &turn {
            crate::wsl::codex_command(&turn.distro, self.workspace.as_deref(), &args, Some(&turn.mark))
        } else {
            self.tool_switches.check_cli("codex").await.map_err(ProviderError::Session)?;
            let mut cmd = crate::build_silent_command("codex");
            set_native_workspace(&mut cmd, self.workspace.as_deref())?;
            self.tool_switches.codex_settings(&mut cmd);
            self.tool_switches.codex_servers(&mut cmd, self.workspace.as_deref()).await.map_err(ProviderError::Session)?;
            crate::cli_profile::conversation_options("codex", &mut cmd);
            cmd.args(args);
            cmd
        };

        use_own_login(&mut cmd);

        // stdin にプロンプトを書き込んで close する。argv 経由を回避するための方策。
        cmd.stdin(Stdio::piped());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        let started_at = chrono::Utc::now().timestamp_millis();
        // 別の設定フォルダを使った会話で、通常のログイン先の利用枠を表示しない。
        let subscription = !crate::cli_profile::selected("codex")
            && reads_limits(&self.auth_mode, self.wsl_distro.as_deref());
        let mut request = super::codex_child::Request::launch(&mut cmd, turn).map_err(|e| {
            ProviderError::SpawnFailed(format!(
                "codex CLI を起動できませんでした（インストール / PATH を確認してください）: {}",
                e
            ))
        })?;

        // stdin にプロンプトを流す → close（drop で EOF が立つ）
        request.images = files;
        let waits = request.wsl.is_some();
        let child = &mut request.child;
        if let Some(mut stdin) = child.stdin.take() {
            let bytes = prompt.into_bytes();
            tokio::spawn(async move {
                // WSL では、動き出したと分かってから渡す。先に渡すと、直後に止めたとき「まだ始まっていない」と見なしてしまう。
                if waits && ready.await.is_err() {
                    return;
                }
                let _ = stdin.write_all(&bytes).await;
                let _ = stdin.shutdown().await;
            });
        }

        let stdout = child.stdout.take().ok_or_else(|| {
            ProviderError::Session("codex subprocess の stdout が取得できません".into())
        })?;
        let stderr = child.stderr.take().ok_or_else(|| {
            ProviderError::Session("codex subprocess の stderr が取得できません".into())
        })?;

        let session_id_for_stdout = self.session_id.clone();
        let event_sender_stdout = self.event_sender.clone();
        let cli_session_for_stdout = Arc::clone(&self.cli_session_id);
        let (done, checked) = tokio::sync::oneshot::channel::<bool>();

        tokio::spawn(read_codex_output(
            stdout, session_id_for_stdout, event_sender_stdout, cli_session_for_stdout,
            subscription, started_at, done, Arc::clone(&request.completed), waking,
        ));

        let session_id_for_stderr = self.session_id.clone();
        let event_sender_stderr = self.event_sender.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(stderr).lines();
            let mut checked = Some(checked);
            while let Ok(Some(line)) = reader.next_line().await {
                if line.trim().is_empty() {
                    continue;
                }
                let lower = line.to_lowercase();
                if lower.contains("error") || lower.contains("failed") {
                    let event = NormalizedEvent::Error {
                        session_id: session_id_for_stderr.clone(),
                        message: line,
                    };
                    if let Some(checked) = checked.take() {
                        // 読み取りを止めず、最初の候補だけを標準出力の終了まで保留する。
                        tokio::spawn(forward_stderr(checked, event_sender_stderr.clone(), event));
                    }
                }
            }
        });

        // 通常は終了を待つ。会話を止めるときだけ、まだ動いている依頼へ停止を伝える。
        self.children.track(request).await;

        Ok(())
    }

    async fn send_permission_response(
        &mut self,
        request_id: &str,
        decision: &str,
    ) -> Result<(), ProviderError> {
        self.dialog.as_ref().ok_or_else(dialog::expired)?.answer(request_id, decision).await
    }

    async fn stop(&mut self) -> Result<(), ProviderError> {
        self.stopped = true;
        self.dialog.take();
        self.children.stop().await.map_err(ProviderError::Session)
    }
}

/// Codex JSONL イベントを NormalizedEvent に変換。
///
/// Codex CLI には2種類のイベント形がある（バージョンで違う）:
///
/// **旧形（〜 codex-cli 0.x 初期）**:
///   - `{"id":"...","msg":{"type":"agent_message","message":"..."}}`
///   - `{"id":"...","msg":{"type":"task_started", "session_id": "uuid"}}`
///   - `{"id":"...","msg":{"type":"task_complete","last_agent_message":"..."}}`
///   - `{"id":"...","msg":{"type":"error", "message":"..."}}`
///
/// **新形（codex-cli 0.117〜）**:
///   - `{"type":"thread.started","thread_id":"uuid"}`
///   - `{"type":"turn.started"}`
///   - `{"type":"item.completed","item":{...}}` (assistant message / tool use / tool result)
///   - `{"type":"turn.completed","usage":{...}}`
///   - `{"type":"turn.failed","error":{"message":"..."}}`
///   - `{"type":"error","message":"..."}`
///
/// 両方を吸収する。
fn normalize_codex_event(session_id: &str, v: &Value) -> Vec<NormalizedEvent> {
    // 新形は `type` がトップレベル。旧形は `msg.type` にある。
    if v.get("msg").is_some() {
        normalize_legacy(session_id, v)
    } else if v.get("type").is_some() {
        normalize_new(session_id, v)
    } else {
        vec![]
    }
}

/// 旧形（msg ラッパー）パーサ。
fn normalize_legacy(session_id: &str, v: &Value) -> Vec<NormalizedEvent> {
    let Some(msg) = v.get("msg") else {
        return vec![];
    };
    let msg_type = msg.get("type").and_then(|x| x.as_str()).unwrap_or("");

    match msg_type {
        "agent_message" | "agent_message_delta" => {
            if let Some(text) = msg
                .get("message")
                .or_else(|| msg.get("delta"))
                .and_then(|x| x.as_str())
            {
                vec![NormalizedEvent::AssistantText {
                    session_id: session_id.to_string(),
                    text: text.to_string(),
                }]
            } else {
                vec![]
            }
        }
        "exec_command_begin" | "command_started" | "tool_use" => {
            let tool_use_id = msg
                .get("call_id")
                .or_else(|| msg.get("id"))
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let tool_name = msg
                .get("tool")
                .or_else(|| msg.get("command"))
                .and_then(|x| x.as_str())
                .unwrap_or("Bash")
                .to_string();
            let tool_input = msg.clone();
            vec![NormalizedEvent::ToolUse {
                session_id: session_id.to_string(),
                tool_use_id,
                tool_name,
                tool_input,
            }]
        }
        "exec_command_end" | "command_executed" | "tool_result" => {
            let tool_use_id = msg
                .get("call_id")
                .or_else(|| msg.get("id"))
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let is_error = msg
                .get("exit_code")
                .and_then(|x| x.as_i64())
                .map(|c| c != 0)
                .unwrap_or(false);
            let content = msg
                .get("stdout")
                .or_else(|| msg.get("output"))
                .cloned()
                .unwrap_or(Value::Null);
            vec![NormalizedEvent::ToolResult {
                session_id: session_id.to_string(),
                tool_use_id,
                is_error,
                content,
            }]
        }
        "task_complete" => {
            let cost = msg.get("cost_usd").and_then(|x| x.as_f64());
            let usage = msg.get("usage").cloned();
            vec![NormalizedEvent::Result {
                session_id: session_id.to_string(),
                subtype: "success".to_string(),
                cost_usd: cost,
                usage,
            }]
        }
        "error" => {
            let message = msg
                .get("message")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            vec![NormalizedEvent::Error {
                session_id: session_id.to_string(),
                message,
            }]
        }
        _ => vec![],
    }
}

/// 新形（top-level `type`）パーサ — codex-cli 0.117+ で観測されるフォーマット。
fn normalize_new(session_id: &str, v: &Value) -> Vec<NormalizedEvent> {
    let event_type = v.get("type").and_then(|x| x.as_str()).unwrap_or("");

    match event_type {
        // thread.started / turn.started は、CLI が動き出した印。画面に出す物は無いが、Ready を流す。
        // 起動時の Ready は CLI の出力を待たずに出しているので、画面の側は、CLI から届いたこちらを「反応があった」証拠に使う
        // （続きから起動して黙り込んだ CLI の立て直し。lib/resume-watchdog.ts）。
        "thread.started" | "turn.started" => vec![NormalizedEvent::Ready { session_id: session_id.to_string() }],
        // item.started: コマンド実行が「始まった」シグナル。
        // 完了を待たず ToolUse を即発火しないと、UI 側で「Codex 何やってるか分からない時間」が出る。
        // command_execution 系のときだけ ToolUse を発火（assistant_message は started では未確定なので無視）。
        "item.started" => normalize_new_item_started(session_id, v),
        // item.completed / item.added: assistant message / tool use / tool result が item として届く。
        "item.completed" | "item.added" => normalize_new_item(session_id, v),
        "agent_message" | "agent_message_delta" => {
            // 新形でも一部のCLI流派が直接 agent_message を出すケースがある
            if let Some(text) = v
                .get("message")
                .or_else(|| v.get("delta"))
                .and_then(|x| x.as_str())
            {
                vec![NormalizedEvent::AssistantText {
                    session_id: session_id.to_string(),
                    text: text.to_string(),
                }]
            } else {
                vec![]
            }
        }
        "turn.completed" => {
            let usage = v.get("usage").cloned();
            vec![NormalizedEvent::Result {
                session_id: session_id.to_string(),
                subtype: "success".to_string(),
                cost_usd: None,
                usage,
            }]
        }
        "turn.failed" => {
            let message = v
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            vec![NormalizedEvent::Error {
                session_id: session_id.to_string(),
                message,
            }]
        }
        "error" => {
            let message = v
                .get("message")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            vec![NormalizedEvent::Error {
                session_id: session_id.to_string(),
                message: crate::wsl::reason(message),
            }]
        }
        _ => vec![],
    }
}

/// 新形 `item.started` の中身を分岐する。
///
/// command_execution 系は「始まった」段階で ToolUse を発火し、UI に進行中バブルを描かせる。
/// assistant_message などのテキスト系は started 時点では未確定（中身が空 or 部分）なので無視し、
/// completed フェーズの normalize_new_item で確定値を一括発火する。
fn normalize_new_item_started(session_id: &str, v: &Value) -> Vec<NormalizedEvent> {
    let Some(item) = v.get("item") else {
        return vec![];
    };
    let item_type = item.get("type").and_then(|x| x.as_str()).unwrap_or("");

    if !matches!(item_type, "command_execution" | "tool_call" | "exec_command") {
        return vec![];
    }

    let tool_use_id = item
        .get("id")
        .or_else(|| item.get("call_id"))
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let tool_name = item
        .get("name")
        .or_else(|| item.get("tool"))
        .and_then(|x| x.as_str())
        .unwrap_or("Bash")
        .to_string();
    let tool_input = item.clone();

    vec![NormalizedEvent::ToolUse {
        session_id: session_id.to_string(),
        tool_use_id,
        tool_name,
        tool_input,
    }]
}

/// 新形 `item.completed` / `item.added` の中身を分岐する。
///
/// command_execution 系は ToolUse を**スキップ**して ToolResult だけ発火する
/// （ToolUse は normalize_new_item_started 側で先に発火済みの想定）。
/// 出力フィールドが無い場合は何も出さない（古い CLI 派が item.added だけで完結する流派には
/// `item.added` でも一旦 ToolUse を出していた頃の名残だが、ActivityPanel 廃止後は
/// チャット側で進行中バブル表示が要らないので、started → completed の二段運用に統一する）。
fn normalize_new_item(session_id: &str, v: &Value) -> Vec<NormalizedEvent> {
    let Some(item) = v.get("item") else {
        return vec![];
    };
    let item_type = item.get("type").and_then(|x| x.as_str()).unwrap_or("");

    match item_type {
        // assistant が出力したテキスト
        "agent_message" | "assistant_message" | "message" => {
            let text = item
                .get("text")
                .or_else(|| item.get("message"))
                .or_else(|| item.get("content"))
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            if text.is_empty() {
                vec![]
            } else {
                vec![NormalizedEvent::AssistantText {
                    session_id: session_id.to_string(),
                    text,
                }]
            }
        }
        // ツール呼び出し（コマンド実行）— ToolUse は started 側で既出。ここでは ToolResult のみ。
        "command_execution" | "tool_call" | "exec_command" => {
            let output_opt = item.get("output").or_else(|| item.get("stdout"));
            let Some(output) = output_opt else {
                return vec![];
            };
            let tool_use_id = item
                .get("id")
                .or_else(|| item.get("call_id"))
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let is_error = item
                .get("exit_code")
                .and_then(|x| x.as_i64())
                .map(|c| c != 0)
                .unwrap_or(false);
            vec![NormalizedEvent::ToolResult {
                session_id: session_id.to_string(),
                tool_use_id,
                is_error,
                content: output.clone(),
            }]
        }
        _ => vec![],
    }
}

fn retry_notice(text: &str) -> bool {
    let lower = text.trim().to_ascii_lowercase();
    let message = lower.strip_prefix("error:").unwrap_or(&lower).trim();
    message.starts_with("reconnecting") || message.contains("retrying")
}

/// 会話ごとの、前の返事までに使った量。turn.completed の usage は、会話の始めからの合計で届く（codex 0.177.3 で実測）。
static TOTALS: LazyLock<Mutex<HashMap<String, Value>>> = LazyLock::new(Default::default);

/// 今回の返事で使った分。before は、この返事が始まったときの合計（同じ会話の別の返事が先に終わっても変わらない）。
/// 前の合計が分からない（アプリを開き直した後の最初の返事）・合計が減ったときは、数えない。
fn used_this_turn(before: Option<&Value>, total: &Value) -> Option<Value> {
    let before = before?;
    let mut turn = total.clone();
    for (name, value) in turn.as_object_mut()? {
        let Some(now) = value.as_u64() else { continue };
        *value = now.checked_sub(before[name.as_str()].as_u64().unwrap_or(0))?.into();
    }
    Some(turn)
}

async fn read_codex_output(
    stdout: impl tokio::io::AsyncRead + Unpin,
    session: String,
    sender: UnboundedSender<NormalizedEvent>,
    cli: Arc<Mutex<Option<String>>>,
    subscription: bool,
    started_at: i64,
    done: tokio::sync::oneshot::Sender<bool>,
    completed: Arc<std::sync::atomic::AtomicBool>,
    mut waking: Option<Waking>,
) {
    let mut reader = BufReader::new(stdout).lines();
    let mut usage = super::codex_limits::Turn::new(subscription);
    let mut done = Some(done);
    let mut retry = None;
    let resumed = cli.lock().await.is_some();
    let mut counted: Option<(String, Option<Value>)> = None;
    loop {
        let line = match &waking {
            Some(waking) => match tokio::time::timeout_at(waking.until, reader.next_line()).await {
                Ok(line) => line,
                Err(_) => {
                    // 依頼の文を渡さないまま終える。後から動き出しても、Codex は何もせずに終わる。
                    if let Some(done) = done.take() {
                        let _ = done.send(true);
                        let _ = sender.send(NormalizedEvent::TurnEnded);
                        let _ = sender.send(NormalizedEvent::Error { session_id: session, message: crate::wsl::silence() });
                    }
                    return;
                }
            },
            None => reader.next_line().await,
        };
        let Ok(Some(line)) = line else { break };
        // 利用者の .profile が改行なしで何か出すと、同じ行の終わりに付く。
        if line.trim_end().ends_with(crate::wsl::START) {
            if let Some(waking) = waking.take() {
                // 止めるときに見る印を、文を渡すより先に付ける。
                waking.started.store(true, std::sync::atomic::Ordering::Release);
                let _ = waking.go.send(());
            }
            continue;
        }
        // 同じ会話で次の依頼が始まっても、終わった処理の遅い通知を流さない。
        if done.is_none() || line.trim().is_empty() {
            continue;
        }
        let parsed: Result<Value, _> = serde_json::from_str(&line);
        let v = match parsed {
            Ok(v) => v,
            Err(_) => {
                // Codex は usage limit 等の致命的エラーを JSON ではなく
                // 平文で stdout に出す（例:
                //   "ERROR: You've hit your usage limit. ... try again at 6:41 PM."）。
                // stderr 側の error 検知には乗らないため、ここで握りつぶすと
                // フロントの draft が「…」のまま無言で固まる。
                // エラー兆候のある平文行だけを Error イベントへ昇格させる
                // （良性の非 JSON 行は従来どおりスキップして UI ノイズを増やさない）。
                let trimmed = line.trim();
                let lower = trimmed.to_lowercase();
                let looks_fatal = trimmed.starts_with("ERROR:")
                    || lower.contains("usage limit")
                    || lower.contains("rate limit")
                    || lower.contains("quota exceeded")
                    || lower.contains("you've hit your usage")
                    // WSL 自体が動かないとき、wsl.exe は標準出力に「エラー コード: Wsl/Service/…」と書く
                    || trimmed.contains(": Wsl/");
                if looks_fatal && retry_notice(trimmed) {
                    retry = Some(NormalizedEvent::Error {
                        session_id: session.clone(), message: trimmed.to_owned(),
                    });
                } else if looks_fatal {
                    usage.finish(&session, started_at, &sender).await;
                    if let Some(done) = done.take() { let _ = done.send(true); }
                    let _ = sender.send(NormalizedEvent::TurnEnded);
                    let _ = sender.send(NormalizedEvent::Error {
                        session_id: session.clone(),
                        message: trimmed.to_string(),
                    });
                }
                continue;
            }
        };
        // Codex CLI の JSONL イベント正規化
        let mut events = normalize_codex_event(&session, &v);
        // 再接続中の通知は最終結果ではない。結果がないまま終了した場合だけ知らせる。
        let payload = v.get("msg").unwrap_or(&v);
        if payload["type"] == "error" && payload["message"].as_str().is_some_and(retry_notice) {
            retry = events.into_iter().next();
            continue;
        }
        // 初回 session_id を捕捉。捕捉できたらフロントへ CliSessionId イベントを送って
        // thread.codexSessionId として永続化させる（再起動後の `exec resume` 用）。
        if let Some(sid) = extract_session_id(&v) {
            let mut guard = cli.lock().await;
            if guard.is_none() {
                *guard = Some(sid.clone());
                let _ = sender.send(NormalizedEvent::CliSessionId {
                    session_id: session.clone(),
                    cli_session_id: sid,
                    on_this_pc: false,
               });
            }
        }
        if v["type"] == "thread.started" {
            let saved = cli.lock().await;
            usage.bind(v["thread_id"].as_str(), saved.as_deref());
            if let Some(id) = v["thread_id"].as_str() {
                let mut totals = TOTALS.lock().await;
                if !resumed { totals.insert(id.into(), Value::Object(Default::default())); }
                counted = Some((id.into(), totals.get(id).cloned()));
            }
        }
        if v["type"] == "turn.completed" {
            for event in &mut events {
                let NormalizedEvent::Result { usage, .. } = event else { continue };
                let (Some(total), Some((id, before))) = (usage.take(), &counted) else { continue };
                *usage = used_this_turn(before.as_ref(), &total);
                TOTALS.lock().await.insert(id.clone(), total);
            }
        }
        if events.iter().any(|e| matches!(e, NormalizedEvent::Result { .. } | NormalizedEvent::Error { .. })) {
            if events.iter().any(|event| matches!(event, NormalizedEvent::Result { subtype, .. } if subtype == "success")) {
                completed.store(true, std::sync::atomic::Ordering::Release);
            }
            usage.finish(&session, started_at, &sender).await;
            if let Some(done) = done.take() { let _ = done.send(true); }
            // 失敗は Error だけで終わる。先に終わりを伝え、画面がエラーを見た時には次の操作ができるようにする。
            if !events.iter().any(NormalizedEvent::ends_turn) {
                let _ = sender.send(NormalizedEvent::TurnEnded);
            }
        }
        for ev in events {
            if sender.send(ev).is_err() {
                return;
            }
        }
    }
    // 標準エラー出力以外に結果を出さず終了したとき。
    usage.finish(&session, started_at, &sender).await;
    if let Some(done) = done {
        let _ = sender.send(NormalizedEvent::TurnEnded);
        let _ = done.send(retry.is_some());
        if let Some(error) = retry { let _ = sender.send(error); }
    }
}

async fn forward_stderr(
    checked: tokio::sync::oneshot::Receiver<bool>,
    sender: UnboundedSender<NormalizedEvent>,
    error: NormalizedEvent,
) {
    // 先に失敗を送ると画面が受信を止める。標準出力に結果が出た場合は重ねて送らない。
    // 警告の後に再試行が長引くことがある。時刻だけで処理を打ち切らない。
    if matches!(checked.await, Ok(false)) {
        let _ = sender.send(error);
    }
}

fn extract_session_id(v: &Value) -> Option<String> {
    // 旧形: msg.session_id
    if let Some(s) = v.get("msg").and_then(|m| m.get("session_id")).and_then(|x| x.as_str()) {
        return Some(s.to_string());
    }
    // 新形: thread.started イベントの thread_id を session_id 相当として扱う
    // （codex CLI は exec resume <thread_id> で再開するので等価）
    if let Some(s) = v.get("thread_id").and_then(|x| x.as_str()) {
        return Some(s.to_string());
    }
    if let Some(s) = v.get("session_id").and_then(|x| x.as_str()) {
        return Some(s.to_string());
    }
    None
}

#[cfg(test)]
mod codex_args_tests {
    use super::*;

    #[tokio::test]
    async fn late_stdout_lines_cannot_fail_the_next_request() {
        let lines = br#"{"type":"thread.started","thread_id":"test"}
{"type":"turn.completed"}
ERROR: usage limit
{"type":"error","message":"late"}
{"type":"turn.failed","error":{"message":"late"}}"#;
        let (done, checked) = tokio::sync::oneshot::channel();
        let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
        read_codex_output(&lines[..], "s".into(), sender, Arc::new(Mutex::new(None)), false, 0, done, Default::default(), None).await;
        assert!(checked.await.unwrap());
        assert!(matches!(events.try_recv(), Ok(NormalizedEvent::CliSessionId { .. })));
        // thread.started は、CLI が動き出した印として Ready になる
        assert!(matches!(events.try_recv(), Ok(NormalizedEvent::Ready { .. })));
        assert!(matches!(events.try_recv(), Ok(NormalizedEvent::Result { .. })));
        assert!(events.try_recv().is_err());
    }

    /// 続きの会話では CliSessionId を出し直さない。CLI が動き出した証拠は、thread.started・turn.started から作る Ready だけ。
    #[tokio::test]
    async fn a_resumed_turn_still_reports_that_the_cli_started() {
        for line in [r#"{"type":"thread.started","thread_id":"kept"}"#, r#"{"type":"turn.started"}"#] {
            let lines = format!("{line}\n{{\"type\":\"turn.completed\"}}");
            let (done, _checked) = tokio::sync::oneshot::channel();
            let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
            read_codex_output(lines.as_bytes(), "s".into(), sender, Arc::new(Mutex::new(Some("kept".into()))), false, 0, done, Default::default(), None).await;
            assert!(matches!(events.try_recv(), Ok(NormalizedEvent::Ready { session_id }) if session_id == "s"), "{line}");
            assert!(matches!(events.try_recv(), Ok(NormalizedEvent::Result { .. })), "{line}");
        }
    }

    /// codex 0.177.3 で、同じ会話に3回頼んだときの実測の並び。
    #[tokio::test]
    async fn each_reply_counts_only_what_it_used() {
        use tokio::io::AsyncWriteExt;
        fn finished((input, cached, output): (u64, u64, u64)) -> String {
            serde_json::json!({"type":"turn.completed","usage":
                {"input_tokens":input,"cached_input_tokens":cached,"output_tokens":output}}).to_string() + "\n"
        }
        let started = |thread: &str| format!("{{\"type\":\"thread.started\",\"thread_id\":\"{thread}\"}}\n");
        async fn read(lines: impl tokio::io::AsyncRead + Unpin, thread: &str, resumed: bool) -> Value {
            let (done, _checked) = tokio::sync::oneshot::channel();
            let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
            let cli = Arc::new(Mutex::new(resumed.then(|| thread.to_owned())));
            read_codex_output(lines, "s".into(), sender, cli, false, 0, done, Default::default(), None).await;
            while let Ok(event) = events.try_recv() {
                if let NormalizedEvent::Result { usage, .. } = event {
                    return usage.map_or(Value::Null, |u| serde_json::json!([u["input_tokens"], u["cached_input_tokens"], u["output_tokens"]]));
                }
            }
            "no result".into()
        }
        let reply = |thread: &'static str, resumed, total: Option<_>| {
            let lines = started(thread) + &total.map(finished).unwrap_or_default();
            async move { read(lines.as_bytes(), thread, resumed).await }
        };
        let seen = |input: u64, cached: u64, output: u64| serde_json::json!([input, cached, output]);
        assert_eq!(reply("sum-1", false, Some((19280, 6400, 5))).await, seen(19280, 6400, 5));
        assert_eq!(reply("sum-1", true, Some((38576, 25677, 10))).await, seen(19296, 19277, 5));
        assert_eq!(reply("sum-1", true, Some((57888, 44970, 15))).await, seen(19312, 19293, 5));
        // 合計が減ったら数えず、そこから数え直す。
        assert_eq!(reply("sum-1", true, Some((100, 0, 1))).await, Value::Null);
        assert_eq!(reply("sum-1", true, Some((150, 20, 3))).await, seen(50, 20, 2));
        // アプリを開き直した後の最初の返事は、前の合計が分からない。
        assert_eq!(reply("sum-2", true, Some((500, 0, 9))).await, Value::Null);
        assert_eq!(reply("sum-2", true, Some((700, 100, 12))).await, seen(200, 100, 3));
        // 最初の返事を途中で止めたら、その分は次の返事に含まれる。
        assert_eq!(reply("sum-3", false, None).await, "no result");
        assert_eq!(reply("sum-3", true, Some((30, 0, 2))).await, seen(30, 0, 2));
        // 同じ会話の続きを2つ同時に動かしても、どちらも始まったときの合計からの差になる。
        let (mut slow, lines) = tokio::io::duplex(4096);
        slow.write_all(started("sum-3").as_bytes()).await.unwrap();
        let waiting = tokio::spawn(read(lines, "sum-3", true));
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert_eq!(reply("sum-3", true, Some((80, 0, 7))).await, seen(50, 0, 5));
        slow.write_all(finished((60, 0, 4)).as_bytes()).await.unwrap();
        drop(slow);
        assert_eq!(waiting.await.unwrap(), seen(30, 0, 2));
    }

    #[tokio::test]
    async fn stderr_is_delivered_after_limits_unless_stdout_reported_a_result() {
        for reported in [true, false] {
            let (done, checked) = tokio::sync::oneshot::channel();
            let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
            let err = NormalizedEvent::Error { session_id: "s".into(), message: "usage limit".into() };
            let task = tokio::spawn(forward_stderr(checked, sender.clone(), err));
            tokio::task::yield_now().await;
            assert!(events.try_recv().is_err());
            sender.send(NormalizedEvent::RateLimit {
                session_id: "s".into(), source: Some("codex".into()), observed_at: Some(1000),
                window: "five_hour".into(), utilization: 1.0, resets_at: 300,
            }).unwrap();
            done.send(reported).unwrap();
            task.await.unwrap();
            assert!(matches!(events.try_recv(), Ok(NormalizedEvent::RateLimit { .. })));
            if !reported {
                assert!(matches!(events.try_recv(), Ok(NormalizedEvent::Error { .. })));
            }
            assert!(events.try_recv().is_err());
        }
    }

    #[tokio::test]
    async fn reconnecting_is_only_an_error_without_a_later_result() {
        for (tail, success) in [(r#"{"type":"turn.completed"}"#, true), ("", false),
            (r#"{"type":"turn.failed","error":{"message":"failure"}}"#, false)] {
            let lines = format!("{{\"type\":\"error\",\"message\":\"Reconnecting... 1/5\"}}\n{tail}");
            let (done, checked) = tokio::sync::oneshot::channel();
            let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
            let completed = Arc::new(std::sync::atomic::AtomicBool::new(false));
            read_codex_output(lines.as_bytes(), "s".into(), sender, Arc::new(Mutex::new(None)),
                false, 0, done, completed.clone(), None).await;
            assert!(checked.await.unwrap());
            assert_eq!(completed.load(std::sync::atomic::Ordering::Acquire), success);
            if !success { assert!(matches!(events.try_recv(), Ok(NormalizedEvent::TurnEnded))); }
            let event = events.try_recv().unwrap();
            if success {
                assert!(matches!(event, NormalizedEvent::Result { .. }));
            } else {
                assert!(matches!(event, NormalizedEvent::Error { message, .. }
                    if message == if tail.is_empty() { "Reconnecting... 1/5" } else { "failure" }));
            }
            assert!(events.try_recv().is_err());
        }
    }

    #[tokio::test]
    async fn legacy_and_plain_retries_do_not_hide_success_or_a_final_failure() {
        for notice in [r#"{"msg":{"type":"error","message":"Reconnecting... 1/5"}}"#,
            "ERROR: rate limit, retrying"] {
            for (result, ok) in [(r#"{"msg":{"type":"task_complete"}}"#, true),
                (r#"{"type":"turn.failed","error":{"message":"retrying stopped"}}"#, false)] {
                let lines = format!("{notice}\n{result}");
                let (done, checked) = tokio::sync::oneshot::channel();
                let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
                read_codex_output(lines.as_bytes(), "s".into(), sender, Arc::new(Mutex::new(None)),
                    false, 0, done, Default::default(), None).await;
                assert!(checked.await.unwrap());
                if !ok { assert!(matches!(events.try_recv(), Ok(NormalizedEvent::TurnEnded))); }
                let event = events.try_recv().unwrap();
                if ok {
                    assert!(matches!(event, NormalizedEvent::Result { .. }));
                } else {
                    assert!(matches!(event, NormalizedEvent::Error { message, .. } if message == "retrying stopped"));
                }
                assert!(events.try_recv().is_err());
            }
        }
    }

    #[tokio::test]
    async fn the_start_inside_wsl_is_noticed_without_being_shown() {
        for (line, begun) in [("CODEX_WSL_START", true), ("profile> CODEX_WSL_START\r", true), ("起動しています", false),
            (r#"{"type":"item.completed","item":{"type":"agent_message","text":"CODEX_WSL_START"}}"#, false)] {
            let (done, _checked) = tokio::sync::oneshot::channel();
            let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
            let started = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let (go, ready) = tokio::sync::oneshot::channel();
            let waking = Waking { started: started.clone(), go, until: tokio::time::Instant::now() + crate::wsl::WAKE };
            read_codex_output(line.as_bytes(), "s".into(), sender, Arc::new(Mutex::new(None)),
                false, 0, done, Default::default(), Some(waking)).await;
            assert_eq!(started.load(std::sync::atomic::Ordering::Acquire), begun, "{line}");
            // 始まらずに終わったら、依頼の文は渡らない。
            assert_eq!(ready.await.is_ok(), begun, "{line}");
            while let Some(event) = events.recv().await {
                assert!(!begun || !format!("{event:?}").contains("CODEX_WSL"), "{event:?}");
            }
        }
    }

    /// 「始まった」の印が付く前に依頼の文を渡すと、その間に止めたとき、動いているのに始まっていないと見なす。
    #[tokio::test]
    async fn the_request_waits_for_the_start_inside_wsl_but_not_forever() {
        for (begins, limit) in [(true, std::time::Duration::from_secs(60)), (false, std::time::Duration::from_millis(200))] {
            let (mut wsl, stdout) = tokio::io::duplex(256);
            let (done, _checked) = tokio::sync::oneshot::channel();
            let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
            let started = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let (go, mut ready) = tokio::sync::oneshot::channel();
            let waking = Waking { started: started.clone(), go, until: tokio::time::Instant::now() + limit };
            let reading = tokio::spawn(read_codex_output(stdout, "s".into(), sender, Arc::new(Mutex::new(None)),
                false, 0, done, Default::default(), Some(waking)));
            wsl.write_all("profile\n".as_bytes()).await.unwrap();
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            assert!(matches!(ready.try_recv(), Err(tokio::sync::oneshot::error::TryRecvError::Empty)));
            if begins {
                wsl.write_all(format!("{}\n", crate::wsl::START).as_bytes()).await.unwrap();
            }
            let given = tokio::time::timeout(std::time::Duration::from_secs(10), ready).await.unwrap().is_ok();
            assert_eq!((given, started.load(std::sync::atomic::Ordering::Acquire)), (begins, begins));
            if !begins {
                assert!(matches!(events.recv().await, Some(NormalizedEvent::TurnEnded)));
                assert!(matches!(events.recv().await, Some(NormalizedEvent::Error { message, .. }) if message == crate::wsl::silence()));
                assert!(events.recv().await.is_none());
            }
            drop(wsl);
            reading.await.unwrap();
        }
    }

    #[test]
    fn keys_in_the_environment_never_reach_codex() {
        let mut cmd = tokio::process::Command::new("codex");
        cmd.env("OPENAI_API_KEY", "a").env("CODEX_API_KEY", "b").env("KEPT", "c");
        use_own_login(&mut cmd);
        let given: Vec<_> = cmd.as_std().get_envs().filter(|(_, value)| value.is_some()).map(|(name, _)| name.to_owned()).collect();
        assert_eq!(given, ["KEPT"]);
    }

    #[tokio::test]
    async fn every_ending_is_reported_exactly_once() {
        for lines in [
            r#"{"type":"turn.completed"}"#,
            r#"{"type":"turn.failed","error":{"message":"failure"}}"#,
            r#"{"type":"error","message":"failure"}"#,
            r#"{"msg":{"type":"error","message":"failure"}}"#,
            "ERROR: You've hit your usage limit.",
            r#"{"type":"error","message":"Reconnecting... 1/5"}"#,
            // 何も言わずに終わる（落ちた・止められた）
            r#"{"type":"turn.started"}"#,
            "",
        ] {
            let (done, _checked) = tokio::sync::oneshot::channel();
            let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
            read_codex_output(lines.as_bytes(), "s".into(), sender, Arc::new(Mutex::new(None)),
                false, 0, done, Default::default(), None).await;
            let mut ends = 0;
            while let Some(event) = events.recv().await { ends += usize::from(event.ends_turn()); }
            assert_eq!(ends, 1, "{lines}");
        }
    }

    #[test]
    fn limits_are_read_only_for_codex_on_this_pc() {
        assert!(reads_limits(&AuthMode::Subscription, None));
        assert!(!reads_limits(&AuthMode::Subscription, Some("Ubuntu")));
        assert!(!reads_limits(&AuthMode::ApiKey, None));
    }

    #[tokio::test]
    async fn wsl_problems_reach_the_screen_as_sentences() {
        for (line, shown) in [
            (r#"{"type":"error","message":"CODEX_WSL_MISSING"}"#, "見つかりません"),
            (r#"{"type":"error","message":"CODEX_WSL_FOLDER"}"#, "開けませんでした"),
            ("エラー コード: Wsl/Service/WSL_E_DISTRO_NOT_FOUND", "WSL_E_DISTRO_NOT_FOUND"),
        ] {
            let (done, checked) = tokio::sync::oneshot::channel();
            let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
            read_codex_output(line.as_bytes(), "s".into(), sender, Arc::new(Mutex::new(None)), false, 0, done, Default::default(), None).await;
            assert!(checked.await.unwrap());
            assert!(matches!(events.try_recv(), Ok(NormalizedEvent::TurnEnded)));
            match events.try_recv() {
                Ok(NormalizedEvent::Error { message, .. }) => assert!(message.contains(shown) && !message.contains("CODEX_WSL"), "{message}"),
                other => panic!("{other:?}"),
            }
        }
    }

    /// 手で動かす：偽の Codex を WSL の中に置き、新規・続き・画像・停止・見つからないを通す（AI には何も送らない）
    #[cfg(windows)]
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "WSL の中の bash で動かす"]
    async fn a_fake_codex_in_wsl_runs_resumes_and_stops() {
        use std::time::{Duration, Instant};
        let distro = crate::wsl::user_distro().unwrap();
        let inside = |script: &str, input: Option<&[u8]>| {
            let mut c = crate::wsl::wsl();
            c.args(["-d", &distro, "-e", "bash", "-c", script]);
            // 起こした直後の1回は、後ろに「wsl: …」の知らせが付くことがある
            let text = crate::wsl::run(c, input).unwrap().text;
            text.split("\nwsl: ").next().unwrap().to_owned()
        };
        let home = inside("mktemp -d /tmp/unicrew-fake-XXXXXX", None).trim().to_owned();
        assert!(home.starts_with("/tmp/unicrew-fake-"), "{home}");
        inside(&format!("mkdir -p {home}/.local/bin; echo 'PATH=$HOME/.local/bin:$PATH; sleep 0.5; read -t 0 && echo > $HOME/early' > {home}/.profile; cat > {home}/.local/bin/codex; chmod +x {home}/.local/bin/codex"), Some(br#"#!/bin/bash
{ echo "PWD $PWD"; echo "KEY [$OPENAI_API_KEY]"; for a; do echo "ARG $a"; case $a in --image=*) [ -f "${a#--image=}" ] && echo IMAGE_OK;; esac; done; } > "$HOME/last"
cat > "$HOME/stdin"
echo '{"type":"thread.started","thread_id":"fake-thread"}'
if grep -q WAIT "$HOME/stdin"; then
  sleep 987 & echo $! > "$HOME/pids"
  nohup sleep 988 > /dev/null 2>&1 & echo $! >> "$HOME/pids"
  setsid bash -c 'echo $$ >> "$HOME/pids"; sleep 989 & echo $! >> "$HOME/pids"; echo ready >> "$HOME/pids"; wait' > /dev/null 2>&1 &
  wait
fi
echo '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}'
echo '{"type":"turn.completed"}'
"#));
        *crate::wsl::TEST_HOME.lock().unwrap() = Some(home.clone());
        let work = tempfile::Builder::new().prefix("仕事 $(x) ").tempdir().unwrap();
        let picture = work.path().join("絵 1.png");
        std::fs::write(&picture, b"\x89PNG\r\n\x1a\nxxxxxxxxxxxxxxxx").unwrap();
        let open = |workspace: String| {
            let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
            let opts = SpawnOpts {
                session_id: "s".into(), workspace: Some(workspace), system_prompt: "決まり".into(), model: String::new(), effort: None,
                auto_compact_window: None, service_tier: None, wsl_distro: Some(distro.clone()), claude_connection: Default::default(),
                apps: None, papers: None, claude_details: None, prompt_suggestions: false, tool_switches: Default::default(), auth_mode: AuthMode::Subscription, api_key: None,
                resume_cli_session_id: None, resume_on_this_pc: false, history_on_this_pc: false, permission_mode: PermissionMode::AcceptEdits,
            };
            (opts, tx, rx)
        };
        async fn ended(rx: &mut tokio::sync::mpsc::UnboundedReceiver<NormalizedEvent>) -> NormalizedEvent {
            loop {
                let event = tokio::time::timeout(Duration::from_secs(90), rx.recv()).await.unwrap().unwrap();
                if matches!(event, NormalizedEvent::Result { .. } | NormalizedEvent::Error { .. }) { return event; }
            }
        }
        let (opts, tx, mut rx) = open(work.path().to_string_lossy().into_owned());
        let mut chat = Arc::new(CodexProvider::new()).spawn_session(opts, tx).await.unwrap();
        let at = Instant::now();
        chat.send_user_message("一通目\n\"引用\" $(id) `id`").await.unwrap();
        assert!(matches!(ended(&mut rx).await, NormalizedEvent::Result { .. }));
        println!("FIRST {:?}", at.elapsed());
        let first = inside(&format!("cat {home}/last {home}/stdin"), None);
        println!("{first}");
        assert!(first.contains("PWD /mnt/") && first.contains("仕事 $(x) ") && first.contains("KEY []") && !first.contains("ARG -C"));
        assert_eq!(inside(&format!("ls {home}/early 2>/dev/null"), None).trim(), "", "動き出す前に依頼の文が渡っている");
        assert!(first.contains("決まり") && first.contains("一通目\n\"引用\" $(id) `id`"));

        let image = InputImage { path: picture.to_string_lossy().into_owned(), mime: None, snapshot: None };
        let at = Instant::now();
        chat.send_user_message_with_images("二通目", &[image]).await.unwrap();
        assert!(matches!(ended(&mut rx).await, NormalizedEvent::Result { .. }));
        println!("SECOND {:?}", at.elapsed());
        let second = inside(&format!("cat {home}/last"), None);
        println!("{second}");
        assert!(second.contains("ARG resume\nARG fake-thread") && second.contains("IMAGE_OK"));

        // 止めない別の会話。印が違うので、こちらは残る
        let (opts, tx, _other_rx) = open(work.path().to_string_lossy().into_owned());
        let mut other = Arc::new(CodexProvider::new()).spawn_session(opts, tx).await.unwrap();
        let waiting = async |chat: &mut Box<dyn SessionHandle>| {
            chat.send_user_message("WAIT").await.unwrap();
            for _ in 0..60 {
                let text = inside(&format!("cat {home}/pids 2>/dev/null"), None);
                if text.contains("ready") {
                    inside(&format!("rm {home}/pids"), None);
                    return text.lines().filter(|l| l.parse::<u32>().is_ok()).collect::<Vec<_>>().join(" ");
                }
            }
            panic!("偽の Codex が始まりません");
        };
        let others = waiting(&mut other).await;
        let pids = waiting(&mut chat).await;
        println!("PIDS {pids} / {others}");
        let alive = |pids: &str| inside(&format!("for p in {pids}; do kill -0 $p 2>/dev/null && echo $p; done"), None).trim().to_owned();
        assert_eq!(alive(&pids).lines().count(), 4);
        let at = Instant::now();
        let stopped = chat.stop().await;
        println!("STOP {stopped:?} {:?}", at.elapsed());
        let mut left = String::new();
        for _ in 0..40 {
            left = alive(&pids);
            if left.is_empty() { break; }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        println!("GONE {:?} {left:?}", at.elapsed());
        let kept = alive(&others).lines().count();
        let other_stopped = other.stop().await;
        // 試験が落ちるときも、自分が起こした番号だけは残さない
        inside(&format!("kill -9 {pids} {others} 2>/dev/null"), None);

        // Codex が無いときは、理由を文で返して終わる（この HOME に無くても PATH の本物が使われないよう、無いドライブで確かめる）
        let (opts, tx, mut rx) = open("Q:\\無い".into());
        let mut lost = Arc::new(CodexProvider::new()).spawn_session(opts, tx).await.unwrap();
        lost.send_user_message("x").await.unwrap();
        match ended(&mut rx).await {
            NormalizedEvent::Error { message, .. } => println!("LOST {message}"),
            other => panic!("{other:?}"),
        }
        *crate::wsl::TEST_HOME.lock().unwrap() = None;
        inside(&format!("rm -rf {home}"), None);
        stopped.unwrap();
        other_stopped.unwrap();
        assert!(left.is_empty(), "{left}");
        assert_eq!(kept, 4, "止めていない会話の処理まで終えた");
    }

    #[test]
    fn service_tier_goes_before_stdin_on_new_and_resumed_turns() {
        for sid in [None, Some("sid")] {
            let base = build_codex_turn_args(sid, PermissionMode::Plan, "gpt-6.3-astra", None, Some("C:/work"), &[]);
            assert_eq!(with_service_tier(base.clone(), None), base);
            let args = with_service_tier(base.clone(), Some("priority"));
            assert_eq!(args.len(), base.len() + 2);
            assert_eq!(args.last().map(String::as_str), Some("-"));
            assert!(has_pair(&args, "-c", "service_tier=\"priority\""));
        }
    }

    #[tokio::test]
    async fn retry_warning_cannot_stop_a_slow_success() {
        let (done, checked) = tokio::sync::oneshot::channel();
        let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
        let warning = NormalizedEvent::Error {
            session_id: "s".into(), message: "WARN failed to refresh, retrying".into(),
        };
        let mut task = tokio::spawn(forward_stderr(checked, sender, warning));
        assert!(tokio::time::timeout(std::time::Duration::from_millis(650), &mut task).await.is_err());
        done.send(true).unwrap();
        task.await.unwrap();
        assert!(events.try_recv().is_err());
    }

    fn has_pair(v: &[String], flag: &str, value: &str) -> bool {
        v.windows(2).any(|w| w[0] == flag && w[1] == value)
    }

    #[test]
    fn initial_and_resumed_turns_keep_model_effort_and_permissions() {
        for sid in [None, Some("resume-id")] {
            for mode in [PermissionMode::Plan, PermissionMode::AcceptEdits] {
                let args = build_codex_turn_args(sid, mode, "gpt-6.3-astra", Some("persistent"), Some("C:/work"), &[]);
                assert!(has_pair(&args, "-m", "gpt-6.3-astra"));
                assert!(has_pair(&args, "-c", "model_reasoning_effort=\"persistent\""));
                assert_eq!(args.iter().any(|v| v == "resume"), sid.is_some());
                assert_eq!(args.iter().any(|v| v == "-C"), sid.is_none());
                assert_eq!(args.last().unwrap(), "-");
                let default = build_codex_args(sid, mode, "gpt-6.3-astra", Some("C:/work"), &[]);
                assert!(!default.iter().any(|v| v.contains("model_reasoning_effort")));
                let mut stripped = args.clone();
                let i = stripped.iter().position(|v| v.starts_with("model_reasoning_effort=")).unwrap();
                stripped.drain(i-1..=i);
                assert_eq!(default, stripped);
            }
        }
    }

    #[test]
    fn plan_mode_never_uses_flags_that_codex_removed() {
        // 🚨 これが本体。2026-09-01 まで Plan モードは
        //    `--sandbox read-only --ask-for-approval never` を渡して起動即死していた。
        for sid in [None, Some("01a05ca9-f5bf-75a3-98c2-181a48ab50a0")] {
            let v = build_codex_args(sid, PermissionMode::Plan, "", Some("C:/ws"), &[]);
            assert!(
                !v.iter().any(|a| a == "--ask-for-approval"),
                "codex exec / resume のどちらにも --ask-for-approval は無い"
            );
            assert!(
                !v.iter().any(|a| a == "--sandbox" || a == "-s"),
                "codex exec resume に --sandbox は無い"
            );
            // 代わりに -c の設定上書きで読み取り専用を表現する
            assert!(has_pair(&v, "-c", "sandbox_mode=\"read-only\""));
            assert!(has_pair(&v, "-c", "approval_policy=\"never\""));
        }
    }

    #[test]
    fn native_workspace_is_not_the_app_directory() {
        let temp = tempfile::tempdir().unwrap();
        let mut cmd = tokio::process::Command::new("codex");
        set_native_workspace(&mut cmd, None).unwrap();
        assert!(cmd.as_std().get_current_dir().is_none());
        assert!(set_native_workspace(&mut cmd, Some("./work")).is_err());
        set_native_workspace(&mut cmd, temp.path().to_str()).unwrap();
        assert_eq!(cmd.as_std().get_current_dir(), Some(temp.path()));
    }

    #[test]
    fn editing_stays_in_workspace_on_start_and_resume() {
        for sid in [None, Some("remember")] {
            let v = build_codex_args(sid, PermissionMode::AcceptEdits, "", Some("C:/work"), &[]);
            assert!(!v.iter().any(|a| a.contains("bypass") || a.contains("danger-full-access")));
            assert!(has_pair(&v, "-c", "sandbox_mode=\"workspace-write\""));
            assert!(has_pair(&v, "-c", "sandbox_workspace_write.writable_roots=[]"));
            assert!(has_pair(&v, "-c", "approval_policy=\"never\""));
            assert_eq!(v.iter().filter(|a| a.starts_with("sandbox_mode=")).count(), 1);
        }
    }

    #[test]
    fn cd_flag_is_only_for_new_sessions() {
        // 🚨 `-C` を resume に渡すと exit code 2 で即死する（過去の実害）
        let fresh = build_codex_args(None, PermissionMode::AcceptEdits, "", Some("C:/ws"), &[]);
        assert!(has_pair(&fresh, "-C", "C:/ws"));

        let resumed =
            build_codex_args(Some("sid-1"), PermissionMode::AcceptEdits, "", Some("C:/ws"), &[]);
        assert!(!resumed.iter().any(|a| a == "-C"));
        assert_eq!(&resumed[0..3], &["exec", "resume", "sid-1"]);
    }

    #[test]
    fn images_are_passed_as_one_argument_each() {
        // 🚨 `--image` は可変長引数。分けて渡すと直後の `-`（stdin指定）まで飲み込む。
        let imgs = vec!["C:/a/one.png".to_string(), "C:/a/two.png".to_string()];
        let v = build_codex_args(None, PermissionMode::AcceptEdits, "", None, &imgs);
        assert!(v.iter().any(|a| a == "--image=C:/a/one.png"));
        assert!(v.iter().any(|a| a == "--image=C:/a/two.png"));
        assert!(
            !v.iter().any(|a| a == "--image" || a == "-i"),
            "= 連結にせず単独の --image を出してはいけない"
        );
    }

    #[test]
    fn images_work_on_resume_too() {
        // codex exec resume にも -i, --image がある（0.150.1 実測）
        let imgs = vec!["C:/a/one.png".to_string()];
        let v = build_codex_args(Some("sid-1"), PermissionMode::AcceptEdits, "", None, &imgs);
        assert!(v.iter().any(|a| a == "--image=C:/a/one.png"));
    }

    #[test]
    fn stdin_marker_is_always_last() {
        // `-` が最後でないと、codex が stdin を読まずにプロンプトを取り違える
        for imgs in [vec![], vec!["C:/a/one.png".to_string()]] {
            for sid in [None, Some("sid-1")] {
                let v = build_codex_args(sid, PermissionMode::Plan, "gpt-5", Some("C:/ws"), &imgs);
                assert_eq!(v.last().map(String::as_str), Some("-"));
            }
        }
    }

    #[test]
    fn claude_model_names_are_never_forwarded_to_codex() {
        // claude-* を渡すと OpenAI が 400 を返して subprocess が即死する（過去の実害）
        let v = build_codex_args(None, PermissionMode::AcceptEdits, "claude-sonnet-4-6", None, &[]);
        assert!(!v.iter().any(|a| a == "-m"));

        let v = build_codex_args(None, PermissionMode::AcceptEdits, "gpt-5", None, &[]);
        assert!(has_pair(&v, "-m", "gpt-5"));

        let v = build_codex_args(None, PermissionMode::AcceptEdits, "", None, &[]);
        assert!(!v.iter().any(|a| a == "-m"));
    }
}
