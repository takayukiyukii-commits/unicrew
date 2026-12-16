use super::*;
use std::collections::HashMap;

/// 状態の全部（別の unicrew 探しまで）。
fn status<E: Env>(env: &E, places: &Places) -> Status {
    with_shadow(env, places, own_status(env, places))
}

/// 本物の PATH・ファイルの代わり。書いた回数を数え、読めない場合も作れる。
#[derive(Default)]
struct Fake {
    path: Option<(String, bool)>,
    read_fails: bool,
    writes: usize,
    announced: usize,
    files: HashMap<PathBuf, String>,
    shadow: Option<String>,
    /// 写している間に、ほかのソフトが PATH をこの値に変える。
    path_during_copy: Option<(String, bool)>,
    /// このファイルは消せない（使用中）。
    locked: Option<PathBuf>,
    /// 何回目の PATH の読み取りから読めなくなるか（1 から数える）。
    read_fails_from: Option<usize>,
    reads: std::cell::Cell<usize>,
    /// PATH に書けない。
    write_fails: bool,
    /// このファイルには書けない。
    write_locked: Option<PathBuf>,
    /// 書きかけの写しが残っている。
    partial_copy: bool,
    /// 写しに失敗して、書きかけが残る。
    copy_fails: bool,
    /// その書きかけの写しは消せない（使用中）。
    partial_locked: bool,
    /// ファイルに書いた回数。
    file_writes: usize,
}

impl Env for Fake {
    fn read_path(&self) -> Result<(String, bool), String> {
        self.reads.set(self.reads.get() + 1);
        if self.read_fails || self.read_fails_from.is_some_and(|n| self.reads.get() >= n) {
            return Err("read".into());
        }
        Ok(self.path.clone().unwrap_or((String::new(), true)))
    }
    fn write_path(&mut self, value: &str, expand: bool) -> Result<(), String> {
        if self.write_fails {
            return Err("write".into());
        }
        self.writes += 1;
        self.path = Some((value.to_string(), expand));
        Ok(())
    }
    fn announce(&mut self) {
        self.announced += 1;
    }
    fn read_file(&self, path: &Path) -> Option<String> {
        self.files.get(path).cloned()
    }
    fn exists(&self, path: &Path) -> bool {
        self.files.contains_key(path)
    }
    fn write_file(&mut self, path: &Path, text: &str) -> Result<(), String> {
        if self.write_locked.as_deref() == Some(path) {
            return Err("write".into());
        }
        self.file_writes += 1;
        self.files.insert(path.to_path_buf(), text.to_string());
        Ok(())
    }
    fn remove_file(&mut self, path: &Path) -> Result<(), String> {
        if self.locked.as_deref() == Some(path) {
            return Err("remove".into());
        }
        self.files.remove(path);
        Ok(())
    }
    fn copy_file(&mut self, from: &Path, to: &Path) -> Result<(), String> {
        let body = self.files.get(from).cloned().ok_or("write")?;
        if self.copy_fails {
            self.partial_copy = true;
            return Err("write".into());
        }
        self.files.insert(to.to_path_buf(), body);
        if let Some(changed) = self.path_during_copy.take() {
            self.path = Some(changed);
        }
        Ok(())
    }
    fn clear_partial_copy(&mut self, _to: &Path) -> Result<(), String> {
        if self.partial_copy && self.partial_locked {
            return Err("remove".into());
        }
        self.partial_copy = false;
        Ok(())
    }
    /// 偽物では中身そのものを目印にする（同じ大きさで中身だけ違う更新も見分けられるかを試すため）。
    fn stamp(&self, path: &Path) -> Option<String> {
        self.files.get(path).cloned()
    }
    fn shadowed_by(&self, _dir: &str) -> Option<String> {
        self.shadow.clone()
    }
}

fn places() -> Places {
    Places {
        bin: PathBuf::from(r"C:\Users\foo\AppData\Local\jp.unilinks.unicrew\bin"),
        state: PathBuf::from(r"C:\Users\foo\AppData\Local\jp.unilinks.unicrew"),
        exe: r"D:\Apps\UNICREW\unicrew.exe".into(),
    }
}
const BIN: &str = r"C:\Users\foo\AppData\Local\jp.unilinks.unicrew\bin";
const EXE: &str = r"D:\Apps\UNICREW\unicrew.exe";

/// 本物の UNICREW（中身は短い文字で代用）がある状態。
fn with_app(mut env: Fake) -> Fake {
    env.files.insert(PathBuf::from(EXE), "UNICREW 0.7.1".into());
    env
}
fn app() -> Fake {
    with_app(Fake::default())
}

