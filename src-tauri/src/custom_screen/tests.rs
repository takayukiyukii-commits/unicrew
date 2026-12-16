use super::*;
use std::fs;

const V: &str = "1.2.3";

struct Place {
    _dir: tempfile::TempDir,
    from: PathBuf,
    root: PathBuf,
}

fn mark(version: &str) -> String {
    format!(r#"{{"format":1,"version":"{version}"}}"#)
}

/// 組み立てた画面の見本。
fn sample() -> Place {
    let dir = tempfile::tempdir().unwrap();
    let (from, root) = (dir.path().join("out"), dir.path().join("data").join(DIR));
    fs::create_dir_all(from.join("_next/static")).unwrap();
    fs::write(from.join("index.html"), "<!doctype html><script src=\"/_next/static/a.js\"></script>mine").unwrap();
    fs::write(from.join("_next/static/a.js"), "let a = 1").unwrap();
    fs::write(from.join(MARK), mark(V)).unwrap();
    Place { _dir: dir, from, root }
}

impl Place {
    fn staging(&self) -> PathBuf {
        self.root.join(STAGING)
    }
    fn inspect(&self) -> Result<BTreeMap<String, FileMark>, Reject> {
        inspect_and_copy(&self.from, &self.staging(), V, &LIMITS)
    }
    fn add(&self) -> Record {
        let files = self.inspect().unwrap();
        let record = Record { format: FORMAT, app_version: V.into(), english: false, source: "D:/out".into(), digest: digest(&files), files, noticed: false };
        commit(&self.root, &self.staging(), &record).unwrap();
        record
    }
    fn copy(&self, record: &Record) -> PathBuf {
        self.root.join(&record.digest)
    }
    fn loaded(&self, record: &Record) -> Loaded {
        Loaded::new(self.root.parent().unwrap(), record.clone())
    }
}

#[cfg(windows)]
fn junction(link: &Path, to: &Path) {
    let done = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(link).arg(to).output().unwrap();
    assert!(done.status.success());
}
#[cfg(unix)]
fn junction(link: &Path, to: &Path) {
    std::os::unix::fs::symlink(to, link).unwrap();
}

#[test]
fn a_chosen_screen_is_copied_and_offered_next_time() {
    let p = sample();
    let record = p.add();
    assert!(is_digest(&record.digest));
    assert_eq!(record.files.keys().collect::<Vec<_>>(), ["/_next/static/a.js", "/index.html", "/unicrew-screen.json"]);
    assert!(!p.staging().exists());
    // 選んだフォルダを後から変えても消しても、使うのは写し。
    fs::remove_dir_all(&p.from).unwrap();
    assert_eq!(before_open(&p.root, V), Ok(Start::Ask(record.clone())));
    assert_eq!(p.loaded(&record).get("/_next/static/a.js").unwrap(), b"let a = 1");
    assert_eq!(status_of(&p.root, false, V), Status { supported: true, active: false, saved: "ready", source: "D:/out".into() });
}

#[test]
fn only_a_build_of_the_same_version_is_accepted() {
    let p = sample();
    for other in ["1.2.30", "1.2", "1.2.3-beta", "0.9.0"] {
        fs::write(p.from.join(MARK), mark(other)).unwrap();
        assert_eq!(p.inspect(), Err(Reject::OtherVersion(other.into())));
    }
    for bad in ["", "{}", r#"{"format":2,"version":"1.2.3"}"#, r#"{"format":1,"version":""}"#, r#"{"format":1,"version":"<b>古い</b>"}"#] {
        fs::write(p.from.join(MARK), bad).unwrap();
        assert_eq!(p.inspect(), Err(Reject::BadMark), "{bad}");
    }
    fs::remove_file(p.from.join(MARK)).unwrap();
    assert_eq!(p.inspect(), Err(Reject::BadMark));
    fs::remove_file(p.from.join("index.html")).unwrap();
    assert_eq!(p.inspect(), Err(Reject::NoIndex));
}

#[test]
fn links_are_refused_anywhere() {
    let p = sample();
    let outside = p.from.parent().unwrap().join("private");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("key.txt"), "secret").unwrap();
    let link = p.from.join("_next").join("linked");
    junction(&link, &outside);
    assert_eq!(p.inspect(), Err(Reject::Link));
    fs::remove_dir(&link).or_else(|_| fs::remove_file(&link)).unwrap();
    assert!(p.inspect().is_ok());
    // 選んだフォルダ自身がリンクのときも断る。
    let whole = p.from.parent().unwrap().join("whole");
    junction(&whole, &p.from);
    assert_eq!(inspect_and_copy(&whole, &p.staging(), V, &LIMITS), Err(Reject::Link));
    assert_eq!(fs::read_to_string(outside.join("key.txt")).unwrap(), "secret");
}

