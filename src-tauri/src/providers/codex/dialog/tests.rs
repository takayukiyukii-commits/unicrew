use super::*;
use crate::providers::{
    types::{AuthMode, PermissionMode, SpawnOpts},
    CliProvider,
};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};

#[test]
fn separate_progress_from_reply_without_repeating_completed_messages() {
    let (dialog, _control, mut rx) = test_connection();
    let mut state = Events::default();
    dialog.message(&mut state, "a", "確認中", false).unwrap();
    dialog.message(&mut state, "a", "確認中", true).unwrap();
    dialog.message(&mut state, "b", "", false).unwrap();
    dialog.message(&mut state, "b", "結", false).unwrap();
    dialog.message(&mut state, "b", "結果", true).unwrap();
    dialog.message(&mut state, "b", "結果", true).unwrap();
    let mut all = String::new();
    while let Ok(Event::AssistantText { text, .. }) = rx.try_recv() {
        all.push_str(&text);
    }
    assert_eq!(all, "確認中\n\n結果");
}

pub(super) fn test_connection() -> (Dialog, Control, UnboundedReceiver<Event>) {
    let (events, rx) = unbounded_channel();
    let (tx, _) = oneshot::channel();
    let pending = Reply::default();
    let (updates, receiver) = tokio::sync::mpsc::channel(1);
    let keep = standby::Policy::new(true);
    let waiting = keep.slot.clone();
    let dialog = Dialog {
        keep,
        suggestions: false,
        sample_turn: Mutex::new(None),
        sequence: 3.into(),
        compact: false,
        updates: Mutex::new(receiver),
        sid: "s".into(),
        cwd: std::env::current_dir()
            .unwrap()
            .to_str()
            .unwrap()
            .to_string(),
        model: "gpt-6.3-astra".into(),
        effort: Some("high".into()),
        tier: None,
        thread: Default::default(),
        instructions: "この担当の手順".into(),
        events,
        pending: pending.clone(),
        wsl: None,
    };
    (
        dialog,
        Control {
            waiting,
            updates,
            pending,
            _lifetime: tx,
        },
        rx,
    )
}

fn opened(conn: &Dialog) -> Value {
    json!({"thread":{"id":"abc-1"},"model":conn.model,"cwd":conn.cwd,
        "sandbox":{"type":"readOnly","networkAccess":false},"approvalPolicy":"untrusted","approvalsReviewer":"user"})
}

fn bytes(result: Value, extra: Vec<Value>) -> String {
    [
        json!({"id":1,"result":{}}),
        json!({"id":2,"result":result}),
        json!({"id":3,"result":{"turn":{"id":"one"}}}),
    ]
    .into_iter()
    .chain(extra)
    .map(|r| format!("{r}\n"))
    .collect()
}

