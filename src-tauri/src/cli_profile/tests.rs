use super::*;

fn entry(folder: &Path, provider: &str, name: &str) -> Profile {
    let mut item = Profile {
        id: String::new(),
        nonce: "a".repeat(64),
        provider: provider.into(),
        name: name.into(),
        folder: canonical(folder).unwrap(),
        program: None,
        google: None,
        startup: Vec::new(),
    };
    item.id = item.binding().unwrap();
    item
}

#[test]
fn remember_choices_but_do_not_read_or_remove_any_login_files() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("list");
    let folder = dir.path().join("仕事 1");
    std::fs::create_dir(&folder).unwrap();
    let inside = folder.join("private.txt");
    std::fs::write(&inside, "QA_KEEP_LOCAL").unwrap();
    let p = entry(&folder, "codex", "A");
    manage::add(&file, p.clone()).unwrap();
    assert!(!std::fs::read_to_string(&file)
        .unwrap()
        .contains("QA_KEEP_LOCAL"));
    assert!(lookup(&file, "claude", &p.id).is_err());
    assert!(lookup(&file, "codex", "").is_err());
    assert!(lookup(&file, "codex", &p.id).is_ok());
    assert!(manage::add(&file, entry(&folder, "codex", "B")).is_err());
    assert!(manage::add(&file, entry(dir.path(), "codex", "a")).is_err());
    std::fs::write(&inside, "QA_STILL_HERE").unwrap();
    assert!(lookup(&file, "codex", &p.id).is_ok());
    manage::forget(&file, &p).unwrap();
    assert!(lookup(&file, "codex", &p.id).is_err());
    assert_eq!(std::fs::read_to_string(&inside).unwrap(), "QA_STILL_HERE");
}

#[test]
fn reject_replacement_or_incomplete_registration() {
    let dir = tempfile::tempdir().unwrap();
    let a = dir.path().join("a");
    let b = dir.path().join("b");
    std::fs::create_dir(&a).unwrap();
    let p = entry(&a, "claude", "会話");
    let file = dir.path().join("registry");
    manage::add(&file, p.clone()).unwrap();
    std::fs::rename(&a, &b).unwrap();
    assert!(lookup(&file, "claude", &p.id).is_err());
    let mut q = p.clone();
    q.folder = canonical(&b).unwrap();
    assert!(q.verify().is_err());
    manage::forget(&file, &p).unwrap();
    for data in ["not json", r#"[{"name":"A"}]"#] {
        std::fs::write(&file, data).unwrap();
        assert!(load(&file).is_err());
    }
    for name in [
        "",
        "@subject",
        "\n",
        "A\tB",
        "AB\u{202e}",
        " leading",
        "x/y",
    ] {
        assert!(!label(name))
    }
    assert!(!local(Path::new("relative")));
    assert!(valid_program(
        &b.join(if cfg!(windows) { "codex.exe" } else { "codex" }),
        "codex"
    ));
    assert!(!valid_program(&b.join("tool.exe"), "codex"));
}

#[test]
fn explicit_connection_never_switches_to_another_channel() {
    assert!(check_mode(None, Some("wsl"), "subscription").is_ok());
    assert!(check_mode(Some("id"), None, "subscription").is_ok());
    assert!(check_mode(Some("id"), None, "apikey").is_err());
    assert!(check_mode(Some("id"), Some("wsl"), "subscription").is_err());
}

fn verify_env(p: &Profile) {
    let cmd = crate::build_silent_command(&p.provider);
    let env: std::collections::HashMap<_, _> = cmd.as_std().get_envs().collect();
    let key = if p.provider == "codex" {
        "CODEX_HOME"
    } else {
        "CLAUDE_CONFIG_DIR"
    };
    assert_eq!(
        env.get(std::ffi::OsStr::new(key)),
        Some(&Some(p.folder.as_os_str()))
    );
    for &key in CLEAN {
        if key != "CODEX_HOME" && key != "CLAUDE_CONFIG_DIR" {
            assert_eq!(env.get(std::ffi::OsStr::new(key)), Some(&None));
        }
    }
    assert!(crate::build_silent_command("git")
        .as_std()
        .get_envs()
        .all(|(k, _)| k != key));
}
#[tokio::test]
async fn simultaneous_conversations_keep_distinct_cli_directories() {
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    for provider in ["codex", "claude"] {
        let pa = entry(a.path(), provider, "一");
        let pb = entry(b.path(), provider, "二");
        let left = scope(Some(pa.clone()), async {
            verify_env(&pa);
            tokio::task::yield_now().await;
            verify_env(&pa);
            assert!(
                !tokio::spawn(async { selected("codex") || selected("claude") })
                    .await
                    .unwrap()
            );
        });
        let right = scope(Some(pb.clone()), async {
            verify_env(&pb);
            tokio::task::yield_now().await;
            verify_env(&pb)
        });
        tokio::join!(left, right);
        assert!(!selected(provider));
    }
}

