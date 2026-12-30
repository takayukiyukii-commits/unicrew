//! OpenCode（sst 製、MIT）プロバイダ。
//!
//! UNICREW から `opencode acp` subprocess を起動し、業界標準 ACP プロトコル
//! （JSON-RPC over stdio）で型付き通信する。Goose とロジックは同形、起動 CLI のみ差異。
//!
//! ## 経緯
//!
//! OpenCode は v0.x 以降 ACP（Agent Client Protocol）を一級サポートしており、
//! `opencode acp` で stdio JSON-RPC のサブプロセス起動が公式 docs に明記されている
//! （`https://opencode.ai/docs/acp/`、2026-05-11 確認）。
//! Sprint 0 で導入した `acp_transport` 共通レイヤーをそのまま流用できるため、
//! Goose と同形の薄いラッパで対応する。
//!
//! ## アーキテクチャ
//!
//! Goose と完全に同じ（`providers/goose.rs` のドキュメント参照）。
//! 違いは `Command::new("opencode")` を `acp` サブコマンドで起動する点のみ。
//!
//! ## 参考
//!
//! - OpenCode ACP docs: <https://opencode.ai/docs/acp/>
//! - protocol spec: <https://agentclientprotocol.com>

mod review;

use crate::providers::types::{NormalizedEvent, ProviderError, SpawnOpts};
use crate::providers::acp_transport::Model;
use crate::providers::opencode_local::{away_providers, choose, here_with, on_this_pc, setup_untouched, Away, LocalChoice};
use crate::providers::{acp_transport, CliProvider, Running, SessionHandle};
use serde_json::Value;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::sync::{mpsc, Mutex};

/// ネットの無料の AI で動くことを伝える印（lib/agent-marks.ts と同じ文字）。
const ONLINE_NOTICE: &str = "OPENCODE_ONLINE";
/// 設定に書かれた別の PC の AI へ送ることを伝える印（lib/agent-marks.ts と同じ文字）。確認の文には、その PC のホスト名を添える。
const REMOTE_NOTICE: &str = "OPENCODE_REMOTE";
/// 設定を読めない・この PC の Ollama を使わない設定で、送り先を確かめられないことを伝える印（lib/agent-marks.ts と同じ文字）。
const UNSURE_NOTICE: &str = "OPENCODE_UNSURE";

/// 外の AI へ送ることを許した印の置き場。この PC の AI で動いたら消し、次に外へ出るときはまた聞く。
fn leave_mark() -> Option<std::path::PathBuf> {
    Some(crate::egress::log_dir()?.parent()?.join("opencode-online"))
}

/// 印ごとの世代。この PC の AI で動くたびに進む。進む前に聞いた確認の許しは、あとから残さない
/// （外へ送る依頼の返事を待つ間に PC の AI を使ったら、次に外へ出るときはまた聞く）。
static LEAVE_ERAS: std::sync::Mutex<Vec<(std::path::PathBuf, u64)>> = std::sync::Mutex::new(Vec::new());

/// 印の世代を読む。step があれば、その分だけ進めてから読む。f は、世代を握ったまま行う印の読み書き。
fn leave_era<T>(mark: &std::path::Path, step: u64, f: impl FnOnce(u64) -> T) -> T {
    let mut eras = LEAVE_ERAS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let at = eras.iter().position(|(path, _)| path == mark).unwrap_or_else(|| {
        eras.push((mark.to_path_buf(), 0));
        eras.len() - 1
    });
    eras[at].1 += step;
    f(eras[at].1)
}

fn leaving(mark: Option<std::path::PathBuf>) -> acp_transport::Leaving {
    let (seen, kept, cleared) = (mark.clone(), mark.clone(), mark.clone());
    acp_transport::Leaving {
        agreed: Box::new(move || mark.as_ref().is_some_and(|mark| mark.is_file())),
        era: Box::new(move || seen.as_ref().map_or(0, |mark| leave_era(mark, 0, |era| era))),
        agree: Box::new(move |asked| {
            // 残せなければ、次の依頼でまた聞くだけ。聞いたあとに PC の AI で動いていたら残さない。
            if let Some(mark) = &kept {
                leave_era(mark, 0, |era| if era == asked {
                    let _ = mark.parent().map(std::fs::create_dir_all);
                    let _ = std::fs::write(mark, "");
                });
            }
        }),
        forget: Box::new(move || if let Some(mark) = &cleared {
            leave_era(mark, 1, |_| { let _ = std::fs::remove_file(mark); });
        }),
    }
}

