//! 1接続につき1セッションを作り、返信の完了を1回だけ通知する。
//! 依存先の send_prompt は応答から停止理由だけを取り出すため、同じ正式な要求を型付きで待つ。

use super::{
    build_permission_request_event, is_question, map_session_update, question, select_outcome_for_decision, tools::Tools,
    usage::Meter, PermissionBroker,
};
use crate::providers::opencode_local::here_with;
use crate::providers::types::NormalizedEvent;
use agent_client_protocol::schema::{
    AuthenticateRequest, InitializeRequest, LoadSessionRequest, NewSessionRequest, PromptRequest, ProtocolVersion,
    RequestPermissionOutcome, RequestPermissionRequest, RequestPermissionResponse, SessionId,
    SessionUpdate, SetSessionConfigOptionRequest, SetSessionModeRequest, StopReason,
};
use agent_client_protocol::{
    Agent, ByteStreams, Client, ConnectionTo, JsonRpcNotification, UntypedMessage,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{ready, Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::{mpsc, oneshot, Mutex};
use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};

// 受信専用。既存の session/update のうち、使用量のみ新しい省略可能な欄も残して読む。
// ほかの通知は通常の SessionUpdate に渡す。独自の要求や機能の宣言は送らない。
#[derive(Debug, Clone, Serialize, Deserialize, JsonRpcNotification)]
#[notification(method = "session/update")]
#[serde(rename_all = "camelCase")]
pub(super) struct Update {
    pub(super) session_id: SessionId,
    pub(super) update: serde_json::Value,
}

struct State {
    remote: Option<SessionId>,
    /// 会話が決まり、依頼を受けられる。remote は読み込みの途中から入るので、それだけでは分からない。
    opened: bool,
    /// 前の会話の読み込みに返事が無いまま。ここで終わったら、その番号は次に使わせない。
    stuck: bool,
    /// 読み込み中に、前の発言が届いた。
    retold: bool,
    active: bool,
    /// 「PC の外へ送ってよいか」の答えを待っている。ここで AI が終わったら、依頼は渡せていない。
    asking: bool,
    meter: Meter,
    tools: Tools,
    incomplete: bool,
}

/// 相手の出力が終わったことを知らせる読み取り口。
/// 通信の部品は、出力が終わっても返事待ちの要求を終わらせない（AI が落ちると、返事を待ち続ける）。
pub(super) struct Incoming<R> {
    inner: Pin<Box<R>>,
    closed: Option<oneshot::Sender<()>>,
}

impl<R> Incoming<R> {
    pub(super) fn watch(inner: R) -> (Self, oneshot::Receiver<()>) {
        let (closed, gone) = oneshot::channel();
        (Self { inner: Box::pin(inner), closed: Some(closed) }, gone)
    }
}

impl<R: AsyncRead> AsyncRead for Incoming<R> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let before = buf.filled().len();
        let read = ready!(self.inner.as_mut().poll_read(cx, buf));
        if read.is_err() || buf.filled().len() == before {
            if let Some(closed) = self.closed.take() {
                let _ = closed.send(());
            }
        }
        Poll::Ready(read)
    }
}

/// 出力の終わりより前に届いていた返事を、読み終えるまで待つ時間。
pub(super) const LAST_WORDS: Duration = Duration::from_millis(500);

/// 前の会話を読み込む返事を待つ時間。過ぎたら新しい会話で続ける。
const LOAD_WAIT: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 60 });
/// 新しい会話を作る返事を待つ時間。AI はここで道具（MCP）につなぎ、初めての道具は取り寄せもする。
/// 道具21本の Grok で30秒かかった実測の10倍にして、遅いだけの起動を失敗にしない。
const NEW_WAIT: Duration = Duration::from_secs(if cfg!(test) { 3 } else { 300 });
/// ログインの確認を待つ時間。過ぎたら、相手がログインの操作を待っているとみなす。
const AUTH_WAIT: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 60 });
/// ログインしていない。使う側が画面の言葉にする印（Error の data）。
pub(crate) const LOGIN_NEEDED: &str = "LOGIN_NEEDED";
/// 頼んだログインの方式を、入っている版が持っていない。
pub(crate) const AUTH_METHOD_MISSING: &str = "AUTH_METHOD_MISSING";
/// 会話を作る返事が来ないまま、待つ時間を過ぎた（lib/office/agent-failure.ts と同じ文字）。
pub(crate) const NO_ANSWER: &str = "ACP_NO_ANSWER";
/// この PC の中の AI を頼んだのに、ほかの AI に替わっていた（同上）。
pub(crate) const MODEL_MISMATCH: &str = "ACP_MODEL_MISMATCH";
/// 前の話が PC の中の AI とのものなのに、答えるのが PC の中の AI だと確かめられなかった（同上）。
pub(crate) const STAYS_HERE: &str = "OPENCODE_STAYS_HERE";
/// 選択肢つきの質問を取り消した（lib/agent-marks.ts と同じ文字。下も同じ）。
const QUESTION: &str = "ACP_QUESTION";
/// 相手の使える量の上限に達した。
const LIMIT_FAILED: &str = "ACP_LIMIT_FAILED";
/// これより長い番号は壊れた記録とみなす。
pub(super) const MAX_SESSION_ID: usize = 1024;

