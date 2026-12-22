//! 端末上で ACP の相手を再現する。実際の AI や利用者のファイルには接続しない。

use super::{run_session, Model, PermissionBroker, SessionOpen};
use crate::providers::types::NormalizedEvent;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream};
use tokio::sync::mpsc;
use tokio::time::{timeout, Duration};

struct Peer {
    wire: BufReader<DuplexStream>,
    prompts: mpsc::UnboundedSender<String>,
    output: mpsc::UnboundedReceiver<NormalizedEvent>,
    broker: PermissionBroker,
    task: tokio::task::JoinHandle<agent_client_protocol::Result<()>>,
    /// PC の中の AI で開いたか。会話の番号に、その印が付く。
    on_this_pc: bool,
}

impl Peer {
    async fn receive(&mut self) -> Value {
        let mut line = String::new();
        assert!(
            self.wire.read_line(&mut line).await.unwrap() > 0,
            "要求が来る前に接続が終了した"
        );
        serde_json::from_str(&line).unwrap()
    }
    async fn send(&mut self, packet: Value) {
        self.wire
            .get_mut()
            .write_all(format!("{packet}\n").as_bytes())
            .await
            .unwrap();
    }
    async fn reply(&mut self, id: &Value, value: Value) {
        self.send(json!({"jsonrpc":"2.0","id":id,"result":value}))
            .await;
    }
    async fn notify(&mut self, session: &str, update: Value) {
        self.send(json!({"jsonrpc":"2.0","method":"session/update",
            "params":{"sessionId":session,"update":update}}))
            .await;
    }
    async fn event(&mut self) -> Value {
        let event = serde_json::to_value(self.output.recv().await.unwrap()).unwrap();
        assert_eq!(event["session_id"], "conversation-1");
        event
    }
    async fn connect(provider: &'static str) -> Self {
        let mut app = Self::greet(provider, None, json!({})).await;
        let start = app.receive().await;
        app.same_folder(&start, "session/new");
        app.reply(&start["id"], json!({"sessionId":"remote"})).await;
        app
    }
    fn same_folder(&self, request: &Value, method: &str) {
        assert_eq!(request["method"], method);
        let dir = std::env::current_dir().unwrap().join("requested-folder");
        assert_eq!(request["params"]["cwd"], dir.to_string_lossy().as_ref());
    }
    /// initialize の返事まで進める。前の会話の番号と、相手が名乗る機能を選べる。
    async fn greet(provider: &'static str, resume: Option<&str>, capabilities: Value) -> Self {
        // ログインの方式を名乗る AI でも、頼まれていなければ確認を送らない（どの試験も次の要求の名前を確かめる）。
        let open = SessionOpen { resume: resume.map(str::to_owned), ..Default::default() };
        Self::hello(provider, open, capabilities, &["oauth-personal"]).await
    }
    async fn hello(provider: &'static str, open: SessionOpen, capabilities: Value, methods: &[&str]) -> Self {
        let (local, peer) = tokio::io::duplex(32768);
        let (input, output) = tokio::io::split(local);
        let (events, observed) = mpsc::unbounded_channel();
        let (prompts, receiver) = mpsc::unbounded_channel();
        let broker = PermissionBroker::new();
        let dir = std::env::current_dir().unwrap().join("requested-folder");
        let on_this_pc = matches!(open.model, Model::Local(_));
        let task = tokio::spawn(run_session(
            provider,
            Some(dir.to_string_lossy().into_owned()),
            "conversation-1".into(),
            events,
            broker.clone(),
            open,
            receiver,
            output,
            input,
        ));
        let mut app = Self {
            wire: BufReader::new(peer),
            prompts,
            output: observed,
            task,
            broker,
            on_this_pc,
        };
        let init = app.receive().await;
        assert_eq!(init["method"], "initialize");
        app.reply(
            &init["id"],
            json!({"protocolVersion":init["params"]["protocolVersion"],"agentCapabilities":capabilities,
                "agentInfo":{"name":provider,"version":"1.19.6"},
                "authMethods":methods.iter().map(|id| json!({"id":id,"name":id})).collect::<Vec<_>>()}),
        )
        .await;
        app
    }
    /// 個人の Google アカウントで始める。前の会話の番号も渡す。
    async fn personal(methods: &[&str]) -> Self {
        let open = SessionOpen { resume: Some("remote".into()), auth: Some("oauth-personal"), ..Default::default() };
        Self::hello("antigravity", open, json!({"loadSession":true}), methods).await
    }
    /// 印だけで終わったことを確かめる。会話の番号は知らせない（ログインした後に続きから始められる）。
    async fn refused(mut self, mark: &str) {
        let error = self.task.await.unwrap().unwrap_err();
        assert_eq!(error.data, Some(json!(mark)));
        assert!(matches!(self.output.recv().await, Some(NormalizedEvent::TurnEnded)));
        assert!(self.output.recv().await.is_none());
        // 断った後に、会話を作る要求を送っていない。
        assert_eq!(self.wire.read_line(&mut String::new()).await.unwrap(), 0);
    }
    /// 前の会話「remote」の読み込みを頼まれたところまで進める。
    async fn resume() -> (Self, Value) {
        Self::resume_with(Model::Any).await
    }
    async fn resume_with(model: Model) -> (Self, Value) {
        let open = SessionOpen { resume: Some("remote".into()), model, ..Default::default() };
        let mut app = Self::hello("opencode", open, json!({"loadSession":true}), &[]).await;
        let load = app.receive().await;
        app.same_folder(&load, "session/load");
        assert_eq!(load["params"]["sessionId"], "remote");
        (app, load["id"].clone())
    }
    async fn fail(&mut self, id: &Value) {
        self.send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32603,"message":"test"}}))
            .await;
    }
    /// モデルの切り替えを頼まれたことを確かめ、その番号を返す。
    async fn change(&mut self, session: &str, model: &str) -> Value {
        let ask = self.receive().await;
        assert_eq!(ask["method"], "session/set_config_option");
        assert_eq!(ask["params"], json!({"sessionId":session,"configId":"model","value":model}));
        ask["id"].clone()
    }
    /// 前の会話を使わずに新しい会話を作り、知らせ、依頼を新しい方だけに送ることを確かめる。
    async fn starts_over(mut self, reply: Value) {
        let start = self.receive().await;
        self.same_folder(&start, "session/new");
        self.reply(&start["id"], reply).await;
        self.lost().await;
        self.opened_with("remote-2").await;
        self.prompts.send("依頼".into()).unwrap();
        let request = self.receive().await;
        assert_eq!((&request["method"], &request["params"]["sessionId"]), (&json!("session/prompt"), &json!("remote-2")));
        self.complete(&request["id"], "end_turn").await;
        self.done().await;
    }
    async fn lost(&mut self) {
        assert_eq!(self.event().await, json!({"session_id":"conversation-1","kind":"resume_lost"}));
    }
    async fn opened_with(&mut self, number: &str) {
        let mut told = json!({"session_id":"conversation-1","kind":"cli_session_id","cli_session_id":number});
        if self.on_this_pc { told["on_this_pc"] = json!(true); }
        assert_eq!(self.event().await, told);
    }
    async fn prompt(&mut self, message: &str) -> Value {
        self.prompts.send(message.to_owned()).unwrap();
        let req = self.receive().await;
        assert_eq!(req["method"], "session/prompt");
        assert_eq!(req["params"]["sessionId"], "remote");
        assert_eq!(
            req["params"]["prompt"],
            json!([{"type":"text","text":message}])
        );
        req["id"].clone()
    }
    async fn complete(&mut self, id: &Value, reason: &str) -> Value {
        // この古い欄の数字は意図的に大きくして、集計への混入も検出する。
        self.reply(
            id,
            json!({
                "stopReason": reason,
                "usage": {"inputTokens":9000,"outputTokens":1000,"totalTokens":10000}
            }),
        )
        .await;
        let result = self.event().await;
        assert_eq!(result["kind"], "result");
        result
    }
    async fn done(mut self) {
        drop(self.prompts);
        self.task.await.unwrap().unwrap();
        assert!(matches!(self.output.recv().await, Some(NormalizedEvent::TurnEnded)));
        assert!(self.output.recv().await.is_none(), "返信や完了の重複");
        assert_eq!(
            self.wire.read_line(&mut String::new()).await.unwrap(),
            0,
            "要求の重複"
        );
    }
}

fn totals(input: u64, output: u64, dollars: f64) -> Value {
    json!({"sessionUpdate":"usage_update","used":12,"size":65536,
        "cost":{"currency":"USD","amount":dollars},
        "cumulativeUsage":{"totalTokens":input+output,"inputTokens":input,"outputTokens":output,
             "cachedReadTokens":1,"thoughtTokens":1}})
}

fn permit(session: &str) -> Value {
    json!({"jsonrpc":"2.0","id":123,"method":"session/request_permission","params":{
        "sessionId":session,"toolCall":{"toolCallId":"1","title":"試験の予定を確認","rawInput":{"day":12}},
        "options":[{"optionId":"y","name":"yes","kind":"allow_once"},{"optionId":"n","name":"no","kind":"reject_once"}]}})
}

#[tokio::test]
async fn one_connection_two_replies_and_permission() {
    timeout(Duration::from_secs(6), async {
        for provider in ["goose", "opencode", "kimi", "kiro", "grok", "codex-acp", "qwen"] {
            two_replies(provider).await;
        }
    })
    .await
    .unwrap();
}

async fn two_replies(provider: &'static str) {
    let mut app = Peer::connect(provider).await;
    let first = app.prompt("1行目\n2行目").await;
    app.notify(
        "remote",
        json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"はい"}}),
    )
    .await;
    let msg = app.event().await;
    assert_eq!(msg["kind"], "assistant_text");
    assert_eq!(msg["text"], "はい");
    app.notify("remote", totals(2, 1, 0.25)).await;
    app.send(permit("remote")).await;
    let ask = app.event().await;
    assert_eq!(ask["kind"], "permission_request");
    assert!(ask["request_id"]
        .as_str()
        .unwrap()
        .starts_with(&format!("{provider}-perm-")));
    assert_eq!(ask["tool_name"], "試験の予定を確認");
    assert_eq!(ask["input"], json!({"day":12}));
    assert!(
        app.broker
            .complete(ask["request_id"].as_str().unwrap(), "deny")
            .await
    );
    let answer = app.receive().await;
    assert_eq!(answer["id"], 123);
    assert_eq!(answer["result"]["outcome"]["optionId"], "n");
    app.notify("remote", totals(10, 2, 0.5)).await;
    app.notify("remote", totals(10, 2, 0.5)).await;
    let end = app.complete(&first, "end_turn").await;
    assert_eq!(end["subtype"], "success");
    assert_eq!(end["usage"], json!({"input_tokens":10,"output_tokens":2}));
    assert_eq!(end["cost_usd"], 0.5);

    let second = app.prompt("次の依頼").await;
    app.notify("other", totals(2000, 800, 90.0)).await;
    app.notify(
        "other",
        json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"別の会話"}}),
    )
    .await;
    app.send(permit("other")).await;
    assert_eq!(
        app.receive().await["result"]["outcome"]["outcome"],
        "cancelled"
    );
    app.send(permit("remote")).await;
    let ask = app.event().await;
    assert!(
        app.broker
            .complete(ask["request_id"].as_str().unwrap(), "allow_once")
            .await
    );
    assert_eq!(app.receive().await["result"]["outcome"]["optionId"], "y");
    // 開始を知らせない AI でも、許可した道具は記録に残る。
    let used = app.event().await;
    assert_eq!((&used["kind"], &used["tool_use_id"], &used["tool_input"]), (&json!("tool_use"), &json!("1"), &json!({"day":12})));
    app.notify("remote", totals(13, 7, 0.625)).await;
    let end = app.complete(&second, "end_turn").await;
    assert_eq!(end["usage"], json!({"input_tokens":3,"output_tokens":5}));
    assert_eq!(end["cost_usd"], 0.125);
    app.done().await;
}

