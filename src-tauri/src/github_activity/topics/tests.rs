use super::*;

pub(super) fn source() -> Source {
    Source {
        workspace: "work".into(),
        branch: "topic".into(),
        head: "a".repeat(40),
        project: Project {
            repo: "team/example".into(),
            search_branch: "topic".into(),
        },
    }
}
pub(super) fn fixture(kind: Kind) -> Value {
    let blank = json!({"totalCount":0,"nodes":[]});
    let mut s = json!({"kind":kind.name(),"id":"Item1","number":12,"title":"sample","body":"example",
        "url":format!("https://github.com/team/example/{}/12",kind.path()),"updatedAt":"2026-10-12T10:00:00Z",
        "closed":false,"viewerCanUpdate":true,"author":{"login":"test"},"labels":blank,"assignees":blank,"comments":blank});
    if kind == Kind::Pull {
        let more = json!({"headRefOid":"a".repeat(40),"baseRefOid":"b".repeat(40),"headRefName":"topic",
            "baseRefName":"main","isDraft":false,"isCrossRepository":false,"merged":false,
            "mergeable":"MERGEABLE","reviewDecision":"APPROVED","reviews":blank,
            "commits":{"nodes":[{"commit":{"oid":"a".repeat(40),"statusCheckRollup":{"state":"SUCCESS","contexts":blank}}}]}
        });
        s.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
    }
    json!({"viewer":{"login":"reviewer"},"repository":{"id":"Repo1","nameWithOwner":"team/example",
        "hasIssuesEnabled":true, "topic":s,"head":{"name":"topic","target":{"oid":"a".repeat(40)}},
        "base":{"name":"main","target":{"oid":"b".repeat(40)}}}})
}
#[test]
fn only_the_requested_item_and_last_commit_are_accepted() {
    for kind in [Kind::Issue, Kind::Pull] {
        let data = fixture(kind);
        let topic = parse(&data, "team/example", kind, 12).unwrap();
        assert_eq!(topic.subject.body, "example");
        assert!(parse(&data, "team/example", kind, 3).is_err());
        assert!(parse(&data, "team/other", kind, 12).is_err());
        for key in ["url", "id", "updatedAt", "kind"] {
            let mut broken = data.clone();
            broken["repository"]["topic"][key] = json!("");
            assert!(parse(&broken, "team/example", kind, 12).is_err());
        }
        for name in ["title", "body", "updatedAt"] {
            let mut changed = data.clone();
            changed["repository"]["topic"][name] = json!("another");
            assert_ne!(
                parse(&changed, "team/example", kind, 12).unwrap().revision,
                topic.revision
            );
        }
    }
    let mut changed = fixture(Kind::Pull);
    changed["repository"]["topic"]["commits"]["nodes"][0]["commit"]["oid"] = json!("b".repeat(40));
    assert!(parse(&changed, "team/example", Kind::Pull, 12).is_err());
}
#[test]
fn failed_checks_require_exact_repo_and_identifiers() {
    let mut data = fixture(Kind::Pull);
    let key = logs::Job {
        run: "123".into(),
        id: "45".into(),
    };
    let mut job = json!({"name":"unit","conclusion":"FAILURE","detailsUrl":"https://github.com/team/example/actions/runs/123/job/45"});
    for expected in [true, false] {
        data["repository"]["topic"]["commits"]["nodes"][0]["commit"]["statusCheckRollup"] = json!({
            "state":"FAILURE","contexts":{"totalCount":1,"nodes":[job]}});
        let parsed = parse(&data, "team/example", Kind::Pull, 12).unwrap();
        assert_eq!(parsed.check_job(&key).is_ok(), expected);
        assert!(parsed
            .check_job(&logs::Job {
                run: "124".into(),
                id: "45".into()
            })
            .is_err());
        job["detailsUrl"] = json!("https://github.com/team/another/actions/runs/123/job/45");
    }
}
