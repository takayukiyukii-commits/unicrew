//! 利用者が選んだ Git フォルダだけをプロジェクトに関連付ける。
//! パスを使い回しても、別のリポジトリの内容に自動で切り替わらないよう照合する。
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

const INVALID: &str = "REPOSITORY_LOCATION";
const SAME: &str = "REPOSITORY_SAME";

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Repository {
    path: String,
    identity: String,
    shared: String,
}

fn folder(p: &Path) -> Result<PathBuf, String> {
    if !p.is_absolute() || !p.is_dir() {
        return Err(INVALID.into());
    }
    p.canonicalize().map_err(|_| INVALID.into())
}

fn stamp(path: &Path) -> Result<String, String> {
    super::directory_id::identity(path).map_err(|_| INVALID.to_string())
}

async fn git_folder(ws: &Path, option: &str) -> Result<PathBuf, String> {
    let name = super::git_path(ws, option).await.map_err(|_| INVALID)?;
    if name.is_empty() {
        return Err(INVALID.into());
    }
    folder(&ws.join(name))
}

#[tauri::command]
pub(super) async fn project_repository(
    project: String,
    path: String,
) -> Result<Repository, String> {
    let owner = Path::new(&project);
    let repo = Path::new(&path);
    if [project.as_str(), path.as_str()].iter().any(|p| {
        p.trim() != *p
            || p.chars().any(|c| {
                c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
            })
    }) {
        return Err(INVALID.into());
    }
    #[cfg(windows)]
    for ws in [owner, repo] {
        use std::path::{Component, Prefix};
        if !matches!(ws.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)))
        {
            return Err(INVALID.into());
        }
    }
    let root = folder(repo)?;
    let main = folder(owner)?;
    if main == root {
        return Err(SAME.into());
    }
    // 選択したサブフォルダの外へ読み取り範囲を広げない。
    if git_folder(repo, "--show-toplevel").await? != root {
        return Err(INVALID.into());
    }
    let shared = git_folder(repo, "--git-common-dir").await?;
    if git_folder(owner, "--git-common-dir").await.as_ref().ok() == Some(&shared) {
        return Err(SAME.into());
    }
    let dir = git_folder(repo, "--absolute-git-dir").await?;
    let mut id = Sha256::new();
    for key in [&main, &root, &dir, &shared] {
        id.update(stamp(key)?);
    }
    Ok(Repository {
        path,
        identity: format!("{:x}", id.finalize()),
        shared: stamp(&shared)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[tokio::test]
    async fn chosen_root_only_and_same_directory_with_new_repository() {
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("main");
        let sibling = tmp.path().join("隣");
        let nested = sibling.join("sub");
        fs::create_dir(&main).unwrap();
        fs::create_dir_all(&nested).unwrap();
        let path = |p: &Path| p.to_string_lossy().to_string();
        let probe = |p: &Path| project_repository(path(&main), path(p));
        assert_eq!(probe(&sibling).await.unwrap_err(), INVALID);
        assert_eq!(probe(&main).await.unwrap_err(), SAME);
        super::super::git_out(&sibling, &["init", "--template=", "-q"])
            .await
            .unwrap();
        assert_eq!(probe(&nested).await.unwrap_err(), INVALID);
        let a = probe(&sibling).await.unwrap();
        fs::write(nested.join("keep"), "notes").unwrap();
        assert_eq!(probe(&sibling).await.unwrap(), a);
        assert_eq!(
            project_repository(path(&nested), path(&sibling))
                .await
                .unwrap_err(),
            SAME
        );
        // 一時領域で管理用ディレクトリだけを別名で残し、同名の新しい記録と区別する。
        fs::rename(sibling.join(".git"), tmp.path().join("previous")).unwrap();
        super::super::git_out(&sibling, &["init", "--template=", "-q"])
            .await
            .unwrap();
        let b = probe(&sibling).await.unwrap();
        assert_ne!(b.identity, a.identity);
        assert_ne!(b.shared, a.shared);
        assert_eq!(fs::read_to_string(nested.join("keep")).unwrap(), "notes");
    }
}
