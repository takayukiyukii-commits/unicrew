//! 会話の横で読む比較と資料。手元の内容だけを読み、Git の記録や一時ファイルを作らない。
use super::{
    branch_history::position, composer_reference::link, git_path, safe_rel_path,
    worktree_handoff::limited, FileDiff,
};
use std::path::{Path, PathBuf};
use tokio::io::AsyncReadExt;

const SIZE: usize = 512 * 1024;
const INVALID: &str = "REVIEW_FILE";
const LARGE: &str = "REVIEW_SIZE";
const STALE: &str = "BRANCH_CHANGED";
const GONE: &str = "REVIEW_GONE";
const WRITE: &str = "REVIEW_WRITE";

pub(super) fn relative(name: &str) -> bool {
    safe_rel_path(name)
        && !name.contains('\\')
        && !name.chars().any(char::is_control)
        && name.split('/').all(|part| {
            !part.is_empty() && part != "." && part != ".." && !part.eq_ignore_ascii_case(".git")
        })
}

fn text(bytes: Vec<u8>) -> Result<String, String> {
    if bytes.len() > SIZE {
        return Err(LARGE.into());
    }
    if bytes.contains(&0) {
        return Err("REVIEW_BINARY".into());
    }
    String::from_utf8(bytes).map_err(|_| "REVIEW_BINARY".into())
}

// 削除と読み取り失敗を区別する。途中にリンクや Windows のジャンクションがあれば開かない。
async fn working(ws: &Path, file: &str) -> Result<Option<String>, String> {
    working_bytes(ws, file, SIZE).await?.map(text).transpose()
}

pub(super) async fn working_bytes(ws: &Path, file: &str, limit: usize) -> Result<Option<Vec<u8>>, String> {
    match working_path(ws, file, limit).await? {
        Some(path) => bounded_bytes(&path, limit).await.map(Some),
        None => Ok(None),
    }
}

// 読むときも書くときも、同じ決まりで場所を確かめる。
async fn working_path(ws: &Path, file: &str, limit: usize) -> Result<Option<PathBuf>, String> {
    if !relative(file) {
        return Err(INVALID.into());
    }
    let base = tokio::fs::canonicalize(ws).await.map_err(|_| INVALID)?;
    let mut path = base.clone();
    let mut parts = file.split('/').peekable();
    while let Some(name) = parts.next() {
        path.push(name);
        let meta = match tokio::fs::symlink_metadata(&path).await {
            Ok(meta) => meta,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(INVALID.into()),
        };
        if link(&meta) || (parts.peek().is_some() && !meta.is_dir()) {
            return Err(INVALID.into());
        }
        if parts.peek().is_none() {
            if !meta.is_file() {
                return Err(INVALID.into());
            }
            if meta.len() > limit as u64 {
                return Err(LARGE.into());
            }
        }
    }
    if tokio::fs::canonicalize(&path).await.map_err(|_| INVALID)? != path {
        return Err(INVALID.into());
    }
    Ok(Some(path))
}

async fn bounded_bytes(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let meta = tokio::fs::metadata(path).await.map_err(|_| INVALID)?;
    if !meta.is_file() {
        return Err(INVALID.into());
    }
    if meta.len() > limit as u64 {
        return Err(LARGE.into());
    }
    let input = tokio::fs::File::open(path).await.map_err(|_| INVALID)?;
    let mut bytes = Vec::new();
    input
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| INVALID)?;
    if bytes.len() > limit {
        return Err(LARGE.into());
    }
    Ok(bytes)
}

// 一覧にある名前が一つの通常ファイルに一致した場合だけ、オブジェクト番号で本文を読む。
pub(super) async fn saved(top: &Path, name: &str, head: Option<&str>) -> Result<Option<String>, String> {
    let info = if let Some(oid) = head {
        limited(
            top,
            &["--literal-pathspecs", "ls-tree", "-z", oid, "--", name],
        )
        .await?
    } else {
        limited(
            top,
            &[
                "--literal-pathspecs",
                "ls-files",
                "--stage",
                "-z",
                "--",
                name,
            ],
        )
        .await?
    };
    if info.is_empty() {
        return Ok(None);
    }
    let (meta, path) = std::str::from_utf8(&info)
        .map_err(|_| INVALID)?
        .strip_suffix('\0')
        .and_then(|s| s.split_once('\t'))
        .ok_or(INVALID)?;
    let fields: Vec<_> = meta.split(' ').collect();
    if path != name || fields.len() != 3 || !matches!(fields[0], "100644" | "100755") {
        return Err(INVALID.into());
    }
    let oid = match head {
        Some(_) if fields[1] == "blob" => fields[2],
        None if fields[2] == "0" => fields[1],
        _ => return Err(INVALID.into()),
    };
    let bytes = limited(top, &["cat-file", "blob", oid])
        .await
        .map_err(|e| {
            if e == "HANDOFF_SIZE" {
                LARGE.to_string()
            } else {
                e
            }
        })?;
    text(bytes).map(Some)
}

fn delivery_path(ws: &Path, file: &str) -> Result<String, String> {
    let path = Path::new(file);
    let rel = if path.is_absolute() {
        path.strip_prefix(ws).map_err(|_| INVALID)?
    } else {
        path
    };
    let name = rel.to_str().ok_or(INVALID)?;
    Ok(if cfg!(windows) {
        name.replace('\\', "/")
    } else {
        name.to_owned()
    })
}

