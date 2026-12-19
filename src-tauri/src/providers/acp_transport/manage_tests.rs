//! 端末上で ACP の相手を再現する。実際の AI や利用者のファイルには接続しない。

use super::*;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, DuplexStream};
use tokio::task::JoinHandle;

struct Peer<T> {
    wire: BufReader<DuplexStream>,
    task: JoinHandle<Result<T, ManageError>>,
}

type Outcome<T> = std::pin::Pin<Box<dyn std::future::Future<Output = Result<T, ManageError>> + Send>>;

fn here() -> PathBuf {
    std::env::current_dir().unwrap()
}

fn able() -> Value {
    json!({"loadSession":true,"sessionCapabilities":{"list":{}}})
}

impl<T: Send + 'static> Peer<T> {
    /// initialize の返事まで進める。
    async fn greet(
        work: impl FnOnce(tokio::io::WriteHalf<DuplexStream>, tokio::io::ReadHalf<DuplexStream>) -> Outcome<T>,
        capabilities: Value,
    ) -> Self {
        Self::greet_as(work,capabilities, "none").await
    }
    async fn greet_as(
        work: impl FnOnce(tokio::io::WriteHalf<DuplexStream>, tokio::io::ReadHalf<DuplexStream>) -> Outcome<T>,
        capabilities: Value, method:&str,
    ) -> Self {
        let (local, peer) = tokio::io::duplex(1 << 20);
        let (output, input) = tokio::io::split(local);
        let mut app = Self { wire: BufReader::new(peer), task: tokio::spawn(work(input, output)) };
        let init = app.receive().await;
        assert_eq!(init["method"], "initialize");
        // ファイルや端末の機能は名乗らない。
        let mine = &init["params"]["clientCapabilities"];
        assert_ne!(mine["terminal"], true);
        assert_ne!(mine["fs"]["readTextFile"], true);
        assert_ne!(mine["fs"]["writeTextFile"], true);
        app.reply(&init["id"], json!({"protocolVersion":init["params"]["protocolVersion"],"agentCapabilities":capabilities,
            "authMethods":[{"id":method,"name":method}]})).await;
        app
    }
    async fn receive(&mut self) -> Value {
        let mut line = String::new();
        assert!(self.wire.read_line(&mut line).await.unwrap() > 0, "要求が来る前に接続が終了した");
        serde_json::from_str(&line).unwrap()
    }
    async fn send(&mut self, packet: Value) {
        self.wire.get_mut().write_all(format!("{packet}\n").as_bytes()).await.unwrap();
    }
    async fn reply(&mut self, id: &Value, value: Value) {
        self.send(json!({"jsonrpc":"2.0","id":id,"result":value})).await;
    }
    async fn refuse(&mut self, id: &Value, code: i32) {
        self.send(json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":"secret from the CLI"}})).await;
    }
    async fn hear(&mut self, session: &str, update: Value) {
        self.send(json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":session,"update":update}})).await;
    }
    async fn say(&mut self, kind: &str, text: &str) {
        self.hear("one", json!({"sessionUpdate":kind,"content":{"type":"text","text":text}})).await;
    }
    /// 終わったことと、ほかに何も送っていないことを確かめる。
    async fn end(mut self) -> Result<T, ManageError> {
        // 余計な要求を送ると返事を待ち続けるので、止まらずに落ちるようにする。
        let outcome = tokio::time::timeout(Duration::from_secs(5), self.task).await.expect("終わらない").unwrap();
        let mut rest = String::new();
        self.wire.read_to_string(&mut rest).await.unwrap();
        assert_eq!(rest, "", "頼んでいない要求を送った");
        outcome
    }
}

async fn listing(cursor: Option<&str>, capabilities: Value) -> Peer<AcpSessionPage> {
    let cursor = cursor.map(str::to_owned);
    Peer::greet(|input, output| Box::pin(list(input, output, here(), cursor, false)), capabilities).await
}

async fn reading() -> (Peer<AcpSessionText>, Value) {
    let mut app = Peer::greet(|input, output| Box::pin(read(input, output, here(), "one".into(), false)), able()).await;
    let check = app.receive().await;
    assert_eq!(check["method"], "session/list");
    app.reply(&check["id"], json!({"sessions":[{"sessionId":"other","cwd":here()}],"nextCursor":"next"})).await;
    let check = app.receive().await;
    assert_eq!(check["params"]["cursor"], "next");
    app.reply(&check["id"], json!({"sessions":[{"sessionId":"one","cwd":here()}]})).await;
    let load = app.receive().await;
    assert_eq!(load["method"], "session/load");
    assert_eq!(load["params"]["sessionId"], "one");
    assert_eq!(load["params"]["cwd"], here().to_string_lossy().as_ref());
    (app, load["id"].clone())
}

#[tokio::test]
async fn history_from_another_workspace_cannot_be_loaded() {
    let mut app = Peer::greet(|input, output| Box::pin(read(input, output, here(), "one".into(), false)), able()).await;
    let check = app.receive().await;
    assert_eq!(check["method"], "session/list");
    app.reply(&check["id"], json!({"sessions":[{"sessionId":"one","cwd":here().join("other")}]})).await;
    assert_eq!(app.end().await, Err(ManageError::Failed));
}

#[test]
fn linux_folders_keep_case_even_from_windows() {
    assert_ne!(place(Path::new("/mnt/c/Here")), place(Path::new("/mnt/c/here")));
    assert_eq!(place(Path::new("/mnt/c/Here/")), place(Path::new("/mnt/c/Here")));
}

async fn asked(app: &mut Peer<AcpSessionPage>) -> Value {
    let request = app.receive().await;
    assert_eq!(request["method"], "session/list");
    assert_eq!(request["params"]["cwd"], here().to_string_lossy().as_ref());
    request
}

fn row(id: &str) -> AcpSessionRow {
    AcpSessionRow { id: id.into(), title: None, updated_at: None }
}

#[tokio::test]
async fn only_usable_rows_of_this_folder_are_returned() {
    let mut app = listing(Some("p1"), able()).await;
    let request = asked(&mut app).await;
    assert_eq!(request["params"]["cursor"], "p1");
    let cwd = here();
    let mut spelled = cwd.to_string_lossy().into_owned() + std::path::MAIN_SEPARATOR_STR;
    if cfg!(windows) {
        spelled = spelled.to_uppercase().replace('\\', "/");
    }
    app.reply(&request["id"], json!({"nextCursor":"p2","sessions":[
        {"sessionId":"old","cwd":cwd,"title":" 前の\n話 ","updatedAt":"2026-12-01T00:00:00Z"},
        {"sessionId":"undated","cwd":spelled},
        {"sessionId":"new","cwd":cwd.canonicalize().unwrap(),"title":"あ".repeat(300),"updatedAt":"2026-12-02T00:00:00Z"},
        {"sessionId":"elsewhere","cwd":cwd.join("src")},
        {"sessionId":"parent","cwd":cwd.parent().unwrap()},
        {"sessionId":"x".repeat(1025),"cwd":cwd},
        {"sessionId":" ","cwd":cwd},
        {"sessionId":"a\nb","cwd":cwd},
        {"broken":true}
    ]})).await;
    let page = app.end().await.unwrap();
    assert_eq!(page.next_cursor.as_deref(), Some("p2"));
    assert_eq!(page.rows, [
        AcpSessionRow { id: "new".into(), title: Some("あ".repeat(200)), updated_at: Some("2026-12-02T00:00:00Z".into()) },
        AcpSessionRow { id: "old".into(), title: Some("前の 話".into()), updated_at: Some("2026-12-01T00:00:00Z".into()) },
        row("undated"),
    ]);
}

#[tokio::test]
async fn pages_without_this_folder_are_skipped_and_the_end_is_known() {
    let mut app = listing(None, able()).await;
    let first = asked(&mut app).await;
    assert!(first["params"]["cursor"].is_null());
    app.reply(&first["id"], json!({"nextCursor":"p2","sessions":[{"sessionId":"x","cwd":"/elsewhere"}]})).await;
    let second = asked(&mut app).await;
    assert_eq!(second["params"]["cursor"], "p2");
    let rows: Vec<_> = (0..300).map(|n| json!({"sessionId":n.to_string(),"cwd":here()})).collect();
    // 同じ続きを返し続ける相手でも、終わりになる。
    app.reply(&second["id"], json!({"nextCursor":"p2","sessions":rows})).await;
    let page = app.end().await.unwrap();
    assert_eq!((page.rows.len(), page.next_cursor), (256, None));
}

#[tokio::test]
async fn an_ai_that_cannot_list_or_continue_is_unsupported_and_asked_nothing() {
    for capabilities in [json!({}), json!({"loadSession":true}), json!({"sessionCapabilities":{"list":{}}})] {
        assert_eq!(listing(None, capabilities).await.end().await, Err(ManageError::Unsupported));
    }
}

#[tokio::test]
async fn refusals_become_marks_without_the_text_from_the_cli() {
    for (code, mark) in [(-32000, "LOGIN"), (-32603, "FAILED")] {
        let mut app = listing(None, able()).await;
        let request = asked(&mut app).await;
        app.refuse(&request["id"], code).await;
        assert_eq!(String::from(app.end().await.unwrap_err()), mark);
    }
    // 長すぎる続きの印は、切って使わない。
    let mut app = listing(None, able()).await;
    let request = asked(&mut app).await;
    app.reply(&request["id"], json!({"nextCursor":"x".repeat(MAX_CURSOR + 1),"sessions":[]})).await;
    assert_eq!(app.end().await, Err(ManageError::Failed));
}

#[tokio::test]
async fn an_ai_that_dies_does_not_keep_the_person_waiting() {
    let mut app = listing(None, able()).await;
    asked(&mut app).await;
    drop(app.wire);
    let outcome = tokio::time::timeout(Duration::from_secs(5), app.task).await.unwrap().unwrap();
    assert_eq!(outcome, Err(ManageError::Failed));
}

#[tokio::test]
async fn only_what_was_said_is_read_and_permission_is_refused() {
    let (mut app, load) = reading().await;
    app.say("user_message_chunk", "直し").await;
    app.say("user_message_chunk", "て").await;
    app.say("agent_thought_chunk", "考え中").await;
    app.say("agent_message_chunk", "見ます。").await;
    app.hear("other", json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"別の会話"}})).await;
    app.hear("one", json!({"sessionUpdate":"tool_call","toolCallId":"1","title":"秘密のファイル"})).await;
    app.hear("one", json!({"sessionUpdate":"agent_message_chunk","content":{"type":"image","data":"x","mimeType":"image/png"}})).await;
    app.send(json!({"jsonrpc":"2.0","id":9,"method":"session/request_permission","params":{
        "sessionId":"one","toolCall":{"toolCallId":"1"},"options":[{"optionId":"y","name":"yes","kind":"allow_always"}]}})).await;
    let answer = app.receive().await;
    assert_eq!(answer["id"], 9);
    assert_eq!(answer["result"]["outcome"], json!({"outcome":"cancelled"}));
    app.say("agent_message_chunk", "直しました。").await;
    app.say("user_message_chunk", " \n").await;
    app.reply(&load, Value::Null).await;
    let text = app.end().await.unwrap();
    assert!(!text.truncated);
    assert_eq!(text.lines, [
        AcpLine { role: "user", text: "直して".into() },
        AcpLine { role: "assistant", text: "見ます。\n\n直しました。".into() },
    ]);
}

