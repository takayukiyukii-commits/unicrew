use super::*;
use std::path::Path;

fn literal(q: &str) -> Query {
    Query {
        query: q.into(),
        case_sensitive: false,
        use_regex: false,
        whole_word: false,
    }
}

async fn scan(path: &Path, q: Query) -> Results {
    search(path.to_string_lossy().into_owned(), q, Arc::default())
        .await
        .unwrap()
}

#[tokio::test]
async fn git_lists_tracked_and_new_files_in_scope_but_never_ignored_or_outside() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    crate::git_out(dir, &["init", "-q"]).await.unwrap();
    let folder = dir.join("作業 1");
    fs::create_dir(&folder).unwrap();
    fs::write(folder.join("計画%20.txt"), "proposal\n").unwrap();
    crate::git_out(&folder, &["add", "--", "計画%20.txt"])
        .await
        .unwrap();
    fs::write(
        folder.join("計画%20.txt"),
        "\u{feff}行1\r\n🎨Proposal vs proposal\n",
    )
    .unwrap();
    fs::write(dir.join(".gitignore"), "ignore*\n").unwrap();
    for name in ["new.md", "ignore-me.md", ".env.local", "data.key"] {
        fs::write(folder.join(name), "proposal").unwrap();
    }
    fs::write(dir.join("other.txt"), "proposal").unwrap();
    let initial = crate::git_out(dir, &["status", "--porcelain"])
        .await
        .unwrap();
    let out = scan(&folder, literal("PROPOSAL")).await;
    assert_eq!(
        out.matches
            .iter()
            .map(|hit| hit.path.as_str())
            .collect::<Vec<_>>(),
        ["new.md", "計画%20.txt"]
    );
    let last = &out.matches[1];
    assert_eq!((last.line_number, last.column), (2, 3));
    assert_eq!(
        last.match_ranges,
        [Range { start: 2, end: 10 }, Range { start: 14, end: 22 }]
    );
    assert_eq!(
        initial,
        crate::git_out(dir, &["status", "--porcelain"])
            .await
            .unwrap()
    );
}

#[tokio::test]
async fn plain_folder_limits_hidden_files_binary_nested_repos_and_links() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("test");
    fs::create_dir_all(root.join("子")).unwrap();
    fs::create_dir_all(root.join("inner/.git")).unwrap();
    fs::create_dir_all(root.join("node_modules/m")).unwrap();
    for name in [
        "子/doc.md",
        "子/.env",
        "inner/doc.md",
        "node_modules/m/test.ts",
        ".npmrc",
    ] {
        fs::write(root.join(name), "期限 7月8日").unwrap();
    }
    fs::write(root.join("data"), "期限\0").unwrap();
    let large = fs::File::create(root.join("huge.log")).unwrap();
    large.set_len(FILE_LIMIT + 1).unwrap();
    #[cfg(unix)]
    {
        let target = tmp.path().join("other");
        fs::write(&target, "期限").unwrap();
        std::os::unix::fs::symlink(&target, root.join("outside")).unwrap();
        std::os::unix::fs::symlink(&root, root.join("cycle")).unwrap();
    }
    let result = scan(&root, literal("期限")).await;
    assert_eq!(result.matches.len(), 1);
    assert_eq!(result.matches[0].path, "子/doc.md");
    // バイナリと上限を超えるファイル、入れ子のリポジトリを1件ずつ数える。
    assert_eq!(result.skipped, 3);
    assert_eq!(result.searched, 1);
    assert!(!result.truncated);
    for bad in [
        "..",
        "a/../b",
        "C:/a",
        "/root",
        "a/.git/index",
        "dir\\other",
        "check/.SSH/test",
        "file:key",
        "x/.git-credentials",
    ] {
        assert!(!include(bad), "{bad}");
    }
}