/// この会話に答えさせる AI（モデル）。続きでは前の会話の物が戻るので、依頼を送る前に合わせる。
#[derive(Debug, Default, PartialEq)]
pub(crate) enum Model {
    /// 相手に任せる。
    #[default]
    Any,
    /// 利用者が相手の設定で選んだ物。None なら、選んであるが読み取れない。
    Chosen(Option<String>),
    /// この PC の中の物。ほかの物には会話を渡さない。
    Local(String),
    /// 本人が会話で明示した ID。接続先が確認できないときは送らない。
    Explicit(String),
    /// 送信先の設定が無い OpenCode 用。実際に開いた会話の既定の接続先と照合する。
    SameProvider(String),
    /// fx の現在の接続先と、本人が選んだモデル。接続先は書き換えない。
    Fx(Option<(String,String)>),
}

impl Model {
    /// 旧画面が渡すモデル名や空欄を、新しい会話での明示指定として解釈しない。
    pub(crate) fn requested(value: &str) -> Self {
        match value.strip_prefix("uc-acp:") {
            Some(id) => Self::Explicit(id.to_owned()),
            None => Self::Any,
        }
    }
}

fn selectable_id(reply: &Value, wanted: &str, provider: &str) -> bool {
    super::models::choices_for(reply, provider == "qwen").iter().any(|id| id == wanted)
}

/// 接続側で許可設定の適用を確かめる。確認のための一時領域も会話の終了まで保つ。
pub(crate) type ApprovalCheck = Box<dyn Fn() -> bool + Send + Sync>;

/// 外の AI へ会話を送ってよいかの許し。会話をまたいで、この PC に1つだけ持つ。
/// 利用者が許した時点では残さない。その依頼の返事を AI が終わりまで返したときに残す（中止・失敗・切断・強制終了では残らず、次の依頼でまた聞く）。
pub(crate) struct Leaving {
    pub agreed: Box<dyn Fn() -> bool + Send + Sync>,
    /// いまの世代。この PC の AI で動くたびに（forget のたびに）進む。
    pub era: Box<dyn Fn() -> u64 + Send + Sync>,
    /// 許しを残す。渡すのは聞いた時の世代。そのあとに世代が進んでいたら残さない。
    pub agree: Box<dyn Fn(u64) + Send + Sync>,
    pub forget: Box<dyn Fn() + Send + Sync>,
}

/// 会話の始め方。
#[derive(Default)]
pub(crate) struct SessionOpen {
    /// 前回の会話の番号。AI が読み込みに対応していなければ使わない。
    pub resume: Option<String>,
    /// 使うログインの方式。None なら AI に任せ、確認は頼まない。
    pub auth: Option<&'static str>,
    pub model: Model,
    /// モデルを切り替えた後、相手がその会話に示した強さだけを使う。
    pub effort: Option<String>,
    /// 前の会話は、この PC の中だけで話した物かもしれない。外の AI で続けてよいかを、続ける前に確かめる。
    pub may_leave: Option<Pin<Box<dyn Future<Output = bool> + Send>>>,
    /// アプリが最初の依頼に文で添える前の話に、この PC の中の AI と交わしたやり取りがある。
    /// 答えるのが PC の中の AI だと確かめられなければ、依頼を1つも受け取らずに終わる（利用者が設定を外のモデルに書き換えていても、黙って外へは渡さない）。
    pub stays_here: bool,
    /// 送り先が PC の中だと確かめてある（UNICREW が書いた PC の中の設定のまま動く）。答える AI の名前が PC の中の物でも、
    /// これが無ければ、PC の中だけで話した前の話は渡さない（設定で、同じ名前のまま接続先を外に替えられる・第21回 監査 HIGH）。
    pub verified_here: bool,
    /// 名前はこの PC の中の提供元でも、設定で接続先が別の PC・使わない設定・読めない設定の物（OpenCode だけ）。答える AI がこれなら外とみなす。
    pub away: Vec<&'static str>,
    /// 外の AI で動くときのお知らせの印（lib/agent-marks.ts と同じ文字）。最初の依頼を送る前に1回だけ出す。
    pub notice: Option<&'static str>,
    /// 設定に書かれた別の PC へ送るときの、その PC のホスト名。外へ送る確認に添える（空の文字は、ホスト名を読めなかった）。
    pub notice_host: Option<String>,
    /// 外の AI へ送る許しの出し入れ。依頼を送る直前に毎回見る。ほかの会話がこの PC の AI で動いたら、また聞くため。
    pub leaving: Option<Leaving>,
    /// 許可を聞く度合い。読み込んだ会話に別の度合いが残っていたら、これに戻す。
    pub mode: Option<&'static str>,
    /// 自動許可の設定が報告されたら、対話で確認する設定へ戻す。
    pub ask: bool,
    /// 読み取りと検索だけを通し、ほかは利用者に聞かずに断る。
    pub read_only: bool,
    pub approval_check: Option<ApprovalCheck>,
    /// 読み込むと前の発言を必ず送ってくる AI か。何も届かなければ、その会話は残っていない。
    pub retells: bool,
}

