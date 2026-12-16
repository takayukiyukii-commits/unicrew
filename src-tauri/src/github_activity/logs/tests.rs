use super::*;
use serde_json::json;

fn sample() -> Job {
    job(
        "Team/demo",
        "https://github.com/team/demo/actions/runs/8/job/127?pr=37",
    )
    .unwrap()
}

#[test]
fn only_exact_repository_actions_links_are_usable() {
    let j = sample();
    assert_eq!(
        j,
        job("team/demo", "https://github.com/team/demo/runs/8/jobs/127").unwrap()
    );
    for url in [
        "https://github.com/team/demo-copy/actions/runs/8/job/127",
        "https://github.com/other/demo/actions/runs/8/job/127",
        "https://elsewhere.invalid/team/demo/actions/runs/8/job/127",
        "https://github.com/team/demo/actions/runs/8/job/127/logs",
        "https://github.com/team/demo/actions/runs/8/job/0001",
        "https://github.com/team/demo/actions/runs/8/job/0",
        "https://github.com/team/demo/actions/runs/8/job/abc",
        "https://github.com/team/demo/actions/runs/8/job/1%2Flogs",
    ] {
        assert!(job("team/demo", url).is_none(), "{url}");
    }
    assert_eq!(
        api_args("team/demo", &j.id, true),
        [
            "api",
            "--hostname",
            "github.com",
            "--method",
            "GET",
            "repos/team/demo/actions/jobs/127/logs"
        ]
    );
}

#[test]
fn job_must_still_belong_to_a_failed_check_on_this_pull_and_commit() {
    let head = "1".repeat(40);
    let data = json!([{"number":37,"title":"check","url":"https://github.com/team/demo/pull/37",
        "baseRefName":"main","headRefName":"docs","headRefOid":head,"isCrossRepository":false,"isDraft":false,
        "statusCheckRollup":[{"name":"build","conclusion":"FAILURE","detailsUrl":"https://github.com/team/demo/actions/runs/8/job/127"},
          {"name":"passed","conclusion":"SUCCESS","detailsUrl":"https://github.com/team/demo/actions/runs/8/job/128"},
          {"context":"external","state":"ERROR","detailsUrl":"https://elsewhere.invalid/123"}]}]);
    let result = super::super::parse(
        data.to_string().as_bytes(),
        Section::Pulls,
        "team/demo",
        "docs",
    )
    .unwrap();
    let item = &result.items[0];
    assert!(item.checks[1].job.is_none() && item.checks[2].job.is_none());
    let j = sample();
    verify_check(&result, 37, &head, &j).unwrap();
    assert!(verify_check(&result, 38, &head, &j).is_err());
    assert!(verify_check(&result, 37, &"2".repeat(40), &j).is_err());
    assert!(verify_check(
        &result,
        37,
        &head,
        &Job {
            run: "8".into(),
            id: "128".into()
        }
    )
    .is_err());
    let meta =
        json!({"run_id":8,"id":127,"head_sha":head,"status":"completed","conclusion":"failure"});
    verify_job(meta.to_string().as_bytes(), &j, &head).unwrap();
    for (field, value) in [
        ("id", json!(128)),
        ("run_id", json!(7)),
        ("head_sha", json!("2".repeat(40))),
        ("conclusion", json!("success")),
        ("status", json!("in_progress")),
    ] {
        let mut changed = meta.clone();
        changed[field] = value;
        assert!(verify_job(changed.to_string().as_bytes(), &j, &head).is_err());
    }
}

#[test]
fn output_is_plain_bounded_and_private_lines_are_hidden() {
    let log = display("env: API_KEY=test\n-----BEGIN PRIVATE KEY-----\nexample\n-----END PRIVATE KEY-----\n\u{1b}[31merror\u{1b}[0m\u{202e}: 試験\n".as_bytes()).unwrap();
    assert!(log.filtered);
    assert!(!log.truncated);
    assert_eq!(log.text, "[…]\n[…]\n[…]\n[…]\nerror: 試験");
    let diagnostic = display(b"SyntaxError: Unexpected token }\nTOKEN=example\n").unwrap();
    assert_eq!(diagnostic.text, "SyntaxError: Unexpected token }\n[…]");
    let lines = display(("x\n".repeat(500) + "last").as_bytes()).unwrap();
    assert!(lines.truncated && lines.text.ends_with("last"));
    assert_eq!(lines.text.lines().count(), MAX_LINES);
    let long = display(("あ".repeat(MAX_CHARS) + "last").as_bytes()).unwrap();
    assert!(long.truncated && long.text.ends_with("last") && long.text.len() <= MAX_CHARS);
    for bytes in [b" ".as_slice(), b"\0", b"\xff"] {
        assert!(display(bytes).is_err());
    }
}
