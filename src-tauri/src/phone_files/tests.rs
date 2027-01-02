use super::*;

const A: &str = "0a1b2c3d-0000-4000-8000-00000000000a";
const B: &str = "0a1b2c3d-0000-4000-8000-00000000000b";

fn ids(list: &[&str]) -> Vec<String> {
    list.iter().map(|id| id.to_string()).collect()
}

fn read(root: &Path, chat: &str, name: &str) -> Vec<u8> {
    fs::read(root.join(chat).join(name)).unwrap()
}

fn age(path: &Path, days: u64) {
    File::options().write(true).open(path).unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(days * 24 * 60 * 60)).unwrap();
}

/// 続きでない一片は何も変えず、端末が送り直す所を返す。線が切れて同じ一片が2回届いても、中身はずれない。
#[test]
fn pieces_join_in_order() {
    let (dir, files) = (tempfile::tempdir().unwrap(), PhoneFiles::default());
    let put = |at, data: &[u8]| files.put(dir.path(), A, "見積書.pdf", 10, at, data);
    assert_eq!(put(4, b"5678"), Ok(0), "PC を開き直したあとの続き");
    assert_eq!(put(0, b"1234"), Ok(4));
    assert_eq!(put(0, b"1234"), Ok(4), "同じ一片がもう一度届いた");
    assert_eq!(put(8, b"90"), Ok(4), "間が抜けている");
    assert_eq!(files.place(dir.path(), "chat", &ids(&[A])), Err("files"), "送り終えていない");
    assert_eq!(put(4, b"5678"), Ok(8));
    assert_eq!(put(8, b"90"), Ok(10));
    assert_eq!(put(8, b"90"), Ok(10));
    assert_eq!(folder(dir.path(), "chat"), None);
    assert_eq!(files.place(dir.path(), "chat", &ids(&[A])), Ok(vec!["見積書.pdf".into()]));
    assert_eq!(read(dir.path(), "chat", "見積書.pdf"), b"1234567890");
    assert_eq!(folder(dir.path(), "chat"), Some(dir.path().join("chat")));
}

#[test]
fn refuses_what_does_not_fit() {
    let (dir, files) = (tempfile::tempdir().unwrap(), PhoneFiles::default());
    let put = |id: &str, name: &str, size, at, data: &[u8]| files.put(dir.path(), id, name, size, at, data);
    for id in ["", "../../../../../../../../../../etc/x", "0A1B2C3D-0000-4000-8000-00000000000A"] {
        assert_eq!(put(id, "a.txt", 2, 0, b"ab"), Err("bad"));
    }
    assert_eq!(put(A, " ", 2, 0, b"ab"), Err("bad"));
    assert_eq!(put(A, "a.txt", 2, 0, b""), Err("bad"));
    assert_eq!(put(A, "a.txt", 2, 1, b"ab"), Err("bad"), "決めた大きさを超える");
    assert_eq!(put(A, "a.txt", u64::MAX, u64::MAX, b"ab"), Err("bad"));
    assert_eq!(put(A, "a.txt", MAX_FILE, 0, &vec![0; MAX_PIECE + 1]), Err("bad"));
    assert_eq!(put(A, "a.txt", MAX_FILE + 1, 0, b"ab"), Err("too_big"));
    assert_eq!(put(A, "a.txt", 4, 0, b"ab"), Ok(2));
    assert_eq!(put(A, "b.txt", 4, 2, b"cd"), Err("bad"), "途中で別の資料になった");
    assert_eq!(put(A, "a.txt", 5, 2, b"cd"), Err("bad"));
    assert!(!dir.path().parent().unwrap().join("etc").exists());
    for (chat, list) in [("../x", ids(&[A])), ("", ids(&[A])), (DRAFTS, ids(&[A])), ("chat", vec![]), ("chat", ids(&[A, A]))] {
        assert_eq!(files.place(dir.path(), chat, &list), Err("bad"));
    }
}

