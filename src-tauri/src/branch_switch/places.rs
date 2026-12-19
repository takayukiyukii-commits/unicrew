//! 作業場所の一覧。Git が返した絶対パス・ロック理由・削除候補の理由は画面や AI に渡さない。
use super::{limited, real, Path, Serialize};

#[derive(Debug, Default, Serialize)]
pub(crate) struct Place {
    branch: Option<String>,
    head: Option<String>,
    current: bool,
    main: bool,
    detached: bool,
    locked: bool,
    prunable: bool,
    bare: bool,
}

fn places(bytes: &[u8], root: &Path) -> Result<Vec<Place>, String> {
    let invalid = "WORKTREE_LIST_INVALID";
    if !bytes.starts_with(b"worktree ") || !bytes.ends_with(b"\0\0") {
        return Err(invalid.into());
    }
    let mut rows = Vec::new();
    let mut row: Option<Place> = None;
    for field in bytes.split(|&b| b == 0) {
        if field.is_empty() {
            if let Some(item) = row.take() {
                if !item.bare && (item.head.is_none() || item.detached == item.branch.is_some()) {
                    return Err(invalid.into());
                }
                rows.push(item);
            }
            continue;
        }
        if let Some(path) = field.strip_prefix(b"worktree ") {
            if row.is_some() || path.is_empty() || rows.len() >= 4096 {
                return Err(invalid.into());
            }
            let current = std::str::from_utf8(path).is_ok_and(|path| {
                // 不明な場所やネットワーク共有を開かず、Git の文字列だけを比べる。
                #[cfg(windows)]
                {
                    let normalized = |s: &str| s.trim_start_matches(r"\\?\").replace('\\', "/").to_lowercase();
                    normalized(path) == normalized(&root.to_string_lossy())
                }
                #[cfg(not(windows))]
                {
                    Path::new(path) == root
                }
            });
            row = Some(Place { main: rows.is_empty(), current, ..Place::default() });
            continue;
        }
        let entry = row.as_mut().ok_or(invalid)?;
        if let Some(value) = field.strip_prefix(b"branch refs/heads/") {
            let name = std::str::from_utf8(value).map_err(|_| invalid)?;
            if name.is_empty() || entry.branch.is_some() || name.chars().any(char::is_control) {
                return Err(invalid.into());
            }
            entry.branch = Some(name.to_owned());
        } else if let Some(hash) = field.strip_prefix(b"HEAD ") {
            if entry.head.is_some() || !matches!(hash.len(), 40 | 64) || !hash.iter().all(u8::is_ascii_hexdigit) {
                return Err(invalid.into());
            }
            entry.head = Some(String::from_utf8_lossy(&hash[..12]).into_owned());
        } else if field == b"bare" {
            entry.bare = true;
        } else if field == b"detached" {
            entry.detached = true;
        } else if field == b"locked" || field.starts_with(b"locked ") {
            entry.locked = true;
        } else if field == b"prunable" || field.starts_with(b"prunable ") {
            entry.prunable = true;
        } else { return Err(invalid.into()); }
    }
    Ok(rows)
}

#[tauri::command]
pub(crate) async fn worktree_places(workspace: String) -> Result<Vec<Place>, String> {
    let ws = Path::new(&workspace);
    let top = super::read(ws, &["rev-parse", "--show-toplevel"]).await?;
    let root = real(Path::new(top.trim_end_matches(['\n', '\r'])))?;
    let data = limited(ws, &["worktree", "list", "--porcelain", "-z"]).await?;
    places(&data, &root)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_strips_paths_and_reasons_and_rejects_a_partial_result() {
        let data = b"worktree /secret/project\0HEAD 0123456789012345678901234567890123456789\0branch refs/heads/topic/test\0\0worktree /secret/a\nb\0HEAD 0123456789012345678901234567890123456789\0detached\0locked private\nreason\0prunable private\0\0";
        let items = places(data, Path::new("/secret/project")).unwrap();
        assert_eq!(items.len(), 2);
        assert!(items[0].main && items[0].current && items[1].detached && items[1].locked && items[1].prunable);
        let text = serde_json::to_string(&items).unwrap();
        assert!(!text.contains("secret") && !text.contains("private"));
        assert!(places(&data[..data.len()-1], Path::new("/")).is_err());
        assert!(places(b"worktree /x\0branch refs/heads/other\0\0", Path::new("/")).is_err());
    }
}