#[test]
fn html_that_runs_a_script_from_another_site_is_refused() {
    let p = sample();
    for html in [
        r#"<script src="https://cdn.example.com/a.js"></script>"#,
        r#"<SCRIPT defer SRC = '//cdn.example.com/a.js'></SCRIPT>"#,
        "<script\n type=module src=http://localhost:3000/a.js></script>",
        r#"<head><base href="https://example.com/"></head>"#,
    ] {
        fs::write(p.from.join("editor.html"), html).unwrap();
        assert_eq!(p.inspect(), Err(Reject::Outside), "{html}");
    }
    // 自分の中の台本・外へのリンク・文の中の住所は通す。
    let fine = r#"<script src="/_next/a.js" async></script><a href="https://example.com/">x</a><script data-src="//x">const a = "https://example.com//";</script>"#;
    fs::write(p.from.join("editor.html"), fine).unwrap();
    assert!(p.inspect().is_ok());
}

#[test]
fn count_and_size_limits_hold_at_the_edge() {
    let p = sample();
    let sizes: Vec<u64> = p.inspect().unwrap().values().map(|f| f.size).collect();
    let (largest, total) = (*sizes.iter().max().unwrap(), sizes.iter().sum());
    let check = |files, file, total| inspect_and_copy(&p.from, &p.staging(), V, &Limits { files, file, total }).map(|_| ());
    assert_eq!(check(3, largest, total), Ok(()));
    assert_eq!(check(2, largest, total), Err(Reject::TooMany));
    assert_eq!(check(3, largest - 1, total), Err(Reject::TooBig));
    assert_eq!(check(3, largest, total - 1), Err(Reject::TooBig));
}

#[test]
fn only_names_in_the_record_are_served() {
    let p = sample();
    let record = p.add();
    fs::write(p.root.join("outside.txt"), "outside").unwrap();
    fs::write(p.copy(&record).join("added.js"), "added").unwrap();
    let screen = p.loaded(&record);
    for name in ["/../outside.txt", "/%2e%2e/outside.txt", "/added.js", "/", "", "index.html", "/_next", "/_next/static/../static/a.js", "/INDEX.HTML"] {
        assert_eq!(screen.get(name), None, "{name}");
    }
    for name in ["/../x", "/a/./b", "//x", "/C:/x", "/a\\..\\x", "x"] {
        assert_eq!(place(Path::new("base"), name), None, "{name}");
    }
}

struct Normal;
impl Assets<Wry> for Normal {
    fn get(&self, _: &AssetKey) -> Option<Cow<'_, [u8]>> {
        Some(Cow::Borrowed(b"normal"))
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::once((Cow::Borrowed("/normal"), Cow::Borrowed(&b"normal"[..]))))
    }
    fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

#[test]
fn the_two_screens_never_mix() {
    let p = sample();
    let record = p.add();
    let slot: &'static OnceLock<Loaded> = Box::leak(Box::new(OnceLock::new()));
    let screen = Screen { bundled: Box::new(Normal), custom: slot };
    assert_eq!(screen.get(&"index.html".into()).unwrap().as_ref(), b"normal");
    assert!(slot.set(p.loaded(&record)).is_ok());
    assert!(screen.get(&"index.html".into()).unwrap().ends_with(b"mine"));
    assert!(screen.get(&"missing.js".into()).is_none());
    assert_eq!(screen.iter().count(), 3);
    // 開いている途中で書き換わった物も返さない。
    fs::write(p.copy(&record).join("_next/static/a.js"), "let a = 2").unwrap();
    assert!(screen.get(&"_next/static/a.js".into()).is_none());
    assert!(fs::read_to_string(p.root.parent().unwrap().join("cli-command.log")).unwrap().contains("a.js no longer matches"));
}