#[tokio::test]
async fn an_ai_that_keeps_the_past_to_itself_gives_no_lines_and_a_failed_load_is_an_error() {
    let (mut app, load) = reading().await;
    app.reply(&load, json!({})).await;
    assert_eq!(app.end().await, Ok(AcpSessionText { lines: vec![], truncated: false }));
    let (mut app, load) = reading().await;
    app.refuse(&load, -32603).await;
    assert_eq!(app.end().await, Err(ManageError::Failed));
}

#[test]
fn long_conversations_keep_the_recent_part() {
    let mut many = Transcript::default();
    for n in 0..2100 {
        many.add(if n % 2 == 0 { "user" } else { "assistant" }, &n.to_string());
    }
    let text = many.finish();
    assert_eq!((text.lines.len(), text.truncated), (2000, true));
    assert_eq!((text.lines[0].text.as_str(), text.lines[1999].text.as_str()), ("100", "2099"));

    let mut big = Transcript::default();
    for n in 0..8 {
        big.add(if n % 2 == 0 { "user" } else { "assistant" }, &format!("{n}{}", "あ".repeat(60_000)));
    }
    let text = big.finish();
    assert!(text.truncated && text.lines.iter().map(|l| l.text.len()).sum::<usize>() <= MAX_TEXT);
    assert!(text.lines.last().unwrap().text.starts_with('7'));

    let mut one = Transcript::default();
    for _ in 0..5 {
        one.add("assistant", &"あ".repeat(50_000));
    }
    one.add("assistant", "終わり");
    let text = one.finish();
    assert!(text.truncated && text.lines[0].text.len() <= MAX_LINE && text.lines[0].text.ends_with("終わり"));
}