#[test]
fn open_folder_argument_is_exact_and_fresh() {
    let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let now: u128 = 1_800_000_000_000;
    let at = |ms: u128| v(&["unicrew.exe", "--open-folder", r"D:\work", "--sent-at", &ms.to_string()]);
    let ok = |ms: u128| Some((r"D:\work".to_string(), ms));
    assert_eq!(requested_folder(&at(now), now), ok(now));
    assert_eq!(requested_folder(&at(now - 600_000), now), ok(now - 600_000), "起動が遅くても10分までは開く");
    assert_eq!(requested_folder(&at(now + 60_000), now), ok(now + 60_000), "時計が少し戻されても落とさない");
    // ずっと前の依頼（引数を残したままの起動し直し）は開かない。
    assert_eq!(requested_folder(&at(now - 600_001), now), None);
    assert_eq!(requested_folder(&at(now + 600_001), now), None);
    for bad in [
        v(&["unicrew.exe"]),
        v(&["unicrew.exe", "--open-folder"]),
        v(&["unicrew.exe", "--open-folder", r"D:\work"]),
        v(&["unicrew.exe", "--open-folder", "", "--sent-at", &now.to_string()]),
        v(&["unicrew.exe", "--open-folder", r"D:\a", "--sent-at", "soon"]),
        v(&["unicrew.exe", "--open-folder", r"D:\a", "--sent-at", &now.to_string(), "extra"]),
        v(&["unicrew.exe", "--open-folder", r"D:\a", "extra", &now.to_string()]),
        v(&["unicrew.exe", "--unicrew-chat-tools"]),
        v(&["unicrew.exe", r"D:\work"]),
    ] {
        assert_eq!(requested_folder(&bad, now), None, "{bad:?}");
    }
}

#[test]
fn path_edits_keep_other_entries() {
    assert_eq!(path_with("", BIN), Some(BIN.into()));
    assert_eq!(path_with(r"%USERPROFILE%\bin;C:\x", BIN), Some(format!(r"%USERPROFILE%\bin;C:\x;{BIN}")));
    assert_eq!(path_with(r"C:\x;", BIN), Some(format!(r"C:\x;{BIN};")));
    // 足して外すと、元の文字列にそのまま戻る。
    for raw in ["", r"C:\x", r"C:\x;", r"%A%;;C:\y;"] {
        assert_eq!(path_without(&path_with(raw, BIN).unwrap(), BIN).as_deref(), Some(raw), "{raw:?}");
    }
    // 大文字小文字・末尾の区切りの違いは同じ項目とみなし、二重に足さない。
    assert_eq!(path_with(&format!(r"C:\x;{}\", BIN.to_uppercase()), BIN), None);
    assert_eq!(path_without(&format!(r"%A%;{BIN};C:\y"), BIN), Some(r"%A%;C:\y".into()));
    assert_eq!(path_without(r"C:\x;;C:\y", BIN), None);
    // 空の項目は、自分の項目と取り違えない。
    assert_eq!(path_without(&format!(r"C:\x;;{BIN}"), BIN), Some(r"C:\x;".into()));
}

#[test]
fn target_marks_only_unicrew_launchers() {
    let text = target_text(r"D:\Apps\UNI 100%\unicrew.exe", "12-34");
    assert_eq!(target_of(&text), Some(r"D:\Apps\UNI 100%\unicrew.exe"));
    assert_eq!(target_of(&text.replace('\n', "\r\n")), Some(r"D:\Apps\UNI 100%\unicrew.exe"));
    assert_eq!(copied_stamp(&text.replace('\n', "\r\n")), Some("12-34"));
    assert_eq!(copied_stamp(&target_text(r"D:\u.exe", "")), None, "写し終えたか分からない");
    assert_eq!(copied_stamp("other\nD:\\u.exe\n12-34\n"), None);
    assert_eq!(target_of("D:\\other.exe\n"), None);
    assert_eq!(target_of(&format!("{MARKER}\n")), None);
    assert_eq!(target_of(""), None);
}

/// 端末から受け取った引数を、cmd を通さずそのまま絶対の場所にして渡す（「&」などでコマンドが分かれない）。
#[test]
fn shim_passes_any_folder_name_as_one_folder() {
    let os = |v: &[&str]| v.iter().map(std::ffi::OsString::from).collect::<Vec<_>>();
    let root = tempfile::tempdir().unwrap();
    let base = root.path().to_path_buf();
    assert_eq!(shim_request(&[], &base), Ok(Shim::Front));
    for name in ["plain", "with space", "a&b", "x&whoami", "x^y", "100%x", "%PATH%", "bang!", "p(1)", "a,b", "a=b", "a;b", "日本語"] {
        let folder = base.join(name);
        std::fs::create_dir(&folder).unwrap();
        let got = |arg: &str| match shim_request(&os(&[arg]), &base) {
            Ok(Shim::Open(f)) => PathBuf::from(f),
            other => panic!("{name}: {other:?}"),
        };
        assert_eq!(got(name), folder, "{name}");
        assert_eq!(got(&format!("{name}{}", std::path::MAIN_SEPARATOR)), folder, "{name} trailing");
        assert_eq!(got(&folder.to_string_lossy()), folder, "{name} absolute");
        // Windows では ".." もここで解き、'C:\x\' の「\"」が引用符として読まれた名残の「"」も外す。
        if cfg!(windows) {
            assert_eq!(got(&format!("{name}\"")), folder, "{name} stray quote");
            // 引用符の名残は「\」に戻す（ドライブ直下の「C:"」を、今いるフォルダの「C:」にしないため）。
            assert_eq!(
                shim_request(&os(&[&format!("{}\"", folder.display())]), &base),
                Ok(Shim::Open(std::ffi::OsString::from(format!("{}\\", folder.display())))),
                "{name} absolute stray quote"
            );
            assert_eq!(got(&format!(r".\{name}\..\{name}")), folder, "{name} dots");
        }
    }
    assert_eq!(shim_request(&os(&["."]), &base.join("plain")), Ok(Shim::Open(base.join("plain").into_os_string())));
    assert_eq!(shim_request(&os(&["no-such"]), &base), Err("notfolder"));
    std::fs::write(base.join("file.txt"), "x").unwrap();
    assert_eq!(shim_request(&os(&["file.txt"]), &base), Err("notfolder"));
    assert_eq!(shim_request(&os(&[""]), &base), Err("usage"));
    if cfg!(windows) {
        // 「"C:\"」は「C:"」で届く。今いるフォルダ（C: のドライブ相対）にせず、ドライブの直下として渡す（アプリが開けない場所と知らせる）。
        let drive: String = base.to_string_lossy().chars().take(2).collect();
        assert_eq!(shim_request(&os(&[&format!("{drive}\"")]), &base), Ok(Shim::Open(std::ffi::OsString::from(format!("{drive}\\")))));
        assert_eq!(shim_request(&os(&["\""]), &base), Err("usage"), "引用符だけ");
    }
    assert_eq!(shim_request(&os(&["plain", "plain"]), &base), Err("usage"));
}

#[test]
fn opened_reports_folders_that_cannot_be_opened() {
    let now = now_ms();
    let argv = |f: &str| vec!["unicrew.exe".to_string(), OPEN_FLAG.to_string(), f.to_string(), SENT_FLAG.to_string(), now.to_string()];
    assert_eq!(opened(&["unicrew.exe".to_string()], now), None);
    let missing = r"C:\no-such-folder-for-unicrew-test\x";
    assert_eq!(opened(&argv(missing), now), Some((Opened { folder: missing.into(), ok: false }, now)));
    assert_eq!(opened(&argv(r"\\server\share"), now), Some((Opened { folder: r"\\server\share".into(), ok: false }, now)));
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().to_string_lossy().into_owned();
    assert_eq!(opened(&argv(&real), now + 3_600_000), None, "古い依頼は開かない");
    let got = opened(&argv(&real), now).unwrap().0;
    if cfg!(windows) {
        assert!(got.ok, "{got:?}");
        assert_eq!(got.folder.to_lowercase().trim_end_matches(['\\', '/']), real.replace('/', "\\").to_lowercase().trim_end_matches('\\'));
    }
}

#[test]
fn install_adds_once_and_marks_ownership() {
    let p = places();
    let mut env = with_app(Fake { path: Some((r"%USERPROFILE%\x".into(), true)), ..Default::default() });
    let status = install(&mut env, &p).unwrap();
    assert!(status.installed && !status.stale);
    assert_eq!(env.files[&p.launcher()], "UNICREW 0.7.1");
    assert_eq!(target_of(&env.files[&p.target()]), Some(EXE));
    assert_eq!(copied_stamp(&env.files[&p.target()]), Some("UNICREW 0.7.1"));
    assert_eq!(env.path, Some((format!(r"%USERPROFILE%\x;{BIN}"), true)));
    assert_eq!((env.writes, env.announced), (1, 1));
    assert!(env.exists(&p.state.join(OWNED)) && !env.exists(&p.state.join(PENDING)));
    // 2回目は PATH を書かない。
    install(&mut env, &p).unwrap();
    assert_eq!(env.writes, 1);
    // 種類（展開しない形）を保つ。
    let mut plain = with_app(Fake { path: Some((r"C:\x".into(), false)), ..Default::default() });
    install(&mut plain, &p).unwrap();
    assert_eq!(plain.path.as_ref().map(|v| v.1), Some(false));
}

/// 写している間にほかのソフトが PATH を変えても、その変更を古い値で消さない。
#[test]
fn path_changed_during_copy_is_kept() {
    let p = places();
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), ..Default::default() });
    env.path_during_copy = Some((r"C:\x;C:\new-tool".into(), true));
    install(&mut env, &p).unwrap();
    assert_eq!(env.path, Some((format!(r"C:\x;C:\new-tool;{BIN}"), true)));
}