fn marked(reason: &'static str) -> agent_client_protocol::Error {
    agent_client_protocol::Error::internal_error().data(reason)
}

/// Cursor の認証は公式 CLI が担当する。CLI が申し出た方式の名前だけ渡す。
pub(super) fn cursor_login(provider:&str, hello:&agent_client_protocol::schema::InitializeResponse) -> Option<&'static str> {
    (provider == "cursor" && hello.auth_methods.iter().any(|method| &*method.id().0 == "cursor_login"))
        .then_some("cursor_login")
}

/// 断られた理由が未ログインか。Antigravity の CLI は、ブラウザーを開けないときだけ -32603 と決まった文で返す。
/// T3 Code 64fe9a63 apps/server/src/provider/antigravityAuthSupport.ts の isAntigravitySignInRequiredError と同じ見分け方。
/// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
pub(super) fn needs_login(error: &agent_client_protocol::Error) -> bool {
    match i32::from(error.code) {
        -32000 => true,
        -32603 => error.message.starts_with("No browser is available here"),
        _ => false,
    }
}

/// 返事が失敗したときの印。分からない失敗は、相手の文を短くして付ける。
fn failure(error: &agent_client_protocol::Error) -> String {
    let data = error.data.as_ref().unwrap_or(&Value::Null);
    // Qwen は 429 か契約の枠の欄、Kimi と Codex は data の名前で、上限に達したことを知らせる。
    if i32::from(error.code) == 429 || data["code"] == "provider.rate_limit" || !data["subscriptionQuota"].is_null()
        || data["codex_error_info"] == "usage_limit_exceeded" {
        return LIMIT_FAILED.into();
    }
    // 相手が用意していない失敗は、message が「Internal error」だけで、中身は data にある（置き場所は AI ごとに違う）。
    let said = [&data["details"], data, &data["message"]].into_iter().filter_map(Value::as_str).find(|s| !s.trim().is_empty());
    let reason = without_keys(said.unwrap_or(&error.message));
    let reason: Vec<_> = reason.split_whitespace().collect();
    match reason.join(" ") {
        text if text.is_empty() => "error".into(),
        text => format!("acp_error:{}", text.chars().take(200).collect::<String>()),
    }
}

/// モデルの名前（claude-sonnet-4-5-20250929 など）か。小文字の短い区切りだけででき、16進の字だけではない単語が2つ以上ある。
fn model_name(word: &str) -> bool {
    let parts: Vec<&str> = word.split(['-', '.']).collect();
    let words = parts.iter().filter(|p| p.len() > 1 && p.chars().all(|c| c.is_ascii_lowercase()) && p.contains(|c: char| c > 'f'));
    parts.iter().all(|p| p.len() <= 12 && p.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())) && words.count() >= 2
}

/// 鍵の印が付いた並びと、英字と数字が混ざった20字以上を伏せる。
pub(super) fn without_keys(text: &str) -> String {
    let part = |c: char| c.is_ascii_alphanumeric() || "_-.+=*".contains(c);
    let mut out = String::new();
    let mut rest = text;
    while let Some(first) = rest.chars().next() {
        let same = part(first);
        let end = rest.find(|c| part(c) != same).unwrap_or(rest.len());
        let (word, after) = rest.split_at(end);
        let mixed = word.len() >= 20 && word.contains(|c: char| c.is_ascii_digit()) && word.contains(|c: char| c.is_ascii_alphabetic());
        let private = word.starts_with("sk-") || word.contains("AIza") || word.starts_with("AQ.") || word.contains("=AQ.");
        out.push_str(if same && (mixed && !model_name(word) || private) { "***" } else { word });
        rest = after;
    }
    out
}

type Reply = Pin<Box<dyn Future<Output = agent_client_protocol::Result<Value>> + Send>>;

/// 返事を決めた時間だけ待つ。返事の中身は AI ごとに違う（null もある）ので、型を決めずに受ける。
/// 待つのをやめた後に返事が届いても、受け取り口が無いと通信の部品が接続ごと終える。replies に最後まで持っておく。
async fn answer(
    cx: &ConnectionTo<Agent>,
    replies: &mut Vec<Reply>,
    wait: Duration,
    method: &str,
    params: impl Serialize,
) -> agent_client_protocol::Result<Option<agent_client_protocol::Result<Value>>> {
    let request = UntypedMessage::new(method, params)?;
    let mut reply: Reply = Box::pin(cx.send_request(request).block_task());
    let got = tokio::time::timeout(wait, &mut reply).await.ok();
    replies.push(reply);
    Ok(got)
}

/// 返事に書かれた、いまのモデル。新しい形（configOptions）と前の形（models）のどちらも読む。
fn current_model(reply: &Value) -> Option<&str> {
    super::models::current(reply)
}