fn rows(out: Vec<u8>) -> Vec<Value> {
    String::from_utf8(out)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

fn done() -> Value {
    json!({"method":"turn/completed","params":{"threadId":"abc-1","turn":{"id":"one","status":"completed"}}})
}

#[tokio::test]
async fn compact_only_the_verified_thread_and_wait_for_proof() {
    let start=json!({"method":"turn/started","params":{"threadId":"abc-1","turn":{"id":"one"}}});
    let boundary=json!({"method":"item/completed","params":{"threadId":"abc-1","turnId":"one","item":{"type":"contextCompaction"}}});
    for test in ["ok","new","other","no-boundary","other-turn","tool"] {
        let (mut conn,_control,mut rx)=test_connection();
        conn.compact=true;
        let mut compacted=boundary.clone();
        if test=="other-turn" {compacted["params"]["turnId"]=json!("another");}
        let mut extra=vec![start.clone()];
        if test=="tool" {extra.push(json!({"id":6,"method":"item/commandExecution/requestApproval"}));}
        if test!="no-boundary" {extra.push(compacted);}
        extra.push(done());
        let rows_in=bytes(opened(&conn),extra);
        let mut out=Vec::new();
        let previous=match test {"new"=>None,"other"=>Some("old".to_owned()),_=>Some("abc-1".to_owned())};
        let result=conn.run(&mut rows_in.as_bytes(),&mut out,previous,"",vec![]).await;
        let sent=rows(out);
        assert!(!sent.iter().any(|v|v["method"]=="thread/start" || v["method"]=="turn/start"));
        assert_eq!(result.is_ok(),test=="ok","{test}");
        if test=="ok" {
            assert_eq!(sent.last().unwrap()["method"],"thread/compact/start");
            assert!(matches!(rx.try_recv(),Ok(Event::ContextCompacted{..})));
        } else { assert!(rx.try_recv().is_err()); }
    }
}

#[tokio::test]
async fn check_returned_policy_and_place_before_sending() {
    let (conn, _, _) = test_connection();
    for (pointer, value) in [
        ("/approvalPolicy", json!("never")),
        ("/approvalsReviewer", json!("auto_review")),
        ("/sandbox/type", json!("workspaceWrite")),
        ("/sandbox/networkAccess", json!(true)),
        ("/cwd", json!("other")),
        ("/thread/id", json!("another")),
        ("/model", json!("other-model")),
    ] {
        let mut result = opened(&conn);
        *result.pointer_mut(pointer).unwrap() = value;
        let input = bytes(result, vec![]);
        let mut out = Vec::new();
        assert!(conn
            .run(
                &mut input.as_bytes(),
                &mut out,
                Some("abc-1".into()),
                "never sent",
                vec![]
            )
            .await
            .is_err());
        let requests = rows(out);
        assert_eq!(requests.len(), 3);
        assert_eq!(requests[2]["method"], "thread/resume");
        assert_eq!(requests[2]["params"]["excludeTurns"], true);
        assert_eq!(requests[2]["params"]["approvalPolicy"], "untrusted");
        assert_eq!(requests[2]["params"]["sandbox"], "read-only");
        assert!(!format!("{requests:?}").contains("never sent"));
    }
}

#[tokio::test]
async fn one_turn_waits_for_the_matching_approval_and_streams_once() {
    let (conn, control, mut rx) = test_connection();
    let input = bytes(
        opened(&conn),
        vec![
            json!({"method":"item/started","params":{"threadId":"abc-1","turnId":"one","item":{"id":"cmd","type":"commandExecution","command":"git status","cwd":conn.cwd}}}),
            json!({"method":"item/commandExecution/requestApproval","id":123,"params":{"threadId":"abc-1","turnId":"one","itemId":"cmd","proposedExecpolicyAmendment":["git"]}}),
            json!({"method":"item/completed","params":{"threadId":"abc-1","turnId":"one","item":{"id":"cmd","type":"commandExecution","exitCode":0,"status":"completed"}}}),
            json!({"method":"item/agentMessage/delta","params":{"threadId":"abc-1","turnId":"another","itemId":"m","delta":"違う"}}),
            json!({"method":"item/agentMessage/delta","params":{"threadId":"abc-1","turnId":"one","itemId":"m","delta":"前半"}}),
            json!({"method":"item/completed","params":{"threadId":"abc-1","turnId":"one","item":{"id":"m","type":"agentMessage","text":"前半後半"}}}),
            json!({"method":"thread/tokenUsage/updated","params":{"threadId":"abc-1","turnId":"one",
            "tokenUsage":{"total":{"inputTokens":50,"cachedInputTokens":7,"outputTokens":12},
            "last":{"inputTokens":23,"cachedInputTokens":7,"outputTokens":11,"totalTokens":34},"modelContextWindow":262144}}}),
            done(),
        ],
    );
    let mut out = Vec::new();
    let mut reader = input.as_bytes();
    let run = conn.run(
        &mut reader,
        &mut out,
        None,
        "request",
        vec!["image.png".into()],
    );
    let approve = async {
        assert!(matches!(rx.recv().await, Some(Event::CliSessionId { .. })));
        assert!(matches!(rx.recv().await, Some(Event::SteerReady { turn, .. }) if turn=="one"));
        assert!(matches!(rx.recv().await, Some(Event::ToolUse { .. })));
        let Event::PermissionRequest {
            request_id, input, ..
        } = rx.recv().await.unwrap()
        else {
            panic!()
        };
        assert_eq!(input["command"], "git status");
        assert!(input.get("proposedExecpolicyAmendment").is_none());
        assert!(control.answer("another", "allow").await.is_err());
        assert!(control.answer(&request_id, "unexpected").await.is_err());
        control.answer(&request_id, "allow_once").await.unwrap();
        assert!(control.answer(&request_id, "allow_once").await.is_err());
    };
    let (u, ()) = timeout(Duration::from_secs(3), async { tokio::join!(run, approve) })
        .await
        .unwrap();
    assert_eq!(
        u.unwrap().unwrap(),
        json!({"input_tokens":50,"cached_input_tokens":7,"output_tokens":12,
           "context_tokens":34,"context_limit":262144})
    );
    let output = rows(out);
    assert_eq!(output[3]["params"]["input"][1]["path"], "image.png");
    assert_eq!(output[3]["params"]["effort"], "high");
    assert_eq!(output[4], json!({"id":123,"result":{"decision":"accept"}}));
    assert!(matches!(
        rx.try_recv(),
        Ok(Event::ToolResult {
            is_error: false,
            ..
        })
    ));
    for part in ["前半", "後半"] {
        assert!(matches!(rx.try_recv(),Ok(Event::AssistantText{text,..}) if text==part));
    }
    assert!(rx.try_recv().is_err());
}

#[tokio::test]
async fn never_grant_a_hidden_edit_or_respond_to_another_thread() {
    let (conn, control, mut rx) = test_connection();
    let mut state = Events::default();
    let method = "item/fileChange/requestApproval";
    let p = json!({"itemId":"a"});
    assert_eq!(
        conn.request(method, &p, &state).await.unwrap(),
        json!({"decision":"decline"})
    );
    state.items.insert(
        "a".to_string(),
        json!({"changes":[{"path":"qa.txt","diff":"new line"}]}),
    );
    let answer = async {
        let Event::PermissionRequest {
            request_id, input, ..
        } = rx.recv().await.unwrap()
        else {
            panic!()
        };
        assert_eq!(input["changes"][0]["path"], "qa.txt");
        control.answer(&request_id, "deny").await.unwrap();
    };
    let (result, ()) = tokio::join!(conn.request(method, &p, &state), answer);
    assert_eq!(result.unwrap(), json!({"decision":"decline"}));
    let other = bytes(
        opened(&conn),
        vec![
            json!({"id":42,"method":method,"params":{"threadId":"another","turnId":"one","itemId":"a"}}),
        ],
    );
    let mut out = Vec::new();
    assert!(conn
        .run(
            &mut other.as_bytes(),
            &mut out,
            Some("abc-1".into()),
            "request",
            vec![]
        )
        .await
        .is_err());
    assert_eq!(rows(out).len(), 4);
    // 続きの会話を開けた合図（Ready）は、依頼への答え（SteerReady）より前に出る。画面は、これを CLI から反応があった証拠に数える
    assert!(matches!(rx.try_recv(), Ok(Event::Ready { session_id }) if session_id == conn.sid));
    assert!(matches!(rx.try_recv(), Ok(Event::SteerReady { turn, .. }) if turn=="one"));
    assert!(rx.try_recv().is_err());
}

#[tokio::test]
async fn only_steer_the_active_turn_without_losing_a_partial_notification() {
    for accepted in [true, false] {
        let (conn, control, mut rx) = test_connection();
        let (client, server) = tokio::io::duplex(8192);
        let (input, mut out) = tokio::io::split(client);
        let (reply, mut send) = tokio::io::split(server);
        let mut reader = BufReader::new(input);
        let mut requests = BufReader::new(reply);
        let cli = async {
            let event = json!({"method":"item/agentMessage/delta","params":{
                "itemId":"item","threadId":"abc-1","turnId":"one","delta":"途切れない"
            }}).to_string();
            send.write_all(&event.as_bytes()[..11]).await.unwrap();
            assert!(!control.steer("another", "拒否").unwrap().await.unwrap());
            let receipt = control.steer("one", "追加の指示").unwrap();
            let update = read(&mut requests).await.unwrap();
            assert_eq!(update["method"], "turn/steer");
            assert_eq!(update["params"]["threadId"], "abc-1");
            assert_eq!(update["params"]["expectedTurnId"], "one");
            assert_eq!(update["params"]["input"][0]["text"], "追加の指示");
            send.write_all(&event.as_bytes()[11..]).await.unwrap();
            send.write_all(b"\n").await.unwrap();
            let returned = if accepted { "one" } else { "two" };
            write(&mut send, json!({"id":update["id"],"result":{"turnId":returned}})).await.unwrap();
            assert_eq!(receipt.await.unwrap(), accepted);
            write(&mut send, done()).await.unwrap();
        };
        let (result, ()) = timeout(Duration::from_secs(4), async {
            tokio::join!(conn.events(&mut reader, &mut out, "abc-1", "one", None), cli)
        }).await.unwrap();
        assert!(result.is_ok());
        assert!(matches!(rx.try_recv(), Ok(Event::AssistantText { text, .. }) if text == "途切れない"));
        assert!(rx.try_recv().is_err());
    }
}

#[tokio::test]
async fn request_user_input_returns_only_validated_picks_to_the_right_question() {
    let (conn, control, mut rx) = test_connection();
    let state = Events::default();
    let method = "item/tool/requestUserInput";
    let mut p = json!({"questions":[{"id":"q1","header":"色","question":"好きな色",
        "options":[{"label":"青"},{"label":"白"}]}]});
    let answer = async {
        let Event::PermissionRequest { request_id,tool_name,input,.. } = rx.recv().await.unwrap() else { panic!() };
        assert_eq!(tool_name,"AskUserQuestion");
        assert_eq!(input,p);
        assert!(control.answer(&request_id,"allow_once").await.is_err());
        assert!(control.answer(&request_id,r#"answer:[{"selected":[5]}]"#).await.is_err());
        control.answer(&request_id,r#"answer:[{"selected":[1]}]"#).await.unwrap();
        assert!(control.answer(&request_id,"deny").await.is_err());
    };
    let (result, ()) = tokio::join!(conn.request(method,&p,&state),answer);
    assert_eq!(result.unwrap(),json!({"answers":{"q1":{"answers":["白"]}}}));
    p["questions"][0]["isSecret"]=json!(true);
    assert_eq!(conn.request(method,&p,&state).await.unwrap(),json!({"answers":{}}));
    assert!(rx.try_recv().is_err());
}

#[tokio::test]
async fn permission_scope_is_one_turn_and_blank_requests_fail_closed() {
    let (conn, control, mut rx) = test_connection();
    let state = Events::default();
    let method = "item/permissions/requestApproval";
    let p = json!({"cwd":conn.cwd,"permissions":{"fileSystem":{"write":["example"]}}});
    let answer = async {
        let Event::PermissionRequest {
            request_id, input, ..
        } = rx.recv().await.unwrap()
        else {
            panic!()
        };
        assert_eq!(input["permissions"], p["permissions"]);
        control.answer(&request_id, "allow_once").await.unwrap();
    };
    let (result, ()) = tokio::join!(conn.request(method, &p, &state), answer);
    assert_eq!(
        result.unwrap(),
        json!({"permissions":p["permissions"],"scope":"turn"})
    );
    assert_eq!(
        conn.request(method, &json!({}), &state).await.unwrap()["permissions"],
        json!({})
    );
    assert!(conn
        .request("unknown/requestApproval", &p, &state)
        .await
        .is_err());
}

// 手動で選んだ場合だけ、この端末の契約で確認する。作業先・本文・出力は試験専用。
#[tokio::test]
#[ignore]
async fn installed_cli_approval_and_resume() {
    use super::super::CodexProvider;
    let root = tempfile::Builder::new()
        .prefix("unicrew-dialog-")
        .tempdir()
        .unwrap();
    let mut cmd = crate::build_silent_command("codex");
    use_own_login(&mut cmd);
    let login = cmd
        .current_dir(root.path())
        .args(["login", "status"])
        .output()
        .await
        .unwrap();
    assert!(
        login.status.success()
            && [&login.stdout, &login.stderr]
                .iter()
                .any(|s| String::from_utf8_lossy(s).contains("ChatGPT"))
    );
    let path = root.path().join("qa.txt");
    let (tx, mut rx) = unbounded_channel();
    let opts = SpawnOpts {
        session_id: "qa".into(),
        workspace: Some(root.path().to_str().unwrap().into()),
        system_prompt: "Work only in this test directory. No network or other tools.".into(),
        model: "gpt-6.3-astra".into(),
        effort: Some("low".into()),
        service_tier: None,
        auto_compact_window: None,
        wsl_distro: None,
        claude_connection: Default::default(),
        apps: None,
        papers: None,
        prompt_suggestions: false,
        tool_switches: Default::default(),
        claude_details: None,
        auth_mode: AuthMode::Subscription,
        api_key: None,
        resume_cli_session_id: None,
        resume_on_this_pc: false,
        history_on_this_pc: false,
        permission_mode: PermissionMode::Ask,
    };
    let mut session = Arc::new(CodexProvider::new())
        .spawn_session(opts, tx)
        .await
        .unwrap();
    let mut assigned = 0;
    for allow in [false, true] {
        let prompt = if allow {
            "Now request approval once to create qa.txt containing QA_PASS in this directory with apply_patch. Don’t use any other tool. If refused, stop. Reply only with OK or NO."
        } else {
            "Request approval once to create qa.txt containing QA_PASS in this directory with apply_patch. Don’t use any other tool. If refused, stop. Reply only with OK or NO."
        };
        session.send_user_message(prompt).await.unwrap();
        let mut asked = 0;
        let mut text = false;
        let turn = timeout(Duration::from_secs(180), async {
            while let Some(event) = rx.recv().await {
                match event {
                    Event::CliSessionId { .. } => assigned += 1,
                    Event::AssistantText { text: part, .. } => text |= !part.is_empty(),
                    Event::PermissionRequest {
                        request_id,
                        input,
                        tool_name,
                        ..
                    } => {
                        assert!(!path.exists());
                        let edit = tool_name == "Edit"
                            && input["changes"].as_array().is_some_and(|v| {
                                v.len() == 1
                                    && v[0]["path"].as_str().is_some_and(|s| {
                                        s == "qa.txt" || std::path::Path::new(s) == path
                                    })
                                    && v[0]["diff"].as_str().is_some_and(|s| s.contains("QA_PASS"))
                            });
                        if edit {
                            asked += 1;
                        }
                        session
                            .send_permission_response(
                                &request_id,
                                if edit && allow && asked == 1 {
                                    "allow_once"
                                } else {
                                    "deny"
                                },
                            )
                            .await
                            .unwrap();
                    }
                    Event::Result { subtype, usage, .. } => {
                        assert_eq!(subtype, "success");
                        eprintln!("許可の確認 {asked} 回、使用量の記録 {}", usage.is_some());
                        return true;
                    }
                    Event::Error { message, .. } => {
                        eprintln!("接続の検査に失敗 {message}");
                        return false;
                    }
                    _ => {}
                }
            }
            false
        })
        .await;
        if !matches!(turn, Ok(true)) || !text || asked != 1 || path.exists() != allow {
            session.stop().await.unwrap();
            panic!(
                "許可と結果の照合に失敗。返事 {text}、許可の回数 {asked}、作成 {}",
                path.exists()
            );
        }
    }
    session.stop().await.unwrap();
    assert_eq!(assigned, 1);
    assert_eq!(std::fs::read_to_string(&path).unwrap().trim(), "QA_PASS");
}

#[tokio::test]
async fn standby_hands_off_one_plain_message_and_keeps_policy_and_usage() {
    use std::sync::atomic::AtomicBool;
    let (conn, control, mut replies) = test_connection();
    let (mut peer, read) = tokio::io::duplex(4000);
    let mut input = BufReader::new(read);
    let mut out = vec![];
    let used = |turn:&str,n:u64| json!({"method":"thread/tokenUsage/updated","params":{
        "threadId":"warm-123","turnId":turn, "tokenUsage":{"total":{
        "inputTokens":n,"cachedInputTokens":n/2,"outputTokens":n/2}}}});
    let mut result = opened(&conn);
    result["thread"]["id"]=json!("warm-123");
    let end = |turn:&str| json!({"method":"turn/completed","params":{
        "threadId":"warm-123","turn":{"id":turn,"status":"completed"}}});
    let start = bytes(result, vec![used("one",10), end("one"),
        json!({"method":"thread/status/changed","params":{"threadId":"warm-123","status":{"type":"idle"}}})]);
    peer.write_all(start.as_bytes()).await.unwrap();
    let finished = AtomicBool::new(false);
    let worker = async {
        let first = conn.run(&mut input, &mut out, None, "前半", vec![]).await;
        conn.after(&mut input, &mut out, &finished, first).await;
    };
    let next = async {
        while !matches!(replies.recv().await.unwrap(),Event::Result{..}) {}
        assert!(finished.load(Ordering::Acquire));
        assert!(control.waiting.submit("warm-123","後半").await);
        assert!(!control.waiting.submit("warm-123","重複").await);
        for v in [json!({"id":4,"result":{"turn":{"id":"two"}}}),used("two",26),end("two")] {
            write(&mut peer,v).await.unwrap();
        }
        loop {
            if let Event::Result{usage,..} = replies.recv().await.unwrap() {
                assert_eq!(usage.unwrap()["input_tokens"],16);
                break;
            }
        }
        assert!(!control.waiting.submit("other","取り違え").await);
    };
    timeout(Duration::from_secs(4),async { tokio::join!(worker,next); }).await.unwrap();
    let output=rows(out);
    assert_eq!(output.len(),5);
    assert_eq!(output[4]["method"],"turn/start");
    assert_eq!(output[4]["params"]["input"][0]["text"],"後半");
    assert_eq!(output[4]["params"]["threadId"],"warm-123");
    for key in ["sandboxPolicy","approvalPolicy","approvalsReviewer","effort"] {
        assert_eq!(output[3]["params"][key],output[4]["params"][key]);
    }
}

#[tokio::test]
async fn standby_discards_stale_logins_closed_streams_tools_and_requests() {
    for cause in ["login","eof","command","ask","account","other","image"] {
        let (mut conn, control, mut replies) = test_connection();
        *conn.thread.lock().await=Some("abc-1".into());
        let (mut writer,read)=tokio::io::duplex(500);
        let mut input=BufReader::new(read);
        let mut out=vec![];
        let finished=std::sync::atomic::AtomicBool::new(false);
        match cause {
            "command"=>conn.keep.observe(&json!({"method":"item/started","params":{"item":{"type":"commandExecution"}}})),
            "ask"=>conn.keep.observe(&json!({"method":"approval","id":12})),
            "account"=>conn.keep.observe(&json!({"method":"account/updated"})),
            "image"=> {conn.keep.retire();},
            "other"=>write(&mut writer,json!({"method":"thread/status/changed","params":{"threadId":"other","status":{"type":"idle"}}})).await.unwrap(),
            "eof"=>writer.shutdown().await.unwrap(),
            "login"=>conn.keep.replace_login_for_test(),
            _=>unreachable!()
        }
        timeout(Duration::from_secs(1),conn.after(&mut input,&mut out,&finished,Ok(None))).await.unwrap();
        assert!(matches!(replies.recv().await,Some(Event::Result{..})));
        assert!(!control.waiting.submit("abc-1","古い接続").await);
        assert!(out.is_empty(),"{cause}");
    }
}

#[tokio::test]
async fn sample_reads_only_a_completed_turn_and_never_answers_tool_requests() {
    for kind in ["text","changed","tool","unavailable"] {
        let (mut conn,_control,mut events)=test_connection();
        conn.suggestions=true;
        let packet=match kind {
            "tool"=>json!({"method":"item/commandExecution/requestApproval","id":3}),
            "unavailable"=>json!({"id":3,"error":{"code":-32601}}),
            _=>json!({"id":3,"result":{"text":"次を見せて","responseId":"sample1","sourceTurnId":if kind=="text"{"one"}else{"other"},
                "inputTokens":41,"outputTokens":3,"cachedInputTokens":33}}),
        };
        let packets=format!("{packet}\n");
        let mut input=packets.as_bytes();
        let mut out=vec![];
        let sent=conn.sample(&mut input,&mut out,"abc-1","one").await;
        let sent_packets=rows(out);
        assert_eq!(sent_packets.len(),1);
        assert_eq!(sent_packets[0]["method"],"thread/sample");
        let params=&sent_packets[0]["params"];
        assert!(params["threadId"]=="abc-1" && params["expectedTurnId"]=="one" &&
            params["disableMcp"]==true && params["allowInProgressTurn"]==false);
        assert_eq!(kind=="text",sent.is_ok());
        if kind=="text" {
            assert!(matches!(events.try_recv(),Ok(Event::PromptSuggestion{
                turn:Some(t),usage:Some(u),text:Some(s),..
            }) if t=="one" && u["input_tokens"]==41 && s=="次を見せて"));
        }
        assert!(events.try_recv().is_err());
    }
}