/// 会話に答えさせるモデルと、会話を PC の外へ送るときのお知らせ。続きから始めるときも同じ。
/// away は、名前はこの PC の中でも、設定で接続先が外・使わない設定・読めない設定の提供元（away_providers）。
/// お知らせの印は送り先の種類で分ける（ネットの無料の AI／設定に書かれた別の PC／確かめられない・第8回 監査 R8-1）。
fn plan(choice: LocalChoice, away: &Away) -> (Model, Option<&'static str>) {
    match choice {
        LocalChoice::Local { model, .. } if !away.providers.contains(&"ollama") => (Model::Local(format!("ollama/{model}")), None),
        // 利用者の設定が Ollama を使わないなら、UNICREW が渡した Ollama では動かない。送り先を確かめられないので、外へ出る前に聞く。
        LocalChoice::Local { .. } => (Model::Any, Some(UNSURE_NOTICE)),
        // 設定に書いたモデルが一覧に無いと、OpenCode は黙って外の AI に替える。中の物を選んだ人の話は、替わったら送らない。
        LocalChoice::UserChosen { model: Some(model) } if here_with(&model, &away.providers) => (Model::Local(model), None),
        // 名前は中の物でも、設定の接続先が別の PC なら外へ送る。送る前に聞く。
        LocalChoice::UserChosen { model: Some(model) } if on_this_pc(&model) => {
            let remote = remote_host(away, &model).is_some();
            (Model::Chosen(Some(model)), Some(if remote { REMOTE_NOTICE } else { UNSURE_NOTICE }))
        }
        // 選んだ物が読み取れない設定は、送り先も確かめられない。外とみなして聞く。
        LocalChoice::UserChosen { model: None } => (Model::Chosen(None), Some(UNSURE_NOTICE)),
        LocalChoice::UserChosen { model } => (Model::Chosen(model), None),
        LocalChoice::NoOllama => (Model::Any, Some(ONLINE_NOTICE)),
    }
}

/// モデルの提供元の接続先が別の PC と分かっているなら、そのホスト名（読めなければ空の文字）。そうでなければ None。
fn remote_host(away: &Away, model: &str) -> Option<String> {
    let provider = model.split_once('/')?.0;
    away.remote.iter().find(|(p, _)| *p == provider).map(|(_, host)| host.clone().unwrap_or_default())
}

// アプリ内のモデル指定で、ローカル専用の会話や設定済みの送信先を変更させない。
// 断る理由が「PC の中の前の話がある」ことだけなら、その印（OPENCODE_STAYS_HERE）で知らせる。指定の ID を直しても続けられないため（第21回 監査 LOW）。
fn select_for_chat(base: Model, selection: &str, local_history: bool) -> Result<Model, ProviderError> {
    let Model::Explicit(id) = Model::requested(selection) else { return Ok(base) };
    let any = matches!(base, Model::Any) && acp_transport::models::same_provider(Some(&id), &id);
    let chosen = matches!(&base, Model::Chosen(Some(current)) if current.split_once('/').is_some_and(|(provider, _)| {
        id.split_once('/').is_some_and(|(next, _)| provider == next)
    }));
    if let Model::Local(current) = &base {
        if on_this_pc(&id) && current.split_once('/').map(|s| s.0) == id.split_once('/').map(|s| s.0) {
            return Ok(Model::Explicit(id));
        }
    }
    match (any, chosen, local_history) {
        (true, _, false) => Ok(Model::SameProvider(id)),
        (_, true, false) => Ok(Model::Explicit(id)),
        (true, _, true) | (_, true, true) => Err(ProviderError::Session("OPENCODE_STAYS_HERE".into())),
        _ => Err(ProviderError::Session("ACP_SELECTION_UNAVAILABLE".into())),
    }
}

