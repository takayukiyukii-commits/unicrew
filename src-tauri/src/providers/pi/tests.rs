use super::*;
use tokio::io::{AsyncBufReadExt, DuplexStream, Lines};
use tokio::time::timeout;

const SIMPLE: &str = include_str!("testdata/simple.ndjson");
const STOPPED: &str = include_str!("testdata/turn_interrupt_mid_tool.ndjson");
const SOON: Duration = Duration::from_secs(30);

/// Pi の代わりをする相手。
struct Peer {
    from_app: Lines<BufReader<DuplexStream>>,
    to_app: DuplexStream,
    orders: mpsc::UnboundedSender<Order>,
    events: mpsc::UnboundedReceiver<NormalizedEvent>,
    talk: JoinHandle<()>,
}

fn setup() -> Setup {
    Setup { selection: Default::default(), session_id: "s".into(), read_only: false, resumable: false, lost: false }
}

impl Peer {
    fn start(setup: Setup) -> Self {
        let (app_out, peer_in) = tokio::io::duplex(64 * 1024);
        let (to_app, app_in) = tokio::io::duplex(64 * 1024);
        let (orders, inbox) = mpsc::unbounded_channel();
        let (tx, events) = mpsc::unbounded_channel();
        let talk = tokio::spawn(converse(setup, inbox, tx, app_out, app_in));
        Self { from_app: BufReader::new(peer_in).lines(), to_app, orders, events, talk }
    }

    /// 準備が済み、最初の依頼が届いたところまで進める。
    async fn working(setup: Setup) -> Self {
        let mut peer = Self::start(setup);
        peer.order(Order::Prompt("頼む".into()));
        assert_eq!(peer.hear().await["type"], "get_state");
        peer.ready().await;
        peer.state(json!({ "model": { "id": "m" }, "sessionFile": "/pi/one.jsonl" })).await;
        let prompt = peer.hear().await;
        assert_eq!((&prompt["type"], &prompt["message"]), (&json!("prompt"), &json!("頼む")));
        assert!(matches!(peer.event().await, NormalizedEvent::Ready { .. }));
        peer
    }

    fn order(&self, order: Order) {
        assert!(self.orders.send(order).is_ok());
    }

    async fn raw(&mut self, bytes: &[u8]) {
        self.to_app.write_all(bytes).await.unwrap();
    }

    async fn say(&mut self, record: Value) {
        self.raw(format!("{record}\n").as_bytes()).await;
    }

    async fn ready(&mut self) {
        self.say(json!({ "type": "extension_ui_request", "id": "g", "method": "setStatus", "statusKey": GATE_KEY, "statusText": GATE_READY })).await;
    }

    async fn state(&mut self, data: Value) {
        self.say(json!({ "type": "response", "id": "unicrew-state", "command": "get_state", "success": true, "data": data })).await;
    }

    async fn reply(&mut self, stop: &str) {
        self.say(json!({ "type": "message_end", "message": { "role": "assistant", "stopReason": stop, "errorMessage": "秘密 sk-1" } })).await;
    }

    async fn ask(&mut self, id: &str, title: &str, message: &str) {
        self.say(json!({ "type": "extension_ui_request", "id": id, "method": "confirm", "title": title, "message": message })).await;
    }

    async fn hear(&mut self) -> Value {
        let line = timeout(SOON, self.from_app.next_line()).await.expect("届かない").unwrap().expect("閉じた");
        serde_json::from_str(&line).unwrap()
    }

    async fn event(&mut self) -> NormalizedEvent {
        timeout(SOON, self.events.recv()).await.expect("出来事が来ない").expect("終わった")
    }

    /// 終わりの知らせ（種類・使用量・料金）まで読む。途中の出来事も返す。
    async fn result(&mut self) -> (String, Option<Value>, Option<f64>, Vec<NormalizedEvent>) {
        let mut before = Vec::new();
        loop {
            match self.event().await {
                NormalizedEvent::Result { subtype, usage, cost_usd, .. } => return (subtype, usage, cost_usd, before),
                other => before.push(other),
            }
        }
    }

