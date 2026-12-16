//! 会話に結びつけたPRの状態だけを、本人がPRを読み直した時に取得する。
use super::{github_project, query_limited, Project, FORMAT};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    number: u32,
    url: String,
    head_ref_name: String,
    head_ref_oid: String,
    is_cross_repository: bool,
    state: String,
    merged_at: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    number: u32,
    head: String,
    state: &'static str,
    merged_at: Option<i64>,
}

fn args(project: &Project, number: u32) -> Vec<String> {
    vec![
        "pr".into(),
        "view".into(),
        number.to_string(),
        "--repo".into(),
        format!("github.com/{}", project.repo),
        "--json".into(),
        "number,url,headRefName,headRefOid,isCrossRepository,state,mergedAt".into(),
    ]
}

fn parse(data: &[u8], project: &Project, number: u32, head: &str) -> Result<Status, String> {
    let row: Source = serde_json::from_slice(data).map_err(|_| FORMAT)?;
    let url = format!("https://github.com/{}/pull/{number}", project.repo);
    if number == 0
        || row.number != number
        || !row.url.eq_ignore_ascii_case(&url)
        || row.is_cross_repository
        || row.head_ref_name != project.search_branch
        || row.head_ref_oid != head
        || !matches!(head.len(), 40 | 64)
        || !crate::is_hex_oid(head)
    {
        return Err("GITHUB_PR_CHANGED".into());
    }
    let (state, merged_at) = match (row.state.as_str(), row.merged_at.as_deref()) {
        ("OPEN", None) => ("open", None),
        ("CLOSED", None) => ("closed", None),
        ("MERGED", Some(at)) => {
            let time = chrono::DateTime::parse_from_rfc3339(at)
                .map_err(|_| FORMAT)?
                .timestamp_millis();
            if time <= 0 {
                return Err(FORMAT.into());
            }
            ("merged", Some(time))
        }
        _ => return Err(FORMAT.into()),
    };
    Ok(Status {
        number,
        head: row.head_ref_oid,
        state,
        merged_at,
    })
}

#[tauri::command]
pub(crate) async fn github_pull_status(
    window: tauri::WebviewWindow,
    workspace: String,
    branch: String,
    head: String,
    project: Project,
    number: u32,
) -> Result<Status, String> {
    if window.label() != "main" || number == 0 {
        return Err("GITHUB_PR_CHANGED".into());
    }
    let verify = || async {
        if github_project(workspace.clone(), branch.clone(), head.clone()).await? != project {
            return Err("BRANCH_CHANGED".to_owned());
        }
        Ok(())
    };
    verify().await?;
    let args = args(&project, number);
    let data = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        query_limited(&args, 16384),
    )
    .await
    .map_err(|_| "GITHUB_TIMEOUT")??;
    verify().await?;
    parse(&data, &project, number, &head)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn example() -> (Project, String, serde_json::Value) {
        let project = Project {
            repo: "owner/project".into(),
            search_branch: "task".into(),
        };
        let head = "a".repeat(40);
        let row = json!({"number":72, "url":"https://github.com/owner/project/pull/72", "headRefName":"task",
            "headRefOid":head, "isCrossRepository":false, "state":"MERGED", "mergedAt":"2026-12-14T04:13:00Z"});
        (project, head, row)
    }

    #[test]
    fn only_ask_for_the_selected_pull_without_any_changes() {
        let (project, head, mut row) = example();
        assert_eq!(
            args(&project, 72),
            [
                "pr",
                "view",
                "72",
                "--repo",
                "github.com/owner/project",
                "--json",
                "number,url,headRefName,headRefOid,isCrossRepository,state,mergedAt"
            ]
        );
        let got = parse(row.to_string().as_bytes(), &project, 72, &head).unwrap();
        assert_eq!(got.state, "merged");
        assert_eq!(got.merged_at.unwrap(), 1797221580000);
        for (source, expected) in [("OPEN", "open"), ("CLOSED", "closed")] {
            row["state"] = json!(source);
            row["mergedAt"] = json!(null);
            let got = parse(row.to_string().as_bytes(), &project, 72, &head).unwrap();
            assert_eq!(got.state, expected);
            assert_eq!(got.merged_at, None);
        }
    }

    #[test]
    fn never_confuse_other_heads_repositories_numbers_or_closure_with_a_merge() {
        let (project, head, row) = example();
        for (key, value) in [
            ("number", json!(7)),
            ("isCrossRepository", json!(true)),
            ("url", json!("https://github.com/owner/other/pull/72")),
            ("headRefName", json!("task-2")),
            ("headRefOid", json!("b".repeat(40))),
            ("mergedAt", json!(null)),
            ("state", json!("CLOSED")),
            ("state", json!("other")),
            ("mergedAt", json!("yesterday")),
        ] {
            let mut changed = row.clone();
            changed[key] = value;
            assert!(
                parse(changed.to_string().as_bytes(), &project, 72, &head).is_err(),
                "{key}"
            );
        }
        assert!(parse(row.to_string().as_bytes(), &project, 0, &head).is_err());
    }
}