#[test]
fn chat_model_cannot_change_destination() {
    let local = || Model::Local("ollama/a".into());
    let remote = || Model::Chosen(Some("example/a".into()));
    assert!(select_for_chat(local(), "uc-acp:ollama/b", true).is_ok());
    assert!(select_for_chat(local(), "uc-acp:example/b", false).is_err());
    let stays = |r: Result<Model, ProviderError>| matches!(r, Err(ProviderError::Session(m)) if m == "OPENCODE_STAYS_HERE");
    assert!(stays(select_for_chat(remote(), "uc-acp:example/b", true)));
    assert!(select_for_chat(remote(), "uc-acp:else/b", false).is_err());
    assert!(select_for_chat(remote(), "uc-acp:example/b", false).is_ok());
    assert!(matches!(select_for_chat(Model::Any, "uc-acp:example/b", false), Ok(Model::SameProvider(_))));
    assert!(stays(select_for_chat(Model::Any, "uc-acp:example/b", true)));
    assert!(!stays(select_for_chat(remote(), "uc-acp:else/b", true)) && select_for_chat(remote(), "uc-acp:else/b", true).is_err());
    assert!(select_for_chat(Model::Chosen(None), "uc-acp:example/b", false).is_err());
    assert!(select_for_chat(Model::Any, "uc-acp:example", false).is_err());
}

/// 送り先が PC の中だと確かめてあるか。確かめられるのは、UNICREW が書いた PC の中の設定のまま動く時（untouched）だけ（名前だけでは接続先が分からない・第21回 監査 HIGH）。
/// その設定で答えさせるモデル（Local）か、同じ提供元（ollama）の中から会話で選んだ物（Explicit。select_for_chat が中の物だけ通す）の時。
fn trusted_setup(choice: &LocalChoice, untouched: impl FnOnce() -> bool) -> bool {
    matches!(choice, LocalChoice::Local { .. }) && untouched()
}

fn sure_here(untouched: bool, model: &Model) -> bool {
    untouched && matches!(model, Model::Local(_) | Model::Explicit(_))
}

#[test]
fn only_the_setup_unicrew_wrote_is_sure_to_stay_here() {
    assert!(sure_here(true, &Model::Local("ollama/a".into())));
    assert!(sure_here(true, &Model::Explicit("ollama/b".into())));
    // 設定で選んだ中の名前のモデル（plan が Local にする）でも、UNICREW が書いた設定でなければ確かめられない
    assert!(!sure_here(false, &Model::Local("ollama/a".into())));
    assert!(!sure_here(true, &Model::Any) && !sure_here(true, &Model::Chosen(Some("ollama/a".into()))));
    // UNICREW が書いた設定（Local）で、ほかの設定が送り先を変えない時だけ。利用者が設定で選んだ中の名前のモデル・外の AI は、確かめられない
    let local = || LocalChoice::Local { config: String::new(), model: "a".into() };
    assert!(trusted_setup(&local(), || true) && !trusted_setup(&local(), || false));
    assert!(!trusted_setup(&LocalChoice::UserChosen { model: Some("ollama/a".into()) }, || true));
    assert!(!trusted_setup(&LocalChoice::NoOllama, || true));
    // plan：利用者が設定で選んだ中の名前のモデルは Local になる。だから untouched を別に見る
    assert!(matches!(plan(LocalChoice::UserChosen { model: Some("ollama/a".into()) }, &Away::default()).0, Model::Local(_)));
}

/// `opencode export` の記録で、最後に答えたモデルが外の物か。
/// ACP の返事では分からない（会話のモデルが今の一覧に無いと、OpenCode は既定のモデルの名前を返す）。
fn answered_outside(record: &Value) -> bool {
    let Some(last) = record["messages"].as_array().and_then(|all| all.last()) else { return false };
    // 最後が利用者の発言（返事の前に止めた）なら、ここには無いので false になる
    match (last["info"]["providerID"].as_str(), last["info"]["modelID"].as_str()) {
        (Some(provider), Some(model)) => !on_this_pc(&format!("{provider}/{model}")),
        _ => false,
    }
}