/// 答えるのが、この PC の中の AI か。相手に任せたときは返事のモデルで見る。分からなければ外とみなす。
/// 名前の見分け方は OpenCode の物。この印と前の会話の確かめを使うのも OpenCode だけ。
/// 名前だけでなく、設定で接続先が外になった提供元（away）も見る（第7回 監査 R7-1）。
fn answers_here(model: &Model, reply: &Value, loaded: bool, away: &[&str]) -> bool {
    match model {
        Model::Local(_) => true,
        Model::Explicit(id) | Model::SameProvider(id) => here_with(id, away),
        // 続きは、選んだ物に替えてから使う（fits）。
        Model::Chosen(Some(_)) if loaded => false,
        _ => current_model(reply).is_some_and(|id| here_with(id, away)),
    }
}

/// 頼んだモデルで答えるか。違っていれば替えて、替わったことを返事で確かめる。
async fn fits(
    provider: &str,
    cx: &ConnectionTo<Agent>,
    replies: &mut Vec<Reply>,
    model: &Model,
    session: &SessionId,
    reply: &mut Value,
    loaded: bool,
) -> agent_client_protocol::Result<bool> {
    let wanted = match model {
        Model::Any => return Ok(true),
        Model::Fx(choice) => {
            let owner=crate::providers::fx::route(reply).ok_or_else(||marked("ACP_PERMISSION_UNAVAILABLE"))?;
            let Some((expected,id))=choice else {return Ok(true)};
            if owner!=expected || !selectable_id(reply,id,provider) {return Err(marked("ACP_SELECTION_UNAVAILABLE"))}
            id
        }
        Model::SameProvider(wanted) if !super::models::same_provider(current_model(reply), wanted) => {
            return Err(marked("ACP_SELECTION_UNAVAILABLE"));
        }
        Model::Explicit(wanted) | Model::SameProvider(wanted) => {
            if !selectable_id(reply, wanted, provider) {
                return Err(marked("ACP_SELECTION_UNAVAILABLE"));
            }
            wanted
        }
        // 新しい会話は、相手が自分の設定を読んで決めた物で始まる。
        Model::Chosen(_) if !loaded => return Ok(true),
        Model::Chosen(None) => return Ok(false),
        Model::Chosen(Some(wanted)) | Model::Local(wanted) => wanted,
    };
    match current_model(reply) {
        Some(now) if now == wanted => return Ok(true),
        // 今のモデルが分からない続きは、PC の中の AI を頼まれたときだけ使わない。
        None if matches!(model, Model::Explicit(_) | Model::Fx(_)) => {}
        None => return Ok(!loaded || !matches!(model, Model::Local(_))),
        Some(_) => {}
    }
    let confirmed = if super::models::option(reply).is_none() && reply["models"]["availableModels"].is_array() {
        // 旧仕様は成功時に空の応答を返す。現在の ID が付く版では必ず一致を検査する。
        let change = serde_json::json!({"sessionId":session, "modelId":wanted});
        let answer = answer(cx, replies, LOAD_WAIT, "session/set_model", change).await?;
        matches!(answer, Some(Ok(value)) if value.is_object() &&
            (value.as_object().is_some_and(|o|o.is_empty()) || current_model(&value) == Some(wanted.as_str())))
    } else {
        let name = super::models::option(reply).and_then(|option| option["id"].as_str()).unwrap_or("model");
        let change = SetSessionConfigOptionRequest::new(session.clone(), name.to_owned(), wanted.clone());
        let response = answer(cx, replies, LOAD_WAIT, "session/set_config_option", change).await?;
        match response {
            Some(Ok(updated)) if current_model(&updated) == Some(wanted.as_str()) => {
                // 設定変更で同時に変わる許可の状態も次の確認に反映する。
                if !super::thought::same_destination(reply,&updated) ||
                    super::modes::option(reply).is_some() && super::modes::option(&updated).is_none() {
                    return Err(marked("ACP_PERMISSION_UNAVAILABLE"));
                }
                reply["configOptions"] = updated["configOptions"].clone();
                true
            }
            _ => false,
        }
    };
    if let Model::Fx(Some((expected,_)))=model {
        if crate::providers::fx::route(reply)!=Some(expected.as_str()){return Err(marked("ACP_PERMISSION_UNAVAILABLE"))}
    }
    if !confirmed && matches!(model, Model::Explicit(_) | Model::SameProvider(_) | Model::Fx(_)) {
        // 読み込んだ会話が選んだモデルを使えない場合も、別の会話を作って続けない。
        return Err(marked("ACP_SELECTION_UNAVAILABLE"));
    }
    Ok(confirmed)
}

