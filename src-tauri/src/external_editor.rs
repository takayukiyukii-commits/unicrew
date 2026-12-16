//! T3 Code 64fe9a63 packages/contracts/src/editor.ts、
//! apps/server/src/process/externalLauncher.ts の候補とファイル引数を移植。
//! Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
//! 利用者が選べるのは同梱の一覧にある名前だけ。任意のコマンドや追加引数は受け取らない。
use crate::document_open::checked_file;
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::process::Command;

const ERROR: &str = "EXTERNAL_EDITOR";

#[derive(Deserialize)]
struct Editor {
    #[cfg(windows)]
    label: String,
    #[cfg(windows)]
    win: Option<String>,
    #[cfg(windows)]
    jetbrains: Option<String>,
    #[cfg(target_os = "macos")]
    mac: Option<String>,
    #[cfg(not(any(windows, target_os = "macos")))]
    linux: Vec<String>,
}

fn catalog() -> Result<BTreeMap<String, Editor>, &'static str> {
    serde_json::from_str(include_str!("../../lib/external-editors.json")).map_err(|_| ERROR)
}

fn editable(file: &Path) -> bool {
    let Some(name) = file.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let Some((_, ext)) = name.rsplit_once('.') else {
        return false;
    };
    serde_json::from_str::<Vec<&str>>(include_str!("../../lib/editable-extensions.json"))
        .is_ok_and(|extensions| extensions.iter().any(|x| x.eq_ignore_ascii_case(ext)))
}

#[derive(Default)]
struct Locations {
    roots: Vec<PathBuf>,
    #[cfg(windows)]
    products: Vec<PathBuf>,
    #[cfg(windows)]
    notepad: Option<PathBuf>,
}

#[cfg(windows)]
fn fixed_dir(key: &str) -> Option<PathBuf> {
    std::env::var_os(key).map(PathBuf::from).filter(|p| {
        p.is_absolute()
            && matches!(p.components().next(), Some(std::path::Component::Prefix(prefix))
                if matches!(prefix.kind(), std::path::Prefix::Disk(_)))
    })
}

#[cfg(windows)]
fn locations() -> Locations {
    let local = fixed_dir("LOCALAPPDATA").map(|path| path.join("Programs"));
    let roots: Vec<_> = [
        local.clone(),
        fixed_dir("ProgramW6432"),
        fixed_dir("ProgramFiles"),
        fixed_dir("ProgramFiles(x86)"),
    ]
    .into_iter()
    .flatten()
    .collect::<std::collections::BTreeSet<_>>()
    .into_iter()
    .collect();
    // インストール先直下の製品名と版だけを調べる。作業フォルダや PATH は探索しない。
    let mut products = Vec::new();
    for dir in roots.iter().map(|p| p.join("JetBrains")).chain(local) {
        if let Ok(items) = std::fs::read_dir(dir) {
            for item in items.flatten().take(512) {
                if item.file_type().is_ok_and(|ty| ty.is_dir()) {
                    products.push(item.path());
                }
            }
        }
    }
    products.sort_by(|a, b| b.file_name().cmp(&a.file_name()));
    Locations {
        roots,
        products,
        notepad: fixed_dir("SystemRoot").map(|p| p.join("System32/notepad.exe")),
    }
}

#[cfg(windows)]
fn installed(loc: &Locations, id: &str, editor: &Editor) -> Option<PathBuf> {
    if id == "notepad" {
        return loc.notepad.clone().filter(|p| p.is_file());
    }
    if let Some(name) = &editor.win {
        return loc.roots.iter().map(|p| p.join(name)).find(|p| p.is_file());
    }
    let launcher = editor.jetbrains.as_ref()?;
    loc.products
        .iter()
        .filter(|dir| {
            dir.file_name()
                .and_then(|s| s.to_str())
                .and_then(|s| s.strip_prefix(&editor.label))
                .is_some_and(|suffix| suffix.is_empty() || suffix.starts_with(' '))
        })
        .map(|dir| dir.join("bin").join(launcher))
        .find(|p| p.is_file())
}

#[cfg(target_os = "macos")]
fn locations() -> Locations {
    let mut roots = vec![PathBuf::from("/Applications")];
    if let Some(home) = std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        roots.push(home.join("Applications"));
    }
    Locations { roots }
}

