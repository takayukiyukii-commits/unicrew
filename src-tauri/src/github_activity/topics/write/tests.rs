use super::super::tests::{fixture, source};
use super::*;

#[test]
fn an_expired_or_unlimited_confirmation_cannot_send() {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    assert!(actions::check_deadline(now - 1000).is_err());
    assert!(actions::check_deadline(now + 30000).is_ok());
    assert!(actions::check_deadline(u64::MAX).is_err());
}

fn prepare(kind: Kind, change: Change) -> Result<Plan, String> {
    let topic = parse(&fixture(kind), "team/example", kind, 12)?;
    let target = Expected {
        kind,
        number: 12,
        revision: topic.revision.clone(),
    };
    update_plan(&source(), &target, &topic, &change, false)
}

#[test]
fn creation_binds_both_remote_refs_and_validates_what_was_created() {
    let mut data = fixture(Kind::Pull);
    let choice = Change::CreatePull {
        title: "提出".into(),
        body: "説明".into(),
        base: "main".into(),
        draft: true,
    };
    let p = create_plan(&source(), &choice, &data, false).unwrap();
    assert_eq!(p.input["headRefName"], "topic");
    assert!(p.message.contains("下書き") && p.message.contains("説明"));
    let mut result = json!({"result":{"clientMutationId":"x","subject":{"number":42,"id":"new","url":"https://github.com/team/example/pull/42",
        "headRefOid":"a".repeat(40),"baseRefName":"main"}}});
    assert_eq!(success(&p, &result, "x").unwrap()["number"], 42);
    assert!(success(&p, &result, "y").is_err());
    result["result"]["subject"]["headRefOid"] = json!("c".repeat(40));
    assert!(success(&p, &result, "x").is_err());
    data["repository"]["head"]["target"]["oid"] = json!("d".repeat(40));
    assert!(create_plan(&source(), &choice, &data, false).is_err());
    let issue = Change::CreateIssue {
        title: "修正".into(),
        body: "説明".into(),
    };
    assert_eq!(
        create_plan(&source(), &issue, &data, true).unwrap().query,
        NEW_ISSUE
    );
    data["repository"]["hasIssuesEnabled"] = json!(false);
    assert!(create_plan(&source(), &issue, &data, false).is_err());
}
#[test]
fn state_and_content_are_never_silently_overwritten() {
    let comment = || Change::Comment {
        body: "確認".into(),
    };
    assert_eq!(prepare(Kind::Issue, comment()).unwrap().query, COMMENT);
    assert!(prepare(Kind::Pull, comment()).is_err());
    assert!(prepare(
        Kind::Issue,
        Change::Comment {
            body: "\u{202e}非表示".into()
        }
    )
    .is_err());
    assert_eq!(
        prepare(Kind::Issue, Change::State { closed: true })
            .unwrap()
            .query,
        CLOSE
    );
    assert!(prepare(Kind::Issue, Change::State { closed: false }).is_err());
    let topic = parse(&fixture(Kind::Pull), "team/example", Kind::Pull, 12).unwrap();
    let expected = Expected {
        kind: Kind::Pull,
        number: 12,
        revision: "old".into(),
    };
    let edit = Change::UpdatePull {
        title: Some("新しい題".into()),
        body: None,
    };
    assert!(update_plan(&source(), &expected, &topic, &edit, false).is_err());
    let plan = prepare(Kind::Pull, edit).unwrap();
    assert!(plan.input.get("body").is_none());
    for s in [
        "",
        "main:other",
        "../remote",
        "a\\.b",
        "bad.lock",
        "-b",
        "h\u{200b}i",
    ] {
        assert!(!branch(s));
    }
    assert!(branch("fix/ui-0.10"));
}
#[test]
fn no_override_or_implicit_merge_when_the_head_or_checks_are_unsettled() {
    let merge = || Change::Merge {
        mode: MergeMode::Now,
        method: Some(Method::Squash),
        remove_agent_credits: false,
    };
    let plan = prepare(Kind::Pull, merge()).unwrap();
    assert_eq!(plan.query, MERGE);
    assert_eq!(plan.input["expectedHeadOid"], "a".repeat(40));
    assert_eq!(plan.input["mergeMethod"], "SQUASH");
    for (field, value) in [
        ("mergeable", json!("UNKNOWN")),
        ("isDraft", json!(true)),
        ("closed", json!(true)),
        ("isCrossRepository", json!(true)),
        ("reviewDecision", json!("CHANGES_REQUESTED")),
        ("autoMergeRequest", json!({"enabledAt":"now"})),
    ] {
        let mut data = fixture(Kind::Pull);
        data["repository"]["topic"][field] = value;
        let topic = parse(&data, "team/example", Kind::Pull, 12).unwrap();
        let expected = Expected {
            kind: Kind::Pull,
            number: 12,
            revision: topic.revision.clone(),
        };
        assert!(update_plan(&source(), &expected, &topic, &merge(), true).is_err());
    }
    let mut topic = parse(&fixture(Kind::Pull), "team/example", Kind::Pull, 12).unwrap();
    let expected = Expected {
        kind: Kind::Pull,
        number: 12,
        revision: topic.revision.clone(),
    };
    topic.rollup = Some("FAILURE".into());
    assert!(update_plan(&source(), &expected, &topic, &merge(), true).is_err());
    assert!(prepare(
        Kind::Pull,
        Change::Merge {
            mode: MergeMode::Queue,
            method: Some(Method::Merge),
            remove_agent_credits: false,
        }
    )
    .is_err());
    let queue = prepare(
        Kind::Pull,
        Change::Merge {
            mode: MergeMode::Queue,
            method: None,
            remove_agent_credits: false,
        },
    )
    .unwrap();
    assert_eq!(queue.query, QUEUE);
    assert!(queue.input.get("mergeMethod").is_none());
    let automatic = prepare(
        Kind::Pull,
        Change::Merge {
            mode: MergeMode::Auto,
            method: Some(Method::Rebase),
            remove_agent_credits: false,
        },
    )
    .unwrap();
    assert_eq!(automatic.query, AUTO);
    assert_eq!(
        automatic.input["expectedHeadOid"],
        plan.input["expectedHeadOid"]
    );
    assert!(serde_json::from_value::<Change>(
        json!({"action":"merge","mode":"now","method":"merge","admin":true})
    )
    .is_err());
}