    /// 会話が閉じるまでに出た残りの出来事。
    async fn rest(mut self) -> Vec<NormalizedEvent> {
        timeout(SOON, &mut self.talk).await.expect("終わらない").unwrap();
        let mut all = Vec::new();
        while let Ok(event) = self.events.try_recv() {
            all.push(event);
        }
        all
    }

    /// 記録どおりに返す。記録が UNICREW からの行を待つ所では、同じ種類の行が届くまで待つ。
    async fn replay(&mut self, record: &str) {
        for line in record.lines() {
            let step: Value = serde_json::from_str(line).unwrap();
            if step["from_pi"].is_object() {
                self.say(step["from_pi"].clone()).await;
            } else if step["to_pi"]["type"] != "prompt" {
                if step["to_pi"]["type"] == "clear_queue" {
                    self.order(Order::Stop);
                }
                assert_eq!(self.hear().await["type"], step["to_pi"]["type"]);
            }
        }
    }
}

fn texts(events: &[NormalizedEvent]) -> String {
    events.iter().filter_map(|e| match e {
        NormalizedEvent::AssistantText { text, .. } => Some(text.as_str()),
        _ => None,
    }).collect()
}

fn failed_with(events: &[NormalizedEvent], mark: &str) -> bool {
    matches!(events, [NormalizedEvent::Error { message, .. }, NormalizedEvent::TurnEnded] if message == mark)
}

/// いちばん大事な試験。許可を聞く準備ができていない Pi に、依頼を渡さない。
#[tokio::test]
async fn without_the_gate_signal_no_prompt_is_ever_sent() {
    for ready_text in [None, Some("ready:0")] {
        let mut peer = Peer::start(setup());
        peer.order(Order::Prompt("消して".into()));
        assert_eq!(peer.hear().await["type"], "get_state");
        if let Some(text) = ready_text {
            peer.say(json!({ "type": "extension_ui_request", "id": "g", "method": "setStatus", "statusKey": GATE_KEY, "statusText": text })).await;
        }
        peer.state(json!({ "model": { "id": "m" } })).await;
        // 次に届くのは、閉じた合図だけ。行が届けば、それは送ってはいけない依頼。
        let sent = timeout(SOON, peer.from_app.next_line()).await.expect("待ち続けている").unwrap();
        assert_eq!(sent, None);
        assert!(failed_with(&peer.rest().await, NO_GATE));
    }
}

#[tokio::test]
async fn the_gate_alone_or_a_closed_pi_does_not_start_the_work() {
    let mut peer = Peer::start(setup());
    peer.order(Order::Prompt("頼む".into()));
    peer.ready().await;
    assert!(failed_with(&peer.rest().await, NO_GATE));

    let mut peer = Peer::start(setup());
    peer.to_app.shutdown().await.unwrap();
    assert!(failed_with(&peer.rest().await, NO_GATE));

    // 準備の途中で止めたときは、失敗ではない。
    let peer = Peer::start(setup());
    peer.order(Order::Stop);
    assert!(matches!(peer.rest().await[..], [NormalizedEvent::TurnEnded]));
}

#[tokio::test]
async fn only_agent_settled_ends_the_reply_and_the_next_prompt_waits_for_it() {
    let mut peer = Peer::working(setup()).await;
    peer.order(Order::Prompt("次".into()));
    peer.say(json!({ "type": "agent_end", "messages": [] })).await;
    peer.say(json!({ "type": "message_update", "assistantMessageEvent": { "type": "text_delta", "delta": "まだ" } })).await;
    // agent_end を終わりと読むと、この文の前に Result が来る。
    assert!(matches!(peer.event().await, NormalizedEvent::AssistantText { text, .. } if text == "まだ"));
    assert!(timeout(Duration::from_millis(100), peer.from_app.next_line()).await.is_err(), "終わる前に次を送った");
    peer.say(json!({ "type": "agent_settled" })).await;
    let (subtype, usage, usd, before) = peer.result().await;
    assert_eq!((subtype.as_str(), usage, usd, before.len()), ("success", None, None, 0));
    assert_eq!(peer.hear().await["message"], "次");
}