/// 写しが使用中で消せなかったときは、何も変えない（「入っています」のまま、もう一度「外す」を押せる）。
#[test]
fn remove_that_fails_can_be_retried() {
    let p = places();
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), ..Default::default() });
    install(&mut env, &p).unwrap();
    env.locked = Some(p.launcher());
    assert!(remove(&mut env, &p).is_err());
    let still = status(&env, &p);
    assert!(still.installed, "{still:?}");
    assert_eq!(env.path, Some((format!(r"C:\x;{BIN}"), true)));
    env.locked = None;
    assert!(!remove(&mut env, &p).unwrap().installed);
    assert_eq!(env.path, Some((r"C:\x".into(), true)));
}

/// 「入れる」が PATH を変える前に止まったら、初めて置いた写しと印を片付ける（「何も変えませんでした」の通りにする）。
#[test]
fn install_that_stops_before_path_leaves_nothing() {
    let p = places();
    // 写した後の読み直しで読めない。
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), read_fails_from: Some(2), ..Default::default() });
    assert_eq!(install(&mut env, &p).unwrap_err(), "read");
    assert!(!env.exists(&p.launcher()) && !env.exists(&p.target()) && !env.exists(&p.pending()));
    assert_eq!(env.writes, 0);
    env.read_fails_from = None;
    let s = status(&env, &p);
    assert!(!s.installed && !s.leftover, "{s:?}");
    // 片付けで写しを消せないときは印も残す（印の無い写しは UNICREW の物と分からず、画面から片付けられない）。
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), write_fails: true, ..Default::default() });
    env.locked = Some(p.launcher());
    assert_eq!(install(&mut env, &p).unwrap_err(), "write");
    assert!(env.exists(&p.launcher()) && env.exists(&p.target()));
    env.write_fails = false;
    let s = status(&env, &p);
    assert!(!s.installed && !s.leftover, "写しと印がそろっていれば「入れる」で足し直せる: {s:?}");
    install(&mut env, &p).unwrap();
    assert!(status(&env, &p).installed);
    // 写しの途中で止まり印だけ残っているときは、残っている物として出し、失敗したら印も片付ける。
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), ..Default::default() });
    env.files.insert(p.target(), target_text(EXE, ""));
    assert!(status(&env, &p).leftover);
    env.read_fails_from = Some(env.reads.get() + 2);
    assert_eq!(install(&mut env, &p).unwrap_err(), "read");
    assert!(!env.exists(&p.launcher()) && !env.exists(&p.target()));
    // PATH に書けない。
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), write_fails: true, ..Default::default() });
    assert_eq!(install(&mut env, &p).unwrap_err(), "write");
    assert!(!env.exists(&p.launcher()) && !env.exists(&p.target()) && !env.exists(&p.pending()));
    assert!(!status(&env, &p).leftover);
}