#[test]
fn the_screen_and_the_conversation_start_the_same_cli() {
    let args = |provider| {
        let cmd = launch::command(provider, None).unwrap();
        cmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>().join(" ")
    };
    // Kiro の起動時に全操作の許可を与えない。
    assert!(!include_str!("../kiro.rs").contains("--trust-all-tools"));
    assert_eq!(["goose", "opencode", "codex-acp", "kiro", "kimi", "grok", "qwen"].map(args),
        ["acp", "acp", "", "acp", "acp", "--no-auto-update agent stdio", "--acp --exclude-tools agent --exclude-tools ask_user_question --exclude-tools monitor --exclude-tools cron_create --exclude-tools loop_wakeup --approval-mode default"]);
    let grok = launch::command("grok", Some("here")).unwrap();
    let off: Vec<_> = grok.as_std().get_envs().filter(|(k, _)| k.to_string_lossy().starts_with("GROK_")).collect();
    assert_eq!(off.len(), 4);
    assert!(off.iter().all(|(_, value)| *value == Some("0".as_ref())));
    assert_eq!(grok.as_std().get_current_dir(), Some(Path::new("here")));
    for name in ["", "claude", "codex", "gemini", "cursor", "ollama", "antigravity", "Grok"] {
        assert!(launch::command(name, None).is_none(), "{name}");
    }
}

