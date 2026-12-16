use super::*;
use serde_json::json;

fn dir(path: PathBuf) -> PathBuf {
    fs::create_dir_all(&path).unwrap();
    path
}

fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let a = dir(tmp.path().join("claude/projects/p"));
    let b = dir(tmp.path().join("codex/sessions/2026/12/01"));
    (tmp, a, b)
}

fn scan_local(tmp: &tempfile::TempDir) -> Results {
    scan(
        Some(tmp.path().join("claude")),
        Some(tmp.path().join("codex")),
    )
}

fn rollout(path: &Path) -> String {
    json!({"type":"session_meta","payload":{"cwd":path,"source":"cli","id":"never expose id","base_instructions":{"text":"private"}}}).to_string()
}

#[test]
fn only_a_folder_that_is_surely_gone_is_called_missing() {
    let tmp = tempfile::tempdir().unwrap();
    let here = dir(tmp.path().join("here"));
    let text = |p: &Path| p.to_str().unwrap().to_owned();
    assert!(!missing(text(&here)));
    assert!(missing(text(&tmp.path().join("gone/inside"))));
    assert!(missing(text(&tmp.path().join("gone")).replace('\\', "/")));
    // 候補には出さない場所（ファイル・共有・つながりの先・相対）は、無くなったとは言わない。
    let file = tmp.path().join("file");
    fs::write(&file, "x").unwrap();
    for place in [text(&file), "//server/share/x".into(), "relative".into(), String::new()] {
        assert!(!missing(place.clone()), "{place}");
        assert!(folder_name(place).is_none());
    }
    #[cfg(windows)]
    assert!(!missing("C:/".into()));
    #[cfg(unix)]
    {
        let link = tmp.path().join("link");
        std::os::unix::fs::symlink(&here, &link).unwrap();
        assert!(!missing(text(&link)));
    }
}

#[test]
fn returns_only_unique_folders_and_kinds_of_agent() {
    let (tmp, a, b) = fixture();
    let folder = dir(tmp.path().join("日本語の場所"));
    let entry =
        json!({"cwd":folder,"type":"user","message":{"content":"private test"}}).to_string();
    fs::write(
        a.join("a.jsonl"),
        format!("{{\"type\":\"snapshot\"}}\n{entry}\n"),
    )
    .unwrap();
    fs::write(a.join("b.jsonl"), entry).unwrap();
    fs::write(
        b.join("rollout-123.jsonl"),
        format!("\u{feff}{}\n{{\"type\":\"turn\"}}", rollout(&folder)),
    )
    .unwrap();
    let result = scan_local(&tmp);
    assert_eq!(
        serde_json::to_value(result).unwrap(),
        json!({
            "folders":[{"path":folder,"claude":true,"codex":true}],"partial":false
        })
    );
}

#[test]
fn ignores_child_agents_relative_missing_nested_and_quoted_locations() {
    let (tmp, a, b) = fixture();
    let here = tmp.path();
    let entry = json!({"cwd":here}).to_string();
    fs::write(a.join("agent-abc.jsonl"), &entry).unwrap();
    fs::write(
        a.join("child.jsonl"),
        format!("{}\n{entry}", json!({"isSidechain":true,"cwd":here})),
    )
    .unwrap();
    fs::write(
        a.join("missing.jsonl"),
        json!({"cwd":here.join("none")}).to_string(),
    )
    .unwrap();
    fs::write(
        a.join("quoted.jsonl"),
        json!({"message":{"cwd":here},"payload":{"cwd":here}}).to_string(),
    )
    .unwrap();
    fs::write(a.join("other.json"), &entry).unwrap();
    fs::write(dir(a.join("subagents")).join("child.jsonl"), &entry).unwrap();
    fs::write(b.join("x.jsonl"), rollout(here)).unwrap();
    fs::write(
        b.join("rollout-event.jsonl"),
        json!({"type":"message","payload":{"cwd":here}}).to_string(),
    )
    .unwrap();
    for (index, origin) in [
        json!({"subAgent":{}}),
        json!({"subagent":null}),
        json!("subagent"),
    ]
    .iter()
    .enumerate()
    {
        let record = json!({"type":"session_meta","payload":{"source":origin,"cwd":here}});
        fs::write(
            b.join(format!("rollout-{index}.jsonl")),
            format!("{record}\n{}", rollout(here)),
        )
        .unwrap();
    }
    assert!(scan_local(&tmp).folders.is_empty());
    for value in [
        "relative",
        "/",
        r"C:\",
        r"\\host\share",
        "//host/share",
        "..",
        r"\\.\device",
        "/tmp/\u{202e}b",
        "bad\nline",
    ] {
        assert!(folder_name(value.to_owned()).is_none(), "{value}");
    }
    assert!(folder_name(here.join("claude/..").to_str().unwrap().to_owned()).is_none());
}