/// 強さが選べないときも、既定の強さで送信しない。
async fn tune(
    provider: &str,
    cx: &ConnectionTo<Agent>,
    replies: &mut Vec<Reply>,
    session: &SessionId,
    reply: &mut Value,
    effort: Option<&str>,
) -> agent_client_protocol::Result<bool> {
    let Some(level) = effort else {return Ok(true)};
    let model = current_model(reply).ok_or_else(|| marked("ACP_SELECTION_UNAVAILABLE"))?;
    if super::thought::confirmed(provider, reply, Some(model), level) {return Ok(true)}
    let key=super::thought::key(provider).ok_or_else(||marked("ACP_SELECTION_UNAVAILABLE"))?;
    if !super::thought::levels(provider,reply).iter().any(|id| id == level) {
        return Err(marked("ACP_SELECTION_UNAVAILABLE"));
    }
    let change = SetSessionConfigOptionRequest::new(session.clone(), key, level.to_owned());
    let Some(Ok(updated)) = answer(cx, replies, LOAD_WAIT, "session/set_config_option", change).await? else {
        return Err(marked("ACP_SELECTION_UNAVAILABLE"));
    };
    if !super::thought::confirmed(provider,&updated, Some(model), level) ||
        !super::thought::same_destination(reply,&updated) {
        return Err(marked("ACP_SELECTION_UNAVAILABLE"));
    }
    if super::modes::option(reply).is_some() && super::modes::option(&updated).is_none() {
        return Err(marked("ACP_PERMISSION_UNAVAILABLE"));
    }
    reply["configOptions"] = updated["configOptions"].clone();
    Ok(true)
}

/// 許可設定を変えた結果も照合する。自動許可が残る場合や、モデルが同時に変わった場合は送らない。
async fn asks(
    provider: &str,
    cx: &ConnectionTo<Agent>,
    replies: &mut Vec<Reply>,
    required: Option<&'static str>,
    ask: bool,
    session: &SessionId,
    reply: &Value,
    effort: Option<&str>,
) -> agent_client_protocol::Result<bool> {
    use super::modes::{choice, option, Choice};
    match choice(reply, ask, required) {
        Choice::Keep => Ok(true),
        Choice::Refuse => Err(marked("ACP_PERMISSION_UNAVAILABLE")),
        Choice::Change { key, value } => {
            let change = if let Some(name) = key {
                let change = SetSessionConfigOptionRequest::new(session.clone(), name.to_owned(), value.to_owned());
                answer(cx, replies, LOAD_WAIT, "session/set_config_option", change).await?
            } else {
                let change = SetSessionModeRequest::new(session.clone(), value.to_owned());
                answer(cx, replies, LOAD_WAIT, "session/set_mode", change).await?
            };
            let confirmed = match change {
                Some(Ok(result)) => {
                    if effort.is_some_and(|level| !super::thought::confirmed(provider,&result, current_model(reply), level)) ||
                        !super::thought::same_destination(reply,&result) ||
                        current_model(&result).is_some_and(|model| Some(model) != current_model(reply)) {
                        return Err(marked("ACP_SELECTION_UNAVAILABLE"));
                    }
                    match key {
                        Some(name) => option(&result).is_some_and(|item| item["id"] == name && item["currentValue"] == value),
                        None => result.is_null() || result.as_object().is_some_and(|obj| obj.is_empty()) ||
                            result["modes"]["currentModeId"] == value,
                    }
                }
                _ => false,
            };
            if !confirmed && ask { return Err(marked("ACP_PERMISSION_UNAVAILABLE")); }
            Ok(confirmed)
        }
    }
}