// Windows では、同じ作業場所と確かめられた場合だけ、納品時の表記を実際の名前に合わせる。
// リンクをたどった先を納品物として扱わないように、元の相対名から一つずつ確認する。
#[cfg(windows)]
async fn delivered(ws: &Path, file: &str) -> Result<String, String> {
    // WSL が記録したドライブ表記だけを直し、通常の作業場所の照合に通す。
    // 「%20」などは実際の名前の場合があるので変換しない。
    let converted;
    let file = if let Some(rest) = file.strip_prefix("/mnt/") {
        let (drive, path) = rest.split_once('/').ok_or(INVALID)?;
        if drive.len() != 1 || !drive.as_bytes()[0].is_ascii_alphabetic() {
            return Err(INVALID.into());
        }
        converted = format!("{}:/{}", drive.to_ascii_uppercase(), path);
        converted.as_str()
    } else {
        file
    };
    let name = match delivery_path(ws, file) {
        Ok(name) => name,
        Err(_) => {
            let path = Path::new(file);
            let parent = path
                .ancestors()
                .find(|p| p.components().count() == ws.components().count())
                .filter(|p| {
                    p.to_string_lossy()
                        .replace('\\', "/")
                        .eq_ignore_ascii_case(&ws.to_string_lossy().replace('\\', "/"))
                })
                .ok_or(INVALID)?;
            let base = tokio::fs::canonicalize(ws).await.map_err(|_| INVALID)?;
            if tokio::fs::canonicalize(parent).await.map_err(|_| INVALID)? != base {
                return Err(INVALID.into());
            }
            delivery_path(parent, file)?
        }
    };
    if !relative(&name) {
        return Err(INVALID.into());
    }
    let base = tokio::fs::canonicalize(ws).await.map_err(|_| INVALID)?;
    let mut path = base.clone();
    for part in name.split('/') {
        path.push(part);
        match tokio::fs::symlink_metadata(&path).await {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(name),
            Ok(meta) if !link(&meta) => {}
            _ => return Err(INVALID.into()),
        }
    }
    let actual = tokio::fs::canonicalize(&path).await.map_err(|_| INVALID)?;
    let normalized = delivery_path(&base, actual.to_str().ok_or(INVALID)?)?;
    if !name.eq_ignore_ascii_case(&normalized) {
        return Err(INVALID.into());
    }
    Ok(normalized)
}

#[cfg(not(windows))]
async fn delivered(ws: &Path, file: &str) -> Result<String, String> {
    delivery_path(ws, file)
}

const MIB: usize = 1024 * 1024;

// T3 Code 64fe9a63 apps/web/src/components/files/largeText.worker.ts の行上限と
// 切れ目の処理を、先頭から必要な分だけ読む方法に合わせた。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
#[derive(serde::Serialize, Debug)]
pub(super) struct TextPreview {
    text: String,
    clipped: bool,
}

async fn preview_path(file: &str) -> Result<PathBuf, String> {
    // 別窓は選んだ原名を優先する。旧記録の変換は原名が見つからない場合だけ。
    let literal = super::user_path(file, false);
    let path = match tokio::fs::symlink_metadata(&literal).await {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && file.contains('%') => {
            super::expand_user_path(file)
        }
        Ok(_) => literal,
        Err(_) => return Err(INVALID.into()),
    };
    let meta = tokio::fs::symlink_metadata(&path)
        .await
        .map_err(|_| INVALID)?;
    if !path.is_absolute() || link(&meta) || !meta.is_file() {
        return Err(INVALID.into());
    }
    Ok(path)
}

async fn preview_text(owner: &str, file: &str) -> Result<TextPreview, String> {
    if owner != "preview" {
        return Err(INVALID.into());
    }
    let path = preview_path(file).await?;
    let ext = path
        .extension()
        .and_then(|x| x.to_str())
        .ok_or(INVALID)?
        .to_ascii_lowercase();
    let (limit, whole) = match ext.as_str() {
        "html" | "htm" | "xhtml" => (8 * MIB, true),
        "ipynb" => (SIZE, true),
        "csv" | "tsv" => (MIB, false),
        "md" | "markdown" | "mdx" | "mermaid" | "mmd" | "txt" | "text" | "json" | "yaml"
        | "yml" | "log" | "rst" | "adoc" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs"
        | "jsonc" | "toml" | "py" | "rs" | "go" | "rb" | "java" | "kt" | "swift" | "c"
        | "h" | "cpp" | "hpp" | "cs" | "php" | "sh" | "bash" | "zsh" | "ps1" | "sql"
        | "env" | "ini" | "conf" | "config" | "css" | "scss" | "sass" | "less" | "vue"
        | "svelte" | "astro" | "xml" | "map" => (2 * MIB, false),
        _ => return Err(INVALID.into()),
    };
    let input = tokio::fs::File::open(path).await.map_err(|_| INVALID)?;
    let mut bytes = Vec::new();
    input
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| INVALID)?;
    let clipped = bytes.len() > limit;
    // HTMLとノートブックは途中のまま表示しない。表の最後の未完の行は画面で除く。
    if whole && clipped {
        return Err(LARGE.into());
    }
    if bytes
        .split(|b| matches!(b, b'\n' | b'\r'))
        .any(|line| line.len() > MIB)
    {
        return Err("REVIEW_LINE".into());
    }
    bytes.truncate(limit);
    if bytes.contains(&0) {
        return Err("REVIEW_BINARY".into());
    }
    if let Err(error) = std::str::from_utf8(&bytes) {
        if !clipped || error.error_len().is_some() {
            return Err("REVIEW_BINARY".into());
        }
        bytes.truncate(error.valid_up_to());
    }
    let text = String::from_utf8(bytes).map_err(|_| INVALID)?;
    Ok(TextPreview { text, clipped })
}

