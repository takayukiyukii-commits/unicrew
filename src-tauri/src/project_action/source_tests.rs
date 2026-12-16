use super::*;
use serde_json::{json, Value};

fn script(id: &str) -> Value {
    json!({"id":id,"name":"検査","command":"echo ok"})
}
fn list(items: Vec<Value>) -> Vec<u8> {
    serde_json::to_vec(&json!({"version":1,"scripts":items})).unwrap()
}

#[test]
fn requires_plain_commands_and_unambiguous_ids() {
    let mut example = script("check-1");
    example["icon"] = json!("test");
    example["suggestOnWorktreeCreate"] = json!(true);
    let good = list(vec![example.clone()]);
    assert!(parse(&[&[0xef, 0xbb, 0xbf][..], &good].concat()).unwrap()[0].suggest);
    for id in ["", "../run", "check 1", "a/b", "id."] {
        assert!(parse(&list(vec![script(id)])).is_err());
    }
    assert!(parse(&list(vec![])).is_err());
    assert!(parse(&list(vec![script("A"), script("a")])).is_err());
    assert!(parse(&list((0..51).map(|n| script(&n.to_string())).collect())).is_err());
    for key in ["onStart", "runOnWorktreeCreate", "answer", "env"] {
        let mut item = script("one");
        item[key] = json!(true);
        assert!(parse(&list(vec![item])).is_err());
    }
    for bad in [
        "echo x\nexit",
        "a\rb",
        "x\tz",
        "x\u{200b}y",
        "x\u{202e}y",
        "x\u{feff}y",
        "x\u{e0061}y",
        "x\0y",
        "",
        " start",
        "tail ",
        &"a".repeat(4097),
    ] {
        for field in ["name", "command"] {
            let mut item = script("x");
            item[field] = json!(bad);
            assert!(parse(&list(vec![item])).is_err(), "{field} {bad:?}");
        }
    }
    assert!(parse(
        br#"{"version":1,"scripts":[{"id":"x","name":"x","command":"echo 1","command":"echo 2"}]}"#
    )
    .is_err());
    assert!(
        parse(br#"{"version":2,"scripts":[{"id":"x","name":"x","command":"echo 1"}]}"#).is_err()
    );
}

#[test]
fn binds_the_whole_file_location_and_git_position() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().canonicalize().unwrap();
    let path = dir.join("unicrew.json");
    assert_eq!(read_file(&dir, None).unwrap_err(), "ACTION_MISSING");
    let bytes = list(vec![script("check10"), script("other")]);
    fs::write(&path, &bytes).unwrap();
    let at =
        |branch: &str, head: &str| read_file(&dir, Some((branch.into(), head.into()))).unwrap();
    let review = at("current", "old");
    let mut choice:Choice=serde_json::from_value(json!({"location":{"workspace":dir},"revision":review.revision,"scriptId":"check1","jobId":"fde27882-4bcb-4827-b7d4-b86834090e6c"})).unwrap();
    assert!(choice.select(&review).is_err());
    choice.script_id = "check10".into();
    assert_eq!(choice.select(&review).unwrap().command, "echo ok");
    for job in [
        "a".repeat(36),
        "00000000-0000-0000-0000-00000000000z".to_string(),
    ] {
        let mut changed = choice.clone();
        changed.job_id = job;
        assert!(changed.select(&review).is_err());
    }
    for changed in [
        at("changed", "old"),
        at("current", "new"),
        read_file(&dir, None).unwrap(),
    ] {
        assert!(choice.select(&changed).is_err());
    }
    let second = dir.join("other");
    fs::create_dir(&second).unwrap();
    fs::write(second.join("unicrew.json"), &bytes).unwrap();
    assert!(choice
        .select(&read_file(&second, Some(("current".into(), "old".into()))).unwrap())
        .is_err());
    assert!(overlaps(&dir, second.to_str().unwrap()));
    assert!(overlaps(&second, dir.to_str().unwrap()));
    fs::write(&path, [&bytes[..], b" "].concat()).unwrap();
    assert!(choice.select(&at("current", "old")).is_err());
    fs::write(&path, list(vec![script("check10"), script("another")])).unwrap();
    assert!(choice.select(&at("current", "old")).is_err());
    fs::write(&path, vec![0u8; FILE_LIMIT as usize + 1]).unwrap();
    assert_eq!(read_file(&dir, None).unwrap_err(), INVALID);
}