#[tokio::test]
async fn a_recorded_reply_is_read_and_counted_once() {
    let mut peer = Peer::working(setup()).await;
    peer.replay(SIMPLE).await;
    let (subtype, usage, usd, before) = peer.result().await;
    assert_eq!(subtype, "success");
    assert_eq!(texts(&before), "fixture simple ok");
    assert_eq!(usage.unwrap(), json!({
        "input_tokens": 1786, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0, "output_tokens": 28
    }));
    assert!((usd.unwrap() - 7.710612e-05).abs() < 1e-12);
    assert!(peer.events.try_recv().is_err());
}

#[tokio::test]
async fn a_recorded_stop_is_interrupted_not_failed() {
    let mut peer = Peer::working(setup()).await;
    peer.replay(STOPPED).await;
    let (subtype, usage, _, before) = peer.result().await;
    assert_eq!(subtype, "interrupted");
    assert_eq!(usage.unwrap()["input_tokens"], 1830);
    assert!(before.iter().any(|e| matches!(e, NormalizedEvent::ToolUse { tool_name, .. } if tool_name == "Bash")));
    assert!(before.iter().any(|e| matches!(e, NormalizedEvent::ToolResult { is_error: true, .. })));
    assert!(matches!(peer.rest().await[..], [NormalizedEvent::TurnEnded]));
}