#[test]
fn only_a_real_folder_is_used() {
    let folder = here();
    assert!(prepare("grok", &folder.to_string_lossy()).is_ok());
    for bad in ["", ".", "src", &folder.join("no-such-folder").to_string_lossy(), &folder.join("Cargo.toml").to_string_lossy()] {
        assert!(matches!(prepare("grok", bad), Err(ManageError::Failed)), "{bad}");
    }
    assert!(matches!(prepare("claude", &folder.to_string_lossy()), Err(ManageError::Unsupported)));
}

/// 時間切れでも普通の終わりでも、起動した物の子まで止まる。
/// 入力は試験が持ち続けるので、止めなければ終わらない。出力は、持っている物が全部止まると閉じる。
#[tokio::test]
async fn nothing_is_left_running() {
    for hang in [true, false] {
        #[cfg(windows)]
        let mut cmd = Command::new("cmd.exe");
        #[cfg(windows)]
        cmd.args(["/d", "/q", "/c", "cmd.exe", "/d", "/q", "/k"]);
        #[cfg(not(windows))]
        let mut cmd = Command::new("sh");
        #[cfg(not(windows))]
        cmd.args(["-c", "sh -c 'echo ready; sleep 60'; true"]);
        let (keep, mut kept) = tokio::sync::mpsc::unbounded_channel();
        let outcome = run(cmd, Duration::from_secs(3), |input, mut output| async move {
            // 子の子が動き出すまで待つ。
            output.read_u8().await.unwrap();
            keep.send((input, output)).unwrap();
            if hang {
                std::future::pending::<()>().await;
            }
            Ok(())
        })
        .await;
        assert_eq!(outcome, if hang { Err(ManageError::Timeout) } else { Ok(()) });
        let (_input, mut output) = kept.recv().await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), output.read_to_end(&mut Vec::new())).await.unwrap().unwrap();
    }
}

