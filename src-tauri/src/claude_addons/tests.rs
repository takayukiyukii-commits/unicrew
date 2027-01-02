use super::*;
use std::fs;

const MINE: &str = r#"{"oauthAccount":{"x":1},"projects":{"p":{}},"mcpServers":{"notes":{"type":"stdio","command":"node","env":{"KEY":"v"}},"web":{"type":"http","url":"https://example.com/mcp"}}}"#;

fn home(registry: &str) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join(".claude.json"), registry).unwrap();
    dir
}

fn json_at(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

/// （名前・動くか・「無効にしたのに止まっていない」か）
fn shown(home: &Path) -> Vec<(String, bool, bool)> {
    servers(home).unwrap().into_iter().map(|s| (s.name, s.on, s.still_on)).collect()
}

fn request(name: &str) -> McpAddRequest {
    McpAddRequest {
        name: name.into(),
        kind: "http".into(),
        command: None,
        args: None,
        url: Some("https://example.com/new".into()),
        env: None,
        headers: Some([("Authorization".to_string(), "Bearer v".to_string())].into()),
    }
}

#[test]
fn 止めた_mcp_は拒む一覧に入り_登録は1バイトも変わらない() {
    let dir = home(MINE);
    let home = dir.path();
    fs::create_dir(home.join(".claude")).unwrap();
    fs::write(rules(home), r#"{"theme":"dark","deniedMcpServers":[{"serverUrl":"https://bad.example/*"}]}"#).unwrap();
    set_server(home, "notes", false).unwrap();
    set_server(home, "notes", false).unwrap(); // 2回押しても1件だけ
    assert_eq!(json_at(&rules(home)), json!({"theme":"dark","deniedMcpServers":[{"serverUrl":"https://bad.example/*"},{"serverName":"notes"}]}));
    assert_eq!(fs::read_to_string(registry(home)).unwrap(), MINE);
    assert_eq!(shown(home), [("notes".into(), false, false), ("web".into(), true, false)]);
    set_server(home, "notes", true).unwrap();
    assert_eq!(json_at(&rules(home)), json!({"theme":"dark","deniedMcpServers":[{"serverUrl":"https://bad.example/*"}]}));
    assert!(shown(home).iter().all(|row| row.1));
    assert!(set_server(home, "gone", false).is_err(), "登録に無い名前は断る");
}

#[test]
fn 設定のファイルが無くても止められ_戻すと元の形になる() {
    let dir = home(MINE);
    set_server(dir.path(), "web", false).unwrap();
    assert_eq!(json_at(&rules(dir.path())), json!({"deniedMcpServers":[{"serverName":"web"}]}));
    set_server(dir.path(), "web", true).unwrap();
    assert_eq!(json_at(&rules(dir.path())), json!({}));
}

#[test]
fn 前の版で無効にした_mcp_は止まっていないと分かり_切り直すと印が消える() {
    for on in [false, true] {
        let dir = home(r#"{"mcpServers":{"notes":{},"web":{}},"disabledMcpjsonServers":["notes","other"],"enabledMcpjsonServers":["notes"]}"#);
        assert_eq!(shown(dir.path()), [("notes".into(), true, true), ("web".into(), true, false)]);
        set_server(dir.path(), "notes", on).unwrap();
        assert_eq!(shown(dir.path())[0], ("notes".into(), on, false));
        assert_eq!(json_at(&registry(dir.path()))["disabledMcpjsonServers"], json!(["other"]));
        assert_eq!(json_at(&registry(dir.path()))["enabledMcpjsonServers"], json!([]));
    }
}

/// 止めた印（deniedMcpServers）は、別のプロジェクトの同じ名前にも効く。手で書いた分と見分けも付かない。
#[test]
fn 消しても足し直しても止めた印は残り_スイッチを入れたときだけ外れる() {
    let dir = home(MINE);
    let home = dir.path();
    let on = |name: &str| shown(home).into_iter().find(|row| row.0 == name).map(|row| row.1);
    let mine = r#"{"deniedMcpServers":[{"serverName":"notes"}]}"#;
    fs::create_dir(home.join(".claude")).unwrap();
    fs::write(rules(home), mine).unwrap();
    remove_server(home, "notes").unwrap();
    assert_eq!((on("notes"), on("web")), (None, Some(true)));
    assert_eq!(fs::read_to_string(rules(home)).unwrap(), mine);
    assert!(!add_server(home, request("notes")).unwrap(), "止まったままだと知らせる");
    assert_eq!(json_at(&registry(home))["mcpServers"]["notes"], json!({"type":"http","url":"https://example.com/new","headers":{"Authorization":"Bearer v"}}));
    assert_eq!(fs::read_to_string(rules(home)).unwrap(), mine);
    assert_eq!(on("notes"), Some(false));
    set_server(home, "notes", true).unwrap();
    assert_eq!(on("notes"), Some(true));
    assert!(add_server(home, request("web")).unwrap(), "止めていない名前は、そのまま動く");
    assert_eq!(json_at(&registry(home))["oauthAccount"], json!({"x":1}));
}

#[test]
fn 読めない設定や壊れた設定では何も変えない() {
    let utf16: Vec<u8> = [0xff, 0xfe].into_iter().chain(MINE.encode_utf16().flat_map(u16::to_le_bytes)).collect();
    let mut shift_jis = MINE.as_bytes().to_vec();
    shift_jis.splice(2..2, [0x82, 0xa0]);
    for bytes in [utf16, shift_jis, b"{\"mcpServers\":{\"notes\":".to_vec(), b"[1]".to_vec(), br#"{"mcpServers":[1]}"#.to_vec()] {
        let dir = home("");
        let home = dir.path();
        fs::write(registry(home), &bytes).unwrap();
        assert!(add_server(home, request("new")).is_err());
        assert!(set_server(home, "notes", false).is_err());
        let _ = remove_server(home, "notes");
        assert_eq!(fs::read(registry(home)).unwrap(), bytes);
        assert!(!rules(home).exists());
    }
    // 止める一覧の側が読めないときも、登録は変えない
    let dir = home(MINE);
    fs::create_dir(dir.path().join(".claude")).unwrap();
    for bytes in [&b"{ // memo\n}"[..], br#"{"deniedMcpServers":{}}"#] {
        fs::write(rules(dir.path()), bytes).unwrap();
        assert!(set_server(dir.path(), "notes", false).is_err());
        assert_eq!(fs::read(rules(dir.path())).unwrap(), bytes);
        assert_eq!(fs::read_to_string(registry(dir.path())).unwrap(), MINE);
    }
    assert!(shown(dir.path()).iter().all(|row| row.1));
}

#[test]
fn 設定が無いときと空のときは作れ_先頭の印は読み飛ばす() {
    for before in [None, Some(""), Some("\u{feff}{\"projects\":{\"p\":1}}")] {
        let dir = tempfile::tempdir().unwrap();
        if let Some(text) = before {
            fs::write(registry(dir.path()), text).unwrap();
        }
        remove_server(dir.path(), "new").unwrap();
        assert_eq!(registry(dir.path()).exists(), before.is_some(), "消す物が無いのに設定を作らない");
        add_server(dir.path(), request("new")).unwrap();
        assert_eq!(shown(dir.path()), [("new".into(), true, false)]);
        assert_eq!(json_at(&registry(dir.path())).get("projects").is_some(), before.is_some_and(|b| b.len() > 3));
    }
}

#[test]
fn 別のプロジェクトに入れた同じプラグインは残る() {
    let row = |scope: &str, project: Option<&str>| match project {
        Some(folder) => json!({"scope":scope,"projectPath":folder,"version":"1"}),
        None => json!({"scope":scope,"version":"1"}),
    };
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("installed_plugins.json");
    let start = json!({"version":2,"plugins":{"x@mp":[row("project",Some("D:\\a")),row("project",Some("D:\\b")),row("user",None)],"y@mp":[row("user",None)]}});
    fs::write(&file, start.to_string()).unwrap();
    assert!(!drop_plugin(&file, "x@mp", "local", Some("D:\\a")).unwrap());
    assert_eq!(json_at(&file), start);
    assert!(drop_plugin(&file, "x@mp", "project", Some("D:\\a")).unwrap());
    assert_eq!(json_at(&file)["plugins"]["x@mp"], json!([row("project", Some("D:\\b")), row("user", None)]));
    assert!(drop_plugin(&file, "x@mp", "user", None).unwrap());
    assert!(drop_plugin(&file, "x@mp", "project", Some("D:\\b")).unwrap());
    assert_eq!(json_at(&file), json!({"version":2,"plugins":{"y@mp":[row("user",None)]}}));
}

/// 置き換えに失敗したとき、元のファイルも書きかけも失わない・残さない。
#[cfg(windows)]
#[test]
fn ほかのアプリがつかんでいる間は断り_元の設定が残る() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = home(MINE);
    for share in [0u32, 1, 3] {
        let held = fs::OpenOptions::new().read(true).share_mode(share).open(registry(dir.path())).unwrap();
        assert!(add_server(dir.path(), request("new")).is_err());
        drop(held);
        assert_eq!(fs::read_to_string(registry(dir.path())).unwrap(), MINE);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