#[test]
fn a_changed_copy_is_not_used_and_the_reason_is_told_once() {
    type Break = fn(&Path);
    let breaks: [Break; 3] = [
        |copy| fs::write(copy.join("_next/static/a.js"), "let a = 2").unwrap(),
        |copy| fs::remove_file(copy.join("_next/static/a.js")).unwrap(),
        |copy| fs::remove_dir_all(copy).unwrap(),
    ];
    for change in breaks {
        let p = sample();
        let record = p.add();
        change(&p.copy(&record));
        assert_eq!(before_open(&p.root, V), Ok(Start::Tell(Reject::Changed, false)));
        assert_eq!(before_open(&p.root, V), Ok(Start::Skip));
        assert_eq!(status_of(&p.root, false, V).saved, "stale");
        // 選び直すと、また聞く。
        let again = p.add();
        assert_eq!(before_open(&p.root, V), Ok(Start::Ask(again)));
    }
}

#[test]
fn an_update_goes_back_to_the_normal_screen() {
    let p = sample();
    let record = p.add();
    for newer in ["1.2.30", "1.3.0"] {
        assert_eq!(verify(&p.root, &record, newer), Err(Reject::OtherVersion(V.into())));
    }
    assert_eq!(status_of(&p.root, false, "1.2.4").saved, "stale");
    assert_eq!(before_open(&p.root, "1.2.4"), Ok(Start::Tell(Reject::OtherVersion(V.into()), false)));
    assert_eq!(before_open(&p.root, "1.2.4"), Ok(Start::Skip));
    // 元の版に戻したら、また聞く。次に版が変わったときも、また知らせる。
    assert_eq!(before_open(&p.root, V), Ok(Start::Ask(record)));
    assert!(matches!(before_open(&p.root, "1.2.4"), Ok(Start::Tell(..))));
}

#[test]
fn a_record_that_does_not_match_itself_is_not_used() {
    let p = sample();
    let good = p.add();
    let edits: [fn(&mut Record); 4] = [
        |r| r.format = 2,
        |r| r.digest = "0".repeat(64),
        |r| r.digest = "../out".into(),
        |r| {
            r.files.remove(INDEX);
            r.digest = digest(&r.files);
        },
    ];
    for edit in edits {
        let mut record = good.clone();
        edit(&mut record);
        assert_eq!(verify(&p.root, &record, V), Err(Reject::Changed));
    }
    fs::write(p.root.join(RECORD), "{").unwrap();
    assert_eq!(before_open(&p.root, V), Err(Reject::Unreadable));
    assert!(p.copy(&good).exists());
}

#[test]
fn anything_but_the_risky_button_means_the_normal_screen() {
    let mine = "自分の画面で開く";
    assert!(agreed(Some(mine), mine));
    for other in [None, Some("元の画面で開く"), Some("Open my screen"), Some("")] {
        assert!(!agreed(other, mine), "{other:?}");
    }
}

#[test]
fn a_failed_or_cancelled_choice_keeps_the_previous_screen() {
    let p = sample();
    let before = p.add();
    fs::write(p.from.join("_next/static/a.js"), "let a = 3").unwrap();
    // 写しただけ（「やめる」を押した）では何も変わらない。
    let files = p.inspect().unwrap();
    assert_eq!(load(&p.root), Ok(Some(before.clone())));
    // 記録を書けないときも、前の写しは残る。
    let next = Record { digest: digest(&files), files, ..before.clone() };
    fs::rename(p.root.join(RECORD), p.root.join("keep")).unwrap();
    fs::create_dir(p.root.join(RECORD)).unwrap();
    assert_eq!(commit(&p.root, &p.staging(), &next), Err(Reject::Unreadable));
    fs::remove_dir(p.root.join(RECORD)).unwrap();
    fs::rename(p.root.join("keep"), p.root.join(RECORD)).unwrap();
    assert_eq!(before_open(&p.root, V), Ok(Start::Ask(before.clone())));
    assert!(!p.copy(&next).exists(), "使わない写しは次に開いたときに片付く");
    // 調べている途中で断ったときも同じ。
    fs::write(p.from.join(MARK), "{}").unwrap();
    assert!(p.inspect().is_err());
    assert_eq!(before_open(&p.root, V), Ok(Start::Ask(before)));
}