#[tokio::test]
async fn the_answer_to_a_permission_reaches_pi() {
    let mut peer = Peer::working(setup()).await;
    for (id, decision, reply) in [
        ("a", "deny", json!({ "confirmed": false })),
        ("b", "allow_once", json!({ "confirmed": true })),
        ("c", "allow", json!({ "confirmed": true })),
        ("d", "わからない", json!({ "cancelled": true })),
    ] {
        peer.ask(id, "bash", r#"{"command":"rm -rf x"}"#).await;
        let NormalizedEvent::PermissionRequest { request_id, tool_name, input, .. } = peer.event().await else { panic!() };
        assert_eq!((request_id.as_str(), tool_name.as_str()), (id, "Bash"));
        assert_eq!(input, json!({ "command": "rm -rf x" }));
        // 知らない番号や2度目の答えは、何も送らない。
        peer.order(Order::Permission { id: "x".into(), decision: "allow".into() });
        peer.order(Order::Permission { id: id.into(), decision: decision.into() });
        peer.order(Order::Permission { id: id.into(), decision: "allow".into() });
        let mut expected = reply;
        expected["type"] = "extension_ui_response".into();
        expected["id"] = id.into();
        assert_eq!(peer.hear().await, expected);
    }
    // JSON でない説明も、隠さずに見せる。
    peer.ask("e", "deploy", "本番に出す").await;
    assert!(matches!(peer.event().await, NormalizedEvent::PermissionRequest { tool_name, input, .. }
        if tool_name == "deploy" && input == json!({ "text": "本番に出す" })));

    // 答える前に止めた。待っていた確認も、止めた後の確認も許可しない。
    peer.order(Order::Stop);
    assert_eq!(peer.hear().await["type"], "clear_queue");
    assert_eq!(peer.hear().await["type"], "abort");
    peer.ask("f", "bash", "{}").await;
    for id in ["e", "f"] {
        assert_eq!(peer.hear().await, json!({ "type": "extension_ui_response", "id": id, "cancelled": true }));
    }
    peer.say(json!({ "type": "agent_settled" })).await;
    assert_eq!(peer.result().await.0, "interrupted");
}

#[tokio::test]
async fn read_only_work_is_refused_without_asking() {
    let mut peer = Peer::working(Setup { read_only: true, ..setup() }).await;
    peer.ask("a", "write", "{}").await;
    assert_eq!(peer.hear().await["confirmed"], false);
    assert!(peer.events.try_recv().is_err());
}

#[tokio::test]
async fn questions_are_cancelled_with_one_notice_and_updates_get_no_answer() {
    let mut peer = Peer::working(setup()).await;
    for method in ["notify", "setStatus", "select", "input", "editor"] {
        peer.say(json!({ "type": "extension_ui_request", "id": method, "method": method, "message": "m" })).await;
    }
    for id in ["select", "input", "editor"] {
        assert_eq!(peer.hear().await, json!({ "type": "extension_ui_response", "id": id, "cancelled": true }));
    }
    assert!(matches!(peer.event().await, NormalizedEvent::Notice { code, .. } if code == QUESTION));
    assert!(peer.events.try_recv().is_err());
}

#[tokio::test]
async fn lines_are_split_only_at_lf_even_inside_a_character() {
    let mut peer = Peer::working(setup()).await;
    let text = "前\u{2028}後\u{2029}終";
    let line = format!("{}\r\n", json!({ "type": "message_update", "assistantMessageEvent": { "type": "text_delta", "delta": text } }));
    let at = line.find('後').unwrap() + 1;
    peer.raw(&line.as_bytes()[..at]).await;
    tokio::time::sleep(Duration::from_millis(30)).await;
    peer.raw(&line.as_bytes()[at..]).await;
    assert!(matches!(peer.event().await, NormalizedEvent::AssistantText { text: got, .. } if got == text));

    // 長すぎる行と JSON でない行は捨て、その次から読み続ける。
    peer.raw(&vec![b'x'; MAX_LINE + 70_000]).await;
    peer.raw("\nnot json\n".as_bytes()).await;
    peer.say(json!({ "type": "agent_settled" })).await;
    assert_eq!(peer.result().await.0, "success");
}

#[tokio::test]
async fn a_retry_that_works_is_a_success_and_one_that_fails_is_not() {
    for (retried, expected) in [("stop", "success"), ("error", FAILED), ("length", CUT), ("aborted", FAILED)] {
        let mut peer = Peer::working(setup()).await;
        peer.reply("error").await;
        peer.say(json!({ "type": "agent_end", "willRetry": true })).await;
        peer.say(json!({ "type": "auto_retry_start", "attempt": 1 })).await;
        peer.reply(retried).await;
        peer.say(json!({ "type": "auto_retry_end", "success": retried != "error", "finalError": "秘密 sk-1" })).await;
        peer.say(json!({ "type": "agent_settled" })).await;
        assert_eq!(peer.result().await.0, expected);
    }
}

#[tokio::test]
async fn a_handled_or_refused_prompt_does_not_wait_for_agent_settled() {
    let answer = |success: bool, data: Value| json!({ "type": "response", "id": "unicrew-1", "command": "prompt", "success": success, "data": data, "error": "秘密 sk-1" });
    for (reply, expected) in [(answer(true, json!({ "disposition": "handled" })), "success"), (answer(false, Value::Null), FAILED)] {
        let mut peer = Peer::working(setup()).await;
        // ほかの依頼への答えでは終わらない。
        peer.say(json!({ "type": "response", "id": "unicrew-9", "command": "prompt", "success": false })).await;
        peer.say(reply).await;
        assert_eq!(peer.result().await.0, expected);
        peer.order(Order::Prompt("次".into()));
        assert_eq!(peer.hear().await["id"], "unicrew-2");
    }
}

/// 利用者が直せる理由だけを見分ける。Pi の書いた文は、どの出来事にも載せない。
#[tokio::test]
async fn the_kind_of_failure_is_reported_without_the_raw_message() {
    for (message, expected) in [
        ("401 {\"error\":{\"message\":\"秘密 sk-1\"}}", LOGIN),
        ("No API key found for anthropic. 秘密 sk-1", LOGIN),
        ("OAuth authentication failed 秘密 sk-1", LOGIN),
        ("429 秘密 sk-1", LIMIT),
        ("You have hit your ChatGPT usage limit 秘密 sk-1", LIMIT),
        ("403 insufficient credits 秘密 sk-1", LIMIT),
        ("500 秘密 sk-1", FAILED),
        ("4290 秘密 sk-1", FAILED),
        ("", FAILED),
    ] {
        let mut peer = Peer::working(setup()).await;
        peer.say(json!({ "type": "message_end", "message": { "role": "assistant", "stopReason": "error", "errorMessage": message } })).await;
        // やり直しの終わりの文で、先に分かった理由を消さない。
        peer.say(json!({ "type": "auto_retry_end", "success": false, "finalError": "秘密 sk-1" })).await;
        peer.say(json!({ "type": "agent_settled" })).await;
        let (subtype, _, _, before) = peer.result().await;
        assert_eq!((subtype.as_str(), before.len()), (expected, 0), "{message}");

        let mut peer = Peer::working(setup()).await;
        peer.say(json!({ "type": "response", "id": "unicrew-1", "command": "prompt", "success": false, "error": message })).await;
        assert_eq!(peer.result().await.0, expected, "{message}");
    }
}

#[tokio::test]
async fn file_tools_name_their_place_like_the_other_ais() {
    let mut peer = Peer::working(setup()).await;
    for (name, shown) in [("read", "Read"), ("write", "Write"), ("edit", "Edit")] {
        let args = json!({ "path": "D:/work/a.txt", "file_path": "D:/おとり.txt", "content": "x" });
        let wanted = json!({ "file_path": "D:/work/a.txt", "content": "x" });
        peer.say(json!({ "type": "tool_execution_start", "toolCallId": "t", "toolName": name, "args": args })).await;
        assert!(matches!(peer.event().await, NormalizedEvent::ToolUse { tool_name, tool_input, .. } if tool_name == shown && tool_input == wanted));
        if name != "read" {
            peer.ask(name, name, &args.to_string()).await;
            assert!(matches!(peer.event().await, NormalizedEvent::PermissionRequest { tool_name, input, .. } if tool_name == shown && input == wanted));
        }
    }
    // ほかの道具の path は、意味が違うことがあるので触らない。
    peer.say(json!({ "type": "tool_execution_start", "toolCallId": "t", "toolName": "grep", "args": { "path": "src" } })).await;
    assert!(matches!(peer.event().await, NormalizedEvent::ToolUse { tool_name, tool_input, .. } if tool_name == "Grep" && tool_input == json!({ "path": "src" })));
}

/// 組み込みの read・grep・find は聞かずに通る。聞かれた物を「ファイルを読む（低リスク）」と見せない。
#[tokio::test]
async fn a_replaced_read_is_not_shown_as_the_safe_one() {
    let mut peer = Peer::working(setup()).await;
    for (name, shown) in [("read", "read"), ("grep", "grep"), ("find", "find"), ("Read", "read"), ("Glob", "glob")] {
        peer.ask(name, name, r#"{"path":"a"}"#).await;
        assert!(matches!(peer.event().await, NormalizedEvent::PermissionRequest { tool_name, input, .. }
            if tool_name == shown && input == json!({ "path": "a" })), "{name}");
    }
}

#[test]
fn only_a_version_known_to_be_old_is_refused() {
    for old in ["0.84.3", "pi 0.98.9\n", "0.9.0"] {
        assert!(too_old(old), "{old}");
    }
    for fine in ["0.99.0", "pi 0.99.1", "1.0.0", "0.100.0", "", "unknown"] {
        assert!(!too_old(fine), "{fine}");
    }
}

#[tokio::test]
async fn an_unconnected_pi_and_a_crash_are_reported_by_mark_only() {
    let mut peer = Peer::start(setup());
    peer.order(Order::Prompt("頼む".into()));
    peer.ready().await;
    peer.state(json!({ "model": null })).await;
    assert!(matches!(peer.event().await, NormalizedEvent::Ready { .. }));
    peer.say(json!({ "type": "response", "command": "prompt", "success": false, "error": "No model selected" })).await;
    assert!(failed_with(&peer.rest().await, NO_MODEL));

    let mut peer = Peer::working(setup()).await;
    peer.to_app.shutdown().await.unwrap();
    assert!(failed_with(&peer.rest().await, ENDED));

    // 返事の合間に終わっただけなら、失敗ではない。
    let mut peer = Peer::working(setup()).await;
    peer.say(json!({ "type": "agent_settled" })).await;
    assert_eq!(peer.result().await.0, "success");
    peer.to_app.shutdown().await.unwrap();
    assert!(matches!(peer.rest().await[..], [NormalizedEvent::TurnEnded]));
}

#[tokio::test]
async fn a_pi_that_ignores_the_stop_is_given_up_on() {
    let mut peer = Peer::working(setup()).await;
    peer.order(Order::Stop);
    assert_eq!(peer.result().await.0, "interrupted");
    assert!(matches!(peer.rest().await[..], [NormalizedEvent::TurnEnded]));
}

#[tokio::test]
async fn the_conversation_file_is_announced_only_when_it_can_be_resumed() {
    let mut peer = Peer::start(Setup { resumable: true, lost: true, ..setup() });
    peer.ready().await;
    peer.state(json!({ "model": {}, "sessionFile": "/pi/one.jsonl" })).await;
    assert!(matches!(peer.event().await, NormalizedEvent::Ready { .. }));
    assert!(matches!(peer.event().await, NormalizedEvent::CliSessionId { cli_session_id, .. } if cli_session_id == "/pi/one.jsonl"));
    assert!(matches!(peer.event().await, NormalizedEvent::Notice { code, .. } if code == RESUME_LOST));
}

#[test]
fn only_a_conversation_inside_the_pi_folder_is_resumed() {
    let dir = tempfile::tempdir().unwrap();
    let (root, outside) = (dir.path().join("sessions"), dir.path().join("other"));
    for folder in [root.join("work"), outside.clone()] {
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("a.jsonl"), "").unwrap();
        std::fs::write(folder.join("a.txt"), "").unwrap();
    }
    let check = |path: PathBuf| past_conversation(path.to_str().unwrap(), &root);
    let good = root.join("work").join("a.jsonl");
    assert_eq!(check(good.clone()), Some(good));
    assert_eq!(check(root.join("work").join("a.txt")), None);
    assert_eq!(check(root.join("work").join("none.jsonl")), None);
    assert_eq!(check(outside.join("a.jsonl")), None);
    assert_eq!(check(root.join("work").join("..").join("work").join("a.jsonl")), None);
    assert_eq!(check("work/a.jsonl".into()), None);
    assert_eq!(check("".into()), None);
    // 会話置き場の中にあるように見えて、行き先は外のつなぎ。
    let link = root.join("link");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    #[cfg(windows)]
    assert!(std::process::Command::new("cmd").args(["/d", "/c", "mklink", "/J"]).arg(&link).arg(&outside)
        .stdout(Stdio::null()).status().unwrap().success());
    assert!(link.join("a.jsonl").is_file());
    assert_eq!(check(link.join("a.jsonl")), None);
    #[cfg(windows)]
    assert_eq!(check(format!(r"\\localhost\{}", root.join("work").join("a.jsonl").display().to_string().replace(':', "$")).into()), None);
}

#[test]
fn the_gate_is_written_once_and_repaired_when_changed() {
    let dir = tempfile::tempdir().unwrap();
    let path = write_gate(&dir.path().join("pi")).unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), GATE_SOURCE);
    let old = std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000_000);
    std::fs::File::options().write(true).open(&path).unwrap().set_modified(old).unwrap();
    write_gate(&dir.path().join("pi")).unwrap();
    assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), old, "同じ中身なら書かない");
    std::fs::write(&path, "export default () => {}").unwrap();
    write_gate(&dir.path().join("pi")).unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), GATE_SOURCE);
    assert_eq!(std::fs::read_dir(dir.path().join("pi")).unwrap().count(), 1);
    // 合図の名前は、拡張と Rust で同じ。
    assert!(GATE_SOURCE.contains(&format!("\"{GATE_KEY}\", \"{GATE_READY}\"")));
}