/// OpenCode の会話の番号か。それ以外の文字は、起動の引数に渡さない。
fn usable_id(id: &str) -> bool {
    id.starts_with("ses_") && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// OpenCode がこの PC に残している会話の記録。本文は伏せて受け取る。AI には何も送らない。
async fn saved_record(id: &str, workspace: Option<&str>) -> Option<Value> {
    if !usable_id(id) {
        return None;
    }
    let mut cmd = crate::build_silent_command("opencode");
    cmd.args(["export", "--sanitize", id]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    if let Some(dir) = workspace {
        cmd.current_dir(dir);
    }
    let mut running = Running::launch(&mut cmd).ok()?;
    let mut out = running.child.stdout.take()?;
    let mut text = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(30), out.read_to_end(&mut text)).await;
    let _ = running.stop().await;
    serde_json::from_slice(&text).ok()
}

/// 前の会話を、外の AI で続けてよいか。最後に外の AI が答えていれば、それまでの話はもう外に渡っている。確かめられなければ渡さない。
async fn may_leave(id: String, workspace: Option<String>) -> bool {
    saved_record(&id, workspace.as_deref()).await.is_some_and(|record| answered_outside(&record))
}

pub struct OpenCodeProvider;

/// 候補を調べるときも、送信と同じ設定を使う。ローカル専用の設定を外さない。
pub(super) async fn catalog_for(cmd: &mut tokio::process::Command, workspace: &str) -> Model {
    let choice = choose(Some(std::path::Path::new(workspace))).await;
    let written = match &choice {
        LocalChoice::Local { config, .. } => Some(config.as_str()),
        _ => None,
    };
    if let Some(config) = written {
        cmd.env("OPENCODE_CONFIG_CONTENT", config);
    }
    let away = away_providers(Some(std::path::Path::new(workspace)), written);
    plan(choice, &away).0
}

pub(super) fn permitted(base: &Model, current: Option<&str>, id: &str) -> bool {
    let kind = match base {
        Model::Local(id) => Model::Local(id.clone()),
        Model::Chosen(id) => Model::Chosen(id.clone()),
        Model::Any => return acp_transport::models::same_provider(current, id),
        _ => return false,
    };
    select_for_chat(kind, &format!("uc-acp:{id}"), false).is_ok()
}

impl OpenCodeProvider {
    pub fn new() -> Self {
        Self
    }
}

#[async_trait::async_trait]
impl CliProvider for OpenCodeProvider {
    fn id(&self) -> &'static str {
        "opencode"
    }

    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: mpsc::UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        // 作業フォルダを絶対の形で1回だけ決め、起動・設定の検査・ACP の cwd に同じ値を使う（第23回 監査 MEDIUM：相対の指定で、確かめる場所と動く場所がずれた。.. は畳まない＝第24回）。
        // 決められない時は元のまま（設定の検査は、今のフォルダが分からないので確かめられないとして止める）
        let mut opts = opts;
        opts.workspace = fixed_workspace(opts.workspace);
        // `opencode acp` を subprocess として起動。
        let mut cmd = acp_transport::launch::conversation("opencode", opts.workspace.as_deref())?;
        // このPCの Ollama につなぐ（利用者が OpenCode でモデルを選んでいればそのまま・2026-12-06）
        let choice = choose(opts.workspace.as_deref().map(std::path::Path::new)).await;
        let untouched = trusted_setup(&choice, || setup_untouched(opts.workspace.as_deref().map(std::path::Path::new)));
        let local = match &choice {
            LocalChoice::Local { config, .. } => Some(config.as_str()),
            _ => None,
        };
        let ask = opts.permission_mode.checks();
        let read_only = opts.permission_mode == super::types::PermissionMode::Plan;
        let mut check: Option<acp_transport::ApprovalCheck> = None;
        if ask {
            let policy = review::Review::install(&mut cmd, local, read_only)?;
            check = Some(Box::new(move || policy.applied()));
        } else if let Some(config) = local {
            cmd.env("OPENCODE_CONFIG_CONTENT", config);
        }
        // 起動と同じ作業フォルダ・同じ設定（UNICREW が渡す中身を含む）で、接続先が外の提供元を決める
        let away = away_providers(opts.workspace.as_deref().map(std::path::Path::new), local);
        let (model, notice) = plan(choice, &away);
        // 設定に書かれた別の PC へ送るときは、確認の文にその PC のホスト名を出す
        let host = match (&model, notice) {
            (Model::Chosen(Some(chosen)), Some(REMOTE_NOTICE)) => remote_host(&away, chosen),
            _ => None,
        };
        // アプリが文で渡す前の話が PC の中の AI とのものなら、アプリ内のモデル指定でも、PC の外の物には替えさせない
        let model = select_for_chat(model, &opts.model, opts.resume_on_this_pc || opts.history_on_this_pc)?;
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // 読む所が無い。つないだままにすると、たまったところで AI が止まる。
            .stderr(Stdio::null());

        let mut running = Running::launch(&mut cmd)
            .map_err(|e| ProviderError::SpawnFailed(format!("opencode acp spawn failed: {e}")))?;

        let stdin = running
            .child
            .stdin
            .take()
            .ok_or_else(|| ProviderError::Session("stdin take failed".to_string()))?;
        let stdout = running
            .child
            .stdout
            .take()
            .ok_or_else(|| ProviderError::Session("stdout take failed".to_string()))?;

        let _ = event_sender.send(NormalizedEvent::Ready {
            session_id: opts.session_id.clone(),
        });

        let (prompt_tx, prompt_rx) = mpsc::unbounded_channel::<String>();

        let session_id_for_loop = opts.session_id.clone();
        let mut open = opening(&opts, model, notice, ask, read_only, check);
        open.away = away.providers;
        open.notice_host = host;
        open.verified_here = sure_here(untouched, &open.model);
        let workspace = opts.workspace;
        if let Some(id) = open.resume.clone().filter(|_| opts.resume_on_this_pc) {
            open.may_leave = Some(Box::pin(may_leave(id, workspace.clone())));
        }
        let event_sender_for_loop = event_sender;

        let broker = acp_transport::PermissionBroker::new();
        let broker_for_perm = broker.clone();

        let running = Arc::new(Mutex::new(Some(running)));
        let ended = running.clone();

        tokio::spawn(async move {
            let result = acp_transport::run_session(
                "opencode",
                workspace,
                session_id_for_loop.clone(),
                event_sender_for_loop.clone(),
                broker_for_perm,
                open,
                prompt_rx,
                stdin,
                stdout,
            )
            .await;

            if let Err(e) = result {
                let _ = event_sender_for_loop.send(NormalizedEvent::Error {
                    session_id: session_id_for_loop.clone(),
                    message: acp_transport::connection_error("opencode", &e),
                });
            }

            let _ = super::stop_running(&ended).await;
        });

        Ok(Box::new(OpenCodeSessionHandle {
            prompt_tx,
            running,
            broker,
        }))
    }
}