#[test]
fn removing_deletes_only_our_copies() {
    let p = sample();
    let record = p.add();
    let old = p.root.join("a".repeat(64));
    let others = [p.root.join("notes"), p.root.join("g".repeat(64)), p.root.join("b".repeat(63))];
    for dir in others.iter().chain([&old]) {
        fs::create_dir(dir).unwrap();
        fs::write(dir.join("x"), "x").unwrap();
    }
    // 写しの名前をしたリンクは、たどって消さない。
    junction(&p.root.join("c".repeat(64)), &p.from);
    // 開いている途中なら、その写しは残す。
    forget(&p.root, Some(&record.digest)).unwrap();
    assert!(p.copy(&record).exists() && !old.exists() && !p.root.join(RECORD).exists());
    assert_eq!(status_of(&p.root, true, V).saved, "none");
    // 次に開いたときに片付き、聞かれない。
    assert_eq!(before_open(&p.root, V), Ok(Start::Skip));
    assert!(!p.copy(&record).exists());
    assert!(others.iter().all(|dir| dir.join("x").exists()));
    assert!(p.from.join("index.html").exists());
    forget(&p.root, None).unwrap();
}

#[test]
fn the_place_for_copies_cannot_be_chosen() {
    let p = sample();
    let record = p.add();
    assert!(overlaps(&p.copy(&record), &p.root));
    assert!(overlaps(&p.root, &p.root));
    assert!(overlaps(p.root.parent().unwrap(), &p.root));
    assert!(!overlaps(&p.from, &p.root));
}

/// 差し出し口ごと差し替える（conversation_window_tests.rs の窓の試験で使う）。
#[allow(dead_code)]
pub fn swap(context: &mut tauri::Context<Wry>, state: &Path, normal: Vec<(&'static str, String)>, own: Option<Vec<(&'static str, String)>>) {
    struct Fixed(Vec<(&'static str, String)>);
    impl Assets<Wry> for Fixed {
        fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
            self.0.iter().find(|(name, _)| key.as_ref() == format!("/{name}")).map(|(_, body)| Cow::Borrowed(body.as_bytes()))
        }
        fn iter(&self) -> Box<AssetsIter<'_>> {
            Box::new(std::iter::empty())
        }
        fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
            Box::new(std::iter::empty())
        }
    }
    let slot: &'static OnceLock<Loaded> = Box::leak(Box::new(OnceLock::new()));
    if let Some(own) = own {
        let from = state.join("out");
        fs::create_dir_all(&from).unwrap();
        for (name, body) in own {
            fs::write(from.join(name), body).unwrap();
        }
        fs::write(from.join(MARK), mark(V)).unwrap();
        let root = state.join(DIR);
        let files = inspect_and_copy(&from, &root.join(STAGING), V, &LIMITS).unwrap();
        let record = Record { format: FORMAT, app_version: V.into(), english: false, source: String::new(), digest: digest(&files), files, noticed: false };
        commit(&root, &root.join(STAGING), &record).unwrap();
        assert!(slot.set(Loaded::new(state, record)).is_ok());
    }
    context.set_assets(Box::new(Fixed(normal)));
    wrap(context, slot);
}

/// 実際に組み立てた out を、本番と同じ決まりで調べる。
/// `UNICREW_SCREEN_OUT=<out の場所> cargo test --lib custom_screen -- --ignored real_build`
#[test]
#[ignore = "npm run build:screen で作った out が要る"]
fn real_build() {
    let from = PathBuf::from(std::env::var("UNICREW_SCREEN_OUT").expect("UNICREW_SCREEN_OUT"));
    let dir = tempfile::tempdir().unwrap();
    let began = std::time::Instant::now();
    let files = inspect_and_copy(&from, &dir.path().join(STAGING), VERSION, &LIMITS).unwrap();
    let copied = began.elapsed();
    let bytes: u64 = files.values().map(|f| f.size).sum();
    let count = files.len();
    let record = Record { format: FORMAT, app_version: VERSION.into(), english: false, source: String::new(), digest: digest(&files), files, noticed: false };
    commit(dir.path(), &dir.path().join(STAGING), &record).unwrap();
    let began = std::time::Instant::now();
    verify(dir.path(), &record, VERSION).unwrap();
    println!("{count} files, {bytes} bytes, copy {copied:?}, verify {:?}", began.elapsed());
}
