use super::*;
use std::process::Stdio;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::mpsc,
};

fn fixture() -> (Bridge, mpsc::UnboundedReceiver<Invocation>) {
    fixture_with(false)
}

fn fixture_with(settings: bool) -> (Bridge, mpsc::UnboundedReceiver<Invocation>) {
    let (tx, rx) = mpsc::unbounded_channel();
    let bridge = Bridge::from_context(Context {
        settings,
        workspace: false,
        outside: None,
        groups: vec![ToolGroup::Delegation, ToolGroup::Project, ToolGroup::Mcp, ToolGroup::Question, ToolGroup::Output],
        owner: "main".into(),
        session: "test-conversation".into(),
        active: Arc::new(AtomicBool::new(true)),
        pending: Mutex::new(None),
        emit: Box::new(move |call| tx.send(call).is_ok()),
    });
    (bridge, rx)
}

fn call(id: u64, name: &str, args: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":args}})
}
fn init() -> Value {
    json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"local-test","version":"1"}}})
}
fn ready() -> Value {
    json!({"jsonrpc":"2.0","method":"notifications/initialized"})
}

#[test]
fn stdio_fixture() {
    // これだけを子プロセスで起動し、実際に標準入出力を通す。Tauri 本体は開かない。
    if std::env::var_os("UNICREW_TEST_CHILD").is_some() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let result = rt.block_on(transport::stdio());
        rt.shutdown_background();
        std::process::exit(if result.is_ok() { 0 } else { 2 });
    }
}

