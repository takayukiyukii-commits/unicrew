//! 入力欄の候補。選んだ場所の直下だけを調べる。通常のファイルは開かず、スキルは見出しの指定だけを読む。
pub(super) mod templates;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

const LIMIT: usize = 2048;
const INVALID: &str = "REFERENCE_FOLDER";

#[derive(Debug, Serialize)]
struct Entry {
    name: String,
    kind: &'static str,
    #[serde(rename = "userInvocable", skip_serializing_if = "Option::is_none")]
    user_invocable: Option<bool>,
    #[serde(skip)]
    skill_folder: Option<PathBuf>,
}

#[derive(Default, Debug, Serialize)]
pub(super) struct Names {
    entries: Vec<Entry>,
    truncated: bool,
}

pub(super) fn normal(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.ends_with('.')
        && name == name.trim()
        && !name.contains(['/', '\\', ':', '"'])
        && !name.chars().any(char::is_control)
}

/// 別の場所を指す物（シンボリックリンク・ジャンクション）か。meta は symlink_metadata で取った物。
/// Windows の「再解析ポイント」の印（0x400）だけで決めない。OneDrive の中のファイルとフォルダにも同じ印が付くが、行き先は変わらない。
/// 標準の is_symlink は印の種類まで読み、行き先を変える種類（name surrogate）だけを true にする。
pub(super) fn link(meta: &fs::Metadata) -> bool {
    meta.file_type().is_symlink()
}

/// 中身がまだこのPCに無いファイルか（OneDrive の「オンラインのみ」など）。読むとダウンロードが始まる。
pub(super) fn online_only(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem as win;
        meta.file_attributes()
            & (win::FILE_ATTRIBUTE_OFFLINE
                | win::FILE_ATTRIBUTE_RECALL_ON_OPEN
                | win::FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS)
            != 0
    }
    #[cfg(not(windows))]
    {
        let _ = meta;
        false
    }
}

fn child(root: &Path, parts: &[&str], optional: bool) -> Result<Option<PathBuf>, String> {
    if !root.is_absolute() {
        return Err(INVALID.into());
    }
    let base = root.canonicalize().map_err(|_| INVALID)?;
    let mut dir = base.clone();
    for part in parts {
        dir.push(part);
        match fs::symlink_metadata(&dir) {
            Ok(meta) if !link(&meta) && meta.is_dir() => {}
            Err(err) if optional && err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Ok(_) if optional => return Ok(None),
            _ => return Err(INVALID.into()),
        }
    }
    if dir.canonicalize().map_err(|_| INVALID)? != dir || !dir.starts_with(base) {
        return Err(INVALID.into());
    }
    Ok(Some(dir))
}

// SKILL.md の冒頭にある名前とメニューの指定だけを取り出す。本文や説明を画面・ログへ送らない。
fn skill_header(file: &Path, folder: String) -> Option<(String, bool)> {
    use std::io::{BufRead, BufReader, Read};
    let file = fs::File::open(file).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut lines = BufReader::new(file.take(8193)).split(b'\n');
    let head = lines.next().transpose().ok()?.unwrap_or_default();
    let head = head.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&head);
    if head.strip_suffix(b"\r").unwrap_or(head) != b"---" {
        return Some((folder, true));
    }
    let mut name = folder;
    let mut invocable = true;
    for bytes in lines {
        let bytes = bytes.ok()?;
        let line = std::str::from_utf8(&bytes).ok()?.trim_end();
        if line == "---" {
            return Some((name, invocable));
        }
        let scalar = |s: &str| {
            s.split(" #")
                .next()
                .unwrap_or("")
                .trim()
                .trim_matches(['\'', '"'])
                .to_owned()
        };
        if let Some(s) = line.strip_prefix("name:") {
            let value = scalar(s);
            if !crate::tool_switches::valid_skill(&value) {
                return None;
            }
            name = value;
        }
        if let Some(s) = line.strip_prefix("user-invocable:") {
            invocable = matches!(
                scalar(s).to_ascii_lowercase().as_str(),
                "true" | "yes" | "on"
            );
        }
    }
    None
}