/// 「外す」が写しを消した後で止まったら「途中まで」と返し、残った物は leftover に出る。もう一度「外す」で片付く。
#[test]
fn remove_that_stops_partway_can_be_finished() {
    let p = places();
    for stop in ["target", "read", "write"] {
        let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), ..Default::default() });
        install(&mut env, &p).unwrap();
        match stop {
            "target" => env.locked = Some(p.target()),
            "read" => env.read_fails_from = Some(env.reads.get() + 2),
            _ => env.write_fails = true,
        }
        let err = remove(&mut env, &p).unwrap_err();
        assert!(err.starts_with("partial: "), "{stop}: {err}");
        assert!(!env.exists(&p.launcher()), "{stop}");
        env.locked = None;
        env.read_fails_from = None;
        env.write_fails = false;
        let left = status(&env, &p);
        assert!(!left.installed && left.leftover, "{stop}: {left:?}");
        let done = remove(&mut env, &p).unwrap();
        assert!(!done.installed && !done.leftover, "{stop}: {done:?}");
        assert_eq!(env.path, Some((r"C:\x".into(), true)), "{stop}");
        assert!(!env.exists(&p.target()) && !env.exists(&p.owned()) && !env.exists(&p.pending()), "{stop}");
    }
}

/// 印を書けない・消せないときも、PATH と印が食い違わない（足した項目は必ず自分の物と分かり、「外す」で片付く）。
#[test]
fn marker_failures_keep_path_and_markers_consistent() {
    let p = places();
    // 「足しかけた」印を書けない：PATH は変えず、置いた物も片付ける。
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), write_locked: Some(p.pending()), ..Default::default() });
    assert_eq!(install(&mut env, &p).unwrap_err(), "write");
    assert_eq!(env.writes, 0);
    assert!(!env.exists(&p.launcher()) && !env.exists(&p.target()));
    // 足した後の印を書けない：「足しかけた」印が残り、入っている扱い。外すと PATH から外れて印も消える。
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), write_locked: Some(p.owned()), ..Default::default() });
    assert!(install(&mut env, &p).unwrap().installed);
    assert!(env.exists(&p.pending()));
    env.write_locked = None;
    let done = remove(&mut env, &p).unwrap();
    assert!(!done.installed && !done.leftover, "{done:?}");
    assert_eq!(env.path, Some((r"C:\x".into(), true)));
    assert!(!env.exists(&p.pending()));
    // 外すときに印を消せない：途中までと知らせ、残った物として出す。もう一度外すと片付く。
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), ..Default::default() });
    install(&mut env, &p).unwrap();
    env.locked = Some(p.owned());
    assert!(remove(&mut env, &p).unwrap_err().starts_with("partial: "));
    assert_eq!(env.path, Some((r"C:\x".into(), true)));
    env.locked = None;
    assert!(status(&env, &p).leftover);
    let done = remove(&mut env, &p).unwrap();
    assert!(!done.installed && !done.leftover && !env.exists(&p.owned()), "{done:?}");
}

/// PATH に書けない状態が続いても、残った自分の写しは「外す」で片付く（PATH には触れない）。ほかの unicrew.exe は決して消さない。
#[test]
fn copy_without_path_entry_can_be_removed() {
    let p = places();
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), write_fails: true, ..Default::default() });
    env.locked = Some(p.launcher());
    assert!(install(&mut env, &p).is_err());
    env.locked = None;
    // 画面はこの target を見て「外す」も出す。
    let s = status(&env, &p);
    assert!(!s.installed && !s.leftover && s.target == EXE, "{s:?}");
    let done = remove(&mut env, &p).unwrap();
    assert!(done.target.is_empty() && !env.exists(&p.launcher()) && !env.exists(&p.target()), "{done:?}");
    // 入れた後に PATH の項目だけ消され、PATH に書けないときも片付く。
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), ..Default::default() });
    install(&mut env, &p).unwrap();
    env.path = Some((r"C:\x".into(), true));
    env.write_fails = true;
    let done = remove(&mut env, &p).unwrap();
    assert!(done.target.is_empty() && !done.leftover && !env.exists(&p.launcher()), "{done:?}");
    // UNICREW の物でない unicrew.exe は、入れる・外すのどちらでも消さない。
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), ..Default::default() });
    env.files.insert(p.launcher(), "someone else".into());
    assert_eq!(install(&mut env, &p).unwrap_err(), "foreign");
    assert!(remove(&mut env, &p).unwrap().target.is_empty());
    assert_eq!(env.read_file(&p.launcher()).as_deref(), Some("someone else"));
}