/// 入っている CLI で、一覧と読み込みだけを確かめる（依頼は送らない。題や本文は出さず、数だけ出す）。
/// `UNICREW_ACP_FOLDER=<作業フォルダ> cargo test installed_clis -- --ignored --nocapture`
#[tokio::test]
#[ignore = "入っている CLI とログインの状態に依存する診断用"]
async fn installed_clis() {
    let folder = std::env::var("UNICREW_ACP_FOLDER").expect("UNICREW_ACP_FOLDER");
    for provider in ["opencode", "grok", "kimi", "codex-acp", "kiro", "goose", "qwen"] {
        let started = std::time::Instant::now();
        let page = acp_sessions_list(provider.into(), folder.clone(), None).await;
        let took = started.elapsed().as_secs_f32();
        let page = match page {
            Ok(page) => page,
            Err(mark) => {
                println!("{provider}: {mark} {took:.1}s");
                continue;
            }
        };
        let dated = page.rows.iter().filter(|r| r.updated_at.is_some()).count();
        let titled = page.rows.iter().filter(|r| r.title.is_some()).count();
        println!("{provider}: rows={} dated={dated} titled={titled} more={} {took:.1}s", page.rows.len(), page.next_cursor.is_some());
        if let Some(first) = page.rows.into_iter().next() {
            let started = std::time::Instant::now();
            match acp_session_read(provider.into(), folder.clone(), first.id).await {
                Ok(text) => println!("  read: lines={} truncated={} {:.1}s", text.lines.len(), text.truncated, started.elapsed().as_secs_f32()),
                Err(mark) => println!("  read: {mark} {:.1}s", started.elapsed().as_secs_f32()),
            }
        }
    }
}

#[tokio::test]
async fn qwen_models_from_the_active_account_only() {
    let mut app=Peer::greet(|input,output|Box::pin(model_ids(input,output,here(),None,"qwen")),able()).await;
    let ask=app.receive().await;
    assert_eq!(ask["method"],"session/new");
    app.reply(&ask["id"],json!({"sessionId":"one","configOptions":[{"type":"select","id":"model",
        "currentValue":"qa-demo(openai)","options":[{"value":"qa-next(openai)"},{"value":"qa-next(qwen-oauth)"},
        {"value":"qa-next"},{"value":"sk-test(openai)"},{"value":"qa-next(unknown)"},{"value":"qa(openai)(openai)"}]}]})).await;
    assert_eq!(app.end().await.unwrap(),["qa-demo(openai)","qa-next(openai)"]);
}

#[tokio::test]
async fn only_cursor_uses_the_advertised_cursor_login_for_models() {
    for (provider,method,decline) in [
        ("cursor","cursor_login",true), ("cursor","cursor_login",false),
        ("cursor","unknown",false), ("kiro","cursor_login",false),
    ] {
        let mut app=Peer::greet_as(move |input,output|Box::pin(model_ids(input,output,here(),None,provider)),able(),method).await;
        if provider=="cursor" && method=="cursor_login" {
            let auth=app.receive().await;
            assert_eq!(auth["method"],"authenticate");
            assert_eq!(auth["params"],json!({"methodId":"cursor_login"}));
            if decline {
                app.refuse(&auth["id"],-32000).await;
                assert!(matches!(app.end().await,Err(ManageError::LoginNeeded)));
                continue;
            }
            app.reply(&auth["id"],json!({})).await;
        }
        let ask=app.receive().await;
        assert_eq!(ask["method"],"session/new");
        app.reply(&ask["id"],json!({"sessionId":"one","models":{"currentModelId":"qa",
            "availableModels":[{"modelId":"qa"},{"modelId":"qb"}]}})).await;
        assert_eq!(app.end().await.unwrap(),["qa","qb"]);
    }
}

#[tokio::test]
async fn cursor_waiting_for_login_does_not_open_a_session() {
    let mut app=Peer::greet_as(|input,output|Box::pin(model_ids(input,output,here(),None,"cursor")),able(),"cursor_login").await;
    assert_eq!(app.receive().await["method"],"authenticate");
    assert!(matches!(app.end().await,Err(ManageError::LoginNeeded)));
}

#[tokio::test]
async fn asking_for_models_opens_only_an_empty_session() {
    let mut app=Peer::greet(|input,output|Box::pin(model_ids(input,output,here(),None,"goose")),able()).await;
    let ask=app.receive().await;
    assert_eq!(ask["method"],"session/new");
    assert_eq!(ask["params"]["cwd"],json!(here()));
    assert!(ask["params"]["mcpServers"].as_array().is_none_or(Vec::is_empty));
    app.say("user_message_chunk", "見せない内容").await;
    app.reply(&ask["id"],json!({"sessionId":"one","configOptions":[{"type":"select","id":"model",
        "currentValue":"a","options":[{"value":"b","name":"secret title"},{"value":"a"}]}]})).await;
    assert_eq!(app.end().await.unwrap(),["a","b"]);
}

