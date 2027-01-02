//! スマホの RUNner から届いた資料の置き場。この PC の中だけに置き、会話ごとに分ける。
//! 中継と UNIHUB のサーバーには残らない。30日たった物と、合計の上限を超えた分は、古い物から中身を消す。
//! 名前は、中身の無いファイルとして残す。同じ名前の新しい資料が、前の依頼の「（添付：名前）」を指してしまわないように。
//! 会話を消したときは、置き場ごと消す。ほかのアプリが開いていて消せない物は、消せるまで確かめ直す。
use base64::{engine::general_purpose::STANDARD, Engine};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex};
use std::time::{Duration, SystemTime};
use tauri::Manager;

/// 1つの資料の上限。lib/office/desk/papers.ts の PAPER_BYTES と同じ。
const MAX_FILE: u64 = 30 * 1024 * 1024;
/// 1回に届く一片の上限（約束は 11,000 バイト）。
const MAX_PIECE: usize = 12 * 1024;
/// 一度に送れる数。papers.ts の PAPER_COUNT と同じ。
const MAX_COUNT: usize = 8;
const KEEP: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const KEEP_BYTES: u64 = 500 * 1024 * 1024;
/// まだ会話へ渡していない物を片付けるまでの時間と、同時に持つ数。
const DRAFT_KEEP: Duration = Duration::from_secs(24 * 60 * 60);
const MAX_DRAFTS: usize = 64;
const DRAFTS: &str = "_new";
/// 消した会話の番号。資料を消し終えるまで、空のファイルで控える。
const GONE: &str = "_gone";
/// 起動している間に、期限の過ぎた物を見直す間隔と、消せなかった資料を確かめ直す間隔。
const TIDY_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const AGAIN: Duration = Duration::from_secs(60);

/// 送っている途中か、会話へ渡した資料。
struct Draft {
    name: String,
    size: u64,
    got: u64,
    file: Option<File>,
    /// 会話の置き場へ移したあとの場所。
    place: Option<PathBuf>,
    at: SystemTime,
}

impl Draft {
    /// いま中身のある場所。
    fn path(&self, root: &Path, id: &str) -> PathBuf {
        self.place.clone().unwrap_or_else(|| root.join(DRAFTS).join(id))
    }
}

/// 中身が残っているか。空のファイルは、片付けた資料の名前だけを残した物。
fn held(path: &Path) -> bool {
    path.metadata().is_ok_and(|meta| meta.is_file() && meta.len() > 0)
}

#[derive(Default)]
pub struct PhoneFiles(Mutex<HashMap<String, Draft>>);

fn valid_id(id: &str) -> bool {
    id.len() == 36 && id.bytes().enumerate().all(|(i, b)| if matches!(i, 8 | 13 | 18 | 23) { b == b'-' } else { b.is_ascii_digit() || (b'a'..=b'f').contains(&b) })
}

/// 会話の番号。そのままフォルダの名前にするので、区切りや点を通さない。
fn valid_chat(chat: &str) -> bool {
    !chat.is_empty() && chat.len() <= 80 && chat != DRAFTS && chat != GONE && chat.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// 文の向きを変える文字や、見えない文字。名前を別の物に見せかけられるので外す。
fn unseen(c: char) -> bool {
    c.is_control() || matches!(c, '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{e0000}'..='\u{e01ef}')
}

fn cut(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// 端末の付けた名前を、どの OS でもファイルの名前に使える形にする。
fn safe_name(name: &str) -> String {
    let plain: String = name.chars().filter(|c| !unseen(*c))
        .map(|c| if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') { '_' } else { c }).collect();
    let plain = plain.trim().trim_end_matches(['.', ' ']);
    let (stem, ext) = match plain.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && (1..=12).contains(&ext.chars().count()) => (stem, format!(".{ext}")),
        _ => (plain, String::new()),
    };
    let stem = cut(stem, 60);
    let stem = stem.trim_end();
    let device = stem.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    let reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL") ||
        (device.len() == 4 && (device.starts_with("COM") || device.starts_with("LPT")) && device.as_bytes()[3].is_ascii_digit());
    if stem.is_empty() { format!("file{ext}") } else if reserved { format!("_{stem}{ext}") } else { format!("{stem}{ext}") }
}

/// 置き場へ移す。ウイルス対策ソフトがちょうど読んでいて移せないときは、写してから元を消す。
fn carry(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::rename(from, to).or_else(|_| fs::copy(from, to).map(|_| {
        let _ = fs::remove_file(from);
    }))
}

/// 同じ名前があれば「名前 (2)」のように数を付ける。iPhone の写真は、どれも同じ名前で届く。片付けた資料の名前も使い直さない。
fn free_place(folder: &Path, name: &str) -> PathBuf {
    let name = safe_name(name);
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem.to_owned(), format!(".{ext}")),
        _ => (name.clone(), String::new()),
    };
    (1..).map(|n| folder.join(if n == 1 { name.clone() } else { format!("{stem} ({n}){ext}") }))
        .find(|path| path.symlink_metadata().is_err()).unwrap_or_default()
}