/// 一度に送れるのは8件まで。送り終えた別々の資料でも、9件は受けない。
#[test]
fn takes_eight_at_a_time() {
    let (dir, files) = (tempfile::tempdir().unwrap(), PhoneFiles::default());
    let list: Vec<_> = (0..9).map(|i| format!("0a1b2c3d-0000-4000-8000-{i:012}")).collect();
    for id in &list {
        assert_eq!(files.put(dir.path(), id, "a.txt", 1, 0, b"a"), Ok(1));
    }
    assert_eq!(files.place(dir.path(), "chat", &list), Err("bad"));
    assert_eq!(files.place(dir.path(), "chat", &list[..8]).map(|names| names.len()), Ok(8));
}

/// 1日に何十件送っても止まらない。付けたまま頼まれなかった物がたまったときは、いちばん古い物から手放す。
#[test]
fn many_in_a_day() {
    let (dir, files) = (tempfile::tempdir().unwrap(), PhoneFiles::default());
    let id = |i: usize| format!("0a1b2c3d-0000-4000-8000-{i:012}");
    let put = |i: usize, size| files.put(dir.path(), &id(i), "a.txt", size, 0, b"a");
    for i in 0..MAX_DRAFTS * 2 {
        assert_eq!(put(i, 1), Ok(1));
        files.place(dir.path(), "chat", &[id(i)]).unwrap();
    }
    for i in 1000..1000 + MAX_DRAFTS {
        assert_eq!(put(i, 2), Ok(1));
    }
    files.0.lock().unwrap().get_mut(&id(1005)).unwrap().at -= Duration::from_secs(60);
    assert_eq!(put(2000, 2), Ok(1));
    assert_eq!(files.put(dir.path(), &id(1005), "a.txt", 2, 1, b"b"), Ok(0), "いちばん古い物は、初めから送り直す");
    assert!(!dir.path().join(DRAFTS).join(id(1005)).exists());
    assert_eq!(files.put(dir.path(), &id(1006), "a.txt", 2, 1, b"b"), Ok(2));
}

/// iPhone の写真はどれも image.jpg で届く。前の物を上書きしない。
#[test]
fn same_names_stay_apart() {
    let (dir, files) = (tempfile::tempdir().unwrap(), PhoneFiles::default());
    files.put(dir.path(), A, "image.jpg", 1, 0, b"1").unwrap();
    files.put(dir.path(), B, "image.jpg", 1, 0, b"2").unwrap();
    assert_eq!(files.place(dir.path(), "chat", &ids(&[A, B])), Ok(vec!["image.jpg".into(), "image (2).jpg".into()]));
    assert_eq!((read(dir.path(), "chat", "image.jpg"), read(dir.path(), "chat", "image (2).jpg")), (b"1".to_vec(), b"2".to_vec()));
    // 返事が届かずに同じ依頼がもう一度来ても、同じ名前を返して増やさない
    assert_eq!(files.place(dir.path(), "chat", &ids(&[B])), Ok(vec!["image (2).jpg".into()]));
    assert_eq!(fs::read_dir(dir.path().join("chat")).unwrap().count(), 2);
}

/// 新しい会話が断られると、次は別の番号の会話で届く。
#[test]
fn a_refused_chat_leaves_nothing_behind() {
    let (dir, files) = (tempfile::tempdir().unwrap(), PhoneFiles::default());
    files.put(dir.path(), A, "a.txt", 1, 0, b"1").unwrap();
    files.place(dir.path(), "first", &ids(&[A])).unwrap();
    assert_eq!(files.place(dir.path(), "second", &ids(&[A])), Ok(vec!["a.txt".into()]));
    assert_eq!(read(dir.path(), "second", "a.txt"), b"1");
    assert!(!dir.path().join("first").exists());
}

