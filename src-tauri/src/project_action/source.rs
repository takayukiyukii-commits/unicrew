//! T3 Code 64fe9a63 の packages/contracts/src/t3ProjectFile.ts を参考にした処理の一覧。
//! Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
//! 手順は固定 ID で参照する。自動起動の指定、質問への回答の埋め込み、外の設定の取り込みはしない。

use super::{BUSY, CHANGED, INVALID};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const FILE_LIMIT: u64 = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Location {
    pub(super) workspace: String,
    root: Option<String>,
    branch: Option<String>,
    local_branch: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Script {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) command: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    icon: Option<Icon>,
    #[serde(default, rename = "suggestOnWorktreeCreate")]
    suggest: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Icon {
    Play,
    Check,
    Test,
    Build,
    Install,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    version: u8,
    scripts: Vec<Script>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Review {
    pub(super) revision: String,
    pub(super) folder: String,
    pub(super) shell: &'static str,
    pub(super) scripts: Vec<Script>,
    pub(super) branch: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Choice {
    pub(super) location: Location,
    pub(super) revision: String,
    pub(super) script_id: String,
    pub(super) job_id: String,
}

// 確認画面で読める1行だけを受け付ける。名前やコマンドを勝手に直して実行しない。
fn line(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.trim() == value
        && value.encode_utf16().count() <= max
        && value.chars().all(visible)
}

pub(super) fn visible(c: char) -> bool {
    !c.is_control()
        && !matches!(c,
            '\u{00ad}' | '\u{034f}' | '\u{061c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' |
            '\u{17b5}' | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' |
            '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{3164}' |
            '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}' | '\u{fff9}'..='\u{fffb}' |
            '\u{e0000}'..='\u{e007f}' | '\u{e0100}'..='\u{e01ef}')
}

fn parse(raw: &[u8]) -> Result<Vec<Script>, String> {
    let file: File = serde_json::from_slice(raw.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(raw))
        .map_err(|_| INVALID)?;
    if file.version != 1 || file.scripts.is_empty() || file.scripts.len() > 50 {
        return Err(INVALID.into());
    }
    let mut ids = HashSet::new();
    for script in &file.scripts {
        if !crate::clean_exit::valid_id(&script.id)
            || !ids.insert(script.id.to_ascii_lowercase())
            || !line(&script.name, 80)
            || !line(&script.command, 4096)
        {
            return Err(INVALID.into());
        }
    }
    Ok(file.scripts)
}

fn read_file(dir: &Path, position: Option<(String, String)>) -> Result<Review, String> {
    let path = dir.join("unicrew.json");
    let meta = fs::symlink_metadata(&path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "ACTION_MISSING"
        } else {
            INVALID
        }
    })?;
    if !meta.is_file() || crate::composer_reference::link(&meta) || meta.len() > FILE_LIMIT {
        return Err(INVALID.into());
    }
    let mut bytes = Vec::new();
    fs::File::open(&path)
        .map_err(|_| INVALID)?
        .take(FILE_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| INVALID)?;
    if bytes.len() as u64 != meta.len() || path.canonicalize().map_err(|_| CHANGED)? != path {
        return Err(CHANGED.into());
    }
    let scripts = parse(&bytes)?;
    let folder = dir
        .to_str()
        .filter(|s| line(s, 4096))
        .ok_or(INVALID)?
        .to_string();
    let mut digest = Sha256::new();
    digest.update(folder.as_bytes());
    digest.update([0]);
    if let Some((branch, head)) = &position {
        if !line(branch, 512) {
            return Err(INVALID.into());
        }
        digest.update(branch.as_bytes());
        digest.update([0]);
        digest.update(head.as_bytes());
    }
    digest.update([0]);
    digest.update(&bytes);
    Ok(Review {
        shell: if cfg!(windows) { "cmd.exe" } else { "/bin/sh" },
        revision: format!("{:x}", digest.finalize()),
        folder,
        scripts,
        branch: position.map(|(branch, _)| branch),
    })
}

impl Location {
    fn folder(&self) -> Result<PathBuf, String> {
        let ws = Path::new(&self.workspace);
        if !ws.is_absolute() || !line(&self.workspace, 4096) || !ws.is_dir() {
            return Err(CHANGED.into());
        }
        let folder = ws.canonicalize().map_err(|_| CHANGED)?;
        // cmd.exe は UNC の作業場所を受け付けず、別の場所で続けることがある。
        #[cfg(windows)]
        {
            use std::path::{Component, Prefix};
            if !matches!(folder.components().next(), Some(Component::Prefix(p))
                if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
            {
                return Err("ACTION_FOLDER".into());
            }
        }
        if !crate::trust::is_workspace_trusted(self.workspace.clone())
            .map_err(|_| "ACTION_TRUST")?
        {
            return Err("ACTION_TRUST".into());
        }
        Ok(folder)
    }

    pub(super) async fn review(&self) -> Result<Review, String> {
        let folder = self.folder()?;
        if let (Some(root), Some(branch), None) = (&self.root, &self.branch, &self.local_branch) {
            crate::check_worktree(self.workspace.clone(), root.clone(), branch.clone(), None)
                .await
                .map_err(|_| CHANGED)?;
        } else if self.root.is_some() || self.branch.is_some() {
            return Err(CHANGED.into());
        }
        let position = if folder
            .ancestors()
            .any(|p| p.join(".git").try_exists().unwrap_or(true))
        {
            Some(
                crate::branch_switch::position(&folder)
                    .await
                    .map_err(|_| CHANGED)?,
            )
        } else {
            None
        };
        if let Some(expected) = self.local_branch.as_ref().or(self.branch.as_ref()) {
            if position.as_ref().map(|p| &p.0) != Some(expected) {
                return Err(CHANGED.into());
            }
        }
        if self.folder()? != folder {
            return Err(CHANGED.into());
        }
        read_file(&folder, position)
    }
}

impl Choice {
    pub(super) fn select<'a>(&self, review: &'a Review) -> Result<&'a Script, String> {
        if self.revision != review.revision
            || self.job_id.len() != 36
            || !self.job_id.bytes().enumerate().all(|(i, b)| match i {
                8 | 13 | 18 | 23 => b == b'-',
                _ => b.is_ascii_digit() || (b'a'..=b'f').contains(&b),
            })
        {
            return Err(CHANGED.into());
        }
        review
            .scripts
            .iter()
            .find(|item| item.id == self.script_id)
            .ok_or(CHANGED.into())
    }

    pub(super) async fn verify(&self) -> Result<(Review, Script), String> {
        let review = self.location.review().await?;
        let script = self.select(&review)?.clone();
        if self.location.root.is_some()
            && crate::pty::open_folders()?
                .iter()
                .any(|path| overlaps(Path::new(&review.folder), path))
        {
            return Err(BUSY.into());
        }
        Ok((review, script))
    }
}

pub(crate) fn overlaps(one: &Path, other: &str) -> bool {
    Path::new(other)
        .canonicalize()
        .map_or(true, |two| one.starts_with(&two) || two.starts_with(one))
}

#[cfg(test)]
#[path = "source_tests.rs"]
mod tests;