#[tauri::command]
pub(super) async fn read_preview_text(
    window: tauri::WebviewWindow,
    file: String,
) -> Result<TextPreview, String> {
    preview_text(window.label(), &file).await
}

fn preview_limit(file: &str) -> Result<usize, String> {
    let ext = Path::new(file)
        .extension()
        .and_then(|x| x.to_str())
        .ok_or(INVALID)?;
    match ext.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" | "png" | "webp" | "bmp" | "gif" | "ico" | "avif" => Ok(16 * MIB),
        "svg" => Ok(MIB),
        "pdf" => Ok(32 * MIB),
        "zip" | "db" | "sqlite" | "sqlite3" | "docx" | "xlsx" | "pptx" | "epub" => Ok(50 * MIB),
        "ttf" | "otf" | "woff" | "woff2" => Ok(10 * MIB),
        _ => Err(INVALID.into()),
    }
}

async fn preview_bytes(
    owner: &str,
    workspace: Option<&str>,
    file: &str,
) -> Result<Vec<u8>, String> {
    let limit = preview_limit(file)?;
    match (owner, workspace) {
        ("main", Some(ws)) if Path::new(ws).is_absolute() => {
            let ws = Path::new(ws);
            let name = delivered(ws, file).await?;
            working_bytes(ws, &name, limit)
                .await?
                .ok_or_else(|| INVALID.into())
        }
        ("preview", None) => bounded_bytes(&preview_path(file).await?, limit).await,
        _ => Err(INVALID.into()),
    }
}

// 写せる量は、いま開ける資料の上限の最大に合わせる。
pub(super) const COPY: usize = 50 * MIB;

/// 画面で見ているファイルを、開いたときと同じ場所の決まりで読む。名前と中身を返す。
pub(super) async fn copy_source(
    owner: &str,
    workspace: Option<&str>,
    file: &str,
) -> Result<(String, Vec<u8>), String> {
    let (path, bytes) = match (owner, workspace) {
        ("main", Some(ws)) if Path::new(ws).is_absolute() => {
            let ws = Path::new(ws);
            let name = delivered(ws, file).await?;
            let bytes = working_bytes(ws, &name, COPY).await?.ok_or(INVALID)?;
            (PathBuf::from(name), bytes)
        }
        ("preview", None) => {
            let path = preview_path(file).await?;
            let bytes = bounded_bytes(&path, COPY).await?;
            (path, bytes)
        }
        _ => return Err(INVALID.into()),
    };
    let name = path.file_name().and_then(|s| s.to_str()).ok_or(INVALID)?;
    Ok((name.to_owned(), bytes))
}