/// 遅いことがある「別の unicrew」の確認は、速い部分（鍵の下で読む）には入れない。
#[test]
fn slow_lookup_is_separate_from_own_status() {
    let p = places();
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), shadow: Some(r"C:\x\unicrew.exe".into()), ..Default::default() });
    install(&mut env, &p).unwrap();
    let own = own_status(&env, &p);
    assert!(own.installed && own.shadowed_by.is_none());
    assert_eq!(with_shadow(&env, &p, own).shadowed_by.as_deref(), Some(r"C:\x\unicrew.exe"));
}

/// ほかのソフトが PATH から項目だけを消したときは「途中で止まった」とは言わず、「入れる」で足し直せる。
#[test]
fn path_entry_removed_by_someone_else_can_be_added_again() {
    let p = places();
    let mut env = with_app(Fake { path: Some((r"C:\x".into(), true)), ..Default::default() });
    install(&mut env, &p).unwrap();
    env.path = Some((r"C:\x".into(), true));
    let s = status(&env, &p);
    assert!(!s.installed && !s.leftover, "{s:?}");
    assert!(install(&mut env, &p).unwrap().installed);
    assert_eq!(env.path, Some((format!(r"C:\x;{BIN}"), true)));
}

#[test]
fn unreadable_path_is_never_written() {
    let p = places();
    let mut env = with_app(Fake { read_fails: true, ..Default::default() });
    assert!(install(&mut env, &p).is_err());
    assert_eq!(env.writes, 0);
    assert_eq!(env.files.len(), 1, "写しも印も置かない");
    env.files.insert(p.state.join(OWNED), BIN.into());
    assert!(remove(&mut env, &p).is_err());
    assert_eq!(env.writes, 0);
}

#[test]
fn foreign_launcher_and_bad_folder_are_refused() {
    let p = places();
    let mut env = app();
    env.files.insert(p.launcher(), "someone else's unicrew".into());
    assert_eq!(install(&mut env, &p).unwrap_err(), "foreign");
    assert_eq!(env.writes, 0);
    assert_eq!(env.files[&p.launcher()], "someone else's unicrew");
    assert!(!env.exists(&p.target()));
    // 写しに失敗しても PATH は書かない。本体が戻れば、もう一度押して置き直せる。
    let mut broken = Fake::default();
    assert_eq!(install(&mut broken, &p).unwrap_err(), "write");
    assert_eq!(broken.writes, 0);
    assert!(!status(&broken, &p).installed);
    broken.files.insert(PathBuf::from(EXE), "UNICREW 0.7.1".into());
    assert!(install(&mut broken, &p).unwrap().installed);
    let mut semi = places();
    semi.bin = PathBuf::from(r"C:\a;b\bin");
    assert_eq!(install(&mut app(), &semi).unwrap_err(), "semicolon");
}

#[test]
fn remove_takes_back_only_what_was_added() {
    let p = places();
    // 本人が自分で足していた場合：印が無いので PATH は残す。
    let mut own = with_app(Fake { path: Some((format!(r"C:\x;{BIN}"), true)), ..Default::default() });
    install(&mut own, &p).unwrap();
    assert_eq!(own.writes, 0);
    remove(&mut own, &p).unwrap();
    assert_eq!(own.path, Some((format!(r"C:\x;{BIN}"), true)));
    assert!(!own.exists(&p.launcher()) && !own.exists(&p.target()));
    // UNICREW が足した場合：自分の項目だけ外し、ほかは1文字も変えない。
    let before = r"%USERPROFILE%\.local\bin;C:\tools;".to_string();
    let mut env = with_app(Fake { path: Some((before.clone(), true)), ..Default::default() });
    install(&mut env, &p).unwrap();
    let status = remove(&mut env, &p).unwrap();
    assert!(!status.installed);
    assert_eq!(env.path, Some((before, true)));
    assert_eq!(env.files.keys().collect::<Vec<_>>(), vec![&PathBuf::from(EXE)], "本物の UNICREW 以外は残さない");
    // 途中で止まった（足しかけた印だけある）ときも外せる。
    let mut half = Fake { path: Some((format!(r"C:\x;{BIN}"), true)), ..Default::default() };
    half.files.insert(p.state.join(PENDING), BIN.into());
    remove(&mut half, &p).unwrap();
    assert_eq!(half.path, Some((r"C:\x".into(), true)));
    // ほかの人の同名ファイルは消さない。
    let mut foreign = Fake::default();
    foreign.files.insert(p.launcher(), "echo mine".into());
    remove(&mut foreign, &p).unwrap();
    assert!(foreign.exists(&p.launcher()));
}

