//! 巻き戻し前に、戻すファイル・消えるファイルと作業範囲を照合する。
use crate::{
    checkpoint_prefix, git_out, git_path, git_stdin_env, restore_path_allowed, worktree_handoff,
};
use std::path::{Path, PathBuf};

const SCOPE: &str = "作業フォルダの範囲を確認できないため、巻き戻しを中止しました";
const FORMAT: &str = "巻き戻すファイルの一覧を確認できませんでした";
const SPECIAL: &str = "通常のファイル以外を含むため、巻き戻しを中止しました";

pub(super) struct Scope {
    prefix: String,
    pub(super) folder: PathBuf,
}

impl Scope {
    pub(super) async fn read(top: &Path, workspace: &Path) -> Result<Self, String> {
        // --show-prefix の取得失敗と、ルートを表す空文字を区別する。先頭の空白も名前の一部。
        let prefix = git_path(workspace, "--show-prefix")
            .await
            .map_err(|_| SCOPE)?;
        Self::verify(top, workspace, prefix)
    }

    fn verify(top: &Path, workspace: &Path, prefix: String) -> Result<Self, String> {
        if !prefix.is_empty() && (!prefix.ends_with('/') || !valid(&prefix[..prefix.len() - 1])) {
            return Err(SCOPE.into());
        }
        let root = top.canonicalize().map_err(|_| SCOPE)?;
        let actual = workspace.canonicalize().map_err(|_| SCOPE)?;
        if !actual.is_dir() || root.join(&prefix) != actual {
            return Err(SCOPE.into());
        }
        Ok(Self {
            folder: top.join(&prefix),
            prefix,
        })
    }

    // 別の作業場所と参照を共有する Git でも、保存した範囲だけに戻せるようにする。
    // 保存先の名前にフォルダ名や会話の全文字列を直接残さない。旧版の番号だけでは復元しない。
    pub(super) async fn reference(&self, top: &Path, thread: &str) -> Result<String, String> {
        let base = checkpoint_prefix(thread)?;
        let root = top.canonicalize().map_err(|_| SCOPE)?;
        let location = git_path(top, "--absolute-git-dir").await?;
        let branch = match git_out(top, &["symbolic-ref", "--quiet", "HEAD"]).await {
            Ok(name) => name,
            Err(_) => git_out(top, &["rev-parse", "--verify", "HEAD"]).await?,
        };
        let identity = serde_json::to_vec(&(thread, root, &self.prefix, location, branch))
            .map_err(|_| SCOPE)?;
        let value = git_stdin_env(top, &["hash-object", "--stdin"], &[], &identity).await?;
        let oid = std::str::from_utf8(&value).map_err(|_| SCOPE)?.trim();
        if !matches!(oid.len(), 40 | 64) || !crate::is_hex_oid(oid) {
            return Err(SCOPE.into());
        }
        Ok(format!("{base}scope-{oid}/"))
    }

    pub(super) async fn confirm(
        top: &Path,
        workspace: &Path,
        thread: &str,
        expected: &str,
    ) -> Result<(), String> {
        let current = Self::read(top, workspace).await?;
        if current.reference(top, thread).await? != expected {
            return Err("確認中に作業フォルダかブランチが変わりました".into());
        }
        Ok(())
    }

    pub(super) async fn changes(
        &self,
        top: &Path,
        target: &str,
        now: &str,
    ) -> Result<Changes, String> {
        let data = worktree_handoff::limited(
            top,
            &[
                "diff-tree",
                "-r",
                "--raw",
                "--no-commit-id",
                "--no-renames",
                "-z",
                target,
                now,
            ],
        )
        .await
        .map_err(|_| FORMAT)?;
        let mut changes = parse(&data, &self.prefix)?;
        if !changes.check(top) {
            return Err("作業場所にリンクがあるか、ファイルの状態が変わりました".into());
        }
        changes.original = changes.raw_hashes(top).await?;
        Ok(changes)
    }
}

#[derive(Default)]
pub(super) struct Changes {
    pub(super) restore: Vec<String>,
    pub(super) remove: Vec<String>,
    missing: Vec<String>,
    pub(super) original: std::collections::HashMap<String, String>,
}

