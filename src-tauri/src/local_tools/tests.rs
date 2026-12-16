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