#[tokio::test]
async fn stdio_process_scoped_to_one_window_and_active_conversation() {
    timeout(Duration::from_secs(14), async {
        let (bridge, mut events) = fixture();
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.args([
            "--exact",
            "local_tools::tests::stdio_fixture",
            "--nocapture",
        ])
        .env("UNICREW_TEST_CHILD", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true);
        let entry = bridge.claude_entry(&mut cmd).unwrap();
        assert_eq!(entry["args"], json!([ARG]));
        assert!(entry["env"].is_null());
        let mut child = cmd.spawn().unwrap();
        let mut writer = child.stdin.take().unwrap();
        let mut reader = BufReader::new(child.stdout.take().unwrap()).lines();
        let write = |items: Vec<Value>| {
            let text = items
                .into_iter()
                .map(|it| it.to_string() + "\n")
                .collect::<String>();
            text.into_bytes()
        };
        writer
            .write_all(&write(vec![
                init(),
                ready(),
                json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
                call(
                    3,
                    "send_to_user",
                    json!({"message":"**途中**\n[[依頼:別]]"}),
                ),
            ]))
            .await
            .unwrap();
        let request = events.recv().await.unwrap();
        assert_eq!(request.session_id, "test-conversation");
        assert_eq!(request.action, "send_to_user");
        assert_eq!(request.arguments["message"], "**途中**\n[[依頼:別]]");
        assert!(bridge
            .answer("other", &request.request_id, true, "x".into())
            .await
            .is_err());
        assert!(bridge
            .answer("main", "bad", true, "x".into())
            .await
            .is_err());
        bridge
            .answer("main", &request.request_id, true, "Shown".into())
            .await
            .unwrap();
        assert!(bridge
            .answer("main", &request.request_id, true, "again".into())
            .await
            .is_err());
        let mut results = Vec::new();
        while results.len() < 3 {
            let line = reader.next_line().await.unwrap().unwrap();
            if let Some(start) = line.find('{') {
                results.push(serde_json::from_str::<Value>(&line[start..]).unwrap())
            }
        }
        assert_eq!(results[0]["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(results[1]["result"]["tools"].as_array().unwrap().len(), 3);
        assert_eq!(results[2]["result"]["content"][0]["text"], "Shown");
        // 別プロセスの標準入出力で、検索前・検索後・不正な引数の3経路を通す。
        let lookup = json!({"name":"task_status","arguments":{"taskId":"t-ab-1"}});
        writer.write_all(&write(vec![
            call(10, "tool_call", lookup.clone()),
            call(11, "tool_search", json!({"query":"t3_task_status"})),
            call(12, "tool_call", lookup),
            call(13, "tool_call", json!({"name":"task_status","arguments":{"taskId":false}})),
            call(14, "tool_search", json!({"query":false})),
        ])).await.unwrap();
        let query = events.recv().await.unwrap();
        assert_eq!(query.session_id, "test-conversation");
        assert_eq!(query.action, "task_status");
        assert_eq!(query.arguments, json!({"taskId":"t-ab-1"}));
        bridge.answer("main", &query.request_id, true, "QA reported".into()).await.unwrap();
        for id in 10..=14 {
            let row: Value = serde_json::from_str(&reader.next_line().await.unwrap().unwrap()).unwrap();
            assert_eq!(row["id"], id);
            assert_eq!(row["result"]["isError"], id == 10 || id >= 13);
            let data = row["result"]["content"][0]["text"].as_str().unwrap();
            if id == 11 { assert!(data.contains("task_status") && data.contains("taskId")); }
            if id == 12 { assert_eq!(data, "QA reported"); }
        }
        assert!(events.try_recv().is_err());
        bridge.context.active.store(false, Ordering::Release);
        writer
            .write_all(&write(vec![call(
                4,
                "send_to_user",
                json!({"message":"after"}),
            )]))
            .await
            .unwrap();
        let deny: Value =
            serde_json::from_str(&reader.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(deny["result"]["isError"], true);
        assert!(events.try_recv().is_err());
        bridge.revoke();
        assert!(child.wait().await.unwrap().success());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn lookup_and_arguments_are_per_process() {
    let (bridge, mut events) = fixture();
    let nested = |id| {
        call(
            id,
            "tool_call",
            json!({"name":"submit_output","arguments":{"json":"{\"n\":2}"}}),
        )
    };
    let requests = [
        call(0, "send_to_user", json!({"message":"early"})),
        init(),
        ready(),
        nested(2),
        call(3, "tool_search", json!({"query":"output json"})),
        call(
            4,
            "tool_call",
            json!({"name":"submit_output","arguments":{"json":"[1]"}}),
        ),
        call(5, "send_to_user", json!({"message":"no","to":"someone"})),
        call(6, "html_render", json!({"html":"n/a"})),
        nested(7),
    ];
    let input = requests
        .iter()
        .map(|r| r.to_string() + "\r\n")
        .collect::<String>();
    let mut out = Vec::new();
    let mut reader = BufReader::new(input.as_bytes());
    let ack = async {
        let msg = events.recv().await.unwrap();
        assert_eq!(msg.action, "submit_output");
        bridge
            .answer("main", &msg.request_id, true, "Saved".into())
            .await
            .unwrap();
    };
    let (served, _) = timeout(Duration::from_secs(3), async {
        tokio::join!(catalog::serve(&mut reader, &mut out, &bridge.context), ack)
    })
    .await
    .unwrap();
    served.unwrap();
    let rows = std::str::from_utf8(&out)
        .unwrap()
        .lines()
        .map(|s| serde_json::from_str::<Value>(s).unwrap())
        .collect::<Vec<_>>();
    assert_eq!(rows.len(), 8);
    assert!(rows[0]["error"].is_object());
    for n in [2, 4, 5, 6] {
        assert_eq!(rows[n]["result"]["isError"], true)
    }
    assert!(rows[3]["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("submit_output"));
    assert_eq!(rows[7]["result"]["isError"], false);
    assert!(events.try_recv().is_err());
}

/// 追補630：設定の道具は本人が許したときだけ見つかり、呼べる。
async fn settings_rows(settings: bool) -> (Vec<Value>, Vec<String>) {
    let (bridge, mut events) = fixture_with(settings);
    let requests = [
        init(),
        ready(),
        call(2, "tool_search", json!({"query":"settings"})),
        call(3, "tool_call", json!({"name":"settings_read","arguments":{}})),
        call(4, "tool_call", json!({"name":"settings_change","arguments":{"changes":{"colorMode":"dark"}}})),
        call(5, "tool_call", json!({"name":"settings_change","arguments":{"changes":"dark"}})),
    ];
    let input = requests.iter().map(|r| r.to_string() + "\n").collect::<String>();
    let mut out = Vec::new();
    let mut reader = BufReader::new(input.as_bytes());
    let mut actions = Vec::new();
    let ack = async {
        if !settings {
            return Vec::new();
        }
        for _ in 0..2 {
            let msg = events.recv().await.unwrap();
            actions.push(msg.action.clone());
            bridge.answer("main", &msg.request_id, true, "ok".into()).await.unwrap();
        }
        actions
    };
    let (served, actions) = timeout(Duration::from_secs(3), async {
        tokio::join!(catalog::serve(&mut reader, &mut out, &bridge.context), ack)
    })
    .await
    .unwrap();
    served.unwrap();
    assert!(events.try_recv().is_err());
    let rows = std::str::from_utf8(&out).unwrap().lines()
        .map(|s| serde_json::from_str::<Value>(s).unwrap()).collect();
    (rows, actions)
}

#[tokio::test]
async fn settings_tools_appear_only_when_allowed() {
    let (rows, actions) = settings_rows(false).await;
    let found = rows[1]["result"]["content"][0]["text"].as_str().unwrap().to_owned();
    assert!(!found.contains("settings_read") && !found.contains("settings_change"), "{found}");
    for n in [2, 3, 4] {
        assert_eq!(rows[n]["result"]["isError"], true);
    }
    assert!(actions.is_empty());

    let (rows, actions) = settings_rows(true).await;
    let found = rows[1]["result"]["content"][0]["text"].as_str().unwrap().to_owned();
    assert!(found.contains("settings_read") && found.contains("settings_change"), "{found}");
    assert_eq!(rows[2]["result"]["isError"], false);
    assert_eq!(rows[3]["result"]["isError"], false);
    // 形の違う changes は画面に届く前に止める。
    assert_eq!(rows[4]["result"]["isError"], true);
    assert_eq!(actions, ["settings_read", "settings_change"]);
}

#[tokio::test]
async fn task_tools_send_only_current_assignment_arguments() {
    let (bridge, mut events) = fixture();
    let mut requests = vec![init(), ready(), call(2, "tool_search", json!({"query":"task"}))];
    let names = ["delegate_task", "task_status", "task_cancel", "task_resume"];
    for (i, name) in names.iter().enumerate() {
        let args = if i == 0 { json!({"address":"codex.1","task":"read the document"}) }
            else { json!({"taskId":"t-ab-1"}) };
        requests.push(call(3 + i as u64, "tool_call", json!({"name":name,"arguments":args})));
    }
    let assign = |id, options: Value| {
        let mut args = json!({"address":"codex.1","task":"check"});
        args.as_object_mut().unwrap().extend(options.as_object().unwrap().clone());
        call(id, "tool_call", json!({"name":"delegate_task","arguments":args}))
    };
    requests.push(assign(7, json!({"role":"review","runtimeMode":"approval-required","mode":"wait","timeoutMs":45000})));
    for (i, invalid) in [
        json!({"permissions":"other"}), json!({"role":"owner"}), json!({"runtimeMode":"full-access"}),
        json!({"mode":"async","timeoutMs":1}), json!({"timeoutMs":1}), json!({"mode":"wait","timeoutMs":0}),
        json!({"mode":"wait","timeoutMs":45001}), json!({"mode":"wait","timeoutMs":1.5}),
    ].into_iter().enumerate() {
        requests.push(assign(10 + i as u64, invalid));
    }
    requests.push(call(8, "tool_call", json!({"name":"task_resume","arguments":{"taskId":"t-ab-1","by":"user"}})));
    requests.push(call(9, "tool_call", json!({"name":"task_cancel","arguments":{"taskId":null}})));
    let input = requests.iter().map(|r| r.to_string() + "\n").collect::<String>();
    let mut out = Vec::new();
    let mut reader = BufReader::new(input.as_bytes());
    let ack = async {
        for name in names.into_iter().chain(["delegate_task"]) {
            let msg = events.recv().await.unwrap();
            assert_eq!(msg.action, name);
            bridge.answer("main", &msg.request_id, true, "ok".into()).await.unwrap();
        }
    };
    let (served, ()) = timeout(Duration::from_secs(3), async {
        tokio::join!(catalog::serve(&mut reader, &mut out, &bridge.context), ack)
    }).await.unwrap();
    served.unwrap();
    let rows: Vec<Value> = std::str::from_utf8(&out).unwrap().lines().map(|s| serde_json::from_str(s).unwrap()).collect();
    assert_eq!(rows.len(), 17);
    for (i, row) in rows.iter().enumerate().skip(2) {
        assert_eq!(row["result"]["isError"], i >= 7);
    }
    assert!(events.try_recv().is_err());
}

#[tokio::test]
async fn question_and_project_tools_reject_extra_fields() {
    let (bridge, mut events) = fixture();
    let requests = [
        init(),
        ready(),
        call(2, "tool_search", json!({"query":"question"})),
        call(3, "tool_call", json!({"name":"question_read","arguments":{"threadId":"other"}})),
        call(4, "tool_call", json!({"name":"question_answer","arguments":{"requestId":"q","answer":"ok","allow":true}})),
        call(5, "tool_search", json!({"query":"project"})),
        call(6, "tool_call", json!({"name":"project_read","arguments":{"offset":-1}})),
        call(7, "tool_call", json!({"name":"project_propose","arguments":{"action":"register","title":"Title","path":"other"}})),
    ];
    let input = requests.iter().map(|r| r.to_string() + "\n").collect::<String>();
    let mut out = Vec::new();
    let mut reader = BufReader::new(input.as_bytes());
    timeout(Duration::from_secs(3), catalog::serve(&mut reader, &mut out, &bridge.context)).await.unwrap().unwrap();
    let rows: Vec<Value> = String::from_utf8(out).unwrap().lines().map(|s| serde_json::from_str(s).unwrap()).collect();
    let found = rows[1]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(found.contains("question_read") && found.contains("question_answer"));
    let projects = rows[4]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(projects.contains("project_read") && projects.contains("project_propose"));
    assert_eq!(rows[5]["result"]["isError"], true);
    assert_eq!(rows[6]["result"]["isError"], true);
    assert_eq!(rows[2]["result"]["isError"], true);
    assert_eq!(rows[3]["result"]["isError"], true);
    assert!(events.try_recv().is_err());
}

#[tokio::test]
async fn mcp_tools_reject_extra_fields() {
    let (bridge, mut events) = fixture();
    let requests = [
        init(),
        ready(),
        call(2, "tool_search", json!({"query":"mcp"})),
        call(3, "tool_call", json!({"name":"mcp_read","arguments":{"offset":-1}})),
        call(4, "tool_call", json!({"name":"mcp_propose","arguments":{"name":"a","use":"off","scope":"shared","command":"x"}})),
        call(5, "tool_call", json!({"name":"mcp_propose","arguments":{"name":"a","use":"off"}})),
    ];
    let input = requests.iter().map(|r| r.to_string() + "\n").collect::<String>();
    let mut out = Vec::new();
    let mut reader = BufReader::new(input.as_bytes());
    timeout(Duration::from_secs(3), catalog::serve(&mut reader, &mut out, &bridge.context)).await.unwrap().unwrap();
    let rows: Vec<Value> = String::from_utf8(out).unwrap().lines().map(|s| serde_json::from_str(s).unwrap()).collect();
    let found = rows[1]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(found.contains("mcp_read") && found.contains("mcp_propose"));
    assert_eq!(rows[2]["result"]["isError"], true);
    assert_eq!(rows[3]["result"]["isError"], true);
    assert_eq!(rows[4]["result"]["isError"], true);
    assert!(events.try_recv().is_err());
}

#[tokio::test]
async fn codex_configuration_has_only_variable_names() {
    let (bridge, _) = fixture();
    let mut cmd = Command::new("codex");
    bridge.codex_arg(&mut cmd).unwrap();
    let options = cmd
        .as_std()
        .get_args()
        .map(|a| a.to_str().unwrap())
        .collect::<Vec<_>>();
    let cfg: toml::Value = toml::from_str(options[1]).unwrap();
    let entry = &cfg["mcp_servers"][SERVER];
    assert_eq!(entry["args"][0].as_str(), Some(ARG));
    assert_eq!(entry["env_vars"].as_array().unwrap().len(), 2);
    for (_, value) in cmd.as_std().get_envs() {
        assert!(!options[1].contains(value.unwrap().to_str().unwrap()));
    }
}

#[tokio::test]
async fn checks_join_and_read_limits() {
    let (bridge, mut events) = fixture();
    let one = transport::random().unwrap();
    let two = transport::random().unwrap();
    assert_ne!(one, two);
    let legitimate: [u8; 32] = <sha2::Sha256 as sha2::Digest>::digest(one.as_bytes()).into();
    let (mut client, server) = tokio::io::duplex(8192);
    client
        .write_all(format!("{two}\n{}\n", init()).as_bytes())
        .await
        .unwrap();
    let r = transport::handle(server, legitimate, bridge.context.clone()).await;
    assert_eq!(r.unwrap_err().kind(), std::io::ErrorKind::PermissionDenied);
    assert!(events.try_recv().is_err());
    let mut read = BufReader::with_capacity(2, &b"ab\r\nxyz\nlonger"[..]);
    assert_eq!(
        transport::line(&mut read, 4).await.unwrap(),
        Some(b"ab".to_vec())
    );
    assert_eq!(
        transport::line(&mut read, 3).await.unwrap(),
        Some(b"xyz".to_vec())
    );
    assert!(transport::line(&mut read, 4).await.is_err());
}

#[tokio::test]
async fn modern_stdio_checks_each_request_and_keeps_legacy_state_separate() {
    let (bridge, mut events) = fixture();
    let request = |id, method| json!({"jsonrpc":"2.0","id":id,"method":method,"params":{"_meta":{
        "io.modelcontextprotocol/protocolVersion":"2026-07-28",
        "io.modelcontextprotocol/clientCapabilities":{}}}});
    let mut missing = request(3, "tools/list");
    missing["params"]["_meta"].as_object_mut().unwrap().remove("io.modelcontextprotocol/clientCapabilities");
    let mut unknown = request(4, "server/discover");
    unknown["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"] = json!("2099-01-01");
    let mut direct = request(2, "tools/call");
    direct["params"]["name"] = json!("tool_call");
    direct["params"]["arguments"] = json!({"name":"task_status","arguments":{"taskId":"mysub"}});
    let mut forbidden = direct.clone();
    forbidden["params"]["arguments"]["name"] = json!("settings_read");
    forbidden["params"]["arguments"]["arguments"] = json!({});
    let messages = [
        request(1,"tools/list"), direct, missing, unknown, request(5,"server/discover"),
        forbidden, call(7, "task_status", json!({})), init(), ready(),
        json!({"jsonrpc":"2.0","id":8,"method":"tools/list"}),
    ];
    let text = messages.iter().map(|r| r.to_string() + "\n").collect::<String>();
    let mut out = Vec::new();
    let mut reader = BufReader::new(text.as_bytes());
    let ack = async {
        let ev = events.recv().await.unwrap();
        assert_eq!(ev.action, "task_status");
        bridge.answer("main", &ev.request_id, true, "checked".into()).await.unwrap();
    };
    let (result, _) = timeout(Duration::from_secs(3), async {
        tokio::join!(catalog::serve(&mut reader, &mut out, &bridge.context), ack)
    }).await.unwrap();
    result.unwrap();
    let rows: Vec<Value> = String::from_utf8(out).unwrap().lines().map(|s| serde_json::from_str(s).unwrap()).collect();
    for i in [0, 1, 4, 5] {
        assert_eq!(rows[i]["result"]["resultType"], "complete");
        assert_eq!(rows[i]["result"]["_meta"]["io.modelcontextprotocol/serverInfo"]["name"], SERVER);
    }
    for i in [0, 4] {
        assert_eq!(rows[i]["result"]["ttlMs"], 0);
        assert_eq!(rows[i]["result"]["cacheScope"], "private");
    }
    for i in [1, 5, 7, 8] {
        assert!(rows[i]["result"].get("ttlMs").is_none());
        assert!(rows[i]["result"].get("cacheScope").is_none());
    }
    assert_eq!(rows[1]["result"]["content"][0]["text"], "checked");
    assert_eq!(rows[2]["error"]["code"], -32602);
    assert_eq!(rows[3]["error"]["code"], -32022);
    assert_eq!(rows[3]["error"]["data"]["requested"], "2099-01-01");
    assert_eq!(rows[3]["error"]["data"]["supported"], rows[4]["result"]["supportedVersions"]);
    assert_eq!(rows[4]["result"]["supportedVersions"][0], "2026-07-28");
    assert_eq!(rows[5]["result"]["isError"], true);
    assert_eq!(rows[6]["error"]["code"], -32602);
    assert_eq!(rows[7]["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(rows[8]["result"]["tools"], rows[0]["result"]["tools"]);
    assert!(rows[8]["result"].get("resultType").is_none());
    assert!(events.try_recv().is_err());
}