fn append(names: &mut Names, dir: &Path, skill: Option<&'static str>) -> Result<(), String> {
    for (index, entry) in fs::read_dir(dir).map_err(|_| INVALID)?.enumerate() {
        if index >= LIMIT || names.entries.len() >= LIMIT {
            names.truncated = true;
            break;
        }
        let entry = entry.map_err(|_| INVALID)?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !normal(&name) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if link(&meta) {
            continue;
        }
        let kind = if let Some(scope) = skill {
            if !meta.is_dir()
                || !fs::symlink_metadata(entry.path().join("SKILL.md"))
                    .is_ok_and(|m| !link(&m) && m.is_file())
            {
                continue;
            }
            scope
        } else if meta.is_dir() {
            "directory"
        } else if meta.is_file() {
            "file"
        } else {
            continue;
        };
        let (name, user_invocable) = if skill.is_some() {
            let Some((name, show)) = skill_header(&entry.path().join("SKILL.md"), name) else {
                names.truncated = true;
                continue;
            };
            (name, Some(show))
        } else {
            (name, None)
        };
        names.entries.push(Entry {
            name,
            kind,
            user_invocable,
            skill_folder: skill.map(|_| entry.path()),
        });
    }
    Ok(())
}

fn names_for(
    root: &Path,
    home: Option<&Path>,
    directory: &str,
    kind: &str,
) -> Result<Names, String> {
    let mut result = Names::default();
    if kind == "file" {
        let parts: Vec<_> = if directory.is_empty() {
            vec![]
        } else {
            directory.split('/').collect()
        };
        if parts.len() > 32 || directory.len() > 4096 || !parts.iter().all(|s| normal(s)) {
            return Err(INVALID.into());
        }
        let dir = child(root, &parts, false)?.ok_or(INVALID)?;
        append(&mut result, &dir, None)?;
    } else {
        let home = home.ok_or(INVALID)?;
        if !directory.is_empty() {
            return Err(INVALID.into());
        }
        let locations = match kind {
            "claude" => vec![(root, ".claude", "project"), (home, ".claude", "user")],
            "codex" => vec![
                (root, ".agents", "project"),
                (home, ".agents", "user"),
                (home, ".codex", "user"),
            ],
            _ => return Err(INVALID.into()),
        };
        for (base, source, scope) in locations {
            if let Some(dir) = child(base, &[source, "skills"], true)? {
                append(&mut result, &dir, Some(scope))?;
            }
        }
    }
    Ok(result)
}