pub struct OpenCodeSessionHandle {
    prompt_tx: mpsc::UnboundedSender<String>,
    running: Arc<Mutex<Option<Running>>>,
    broker: acp_transport::PermissionBroker,
}

#[async_trait::async_trait]
impl SessionHandle for OpenCodeSessionHandle {
    async fn send_user_message(&mut self, text: &str) -> Result<(), ProviderError> {
        self.prompt_tx
            .send(text.to_string())
            .map_err(|_| ProviderError::Session("ACP loop not running".to_string()))?;
        Ok(())
    }

    async fn send_permission_response(
        &mut self,
        request_id: &str,
        decision: &str,
    ) -> Result<(), ProviderError> {
        // 「PC の外へ送ってよいか」の答えが届かなかったら、届いたことにしない（聞いた AI がもう終わっている）。
        // 道具の許可は、これまでどおり。遅れた答えで会話を止めない。
        let delivered = self.broker.deliver(request_id, decision).await;
        if !delivered && request_id.starts_with(acp_transport::PermissionBroker::LEAVE_ASK) {
            return Err(ProviderError::Session(crate::ui_lang::tr(
                "答えを AI に届けられませんでした。この依頼は送っていません。もう一度送ってください。",
                "Your answer could not be delivered to the AI. This request was not sent. Please send it again.",
            )));
        }
        Ok(())
    }

