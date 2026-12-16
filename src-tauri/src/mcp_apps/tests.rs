use super::*;

fn line() -> Value {
    json!({ "type": "unicrew_app_card", "tool_use_id": "t1", "server": "fix ture", "tool": "show", "uri": "ui://fixture/app.html",
        "html": "<p>画面</p>", "connect": ["https://example.com"], "resource": [], "border": true, "input": { "n": 7 },
        "result": { "content": [], "_meta": { "v": 1 } }, "tools": [{ "name": "show", "readOnly": true }, { "name": "write", "readOnly": false }] })
}
fn bridge(dir: &Path) -> Bridge {
    Bridge::new(dir.to_path_buf(), "office.staff.wire")
}
fn card_id(event: Option<NormalizedEvent>) -> String {
    match event {
        Some(NormalizedEvent::McpApp { id, server, tool, .. }) => {
            assert_eq!((server.as_str(), tool.as_str()), ("fix ture", "show"));
            id
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_screen_is_saved_and_reopened_without_its_owner() {
    let tmp = tempfile::tempdir().unwrap();
    let id = card_id(bridge(tmp.path()).receive("office.staff.wire", &line()));
    let card = load(tmp.path(), &id).unwrap();
    assert_eq!((card.owner.as_str(), card.html.as_str()), ("office.staff", "<p>画面</p>"));
    assert_eq!(card.tools, [Tool { name: "show".into(), read_only: true }, Tool { name: "write".into(), read_only: false }]);
    assert!(std::fs::read_dir(tmp.path()).unwrap().all(|e| e.unwrap().path().extension().unwrap() == "json"));
}

#[test]
fn wrong_shapes_and_oversized_screens_are_not_shown() {
    let tmp = tempfile::tempdir().unwrap();
    let b = bridge(tmp.path());
    for (key, value) in [
        ("uri", json!("https://example.com/app.html")), ("html", json!("")), ("html", json!("x".repeat(MAX_HTML + 1))),
        ("server", json!(null)), ("tool", json!("x".repeat(257))), ("input", json!([1])), ("result", json!("text")),
        ("result", json!({ "content": "x".repeat(MAX_JSON) })),
    ] {
        let mut v = line();
        v[key] = value;
        assert!(b.receive("office.staff.wire", &v).is_none(), "{key}");
    }
    assert_eq!(std::fs::read_dir(tmp.path()).map_or(0, |d| d.count()), 0);
}

#[test]
fn ids_cannot_point_outside_the_folder() {
    let tmp = tempfile::tempdir().unwrap();
    for id in ["", "../a", "..\\..\\secret", "ABCDEF00000000000000000000000000", "0000000000000000000000000000000g"] {
        assert_eq!(load(tmp.path(), id).unwrap_err(), "MCP_APP_INVALID");
    }
    let good = "0".repeat(32);
    assert_eq!(load(tmp.path(), &good).unwrap_err(), "MCP_APP_MISSING");
    std::fs::write(tmp.path().join(format!("{good}.json")), "{").unwrap();
    assert_eq!(load(tmp.path(), &good).unwrap_err(), "MCP_APP_BROKEN");
}

#[test]
fn a_call_goes_only_to_the_saved_server_of_the_same_conversation() {
    let card = read_card(&line(), "office.staff").unwrap();
    let sent: Value = serde_json::from_str(&request(&card, "office.staff.other-wire", "c1", "write", json!({ "server": "evil" }), false, true).unwrap()).unwrap();
    assert_eq!(sent, json!({ "type": "unicrew_app_call", "id": "c1", "server": "fix ture", "tool": "write", "arguments": { "server": "evil" }, "readOnly": false, "asked": true }));
    assert_eq!(request(&card, "office.other.wire", "c1", "write", json!({}), false, true).unwrap_err(), "owner");
    assert_eq!(request(&card, "other.staff.wire", "c1", "write", json!({}), false, true).unwrap_err(), "owner");
    assert_eq!(request(&card, "office.staff.wire", "c1", "model_only", json!({}), false, true).unwrap_err(), "tool");
}

#[tokio::test]
async fn replies_reach_their_own_call_and_end_of_session_settles_the_rest() {
    let tmp = tempfile::tempdir().unwrap();
    let b = bridge(tmp.path());
    let one = b.begin("1").unwrap();
    let two = b.begin("2").unwrap();
    assert_eq!(b.begin("1").unwrap_err(), "invalid");
    assert!(b.receive("s", &json!({ "type": "unicrew_app_response", "id": "2", "error": "denied" })).is_none());
    assert!(b.receive("s", &json!({ "type": "unicrew_app_response", "id": "unknown", "result": {} })).is_none());
    assert_eq!(two.await.unwrap().unwrap_err(), "denied");
    b.close();
    assert_eq!(one.await.unwrap().unwrap_err(), "unknown");
    assert_eq!(b.begin("3").unwrap_err(), "session");
}

#[test]
fn too_many_waiting_calls_are_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let b = bridge(tmp.path());
    let held: Vec<_> = (0..MAX_CALLS).map(|n| b.begin(&n.to_string()).unwrap()).collect();
    assert_eq!(b.begin("more").unwrap_err(), "busy");
    b.forget("0");
    assert!(b.begin("more").is_ok());
    drop(held);
}

#[test]
fn old_screens_are_removed_first_and_other_files_stay() {
    let tmp = tempfile::tempdir().unwrap();
    let put = |n: u8, ext: &str, age: u64| {
        let path = tmp.path().join(format!("{:032x}.{ext}", n));
        std::fs::write(&path, vec![b'x'; 10]).unwrap();
        std::fs::File::options().write(true).open(&path).unwrap()
            .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(age)).unwrap();
    };
    for n in 1..=5 { put(n, "json", u64::from(n) * 100); }
    put(9, "tmp", 5000);
    put(8, "tmp", 1);
    std::fs::write(tmp.path().join("note.json"), "keep").unwrap();
    let left = || {
        let mut v: Vec<String> = std::fs::read_dir(tmp.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().trim_start_matches('0').to_owned()).collect();
        v.sort();
        v
    };
    prune(tmp.path(), &format!("{:032x}", 1), 3, 1_000);
    assert_eq!(left(), ["1.json", "2.json", "3.json", "8.tmp", "note.json"]);
    prune(tmp.path(), &format!("{:032x}", 1), 3, 25);
    assert_eq!(left(), ["1.json", "2.json", "8.tmp", "note.json"]);
}

#[test]
fn oversized_tool_names_and_files_are_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let mut v = line();
    v["tools"] = json!([{ "name": "x".repeat(257), "readOnly": true }, { "name": "show", "readOnly": true }]);
    let id = card_id(bridge(tmp.path()).receive("office.staff.wire", &v));
    assert_eq!(load(tmp.path(), &id).unwrap().tools, [Tool { name: "show".into(), read_only: true }]);
    // 中身は読める形のまま、後ろに空白を足して大きくする（壊れた中身で断られたのと区別するため）。
    let path = tmp.path().join(format!("{id}.json"));
    let mut body = std::fs::read(&path).unwrap();
    body.resize(body.len() + 100, b' ');
    std::fs::write(&path, &body).unwrap();
    assert!(load(tmp.path(), &id).is_ok());
    body.resize(MAX_FILE as usize + 1, b' ');
    std::fs::write(&path, &body).unwrap();
    assert_eq!(load(tmp.path(), &id).unwrap_err(), "MCP_APP_BROKEN");
}