#[test]
fn moved_app_is_reported_and_refreshed() {
    let mut p = places();
    let mut env = app();
    install(&mut env, &p).unwrap();
    // 本体を新しくした（同じ場所・中身が変わった）：起動のときに写しを作り直す。
    env.files.insert(PathBuf::from(EXE), "UNICREW 0.7.10 (new)".into());
    assert!(!status(&env, &p).stale);
    refresh(&mut env, &p).unwrap();
    assert_eq!(env.files[&p.launcher()], "UNICREW 0.7.10 (new)");
    // 大きさが同じでも、中身が変われば写し直す。
    env.files.insert(PathBuf::from(EXE), "UNICREW 0.7.11 (new)".into());
    refresh(&mut env, &p).unwrap();
    assert_eq!(env.files[&p.launcher()], "UNICREW 0.7.11 (new)");
    // 写しが途中で消えた・止まった（目印が空）ときも写し直す。
    env.files.insert(p.target(), target_text(EXE, ""));
    env.files.insert(p.launcher(), "half".into());
    refresh(&mut env, &p).unwrap();
    assert_eq!(env.files[&p.launcher()], "UNICREW 0.7.11 (new)");
    // 本体の場所が変わった：知らせて、起動のときに印と写しを今の場所に合わせる。
    p.exe = r"E:\UNICREW\unicrew.exe".into();
    env.files.insert(PathBuf::from(&p.exe), "UNICREW moved".into());
    // 前の場所にまだ UNICREW があるとき（2つ入っている）は、起動のたびに取り合わないよう触らない。
    assert!(status(&env, &p).stale);
    refresh(&mut env, &p).unwrap();
    assert_eq!(target_of(&env.files[&p.target()]), Some(EXE));
    assert_eq!(env.files[&p.launcher()], "UNICREW 0.7.11 (new)");
    // 前の場所から消えたとき（動かした）は、今の場所に合わせる。
    env.files.remove(&PathBuf::from(EXE));
    refresh(&mut env, &p).unwrap();
    assert!(!status(&env, &p).stale);
    assert_eq!(target_of(&env.files[&p.target()]), Some(r"E:\UNICREW\unicrew.exe"));
    assert_eq!(env.files[&p.launcher()], "UNICREW moved");
    // 「入れる」を押せば、2つ入っていても今の場所に合わせる。
    env.files.insert(PathBuf::from(EXE), "UNICREW 0.7.11 (new)".into());
    let mut back = places();
    install(&mut env, &back).unwrap();
    assert_eq!(target_of(&env.files[&p.target()]), Some(EXE));
    back.exe = EXE.into();
    assert!(!status(&env, &back).stale);
    assert_eq!(status(&env, &back).target, EXE);
    assert!(status(&env, &back).target_found);
    // 印の先の UNICREW が消えている：別の場所を開く、ではなく「場所が変わった」と知らせる。
    env.files.remove(&PathBuf::from(EXE));
    let moved = status(&env, &p);
    assert!(moved.stale && !moved.target_found);
    let mut foreign = app();
    foreign.files.insert(p.launcher(), "echo mine".into());
    refresh(&mut foreign, &p).unwrap();
    assert_eq!(foreign.files[&p.launcher()], "echo mine");
    assert!(!foreign.exists(&p.target()));
    env.shadow = Some(r"C:\old\unicrew.exe".into());
    assert_eq!(status(&env, &p).shadowed_by.as_deref(), Some(r"C:\old\unicrew.exe"));
}

