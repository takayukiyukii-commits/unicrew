use super::*;
use serde_json::{json, Value};

fn review() -> Review {
    serde_json::from_str(r#"{
        "viewer":"sam","revision":"current","changesAvailable":true,"subject":{
          "id":"pr7","kind":"PullRequest","number":7,"url":"https://github.com/acme/trip/pull/7",
          "author":{"login":"other"},"title":"日本語","updatedAt":"now","closed":false,"isDraft":false,
          "viewerCanUpdate":true,"head":"aa1234","branch":"topic","fork":false,
          "reactions":[{"content":"HEART","mine":true,"reactors":{"totalCount":2}}],
          "labels":{"totalCount":1,"nodes":[{"id":"label1","name":"docs"}]},
          "requests":{"totalCount":1,"nodes":[{"requestedReviewer":{"kind":"User","login":"alex","id":"alex1"}}]},
          "threads":{"totalCount":1,"pageInfo":{"hasNextPage":false},"nodes":[{
            "id":"thread1","path":"guide.md","line":42,"originalLine":42,"diffSide":"RIGHT",
            "isResolved":false,"isOutdated":false,"viewerCanReply":true,"viewerCanResolve":true,
            "viewerCanUnresolve":false,"comments":{"totalCount":1,"nodes":[{"id":"comment1","body":"Please check","updatedAt":"test"}]}
          }]}
        }}"#).unwrap()
}

fn ready(data: &Review, choice: &Choice) -> Plan {
    prepare(data, "current", choice, false, "from-ui").unwrap()
}

#[test]
fn one_change_for_the_exact_user_subject_and_review_thread() {
    let mut data = review();
    let body = "日本語と\n@user, \"text\"";
    let reply = Choice::Reply {
        thread: "thread1".into(),
        body: body.into(),
    };
    let plan = ready(&data, &reply);
    assert!(
        plan.message.contains("@sam")
            && plan.message.contains(&data.subject.url)
            && plan.message.contains("guide.md:42")
            && plan.message.ends_with(body)
    );
    assert!(matches!(prepare(&data,"old",&reply,true,"from-ui"),Err(code) if code==CHANGED));
    let payload = graph::mutation(&plan);
    assert!(!payload["query"].as_str().unwrap().contains(body));
    assert_eq!(payload["variables"]["input"]["body"], body);
    assert_eq!(
        payload["variables"]["input"]["pullRequestReviewThreadId"],
        "thread1"
    );
    let good = json!({"result":{"clientMutationId":"from-ui","comment":{"id":"c2","subject":{"id":"pr7"}}}});
    assert!(graph::receipt(&plan, &good));
    let mut stale = good.clone();
    stale["result"]["clientMutationId"] = json!("other");
    assert!(!graph::receipt(&plan, &stale));
    stale = good;
    stale["result"]["comment"]["subject"]["id"] = json!("other");
    assert!(!graph::receipt(&plan, &stale));
    data.subject.threads.as_mut().unwrap().nodes[0].viewer_can_reply = false;
    assert!(prepare(&data, "current", &reply, false, "send").is_err());
    for value in [
        "\n",
        "hidden\u{202e}text",
        "hidden\u{200b}text",
        &"x".repeat(1201),
    ] {
        assert!(!body_ok(value));
    }
}