#[test]
fn scan_limit_and_header_limit_are_visible_and_the_body_is_not_a_fallback() {
    let (tmp, a, b) = fixture();
    let folder = dir(tmp.path().join("kept"));
    let body = json!({"cwd":tmp.path()});
    fs::write(
        a.join("big.jsonl"),
        format!("{}\n{body}", "x".repeat(HEADER as usize + 1)),
    )
    .unwrap();
    fs::write(
        b.join("rollout-last.jsonl"),
        format!("{{}}\n{}", rollout(&folder)),
    )
    .unwrap();
    let result = scan_local(&tmp);
    assert!(result.folders.is_empty());
    assert!(result.partial);
    let mut partial = Scan::new();
    partial.entries = 0;
    partial.collect(Source::Claude, Some(tmp.path().join("claude")));
    assert!(partial.partial);
    assert!(partial.candidates.is_empty());
    for i in 0..=LIMIT {
        let place = dir(tmp.path().join(format!("work{i}")));
        fs::write(
            a.join(format!("{i}.jsonl")),
            json!({"cwd":place}).to_string(),
        )
        .unwrap();
    }
    let result = scan_local(&tmp);
    assert_eq!(result.folders.len(), LIMIT);
    assert!(result.partial);
}

#[test]
fn distinguishes_missing_apps_from_an_incomplete_scan() {
    let tmp = tempfile::tempdir().unwrap();
    let empty = scan_local(&tmp);
    assert!(empty.folders.is_empty() && !empty.partial);
    fs::write(tmp.path().join("claude"), b"not a directory").unwrap();
    assert!(scan_local(&tmp).partial);
    let mut s = Scan::new();
    assert!(s
        .read(&Candidate {
            source: Source::Claude,
            path: tmp.path().join("missing"),
            modified: SystemTime::now()
        })
        .is_none());
    assert!(s.partial);
}

#[test]
fn configured_homes_and_folders_vanishing_after_selection() {
    let tmp = tempfile::tempdir().unwrap();
    assert_eq!(
        configured(None, tmp.path(), ".codex"),
        Some(tmp.path().join(".codex"))
    );
    assert_eq!(
        configured(Some("~/place".into()), tmp.path(), ".claude"),
        Some(tmp.path().join("place"))
    );
    assert_eq!(
        configured(Some("relative".into()), tmp.path(), ".claude"),
        None
    );
    let folder = {
        let folder = tempfile::tempdir_in(tmp.path()).unwrap();
        let path = folder.path().to_str().unwrap().to_owned();
        assert!(folder_name(path.clone()).is_some());
        path
    };
    assert!(folder_name(folder).is_none());
}

#[cfg(windows)]
#[test]
fn local_windows_path_only() {
    let tmp = tempfile::tempdir().unwrap();
    let raw = tmp.path().to_str().unwrap();
    assert_eq!(folder_name(format!(r"\\?\{raw}")).as_deref(), Some(raw));
    assert_eq!(identity(raw), identity(&raw.to_uppercase()));
    assert!(!local_drive(r"\\server\share"));
    assert!(!local_drive(r"D:\folder\file:other"));
    assert!(!local_drive(r"D:\folder. "));
    assert!(!local_drive("文字が先"));
}

#[cfg(unix)]
#[test]
fn skips_links_to_logs_or_work_folders() {
    use std::os::unix::fs::symlink;
    let (tmp, a, b) = fixture();
    let link = tmp.path().join("redirected");
    symlink(tmp.path(), &link).unwrap();
    fs::write(a.join("entry.jsonl"), json!({"cwd":link}).to_string()).unwrap();
    let other = tmp.path().join("log");
    fs::write(&other, rollout(tmp.path())).unwrap();
    symlink(other, b.join("rollout-2.jsonl")).unwrap();
    assert!(scan_local(&tmp).folders.is_empty());
}