#[tauri::command]
pub(super) async fn read_document_preview(
    window: tauri::WebviewWindow,
    workspace: Option<String>,
    file: String,
) -> Result<tauri::ipc::Response, String> {
    preview_bytes(window.label(), workspace.as_deref(), &file)
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub(super) async fn review_content(
    workspace: String,
    file: String,
    comparison: String,
    branch: Option<String>,
    head: Option<String>,
) -> Result<FileDiff, String> {
    let ws = PathBuf::from(workspace);
    if !ws.is_absolute() || !ws.is_dir() {
        return Err(INVALID.into());
    }
    let (old, new) = if comparison == "document" {
        let name = delivered(&ws, &file).await?;
        (None, working(&ws, &name).await?)
    } else {
        let start = position(&ws).await?;
        if branch.as_ref() != Some(&start.branch) || head != start.head {
            return Err(STALE.into());
        }
        let top = PathBuf::from(git_path(&ws, "--show-toplevel").await?);
        let prefix = git_path(&ws, "--show-prefix").await?;
        let name = file
            .strip_prefix(&prefix)
            .filter(|s| relative(s))
            .ok_or(INVALID)?;
        let old = match comparison.as_str() {
            "unstaged" => saved(&top, &file, None).await?,
            "staged" | "head" => match head.as_deref() {
                Some(id) => saved(&top, &file, Some(id)).await?,
                None => None,
            },
            _ => return Err(INVALID.into()),
        };
        let new = if comparison == "staged" {
            saved(&top, &file, None).await?
        } else {
            working(&ws, name).await?
        };
        if start != position(&ws).await? {
            return Err(STALE.into());
        }
        (old, new)
    };
    if old.is_none() && new.is_none() {
        return Err(INVALID.into());
    }
    Ok(FileDiff {
        original: old.unwrap_or_default(),
        modified: new.unwrap_or_default(),
        binary: false,
        too_large: false,
    })
}

/// 画面で読んだ中身のままなら書き換える。None＝書いた。Some(いまの中身)＝変わっていたので書いていない。
/// 別ファイルに書いて置き換えると、権限やハードリンクが変わるため、同じファイルに書く。
fn replace_text(
    path: &Path,
    before: &str,
    after: &str,
    limit: Option<u64>,
) -> Result<Option<String>, String> {
    use std::io::{ErrorKind, Read, Seek, SeekFrom, Write};
    let mut options = std::fs::OpenOptions::new();
    options.read(true).write(true);
    // 比べてから書き終わるまで、ほかのアプリの書き込みを入れない（FILE_SHARE_READ）。
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1);
    }
    let mut file = options.open(path).map_err(|err| {
        if cfg!(windows) && matches!(err.raw_os_error(), Some(32 | 33)) {
            return "REVIEW_BUSY";
        }
        match err.kind() {
            ErrorKind::NotFound => GONE,
            ErrorKind::PermissionDenied => "REVIEW_READONLY",
            _ => WRITE,
        }
    })?;
    if limit.is_some_and(|max| file.metadata().map_or(true, |meta| meta.len() > max)) {
        return Err(LARGE.into());
    }
    let mut current = Vec::new();
    file.read_to_end(&mut current).map_err(|_| WRITE)?;
    if current != before.as_bytes() {
        return String::from_utf8(current)
            .map(Some)
            .map_err(|_| "REVIEW_BINARY".into());
    }
    let mut put = |bytes: &[u8]| -> std::io::Result<()> {
        file.seek(SeekFrom::Start(0))?;
        file.write_all(bytes)?;
        file.set_len(bytes.len() as u64)?;
        file.sync_all()
    };
    if put(after.as_bytes()).is_ok() {
        return Ok(None);
    }
    // 空き容量などで途中までになったら、元の中身に戻す。
    Err(if put(&current).is_ok() {
        WRITE
    } else {
        "REVIEW_PARTIAL"
    }
    .into())
}

async fn save_text(
    owner: &str,
    workspace: &str,
    file: &str,
    before: String,
    after: String,
) -> Result<Option<String>, String> {
    let ws = Path::new(workspace);
    if owner != "main" || !ws.is_absolute() {
        return Err(INVALID.into());
    }
    let after = text(after.into_bytes())?;
    // 作業場所ごと無くなったときも、ファイルが無いときと同じ案内にする。
    if !ws.is_dir() {
        return Err(GONE.into());
    }
    let name = delivered(ws, file).await?;
    let path = working_path(ws, &name, SIZE).await?.ok_or(GONE)?;
    tokio::task::spawn_blocking(move || replace_text(&path, &before, &after, Some(SIZE as u64)))
        .await
        .map_err(|_| WRITE)?
}

/// 右の欄で直した文を、開いたときの中身のままのときだけ保存する。
#[tauri::command]
pub(super) async fn save_review_text(
    window: tauri::WebviewWindow,
    workspace: String,
    file: String,
    before: String,
    after: String,
) -> Result<Option<String>, String> {
    save_text(window.label(), &workspace, &file, before, after).await
}

/// エディタの窓の保存。場所は read_text_file と同じ読み方で決める。
#[tauri::command]
pub(super) async fn save_editor_text(
    window: tauri::WebviewWindow,
    path: String,
    before: String,
    after: String,
) -> Result<Option<String>, String> {
    if window.label() != "editor" {
        return Err(INVALID.into());
    }
    let path = super::expand_user_path(&path);
    tokio::task::spawn_blocking(move || replace_text(&path, &before, &after, None))
        .await
        .map_err(|_| WRITE)?
}

fn line_count(raw: &[u8]) -> Result<usize, String> {
    let mut count = 0usize;
    for item in raw.split(|&c| c == 0).filter(|s| !s.is_empty()) {
        let mut fields = item.splitn(3, |&c| c == b'\t');
        for _ in 0..2 {
            let value = fields.next().ok_or(INVALID)?;
            if value == b"-" {
                continue;
            }
            let n = std::str::from_utf8(value)
                .ok()
                .and_then(|s| s.parse().ok())
                .ok_or(INVALID)?;
            count = count.saturating_add(n);
        }
        fields.next().ok_or(INVALID)?;
    }
    Ok(count)
}

// ステージ前後は別々の比較。未追跡のファイルは名前だけ Git から受け取り、保存せずに数える。
async fn many_lines(ws: &Path, files: &[&str]) -> Result<bool, String> {
    let mut count = 0usize;
    for cached in [true, false] {
        let mut args = vec![
            "--literal-pathspecs",
            "diff",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--numstat",
            "-z",
        ];
        if cached {
            args.push("--cached");
        }
        args.push("--");
        args.extend_from_slice(files);
        count = count.saturating_add(line_count(&limited(ws, &args).await?)?);
        if count >= 50 {
            return Ok(true);
        }
    }
    let mut args = vec![
        "--literal-pathspecs",
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
    ];
    args.extend_from_slice(files);
    let unknown = limited(ws, &args).await?;
    let mut unreadable = None;
    for entry in unknown.split(|&c| c == 0).filter(|s| !s.is_empty()).take(2) {
        let name = std::str::from_utf8(entry).map_err(|_| INVALID)?;
        match working(ws, name).await {
            Ok(Some(body)) => count = count.saturating_add(body.lines().count()),
            Ok(None) => return Err(STALE.into()),
            Err(e) if e == "REVIEW_BINARY" => continue,
            Err(e) => unreadable = Some(e),
        }
        if count >= 50 {
            return Ok(true);
        }
    }
    match unreadable {
        Some(e) => Err(e),
        None => Ok(false),
    }
}