#[tokio::test]
async fn mcp_names_use_only_the_folder_of_the_current_task() {
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let names = |dir: &Path, name: &str| {
        std::fs::write(
            dir.join("config.toml"),
            format!("[mcp_servers.{name}]\ncommand='example'\n"),
        )
        .unwrap();
        let profile = entry(dir, "codex", name);
        scope(
            Some(profile),
            crate::mcp_names::agent_mcp_names("codex".into(), None),
        )
    };
    let (first, second) = tokio::join!(names(a.path(), "alpha"), names(b.path(), "beta"));
    let (first, second) = (first.unwrap(), second.unwrap());
    assert!(first.contains("alpha") && !first.contains("beta"));
    assert!(second.contains("beta") && !second.contains("alpha"));
    assert!(folder("codex").is_none());
}

#[test]
fn options_are_selected_by_id_for_one_provider_and_stay_bound_to_it() {
    use startup::OptionId::*;
    let root = tempfile::tempdir().unwrap();
    let mut p = entry(root.path(), "claude", "例");
    assert!(
        serde_json::from_str::<Profile>(&serde_json::to_string(&p).unwrap())
            .unwrap()
            .verify()
            .is_ok()
    );
    p.startup = vec![NoChrome, NoTelemetry, NoAutoUpdate, NoGitLocks, NoGitPrompt];
    assert!(p.verify().is_err());
    p.id = p.binding().unwrap();
    assert!(p.verify().is_ok());
    assert!(!startup::valid("codex", &p.startup));
    assert!(!startup::valid("antigravity", &[NoGitLocks]));
    assert!(!startup::valid("claude", &[NoChrome, NoChrome]));
    assert!(!startup::valid("claude", &[NoSearch]));
    assert!(startup::valid(
        "codex",
        &[NoSearch, NoAnalytics, NoGitLocks]
    ));
    for invalid in ["--extra", "HOME", "web_search", "noGitPrompt --other"] {
        assert!(serde_json::from_value::<Change>(serde_json::json!({
            "action":"add","provider":"codex","name":"例","custom":false,"startup":[invalid]
        }))
        .is_err());
    }
    assert_eq!(
        startup::describe(&[NoSearch, NoAnalytics, NoGitLocks]),
        "\n-c web_search=\"disabled\"\n-c analytics.enabled=false\nGIT_OPTIONAL_LOCKS=0"
    );
}

#[tokio::test]
async fn launch_options_apply_to_this_conversation_and_no_other_command() {
    use startup::OptionId::*;
    let root = tempfile::tempdir().unwrap();
    for provider in ["claude", "codex"] {
        let mut p = entry(root.path(), provider, "試験");
        p.startup = if provider == "claude" {
            vec![NoChrome, NoAutoUpdate, NoTelemetry, NoGitPrompt]
        } else {
            vec![NoSearch, NoAnalytics, NoGitLocks]
        };
        p.id = p.binding().unwrap();
        scope(Some(p), async {
            let mut cmd = Command::new(provider);
            assert_eq!(cmd.as_std().get_args().count(), 0);
            for other in [
                "git",
                "agy",
                if provider == "codex" {
                    "claude"
                } else {
                    "codex"
                },
            ] {
                conversation_options(other, &mut cmd);
            }
            assert_eq!(
                cmd.as_std().get_args().count() + cmd.as_std().get_envs().count(),
                0
            );
            conversation_options(provider, &mut cmd);
            let args = cmd
                .as_std()
                .get_args()
                .map(|v| v.to_str().unwrap())
                .collect::<Vec<_>>();
            let env = cmd
                .as_std()
                .get_envs()
                .map(|(k, v)| (k.to_str().unwrap(), v.unwrap().to_str().unwrap()))
                .collect::<std::collections::HashMap<_, _>>();
            if provider == "claude" {
                assert_eq!(args, ["--no-chrome"]);
                assert_eq!(env["DISABLE_AUTOUPDATER"], "1");
                assert_eq!(env["DISABLE_TELEMETRY"], "1");
                assert_eq!(env["GIT_TERMINAL_PROMPT"], "0");
            } else {
                assert_eq!(
                    args,
                    [
                        "-c",
                        "web_search=\"disabled\"",
                        "-c",
                        "analytics.enabled=false"
                    ]
                );
                assert_eq!(env["GIT_OPTIONAL_LOCKS"], "0");
            }
        })
        .await;
        let mut other = Command::new(provider);
        conversation_options(provider, &mut other);
        assert_eq!(
            other.as_std().get_envs().count() + other.as_std().get_args().count(),
            0
        );
    }
}