/// 本物の UNICREW に渡す文字列は、Windows の決まりどおりに1つずつの引数へ戻る形にする。
#[test]
fn command_line_keeps_each_argument_whole() {
    let os = |v: &[&str]| v.iter().map(std::ffi::OsString::from).collect::<Vec<_>>();
    assert_eq!(command_line(&os(&[r"C:\a\u.exe", "--open-folder", r"D:\", "--sent-at", "1"])), r"C:\a\u.exe --open-folder D:\ --sent-at 1");
    assert_eq!(command_line(&os(&[r"C:\Program Files\u.exe", r"D:\with space\"])), r#""C:\Program Files\u.exe" "D:\with space\\""#);
    assert_eq!(command_line(&os(&["x", r"a&b", "100%x", "日本語"])), "x a&b 100%x 日本語");
    assert_eq!(command_line(&os(&["x", r#"a\"b"#, ""])), r#"x "a\\\"b" """#);
}

/// アプリの更新や再起動の仕組みが同じ引数で起動し直しても、同じ依頼は2回開かない。
#[test]
fn the_same_request_opens_only_once() {
    let dir = tempfile::tempdir().unwrap();
    let now: u128 = 1_800_000_000_000;
    let (a, b) = (r"D:\a", r"D:\b");
    assert!(first_use(dir.path(), now, a, now));
    assert!(!first_use(dir.path(), now, a, now + 1), "同じ依頼の2回目");
    assert!(first_use(dir.path(), now, b, now + 1), "同じミリ秒でも、別のフォルダなら別の依頼");
    // A を開き、続けて B を開いたあと、最初の起動の引数（A）で起動し直されても A は開かない。
    assert!(first_use(dir.path(), now + 60_000, b, now + 60_000));
    assert!(!first_use(dir.path(), now, a, now + 300_000), "間に別の依頼があっても2回目は開かない");
    assert!(!first_use(dir.path(), now + 60_000, b, now + 300_000));
    // 時間の幅を大きく過ぎた記録は捨てる（ファイルが増え続けない）。フォルダ名そのものは書かない。
    assert!(first_use(dir.path(), now + 3_000_000, a, now + 3_000_000));
    let kept = std::fs::read_to_string(dir.path().join(LAST_REQUEST)).unwrap();
    assert_eq!(kept.lines().count(), 1, "{kept}");
    assert!(!kept.contains("D:"), "{kept}");
    // 起動し直したときにフォルダが消えていても、同じ引数なら同じ依頼として扱う（整える前の文字で見分ける）。
    let work = tempfile::tempdir().unwrap();
    let folder = work.path().join("proj");
    std::fs::create_dir(&folder).unwrap();
    let asked = format!("{}{}", folder.display(), std::path::MAIN_SEPARATOR);
    let t = now_ms();
    let argv = vec!["unicrew.exe".to_string(), OPEN_FLAG.to_string(), asked, SENT_FLAG.to_string(), t.to_string()];
    let state = tempfile::tempdir().unwrap();
    // 開けるかどうか（ok）は Windows のフォルダでだけ確かめる。見分けはどこでも同じ。
    assert!(accept_in(Some(state.path()), &argv, t).is_some_and(|o| o.ok || !cfg!(windows)));
    std::fs::remove_dir(&folder).unwrap();
    assert_eq!(accept_in(Some(state.path()), &argv, t + 1_000), None, "消えた後の起動し直し");
    // 覚えられない場所でも、落とさずに開く。
    let file = tempfile::NamedTempFile::new().unwrap();
    assert!(first_use(&file.path().join("under-a-file"), 5, a, 5));
    note(dir.path(), "test line");
    assert!(std::fs::read_to_string(dir.path().join(LOG)).unwrap().contains("test line"));
}

#[test]
fn terminal_messages_tell_what_to_do() {
    let moved = shim_text(true, "moved", r"D:\Apps\UNICREW\unicrew.exe", BIN);
    assert!(moved.contains(r"D:\Apps\UNICREW\unicrew.exe") && moved.contains(BIN) && moved.contains("PATH"), "{moved}");
    assert!(shim_text(false, "moved", "a", BIN).contains(BIN));
    assert!(shim_text(true, "notfolder", "日本語", "").contains("日本語"));
    assert!(shim_text(false, "start", "Access is denied.", "").contains("Access is denied."));
    for key in ["moved", "usage", "name", "notfolder", "env", "start"] {
        for ja in [true, false] {
            let text = shim_text(ja, key, "x", "y");
            assert!(!text.is_empty() && !text.contains("Claude Code"), "{key}");
        }
    }
}

/// 写しの途中で止まった残りは、次に写すときに片付ける。
#[test]
fn interrupted_copies_are_cleaned_up() {
    let tmp = tempfile::tempdir().unwrap();
    let from = tmp.path().join("app.exe");
    std::fs::write(&from, b"MZ new").unwrap();
    let bin = tmp.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(bin.join(".unicrew.exe.99999.tmp"), b"half").unwrap();
    std::fs::write(bin.join("keep.tmp"), b"other").unwrap();
    copy_atomic(&from, &bin.join("unicrew.exe")).unwrap();
    assert_eq!(std::fs::read(bin.join("unicrew.exe")).unwrap(), b"MZ new");
    let mut left: Vec<String> = std::fs::read_dir(&bin).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    left.sort();
    assert_eq!(left, vec!["keep.tmp".to_string(), "unicrew.exe".to_string()]);
}

/// ふだんの環境変数を作れないときは起動しない（何も渡さずに起動すると、端末の環境変数がそのまま渡る）。
#[cfg(windows)]
#[test]
fn shim_refuses_to_start_without_the_user_environment() {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    let refused = |token: HANDLE| user_environment(token).err().map(|e| e.to_string());
    assert_eq!(refused(std::ptr::null_mut()), Some(NO_ENV.to_string()), "印が無い");
    assert_eq!(refused(0x1234usize as HANDLE), Some(NO_ENV.to_string()), "壊れた印");
    let mut token: HANDLE = std::ptr::null_mut();
    assert_ne!(unsafe { OpenProcessToken(GetCurrentProcess(), 0x0008 | 0x0002 | 0x0004, &mut token) }, 0);
    assert!(user_environment(token).is_ok(), "自分の印なら作れる");
    unsafe { CloseHandle(token) };
}

/// 本物のレジストリの読み書きを、試験用の鍵の下で確かめる（利用者の PATH には触れない）。
#[cfg(windows)]
#[test]
fn registry_round_trip_on_a_test_key() {
    use super::windows_env::{delete_test_key, Registry};
    let base = format!(r"Software\UNICREW-test-{}", std::process::id());
    let mut reg = Registry { subkey: format!(r"{base}\Environment") };
    assert_eq!(reg.read_path().unwrap(), (String::new(), true));
    let tmp = tempfile::tempdir().unwrap();
    let exe = tmp.path().join("app").join("unicrew.exe");
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    std::fs::write(&exe, b"MZ fake app").unwrap();
    let p = Places { bin: tmp.path().join("bin"), state: tmp.path().to_path_buf(), exe: exe.to_string_lossy().into_owned() };
    reg.write_path(r"%USERPROFILE%\x;C:\日本語", true).unwrap();
    install(&mut reg, &p).unwrap();
    let (after, expand) = reg.read_path().unwrap();
    assert!(expand);
    assert_eq!(after, format!(r"%USERPROFILE%\x;C:\日本語;{}", p.bin.display()));
    assert_eq!(std::fs::read(p.launcher()).unwrap(), b"MZ fake app");
    assert!(std::fs::read_to_string(p.target()).unwrap().contains(MARKER));
    assert!(std::fs::read_dir(&p.bin).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().ends_with(".tmp")));
    // 本物の目印：大きさが同じでも、更新時刻が違えば別の値になる（同じ大きさの更新を見逃さない）。
    let same = tmp.path().join("app").join("same-size.exe");
    std::fs::write(&same, b"MZ fake app").unwrap();
    let f = std::fs::File::options().write(true).open(&same).unwrap();
    f.set_modified(std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000)).unwrap();
    drop(f);
    let g = std::fs::File::options().write(true).open(&exe).unwrap();
    g.set_modified(std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_800_000_000)).unwrap();
    drop(g);
    assert_ne!(reg.stamp(&same), reg.stamp(&exe));
    assert!(reg.stamp(&same).is_some());
    remove(&mut reg, &p).unwrap();
    assert_eq!(reg.read_path().unwrap(), (r"%USERPROFILE%\x;C:\日本語".into(), true));
    assert!(!p.launcher().exists() && !p.target().exists());
    delete_test_key(&base);
}

/// 写している途中で止まった後の「外す」は、書きかけの写しも片付ける。起動のたびの写し直しは、同じ印なら書き直さない。
#[test]
fn half_copied_file_is_cleaned_and_same_marker_is_not_rewritten() {
    let p = places();
    let mut env = app();
    env.files.insert(p.target(), target_text(EXE, ""));
    env.partial_copy = true;
    assert!(status(&env, &p).leftover);
    // 書きかけの写しを消せない間は「途中まで」と知らせ、印を残す（画面の「外す」でもう一度片付けられる）。
    env.partial_locked = true;
    assert_eq!(remove(&mut env, &p), Err("partial: remove".into()));
    assert!(status(&env, &p).leftover && env.files.contains_key(&p.target()), "片付ける手がかりが消えた");
    env.partial_locked = false;
    let done = remove(&mut env, &p).unwrap();
    assert!(!done.installed && !done.leftover && !env.partial_copy, "書きかけの写しが残った");

    // 「入れる」が写しの途中で失敗し、書きかけも消せないときは、印を残して「外す」で片付けられるようにする。
    let mut env = Fake { copy_fails: true, partial_locked: true, ..app() };
    assert_eq!(install(&mut env, &p), Err("write".into()));
    assert!(env.partial_copy && status(&env, &p).leftover, "片付ける手がかりが消えた");
    env.partial_locked = false;
    assert!(!remove(&mut env, &p).unwrap().leftover && !env.partial_copy);
    // 書きかけを消せれば、印も残さない。
    let mut env = Fake { copy_fails: true, ..app() };
    assert_eq!(install(&mut env, &p), Err("write".into()));
    assert!(!env.partial_copy && !env.files.contains_key(&p.target()));

    let mut env = app();
    install(&mut env, &p).unwrap();
    let before = env.file_writes;
    refresh(&mut env, &p).unwrap();
    refresh(&mut env, &p).unwrap();
    assert_eq!(env.file_writes, before, "変わっていない印を書き直した");
    env.files.insert(PathBuf::from(EXE), "UNICREW 0.7.2".into());
    refresh(&mut env, &p).unwrap();
    assert!(env.file_writes > before && env.files[&p.launcher()] == "UNICREW 0.7.2");
}

/// 本物のファイルでも、書きかけの写しだけを消し、ほかの名前のファイルは残す。
#[cfg(windows)]
#[test]
fn only_half_copied_files_are_cleaned_on_disk() {
    use super::windows_env::Registry;
    let tmp = tempfile::tempdir().unwrap();
    let to = tmp.path().join("unicrew.exe");
    for n in [".unicrew.exe.1234.tmp", ".unicrew.exe.5.tmp", ".unicrew.exe.9.tmp", "unicrew.exe", "note.tmp", ".unicrew.target.1.tmp", ".unicrew.exe.backup.tmp", ".unicrew.exe..tmp"] {
        std::fs::write(tmp.path().join(n), b"x").unwrap();
    }
    // 別のソフトが消させない形で開いている間は、消せなかったことを返し、ほかの書きかけは消す。
    use std::os::windows::fs::OpenOptionsExt;
    let held = std::fs::OpenOptions::new().read(true).share_mode(1).open(tmp.path().join(".unicrew.exe.5.tmp")).unwrap();
    assert!(Registry::user().clear_partial_copy(&to).is_err());
    // フォルダの中は名前の順に返るので、つかんでいる物の前と後の両方を確かめる。
    let there = |n: &str| tmp.path().join(format!(".unicrew.exe.{n}.tmp")).exists();
    assert_eq!((there("1234"), there("5"), there("9")), (false, true, false));
    drop(held);
    Registry::user().clear_partial_copy(&to).unwrap();
    Registry::user().clear_partial_copy(&tmp.path().join("none").join("unicrew.exe")).unwrap();
    let mut left: Vec<String> = std::fs::read_dir(tmp.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    left.sort();
    assert_eq!(left, [".unicrew.exe..tmp", ".unicrew.exe.backup.tmp", ".unicrew.target.1.tmp", "note.tmp", "unicrew.exe"]);
}