/// 本物の子プロセスと本物の拡張で、起動・確認・停止を通す。Pi の代わりは testdata/fake_pi.mjs。
/// cargo test --lib providers::pi -- --ignored
#[tokio::test]
#[ignore = "Node.js 22.18 以降が要る"]
async fn a_real_process_asks_before_acting_and_leaves_nothing_behind() {
    let dir = tempfile::tempdir().unwrap();
    let data = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/providers/pi/testdata/fake_pi.mjs");
    let mut cmd = crate::build_silent_command("node");
    cmd.arg(data).args(["--mode", "rpc", "--extension"]).arg(write_gate(dir.path()).unwrap()).current_dir(dir.path());
    let (tx, mut events) = mpsc::unbounded_channel();
    let mut pi = launch(cmd, setup(), tx).await.unwrap();
    let process = pi.running.clone();
    pi.send_user_message("やって").await.unwrap();
    let mut seen = Vec::new();
    loop {
        match timeout(SOON, events.recv()).await.expect("返事が来ない").expect("終わった") {
            NormalizedEvent::PermissionRequest { request_id, tool_name, .. } => {
                seen.push(tool_name.clone());
                let decision = if tool_name == "Write" { "deny" } else { "allow_once" };
                pi.send_permission_response(&request_id, decision).await.unwrap();
            }
            NormalizedEvent::ToolResult { content, is_error, .. } => seen.push(format!("{content} {is_error}")),
            NormalizedEvent::Error { message, .. } => panic!("{message}"),
            // 3つ目の道具は、子を起動したまま終わらない。
            NormalizedEvent::AssistantText { .. } => break,
            _ => {}
        }
    }
    assert_eq!(seen, ["\"read\" false", "Write", "\"The user did not allow this action.\" true", "Bash"]);
    assert!(process.lock().await.as_ref().unwrap().group.active().unwrap() >= 1);
    timeout(SOON, pi.stop()).await.unwrap().unwrap();
    assert!(process.lock().await.is_none());
    // 孫は1秒ごとに書き足す。止めた後は増えない。
    let beat = || std::fs::read_to_string(dir.path().join("beat.txt")).unwrap().len();
    let last = beat();
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!(beat(), last);
    let mut ends = Vec::new();
    while let Some(event) = events.recv().await {
        ends.push(event);
    }
    assert!(matches!(&ends[..], [NormalizedEvent::Result { subtype, .. }, NormalizedEvent::TurnEnded] if subtype == "interrupted"));
}