impl Changes {
    // 改行の変換や属性の変更を挟んでも、比較後に保存された別の内容を消さない。
    async fn raw_hashes(
        &self,
        top: &Path,
    ) -> Result<std::collections::HashMap<String, String>, String> {
        let files: Vec<_> = self
            .restore
            .iter()
            .filter(|p| !self.missing.contains(p))
            .chain(&self.remove)
            .collect();
        let mut result = std::collections::HashMap::new();
        for group in files.chunks(24) {
            let mut args = vec!["hash-object", "--no-filters", "--"];
            args.extend(group.iter().map(|p| p.as_str()));
            let raw = git_out(top, &args).await?;
            let mut hashes = raw.lines();
            for path in group {
                let oid = hashes.next().ok_or(FORMAT)?;
                if !matches!(oid.len(), 40 | 64) || !crate::is_hex_oid(oid) {
                    return Err(FORMAT.into());
                }
                result.insert((*path).clone(), oid.to_owned());
            }
            if hashes.next().is_some() {
                return Err(FORMAT.into());
            }
        }
        Ok(result)
    }

    pub(super) async fn unchanged(&self, top: &Path) -> bool {
        self.check(top) && self.raw_hashes(top).await.as_ref() == Ok(&self.original)
    }

    // 画面と照合した一覧だけを記録から書き出す。普段の index には触らない。
    pub(super) async fn write_reviewed(
        &self,
        top: &Path,
        index: &str,
        safety: &str,
    ) -> Result<(), String> {
        if !self.unchanged(top).await {
            return Err("CHECKPOINT_CHANGED".into());
        }
        if self.restore.is_empty() {
            return Ok(());
        }
        let mut input = Vec::new();
        for path in &self.restore {
            input.extend_from_slice(path.as_bytes());
            input.push(0);
        }
        git_stdin_env(
            top,
            &["checkout-index", "-f", "-z", "--stdin"],
            &[("GIT_INDEX_FILE", index)],
            &input,
        )
        .await
        .map_err(|_| format!("CHECKPOINT_PARTIAL:{safety}"))?;
        Ok(())
    }

    pub(super) async fn removal_unchanged(&self, top: &Path, path: &String) -> bool {
        let Some(expected) = self.original.get(path) else {
            return false;
        };
        worktree_handoff::destinations(top, std::slice::from_ref(path), &[])
            && git_out(top, &["hash-object", "--no-filters", "--", path])
                .await
                .as_ref()
                == Ok(expected)
    }

    pub(super) fn check(&self, top: &Path) -> bool {
        let files: Vec<_> = self.restore.iter().chain(&self.remove).cloned().collect();
        worktree_handoff::destinations(top, &files, &self.missing)
    }
}

fn valid(path: &str) -> bool {
    !path.contains(['\\', ':'])
        && !path.chars().any(char::is_control)
        && !path
            .split('/')
            .any(|s| s.is_empty() || s.eq_ignore_ascii_case(".git") || s.ends_with([' ', '.']))
}

