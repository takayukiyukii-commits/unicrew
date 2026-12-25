//! 画面に出した巻き戻し対象と実行時の状態を照合する。確認だけでは参照を作らない。
use crate::{
    branch_switch,
    checkpoint_changes::{Changes, Scope},
    git_out, git_path, is_hex_oid, list_checkpoints, pty, snapshot_tree, working_in, worktree_handoff,
    AgentState,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Review {
    pub(super) workspace: String,
    pub(super) thread_id: String,
    pub(super) oid: String,
    reference: String,
    head: String,
    target_tree: String,
    current_tree: String,
    restore: Vec<String>,
    remove: Vec<String>,
    original: std::collections::HashMap<String, String>,
}

pub(super) struct Checked {
    pub(super) review: Review,
    pub(super) top: PathBuf,
    pub(super) scope: Scope,
    pub(super) changes: Changes,
}

pub(super) async fn available(app: &AppHandle, top: &Path, others: &[String]) -> Result<(), String> {
    branch_switch::exclusive(top, others).await?;
    if app.get_webview_window("editor").is_some() {
        return Err("CHECKPOINT_EDITOR".into());
    }
    if pty::has_open_terminal()? {
        return Err("CHECKPOINT_TERMINAL".into());
    }
    Ok(())
}

pub(super) async fn stopped(state: &AgentState, thread_id: &str, dir: &Path) -> Result<(), String> {
    let prefix = format!("office.{thread_id}.");
    let sessions = state.sessions.lock().await;
    if sessions.keys().any(|key| key.starts_with(&prefix)) || working_in(&sessions, dir) {
        return Err("CHECKPOINT_BUSY".into());
    }
    Ok(())
}

pub(super) async fn verify_head(top: &Path, head: &str) -> Result<(), String> {
    if !full_oid(head) || git_out(top, &["rev-parse", "--verify", "HEAD"]).await? != head {
        return Err("CHECKPOINT_CHANGED".into());
    }
    Ok(())
}

fn full_oid(oid: &str) -> bool {
    matches!(oid.len(), 40 | 64) && is_hex_oid(oid)
}

pub(super) async fn inspect(
    app: &AppHandle,
    workspace: String,
    thread_id: String,
    oid: String,
    others: &[String],
) -> Result<Checked, String> {
    if !full_oid(&oid) {
        return Err("CHECKPOINT_MISSING".into());
    }
    let ws = Path::new(&workspace);
    let top = PathBuf::from(
        git_path(ws, "--show-toplevel")
            .await
            .map_err(|_| "CHECKPOINT_GIT")?,
    );
    available(app, &top, others).await?;
    if worktree_handoff::unfinished(&top).await? {
        return Err("CHECKPOINT_BUSY".into());
    }
    let scope = Scope::read(&top, ws).await?;
    let reference = scope.reference(&top, &thread_id).await?;
    let target_tree = list_checkpoints(&top, &reference)
        .await
        .into_iter()
        .find(|(_, id, tree)| id == &oid && full_oid(tree))
        .map(|(_, _, tree)| tree)
        .ok_or("CHECKPOINT_MISSING")?;
    let head = git_out(&top, &["rev-parse", "--verify", "HEAD"])
        .await
        .map_err(|_| "CHECKPOINT_GIT")?;
    // その後のコミットを未保存の差分として戻さない。記録を作った時点の親とも突き合わせる。
    let parent = git_out(&top, &["rev-parse", "--verify", &format!("{oid}^")])
        .await
        .map_err(|_| "CHECKPOINT_HEAD")?;
    if parent != head {
        return Err("CHECKPOINT_HEAD".into());
    }
    let (current_tree, index) = snapshot_tree(app, ws).await?;
    tokio::fs::remove_file(index)
        .await
        .map_err(|_| "CHECKPOINT_TEMP")?;
    let changes = scope.changes(&top, &target_tree, &current_tree).await?;
    Scope::confirm(&top, ws, &thread_id, &reference).await?;
    let review = Review {
        workspace,
        thread_id,
        oid,
        reference,
        head,
        target_tree,
        current_tree,
        restore: changes.restore.clone(),
        remove: changes.remove.clone(),
        original: changes.original.clone(),
    };
    Ok(Checked {
        review,
        top,
        scope,
        changes,
    })
}

impl Review {
    pub(super) fn confirm(&self, expected: &Review) -> Result<(), String> {
        if self != expected {
            return Err("CHECKPOINT_CHANGED".into());
        }
        Ok(())
    }

    pub(super) async fn recheck(&self, top: &Path, ws: &Path) -> Result<(), String> {
        Scope::confirm(top, ws, &self.thread_id, &self.reference).await?;
        if worktree_handoff::unfinished(top).await?
            || git_out(top, &["rev-parse", "--verify", "HEAD"]).await? != self.head
        {
            return Err("CHECKPOINT_CHANGED".into());
        }
        Ok(())
    }

    pub(super) fn head(&self) -> &str {
        &self.head
    }
    pub(super) fn reference(&self) -> &str {
        &self.reference
    }
    pub(super) fn target(&self) -> &str {
        &self.target_tree
    }
    pub(super) fn current(&self) -> &str {
        &self.current_tree
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn records_only_the_reviewed_parent_and_keeps_the_index_untouched() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        git_out(root, &["init", "--quiet"]).await.unwrap();
        let tree = git_out(root, &["write-tree"]).await.unwrap();
        let commit = |message: &'static str| {
            let tree = tree.clone();
            async move {
                git_out(
                    root,
                    &[
                        "-c",
                        "user.name=Test",
                        "-c",
                        "user.email=test@localhost",
                        "commit-tree",
                        &tree,
                        "-m",
                        message,
                    ],
                )
                .await
                .unwrap()
            }
        };
        let a = commit("a").await;
        let b = commit("b").await;
        git_out(root, &["update-ref", "HEAD", &a]).await.unwrap();
        let scope = Scope::read(root, root).await.unwrap();
        let reference = scope.reference(root, "one").await.unwrap();
        let first = crate::checkpoint_write(root, root, "one", &reference, &a, &tree, "first")
            .await
            .unwrap();
        assert_eq!(
            git_out(root, &["rev-parse", &format!("{}^", first.oid)])
                .await
                .unwrap(),
            a
        );
        git_out(root, &["update-ref", "HEAD", &b, &a])
            .await
            .unwrap();
        assert!(
            crate::checkpoint_write(root, root, "one", &reference, &a, &tree, "late")
                .await
                .is_err()
        );
        let second = crate::checkpoint_write(root, root, "one", &reference, &b, &tree, "new")
            .await
            .unwrap();
        assert_ne!(first.oid, second.oid);
        assert!(!second.reused);
        assert_eq!(git_out(root, &["rev-parse", "HEAD"]).await.unwrap(), b);
        assert_eq!(git_out(root, &["write-tree"]).await.unwrap(), tree);
    }

    #[test]
    fn any_change_since_preview_requires_another_review() {
        let original = Review {
            workspace: "docs".into(),
            thread_id: "one".into(),
            oid: "1".repeat(40),
            reference: "ref".into(),
            head: "2".repeat(40),
            target_tree: "3".repeat(40),
            current_tree: "4".repeat(40),
            restore: vec!["a".into()],
            remove: vec!["b".into()],
            original: Default::default(),
        };
        let encoded = serde_json::to_value(&original).unwrap();
        original
            .confirm(&serde_json::from_value(encoded.clone()).unwrap())
            .unwrap();
        for key in [
            "workspace",
            "threadId",
            "oid",
            "reference",
            "head",
            "targetTree",
            "currentTree",
            "restore",
            "remove",
        ] {
            let mut changed = encoded.clone();
            changed[key] = if changed[key].is_array() {
                serde_json::json!([])
            } else {
                serde_json::json!("different")
            };
            assert!(
                original
                    .confirm(&serde_json::from_value(changed).unwrap())
                    .is_err(),
                "{key}"
            );
        }
        let mut raw_change = original.clone();
        raw_change.original.insert("a".into(), "0".repeat(40));
        assert!(original.confirm(&raw_change).is_err());
        assert!(!full_oid("abcdef"));
        assert!(!full_oid(&"x".repeat(40)));
        assert!(full_oid(&"a".repeat(64)));
    }
}