#[tokio::test]
async fn cursor_confirms_its_own_login_before_loading_any_session() {
    timeout(Duration::from_secs(6), async {
        for missing in [true,false] {
            let open = SessionOpen { resume:Some("remote".into()), ..Default::default() };
            let mut app=Peer::hello("cursor",open,json!({"loadSession":true}),&["key","cursor_login"]).await;
            let auth=app.receive().await;
            assert_eq!(auth["method"],"authenticate");
            assert_eq!(auth["params"],json!({"methodId":"cursor_login"}));
            if missing {
                app.send(json!({"jsonrpc":"2.0","id":auth["id"],"error":{"code":-32000,"message":"private"}})).await;
                app.refused("LOGIN_NEEDED").await;
            } else {
                app.reply(&auth["id"],json!({})).await;
                let load=app.receive().await;
                app.same_folder(&load,"session/load");
                app.reply(&load["id"],json!({})).await;
                app.opened_with("remote").await;
                let id=app.prompt("続き").await;
                app.complete(&id,"end_turn").await;
                app.done().await;
            }
        }
    }).await.unwrap();
}

#[tokio::test]
async fn the_requested_sign_in_is_confirmed_before_the_conversation_opens() {
    timeout(Duration::from_secs(8), async {
        let mut app = Peer::personal(&["gemini-api-key", "oauth-personal"]).await;
        let ask = app.receive().await;
        assert_eq!(ask["method"], "authenticate");
        assert_eq!(ask["params"], json!({"methodId":"oauth-personal"}));
        app.reply(&ask["id"], Value::Null).await;
        let load = app.receive().await;
        app.same_folder(&load, "session/load");
        app.reply(&load["id"], Value::Null).await;
        app.opened_with("remote").await;
        let id = app.prompt("続き").await;
        app.complete(&id, "end_turn").await;
        app.done().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn another_sign_in_is_never_chosen_instead() {
    timeout(Duration::from_secs(5), async {
        for offered in [&[][..], &["gemini-api-key"], &["oauth-business", "agent-platform"]] {
            Peer::personal(offered).await.refused("AUTH_METHOD_MISSING").await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_missing_sign_in_stops_with_one_mark() {
    timeout(Duration::from_secs(10), async {
        for error in [
            json!({"code":-32000,"message":"Authentication required"}),
            json!({"code":-32603,"message":"No browser is available here. Run agy login."}),
        ] {
            let mut app = Peer::personal(&["oauth-personal"]).await;
            let ask = app.receive().await;
            app.send(json!({"jsonrpc":"2.0","id":ask["id"],"error":error})).await;
            app.refused("LOGIN_NEEDED").await;
        }
        // 返事が来ない＝相手がログインの操作を待っている。
        let mut app = Peer::personal(&["oauth-personal"]).await;
        app.receive().await;
        app.refused("LOGIN_NEEDED").await;
        // 確認は通ったのに、会話を作るときに断られた。
        let open = SessionOpen { auth: Some("oauth-personal"), ..Default::default() };
        let mut app = Peer::hello("antigravity", open, json!({}), &["oauth-personal"]).await;
        let ask = app.receive().await;
        app.reply(&ask["id"], json!({})).await;
        let start = app.receive().await;
        app.send(json!({"jsonrpc":"2.0","id":start["id"],"error":{"code":-32000,"message":"x"}})).await;
        app.refused("LOGIN_NEEDED").await;
        // ログインの方式を頼んでいない AI でも、会話を作るときと依頼のときに見分ける。
        let mut app = Peer::greet("kimi", None, json!({})).await;
        let start = app.receive().await;
        app.send(json!({"jsonrpc":"2.0","id":start["id"],"error":{"code":-32000,"message":"x"}})).await;
        app.refused("LOGIN_NEEDED").await;
        let mut app = Peer::connect("kimi").await;
        let request = app.prompt("こんにちは").await;
        app.send(json!({"jsonrpc":"2.0","id":request,"error":{"code":-32000,"message":"x"}})).await;
        app.refused("LOGIN_NEEDED").await;
        // ほかの失敗は、未ログインと言わない。
        let mut app = Peer::personal(&["oauth-personal"]).await;
        let ask = app.receive().await;
        app.fail(&ask["id"]).await;
        let error = app.task.await.unwrap().unwrap_err();
        assert_ne!(error.data, Some(json!("LOGIN_NEEDED")));
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn malformed_message_is_not_a_completed_reply() {
    timeout(Duration::from_secs(5), async {
        let mut app = Peer::connect("goose").await;
        let id = app.prompt("一部が不明").await;
        app.notify(
            "remote",
            json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text"}}),
        )
        .await;
        app.notify("remote", totals(5, 1, 0.125)).await;
        let bad = app.complete(&id, "end_turn").await;
        assert_eq!(bad["subtype"], "error_incomplete");
        assert_eq!(bad["cost_usd"], 0.125);
        let id = app.prompt("別の依頼").await;
        app.notify("remote", json!({"sessionUpdate":"new_optional_detail"}))
            .await;
        assert_eq!(app.complete(&id, "end_turn").await["subtype"], "success");
        app.done().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_lost_connection_ends_the_reply_even_with_a_request_waiting() {
    timeout(Duration::from_secs(5), async {
        let mut app = Peer::connect("goose").await;
        app.prompt("途中で切れる").await;
        app.prompts.send("待っている依頼".into()).unwrap();
        drop(app.wire);
        assert!(app.task.await.unwrap().is_err());
        let mut seen = Vec::new();
        while let Some(event) = app.output.recv().await {
            seen.push(event);
        }
        assert!(matches!(seen.last(), Some(NormalizedEvent::TurnEnded)), "{seen:?}");

        // 返事と同時に出力が終わったら、届いた返事は成功のまま。合間の終了は失敗にしない。
        let mut app = Peer::connect("goose").await;
        let id = app.prompt("最後の返事").await;
        app.reply(&id, json!({"stopReason":"end_turn"})).await;
        drop(app.wire);
        assert!(app.task.await.unwrap().is_ok());
        let last = serde_json::to_value(app.output.recv().await.unwrap()).unwrap();
        assert_eq!(last["subtype"], "success");
        assert!(matches!(app.output.recv().await, Some(NormalizedEvent::TurnEnded)));
        assert!(app.output.recv().await.is_none());

        // 準備（initialize）の途中で切れたときは Result が出ない。
        let (local, peer) = tokio::io::duplex(1024);
        let (input, output) = tokio::io::split(local);
        let (events, mut observed) = mpsc::unbounded_channel();
        let (prompts, receiver) = mpsc::unbounded_channel();
        prompts.send("最初の依頼".into()).unwrap();
        drop(peer);
        let outcome = run_session("goose", None, "conversation-1".into(), events, PermissionBroker::new(),
            SessionOpen::default(), receiver, output, input).await;
        assert!(outcome.is_err());
        assert!(matches!(observed.recv().await, Some(NormalizedEvent::TurnEnded)));
        assert!(observed.recv().await.is_none());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn cancelled_empty_and_new_connection() {
    timeout(Duration::from_secs(5), async {
        let mut app = Peer::connect("opencode").await;
        let first = app.prompt("途中").await;
        app.notify("remote", totals(3, 2, 0.25)).await;
        let end = app.complete(&first, "cancelled").await;
        assert_eq!(end["subtype"], "interrupted");
        assert_eq!(end["cost_usd"], 0.25);
        let second = app.prompt("空欄").await;
        app.notify(
            "remote",
            json!({"sessionUpdate":"usage_update","used":33000,"size":60000}),
        )
        .await;
        let end = app.complete(&second, "end_turn").await;
        assert_eq!(
            end,
            json!({"session_id":"conversation-1","kind":"result","subtype":"success"})
        );
        let third = app.prompt("再計測").await;
        app.notify("remote", totals(70, 80, 9.0)).await;
        let end = app.complete(&third, "end_turn").await;
        assert!(end.get("usage").is_none() && end.get("cost_usd").is_none());
        let fourth = app.prompt("もう一度").await;
        app.notify("remote", totals(72, 81, 9.125)).await;
        assert_eq!(
            app.complete(&fourth, "end_turn").await["usage"],
            json!({"input_tokens":2,"output_tokens":1})
        );
        app.done().await;
        // ローカルと相手の番号を再使用しても接続前の累計を引き継がない。
        let mut app = Peer::connect("opencode").await;
        let first = app.prompt("別の接続").await;
        app.notify("remote", totals(1, 1, 0.125)).await;
        let end = app.complete(&first, "end_turn").await;
        assert_eq!(end["usage"], json!({"input_tokens":1,"output_tokens":1}));
        assert_eq!(end["cost_usd"], 0.125);
        app.done().await;
    })
    .await
    .unwrap();
}

#[test]
fn only_observed_cumulative_totals_are_counted() {
    use super::usage::Meter;
    let mut usage = Meter::fresh();
    usage.begin();
    usage.observe(&json!({"used":222,"size":350,"cumulativeUsage":{"totalTokens":20}}));
    assert_eq!(usage.finish(), (Some(json!({"unsplit_tokens":20})), None));
    usage.begin();
    usage.observe(&json!({"used":33,"size":350,"cumulativeUsage":{"totalTokens":29},"cost":{"currency":"USD","amount":7}}));
    // 文脈の短縮では累計は減らない。欠落後、最初に来た金額は差を取る起点だけに使う。
    assert_eq!(usage.finish(), (Some(json!({"unsplit_tokens":9})), None));
    usage.begin();
    usage.observe(&totals(30, 4, 7.5));
    usage.observe(&json!({"used":1,"size":350}));
    assert_eq!(
        usage.finish(),
        (Some(json!({"unsplit_tokens":5})), Some(0.5))
    );
    usage.begin();
    usage.observe(&totals(31, 5, 7.75));
    assert_eq!(
        usage.finish(),
        (
            Some(json!({"input_tokens":1,"output_tokens":1})),
            Some(0.25)
        )
    );
    usage.begin();
    usage.observe(&totals(1, 1, 0.5));
    assert_eq!(usage.finish(), (None, None));
    usage.begin();
    usage.observe(&totals(2, 3, 0.625));
    assert_eq!(
        usage.finish(),
        (
            Some(json!({"input_tokens":1,"output_tokens":2})),
            Some(0.125)
        )
    );
}

#[test]
fn missing_currency_changed_unit_negative_or_malformed_values_do_not_become_prices() {
    for cost in [
        json!(null),
        json!({"currency":"EUR","amount":20}),
        json!({"amount":10}),
        json!({"currency":"USD","amount":-1}),
        json!({"currency":"USD","amount":"10"}),
    ] {
        let mut meter = super::usage::Meter::fresh();
        meter.begin();
        meter.observe(&json!({"used":1,"size":2,"cost":cost,"cumulativeUsage":{"totalTokens":12}}));
        assert_eq!(meter.finish(), (Some(json!({"unsplit_tokens":12})), None));
        meter.begin();
        meter.observe(&totals(12, 1, 14.0));
        assert_eq!(meter.finish(), (Some(json!({"unsplit_tokens":1})), None));
    }
    for bad in [
        json!(null),
        json!({}),
        json!({"totalTokens":-1}),
        json!({"totalTokens":12.5}),
        json!({"totalTokens":7,"inputTokens":6,"outputTokens":3}),
        json!({"totalTokens":9007199254740992u64}),
    ] {
        let mut meter = super::usage::Meter::fresh();
        meter.begin();
        meter.observe(&totals(1, 1, 0.5));
        meter.observe(&json!({"used":2,"size":500,"cumulativeUsage":bad}));
        assert_eq!(meter.finish(), (None, Some(0.5)));
    }
}

#[test]
fn a_single_decision_cannot_select_a_permanent_grant_by_default() {
    use agent_client_protocol::schema::{RequestPermissionOutcome, RequestPermissionRequest};
    let mut event = permit("remote");
    event["params"]["options"] =
        json!([{"optionId":"permanent","name":"Always","kind":"allow_always"}]);
    let request: RequestPermissionRequest =
        serde_json::from_value(event["params"].clone()).unwrap();
    for decision in ["deny", "allow_once", "unknown"] {
        assert!(matches!(
            super::select_outcome_for_decision(&request, decision),
            RequestPermissionOutcome::Cancelled
        ));
    }
}

/// 計画では、読む・探すだけを通し、書き換え・コマンド・外部の道具・計画の終了は画面に聞かずに断る。
#[tokio::test]
async fn a_plan_only_reads() {
    timeout(Duration::from_secs(12), async {
        for provider in ["opencode", "goose", "kimi", "kiro", "grok", "codex-acp", "qwen", "antigravity"] {
            let open = SessionOpen { ask: true, read_only: true, ..Default::default() };
            let mut app = Peer::hello(provider, open, json!({}), &[]).await;
            let start = app.receive().await;
            app.reply(&start["id"], json!({"sessionId":"remote"})).await;
            let turn = app.prompt("note.txt の要点を整理してください").await;
            for (kind, title, expected) in [
                ("read", "note.txt", "y"), ("search", "要点", "y"), ("edit", "note.txt", "n"), ("delete", "note.txt", "n"),
                ("move", "note.txt", "n"), ("execute", "echo x > note.txt", "n"), ("other", "save", "n"),
                ("switch_mode", "Exit plan", "n"), ("read", "mcp__memo__update", "n"),
            ] {
                let mut ask = permit("remote");
                ask["params"]["toolCall"] = json!({"toolCallId":"1","title":title,"kind":kind,"rawInput":{"path":"note.txt"}});
                if title.starts_with("mcp__") { ask["params"]["toolCall"]["_meta"] = json!({"toolName":title}); }
                app.send(ask).await;
                let reply = app.receive().await;
                assert_eq!(reply["result"]["outcome"], json!({"outcome":"selected","optionId":expected}), "{provider} {kind}");
            }
            app.complete(&turn, "end_turn").await;
            while let Ok(event) = app.output.try_recv() {
                assert_ne!(serde_json::to_value(event).unwrap()["kind"], "permission_request", "{provider}");
            }
        }
    })
    .await
    .unwrap();
}

const AWAY_NOTICE: &str = "AWAY";

/// 試験用の、外へ送る許しの置き場。kept は残っている印。era は、この PC の AI で動く（forget）たびに進む世代。
#[derive(Clone, Default)]
struct Permit {
    kept: std::sync::Arc<std::sync::atomic::AtomicBool>,
    era: std::sync::Arc<std::sync::atomic::AtomicU64>,
}

impl Permit {
    fn leaving(&self) -> super::conversation::Leaving {
        use std::sync::atomic::Ordering::SeqCst;
        let [seen, at, keep, clear] = [(); 4].map(|()| self.clone());
        super::conversation::Leaving {
            agreed: Box::new(move || seen.kept.load(SeqCst)),
            era: Box::new(move || at.era.load(SeqCst)),
            agree: Box::new(move |asked| if keep.era.load(SeqCst) == asked { keep.kept.store(true, SeqCst) }),
            forget: Box::new(move || {
                clear.era.fetch_add(1, SeqCst);
                clear.kept.store(false, SeqCst);
            }),
        }
    }
}

/// 外の AI へは、許されるまで一文字も送らない。断られたら次の依頼でまた聞き、許した依頼の返事が終わった後は聞かない。
#[tokio::test]
async fn nothing_leaves_this_pc_before_the_user_agrees() {
    use std::sync::atomic::Ordering;
    timeout(Duration::from_secs(10), async {
        let permit = Permit::default();
        let agreed = permit.kept.clone();
        let open = SessionOpen { notice: Some(AWAY_NOTICE), leaving: Some(permit.leaving()), ..Default::default() };
        let mut app = Peer::hello("opencode", open, json!({"loadSession":true}), &[]).await;
        let start = app.receive().await;
        app.reply(&start["id"], using(CLOUD)).await;
        app.on_this_pc = false;
        app.opened_with("remote-2").await;
        app.prompts.send("送らない依頼".into()).unwrap();
        for (answer, sent) in [("deny", false), ("allow_once", true)] {
            if sent { app.prompts.send("送る依頼".into()).unwrap(); }
            let asked = app.event().await;
            assert_eq!((&asked["kind"], &asked["tool_name"]), (&json!("permission_request"), &json!(AWAY_NOTICE)));
            assert!(!agreed.load(Ordering::SeqCst));
            assert!(app.broker.complete(asked["request_id"].as_str().unwrap(), answer).await);
            if !sent { assert_eq!(app.event().await["subtype"], "interrupted"); }
        }
        assert_eq!(app.event().await["kind"], "notice");
        let request = app.receive().await;
        assert!(request["params"]["prompt"].to_string().contains("送る依頼"), "断った依頼は送らない");
        assert!(!agreed.load(Ordering::SeqCst), "返事が終わるまでは、この依頼だけの許し");
        app.complete(&request["id"], "end_turn").await;
        assert!(agreed.load(Ordering::SeqCst));
        app.prompts.send("次の依頼".into()).unwrap();
        let next = app.receive().await;
        assert_eq!(next["method"], "session/prompt");
        app.complete(&next["id"], "end_turn").await;
        // ほかの会話がこの PC の AI で動いたら、つないだままの会話でもまた聞く。
        agreed.store(false, Ordering::SeqCst);
        app.prompts.send("もう一度聞く依頼".into()).unwrap();
        let asked = app.event().await;
        assert_eq!(asked["kind"], "permission_request");
        assert!(app.broker.complete(asked["request_id"].as_str().unwrap(), "deny").await);
        assert_eq!(app.event().await["subtype"], "interrupted");
        app.done().await;
    })
    .await
    .unwrap();
}

/// 第7回 監査 R7-1：答える AI の名前が ollama/ でも、設定の接続先が別の PC（away）なら外。送る前に聞く。
#[tokio::test]
async fn an_ollama_on_another_pc_asks_before_anything_leaves() {
    timeout(Duration::from_secs(10), async {
        let permit = Permit::default();
        let open = SessionOpen {
            notice: Some(AWAY_NOTICE), notice_host: Some("192.168.1.50".into()), leaving: Some(permit.leaving()), away: vec!["ollama"], ..Default::default()
        };
        let mut app = Peer::hello("opencode", open, json!({"loadSession":true}), &[]).await;
        let start = app.receive().await;
        app.reply(&start["id"], using(HERE)).await;
        app.on_this_pc = false;
        app.opened_with("remote-2").await;
        app.prompts.send("別の PC へ行く依頼".into()).unwrap();
        let asked = app.event().await;
        assert_eq!((&asked["kind"], &asked["tool_name"]), (&json!("permission_request"), &json!(AWAY_NOTICE)));
        // 第8回 監査 R8-1：送り先の PC のホスト名を確認に添える
        assert_eq!(asked["input"], json!({ "host": "192.168.1.50" }));
        assert!(app.broker.complete(asked["request_id"].as_str().unwrap(), "deny").await);
        assert_eq!(app.event().await["subtype"], "interrupted");
        app.done().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn an_agent_that_ends_while_asking_to_leave_fails_and_takes_no_late_answer() {
    use std::sync::atomic::Ordering;
    timeout(Duration::from_secs(10), async {
        let permit = Permit::default();
        let agreed = permit.kept.clone();
        let open = SessionOpen { notice: Some(AWAY_NOTICE), leaving: Some(permit.leaving()), ..Default::default() };
        let mut app = Peer::hello("opencode", open, json!({"loadSession":true}), &[]).await;
        let start = app.receive().await;
        app.reply(&start["id"], using(CLOUD)).await;
        app.on_this_pc = false;
        app.opened_with("remote-2").await;
        app.prompts.send("送っていない依頼".into()).unwrap();
        let asked = app.event().await;
        assert_eq!((&asked["kind"], &asked["tool_name"]), (&json!("permission_request"), &json!(AWAY_NOTICE)));
        let id = asked["request_id"].as_str().unwrap().to_owned();
        assert!(id.starts_with(PermissionBroker::LEAVE_ASK), "{id}");
        // 答えを待っている間に AI が終わった。返事の合間の終わりとは扱わず、失敗として返す（画面が答えを待ち続けない）。
        drop(app.wire);
        // AI が終わったと分かったら、その確認はそこで無効。残りの出力を待つ時間（LAST_WORDS）の中で届いた答えも受け取らない。
        tokio::time::sleep(super::conversation::LAST_WORDS / 5).await;
        assert!(!app.broker.deliver(&id, "allow_once").await, "終わったあとの答えで送り始めない");
        assert!(app.task.await.unwrap().is_err(), "聞いている途中の終了を、ふつうの終わりにしない");
        assert!(matches!(app.output.recv().await, Some(NormalizedEvent::TurnEnded)));
        assert!(app.output.recv().await.is_none(), "依頼の結果は出さない");
        // あとから許しても、届いたことにしない。許した印も付けない。
        assert!(!app.broker.deliver(&id, "allow_once").await);
        assert!(!app.broker.deliver(&id, "allow_once").await);
        assert!(!agreed.load(Ordering::SeqCst));
    })
    .await
    .unwrap();
}

/// 許した依頼の返事を受け取る前に AI が終わったら、許した印を残さない（次の依頼でまた聞く）。
#[tokio::test]
async fn an_agreement_does_not_stay_when_the_agent_never_takes_the_request() {
    use std::sync::atomic::Ordering;
    timeout(Duration::from_secs(10), async {
        // late＝AI が終わった直後（終わりの処理より前）に答える。false＝答えたあと、依頼を受け取った AI が返事をせずに終わる。
        for late in [false, true] {
            let permit = Permit::default();
            let agreed = permit.kept.clone();
            let open = SessionOpen { notice: Some(AWAY_NOTICE), leaving: Some(permit.leaving()), ..Default::default() };
            let mut app = Peer::hello("opencode", open, json!({"loadSession":true}), &[]).await;
            let start = app.receive().await;
            app.reply(&start["id"], using(CLOUD)).await;
            app.on_this_pc = false;
            app.opened_with("remote-2").await;
            app.prompts.send("受け取られない依頼".into()).unwrap();
            let asked = app.event().await;
            let id = asked["request_id"].as_str().unwrap().to_owned();
            if late {
                drop(app.wire);
                // 届いても届かなくても、終わったあとに許した印は残らない。
                let _ = app.broker.deliver(&id, "allow_once").await;
            } else {
                assert!(app.broker.deliver(&id, "allow_once").await);
                assert_eq!(app.event().await["kind"], "notice");
                let request = app.receive().await;
                assert_eq!(request["method"], "session/prompt");
                drop(app.wire);
            }
            let _ = app.task.await.unwrap();
            assert!(!agreed.load(Ordering::SeqCst), "late={late}");
        }
    })
    .await
    .unwrap();
}

/// 外へ送る許しを得た会話を開き、許した依頼を AI が受け取ったところまで進める。返すのは、その依頼の番号。
async fn allowed(permit: &Permit) -> (Peer, Value) {
    let open = SessionOpen { notice: Some(AWAY_NOTICE), leaving: Some(permit.leaving()), ..Default::default() };
    let mut app = Peer::hello("opencode", open, json!({"loadSession":true}), &[]).await;
    let start = app.receive().await;
    app.reply(&start["id"], using(CLOUD)).await;
    app.on_this_pc = false;
    app.opened_with("remote-2").await;
    app.prompts.send("許した依頼".into()).unwrap();
    let asked = app.event().await;
    assert_eq!(asked["kind"], "permission_request");
    assert!(app.broker.complete(asked["request_id"].as_str().unwrap(), "allow_once").await);
    assert_eq!(app.event().await["kind"], "notice");
    let request = app.receive().await;
    assert_eq!(request["method"], "session/prompt");
    let id = request["id"].clone();
    (app, id)
}

/// 許しをこの PC に残すのは、許した依頼の返事が終わりまで届いたときだけ。中止・断り・上限で終わった依頼の許しは残さず、次の依頼でまた聞く。
#[tokio::test]
async fn an_agreement_stays_only_after_the_whole_answer() {
    use std::sync::atomic::Ordering::SeqCst;
    timeout(Duration::from_secs(10), async {
        for (reason, subtype, stays) in [("cancelled", "interrupted", false), ("refusal", "error_refusal", false),
            ("max_tokens", "error_limit", false), ("end_turn", "success", true)] {
            let permit = Permit::default();
            let (mut app, request) = allowed(&permit).await;
            assert_eq!(app.complete(&request, reason).await["subtype"], subtype);
            assert_eq!(permit.kept.load(SeqCst), stays, "{reason}");
            app.prompts.send("次の依頼".into()).unwrap();
            if stays {
                assert_eq!(app.receive().await["method"], "session/prompt", "{reason}");
            } else {
                assert_eq!(app.event().await["kind"], "permission_request", "{reason}");
            }
        }
    })
    .await
    .unwrap();
}

/// 返事を待つ間にこの PC の AI で動いたら、その前に得た許しは残さない。失敗した会話は、ほかの会話が残した許しを消さない。
#[tokio::test]
async fn an_agreement_follows_the_latest_use_and_leaves_others_alone() {
    use std::sync::atomic::Ordering::SeqCst;
    timeout(Duration::from_secs(10), async {
        // 返事の途中で、ほかの会話がこの PC の AI で動いた
        let permit = Permit::default();
        let (mut app, request) = allowed(&permit).await;
        (permit.leaving().forget)();
        assert_eq!(app.complete(&request, "end_turn").await["subtype"], "success");
        assert!(!permit.kept.load(SeqCst), "古い確認の許しを、あとから残さない");

        // 2つの会話が同時に聞いて、どちらも許された。片方が終わりまで返し、もう片方は途中で切れた
        let permit = Permit::default();
        let (broken, _) = allowed(&permit).await;
        let (mut fine, request) = allowed(&permit).await;
        assert_eq!(fine.complete(&request, "end_turn").await["subtype"], "success");
        assert!(permit.kept.load(SeqCst));
        drop(broken.wire);
        let _ = broken.task.await.unwrap();
        assert!(permit.kept.load(SeqCst), "切れた会話が、終わりまで返した会話の許しを消さない");
    })
    .await
    .unwrap();
}

/// この PC の中だけで話した（かもしれない）会話「remote」の続きを頼む。checked は、記録で外の AI が答えていたか（None なら調べないはず）。
/// verified は、送り先が PC の中だと確かめてあるか（UNICREW が書いた PC の中の設定のまま動く時だけ）。
async fn kept(model: Model, checked: Option<bool>, verified: bool) -> (Peer, Value) {
    let open = SessionOpen {
        resume: Some("remote".into()),
        model,
        verified_here: verified,
        may_leave: Some(Box::pin(async move { checked.expect("調べない") })),
        notice: Some(AWAY_NOTICE),
        ..Default::default()
    };
    let mut app = Peer::hello("opencode", open, json!({"loadSession":true}), &[]).await;
    app.prompts.send("待っている依頼".into()).unwrap();
    let load = app.receive().await;
    app.same_folder(&load, "session/load");
    (app, load["id"].clone())
}

/// 待っている依頼が、決まった会話だけに送られる。外の AI で動くときは、その前に1回だけ知らせる。
async fn answers_in(mut app: Peer, session: &str, here: bool) {
    app.on_this_pc = here;
    app.opened_with(session).await;
    for turn in 0..2 {
        if turn == 0 && !here {
            let told = app.event().await;
            assert_eq!((&told["kind"], &told["code"]), (&json!("notice"), &json!(AWAY_NOTICE)));
        }
        let request = app.receive().await;
        assert_eq!((&request["method"], &request["params"]["sessionId"]), (&json!("session/prompt"), &json!(session)));
        app.complete(&request["id"], "end_turn").await;
        if turn == 0 { app.prompts.send("次の依頼".into()).unwrap(); }
    }
    app.done().await;
}

#[tokio::test]
async fn a_conversation_kept_on_this_pc_is_not_handed_to_another_ai() {
    timeout(Duration::from_secs(10), async {
        // モデルを相手に任せた続き。名前が中の物でも、送り先を確かめていないので記録を調べる（第21回 監査 HIGH）。
        // 外の AI が答えていた会話だけ、そのまま続く。そうでなければ前の会話には送らない。
        for here in [HERE, "lmstudio/google/gemma"] {
            let (mut app, load) = kept(Model::Any, Some(true), false).await;
            app.reply(&load, using(here)).await;
            answers_in(app, "remote", true).await;
            let (mut app, load) = kept(Model::Any, Some(false), false).await;
            app.reply(&load, using(here)).await;
            let start = app.receive().await;
            app.same_folder(&start, "session/new");
            app.reply(&start["id"], using(here)).await;
            app.lost().await;
            answers_in(app, "remote-2", true).await;
        }
        // 設定で選んだ中の名前のモデル（接続先の URL は確かめられない）も、記録を調べる
        let (mut app, load) = kept(Model::Local(HERE.into()), Some(false), false).await;
        app.reply(&load, using(HERE)).await;
        let start = app.receive().await;
        app.same_folder(&start, "session/new");
        app.reply(&start["id"], using(HERE)).await;
        app.lost().await;
        answers_in(app, "remote-2", true).await;
        // 外の物か、分からない。外の AI が答えていた会話だけ、知らせて続ける。
        for reply in [using(CLOUD), using("ollama/glm-5:cloud"), Value::Null] {
            let (mut app, load) = kept(Model::Any, Some(true), false).await;
            app.reply(&load, reply.clone()).await;
            answers_in(app, "remote", false).await;

            // 確かめられなければ、前の会話には送らない。新しい会話も中の物で始まれば、外とは言わない。
            for (fresh, here) in [(CLOUD, false), (HERE, true)] {
                let (mut app, load) = kept(Model::Any, Some(false), false).await;
                app.reply(&load, reply.clone()).await;
                let start = app.receive().await;
                app.same_folder(&start, "session/new");
                app.reply(&start["id"], using(fresh)).await;
                app.lost().await;
                answers_in(app, "remote-2", here).await;
            }
        }
        // 外のモデルを選んでいるときは、会話が中の物のままでも、替えて続けない。
        for model in [Some(CLOUD.to_owned()), None] {
            let (mut app, load) = kept(Model::Chosen(model), Some(false), false).await;
            app.reply(&load, using(HERE)).await;
            let start = app.receive().await;
            app.same_folder(&start, "session/new");
            app.reply(&start["id"], using(CLOUD)).await;
            app.lost().await;
            answers_in(app, "remote-2", false).await;
        }
        // UNICREW が書いた中の設定のまま（確かめてある）なら、会話が外の物だったように見えても、調べずに替えて続ける。
        let (mut app, load) = kept(Model::Local(HERE.into()), None, true).await;
        app.reply(&load, using(CLOUD)).await;
        let ask = app.change("remote", HERE).await;
        app.reply(&ask, using(HERE)).await;
        answers_in(app, "remote", true).await;
    })
    .await
    .unwrap();
}

/// 印は予定ではなく、実際に答えるモデルで付ける。付かないと、後で外の AI に替えたときに前の話が渡る。
#[tokio::test]
async fn a_conversation_is_marked_by_the_model_that_answers() {
    timeout(Duration::from_secs(5), async {
        for (model, loaded, now, here) in [
            (Model::Any, false, "lmstudio/zz-gemma", true),
            (Model::Any, false, CLOUD, false),
            (Model::Any, true, "lmstudio/zz-gemma", true),
            (Model::Chosen(None), false, HERE, true),
            (Model::Chosen(Some("a/b".into())), false, HERE, true),
        ] {
            let open = SessionOpen { resume: loaded.then(|| "remote-2".into()), model, ..Default::default() };
            let mut app = Peer::hello("opencode", open, json!({"loadSession":true}), &[]).await;
            let start = app.receive().await;
            app.reply(&start["id"], using(now)).await;
            app.on_this_pc = here;
            app.opened_with("remote-2").await;
            app.done().await;
        }
        // 会話は中の物のままでも、外の物に替えて答えさせるなら付けない。
        let (mut app, load) = Peer::resume_with(Model::Chosen(Some(CLOUD.into()))).await;
        app.reply(&load, using(HERE)).await;
        let ask = app.change("remote", CLOUD).await;
        app.reply(&ask, using(CLOUD)).await;
        app.opened_with("remote").await;
        app.done().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn prompt_failure_and_limits_are_not_success_or_a_second_result() {
    timeout(Duration::from_secs(6), async {
        let mut app = Peer::connect("kimi").await;
        for reason in ["refusal", "max_tokens", "max_turn_requests"] {
            let request = app.prompt("途中で終了").await;
            let result = app.complete(&request, reason).await;
            assert!(result["subtype"].as_str().unwrap().starts_with("error"));
        }
        let request = app.prompt("返事なし").await;
        app.send(json!({"jsonrpc":"2.0","id":request,"error":{"code":-32603,"message":"test"}}))
            .await;
        assert_eq!(
            app.event().await,
            json!({"session_id":"conversation-1","kind":"result","subtype":"acp_error:test"})
        );
        app.done().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_failed_reply_says_why_without_showing_a_key() {
    timeout(Duration::from_secs(8), async {
        for (error, subtype) in [
            (json!({"code":429,"message":"Rate limit exceeded. Try again later."}), "ACP_LIMIT_FAILED"),
            (json!({"code":-32603,"message":"slow down","data":{"code":"provider.rate_limit"}}), "ACP_LIMIT_FAILED"),
            (json!({"code":-32603,"message":"plan used up","data":{"subscriptionQuota":{"limit":1}}}), "ACP_LIMIT_FAILED"),
            (json!({"code":-32603,"message":"Internal error","data":{"details":"401 Incorrect API key provided: sk-ab12.\n See  https://example.com/keys"}}),
                "acp_error:401 Incorrect API key provided: *** See https://example.com/keys"),
            (json!({"code":-32603,"message":"Internal error","data":{"codex_error_info":"usage_limit_exceeded","message":"You've hit your usage limit."}}), "ACP_LIMIT_FAILED"),
            (json!({"code":-32603,"message":"Internal error","data":{"codex_error_info":"other","message":"stream closed"}}), "acp_error:stream closed"),
            (json!({"code":-32603,"message":"Internal error","data":"model claude-sonnet-4-5-20250929 not found"}), "acp_error:model claude-sonnet-4-5-20250929 not found"),
            (json!({"code":-32603,"message":"Internal error","data":" "}), "acp_error:Internal error"),
            (json!({"code":-32603,"message":" "}), "error"),
        ] {
            let mut app = Peer::connect("qwen").await;
            let id = app.prompt("依頼").await;
            app.send(json!({"jsonrpc":"2.0","id":id,"error":error})).await;
            assert_eq!(app.event().await["subtype"], subtype);
            app.done().await;
        }
        // 会話の途中でログインが切れたときは、これまでどおりログインの案内になる。
        let mut app = Peer::connect("qwen").await;
        let id = app.prompt("依頼").await;
        app.send(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":"Authentication required"}})).await;
        assert_eq!(app.task.await.unwrap().unwrap_err().data, Some(json!("LOGIN_NEEDED")));
    })
    .await
    .unwrap();
}

#[test]
fn keys_are_hidden_and_the_rest_is_kept() {
    use super::conversation::without_keys;
    for (text, shown) in [
        ("Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0 は使えません", "Bearer *** は使えません"),
        ("key=0123456789abcdef0123456789abcdef", "***"),
        ("sk-***cdef", "***"),
        ("connect ECONNREFUSED 127.0.0.1:11434", "connect ECONNREFUSED 127.0.0.1:11434"),
        ("model qwen3-coder-plus at dashscope.aliyuncs.com", "model qwen3-coder-plus at dashscope.aliyuncs.com"),
        ("claude-sonnet-4-5-20250929 と gpt-5.5-codex-max-2026-01-01", "claude-sonnet-4-5-20250929 と gpt-5.5-codex-max-2026-01-01"),
        ("id 1b4e28ba-2fa1-11d2-883f-0016d3cca427", "id ***"),
        ("sk-ant-model-name-2025", "***"),
        ("AIzaSyA1-bcdefg-hijklmn-opqrst", "***"),
        ("AQ.example-only-no-digits-here", "***"),
        ("", ""),
    ] {
        assert_eq!(without_keys(text), shown, "{text}");
    }
}

/// 道具の許可の求め。札に出る物と、画面に届く記録を確かめる。
fn ask_for(call: Value) -> Value {
    let mut ask = permit("remote");
    ask["params"]["toolCall"] = call;
    ask
}

impl Peer {
    /// 許可の札を受け取り、答える。札の中身を返す。
    async fn decide(&mut self, call: Value, decision: &str) -> Value {
        self.send(ask_for(call)).await;
        let ask = self.event().await;
        assert_eq!(ask["kind"], "permission_request");
        assert!(self.broker.complete(ask["request_id"].as_str().unwrap(), decision).await);
        let option = if decision == "deny" { "n" } else { "y" };
        assert_eq!(self.receive().await["result"]["outcome"]["optionId"], option);
        ask["input"].clone()
    }
    /// 道具の記録を受け取る（名前・番号・入力）。
    async fn tool(&mut self) -> (String, String, Value) {
        let event = self.event().await;
        assert_eq!(event["kind"], "tool_use", "{event}");
        let text = |key: &str| event[key].as_str().unwrap().to_owned();
        (text("tool_name"), text("tool_use_id"), event["tool_input"].clone())
    }
    async fn tool_failed(&mut self, id: &str) {
        let event = self.event().await;
        assert_eq!((&event["kind"], &event["tool_use_id"], &event["is_error"]), (&json!("tool_result"), &json!(id), &json!(true)));
    }
}

/// 題は「Read notes.md」のような文で届く。画面が読める名前で記録する。
#[tokio::test]
async fn reading_and_searching_get_plain_names() {
    timeout(Duration::from_secs(5), async {
        let mut app = Peer::connect("qwen").await;
        app.prompt("読んで").await;
        for (kind, title, input, name) in [
            ("read", "Read notes.md", json!({"path":"a"}), "Read"),
            ("search", "'todo' in src", json!({"pattern":"todo"}), "Grep"),
            ("search", ".", json!({"path":"a"}), "Grep"),
            ("execute", "npm test", json!({"path":"a"}), "npm test"),
            // 外部の道具とネットの検索は、ファイルを読んだ・探したことにしない。
            ("read", "list_events (calendar MCP Server)", json!({"day":"today"}), "list_events (calendar MCP Server)"),
            ("search", "Searching the web for: \"天気\"", json!({"query":"天気"}), "Searching the web for: \"天気\""),
        ] {
            app.notify("remote", json!({"sessionUpdate":"tool_call","toolCallId":title,"kind":kind,"title":title,"rawInput":input})).await;
            assert_eq!(app.tool().await, (name.into(), title.into(), input));
        }
        // 入力が後から届いたら、名前も決め直す。
        let mut late = json!({"sessionUpdate":"tool_call","toolCallId":"late","kind":"read","title":"Today's events"});
        app.notify("remote", late.clone()).await;
        assert_eq!(app.tool().await.0, "Read");
        (late["sessionUpdate"], late["rawInput"]) = (json!("tool_call_update"), json!({"day":"today"}));
        app.notify("remote", late).await;
        assert_eq!(app.tool().await.0, "Today's events");
        // 引数が無い道具は、後からも届かない。
        let bare = json!({"sessionUpdate":"tool_call","toolCallId":"bare","kind":"read","title":"list_agents"});
        app.notify("remote", bare).await;
        assert_eq!(app.tool().await.0, "list_agents");
    })
    .await
    .unwrap();
}

/// Qwen の外部の道具。題は引数だけなので、添えられた名前（0.30.2）か選択肢の名前（0.15.10）を札と記録に出す。
#[tokio::test]
async fn an_outside_tool_is_asked_and_recorded_by_name() {
    timeout(Duration::from_secs(5), async {
        let mut app = Peer::connect("qwen").await;
        app.prompt("消して").await;
        let args = json!({"id":"123"});
        for (id, meta, always, name) in [
            ("new", json!({"toolName":"mcp__calendar__delete_event"}), "Always Allow in project: delete_event", "mcp__calendar__delete_event"),
            // 名前が空なら、題のまま出す。
            ("blank", json!({"toolName":"mcp__"}), "Always Allow in project: ", "{\"id\":\"123\"}"),
            ("old", Value::Null, "Always Allow in project: delete_event", "mcp__delete_event"),
            // コマンドの選択肢は範囲の説明。題がコマンドそのものなので替えない。
            ("command", Value::Null, "Always Allow in project: rm *", "rm a"),
        ] {
            let title = if id == "command" { "rm a".into() } else { args.to_string() };
            let mut wish = ask_for(json!({"toolCallId":id,"title":title,"kind":"other","rawInput":args}));
            if !meta.is_null() {
                wish["params"]["toolCall"]["_meta"] = meta;
            }
            wish["params"]["options"].as_array_mut().unwrap().insert(0, json!({"optionId":"p","name":always,"kind":"allow_always"}));
            app.send(wish).await;
            let ask = app.event().await;
            assert_eq!((&ask["tool_name"], &ask["input"]), (&json!(name), &args));
            assert!(app.broker.complete(ask["request_id"].as_str().unwrap(), "allow_once").await);
            app.receive().await;
            assert_eq!(app.tool().await, (name.into(), id.into(), args.clone()));
        }
        // 引数の無い読み取りも、ファイルを読んだことにしない。
        let list = json!({"sessionUpdate":"tool_call","toolCallId":"list","kind":"read","title":"list_projects (docs MCP Server): {}",
            "rawInput":{},"_meta":{"toolName":"mcp__docs__list_projects"}});
        app.notify("remote", list).await;
        assert_eq!(app.tool().await.0, "mcp__docs__list_projects");
    })
    .await
    .unwrap();
}

/// Kimi 2.10.1 の形。求めに rawInput が無く、名前だけの開始の後に、引数が別の知らせで届く。
#[tokio::test]
async fn a_request_without_input_shows_what_was_announced_before() {
    timeout(Duration::from_secs(5), async {
        let mut app = Peer::connect("kimi").await;
        let id = app.prompt("書いて").await;
        let args = json!({"path":"C:/work/index.html","content":"<h1>"});
        let call = |update: &str| json!({"sessionUpdate":update,"toolCallId":"1:a","kind":"edit"});
        let mut start = call("tool_call");
        start["title"] = json!("Write");
        app.notify("remote", start).await;
        assert_eq!(app.tool().await, ("Write".into(), "1:a".into(), Value::Null));
        // 引数が流れている間の知らせには rawInput が無い。
        app.notify("remote", call("tool_call_update")).await;
        let mut full = call("tool_call_update");
        (full["title"], full["rawInput"]) = (json!("Writing C:/work/index.html"), args.clone());
        app.notify("remote", full.clone()).await;
        assert_eq!(app.tool().await, ("Write".into(), "1:a".into(), args.clone()));
        let wish = json!({"toolCallId":"1:a","title":"Write","content":[{"type":"content","content":{"type":"text","text":"Requesting approval to write"}}]});
        assert_eq!(app.decide(wish, "allow_once").await, args);
        // 同じ番号の記録を重ねない。
        app.notify("remote", full).await;
        assert_eq!(app.complete(&id, "end_turn").await["subtype"], "success");
        // 前の返事の控えは使わない。
        let id = app.prompt("もう一度").await;
        assert_eq!(app.decide(json!({"toolCallId":"1:a","title":"Write"}), "deny").await, Value::Null);
        app.complete(&id, "end_turn").await;
        app.done().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_request_without_input_shows_its_description() {
    timeout(Duration::from_secs(5), async {
        let mut app = Peer::connect("kimi").await;
        let id = app.prompt("片づけて").await;
        let text = |text: &str| json!({"type":"content","content":{"type":"text","text":text}});
        let command = json!({"toolCallId":"1:a","title":"Bash","content":[text("rm -rf old"), text("Working directory\nC:/work")]});
        assert_eq!(app.decide(command, "deny").await, json!({"text":"rm -rf old\nWorking directory\nC:/work"}));
        let edit = json!({"toolCallId":"1:b","title":"Edit","locations":[{"path":"C:/work/a.txt"},{"path":"C:/work/b.txt"}],
            "content":[{"type":"diff","path":"C:/work/a.txt","oldText":"同じ\n前\n終わり","newText":"同じ\n後\n追加\n終わり"}]});
        assert_eq!(app.decide(edit, "deny").await, json!({"text":"C:/work/a.txt\n- 前\n+ 後\n+ 追加\nC:/work/b.txt"}));
        // どこにも中身が無いことは、空の入力と区別して伝える。
        assert_eq!(app.decide(json!({"toolCallId":"1:c","title":"Bash"}), "deny").await, Value::Null);
        assert_eq!(app.decide(json!({"toolCallId":"1:d","title":"list","rawInput":{}}), "deny").await, json!({}));
        app.complete(&id, "end_turn").await;
        app.done().await;
    })
    .await
    .unwrap();
}

/// Qwen 0.15.10 は許可を求めた道具の開始を知らせない。0.30.2 は引数が空の開始を先に送る。
#[tokio::test]
async fn an_allowed_tool_is_recorded_once_and_a_refused_one_is_not_a_result() {
    timeout(Duration::from_secs(5), async {
        let mut app = Peer::connect("qwen").await;
        let id = app.prompt("作って").await;
        let args = json!({"file_path":"C:/work/index.html","content":"<h1>"});
        let wish = |id: &str| json!({"toolCallId":id,"title":"Writing to index.html","kind":"edit","rawInput":args});
        let update = |id: &str, status: &str| json!({"sessionUpdate":"tool_call_update","toolCallId":id,"status":status});

        app.decide(wish("old"), "allow_once").await;
        assert_eq!(app.tool().await, ("Edit".into(), "old".into(), args.clone()));
        app.notify("remote", update("old", "completed")).await;
        app.decide(wish("old-refused"), "deny").await;
        app.decide(wish("old-failed"), "allow_once").await;
        app.tool().await;
        app.notify("remote", update("old-failed", "failed")).await;
        app.tool_failed("old-failed").await;

        for (name, decision) in [("new", "allow_once"), ("new-refused", "deny")] {
            app.notify("remote", json!({"sessionUpdate":"tool_call","toolCallId":name,"title":"WriteFile","kind":"edit","rawInput":{}})).await;
            assert_eq!(app.tool().await, ("Edit".into(), name.into(), json!({})));
            assert_eq!(app.decide(wish(name), decision).await, args);
            if decision == "deny" {
                app.tool_failed(name).await;
                continue;
            }
            assert_eq!(app.tool().await, ("Edit".into(), name.into(), args.clone()));
            let mut started = update(name, "in_progress");
            started["rawInput"] = args.clone();
            app.notify("remote", started).await;
        }
        // 知らせていない道具の失敗では、空の記録を作らない。
        app.notify("remote", update("unknown", "failed")).await;
        app.complete(&id, "end_turn").await;
        app.done().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_question_is_never_answered_with_its_first_choice() {
    use agent_client_protocol::schema::{RequestPermissionOutcome, RequestPermissionRequest};
    let mut ask = ask_for(json!({"toolCallId":"1:q","title":"AskUserQuestion","content":[{"type":"content","content":{"type":"text","text":"どの色にしますか"}}]}));
    ask["params"]["options"] = json!([{"optionId":"q0_opt_0","name":"赤","kind":"allow_once"},
        {"optionId":"q0_opt_1","name":"青","kind":"allow_once"},{"optionId":"q0_skip","name":"Skip","kind":"reject_once"}]);
    let request: RequestPermissionRequest = serde_json::from_value(ask["params"].clone()).unwrap();
    for decision in ["allow", "allow_once", "deny"] {
        let RequestPermissionOutcome::Selected(choice) = super::select_outcome_for_decision(&request, decision) else { panic!("{decision}") };
        assert_eq!(&*choice.option_id.0, "q0_skip", "{decision}");
    }
    timeout(Duration::from_secs(5), async {
        let mut app = Peer::connect("kimi").await;
        let id = app.prompt("画面を作って").await;
        app.send(ask).await;
        let card = app.event().await;
        assert_eq!(card["tool_name"],"AskUserQuestion");
        assert_eq!(card["input"],json!({"acpQuestion":true,"questions":[{"id":"q0","question":"どの色にしますか",
            "isOther":false,"options":[{"label":"赤"},{"label":"青"}]}]}));
        assert!(app.broker.complete(card["request_id"].as_str().unwrap(),r#"answer:[{"selected":[1]}]"#).await);
        assert_eq!(app.receive().await["result"]["outcome"], json!({"outcome":"selected","optionId":"q0_opt_1"}));
        app.complete(&id, "end_turn").await;
        app.done().await;
    })
    .await
    .unwrap();
}

/// Qwen（0.15.10・0.30.2）の計画の確認。「今回だけ許す」が2つあっても質問ではない。計画を札に出し、許可したら先へ進ませる。
#[tokio::test]
async fn a_plan_is_shown_and_can_be_approved() {
    let plan = json!({"plan":"1. 画面を作る"});
    let mut ask = ask_for(json!({"toolCallId":"plan","title":"Plan:","kind":"switch_mode","rawInput":plan}));
    ask["params"]["options"] = json!([{"optionId":"restore_previous","name":"Yes, restore previous mode (default)","kind":"allow_once"},
        {"optionId":"proceed_always","name":"Yes, and auto-accept edits","kind":"allow_always"},
        {"optionId":"proceed_once","name":"Yes, and manually approve edits","kind":"allow_once"},
        {"optionId":"cancel","name":"No, keep planning (esc)","kind":"reject_once"}]);
    timeout(Duration::from_secs(5), async {
        for (decision, option) in [("allow_once", "proceed_once"), ("allow", "proceed_once"), ("deny", "cancel")] {
            let mut app = Peer::connect("qwen").await;
            app.prompt("先に計画だけ見せて").await;
            app.send(ask.clone()).await;
            let card = app.event().await;
            assert_eq!((&card["kind"], &card["input"]), (&json!("permission_request"), &plan));
            assert!(card["request_id"].as_str().unwrap().starts_with("acp-plan-perm-"));
            assert!(app.broker.complete(card["request_id"].as_str().unwrap(), decision).await);
            assert_eq!(app.receive().await["result"]["outcome"], json!({"outcome":"selected","optionId":option}));
        }
    })
    .await
    .unwrap();
}

const SAY: &str = "agent_message_chunk";

#[tokio::test]
async fn a_saved_conversation_is_loaded_without_showing_its_past_again() {
    timeout(Duration::from_secs(5), async {
        let (mut app, load) = Peer::resume().await;
        app.notify("remote", json!({"sessionUpdate":SAY,"content":{"type":"text","text":"昔の返事"}})).await;
        app.notify("remote", totals(100, 50, 1.0)).await;
        app.send(permit("remote")).await;
        assert_eq!(app.receive().await["result"]["outcome"]["outcome"], "cancelled");
        // 公式の例は null。中身のある返事しか受けないと、読み込めたのに新しい会話にしてしまう。
        app.reply(&load, Value::Null).await;
        app.opened_with("remote").await;
        let id = app.prompt("さっきの続き").await;
        app.notify("remote", json!({"sessionUpdate":SAY,"content":{"type":"text","text":"はい"}})).await;
        assert_eq!(app.event().await["text"], "はい");
        app.notify("remote", totals(103, 51, 1.25)).await;
        let end = app.complete(&id, "end_turn").await;
        assert_eq!(end["usage"], json!({"input_tokens":3,"output_tokens":1}));
        assert_eq!(end["cost_usd"], 0.25);
        app.done().await;

        // 読み込みで累計が届かなければ、1回目の量は分からない。前回までの分を今回の分にしない。
        let (mut app, load) = Peer::resume().await;
        app.reply(&load, json!({})).await;
        app.opened_with("remote").await;
        let id = app.prompt("1回目").await;
        app.notify("remote", totals(100, 50, 1.0)).await;
        let end = app.complete(&id, "end_turn").await;
        assert!(end.get("usage").is_none() && end.get("cost_usd").is_none(), "{end}");
        let id = app.prompt("2回目").await;
        app.notify("remote", totals(101, 52, 1.5)).await;
        let end = app.complete(&id, "end_turn").await;
        assert_eq!(end["usage"], json!({"input_tokens":1,"output_tokens":2}));
        app.done().await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_conversation_that_cannot_be_loaded_continues_as_a_new_one() {
    timeout(Duration::from_secs(12), async {
        // 断られたときと、返事が来ないとき。どちらも同じ接続で新しい会話を作り、番号の後に知らせる。
        for silent in [false, true] {
            let (mut app, load) = Peer::resume().await;
            app.notify("remote", totals(100, 50, 1.0)).await;
            if !silent {
                app.fail(&load).await;
            }
            let start = app.receive().await;
            app.same_folder(&start, "session/new");
            app.reply(&start["id"], json!({"sessionId":"remote-2"})).await;
            app.lost().await;
            app.opened_with("remote-2").await;
            if silent {
                // 待つのをやめた後に届いた返事で、接続を終えない。
                app.reply(&load, json!({})).await;
            }
            app.prompts.send("新しい依頼".into()).unwrap();
            let request = app.receive().await;
            assert_eq!(request["params"]["sessionId"], "remote-2");
            app.notify("remote", json!({"sessionUpdate":SAY,"content":{"type":"text","text":"昔の返事"}})).await;
            app.notify("remote-2", totals(4, 1, 0.5)).await;
            let end = app.complete(&request["id"], "end_turn").await;
            assert_eq!(end["usage"], json!({"input_tokens":4,"output_tokens":1}));
            app.done().await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn an_agent_that_cannot_load_gets_a_new_conversation_without_a_notice() {
    timeout(Duration::from_secs(5), async {
        for (resume, capabilities, number) in [
            (Some("old"), json!({}), None),
            (None, json!({"loadSession":true}), Some("remote")),
            (Some(" "), json!({"loadSession":true}), Some("remote")),
        ] {
            let mut app = Peer::greet("goose", resume, capabilities).await;
            let start = app.receive().await;
            app.same_folder(&start, "session/new");
            app.reply(&start["id"], json!({"sessionId":"remote"})).await;
            if let Some(number) = number {
                app.opened_with(number).await;
            }
            let id = app.prompt("依頼").await;
            app.complete(&id, "end_turn").await;
            app.done().await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn a_failed_start_keeps_the_old_number_and_is_reported() {
    timeout(Duration::from_secs(8), async {
        // 新しい会話も作れない（ログイン切れなど）。番号も知らせも出さず、失敗として終える。
        let (mut app, load) = Peer::resume().await;
        app.fail(&load).await;
        let start = app.receive().await;
        app.fail(&start["id"]).await;
        assert!(app.task.await.unwrap().is_err());
        assert!(matches!(app.output.recv().await, Some(NormalizedEvent::TurnEnded)));
        assert!(app.output.recv().await.is_none());

        // 読み込みの途中で AI が落ちた。返事の合間に終わっただけ、とは扱わない。
        let (mut app, _) = Peer::resume().await;
        app.wire = BufReader::new(tokio::io::duplex(1).0);
        // その番号は捨てさせる。残すと、頼み直すたびに同じ会話を読んで落ちる。
        app.lost().await;
        assert!(app.task.await.unwrap().is_err());
        assert!(matches!(app.output.recv().await, Some(NormalizedEvent::TurnEnded)));
        assert!(app.output.recv().await.is_none());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn an_agent_that_never_answers_is_given_up() {
    timeout(Duration::from_secs(20), async {
        // 読み込みに答えたかどうかと、session/new への返事（None は無言）。番号を捨てるのは、どちらも無言のときだけ。
        for (load_answers, new_fails, dropped) in [(false, None, true), (true, None, false), (false, Some(()), false)] {
            let (mut app, load) = Peer::resume().await;
            if load_answers {
                app.fail(&load).await;
            }
            let start = app.receive().await;
            app.same_folder(&start, "session/new");
            if new_fails.is_some() {
                app.fail(&start["id"]).await;
            }
            if dropped {
                app.lost().await;
            }
            let error = app.task.await.unwrap().unwrap_err();
            assert_eq!(error.data == Some(json!("ACP_NO_ANSWER")), new_fails.is_none());
            assert!(matches!(app.output.recv().await, Some(NormalizedEvent::TurnEnded)));
            assert!(app.output.recv().await.is_none());
        }
    })
    .await
    .unwrap();
}

/// Qwen で前の会話「remote」の読み込みを頼まれ、過去の発言（told のときだけ）を送ったところまで進める。
async fn qwen_resume(told: bool) -> (Peer, Value) {
    let open = crate::providers::qwen::session_open(Some("remote".into()));
    let mut app = Peer::hello("qwen", open, json!({"loadSession":true}), &["openai"]).await;
    let load = app.receive().await;
    app.same_folder(&load, "session/load");
    app.notify("remote", json!({"sessionUpdate":"available_commands_update","availableCommands":[]})).await;
    if told {
        app.notify("remote", json!({"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"前の依頼"}})).await;
        app.notify("remote", model_call("前の返事", json!({"inputTokens":5000,"outputTokens":900}))).await;
    }
    (app, load["id"].clone())
}

fn model_call(text: &str, usage: Value) -> Value {
    json!({"sessionUpdate":SAY,"content":{"type":"text","text":text},"_meta":{"usage":usage}})
}

fn in_mode(mode: &str) -> Value {
    json!({"modes":{"currentModeId":mode,"availableModes":[]}})
}

#[tokio::test]
async fn a_restored_qwen_conversation_asks_before_it_acts() {
    timeout(Duration::from_secs(10), async {
        // 読み込むと、その会話に記録された度合いへ戻っている。聞く度合いに直してから、依頼を送る。
        for mode in ["auto", "auto-edit", "yolo"] {
            let (mut app, load) = qwen_resume(true).await;
            app.prompts.send("待っている依頼".into()).unwrap();
            app.reply(&load, in_mode(mode)).await;
            let ask = app.receive().await;
            assert_eq!(ask["method"], "session/set_mode");
            assert_eq!(ask["params"], json!({"sessionId":"remote","modeId":"default"}));
            // Qwen 独自の知らせがはさまっても、つながったまま続く。
            app.send(json!({"jsonrpc":"2.0","method":"qwen/notify/session/mode-update","params":{"v":1,"sessionId":"remote","currentModeId":"default"}})).await;
            app.reply(&ask["id"], Value::Null).await;
            app.opened_with("remote").await;
            let request = app.receive().await;
            assert_eq!(request["method"], "session/prompt");
            app.complete(&request["id"], "end_turn").await;
            app.done().await;
        }
        let (mut app, load) = qwen_resume(true).await;
        app.reply(&load, in_mode("default")).await;
        app.opened_with("remote").await;
        app.done().await;
        // 直せなければ、その会話には送らない。
        let (mut app, load) = qwen_resume(true).await;
        app.reply(&load, in_mode("auto")).await;
        let ask = app.receive().await;
        app.fail(&ask["id"]).await;
        app.starts_over(json!({"sessionId":"remote-2"})).await;
    })
    .await
    .unwrap();
}

/// 0.15.10 は、残っていない番号でも断らずに空の会話を始める。続きのふりをしない。
#[tokio::test]
async fn an_empty_qwen_conversation_is_not_called_a_continuation() {
    timeout(Duration::from_secs(5), async {
        let (mut app, load) = qwen_resume(false).await;
        app.reply(&load, in_mode("default")).await;
        app.starts_over(json!({"sessionId":"remote-2"})).await;
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn qwen_usage_is_the_sum_of_the_calls_in_this_reply() {
    timeout(Duration::from_secs(5), async {
        let (mut app, load) = qwen_resume(true).await;
        app.reply(&load, in_mode("default")).await;
        app.opened_with("remote").await;
        // 道具をはさむと、1回の依頼で AI を何度か呼ぶ。読み込みで届いた前の分は入れない。
        let id = app.prompt("依頼").await;
        for (input, output, read) in [(70, 4, 20), (90, 6, 30)] {
            app.notify("remote", model_call("", json!({"inputTokens":input,"outputTokens":output,"totalTokens":input+output,"cachedReadTokens":read}))).await;
            app.event().await;
            // 今の文脈の大きさ。使った量ではない。
            app.notify("remote", json!({"sessionUpdate":"usage_update","used":input,"size":65536})).await;
        }
        assert_eq!(app.complete(&id, "end_turn").await["usage"], json!({"input_tokens":160,"output_tokens":10,"cached_input_tokens":50}));
        let id = app.prompt("次の依頼").await;
        for usage in [json!({"inputTokens":7,"outputTokens":1,"cachedReadTokens":3}), json!({"inputTokens":8,"outputTokens":2}), json!({"inputTokens":-1,"outputTokens":2})] {
            app.notify("remote", model_call("", usage)).await;
            app.event().await;
        }
        assert_eq!(app.complete(&id, "end_turn").await["usage"], json!({"input_tokens":15,"output_tokens":3}));
        let id = app.prompt("数の無い返事").await;
        assert!(app.complete(&id, "end_turn").await.get("usage").is_none());
        // 累計も送ってくるようになっても、足して二重に数えない。
        let id = app.prompt("両方").await;
        app.notify("remote", totals(100, 10, 1.0)).await;
        app.complete(&id, "end_turn").await;
        let id = app.prompt("両方").await;
        app.notify("remote", model_call("", json!({"inputTokens":7,"outputTokens":1}))).await;
        app.event().await;
        app.notify("remote", totals(108, 12, 1.0)).await;
        assert_eq!(app.complete(&id, "end_turn").await["usage"], json!({"input_tokens":8,"output_tokens":2}));
        app.done().await;
        // 同じ欄でも、ほかの AI の数の意味は確かめていない。
        let mut app = Peer::connect("kimi").await;
        let id = app.prompt("依頼").await;
        app.notify("remote", model_call("", json!({"inputTokens":7,"outputTokens":1}))).await;
        app.event().await;
        assert!(app.complete(&id, "end_turn").await.get("usage").is_none());
        app.done().await;
    })
    .await
    .unwrap();
}

const CLOUD: &str = "opencode/big-pickle";
const HERE: &str = "ollama/qwen2.5-coder:7b";

/// OpenCode 1.19.6 の返事の形。
fn using(model: &str) -> Value {
    json!({"sessionId":"remote-2","configOptions":[
        {"id":"mode","category":"mode","type":"select","currentValue":"build","options":[]},
        {"id":"model","category":"model","type":"select","currentValue":model,"options":[]}]})
}

#[tokio::test]
async fn a_restored_conversation_never_answers_with_the_previous_model() {
    timeout(Duration::from_secs(20), async {
        for model in [Model::Local(HERE.into()), Model::Chosen(Some(HERE.into()))] {
            // 替えてから送る。前の形の返事（models）でも同じ。
            for before in [using(CLOUD), json!({"models":{"currentModelId":CLOUD}})] {
                let model = match &model { Model::Local(m) => Model::Local(m.clone()), _ => Model::Chosen(Some(HERE.into())) };
                let (mut app, load) = Peer::resume_with(model).await;
                app.prompts.send("待っている依頼".into()).unwrap();
                app.reply(&load, before).await;
                let ask = app.change("remote", HERE).await;
                app.reply(&ask, using(HERE)).await;
                app.opened_with("remote").await;
                let request = app.receive().await;
                assert_eq!(request["method"], "session/prompt");
                app.complete(&request["id"], "end_turn").await;
                app.done().await;
            }
        }
        // 断られた・替わっていない・返事が無い。前の会話には送らない。
        for (after, silent) in [(None, false), (Some(using(CLOUD)), false), (Some(json!({})), false), (None, true)] {
            let (mut app, load) = Peer::resume_with(Model::Local(HERE.into())).await;
            app.reply(&load, using(CLOUD)).await;
            let ask = app.change("remote", HERE).await;
            match after {
                Some(after) => app.reply(&ask, after).await,
                None if !silent => app.fail(&ask).await,
                None => {}
            }
            app.starts_over(using(HERE)).await;
        }
        // 今のモデルが分からない。PC の中の AI を頼まれたとき・選んだ物を読み取れないときは、新しい会話にする。
        for model in [Model::Local(HERE.into()), Model::Chosen(None)] {
            let (mut app, load) = Peer::resume_with(model).await;
            app.reply(&load, Value::Null).await;
            app.starts_over(json!({"sessionId":"remote-2"})).await;
        }
        // もう合っている・分からないが外の AI を選んでいる。そのまま続ける。
        for (model, reply) in [
            (Model::Local(HERE.into()), using(HERE)),
            (Model::Chosen(Some(CLOUD.into())), using(CLOUD)),
            (Model::Chosen(Some(CLOUD.into())), Value::Null),
        ] {
            let (mut app, load) = Peer::resume_with(model).await;
            app.reply(&load, reply).await;
            app.opened_with("remote").await;
            let id = app.prompt("続き").await;
            app.complete(&id, "end_turn").await;
            app.done().await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn opencode_waits_for_the_active_review_rules_before_every_prompt() {
    use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
    timeout(Duration::from_secs(8), async {
        for (active, provider) in [(false, "opencode"), (true, "opencode"), (true, "unsupported")] {
            let flag=Arc::new(AtomicBool::new(active));
            let check=flag.clone();
            let open=SessionOpen {ask:true,approval_check:Some(Box::new(move || check.load(Ordering::SeqCst))),..Default::default()};
            let mut app=Peer::hello(provider,open,json!({}),&[]).await;
            app.prompts.send("試験".into()).ok();
            if provider=="opencode" {
                let req=app.receive().await;
                assert_eq!(req["method"],"session/new");
                app.reply(&req["id"],using("opencode/test")).await;
                if active {
                    let req=app.receive().await;
                    assert_eq!(req["method"],"session/prompt");
                    app.complete(&req["id"],"end_turn").await;
                    flag.store(false,Ordering::SeqCst);
                    app.prompts.send("続き".into()).unwrap();
                }
            }
            app.refused("ACP_PERMISSION_UNAVAILABLE").await;
        }
    }).await.unwrap();
}

#[tokio::test]
async fn qwen_only_selects_the_same_connection_and_requires_the_exact_reply() {
    timeout(Duration::from_secs(6), async {
        for state in ["changed", "other", "unsupported", "missing", "ok"] {
            let open = SessionOpen { model: Model::requested("uc-acp:qa-next(openai)"), ..Default::default() };
            let mut app=Peer::hello(if state=="unsupported" {"kimi"} else {"qwen"},open,json!({"loadSession":true}),&[]).await;
            app.prompts.send("確認".into()).unwrap();
            let start=app.receive().await;
            let mut reply=using(if state=="other" {"before(qwen-oauth)"} else {"before(openai)"});
            if state!="missing" {
                reply["configOptions"][1]["options"]=json!([{"value":"qa-next(openai)","name":"qa-next"}]);
            }
            app.reply(&start["id"],reply).await;
            if matches!(state,"changed"|"ok") {
                let change=app.change("remote-2","qa-next(openai)").await;
                app.reply(&change,using(if state=="ok" {"qa-next(openai)"} else {"qa-next(anthropic)"})).await;
            }
            if state=="ok" {
                app.opened_with("remote-2").await;
                assert_eq!(app.receive().await["method"],"session/prompt");
            } else {
                app.refused("ACP_SELECTION_UNAVAILABLE").await;
            }
        }
    }).await.unwrap();
}

#[tokio::test]
async fn selected_model_must_be_offered_and_confirmed_before_prompt() {
    timeout(Duration::from_secs(8), async {
        for state in ["absent", "rejected", "wrong", "ok"] {
            let open = SessionOpen { model: Model::requested("uc-acp:demo-2"), ..Default::default() };
            let mut app = Peer::hello("qwen", open, json!({"loadSession":true}), &[]).await;
            app.prompts.send("確認".into()).unwrap();
            let start = app.receive().await;
            let mut reply = using("demo-1");
            if state != "absent" {
                reply["configOptions"][1]["options"] = json!([{"value":"demo-2","name":"Demo"}]);
            }
            app.reply(&start["id"], reply).await;
            if state != "absent" {
                let change = app.change("remote-2", "demo-2").await;
                if state == "rejected" {
                    app.fail(&change).await;
                } else {
                    app.reply(&change, using(if state == "wrong" { "demo-1" } else { "demo-2" })).await;
                }
            }
            if state == "ok" {
                app.opened_with("remote-2").await;
                assert_eq!(app.receive().await["method"], "session/prompt");
            } else {
                app.refused("ACP_SELECTION_UNAVAILABLE").await;
            }
        }
        let (mut app, id) = Peer::resume_with(Model::requested("uc-acp:demo-2")).await;
        app.reply(&id, using("demo-1")).await;
        app.refused("ACP_SELECTION_UNAVAILABLE").await;
    }).await.unwrap();
}

#[tokio::test]
async fn a_new_conversation_on_this_pc_never_goes_outside() {
    timeout(Duration::from_secs(8), async {
        for switched in [true, false] {
            let open = SessionOpen { model: Model::Local(HERE.into()), ..Default::default() };
            let mut app = Peer::hello("opencode", open, json!({"loadSession":true}), &[]).await;
            app.prompts.send("待っている依頼".into()).unwrap();
            let start = app.receive().await;
            app.same_folder(&start, "session/new");
            app.reply(&start["id"], using(CLOUD)).await;
            let ask = app.change("remote-2", HERE).await;
            if !switched {
                app.fail(&ask).await;
                app.refused("ACP_MODEL_MISMATCH").await;
                continue;
            }
            app.reply(&ask, using(HERE)).await;
            app.opened_with("remote-2").await;
            assert_eq!(app.receive().await["method"], "session/prompt");
        }
        // 外の AI を選んだときは、OpenCode が設定から決めた物に任せる。
        let open = SessionOpen { model: Model::Chosen(Some("a/b".into())), ..Default::default() };
        let mut app = Peer::hello("opencode", open, json!({"loadSession":true}), &[]).await;
        let start = app.receive().await;
        app.reply(&start["id"], using(CLOUD)).await;
        app.opened_with("remote-2").await;
    })
    .await
    .unwrap();
}

/// アプリが最初の依頼に文で添える前の話が、この PC の中の AI とのもの（stays_here）。
/// 答えるのが PC の中の AI だと確かめられなければ、待っている依頼を受け取らずに終わる（会話の番号も知らせない）。
#[tokio::test]
async fn talk_kept_on_this_pc_is_not_handed_over_as_text_to_an_ai_outside() {
    timeout(Duration::from_secs(12), async {
        let outside: [fn() -> Model; 3] = [|| Model::Any, || Model::Chosen(None), || Model::Chosen(Some("a/b".into()))];
        for model in outside {
            // 返事にモデルが書かれていない時も、外とみなして終わる
            for told in [using(CLOUD), json!({"sessionId":"remote-2"})] {
                let open = SessionOpen { model: model(), stays_here: true, ..Default::default() };
                let mut app = Peer::hello("opencode", open, json!({"loadSession":true}), &[]).await;
                app.prompts.send("前の話を添えた依頼".into()).unwrap();
                let start = app.receive().await;
                app.same_folder(&start, "session/new");
                app.reply(&start["id"], told).await;
                // refused は、このあと AI へ何も送っていないこと（依頼も）まで確かめる
                app.refused("OPENCODE_STAYS_HERE").await;
            }
        }
        // 答える AI の名前が PC の中の物でも、送り先を確かめていなければ渡さない（設定で、同じ名前のまま接続先を外に替えられる・第21回 監査 HIGH）
        let unsure: [fn() -> Model; 3] = [|| Model::Local(HERE.into()), || Model::Any, || Model::Chosen(None)];
        for model in unsure {
            let open = SessionOpen { model: model(), stays_here: true, ..Default::default() };
            let mut app = Peer::hello("opencode", open, json!({"loadSession":true}), &[]).await;
            app.prompts.send("前の話を添えた依頼".into()).unwrap();
            let start = app.receive().await;
            app.reply(&start["id"], using(HERE)).await;
            app.refused("OPENCODE_STAYS_HERE").await;
        }
        // UNICREW が書いた PC の中の設定のまま動く時（確かめてある）だけ渡す
        for model in [|| Model::Local(HERE.into())] as [fn() -> Model; 1] {
            let open = SessionOpen { model: model(), stays_here: true, verified_here: true, ..Default::default() };
            let mut app = Peer::hello("opencode", open, json!({"loadSession":true}), &[]).await;
            app.on_this_pc = true;
            app.prompts.send("前の話を添えた依頼".into()).unwrap();
            let start = app.receive().await;
            app.reply(&start["id"], using(HERE)).await;
            app.opened_with("remote-2").await;
            assert_eq!(app.receive().await["method"], "session/prompt");
        }
        // 印が無ければ、外の AI でも始まる（前の話が PC の中の物でない会話）
        let open = SessionOpen { model: Model::Chosen(None), ..Default::default() };
        let mut app = Peer::hello("opencode", open, json!({"loadSession":true}), &[]).await;
        app.prompts.send("依頼".into()).unwrap();
        let start = app.receive().await;
        app.reply(&start["id"], using(CLOUD)).await;
        app.opened_with("remote-2").await;
        assert_eq!(app.receive().await["method"], "session/prompt");
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn older_acp_models_and_resumed_permission_modes_are_checked() {
    timeout(Duration::from_secs(8),async{
        let open = SessionOpen { model: Model::requested("uc-acp:demo-2"),mode:Some("default"),..Default::default() };
        let mut app = Peer::hello("gemini",open,json!({"loadSession":true}),&[]).await;
        app.prompts.send("確認".into()).unwrap();
        let new=app.receive().await;
        app.reply(&new["id"],json!({"sessionId":"remote-2","models":{"currentModelId":"demo-1",
            "availableModels":[{"modelId":"demo-2"}]},"modes":{"currentModeId":"auto"}})).await;
        let change=app.receive().await;
        assert_eq!(change["method"],"session/set_model");
        assert_eq!(change["params"],json!({"sessionId":"remote-2","modelId":"demo-2"}));
        app.reply(&change["id"],json!({})).await;
        let mode=app.receive().await;
        assert_eq!(mode["method"],"session/set_mode");
        assert_eq!(mode["params"]["modeId"],"default");
        app.reply(&mode["id"],json!({})).await;
        app.opened_with("remote-2").await;
        assert_eq!(app.receive().await["method"],"session/prompt");
    }).await.unwrap();
}

#[test]
fn startup_error_does_not_copy_diagnostics_or_request_text() {
    let raw = agent_client_protocol::Error::internal_error().data(json!({"details":"private prompt"}));
    assert_eq!(super::connection_error("kimi",&raw),"kimi ACP error (-32603)");
    let denied = agent_client_protocol::Error::internal_error().data("ACP_PERMISSION_UNAVAILABLE");
    assert_eq!(super::connection_error("kiro",&denied),"ACP_PERMISSION_UNAVAILABLE");
    // PC の中の話を外へ渡さずに止めた印は、そのままの文字で画面へ（画面は、この文字で理由と続け方を出す）
    let kept = agent_client_protocol::Error::internal_error().data(super::conversation::STAYS_HERE);
    assert_eq!(super::connection_error("opencode",&kept),"OPENCODE_STAYS_HERE");
}

#[tokio::test]
async fn only_a_confirmed_approval_mode_gets_the_prompt() {
    timeout(Duration::from_secs(10), async {
        for returned in ["ask","auto","other"] {
            let open = SessionOpen { ask:true,..Default::default() };
            let mut app=Peer::hello("kiro",open,json!({"loadSession":true}),&[]).await;
            app.prompts.send("許可の確認後の依頼".into()).unwrap();
            let new=app.receive().await;
            let options=|mode:&str| json!({"sessionId":"remote-2","configOptions":[
                {"id":"permissionMode","type":"select","currentValue":mode,"options":[{"value":"ask"},{"value":"auto"}]}]});
            app.reply(&new["id"],options("auto")).await;
            let change=app.receive().await;
            assert_eq!(change["method"],"session/set_config_option");
            assert_eq!(change["params"]["configId"],"permissionMode");
            assert_eq!(change["params"]["value"],"ask");
            app.reply(&change["id"],options(returned)).await;
            if returned=="ask" {
                app.opened_with("remote-2").await;
                assert_eq!(app.receive().await["method"],"session/prompt");
            } else {
                app.refused("ACP_PERMISSION_UNAVAILABLE").await;
            }
        }
    }).await.unwrap();
}

#[tokio::test]
async fn an_unknown_or_changed_open_code_destination_gets_no_prompt() {
    timeout(Duration::from_secs(7), async {
        for current in [None,Some("other/a")] {
            let open=SessionOpen { model: Model::SameProvider("company/b".into()),..Default::default() };
            let mut app=Peer::hello("opencode",open,json!({}),&[]).await;
            app.prompts.send("外には渡さない".into()).unwrap();
            let new=app.receive().await;
            app.reply(&new["id"],json!({"sessionId":"remote-2","configOptions":[{"type":"select","id":"model",
                "currentValue":current,"options":[{"value":"company/b"}]}]})).await;
            app.refused("ACP_SELECTION_UNAVAILABLE").await;
        }
    }).await.unwrap();
}

#[tokio::test]
async fn thought_level_and_permissions_must_survive_each_change_before_sending() {
    timeout(Duration::from_secs(10), async {
        for (provider, control) in [("antigravity","thought_level"),("codex-acp","reasoning_effort"),("goose","thinking_effort")] {
        for loaded in [true, false] {
            for situation in ["ok", "unsupported", "wrong_model", "wrong_level", "lost_mode", "reset"] {
                let open = SessionOpen {
                    resume: loaded.then(|| "confirmed".into()),
                    model: Model::requested("uc-acp:base"),
                    effort: Some("high".into()), ask: true, mode: Some("default"),
                    ..Default::default()
                };
                let mut app = Peer::hello(provider, open, json!({"loadSession":true}), &[]).await;
                app.prompts.send("確認".into()).unwrap();
                let first = app.receive().await;
                app.same_folder(&first, if loaded { "session/load" } else { "session/new" });
                let mut reply = json!({"sessionId":"confirmed","configOptions":[
                    {"type":"select","id":"model","currentValue":"base","options":[{"value":"base"}]},
                    {"type":"select","id":control,"currentValue":"low","options":[{"value":"low"},{"value":"high"}]},
                    {"type":"select","id":"mode","currentValue":"auto","options":[{"value":"default"},{"value":"auto"}]}
                ]});
                if situation == "unsupported" { reply["configOptions"][1]["options"]=json!([{"value":"low"}]); }
                app.reply(&first["id"], reply.clone()).await;
                if situation == "unsupported" {
                    app.refused("ACP_SELECTION_UNAVAILABLE").await;
                    continue;
                }
                let change = app.receive().await;
                assert_eq!(change["method"], "session/set_config_option");
                assert_eq!(change["params"], json!({"sessionId":"confirmed","configId":control,"value":"high"}));
                reply["configOptions"][1]["currentValue"]=json!("high");
                match situation {
                    "wrong_level" => reply["configOptions"][1]["currentValue"]=json!("low"),
                    "wrong_model" => reply["configOptions"][0]["currentValue"]=json!("other"),
                    "lost_mode" => { reply["configOptions"].as_array_mut().unwrap().pop(); }
                    _ => {}
                }
                app.reply(&change["id"], reply.clone()).await;
                if situation == "lost_mode" { app.refused("ACP_PERMISSION_UNAVAILABLE").await; continue; }
                if situation.starts_with("wrong") { app.refused("ACP_SELECTION_UNAVAILABLE").await; continue; }
                let mode = app.receive().await;
                assert_eq!(mode["params"], json!({"sessionId":"confirmed","configId":"mode","value":"default"}));
                reply["configOptions"][2]["currentValue"]=json!("default");
                if situation == "reset" { reply["configOptions"][1]["currentValue"]=json!("low"); }
                app.reply(&mode["id"], reply).await;
                if situation == "reset" { app.refused("ACP_SELECTION_UNAVAILABLE").await; continue; }
                app.opened_with("confirmed").await;
                assert_eq!(app.receive().await["method"], "session/prompt");
            }
        }
        }
    }).await.unwrap();
}