// 記録から現在への差を見る。A は現在だけにあり、D は記録だけにある。
fn parse(raw: &[u8], prefix: &str) -> Result<Changes, String> {
    let mut changes = Changes::default();
    if raw.is_empty() {
        return Ok(changes);
    }
    let text = std::str::from_utf8(raw).map_err(|_| FORMAT)?;
    let mut parts = text.strip_suffix('\0').ok_or(FORMAT)?.split('\0');
    while let Some(meta) = parts.next() {
        let path = parts.next().ok_or(FORMAT)?;
        if !path.starts_with(prefix) {
            continue;
        }
        if !restore_path_allowed(path, prefix) || !valid(path) {
            return Err(SCOPE.into());
        }
        let fields: Vec<_> = meta.split_ascii_whitespace().collect();
        match fields.as_slice() {
            [":000000", "100644" | "100755", _, _, "A"] => changes.remove.push(path.to_owned()),
            [":100644" | ":100755", "000000", _, _, "D"] => {
                changes.restore.push(path.to_owned());
                changes.missing.push(path.to_owned());
            }
            [":100644" | ":100755", "100644" | "100755", _, _, "M"] => {
                changes.restore.push(path.to_owned())
            }
            _ => return Err(SPECIAL.into()),
        }
        if changes.restore.len() + changes.remove.len() > 200 {
            return Err("一度に巻き戻せるファイルは200件までです".into());
        }
    }
    changes.restore.sort();
    changes.remove.sort();
    Ok(changes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn checks_content_again_even_when_name_and_size_are_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note");
        std::fs::write(&file, "old").unwrap();
        let mut plan = parse(b":000000 100644 a b A\0note\0", "").unwrap();
        plan.original = plan.raw_hashes(dir.path()).await.unwrap();
        assert!(plan.removal_unchanged(dir.path(), &plan.remove[0]).await);
        std::fs::write(&file, "new").unwrap();
        assert!(!plan.removal_unchanged(dir.path(), &plan.remove[0]).await);
        assert_eq!(std::fs::read_to_string(file).unwrap(), "new");
    }

    #[tokio::test]
    async fn references_are_bound_to_the_folder_and_the_entire_conversation_id() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git_out(root, &["init", "--quiet"]).await.unwrap();
        let sub = root.join("docs");
        std::fs::create_dir(&sub).unwrap();
        let a = Scope::read(root, root).await.unwrap();
        let b = Scope::read(root, &sub).await.unwrap();
        let id = "same123456789012345678901more";
        let base = a.reference(root, id).await.unwrap();
        assert_ne!(base, b.reference(root, id).await.unwrap());
        assert_ne!(base, a.reference(root, &format!("{id}2")).await.unwrap());
        assert_ne!(base, checkpoint_prefix(id).unwrap());
        assert_eq!(base, a.reference(root, id).await.unwrap());
        Scope::confirm(root, root, id, &base).await.unwrap();
        assert!(Scope::confirm(root, &sub, id, &base).await.is_err());
        // 試験用に作った空のリポジトリで、記録準備中のブランチ変更を再現する。
        git_out(
            root,
            &["symbolic-ref", "HEAD", "refs/heads/checkpoint-test-other"],
        )
        .await
        .unwrap();
        assert!(Scope::confirm(root, root, id, &base).await.is_err());
    }

    #[tokio::test]
    async fn reads_git_tree_changes_without_applying_them() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let sub = root.join("docs");
        std::fs::create_dir(&sub).unwrap();
        git_out(root, &["init", "--quiet"]).await.unwrap();
        std::fs::write(sub.join("note.txt"), "before").unwrap();
        git_out(root, &["add", "--", "docs/note.txt"])
            .await
            .unwrap();
        let before = git_out(root, &["write-tree"]).await.unwrap();
        std::fs::write(sub.join("note.txt"), "after").unwrap();
        std::fs::write(sub.join("new file.txt"), "new").unwrap();
        std::fs::write(root.join("keep.txt"), "outside").unwrap();
        git_out(
            root,
            &[
                "add",
                "--",
                "docs/note.txt",
                "docs/new file.txt",
                "keep.txt",
            ],
        )
        .await
        .unwrap();
        let after = git_out(root, &["write-tree"]).await.unwrap();
        let scope = Scope::read(root, &sub).await.unwrap();
        let plan = scope.changes(root, &before, &after).await.unwrap();
        assert_eq!(plan.restore, ["docs/note.txt"]);
        assert_eq!(plan.remove, ["docs/new file.txt"]);
        assert!(plan.unchanged(root).await);
        std::fs::write(sub.join("note.txt"), "after\r\n").unwrap();
        assert!(!plan.unchanged(root).await);
        assert!(plan.removal_unchanged(root, &plan.remove[0]).await);
        assert_eq!(
            std::fs::read_to_string(sub.join("note.txt")).unwrap(),
            "after\r\n"
        );
        assert_eq!(
            std::fs::read_to_string(root.join("keep.txt")).unwrap(),
            "outside"
        );
    }

    #[tokio::test]
    async fn writes_only_missing_reviewed_files_with_a_separate_index() {
        // 読み戻すファイルは試験用の Git オブジェクトの中だけに作る。
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let sub = root.join("docs");
        std::fs::create_dir(&sub).unwrap();
        git_out(root, &["init", "--quiet"]).await.unwrap();
        std::fs::write(root.join("keep"), "index").unwrap();
        git_out(root, &["add", "--", "keep"]).await.unwrap();
        let now = git_out(root, &["write-tree"]).await.unwrap();
        let index = root.join(".git").join("review-index");
        let index = index.to_str().unwrap();
        let env = [("GIT_INDEX_FILE", index)];
        let data = git_stdin_env(root, &["hash-object", "-w", "--stdin"], &[], b"saved")
            .await
            .unwrap();
        let oid = std::str::from_utf8(&data).unwrap().trim();
        crate::git_out_env(root, &["read-tree", &now], &env)
            .await
            .unwrap();
        let name = "docs/メモ 1.txt";
        for path in [name, "docs/two.txt", "outside.txt"] {
            crate::git_out_env(
                root,
                &["update-index", "--add", "--cacheinfo", "100644", oid, path],
                &env,
            )
            .await
            .unwrap();
        }
        let saved = crate::git_out_env(root, &["write-tree"], &env)
            .await
            .unwrap();
        let scope = Scope::read(root, &sub).await.unwrap();
        let plan = scope.changes(root, &saved, &now).await.unwrap();
        assert_eq!(plan.restore.len(), 2);
        assert!(plan.remove.is_empty());

        // 対象がどちらも入っていない index なら Git の失敗を知らせ、復旧用の番号を失わない。
        let wrong = root.join(".git").join("wrong-index");
        let wrong = wrong.to_str().unwrap();
        crate::git_out_env(root, &["read-tree", &now], &[("GIT_INDEX_FILE", wrong)])
            .await
            .unwrap();
        assert_eq!(
            plan.write_reviewed(root, wrong, &now).await.unwrap_err(),
            format!("CHECKPOINT_PARTIAL:{now}")
        );
        assert!(!root.join(name).exists() && !sub.join("two.txt").exists());
        plan.write_reviewed(root, index, oid).await.unwrap();
        for path in [name, "docs/two.txt"] {
            assert_eq!(std::fs::read(root.join(path)).unwrap(), b"saved");
        }
        assert!(!root.join("outside.txt").exists());
        assert_eq!(git_out(root, &["write-tree"]).await.unwrap(), now);
        // 同じ確認結果は再利用できない。2回目は書き始める前に止める。
        assert_eq!(
            plan.write_reviewed(root, index, oid).await.unwrap_err(),
            "CHECKPOINT_CHANGED"
        );
    }

    #[test]
    fn only_the_actual_root_can_use_an_empty_prefix() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let sub = root.join(" docs");
        std::fs::create_dir(&sub).unwrap();
        assert!(Scope::verify(root, root, "".into()).is_ok());
        assert!(Scope::verify(root, &sub, "".into()).is_err());
        assert!(Scope::verify(root, &sub, "docs/".into()).is_err());
        assert!(Scope::verify(root, &sub, " docs/".into()).is_ok());
        assert!(Scope::verify(root, root, " docs/../".into()).is_err());
    }

    #[test]
    fn compares_only_regular_files_within_the_selected_folder() {
        let rows = b":000000 100644 a b A\0docs/new\0:100755 000000 a b D\0docs/lost\0:100644 100644 a b M\0docs/edit\0:000000 100644 a b A\0docs2/keep\0";
        let plan = parse(rows, "docs/").unwrap();
        assert_eq!(plan.restore, ["docs/edit", "docs/lost"]);
        assert_eq!(plan.remove, ["docs/new"]);
        assert_eq!(plan.missing, ["docs/lost"]);
    }

    #[test]
    fn rejects_partial_lists_unknown_file_types_and_ambiguous_names() {
        for raw in [
            b":100644 100644 a b M\0partial".as_slice(),
            b":120000 000000 a b D\0link\0",
            b":000000 100644 a b A\0a/../b\0",
            b":000000 100644 a b A\0.git/index\0",
            b":000000 100644 a b A\0\xff\0",
            b":100644 100644 a b R100\0a\0b\0",
        ] {
            assert!(parse(raw, "").is_err());
        }
        let rows = |n| {
            (0..n)
                .map(|i| format!(":100644 000000 a b D\0file{i}\0"))
                .collect::<String>()
        };
        assert!(parse(rows(200).as_bytes(), "").is_ok());
        assert!(parse(rows(201).as_bytes(), "").is_err());
    }

    #[test]
    fn detects_a_file_created_after_the_comparison_without_overwriting_it() {
        let dir = tempfile::tempdir().unwrap();
        let plan = parse(b":100644 000000 a b D\0note\0", "").unwrap();
        assert!(plan.check(dir.path()));
        let file = dir.path().join("note");
        std::fs::write(&file, "別の編集").unwrap();
        assert!(!plan.check(dir.path()));
        assert_eq!(std::fs::read_to_string(file).unwrap(), "別の編集");
    }
}