#[test]
fn reactions_labels_and_requests_cannot_replace_someone_else() {
    let data = review();
    for choice in [
        Choice::React {
            content: "HEART".into(),
            add: true,
        },
        Choice::React {
            content: "LIKE".into(),
            add: true,
        },
        Choice::React {
            content: "ROCKET".into(),
            add: false,
        },
        Choice::Label {
            name: "docs".into(),
            add: true,
        },
        Choice::Label {
            name: "else".into(),
            add: false,
        },
        Choice::Request {
            login: "Alex".into(),
            team: false,
        },
        Choice::Request {
            login: "Other".into(),
            team: false,
        },
        Choice::Request {
            login: "user\nname".into(),
            team: false,
        },
        Choice::Assign {
            login: "sam".into(),
            add: true,
        },
        Choice::Resolve {
            thread: "thread2".into(),
            resolve: true,
        },
        Choice::Resolve {
            thread: "thread1".into(),
            resolve: false,
        },
    ] {
        assert!(prepare(&data, "current", &choice, true, "test").is_err());
    }
    let heart = ready(
        &data,
        &Choice::React {
            content: "HEART".into(),
            add: false,
        },
    );
    assert!(graph::mutation(&heart)["query"]
        .as_str()
        .unwrap()
        .contains("removeReaction"));
    let label = ready(
        &data,
        &Choice::Label {
            name: "docs".into(),
            add: false,
        },
    );
    assert_eq!(
        graph::mutation(&label)["variables"]["input"]["labelIds"],
        json!(["label1"])
    );
    for team in [true, false] {
        let mut request = ready(
            &data,
            &Choice::Request {
                login: "reviewers".into(),
                team,
            },
        );
        request.extra = Some("approved-id".into());
        let payload = graph::mutation(&request);
        let input = &payload["variables"]["input"];
        assert_eq!(input["union"], true);
        assert_eq!(
            input[if team { "teamIds" } else { "userIds" }],
            json!(["approved-id"])
        );
        assert!(input
            .get(if team { "userIds" } else { "teamIds" })
            .is_none());
    }
}

#[test]
fn approvals_are_bound_to_current_commit_not_the_viewers_own_pull() {
    let mut data = review();
    let choice = Choice::Review {
        event: "APPROVE".into(),
        body: "Looks good".into(),
    };
    let plan = ready(&data, &choice);
    assert_eq!(
        graph::mutation(&plan)["variables"]["input"]["commitOID"],
        "aa1234"
    );
    let mut result = json!({"result":{"clientMutationId":"from-ui","review":{"subject":{"id":"pr7"},"state":"APPROVED","commit":{"oid":"aa1234"}}}});
    assert!(graph::receipt(&plan, &result));
    result["result"]["review"]["state"] = json!("PENDING");
    assert!(!graph::receipt(&plan, &result));
    data.subject.author.as_mut().unwrap().login = "Sam".into();
    assert!(prepare(&data, "current", &choice, false, "test").is_err());
    data.subject.author = None;
    assert!(prepare(&data, "current", &choice, false, "test").is_err());
    data.subject.is_draft = Some(true);
    assert!(prepare(
        &data,
        "current",
        &Choice::Review {
            event: "COMMENT".into(),
            body: "note".into()
        },
        false,
        "test"
    )
    .is_err());
}

#[test]
fn unsafe_targets_and_ambiguous_lookups_are_rejected() {
    let choice = Choice::Label {
        name: "label".into(),
        add: true,
    };
    let data = json!({"viewer":{"login":"sam"},"repository":{"nameWithOwner":"acme/trip","label":{"id":"L1","name":"label"}}});
    assert_eq!(
        graph::checked_id("sam", "acme/trip", &choice, &data).unwrap(),
        "L1"
    );
    assert!(graph::checked_id("sam", "other/repo", &choice, &data).is_err());
    assert!(graph::checked_id("other", "acme/trip", &choice, &data).is_err());
    assert!(graph::checked_id("sam", "acme/trip", &choice, &Value::Null).is_err());
    let raw = r#"{"kind":"react","content":"HEART","add":true,"repo":"other"}"#;
    assert!(serde_json::from_str::<Choice>(raw).is_err());
    assert!(serde_json::from_str::<Choice>(r#"{"kind":"merge"}"#).is_err());
}

#[test]
fn issue_assignment_and_reversal_touch_one_id_only() {
    let mut data = review();
    data.subject.assignees = Some(review::Items {
        total_count: 1,
        nodes: vec![review::User {
            id: "u1".into(),
            login: "alex".into(),
        }],
    });
    data.subject.kind = "Issue".into();
    data.subject.head = None;
    let choice = Choice::Assign {
        login: "alex".into(),
        add: false,
    };
    let plan = ready(&data, &choice);
    let payload = graph::mutation(&plan);
    assert_eq!(payload["variables"]["input"]["assigneeIds"], json!(["u1"]));
    assert!(!graph::receipt(&plan, &Value::Null));
    data.subject.viewer_can_update = false;
    assert!(prepare(&data, "current", &choice, false, "test").is_err());
}