impl PhoneFiles {
    /// 一片を足して、続きの頭（ここまで受け取ったバイト数）を返す。
    /// 続きでない一片は何も変えない。端末は返った数の所から送り直す（PC を開き直したあとは 0 になる）。
    fn put(&self, root: &Path, id: &str, name: &str, size: u64, at: u64, data: &[u8]) -> Result<u64, &'static str> {
        if !valid_id(id) || name.trim().is_empty() || name.chars().count() > 200 || size == 0 || data.is_empty() || data.len() > MAX_PIECE ||
            at.checked_add(data.len() as u64).is_none_or(|end| end > size) {
            return Err("bad");
        }
        if size > MAX_FILE {
            return Err("too_big");
        }
        let mut drafts = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if !drafts.contains_key(id) {
            if at != 0 {
                return Ok(0);
            }
            let now = SystemTime::now();
            drafts.retain(|_, draft| now.duration_since(draft.at).is_ok_and(|age| age < DRAFT_KEEP));
            let folder = root.join(DRAFTS);
            // 付けたまま頼まれなかった物がたまったら、いちばん古い物を手放す。会話へ渡した物は数えない
            let mut waiting: Vec<_> = drafts.iter().filter(|(_, draft)| draft.place.is_none()).map(|(id, draft)| (draft.at, id.clone())).collect();
            if waiting.len() >= MAX_DRAFTS {
                waiting.sort();
                let (_, oldest) = waiting.swap_remove(0);
                drafts.remove(&oldest);
                let _ = fs::remove_file(folder.join(oldest));
            }
            fs::create_dir_all(&folder).map_err(|_| "failed")?;
            let file = OpenOptions::new().write(true).create(true).truncate(true).open(folder.join(id)).map_err(|_| "failed")?;
            drafts.insert(id.to_owned(), Draft { name: name.to_owned(), size, got: 0, file: Some(file), place: None, at: now });
        }
        let draft = drafts.get_mut(id).ok_or("failed")?;
        if draft.size != size || draft.name != name {
            return Err("bad");
        }
        if at == draft.got {
            let file = draft.file.as_mut().ok_or("failed")?;
            if file.write_all(data).and_then(|_| file.flush()).is_err() {
                // 途中まで書けた一片を残さない。続きが1つずつずれて、壊れた資料になる
                drafts.remove(id);
                let _ = fs::remove_file(root.join(DRAFTS).join(id));
                return Err("failed");
            }
            draft.got += data.len() as u64;
            if draft.got == size {
                draft.file = None;
                sweep(&mut drafts, root, SystemTime::now(), &[]);
                return Ok(size);
            }
        }
        Ok(draft.got)
    }

    /// 送り終えた資料を、その会話の置き場へ移す。返すのは、置き場の中での名前。
    /// 同じ資料をもう一度言われたら同じ名前を返し、別の会話なら移し直す（断られた新しい会話を、番号を変えて送り直したとき）。
    fn place(&self, root: &Path, chat: &str, ids: &[String]) -> Result<Vec<String>, &'static str> {
        let unique: std::collections::HashSet<_> = ids.iter().collect();
        if !valid_chat(chat) || ids.is_empty() || ids.len() > MAX_COUNT || unique.len() != ids.len() {
            return Err("bad");
        }
        let mut drafts = self.0.lock().unwrap_or_else(|e| e.into_inner());
        forget_lost(&mut drafts, root);
        if !ids.iter().all(|id| drafts.get(id).is_some_and(|draft| draft.got == draft.size)) {
            return Err("files");
        }
        let folder = root.join(chat);
        fs::create_dir_all(&folder).map_err(|_| "failed")?;
        let _ = fs::remove_file(root.join(GONE).join(chat)); // 資料が届いた会話は、消した会話ではない
        let mut kept = Vec::new();
        for id in ids {
            let draft = drafts.get_mut(id).ok_or("files")?;
            let from = draft.path(root, id);
            let to = if from.parent() == Some(folder.as_path()) { from } else {
                let to = free_place(&folder, &draft.name);
                carry(&from, &to).map_err(|_| "failed")?;
                let _ = from.parent().map(fs::remove_dir); // 断られた会話の置き場。空の時だけ消える
                to
            };
            draft.place = Some(to.clone());
            kept.push(to);
        }
        sweep(&mut drafts, root, SystemTime::now(), &kept);
        Ok(kept.iter().filter_map(|path| Some(path.file_name()?.to_string_lossy().into_owned())).collect())
    }
}