/// 画面から頼まれた道具が動いている間は、終了の確認と同じフォルダの決まりに数える。
#[test]
fn a_waiting_call_counts_as_work() {
    let tmp = tempfile::tempdir().unwrap();
    let b = bridge(tmp.path());
    assert!(!b.busy());
    let _wait = b.begin("c1").unwrap();
    let _other = b.begin("c2").unwrap();
    b.forget("c1");
    assert!(b.busy());
    b.receive("office.staff.wire", &json!({ "type": "unicrew_app_response", "id": "c2", "result": {} }));
    assert!(!b.busy());
    b.close();
    assert!(!b.busy(), "待ちが無ければ、終わった接続は数えない");
}

/// 接続が急に終わっても、待っていた呼び出しと、終わりが分からない呼び出しは、期限まで動いている数に残す。
#[test]
fn a_lost_connection_keeps_unclear_work_counted() {
    let tmp = tempfile::tempdir().unwrap();
    let b = bridge(tmp.path());
    let mut wait = b.begin("c1").unwrap();
    b.close();
    assert_eq!(wait.try_recv().unwrap().unwrap_err(), "unknown");
    assert!(b.busy());
    assert!(!b.busy_at(Instant::now() + UNSURE));
    assert!(b.begin("c2").is_err());
}

/// 動いたか分からないまま待つのをやめても、接続先で続いているかもしれない間は動いている数に入れる。
#[test]
fn an_unclear_end_counts_as_work_for_a_while() {
    let tmp = tempfile::tempdir().unwrap();
    let b = bridge(tmp.path());
    let answer = |error: &str| {
        let _wait = b.begin("c1").unwrap();
        b.receive("office.staff.wire", &json!({ "type": "unicrew_app_response", "id": "c1", "error": error }));
    };
    answer("denied");
    assert!(!b.busy());
    answer("unknown");
    assert!(b.busy());
    assert!(b.busy_at(Instant::now() + UNSURE - Duration::from_secs(5)));
    assert!(!b.busy_at(Instant::now() + UNSURE));
    b.close();
    assert!(b.busy(), "接続が終わっても、接続先の仕事が終わったとは限らない");
}

#[test]
fn prefetch_is_stopped_without_losing_other_browser_options() {
    assert_eq!(browser_args(""), "--enable-features=NoStatePrefetchHoldback");
    assert_eq!(browser_args("--a=1"), "--a=1 --enable-features=NoStatePrefetchHoldback");
    assert_eq!(browser_args("--enable-features=A,B --c"), "--enable-features=NoStatePrefetchHoldback,A,B --c");
    let once = browser_args("--enable-features=A");
    assert_eq!(browser_args(&once), once);
    // 名前があっても、効いていない所にあるだけなら足す。
    assert_eq!(browser_args("--disable-features=NoStatePrefetchHoldback"), "--disable-features=NoStatePrefetchHoldback --enable-features=NoStatePrefetchHoldback");
    assert_eq!(browser_args("--enable-features=NoStatePrefetchHoldback --enable-features=B"), "--enable-features=NoStatePrefetchHoldback --enable-features=NoStatePrefetchHoldback,B");
    assert_eq!(browser_args("--enable-features=NoStatePrefetchHoldbackX"), "--enable-features=NoStatePrefetchHoldback,NoStatePrefetchHoldbackX");
}