#[tauri::command]
pub(super) async fn large_change(
    workspace: String,
    branch: Option<String>,
    files: Vec<String>,
) -> Result<Option<super::StatusList>, String> {
    let ws = Path::new(&workspace);
    if !ws.is_absolute() {
        return Err(INVALID.into());
    }
    let start = position(ws).await.map_err(super::classify_git_error)?;
    if branch.as_ref().is_some_and(|name| name != &start.branch) {
        return Err(STALE.into());
    }
    let raw = limited(
        ws,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--",
            ".",
        ],
    )
    .await?;
    let mut status = super::status_paths(&raw)?;
    // 今回の作業で渡された名前だけを照合する。前から別のファイルにあった変更は含めない。
    let prefix = git_path(ws, "--show-prefix").await?;
    let mut targets = std::collections::HashSet::new();
    for file in &files {
        if let Ok(name) = delivered(ws, file).await {
            if relative(&name) {
                targets.insert(name);
            }
        }
    }
    let visible: Vec<_> = status
        .paths
        .iter()
        .filter_map(|p| p.file.strip_prefix(&prefix))
        .filter(|rel| targets.contains(*rel))
        .take(3)
        .collect();
    let large = visible.len() >= 3 || (!visible.is_empty() && many_lines(ws, &visible).await?);
    if large {
        // 判定に使った一覧をそのまま渡し、判定後の別ブランチの状態を開かない。
        super::change_counts::populate(ws, &mut status).await;
        status.history = Some(super::branch_history::finish(ws, start).await?);
        return Ok(Some(status));
    }
    // 変更一覧に載らない納品がある場合は「小さい」と決めつけず、確認できなかったことを伝える。
    if status.truncated && visible.len() < targets.len() {
        return Err("REVIEW_TRUNCATED".into());
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git_out;
    use std::fs;

    #[tokio::test]
    async fn binary_documents_stay_in_the_selected_folder() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path().to_str().unwrap();
        let file = dir.path().join("原画.png");
        let name = file.to_str().unwrap();
        fs::write(&file, b"original\0").unwrap();
        assert_eq!(
            preview_bytes("main", Some(ws), name).await.unwrap(),
            b"original\0"
        );
        assert_eq!(
            preview_bytes("main", Some(ws), "原画.png").await.unwrap(),
            b"original\0"
        );
        assert_eq!(
            preview_bytes("preview", None, name).await.unwrap(),
            b"original\0"
        );
        assert!(preview_bytes("main", None, name).await.is_err());
        assert!(preview_bytes("editor", None, name).await.is_err());
        assert!(preview_bytes("preview", Some(ws), name).await.is_err());
        assert!(preview_bytes("main", Some(ws), "../other.png")
            .await
            .is_err());
        assert!(preview_bytes("main", Some(ws), ".git/map.png")
            .await
            .is_err());
        assert_eq!(preview_limit("archive.PNG").unwrap(), 16 * MIB);
        assert_eq!(preview_limit("計画.PDF").unwrap(), 32 * MIB);
        for name in ["資料.ZIP", "冬.DB", "春.sqlite", "夏.SQLite3"] {
            assert_eq!(preview_limit(name).unwrap(), 50 * MIB);
        }
        for name in ["春.DOCX", "夏.xlsx", "秋.Pptx", "冬.EPUB"] {
            assert_eq!(preview_limit(name).unwrap(), 50 * MIB);
        }
        assert!(preview_limit("秋.xlsm").is_err());
        assert!(preview_limit("夏.sqlite3-wal").is_err());
        for name in ["x.ttf", "x.OTF", "x.woff", "x.woff2"] {
            assert_eq!(preview_limit(name).unwrap(), 10 * MIB);
        }
        assert!(preview_limit("file.pdf.bin").is_err());
        assert!(preview_limit("file.bin").is_err());
        assert_eq!(bounded_bytes(&file, 8).await.unwrap_err(), LARGE);
        assert_eq!(bounded_bytes(&file, 9).await.unwrap().len(), 9);
        fs::File::create(&file)
            .unwrap()
            .set_len((16 * MIB + 1) as u64)
            .unwrap();
        assert_eq!(
            preview_bytes("preview", None, name).await.unwrap_err(),
            LARGE
        );
        assert_eq!(
            preview_bytes("main", Some(ws), name).await.unwrap_err(),
            LARGE
        );
    }

    #[test]
    fn replaces_only_the_text_that_was_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("手順.ps1");
        let before = "\u{feff}一行目\r\n二行目\r\n長い三行目";
        let after = "\u{feff}一行目\r\n変更\n";
        fs::write(&path, before).unwrap();
        assert_eq!(replace_text(&path, before, after, None).unwrap(), None);
        assert_eq!(fs::read(&path).unwrap(), after.as_bytes());
        // 読んだ後に変わっていたら、今の中身を返すだけで書かない。
        assert_eq!(
            replace_text(&path, before, "自分の編集", None).unwrap().as_deref(),
            Some(after)
        );
        assert_eq!(fs::read(&path).unwrap(), after.as_bytes());
        assert_eq!(
            replace_text(&path, after, "", Some(3)).unwrap_err(),
            LARGE
        );
        fs::write(&path, [0x82, 0xa0]).unwrap();
        assert_eq!(
            replace_text(&path, after, "", None).unwrap_err(),
            "REVIEW_BINARY"
        );
        assert_eq!(fs::read(&path).unwrap(), [0x82, 0xa0]);
        fs::remove_file(&path).unwrap();
        assert_eq!(replace_text(&path, after, "x", None).unwrap_err(), GONE);
        assert!(!path.exists());
    }

    #[test]
    #[allow(clippy::permissions_set_readonly_false)]
    fn a_read_only_or_busy_file_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.txt");
        fs::write(&path, "前").unwrap();
        #[cfg(windows)]
        {
            let other = fs::OpenOptions::new().write(true).open(&path).unwrap();
            assert_eq!(
                replace_text(&path, "前", "後", None).unwrap_err(),
                "REVIEW_BUSY"
            );
            drop(other);
            assert_eq!(fs::read_to_string(&path).unwrap(), "前");
        }
        let mut mode = fs::metadata(&path).unwrap().permissions();
        mode.set_readonly(true);
        fs::set_permissions(&path, mode.clone()).unwrap();
        assert_eq!(
            replace_text(&path, "前", "後", None).unwrap_err(),
            "REVIEW_READONLY"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "前");
        mode.set_readonly(false);
        fs::set_permissions(&path, mode).unwrap();
    }

    #[tokio::test]
    async fn side_edits_stay_in_the_selected_folder() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("work");
        fs::create_dir_all(root.join(".git")).unwrap();
        for file in ["外.txt", "work/中.txt", "work/.git/config"] {
            fs::write(dir.path().join(file), "前").unwrap();
        }
        let ws = root.to_str().unwrap().to_owned();
        let save = |owner: &'static str, file: &str, after: &str| {
            let (ws, file, after) = (ws.clone(), file.to_owned(), after.to_owned());
            async move { save_text(owner, &ws, &file, "前".into(), after).await }
        };
        let full = root.join("中.txt").to_string_lossy().into_owned();
        assert!(save("preview", &full, "後").await.is_err());
        assert!(save("editor", &full, "後").await.is_err());
        assert!(save_text("main", "work", "中.txt", "前".into(), "後".into())
            .await
            .is_err());
        for file in ["../外.txt", "work/../../外.txt", ".git/config"] {
            assert!(save("main", file, "後").await.is_err(), "{file}");
        }
        let outside = dir.path().join("外.txt");
        assert!(save("main", outside.to_str().unwrap(), "後").await.is_err());
        assert_eq!(save("main", "無い.txt", "後").await.unwrap_err(), GONE);
        assert!(!root.join("無い.txt").exists());
        assert_eq!(
            save("main", "中.txt", "a\0").await.unwrap_err(),
            "REVIEW_BINARY"
        );
        assert_eq!(
            save("main", "中.txt", &"x".repeat(SIZE + 1)).await.unwrap_err(),
            LARGE
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, root.join("link.txt")).unwrap();
            assert!(save("main", "link.txt", "後").await.is_err());
        }
        assert_eq!(fs::read_to_string(&outside).unwrap(), "前");
        assert_eq!(
            fs::read_to_string(root.join(".git/config")).unwrap(),
            "前"
        );
        assert_eq!(fs::read_to_string(&full).unwrap(), "前");
        assert_eq!(save("main", &full, "後").await.unwrap(), None);
        assert_eq!(fs::read_to_string(&full).unwrap(), "後");
        fs::remove_dir_all(&root).unwrap();
        for file in ["中.txt", full.as_str()] {
            assert_eq!(save("main", file, "後").await.unwrap_err(), GONE, "{file}");
        }
        assert!(!root.exists());
    }

    #[tokio::test]
    async fn text_preview_caps_bytes_without_splitting_a_character_or_opening_partial_html() {
        let dir = tempfile::tempdir().unwrap();
        let path = |s: &str| dir.path().join(s).to_str().unwrap().to_owned();
        let csv = path("成績%20.csv");
        fs::write(path("成績 .csv"), b"old").unwrap();
        assert_eq!(preview_text("preview", &csv).await.unwrap().text, "old");
        fs::write(&csv, b"first\nsecond").unwrap();
        assert_eq!(
            preview_text("preview", &csv).await.unwrap().text,
            "first\nsecond"
        );
        assert!(preview_text("main", &csv).await.is_err());
        let body = format!("A\n{}雪", "x".repeat(MIB - 3));
        fs::write(&csv, body).unwrap();
        let first = preview_text("preview", &csv).await.unwrap();
        assert!(first.clipped);
        assert_eq!(first.text.len(), MIB - 1);

        let html = path("見本.xhtml");
        fs::File::create(&html)
            .unwrap()
            .set_len((8 * MIB + 1) as u64)
            .unwrap();
        assert_eq!(preview_text("preview", &html).await.unwrap_err(), LARGE);
        let notebook = path("note.IPYNB");
        fs::File::create(&notebook)
            .unwrap()
            .set_len((SIZE + 1) as u64)
            .unwrap();
        assert_eq!(preview_text("preview", &notebook).await.unwrap_err(), LARGE);
        let bin = path("data.bin");
        fs::write(&bin, "ok").unwrap();
        assert!(preview_text("preview", &bin).await.is_err());
        let script = dir.path().join("春.ts");
        fs::write(&script, "const greeting = 'こんにちは';").unwrap();
        assert_eq!(
            preview_text("preview", script.to_str().unwrap()).await.unwrap().text,
            "const greeting = 'こんにちは';"
        );
    }

    #[tokio::test]
    async fn text_preview_preserves_line_boundaries_and_rejects_binary_content() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notes.md");
        let name = path.to_str().unwrap();
        fs::write(&path, "x".repeat(MIB)).unwrap();
        assert_eq!(preview_text("preview", name).await.unwrap().text.len(), MIB);
        fs::write(&path, "x".repeat(MIB + 1)).unwrap();
        assert_eq!(
            preview_text("preview", name).await.unwrap_err(),
            "REVIEW_LINE"
        );
        fs::write(&path, "日\n".repeat(MIB)).unwrap();
        let first = preview_text("preview", name).await.unwrap();
        assert!(first.clipped);
        assert_eq!(first.text.len(), 2 * MIB);
        for bytes in [b"\0".as_slice(), &[0xff, 0xfe], &[0xe2, 0x82]] {
            fs::write(&path, bytes).unwrap();
            assert_eq!(
                preview_text("preview", name).await.unwrap_err(),
                "REVIEW_BINARY"
            );
        }
    }

    #[tokio::test]
    async fn preview_prefers_literal_names() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("計画%20.png");
        let name = path.to_str().unwrap();
        fs::write(dir.path().join("計画 .png"), b"old").unwrap();
        assert_eq!(preview_bytes("preview", None, name).await.unwrap(), b"old");
        fs::write(&path, b"actual").unwrap();
        assert_eq!(
            preview_bytes("preview", None, name).await.unwrap(),
            b"actual"
        );
    }

    async fn large_change(
        workspace: String,
        branch: Option<String>,
        files: Vec<String>,
    ) -> Result<bool, String> {
        super::large_change(workspace, branch, files)
            .await
            .map(|list| list.is_some())
    }

    async fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        git_out(dir.path(), &["init", "-q", "-b", "main"])
            .await
            .unwrap();
        dir
    }

    #[tokio::test]
    async fn reads_selected_stages_from_subfolder_without_saving_changes() {
        let dir = repo().await;
        let folder = dir.path().join("sub");
        fs::create_dir(&folder).unwrap();
        let file = folder.join("note [1].txt");
        fs::write(&file, "start").unwrap();
        fs::write(dir.path().join("outside"), "outside").unwrap();
        git_out(dir.path(), &["add", "."]).await.unwrap();
        git_out(
            dir.path(),
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-q",
                "-m",
                "base",
            ],
        )
        .await
        .unwrap();
        fs::write(&file, "stage").unwrap();
        git_out(&folder, &["add", "."]).await.unwrap();
        fs::write(&file, "current").unwrap();
        let head = position(&folder).await.unwrap().head.unwrap();
        let index = fs::read(dir.path().join(".git/index")).unwrap();
        let open = |path: &str, side: &str, id: &str| {
            review_content(
                folder.to_string_lossy().into_owned(),
                path.into(),
                side.into(),
                Some("main".into()),
                Some(id.into()),
            )
        };
        let path = "sub/note [1].txt";
        let staged = open(path, "staged", &head).await.unwrap();
        assert_eq!(
            (staged.original.as_str(), staged.modified.as_str()),
            ("start", "stage")
        );
        let work = open(path, "unstaged", &head).await.unwrap();
        assert_eq!(
            (work.original.as_str(), work.modified.as_str()),
            ("stage", "current")
        );
        assert_eq!(open(path, "head", "stale").await.unwrap_err(), STALE);
        assert!(open("outside", "head", &head).await.is_err());
        assert!(open("sub/../outside", "head", &head).await.is_err());
        assert_eq!(fs::read(dir.path().join(".git/index")).unwrap(), index);
        assert_eq!(fs::read_to_string(file).unwrap(), "current");
    }

    #[tokio::test]
    async fn detects_file_and_line_thresholds_locally() {
        let dir = repo().await;
        let root = dir.path();
        let sub = root.join("nested");
        fs::create_dir(&sub).unwrap();
        fs::write(root.join("elsewhere"), "z\n".repeat(80)).unwrap();
        let large = || {
            large_change(
                sub.to_string_lossy().into_owned(),
                Some("main".into()),
                vec![
                    sub.join("a").to_string_lossy().into_owned(),
                    "b".into(),
                    "c".into(),
                    "a".into(),
                ],
            )
        };
        fs::write(sub.join("previous.txt"), "old\n".repeat(90)).unwrap();
        assert!(!large().await.unwrap());
        fs::write(sub.join("a"), "x\n".repeat(49)).unwrap();
        assert!(!large().await.unwrap());
        fs::write(sub.join("b"), "end").unwrap();
        assert!(large().await.unwrap());
        git_out(&sub, &["add", "."]).await.unwrap();
        assert!(large().await.unwrap());
        fs::write(sub.join("a"), "a").unwrap();
        git_out(&sub, &["add", "."]).await.unwrap();
        assert!(!large().await.unwrap());
        fs::write(sub.join("c"), [0]).unwrap();
        assert!(large().await.unwrap());
        assert_eq!(
            large_change(
                sub.to_string_lossy().into_owned(),
                Some("other".into()),
                vec!["a".into()]
            )
            .await
            .unwrap_err(),
            STALE
        );
        assert_eq!(line_count(b"20\t30\ta\0-\t-\tb\0").unwrap(), 50);
        assert!(line_count(b"err\t9\tfile\0").is_err());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn wsl_document_preserves_names_and_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path().join("sample");
        fs::create_dir(&ws).unwrap();
        fs::write(ws.join("見本%20.html"), "inside").unwrap();
        fs::write(dir.path().join("other.html"), "outside").unwrap();
        let native = ws.to_string_lossy().replace('\\', "/");
        let (drive, rest) = native.split_once(":/").unwrap();
        let base = format!("/mnt/{}/{rest}", drive.to_ascii_lowercase());
        let open = |file| review_content(native.clone(), file, "document".into(), None, None);
        let doc = open(format!("{base}/見本%20.html")).await.unwrap();
        assert_eq!(doc.modified, "inside");
        assert!(open(format!("{base}/../other.html")).await.is_err());
        let parent = base.rsplit_once('/').unwrap().0;
        assert!(open(format!("{parent}/other.html")).await.is_err());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn same_windows_folder_with_different_case() {
        let dir = repo().await;
        let ws = dir.path().join("Sample");
        fs::create_dir(&ws).unwrap();
        fs::write(ws.join("Note.md"), "test\n".repeat(50)).unwrap();
        let file = dir
            .path()
            .join("sample/NOTE.md")
            .to_string_lossy()
            .into_owned();
        let workspace = ws.to_string_lossy().into_owned();
        let doc = review_content(
            workspace.clone(),
            file.clone(),
            "document".into(),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(doc.modified.lines().count(), 50);
        let result = super::large_change(workspace, None, vec![file])
            .await
            .unwrap()
            .unwrap();
        assert_eq!(result.paths.len(), 1);
        assert_eq!(result.paths[0].file, "Sample/Note.md");
        assert_eq!(
            serde_json::to_value(result).unwrap()["history"]["branch"],
            "main"
        );
    }

    #[tokio::test]
    async fn a_delivery_beyond_the_visible_list_is_not_reported_as_small() {
        let dir = repo().await;
        for i in 0..super::super::CHANGES_MAX_FILES {
            fs::write(dir.path().join(format!("a{i}")), "x").unwrap();
        }
        fs::write(dir.path().join("z"), "line\n".repeat(51)).unwrap();
        let check = |name: &str| {
            large_change(
                dir.path().to_string_lossy().into_owned(),
                None,
                vec![name.into()],
            )
        };
        assert_eq!(check("z").await.unwrap_err(), "REVIEW_TRUNCATED");
        assert!(!check("a0").await.unwrap());
    }

    #[tokio::test]
    async fn a_large_image_does_not_hide_a_long_document() {
        for (image, doc) in [("a.png", "b.txt"), ("z.png", "a.txt")] {
            let dir = repo().await;
            let check = || {
                large_change(
                    dir.path().to_string_lossy().into_owned(),
                    None,
                    vec![image.into(), doc.into()],
                )
            };
            fs::write(dir.path().join(image), vec![0; SIZE + 1]).unwrap();
            fs::write(dir.path().join(doc), "x\n".repeat(49)).unwrap();
            assert_eq!(check().await.unwrap_err(), LARGE);
            fs::write(dir.path().join(doc), "x\n".repeat(50)).unwrap();
            assert!(check().await.unwrap());
        }
    }

    #[tokio::test]
    async fn document_needs_no_repository_and_stays_inside_folder() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path().to_string_lossy().into_owned();
        let open =
            |name: &str| review_content(ws.clone(), name.into(), "document".into(), None, None);
        let file = dir.path().join("a.md");
        fs::write(&file, "原稿").unwrap();
        assert_eq!(
            open(&file.to_string_lossy()).await.unwrap().modified,
            "原稿"
        );
        fs::write(&file, [0, 1]).unwrap();
        assert_eq!(open("a.md").await.unwrap_err(), "REVIEW_BINARY");
        fs::write(&file, vec![b'x'; SIZE + 1]).unwrap();
        assert_eq!(open("a.md").await.unwrap_err(), LARGE);
        for path in ["..", "missing", "../a", ".git/config", "bad\nfile"] {
            assert!(open(path).await.is_err());
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.path(), dir.path().join("link")).unwrap();
            assert!(open("link/a.md").await.is_err());
        }
    }
}