/// 中身の無くなった控えを外す。残すと、端末には「届いている」と答えるのに、会話へは渡せないままになる。
fn forget_lost(drafts: &mut HashMap<String, Draft>, root: &Path) {
    drafts.retain(|id, draft| held(&draft.path(root, id)));
}

fn sweep(drafts: &mut HashMap<String, Draft>, root: &Path, now: SystemTime, kept: &[PathBuf]) {
    tidy(root, now, kept);
    forget_lost(drafts, root);
}

/// `office.<会話>.<社員>.<接続ごとの番号>` の、会話の番号。
pub fn chat_of(session: &str) -> Option<&str> {
    session.strip_prefix("office.")?.split('.').next()
}

/// この会話に届いた資料があれば、その置き場。
pub fn folder(root: &Path, chat: &str) -> Option<PathBuf> {
    let folder = Some(root.join(chat)).filter(|_| valid_chat(chat))?;
    fs::read_dir(&folder).ok()?.flatten().any(|entry| held(&entry.path())).then_some(folder)
}

/// 期限と合計の上限を超えた物の中身を、古い順に消す。kept は、いま会話へ渡した物（上限を超えても消さない）。
fn tidy(root: &Path, now: SystemTime, kept: &[PathBuf]) {
    let drafts = root.join(DRAFTS);
    let clear = |path: &Path| if path.starts_with(&drafts) { fs::remove_file(path) } else { File::create(path).map(drop) };
    let mut files = Vec::new();
    let Ok(folders) = fs::read_dir(root) else { return };
    for folder in folders.flatten().filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir())) {
        let limit = if folder.path() == drafts { DRAFT_KEEP } else { KEEP };
        for file in fs::read_dir(folder.path()).into_iter().flatten().flatten() {
            let Some((size, at)) = file.metadata().ok().filter(|meta| meta.is_file() && meta.len() > 0).and_then(|meta| Some((meta.len(), meta.modified().ok()?))) else { continue };
            if now.duration_since(at).is_ok_and(|age| age >= limit) && !kept.contains(&file.path()) {
                let _ = clear(&file.path());
            } else {
                files.push((at, size, file.path()));
            }
        }
    }
    files.sort();
    let mut total: u64 = files.iter().map(|(_, size, _)| size).sum();
    for (_, size, path) in files {
        if total <= KEEP_BYTES {
            break;
        }
        if !kept.contains(&path) && clear(&path).is_ok() {
            total -= size;
        }
    }
    for folder in fs::read_dir(root).into_iter().flatten().flatten() {
        let _ = fs::remove_dir(folder.path()); // 空の時だけ消える
    }
}

/// 会話の置き場を消し、消せずに残った資料の名前を返す。
/// 先に番号を控えるので、消せなくても、途中でアプリを閉じても、次に確かめたときに続きを消せる。
fn discard(root: &Path, chat: &str) -> Vec<String> {
    let (folder, marks) = (root.join(chat), root.join(GONE));
    if folder.symlink_metadata().is_ok() {
        let _ = fs::create_dir_all(&marks).and_then(|_| File::create(marks.join(chat)));
    }
    if fs::remove_dir_all(&folder).is_err_and(|e| e.kind() != std::io::ErrorKind::NotFound) {
        return fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
    }
    let _ = fs::remove_file(marks.join(chat));
    let _ = fs::remove_dir(marks); // 空の時だけ消える
    Vec::new()
}