#[test]
fn names_are_safe_on_every_system() {
    for (name, safe) in [
        ("見積書 2026.pdf", "見積書 2026.pdf"),
        ("../../secret.txt", ".._.._secret.txt"),
        ("C:\\work\\a.txt", "C__work_a.txt"),
        ("a\u{202e}fdp.exe", "afdp.exe"),
        ("a\nb\u{200b}.md", "ab.md"),
        ("CON", "_CON"),
        ("com1.tar.gz", "_com1.tar.gz"),
        ("end. . ", "end"),
        ("...", "file"),
        ("\u{200b}", "file"),
        (".env", ".env"),
        ("what?*.csv", "what__.csv"),
    ] {
        assert_eq!(safe_name(name), safe, "{name:?}");
    }
    let long = safe_name(&format!("{}.xlsx", "資".repeat(200)));
    assert!(long.ends_with("資.xlsx") && long.chars().count() == 65, "{long}");
}

#[test]
fn old_files_go_first() {
    let (dir, files) = (tempfile::tempdir().unwrap(), PhoneFiles::default());
    let big = |chat: &str, name: &str, days| {
        let path = dir.path().join(chat).join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        File::create(&path).unwrap().set_len(KEEP_BYTES / 2).unwrap();
        age(&path, days);
        path
    };
    let empty = |path: &Path| path.metadata().unwrap().len() == 0;
    let (month, older, newer) = (big("one", "month.bin", 31), big("one", "older.bin", 3), big("two", "newer.bin", 2));
    let half = dir.path().join(DRAFTS).join(B);
    fs::create_dir_all(half.parent().unwrap()).unwrap();
    fs::write(&half, b"x").unwrap();
    age(&half, 2);
    tidy(dir.path(), SystemTime::now(), &[]);
    assert!(empty(&month), "30日を過ぎた物");
    assert!(!half.exists() && !half.parent().unwrap().exists(), "送りかけのまま1日たった物");
    assert!(!empty(&older) && !empty(&newer), "合計がちょうど上限");
    // 1つ足すと上限を超える。まだ頼んでいなくても、受け取った時に、いちばん古い物から消す
    files.put(dir.path(), A, "now.txt", 1, 0, b"1").unwrap();
    assert!(empty(&older) && !empty(&newer));
    files.place(dir.path(), "two", &ids(&[A])).unwrap();
    assert_eq!(read(dir.path(), "two", "now.txt"), b"1");
    assert_eq!(folder(dir.path(), "one"), None, "中身のある資料が無い会話");
}

/// 片付けたあとに同じ名前の別の資料が届いても、前の依頼の「（添付：見積書.pdf）」は、新しい資料を指さない。
#[test]
fn a_cleaned_name_is_not_used_again() {
    let (dir, files) = (tempfile::tempdir().unwrap(), PhoneFiles::default());
    files.put(dir.path(), A, "見積書.pdf", 3, 0, b"old").unwrap();
    files.place(dir.path(), "chat", &ids(&[A])).unwrap();
    age(&dir.path().join("chat/見積書.pdf"), 31);
    files.put(dir.path(), B, "見積書.pdf", 3, 0, b"new").unwrap();
    assert_eq!(read(dir.path(), "chat", "見積書.pdf"), b"", "期限の過ぎた中身");
    assert_eq!(files.place(dir.path(), "chat", &ids(&[B])), Ok(vec!["見積書 (2).pdf".into()]));
    assert_eq!(read(dir.path(), "chat", "見積書 (2).pdf"), b"new");
    assert_eq!(files.place(dir.path(), "chat", &ids(&[A])), Err("files"), "片付けた資料は渡せない");
}

/// 片付けた物・会話ごと消した物を、端末に「届いている」と答え続けない。初めから送り直せば渡せる。
#[test]
fn a_lost_file_can_be_sent_again() {
    let (dir, files) = (tempfile::tempdir().unwrap(), PhoneFiles::default());
    let put = |id: &str| files.put(dir.path(), id, "a.txt", 1, 0, b"1");
    put(A).unwrap();
    age(&dir.path().join(DRAFTS).join(A), 2);
    put(B).unwrap();
    assert_eq!(files.place(dir.path(), "chat", &ids(&[A])), Err("files"));
    assert_eq!((put(A), files.put(dir.path(), A, "a.txt", 1, 0, b"1")), (Ok(1), Ok(1)));
    assert_eq!(files.place(dir.path(), "chat", &ids(&[A])), Ok(vec!["a.txt".into()]));
    fs::remove_dir_all(dir.path().join("chat")).unwrap();
    assert_eq!(files.place(dir.path(), "next", &ids(&[A])), Err("files"));
    put(A).unwrap();
    assert_eq!(files.place(dir.path(), "next", &ids(&[A])), Ok(vec!["a.txt".into()]));
}