pub(crate) async fn run_session(
    provider: &'static str,
    workspace: Option<String>,
    id: String,
    events: mpsc::UnboundedSender<NormalizedEvent>,
    broker: PermissionBroker,
    open: SessionOpen,
    mut prompts: mpsc::UnboundedReceiver<String>,
    stdin: impl AsyncWrite + Send + 'static,
    stdout: impl AsyncRead + Send + 'static,
) -> agent_client_protocol::Result<()> {
    // 子プロセスを起動した作業場所と、会話を作る・読み込むときの cwd を合わせる。
    let mut path =
        std::env::current_dir().map_err(|_| agent_client_protocol::Error::internal_error())?;
    if let Some(dir) = workspace {
        // Windows の Cursor と fx は WSL 内の絶対パスで受け取る。ドライブ文字を足さない。
        if cfg!(windows) && matches!(provider,"cursor"|"fx") && dir.starts_with('/') {
            path = std::path::PathBuf::from(dir);
        } else {
            path.push(dir);
        }
    }
    let state = Arc::new(Mutex::new(State {
        remote: None,
        opened: false,
        asking: false,
        stuck: false,
        retold: false,
        active: false,
        meter: Meter::fresh(),
        tools: Tools::default(),
        incomplete: false,
    }));
    let (updates, permissions) = (state.clone(), state.clone());
    let (update_id, permission_id) = (id.clone(), id.clone());
    let (output, requests) = (events.clone(), events.clone());
    let (ended, ended_id) = (events.clone(), id.clone());
    let progress = state.clone();
    let leaving = broker.clone();
    let read_only = open.read_only;
    let (incoming, gone) = Incoming::watch(stdout);
    let transport = ByteStreams::new(
        stdin.compat_write(),
        incoming.compat(),
    );

    let mut conversation = Box::pin(Client
        .builder()
        .name("unicrew")
        .on_receive_notification(
            async move |notice: Update, _cx| {
                let mut current = updates.lock().await;
                if current.remote.as_ref() != Some(&notice.session_id) {
                    return Ok(());
                }
                let kind = notice.update.get("sessionUpdate").and_then(|s| s.as_str());
                if kind == Some("usage_update") {
                    current.meter.observe(&notice.update);
                } else if current.active {
                    if provider == "qwen" {
                        current.meter.add_call(&notice.update["_meta"]["usage"]);
                    }
                    // 新しい種類の通知は読み飛ばす。必要な本文や操作が壊れていたら、
                    // 断片をつないだまま完了にはしない。受信した内容はログに出さない。
                    let required = matches!(kind, Some("agent_message_chunk" | "tool_call"));
                    match serde_json::from_value::<SessionUpdate>(notice.update) {
                        Ok(update) => {
                            let events = current.tools.observe(&update_id, &update);
                            for event in events.into_iter().chain(map_session_update(&update_id, &update)) {
                                let _ = output.send(event);
                            }
                        }
                        Err(_) if required => current.incomplete = true,
                        Err(_) => {}
                    }
                } else if matches!(kind, Some("user_message_chunk" | "agent_message_chunk")) {
                    current.retold = true;
                }
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_request(
            async move |request: RequestPermissionRequest, responder, _cx| {
                let asked = {
                    let current = permissions.lock().await;
                    (current.active && current.remote.as_ref() == Some(&request.session_id))
                        .then(|| current.tools.asked(&request))
                };
                let choices = question::choices(provider, &request);
                let plan = question::plan(provider, &request);
                let outcome = if asked.is_some() && !plan && choices.is_none() && is_question(&request) {
                    let notice = NormalizedEvent::Notice { session_id: permission_id.clone(), code: QUESTION.into() };
                    let _ = requests.send(notice);
                    select_outcome_for_decision(&request, "deny")
                } else if asked.is_some() && read_only && choices.is_none() && !super::tools::fetches(&request) {
                    if super::tools::reads(&request) {
                        select_outcome_for_decision(&request, "allow_once")
                    } else {
                        let failed = permissions.lock().await.tools
                            .failed(&permission_id, &request.tool_call.tool_call_id.0);
                        if let Some(event) = failed { let _ = requests.send(event); }
                        select_outcome_for_decision(&request, "deny")
                    }
                } else if let Some(input) = asked {
                    let request_id = broker.next_request_id(if plan { "acp-plan" } else { provider });
                    let rx = broker.register(request_id.clone()).await;
                    let choosing = choices.is_some();
                    let event = build_permission_request_event(
                        &permission_id, &request_id, &request, choices.unwrap_or(input),
                    );
                    if requests.send(event).is_err() {
                        broker.complete(&request_id, "deny").await;
                        RequestPermissionOutcome::Cancelled
                    } else {
                        match rx.await {
                            Ok(decision) if choosing => question::answer(&request, &decision),
                            Ok(decision) => {
                                let decision = if matches!(provider, "fx" | "antigravity") && decision=="allow" {"allow_once"} else {decision.as_str()};
                                let outcome = if plan {
                                    question::approve_plan(&request, decision)
                                } else {
                                    select_outcome_for_decision(&request, decision)
                                };
                                let allowed = matches!(decision, "allow_once" | "allow") && matches!(outcome, RequestPermissionOutcome::Selected(_));
                                let tools = &mut permissions.lock().await.tools;
                                let event = if allowed {
                                    tools.allowed(&permission_id, &request)
                                } else {
                                    tools.failed(&permission_id, &request.tool_call.tool_call_id.0)
                                };
                                if let Some(event) = event {
                                    let _ = requests.send(event);
                                }
                                outcome
                            }
                            Err(_) => RequestPermissionOutcome::Cancelled,
                        }
                    }
                } else {
                    RequestPermissionOutcome::Cancelled
                };
                responder.respond(RequestPermissionResponse::new(outcome))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_with(transport, async move |cx: ConnectionTo<Agent>| {
            let hello = cx
                .send_request(InitializeRequest::new(ProtocolVersion::LATEST))
                .block_task()
                .await?;
            if provider=="fx" && hello.agent_info.as_ref().is_none_or(|app|app.name!="fx") {
                return Err(marked("ACP_PERMISSION_UNAVAILABLE"));
            }
            // OpenCode の第2版は許可の設定形式が異なる。対応を確かめた第1版だけに依頼する。
            if open.approval_check.is_some() && hello.agent_info.as_ref().is_none_or(|app|
                !app.name.eq_ignore_ascii_case("opencode") || !app.version.starts_with("1.")) {
                return Err(marked("ACP_PERMISSION_UNAVAILABLE"));
            }
            let can_load = hello.agent_capabilities.load_session;
            if let Some(method) = open.auth.or_else(|| cursor_login(provider, &hello)) {
                // 料金のかかる方式へ黙って替わらないよう、頼んだ方式が無ければ止める。
                if !hello.auth_methods.iter().any(|m| &*m.id().0 == method) {
                    return Err(marked(AUTH_METHOD_MISSING));
                }
                let request = UntypedMessage::new("authenticate", AuthenticateRequest::new(method))?;
                match tokio::time::timeout(AUTH_WAIT, cx.send_request(request).block_task()).await {
                    Ok(Ok(_)) => {}
                    Ok(Err(error)) if !needs_login(&error) => return Err(error),
                    _ => return Err(marked(LOGIN_NEEDED)),
                }
            }
            let previous = open.resume.filter(|id| {
                can_load && !id.trim().is_empty() && id.len() <= MAX_SESSION_ID
            });
            let mut resumed = None;
            let mut lost = false;
            let mut here = false;
            let mut replies = Vec::new();
            if let Some(previous) = previous {
                let previous = SessionId::from(previous);
                // 読み込み中に届く過去の発言は会話に出さない（active が false の間は捨てる）。累計だけ基準として読む。
                {
                    let mut current = state.lock().await;
                    current.remote = Some(previous.clone());
                    current.meter = Meter::resumed();
                    current.stuck = true;
                }
                let load = LoadSessionRequest::new(previous.clone(), path.clone());
                let reply = answer(&cx, &mut replies, LOAD_WAIT, "session/load", load).await?;
                let kept = {
                    let mut current = state.lock().await;
                    current.stuck = reply.is_none();
                    current.retold || !open.retells
                };
                // 読み込むだけでは、AI に何も送られない。この PC の中だけで話した内容を、外の AI に続きとして渡さない。
                // 読み込めても、前の会話のモデルのままなら使わない。前は外の AI・今は PC の中の AI、ということがある。
                let usable = match reply {
                    Some(Ok(mut reply)) if kept => {
                        here = answers_here(&open.model, &reply, true, &open.away);
                        let allowed = match open.may_leave {
                            Some(check) if !(here && open.verified_here) => check.await,
                            _ => true,
                        };
                        allowed
                            && fits(provider, &cx, &mut replies, &open.model, &previous, &mut reply, true).await?
                            && tune(provider, &cx, &mut replies, &previous, &mut reply, open.effort.as_deref()).await?
                            && asks(provider, &cx, &mut replies, open.mode, open.ask, &previous, &reply, open.effort.as_deref()).await?
                    }
                    _ => false,
                };
                if usable {
                    resumed = Some(previous);
                } else {
                    lost = true;
                    let mut current = state.lock().await;
                    current.remote = None;
                    current.meter = Meter::fresh();
                }
            }
            let session = match resumed {
                Some(session) => session,
                // ここも失敗したら番号は変えずに終わる。ログイン切れや通信の不調なら、直った後に続きから始められる。
                None => {
                    let new = NewSessionRequest::new(path);
                    let Some(reply) = answer(&cx, &mut replies, NEW_WAIT, "session/new", new).await? else {
                        return Err(marked(NO_ANSWER));
                    };
                    state.lock().await.stuck = false;
                    let mut reply = reply
                        .map_err(|error| if needs_login(&error) { marked(LOGIN_NEEDED) } else { error })?;
                    let session = reply["sessionId"]
                        .as_str()
                        .map(|id| SessionId::from(id.to_owned()))
                        .ok_or_else(agent_client_protocol::Error::internal_error)?;
                    if !fits(provider, &cx, &mut replies, &open.model, &session, &mut reply, false).await? {
                        return Err(marked(MODEL_MISMATCH));
                    }
                    let mode = open.mode.filter(|_| reply["modes"]["currentModeId"].is_string() || super::modes::option(&reply).is_some());
                    tune(provider, &cx, &mut replies, &session, &mut reply, open.effort.as_deref()).await?;
                    if !asks(provider, &cx, &mut replies, mode, open.ask, &session, &reply, open.effort.as_deref()).await? {
                        return Err(marked("ACP_PERMISSION_UNAVAILABLE"));
                    }
                    here = answers_here(&open.model, &reply, false, &open.away);
                    session
                }
            };
            if open.approval_check.as_ref().is_some_and(|applied| !applied()) {
                return Err(marked("ACP_PERMISSION_UNAVAILABLE"));
            }
            // ここまでに AI へ渡したのは、会話を開く頼みだけ。前の話は最初の依頼に入っているので、依頼を受け取る前に終わる。
            if open.stays_here && !(here && open.verified_here) {
                return Err(marked(STAYS_HERE));
            }
            {
                let mut current = state.lock().await;
                current.remote = Some(session.clone());
                current.opened = true;
            }
            // 知らせを受けた側は前の番号を捨てる。新しい番号より先に送る。
            if lost {
                let _ = events.send(NormalizedEvent::ResumeLost { session_id: id.clone() });
            }
            // 読み込みに対応しない AI の番号は、渡しても使い道がない。
            if can_load {
                let _ = events.send(NormalizedEvent::CliSessionId {
                    session_id: id.clone(),
                    cli_session_id: session.to_string(),
                    on_this_pc: here,
                });
            }
            let away = open.notice.filter(|_| !here);
            let mut notice = away;
            while let Some(prompt) = prompts.recv().await {
                if open.approval_check.as_ref().is_some_and(|applied| !applied()) {
                    return Err(marked("ACP_PERMISSION_UNAVAILABLE"));
                }
                if let Some(leaving) = open.leaving.as_ref().filter(|_| here) { (leaving.forget)(); }
                // だまって PC の外へ送らない。許しを得てから、返事より前に知らせる。
                // granted は、この依頼のために得た許しと、聞いた時の世代。返事が終わるまでは、この依頼だけのもの。
                let mut granted = None;
                if let Some((code, permit)) = away.zip(open.leaving.as_ref()).filter(|(_, permit)| !(permit.agreed)()) {
                    let era = (permit.era)();
                    let request_id = leaving.next_request_id(PermissionBroker::LEAVE_ASK);
                    let answer = leaving.register(request_id.clone()).await;
                    // 聞く前に印を立てる。聞いている途中で AI が終わったら、あとから届いた答えで送り始めない。
                    state.lock().await.asking = true;
                    let asked = events.send(NormalizedEvent::PermissionRequest {
                        session_id: id.clone(), request_id, tool_name: code.into(),
                        input: open.notice_host.as_ref().map_or_else(|| serde_json::json!({}), |host| serde_json::json!({ "host": host })),
                    });
                    if asked.is_err() { break; }
                    let said = answer.await;
                    state.lock().await.asking = false;
                    if !said.is_ok_and(|said| matches!(said.as_str(), "allow" | "allow_once")) {
                        // 断られた依頼は送らない。次の依頼でまた聞く。
                        let ended = events.send(NormalizedEvent::Result {
                            session_id: id.clone(), subtype: "interrupted".into(), cost_usd: None, usage: None,
                        });
                        if ended.is_err() { break; }
                        continue;
                    }
                    granted = Some((permit, era));
                }
                if let Some(code) = notice.take() {
                    let _ = events.send(NormalizedEvent::Notice { session_id: id.clone(), code: code.into() });
                }
                {
                    let mut current = state.lock().await;
                    current.active = true;
                    current.incomplete = false;
                    current.tools = Tools::default();
                    current.meter.begin();
                }
                let response = cx
                    .send_request(PromptRequest::new(session.clone(), vec![prompt.into()]))
                    .block_task()
                    .await;
                let ((usage, cost_usd), incomplete) = {
                    let mut current = state.lock().await;
                    current.active = false;
                    (current.meter.finish(), current.incomplete)
                };
                // 返事を終わりまで受け取れたときだけ、いま得た許しをこの PC に残す。
                // 中止・断り・上限・途中までの返事・切断では残さない（次の依頼でまた聞く）。ほかの会話が残した許しは消さない。
                if let Some((permit, era)) = granted {
                    if !incomplete && matches!(response.as_ref().map(|r| &r.stop_reason), Ok(StopReason::EndTurn)) { (permit.agree)(era); }
                }
                // 会話の途中でログインが切れた。印だけで終えて、入り直し方を案内する。
                if response.as_ref().is_err_and(needs_login) {
                    return Err(marked(LOGIN_NEEDED));
                }
                // 旧版の PromptResponse.usage は今回分・累計・最後の呼出分の区別がつかない。
                // 中止や途中までの結果を完了扱いにして、本文中の依頼を実行しない。
                let subtype = match response.as_ref().map(|r| &r.stop_reason) {
                    Ok(StopReason::EndTurn) if incomplete => "error_incomplete".to_owned(),
                    Ok(StopReason::EndTurn) => "success".to_owned(),
                    Ok(StopReason::Cancelled) => "interrupted".to_owned(),
                    Ok(StopReason::Refusal) => "error_refusal".to_owned(),
                    Ok(StopReason::MaxTokens | StopReason::MaxTurnRequests) => "error_limit".to_owned(),
                    Ok(_) => "error".to_owned(),
                    Err(error) => failure(error),
                };
                let emitted = events.send(NormalizedEvent::Result {
                    session_id: id.clone(),
                    subtype,
                    cost_usd,
                    usage,
                });
                if emitted.is_err() || response.is_err() {
                    break;
                }
            }
            Ok(())
        }));
    let finished = tokio::select! {
        outcome = &mut conversation => Some(outcome),
        // 外へ送ってよいかを聞いている途中で AI が終わったら、その確認はここで無効にする（残りを待つ間に届いた答えで送り始めない）。
        _ = gone => if progress.lock().await.asking { None }
            else { tokio::time::timeout(LAST_WORDS, &mut conversation).await.ok() },
    };
    drop(conversation);
    let outcome = match finished {
        Some(outcome) => outcome,
        None => {
            let current = progress.lock().await;
            if current.opened && !current.active && !current.asking {
                Ok(()) // 返事の合間に AI が終わっただけ
            } else {
                // 返事の途中か、外へ送ってよいかを聞いている途中で終わった。黙って終えると、画面は答えを待ち続ける。
                Err(agent_client_protocol::Error::internal_error().data("connection closed"))
            }
        }
    };
    // 読み込みの途中で落ちた・黙ったままの会話を、頼み直すたびに読み込まない。
    if progress.lock().await.stuck {
        let _ = ended.send(NormalizedEvent::ResumeLost { session_id: ended_id });
    }
    // 接続や準備の失敗では Result が出ない。順番待ちの依頼が残っていても、ここで返事は終わり。
    let _ = ended.send(NormalizedEvent::TurnEnded);
    outcome
}
