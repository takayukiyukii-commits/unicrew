//! 「きちんと閉じた起動」の記録（2026-12-13 段1・Codex の見直し R9 と実装の監査）。
//!
//! 落ちたあとの再開（lib/crash-resume.ts）は、画面側が起動ごとの ID で30秒ごとに「動いている」印を書き直す。
//! 画面は起動のときに自分の ID をここへ知らせ（register_launch）、ふつうの終了（RunEvent::Exit）で
//! このプロセスで知らされた ID を全部「きちんと閉じた」として書き残す。
//! 次の起動は「きちんと閉じた」に無い ID の古い印だけを「途中で止まった」と読む。
//!
//! 🚨 時刻1つを全部の起動で共有する形にしない（開発版と配布版が同時に動くと、
//!    片方のふつうの終了で、もう片方が落ちたことを消してしまう）。
//! 🚨 1つのファイルを読んで足して書き戻す形にしない（2つの起動が同時に閉じると片方が消える）。
//!    ID ごとに空のファイルを1つ作る（作るだけなので、同時でも互いを消さない）。
//! 🚨 読めなかったときは空の一覧で返さない（全部を「止まった」と読んでしまう）。エラーで返し、画面は判定不能として扱う。
//! ×で窓を隠しただけ（通知領域に残る）では何も書かない。

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

const DIR_NAME: &str = "clean_exits";
/// 残しておく ID の数（古いものから捨てる）
const KEEP: usize = 50;

/// このプロセスで画面から知らされた起動の ID（画面を読み直すと増える）
static LAUNCHES: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(DIR_NAME))
}

/// ID として受け取る形か（英数字とハイフンだけ・64文字まで）。ファイル名にするので、それ以外を通さない
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// 画面が起動のときに呼ぶ
#[tauri::command]
pub fn register_launch(id: String) -> bool {
    if !valid_id(&id) {
        return false;
    }
    if let Ok(mut v) = LAUNCHES.lock() {
        if !v.contains(&id) {
            v.push(id);
        }
        return true;
    }
    false
}

/// フォルダに ID のファイルを作り、古いものを KEEP 個まで減らす
pub fn write_ids(dir: &Path, ids: &[String]) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    for id in ids.iter().filter(|i| valid_id(i)) {
        std::fs::write(dir.join(id), b"")?;
    }
    prune(dir, KEEP);
    Ok(())
}

/// 新しいほうから keep 個だけ残す（失敗しても記録の役目には影響しないので、黙って続ける）
fn prune(dir: &Path, keep: usize) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = rd
        .flatten()
        .filter_map(|e| {
            let t = e.metadata().ok()?.modified().ok()?;
            Some((t, e.path()))
        })
        .collect();
    if files.len() <= keep {
        return;
    }
    files.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, p) in files.into_iter().skip(keep) {
        let _ = std::fs::remove_file(p);
    }
}

/// フォルダの ID を読む。フォルダが無い＝記録が無い（空）。読めない＝エラー
pub fn read_ids(dir: &Path) -> std::io::Result<Vec<String>> {
    let rd = match std::fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut out = Vec::new();
    for e in rd {
        let name = e?.file_name().to_string_lossy().to_string();
        if valid_id(&name) {
            out.push(name);
        }
    }
    Ok(out)
}

/// RunEvent::Exit から呼ぶ。
pub fn record(app: &tauri::AppHandle) {
    let ids: Vec<String> = match LAUNCHES.lock() {
        Ok(v) => v.clone(),
        Err(_) => return,
    };
    if ids.is_empty() {
        return;
    }
    if let Some(d) = dir(app) {
        let _ = write_ids(&d, &ids);
    }
}

/// きちんと閉じた起動の ID。記録が無ければ空（初めての起動・この版より前から）。読めなければエラー
#[tauri::command]
pub fn clean_exited_launches(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let d = dir(&app).ok_or_else(|| "app data dir unavailable".to_string())?;
    read_ids(&d).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::{prune, read_ids, valid_id, write_ids};

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("unicrew_clean_exit_test_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn rejects_bad_ids() {
        assert!(valid_id("abc-12"));
        assert!(!valid_id(""));
        assert!(!valid_id("x/y"));
        assert!(!valid_id(".."));
        assert!(!valid_id(&"a".repeat(65)));
    }

    #[test]
    fn missing_dir_is_empty_not_error() {
        let d = temp_dir("missing");
        assert_eq!(read_ids(&d).unwrap(), Vec::<String>::new());
    }

    #[test]
    fn two_launches_writing_do_not_erase_each_other() {
        let d = temp_dir("two");
        write_ids(&d, &["A".to_string()]).unwrap();
        write_ids(&d, &["B".to_string(), "bad/id".to_string()]).unwrap();
        let mut ids = read_ids(&d).unwrap();
        ids.sort();
        assert_eq!(ids, vec!["A", "B"]);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn prune_keeps_the_limit() {
        let d = temp_dir("prune");
        std::fs::create_dir_all(&d).unwrap();
        for i in 0..5 {
            std::fs::write(d.join(format!("i{i}")), b"").unwrap();
        }
        prune(&d, 3);
        assert_eq!(read_ids(&d).unwrap().len(), 3);
        let _ = std::fs::remove_dir_all(&d);
    }
}