// OneDrive の「オンラインのみ」のファイルは、探しただけでダウンロードを始めない。名前からは見つかる。
#[cfg(windows)]
#[tokio::test]
async fn files_kept_online_are_found_by_name_but_never_opened_by_a_text_search() {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{SetFileAttributesW, FILE_ATTRIBUTE_OFFLINE};
    let tmp = tempfile::tempdir().unwrap();
    for name in ["手元.md", "オンラインのみ.md"] {
        fs::write(tmp.path().join(name), "proposal").unwrap();
    }
    let online = tmp.path().join("オンラインのみ.md");
    let wide: Vec<u16> = online.as_os_str().encode_wide().chain([0]).collect();
    assert_ne!(
        unsafe { SetFileAttributesW(wide.as_ptr(), FILE_ATTRIBUTE_OFFLINE) },
        0
    );
    let found = scan(tmp.path(), literal("proposal")).await;
    let paths: Vec<_> = found.matches.iter().map(|hit| hit.path.as_str()).collect();
    assert_eq!(paths, ["手元.md"]);
    assert_eq!((found.searched, found.skipped), (1, 1));
    let folder = tmp.path().to_string_lossy().into_owned();
    let named = names(folder, "オンライン".into(), Arc::default())
        .await
        .unwrap();
    assert_eq!(named.paths, ["オンラインのみ.md"]);
}

#[tokio::test]
async fn literal_whitespace_case_word_regex_and_invalid_fallback() {
    let tmp = tempfile::tempdir().unwrap();
    fs::write(
        tmp.path().join("A.md"),
        "Alias\nalias_1\nalias-2\nprealias\nalias[\n[2026]\n a   b\n",
    )
    .unwrap();
    let run = |q| scan(tmp.path(), q);
    let mut q = literal("alias");
    assert_eq!(run(q).await.matches.len(), 5);
    q = literal("alias");
    q.whole_word = true;
    q.case_sensitive = true;
    let exact = run(q).await;
    assert_eq!(
        exact
            .matches
            .iter()
            .map(|h| h.line_number)
            .collect::<Vec<_>>(),
        [3, 5]
    );
    let regex = run(Query {
        use_regex: true,
        ..literal(r"^\[\d{4}\]$")
    })
    .await;
    assert_eq!(regex.matches[0].line_number, 6);
    assert!(!regex.regex_fallback);
    let invalid = run(Query {
        use_regex: true,
        ..literal("alias[")
    })
    .await;
    assert!(invalid.regex_fallback);
    assert_eq!(invalid.matches[0].line_number, 5);
    assert_eq!(run(literal(" a   b")).await.matches.len(), 1);
    assert!(run(literal(" a  b")).await.matches.is_empty());
    for bad in ["", "one\ntwo", "\0", &"🎨".repeat(129)] {
        assert!(literal(bad).pattern().is_err());
    }
}

#[tokio::test]
async fn cap_each_file_then_all_and_preserve_column_for_long_lines() {
    let tmp = tempfile::tempdir().unwrap();
    fs::write(
        tmp.path().join("1"),
        format!("{}needle{}", "道".repeat(500), "a".repeat(500)),
    )
    .unwrap();
    let out = scan(tmp.path(), literal("needle")).await;
    let row = &out.matches[0];
    assert_eq!(row.column, 501);
    assert!(row.line_content.starts_with('…') && row.line_content.ends_with('…'));
    assert_eq!(row.match_ranges[0], Range { start: 81, end: 87 });
    for i in 2..9 {
        fs::write(tmp.path().join(i.to_string()), "needle\n".repeat(101)).unwrap();
    }
    let out = scan(tmp.path(), literal("needle")).await;
    assert!(out.truncated);
    assert_eq!(out.matches.len(), MATCHES);
    assert_eq!(
        out.matches.iter().filter(|h| h.path == "2").count(),
        PER_FILE
    );
}

#[tokio::test]
async fn stale_or_other_window_cancellation_never_interrupts_newer_query() {
    let state = SearchState::default();
    let a = state.start("one", "q1").await;
    let b = state.start("two", "q1").await;
    let c = state.start("one", "q2").await;
    state.remove("one", "q1").await;
    assert!(a.load(Ordering::Relaxed));
    assert!(!b.load(Ordering::Relaxed));
    assert!(!c.load(Ordering::Relaxed));
    state.remove("one", "q2").await;
    let tmp = tempfile::tempdir().unwrap();
    let result = search(
        tmp.path().to_string_lossy().into_owned(),
        literal("test"),
        c,
    )
    .await;
    assert_eq!(result.unwrap_err(), CANCELLED);
    assert!(!b.load(Ordering::Relaxed));
    assert!(search("relative".into(), literal("x"), b).await.is_err());
}