    async fn stop(&mut self) -> Result<(), ProviderError> {
        super::stop_running(&self.running).await
    }
}

/// 会話の始め方。前の話の扱い（続きの番号・アプリが文で渡す前の話が PC の中の物か）は、起動の頼み（opts）からここで写す。
fn opening(
    opts: &SpawnOpts, model: Model, notice: Option<&'static str>, ask: bool, read_only: bool, check: Option<acp_transport::ApprovalCheck>,
) -> acp_transport::SessionOpen {
    acp_transport::SessionOpen {
        resume: opts.resume_cli_session_id.clone(),
        model,
        notice,
        // アプリが文で渡す前の話が PC の中の AI とのものなら、答えるのが PC の中の AI だと確かめてから依頼を受け取る
        stays_here: opts.history_on_this_pc,
        leaving: Some(leaving(leave_mark())),
        ask,
        read_only,
        approval_check: check,
        ..Default::default()
    }
}

/// 作業フォルダの指定を、アプリの今のフォルダにつないだ絶対の形にする（.. は畳まない。空・決められない時は元のまま）。起動・設定の検査・ACP の cwd に同じ値を使うため（第23回・第24回 監査 MEDIUM）
fn fixed_workspace(workspace: Option<String>) -> Option<String> {
    let fixed = workspace
        .as_deref()
        .filter(|dir| !dir.is_empty())
        .and_then(|dir| crate::providers::opencode_local::effective(Some(std::path::Path::new(dir))))
        .and_then(|p| p.to_str().map(str::to_owned));
    fixed.or(workspace)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn glimmer_can_be_selected_when_local_qwen_is_the_default() {
        let local = Model::Local("ollama/qwen2.5-coder:7b".into());
        let id = "ollama/muse-glimmer-1.5";
        assert!(permitted(&local, None, id));
        assert_eq!(select_for_chat(local, "uc-acp:ollama/muse-glimmer-1.5", true).unwrap(), Model::Explicit(id.into()));
    }

    #[test]
    fn a_relative_folder_is_fixed_once_before_launch() {
        // 相対の指定は、アプリの今のフォルダにつないでから、起動・設定の検査・ACP に渡す（第23回 監査 MEDIUM）。.. は畳まず OS に任せる（第24回 監査 MEDIUM）
        let here = std::env::current_dir().unwrap();
        assert_eq!(fixed_workspace(Some("paper".into())).map(std::path::PathBuf::from), Some(here.join("paper")));
        assert_eq!(fixed_workspace(Some("./a/../paper".into())).map(std::path::PathBuf::from), Some(here.join("./a/../paper")));
        let abs = here.join("w").to_str().unwrap().to_owned();
        assert_eq!(fixed_workspace(Some(abs.clone())), Some(abs));
        assert_eq!(fixed_workspace(None), None);
        assert_eq!(fixed_workspace(Some(String::new())), Some(String::new()));
    }

    #[test]
    fn talk_kept_on_this_pc_is_marked_on_the_conversation() {
        // 印が抜けると、PC の中の AI と交わした話を、外の AI につながった OpenCode に文で渡してしまう（止めるのは acp_transport の stays_here）
        let opts = |history: bool| SpawnOpts {
            session_id: "s".into(), workspace: None, system_prompt: String::new(), model: String::new(), effort: None, service_tier: None,
            auto_compact_window: None, wsl_distro: None, claude_connection: Default::default(), apps: None, papers: None, prompt_suggestions: false,
            tool_switches: Default::default(), claude_details: None, auth_mode: crate::providers::types::AuthMode::Subscription, api_key: None,
            resume_cli_session_id: Some("ses_1".into()), resume_on_this_pc: false, history_on_this_pc: history,
            permission_mode: crate::providers::types::PermissionMode::Plan,
        };
        let open = opening(&opts(true), Model::Any, None, true, true, None);
        assert!(open.stays_here && open.ask && open.read_only);
        assert_eq!(open.resume.as_deref(), Some("ses_1"));
        assert!(!opening(&opts(false), Model::Any, None, false, false, None).stays_here);
    }

    #[test]
    fn 外へ出る許しは_ほかの会話がこの_pc_の_ai_で動くまで続く() {
        let dir = tempfile::tempdir().unwrap();
        let mark = dir.path().join("new").join("opencode-online");
        let (asked, other) = (leaving(Some(mark.clone())), leaving(Some(mark)));
        assert!(!(asked.agreed)());
        (asked.agree)((asked.era)());
        assert!((asked.agreed)() && (other.agreed)());
        // 返事を待つ間に、ほかの会話がこの PC の AI で動いた。その前に聞いた確認の許しは、あとから残さない。
        let before = (asked.era)();
        (other.forget)();
        assert!(!(asked.agreed)(), "開いたままの会話でも、また聞く");
        (asked.agree)(before);
        assert!(!(asked.agreed)(), "古い確認の許しを残さない");
        (asked.agree)((asked.era)());
        assert!((other.agreed)());
        let nowhere = leaving(None);
        (nowhere.agree)((nowhere.era)());
        assert!(!(nowhere.agreed)());
    }

    #[test]
    fn 起動のたびにモデルを決め_外へ送るときは必ず知らせる() {
        let local = LocalChoice::Local { config: String::new(), model: "qwen3:8b".into() };
        assert_eq!(plan(local, &Away::default()), (Model::Local("ollama/qwen3:8b".into()), None));
        let chosen = LocalChoice::UserChosen { model: Some("openai/gpt-5.5".into()) };
        assert_eq!(plan(chosen, &Away::default()), (Model::Chosen(Some("openai/gpt-5.5".into())), None));
        // 設定で選んだ物でも、この PC の中のモデルなら、中の物として扱う（印が付き、外の AI に替わったら止まる）。
        let here = LocalChoice::UserChosen { model: Some("ollama/qwen3:8b".into()) };
        assert_eq!(plan(here, &Away::default()), (Model::Local("ollama/qwen3:8b".into()), None));
        let cloud = Some("ollama/qwen3-coder:480b-cloud".to_owned());
        assert_eq!(plan(LocalChoice::UserChosen { model: cloud.clone() }, &Away::default()), (Model::Chosen(cloud), None));
        // 選んだ物が読み取れない設定は、送り先も確かめられない（第7回 監査 R7-1）
        assert_eq!(plan(LocalChoice::UserChosen { model: None }, &Away::default()), (Model::Chosen(None), Some(UNSURE_NOTICE)));
        let (model, notice) = plan(LocalChoice::NoOllama, &Away::default());
        assert_eq!(model, Model::Any);
        assert_eq!(notice, Some(ONLINE_NOTICE));
    }

    #[test]
    fn 別の_pc_の_ollama_を設定に書いていれば_中の名前でも外へ出る前に聞く() {
        // 第7回 監査 R7-1：名前は ollama/ でも、設定の接続先が別の PC なら外。確認なしで送らない
        let glimmer = || LocalChoice::UserChosen { model: Some("ollama/muse-glimmer-1.5".into()) };
        let chosen = || Model::Chosen(Some("ollama/muse-glimmer-1.5".into()));
        let remote = Away { providers: vec!["ollama"], remote: vec![("ollama", Some("192.168.1.50".into()))] };
        assert_eq!(plan(glimmer(), &remote), (chosen(), Some(REMOTE_NOTICE)));
        assert_eq!(remote_host(&remote, "ollama/muse-glimmer-1.5").as_deref(), Some("192.168.1.50"));
        let lmstudio = Away { providers: vec!["lmstudio"], remote: vec![("lmstudio", None)] };
        assert_eq!(plan(glimmer(), &lmstudio), (Model::Local("ollama/muse-glimmer-1.5".into()), None));
        // 第8回 監査 R8-1：使わない設定・読めない設定は、別の PC とは言わない（確かめられない側の印）
        let off = Away { providers: vec!["ollama"], remote: vec![] };
        assert_eq!(plan(glimmer(), &off), (chosen(), Some(UNSURE_NOTICE)));
        assert_eq!(remote_host(&off, "ollama/muse-glimmer-1.5"), None);
        // UNICREW が手元の Ollama を渡しても、利用者の設定が Ollama を使わないなら、外へ出る前に聞く（R7-5）
        let local = LocalChoice::Local { config: String::new(), model: "qwen2.5-coder:7b".into() };
        assert_eq!(plan(local, &off), (Model::Any, Some(UNSURE_NOTICE)));
    }

    /// OpenCode 1.19.6 の `export --sanitize` の形。
    fn record(models: &[(&str, &str)]) -> Value {
        json!({ "info": {}, "messages": models.iter().flat_map(|(provider, model)| [
            json!({ "info": { "role": "user", "model": { "providerID": provider, "modelID": model } }, "parts": [] }),
            json!({ "info": { "role": "assistant", "providerID": provider, "modelID": model }, "parts": [] }),
        ]).collect::<Vec<_>>() })
    }

    #[test]
    fn 外の_ai_が最後に答えた会話だけ_外で続けてよい() {
        const HERE: (&str, &str) = ("ollama", "qwen3:8b");
        const AWAY: (&str, &str) = ("opencode", "big-pickle");
        let mut waiting = record(&[AWAY, HERE]);
        waiting["messages"].as_array_mut().unwrap().pop(); // 中のモデルに頼んで、返事が来る前に止めた
        for (record, outside) in [
            (record(&[AWAY]), true),
            (record(&[HERE, AWAY]), true),
            (record(&[("ollama", "glm-5:cloud")]), true),
            (record(&[HERE]), false),
            (record(&[AWAY, HERE]), false),
            (waiting, false),
            (record(&[]), false),
            (json!({ "messages": [{ "info": { "role": "assistant" } }] }), false),
        ] {
            assert_eq!(answered_outside(&record), outside, "{record}");
        }
    }

    #[tokio::test]
    async fn 外へ送る確認の答えが届かなければ_届いたことにしない() {
        let (prompt_tx, _prompts) = mpsc::unbounded_channel();
        let broker = acp_transport::PermissionBroker::new();
        let mut handle = OpenCodeSessionHandle { prompt_tx, running: Arc::new(Mutex::new(None)), broker: broker.clone() };
        let leave = |n: u32| format!("{}-perm-{n}", acp_transport::PermissionBroker::LEAVE_ASK);
        // 聞いた側が待っていれば届く。
        let waiting = broker.register(leave(0)).await;
        assert!(handle.send_permission_response(&leave(0), "allow_once").await.is_ok());
        assert_eq!(waiting.await.unwrap(), "allow_once");
        // 聞いた AI がもう終わっている（待つ側がいない）・そんな確認は無い。どちらも失敗で返す。
        drop(broker.register(leave(1)).await);
        assert!(handle.send_permission_response(&leave(1), "allow_once").await.is_err());
        assert!(handle.send_permission_response(&leave(2), "allow").await.is_err());
        // 道具の許可は、これまでどおり。遅れた答えで会話を止めない。
        assert!(handle.send_permission_response("opencode-perm-3", "allow_once").await.is_ok());
    }

    #[tokio::test]
    async fn 会話の番号でない文字は_引数に渡さず_外で続けない() {
        assert!(usable_id("ses_d85fc6004ffevyBjGzv5PEf1hU"));
        for id in ["", "--help", "ses_1 & calc", "ses_../x"] {
            assert!(!usable_id(id), "{id}");
            assert!(!may_leave(id.into(), None).await);
        }
    }
}