#[tokio::test]
#[ignore = "導入済み CLI で空の試験用会話を開く。AI に依頼は送らない"]
async fn installed_candidate_counts() {
    let folder=tempfile::tempdir().unwrap();
    let allowed=["opencode","grok","kimi","codex-acp","kiro","goose","qwen","gemini","cursor","antigravity"];
    let chosen=std::env::var("UNICREW_PROBE_PROVIDERS").expect("UNICREW_PROBE_PROVIDERS");
    for provider in chosen.split(',') {
        assert!(allowed.contains(&provider));
        let started=std::time::Instant::now();
        let result=agent_named_models(provider.into(),folder.path().to_str().unwrap().into()).await;
        let elapsed=started.elapsed().as_millis();
        match result {
            Ok(ids)=>{
                assert!(ids.iter().all(|id|super::super::models::valid_choice(id,provider=="qwen")));
                println!("{provider} candidates={} {elapsed}ms",ids.len());
            }
            Err(mark)=>println!("{provider} status={mark} {elapsed}ms"),
        }
    }
}

#[tokio::test]
async fn agy_checks_personal_login_and_choices_without_a_prompt() {
    for method in ["gemini-api-key","oauth-personal"] {
        for mismatch in [false,true] {
            let mut app=Peer::greet_as(|input,output|Box::pin(agy_choices(input,output,here(),Some("b".into()),crate::providers::antigravity::AUTH_METHOD)),able(),method).await;
            if method!="oauth-personal" {
                assert!(matches!(app.end().await,Err(ManageError::Unsupported)));
                continue;
            }
            let auth=app.receive().await;
            assert_eq!(auth["method"],"authenticate");
            assert_eq!(auth["params"]["methodId"],"oauth-personal");
            app.reply(&auth["id"],json!({})).await;
            let new=app.receive().await;
            assert_eq!(new["method"],"session/new");
            app.reply(&new["id"],json!({"sessionId":"empty","configOptions":[
                {"id":"model","type":"select","currentValue":"a","options":[{"value":"a"},{"value":"b"}]},
                {"id":"thought_level","type":"select","currentValue":"low","options":[{"value":"low"}]}
            ]})).await;
            let change=app.receive().await;
            assert_eq!(change["method"],"session/set_config_option");
            assert_eq!(change["params"],json!({"configId":"model","value":"b","sessionId":"empty"}));
            app.reply(&change["id"],json!({"configOptions":[
                {"id":"model","type":"select","currentValue":if mismatch {"a"} else {"b"}},
                {"id":"thought_level","type":"select","currentValue":"high","options":[{"value":"high"},{"value":"max"}]}
            ]})).await;
            if mismatch {assert!(matches!(app.end().await,Err(ManageError::Failed)))}
            else {assert_eq!(app.end().await.unwrap(),["high","max"])}
        }
    }
}

#[tokio::test]
async fn level_list_follows_model_selection_without_switching_the_connection() {
    for (provider,field) in [("codex-acp","reasoning_effort"),("goose","thinking_effort")] {
        for changed in [false,true] {
            let mut app=Peer::greet(move |input,output|Box::pin(levels_for(input,output,here(),Some("next".into()),provider,None)),able()).await;
            let first=app.receive().await;
            assert_eq!(first["method"],"session/new");
            let mut reply=json!({"sessionId":"qa","configOptions":[
                {"type":"select","id":"provider","currentValue":"here"},
                {"type":"select","id":"model","currentValue":"first","options":[{"value":"first"},{"value":"next"}]},
                {"type":"select","id":field,"currentValue":"low","options":[{"value":"low"}]}
            ]});
            app.reply(&first["id"],reply.clone()).await;
            let next=app.receive().await;
            assert_eq!(next["method"],"session/set_config_option");
            assert_eq!(next["params"],json!({"sessionId":"qa","configId":"model","value":"next"}));
            reply["configOptions"][1]["currentValue"]=json!("next");
            reply["configOptions"][2]["options"]=json!([{"value":"medium"},{"value":"high"},{"value":"unknown"}]);
            if changed {reply["configOptions"][0]["currentValue"]=json!("elsewhere")}
            app.reply(&next["id"],reply).await;
            if changed {assert!(matches!(app.end().await,Err(ManageError::Failed)))}
            else {assert_eq!(app.end().await.unwrap(),["medium","high"])}
        }
    }
}