#[tokio::test]
async fn cannot_list_git_files_never_falls_back_to_a_full_walk() {
    let tmp = tempfile::tempdir().unwrap();
    fs::write(tmp.path().join(".git"), "not a repository").unwrap();
    fs::write(tmp.path().join("ignored.txt"), "example").unwrap();
    let result = search(
        tmp.path().to_string_lossy().into_owned(),
        literal("example"),
        Arc::default(),
    )
    .await;
    assert_eq!(result.unwrap_err(), "SEARCH_GIT");
}

#[tokio::test]
async fn ignored_repository_is_counted_once_and_long_lines_do_not_hide_later_lines() {
    let tmp = tempfile::tempdir().unwrap();
    let nested = tmp.path().join("other");
    fs::create_dir_all(nested.join(".git")).unwrap();
    fs::write(nested.join("excluded.txt"), "found").unwrap();
    let q = |text| scan(tmp.path(), literal(text));
    let result = q("found").await;
    assert!(result.matches.is_empty());
    assert_eq!((result.skipped, result.searched), (1, 0));
    fs::write(
        tmp.path().join("log"),
        format!("{}found\nfound", "a".repeat(256 * 1024)),
    )
    .unwrap();
    let result = q("found").await;
    assert!(result.truncated);
    assert_eq!(result.matches.len(), 1);
    assert_eq!(result.matches[0].line_number, 2);
}

#[tokio::test]
async fn file_names_include_deep_binary_and_large_files_but_not_their_contents() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path();
    for part in ["docs/sub", "target", ".local", "inner/.git"] {
        fs::create_dir_all(path.join(part)).unwrap();
    }
    for file in [
        "report-last.txt",
        "docs/sub/Report",
        "docs/sub/報告書 1.xlsx",
        "target/report",
        "inner/report",
        ".local/report",
        ".env.report",
        "report.pem",
    ] {
        fs::write(path.join(file), [0, 255]).unwrap();
    }
    fs::write(path.join("note"), "report").unwrap();
    fs::File::create(path.join("myreport.pdf"))
        .unwrap()
        .set_len(FILE_LIMIT + 1)
        .unwrap();
    let folder = path.to_string_lossy().into_owned();
    let found = names(folder.clone(), "report".into(), Arc::default())
        .await
        .unwrap();
    assert_eq!(
        found.paths,
        ["docs/sub/Report", "report-last.txt", "myreport.pdf"]
    );
    let exact = names(folder.clone(), "sub\\報告".into(), Arc::default())
        .await
        .unwrap();
    assert_eq!(exact.paths, ["docs/sub/報告書 1.xlsx"]);
    assert!(!found.truncated);
    assert!(names(folder.clone(), "a".repeat(257), Arc::default())
        .await
        .is_err());
    let stopped = Arc::new(AtomicBool::new(true));
    assert!(matches!(names(folder, "x".into(), stopped).await, Err(e) if e == CANCELLED));
}

#[tokio::test]
async fn file_names_use_git_exclusions_and_keep_better_matches_after_the_limit() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path();
    crate::git_out(path, &["init", "-q"]).await.unwrap();
    fs::write(path.join(".gitignore"), "ignored/\n").unwrap();
    for d in ["ignored", "zzz"] {
        fs::create_dir_all(path.join(d)).unwrap();
        fs::write(path.join(d).join("needle"), "text").unwrap();
    }
    for n in 0..FILE_NAMES + 3 {
        fs::write(path.join(format!("early-{n}-needle")), "").unwrap();
    }
    let found = names(
        path.to_string_lossy().into_owned(),
        "needle".into(),
        Arc::default(),
    )
    .await
    .unwrap();
    assert_eq!(found.paths.len(), FILE_NAMES);
    assert_eq!(found.paths.first().unwrap(), "zzz/needle");
    assert!(found.truncated);
    assert!(!found.paths.iter().any(|p| p.starts_with("ignored/")));
}