/// 控えてある会話の資料を、もう一度消す。残りが無ければ true。
fn clear_gone(root: &Path) -> bool {
    let chats: Vec<_> = fs::read_dir(root.join(GONE)).into_iter().flatten().flatten().filter_map(|entry| entry.file_name().into_string().ok()).collect();
    chats.iter().filter(|chat| valid_chat(chat)).fold(true, |done, chat| discard(root, chat).is_empty() && done)
}

/// 消し残しが無くなるまで、確かめ直す。動くのは同時に1本だけ。
fn keep_clearing(root: PathBuf) {
    static RUNNING: AtomicBool = AtomicBool::new(false);
    if !RUNNING.swap(true, Ordering::AcqRel) {
        std::thread::spawn(move || {
            while !clear_gone(&root) {
                std::thread::sleep(AGAIN);
            }
            RUNNING.store(false, Ordering::Release);
        });
    }
}

pub fn root(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_local_data_dir().ok().map(|dir| dir.join("phone-files"))
}

/// 起動のときと、起動したままの間は数時間ごとに、期限の過ぎた物と、消した会話の残りを片付ける。
pub fn keep_tidy(app: &tauri::AppHandle) {
    let (Some(root), files) = (root(app), app.state::<Arc<PhoneFiles>>().inner().clone()) else { return };
    std::thread::spawn(move || loop {
        keep_clearing(root.clone());
        sweep(&mut files.0.lock().unwrap_or_else(|e| e.into_inner()), &root, SystemTime::now(), &[]);
        std::thread::sleep(TIDY_EVERY);
    });
}

/// 端末との線を持つ窓だけが使える。
fn owned(window: &tauri::WebviewWindow) -> Result<PathBuf, String> {
    if window.label() != "main" {
        return Err("failed".into());
    }
    root(window.app_handle()).ok_or_else(|| "failed".into())
}

async fn quietly<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(work).await.map_err(|_| "failed".into())
}

#[tauri::command]
pub async fn phone_file_put(window: tauri::WebviewWindow, state: tauri::State<'_, Arc<PhoneFiles>>, id: String, name: String, size: u64, at: u64, data: String) -> Result<u64, String> {
    let (root, files) = (owned(&window)?, state.inner().clone());
    if data.len() > MAX_PIECE.div_ceil(3) * 4 {
        return Err("bad".into());
    }
    let data = STANDARD.decode(data).map_err(|_| "bad")?;
    Ok(quietly(move || files.put(&root, &id, &name, size, at, &data)).await??)
}

#[derive(serde::Serialize)]
pub struct Placed {
    folder: String,
    names: Vec<String>,
}

#[tauri::command]
pub async fn phone_files_place(window: tauri::WebviewWindow, state: tauri::State<'_, Arc<PhoneFiles>>, chat: String, ids: Vec<String>) -> Result<Placed, String> {
    let (root, files) = (owned(&window)?, state.inner().clone());
    let folder = root.join(&chat).to_string_lossy().into_owned();
    let names = quietly(move || files.place(&root, &chat, &ids)).await??;
    Ok(Placed { folder, names })
}

#[tauri::command]
pub async fn phone_files_folder(window: tauri::WebviewWindow, chat: String) -> Result<Option<String>, String> {
    let root = owned(&window)?;
    quietly(move || folder(&root, &chat).map(|path| path.to_string_lossy().into_owned())).await
}

/// 会話を消したときに、その会話に届いた資料も消す。返すのは、ほかのアプリが開いていてまだ消せない資料の名前。
#[tauri::command]
pub async fn phone_files_drop(window: tauri::WebviewWindow, chat: String) -> Result<Vec<String>, String> {
    let root = owned(&window)?;
    if !valid_chat(&chat) {
        return Ok(Vec::new());
    }
    quietly(move || {
        let left = discard(&root, &chat);
        if !left.is_empty() {
            keep_clearing(root);
        }
        left
    }).await
}

#[cfg(test)]
#[path = "phone_files/tests.rs"]
mod tests;