#[cfg(target_os = "macos")]
fn installed(loc: &Locations, _id: &str, editor: &Editor) -> Option<PathBuf> {
    let name = editor.mac.as_ref()?;
    loc.roots
        .iter()
        .map(|p| p.join(format!("{name}.app")))
        .find(|p| p.join("Contents/Info.plist").is_file())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn locations() -> Locations {
    Locations {
        roots: vec![
            PathBuf::from("/usr/bin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/snap/bin"),
        ],
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn installed(loc: &Locations, _id: &str, editor: &Editor) -> Option<PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    editor
        .linux
        .iter()
        .flat_map(|name| loc.roots.iter().map(move |root| root.join(name)))
        .find(|p| {
            p.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
}

fn supported_window(label: &str) -> bool {
    matches!(label, "main" | "preview")
}

fn available(loc: &Locations) -> Result<Vec<String>, &'static str> {
    Ok(catalog()?
        .into_iter()
        .filter_map(|(id, entry)| installed(loc, &id, &entry).map(|_| id))
        .collect())
}

// シェルを挟まずファイルを1つの引数として渡す。作業場所や環境変数による引数の展開はしない。
fn prepare(owner: &str, id: &str, file: &str, loc: &Locations) -> Result<Command, &'static str> {
    if !supported_window(owner) {
        return Err(ERROR);
    }
    let catalog = catalog()?;
    let entry = catalog.get(id).ok_or(ERROR)?;
    let app = installed(loc, id, entry).ok_or(ERROR)?;
    let path = checked_file(owner, file, editable).map_err(|_| ERROR)?;
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut open = Command::new("/usr/bin/open");
        open.arg("-a").arg(&app);
        open
    };
    #[cfg(not(target_os = "macos"))]
    let mut cmd = {
        let mut editor = Command::new(&app);
        if id == "cursor" {
            editor.arg("--classic");
        }
        editor
    };
    cmd.current_dir(app.parent().ok_or(ERROR)?)
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    crate::egress::detach_env(cmd.as_std_mut());
    Ok(cmd)
}

#[tauri::command]
pub(crate) async fn external_editors(window: tauri::WebviewWindow) -> Result<Vec<String>, String> {
    if !supported_window(window.label()) {
        return Err(ERROR.to_owned());
    }
    tauri::async_runtime::spawn_blocking(|| available(&locations()))
        .await
        .map_err(|_| ERROR.to_owned())?
        .map_err(str::to_owned)
}

#[tauri::command]
pub(crate) async fn open_in_external_editor(
    window: tauri::WebviewWindow,
    editor: String,
    file: String,
) -> Result<(), String> {
    let owner = window.label().to_owned();
    // 設定を開いた後に削除された可能性があるため、選んだアプリをもう一度確かめる。
    let mut command =
        tauri::async_runtime::spawn_blocking(move || prepare(&owner, &editor, &file, &locations()))
            .await
            .map_err(|_| ERROR.to_owned())?
            .map_err(str::to_owned)?;
    let mut child = command.spawn().map_err(|_| ERROR.to_owned())?;
    tauri::async_runtime::spawn(async move {
        if !child.wait().await.is_ok_and(|status| status.success()) {
            eprintln!("選んだエディタがエラーで終了しました");
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_and_user_choice_are_separate() {
        let all = catalog().unwrap();
        assert_eq!(all.len(), 21);
        for id in ["cursor", "zed", "idea", "vscode", "pycharm", "notepad"] {
            assert!(all.contains_key(id));
        }
        assert!(available(&Locations::default()).unwrap().is_empty());
        for id in [
            "other",
            "cmd",
            "bash",
            "../../editor",
            "code.exe",
            "cursor --help",
        ] {
            assert!(prepare("main", id, "test.txt", &Locations::default()).is_err());
        }
        for name in ["sample.RS", "notes.MD", "page.tsx", "main.py", "hello.sh"] {
            assert!(editable(Path::new(name)));
        }
        for name in [
            "file.docx",
            "photo.png",
            "shortcut.lnk",
            "run.exe",
            "x.md:other",
        ] {
            assert!(!editable(Path::new(name)));
        }
    }

    #[test]
    fn installation_scan_only_returns_known_ids() {
        let ids = available(&locations()).unwrap();
        assert!(ids.iter().all(|id| catalog().unwrap().contains_key(id)));
        println!("認識したエディタの種類 {}", ids.join(", "));
    }

    #[cfg(windows)]
    #[test]
    fn command_arguments_are_exact_and_missing_apps_do_not_fall_back() {
        let t = tempfile::tempdir().unwrap();
        let code = t.path().join("Microsoft VS Code/Code.exe");
        let cursor = t.path().join("cursor/Cursor.exe");
        let jet = t.path().join("IntelliJ IDEA 2026.3");
        let bogus = t.path().join("PyCharmOther");
        let idea = jet.join("bin").join("idea64.exe");
        for app in [&code, &cursor, &idea, &bogus.join("bin/pycharm64.exe")] {
            std::fs::create_dir_all(app.parent().unwrap()).unwrap();
            std::fs::write(app, b"sample").unwrap();
        }
        let loc = Locations {
            roots: vec![t.path().to_owned()],
            products: vec![jet, bogus],
            notepad: None,
        };
        assert_eq!(available(&loc).unwrap(), ["cursor", "idea", "vscode"]);
        let file = t.path().join("朝%20 & 昼 (2).ts");
        std::fs::write(&file, b"sample").unwrap();
        let raw = file.to_str().unwrap();
        for (id, app) in [("vscode", &code), ("cursor", &cursor), ("idea", &idea)] {
            let cmd = prepare("main", id, raw, &loc).unwrap();
            assert_eq!(cmd.as_std().get_program(), app.as_os_str());
            let args = cmd.as_std().get_args().collect::<Vec<_>>();
            if id == "cursor" {
                assert_eq!(args, ["--classic", raw]);
            } else {
                assert_eq!(args, [raw]);
            }
        }
        assert!(prepare("preview", "vscode", raw, &loc).is_ok());
        assert!(prepare("web", "vscode", raw, &loc).is_err());
        assert!(prepare("main", "vscode", code.to_str().unwrap(), &loc).is_err());
        assert!(prepare("main", "vscode", "https://example.org/example.md", &loc).is_err());
        assert!(prepare("main", "vscode", raw, &Locations::default()).is_err());
        assert!(prepare("main", "zed", raw, &loc).is_err());
    }
}