#[tauri::command]
pub(super) async fn reference_names(
    workspace: String,
    directory: String,
    kind: String,
) -> Result<Names, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = if kind == "file" {
            None
        } else {
            Some(crate::home_dir()?)
        };
        names_for(Path::new(&workspace), home.as_deref(), &directory, &kind)
    })
    .await
    .map_err(|_| INVALID.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_one_level_and_does_not_read_file_contents() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("資料 1");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("画像.bin"), [255, 0, 255]).unwrap();
        fs::write(root.path().join(".hidden"), b"").unwrap();
        let top = names_for(root.path(), None, "", "file").unwrap();
        assert_eq!(top.entries.len(), 1);
        assert_eq!(top.entries[0].kind, "directory");
        let files = names_for(root.path(), None, "資料 1", "file").unwrap();
        assert_eq!(files.entries[0].name, "画像.bin");
        assert_eq!(files.entries[0].kind, "file");
    }

    #[test]
    fn rejects_parent_absolute_hidden_and_malformed_paths() {
        let dir = tempfile::tempdir().unwrap();
        for path in [
            "..", "../a", "/root", r"c:\a", ".git", "foo//bar", "a/.", "foo:bar", "a\nb",
        ] {
            assert!(names_for(dir.path(), None, path, "file").is_err());
        }
        assert!(names_for(dir.path(), Some(dir.path()), "..", "claude").is_err());
        assert!(names_for(dir.path(), Some(dir.path()), "", "other").is_err());
    }

    #[test]
    fn skill_headers_are_bounded_and_only_top_level_names_and_visibility_leave_the_reader() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("SKILL.md");
        let read = || skill_header(&file, "fallback".into());
        fs::write(&file,"\u{feff}---\r\nname: '作業:guide' # ok\r\ndescription: |\r\n  name: ignored\r\nuser-invocable: false\r\n---\nname: wrong").unwrap();
        assert_eq!(read(), Some(("作業:guide".into(), false)));
        fs::write(&file, "---\nname: normal\n---\nuser-invocable: false").unwrap();
        assert_eq!(read(), Some(("normal".into(), true)));
        fs::write(&file, "---\nname: ../wrong\n---\n").unwrap();
        assert!(read().is_none());
        fs::write(
            &file,
            format!("---\ndescription: {}\n---\n", "0".repeat(8200)),
        )
        .unwrap();
        assert!(read().is_none());
    }

    #[test]
    fn skills_are_separate_by_provider_and_scope() {
        let root = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        for (base, path) in [
            (root.path(), ".claude/skills/a"),
            (home.path(), ".codex/skills/b"),
            (root.path(), ".agents/skills/c"),
        ] {
            let folder = base.join(path);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("SKILL.md"), [0xff]).unwrap();
        }
        fs::create_dir_all(root.path().join(".claude/skills/not-a-skill")).unwrap();
        let claude = names_for(root.path(), Some(home.path()), "", "claude").unwrap();
        assert_eq!(claude.entries.len(), 1);
        assert_eq!(claude.entries[0].name, "a");
        let codex = names_for(root.path(), Some(home.path()), "", "codex").unwrap();
        assert_eq!(codex.entries.len(), 2);
        assert_eq!(codex.entries[0].kind, "project");
        assert_eq!(codex.entries[1].kind, "user");
    }

    /// OneDrive が付ける印だけを、試験の中の物に付ける。OneDrive そのものは動かさない。
    #[cfg(windows)]
    fn mark(path: &Path, tag: u32) {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem as win;
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn DeviceIoControl(
                file: *mut std::ffi::c_void,
                code: u32,
                input: *const u8,
                length: u32,
                output: *mut u8,
                room: u32,
                returned: *mut u32,
                overlapped: *mut std::ffi::c_void,
            ) -> i32;
        }
        const SET_REPARSE_POINT: u32 = 0x900A4;
        let file = fs::OpenOptions::new()
            .write(true)
            .custom_flags(win::FILE_FLAG_BACKUP_SEMANTICS | win::FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .unwrap();
        let mut data = tag.to_le_bytes().to_vec();
        data.extend(8u16.to_le_bytes());
        data.extend([0; 10]);
        let mut returned = 0;
        let done = unsafe {
            DeviceIoControl(
                file.as_raw_handle(),
                SET_REPARSE_POINT,
                data.as_ptr(),
                data.len() as u32,
                std::ptr::null_mut(),
                0,
                &mut returned,
                std::ptr::null_mut(),
            )
        };
        assert_ne!(done, 0, "{}", std::io::Error::last_os_error());
    }

    #[cfg(windows)]
    #[test]
    fn onedrive_marks_are_not_links_but_junctions_are() {
        use std::os::windows::fs::MetadataExt;
        let root = tempfile::tempdir().unwrap();
        let meta = |path: &Path| fs::symlink_metadata(path).unwrap();
        for tag in [0x9000_601A, 0x9000_001A, 0x8000_0021] {
            let file = root.path().join(format!("{tag:x}.md"));
            let folder = root.path().join(format!("{tag:x}"));
            fs::write(&file, "").unwrap();
            fs::create_dir(&folder).unwrap();
            mark(&file, tag);
            mark(&folder, tag);
            for path in [&file, &folder] {
                assert_ne!(meta(path).file_attributes() & 0x400, 0, "{tag:x}");
                assert!(!link(&meta(path)), "{tag:x}");
            }
            assert!(meta(&file).is_file() && meta(&folder).is_dir(), "{tag:x}");
        }
        let names = names_for(root.path(), None, "", "file").unwrap();
        assert_eq!(names.entries.len(), 6);
        let junction = root.path().join("別の場所");
        let to = tempfile::tempdir().unwrap();
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&junction)
            .arg(to.path())
            .output()
            .unwrap();
        assert!(made.status.success());
        assert!(link(&meta(&junction)));
        let names = names_for(root.path(), None, "", "file").unwrap();
        assert_eq!(names.entries.len(), 6);
    }

    #[cfg(unix)]
    #[test]
    fn skips_links_and_refuses_to_follow_a_typed_link() {
        let dir = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(dir.path(), dir.path().join("loop")).unwrap();
        assert!(names_for(dir.path(), None, "", "file")
            .unwrap()
            .entries
            .is_empty());
        assert!(names_for(dir.path(), None, "loop", "file").is_err());
    }
}