#[test]
fn credit_removal_keeps_the_exact_reviewer_and_head_and_is_opt_in() {
    let merge = || Change::Merge {
        mode: MergeMode::Now,
        method: Some(Method::Squash),
        remove_agent_credits: true,
    };
    let mut plan = prepare(Kind::Pull, merge()).unwrap();
    assert!(plan.input.get("commitBody").is_none());
    let mut data = fixture(Kind::Pull);
    let topic = parse(&data, "team/example", Kind::Pull, 12).unwrap();
    let mut row = data["repository"]["topic"].clone();
    row["isMergeQueueEnabled"] = json!(false);
    let human = "Co-authored-by: Another <another@example.org>";
    let agent = "Co-authored-by: Claude <noreply@anthropic.com>";
    row["viewerMergeBodyText"] = json!(format!("Notes\n\n{agent}\n{human}"));
    data["repository"]["pullRequest"] = row;
    credits::include(&mut plan, &topic, &data, true).unwrap();
    assert_eq!(plan.input["commitBody"], format!("Notes\n\n{human}"));
    assert!(plan.message.contains(agent));
    assert!(!plan.message.contains(human));
    for field in [
        "id",
        "headRefOid",
        "baseRefOid",
        "isMergeQueueEnabled",
        "viewerMergeBodyText",
    ] {
        let mut changed = data.clone();
        changed["repository"]["pullRequest"][field] = Value::Null;
        assert!(credits::include(
            &mut prepare(Kind::Pull, merge()).unwrap(),
            &topic,
            &changed,
            true
        )
        .is_err());
    }
    let mut changed = data.clone();
    changed["viewer"]["login"] = json!("another");
    assert!(credits::include(&mut plan, &topic, &changed, true).is_err());
    for (mode, method) in [
        (MergeMode::Queue, None),
        (MergeMode::Now, Some(Method::Rebase)),
    ] {
        assert!(prepare(
            Kind::Pull,
            Change::Merge {
                mode,
                method,
                remove_agent_credits: true
            }
        )
        .is_err());
    }
    assert!(matches!(
        serde_json::from_value::<Change>(json!({"action":"merge","method":"squash","mode":"now"}))
            .unwrap(),
        Change::Merge {
            remove_agent_credits: false,
            ..
        }
    ));
    assert!(serde_json::from_value::<Change>(
        json!({"action":"merge","method":"squash","mode":"now","commitBody":"ignored"})
    )
    .is_err());
}
