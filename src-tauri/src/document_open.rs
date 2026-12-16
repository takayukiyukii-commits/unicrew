//! 本人が開く操作をした資料を、端末で設定されたアプリへ渡す。
//! 自動表示、確認中の操作、コマンドや任意のアプリの起動は扱わない。
//! ウェブページは http・https・mailto だけを、いつものブラウザへ渡す。
use crate::{composer_reference::link, user_path};
use std::path::{Component, Path, PathBuf};

const ERROR: &str = "DOCUMENT_OPEN";

fn allowed(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "txt"
            | "md"
            | "markdown"
            | "csv"
            | "tsv"
            | "pdf"
            | "docx"
            | "xlsx"
            | "pptx"
            | "epub"
            | "png"
            | "jpg"
            | "jpeg"
            | "bmp"
            | "webp"
            | "gif"
            | "ico"
            | "avif"
            | "zip"
            | "mp3"
            | "mp4"
            | "wav"
            | "m4a"
            | "aac"
            | "flac"
            | "ogg"
            | "mov"
            | "webm"
            | "mkv"
            | "avi"
    )
}

fn selected_file(owner: &str, file: &str) -> Result<PathBuf, &'static str> {
    checked_file(owner, file, allowed)
}

pub(super) fn checked_file(
    owner: &str,
    file: &str,
    accepts: fn(&Path) -> bool,
) -> Result<PathBuf, &'static str> {
    if !matches!(owner, "main" | "preview")
        || file.trim() != file
        || file.chars().any(char::is_control)
        || file.starts_with("//")
        || file.starts_with(r"\\")
    {
        return Err(ERROR);
    }
    // 実際の名前の「%20」を空白へ変換しない。
    let path = user_path(file, false);
    if !path.is_absolute() || !accepts(&path) {
        return Err(ERROR);
    }
    #[cfg(windows)]
    if !matches!(
        path.components().next(),
        Some(Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_))
    ) {
        return Err(ERROR);
    }
    let mut checked = PathBuf::new();
    for component in path.components() {
        checked.push(component);
        match component {
            Component::RootDir | Component::Prefix(_) => continue,
            Component::Normal(name) if !name.to_string_lossy().contains(':') => {}
            _ => return Err(ERROR),
        }
        let meta = std::fs::symlink_metadata(&checked).map_err(|_| ERROR)?;
        if link(&meta) {
            return Err(ERROR);
        }
    }
    let meta = std::fs::metadata(&checked).map_err(|_| ERROR)?;
    if !meta.is_file() {
        return Err(ERROR);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 != 0 {
            return Err(ERROR);
        }
    }
    Ok(checked)
}

/// 既定のアプリで開く。Mac・Linux では、UNICREW を閉じると消える通信の中継を引き継がせない。
/// Windows は起動するアプリの環境を変えられない OS の口に直接渡すので、そのまま。
fn open_outside(target: &std::ffi::OsStr) -> std::io::Result<()> {
    #[cfg(windows)]
    return open::that_detached(target);
    #[cfg(not(windows))]
    {
        // 使える起動役が見つかるまで順に試す（open::that_detached と同じ順番）。
        let mut last = std::io::Error::from(std::io::ErrorKind::NotFound);
        for cmd in open::commands(target) {
            match crate::egress::spawn_outside(cmd) {
                Ok(()) => return Ok(()),
                Err(error) => last = error,
            }
        }
        Err(last)
    }
}

/// ウェブページをいつものブラウザで開く。plugin-shell の open は起動するアプリの環境を選べないので、ここで開く。
#[tauri::command]
pub(crate) async fn open_web_page(url: String) -> Result<(), String> {
    let url = web_address(&url).ok_or(ERROR)?;
    tauri::async_runtime::spawn_blocking(move || open_outside(url.as_ref()))
        .await
        .map_err(|_| ERROR.to_owned())?
        .map_err(|_| ERROR.to_owned())
}

/// 開いてよいのは http・https・mailto だけ。ファイルやほかのアプリの口は開かない。
fn web_address(text: &str) -> Option<String> {
    let url = tauri::Url::parse(text).ok()?;
    let fine = match url.scheme() {
        "http" | "https" => url.has_host(),
        "mailto" => !url.path().is_empty(),
        _ => false,
    };
    fine.then(|| url.into())
}

#[tauri::command]
pub(crate) async fn open_saved_document(
    window: tauri::WebviewWindow,
    file: String,
) -> Result<(), String> {
    let owner = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let path = selected_file(&owner, &file)?;
        open_outside(path.as_os_str()).map_err(|_| ERROR)
    })
    .await
    .map_err(|_| ERROR.to_owned())?
    .map_err(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_addresses_reach_the_browser() {
        for ok in ["https://example.com/a?b=1&c=2", "http://127.0.0.1:3000/", "mailto:help@example.com"] {
            assert_eq!(web_address(ok).as_deref(), Some(ok));
        }
        for bad in ["", "example.com", "file:///C:/Windows/notepad.exe", "javascript:alert(1)", "ms-settings:", "C:/a.exe", "--help"] {
            assert_eq!(web_address(bad), None, "{bad}");
        }
    }

    #[test]
    fn only_explicit_local_files_with_document_types() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("朝 & 昼%20A.PDF");
        let path = file.to_str().unwrap();
        std::fs::write(&file, b"sample").unwrap();
        for owner in ["main", "preview"] {
            assert_eq!(selected_file(owner, path).unwrap(), file);
        }
        assert!(selected_file("editor", path).is_err());
        for suffix in [
            "js", "exe", "bat", "desktop", "lnk", "url", "html", "svg", "txt.ps1",
        ] {
            let script = dir.path().join(format!("example.{suffix}"));
            std::fs::write(&script, b"sample").unwrap();
            assert!(selected_file("main", script.to_str().unwrap()).is_err());
        }
        let folder = dir.path().join("not-a-file.txt");
        std::fs::create_dir(&folder).unwrap();
        assert!(selected_file("main", folder.to_str().unwrap()).is_err());
        for value in [
            "sample.pdf",
            "//share/report.pdf",
            "https://example.com/report.pdf",
        ] {
            assert!(selected_file("main", value).is_err());
        }
        assert!(selected_file("main", &path.replace("%20", " ")).is_err());
        assert!(selected_file("main", &format!("{path}\n")).is_err());
    }
}