/// ほかのアプリが開いていて消せない資料は、名前を返して番号を控え、閉じたあとで消す。ほかの会話の資料には触らない。
#[cfg(windows)]
#[test]
fn a_file_in_use_goes_once_it_is_closed() {
    use std::os::windows::fs::OpenOptionsExt;
    let (dir, files) = (tempfile::tempdir().unwrap(), PhoneFiles::default());
    let root = dir.path();
    for (id, chat, name) in [(A, "gone", "見積書.pdf"), (B, "other", "写真.jpg")] {
        files.put(root, id, name, 1, 0, b"1").unwrap();
        files.place(root, chat, &ids(&[id])).unwrap();
    }
    fs::write(root.join("gone/メモ.txt"), b"2").unwrap();
    let open = || OpenOptions::new().read(true).share_mode(1).open(root.join("gone/見積書.pdf")).unwrap();
    let used = open();
    assert_eq!(discard(root, "gone"), ["見積書.pdf"], "開いていない資料は、すぐに消える");
    assert!(!clear_gone(root), "まだ開いている");
    tidy(root, SystemTime::now(), &[]);
    assert!(root.join(GONE).join("gone").exists(), "期限の片付けは、番号の控えを消さない");
    drop(used);
    // アプリを開き直したあとと同じ。頼りにするのは、置き場に残した番号だけ
    assert!(clear_gone(root));
    assert!(!root.join("gone").exists() && !root.join(GONE).exists());
    assert_eq!(read(root, "other", "写真.jpg"), b"1");
}

/// 消している途中で閉じても、次に開いたときに続きを消す。消した印の無い会話と、置き場の外には触らない。
#[test]
fn an_unfinished_removal_is_finished_later() {
    let (dir, files) = (tempfile::tempdir().unwrap(), PhoneFiles::default());
    let root = dir.path().join("phone-files");
    let make = |chat: &str| {
        fs::create_dir_all(root.join(chat)).unwrap();
        fs::write(root.join(chat).join("a.txt"), b"1").unwrap();
    };
    for chat in ["half", "kept", "../outside"] {
        make(chat);
    }
    assert_eq!(discard(&root, "none"), Vec::<String>::new());
    assert!(!root.join(GONE).exists(), "資料の無い会話は、番号を控えない");
    assert!(clear_gone(&root));
    fs::create_dir_all(root.join(GONE)).unwrap();
    for mark in ["half", "already-empty", "bad name", DRAFTS] {
        fs::write(root.join(GONE).join(mark), b"").unwrap();
    }
    assert!(clear_gone(&root));
    assert!(!root.join("half").exists() && !root.join(GONE).join("half").exists() && !root.join(GONE).join("already-empty").exists());
    assert!(root.join("kept/a.txt").exists() && root.join("../outside/a.txt").exists());
    // 控えた番号の会話に新しく資料が届いたら、その会話は生きている
    fs::write(root.join(GONE).join("kept"), b"").unwrap();
    files.put(&root, A, "b.txt", 1, 0, b"2").unwrap();
    files.place(&root, "kept", &ids(&[A])).unwrap();
    assert!(clear_gone(&root) && root.join("kept/b.txt").exists());
    assert_eq!(files.place(&root, GONE, &ids(&[A])), Err("bad"));
}

#[test]
fn finds_the_chat_of_a_session() {
    assert_eq!(chat_of("office.abc-1.claude.9f"), Some("abc-1"));
    assert_eq!(chat_of("terminal.abc"), None);
}