#[tokio::test]
async fn only_the_selected_pi_label_reaches_the_request_once() {
    let mut peer = Peer::working(setup()).await;
    for (id, decision, expected) in [
        ("a", r#"answer:[{"selected":[1]}]"#, Some("青")),
        ("b", r#"answer:[{"selected":[],"text":"黄"}]"#, None),
        ("c", "allow", None),
    ] {
        peer.say(json!({"type":"extension_ui_request","id":id,"method":"select","title":"色","options":["赤","青"]})).await;
        assert!(matches!(peer.event().await, NormalizedEvent::PermissionRequest { request_id, tool_name, input, .. }
            if request_id == id && tool_name == "AskUserQuestion" && input["questions"][0]["options"][1]["label"] == "青"));
        for _ in 0..2 {
            peer.order(Order::Permission {id:id.into(),decision:decision.into()});
        }
        let answer = peer.hear().await;
        assert_eq!(answer["id"], id);
        assert_eq!(answer["value"].as_str(), expected);
        assert_eq!(answer["cancelled"] == true, expected.is_none());
    }
    for other in [json!(["A","A"]),json!(["", "B"]),json!([]),json!(["A",false])] {
        assert!(choices(&json!({"title":"色","options":other})).is_none());
    }
    assert!(choices(&json!({"title":"色","options":["A"],"isSecret":true})).is_none());
}

#[tokio::test]
async fn mismatched_pi_model_provider_or_effort_never_gets_the_prompt() {
    for (provider, id, level) in [("qa","a","low"), ("other","b","low"), ("qa","b","off")] {
        let selection = catalog::Selection::parse("uc-pi:qa/b",Some("low")).unwrap();
        let mut peer = Peer::start(Setup {selection,..setup()});
        peer.order(Order::Prompt("渡さない".into()));
        assert_eq!(peer.hear().await["type"], "get_state");
        peer.ready().await;
        peer.state(json!({"model":{"id":id,"provider":provider},"thinkingLevel":level})).await;
        assert_eq!(timeout(SOON, peer.from_app.next_line()).await.unwrap().unwrap(), None);
        assert!(failed_with(&peer.rest().await, catalog::MISMATCH));
    }
}
