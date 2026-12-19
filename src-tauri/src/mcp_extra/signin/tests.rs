use super::*;

fn request(provider: &str) -> Request {
    Request {
        provider: provider.into(),
        registered: false,
        action: Action::Login,
        server: Extra {
            kind: Kind::Http,
            name: "uc-all-calendar".into(),
            value: "https://example.test/mcp".into(),
        },
    }
}

#[test]
fn untrusted_fields_and_known_templates_cannot_replace_cli_entries() {
    for provider in ["claude", "codex"] {
        let names = Names::default();
        let mut r = request(provider);
        assert_eq!(r.check(&names), Ok(()));
        for value in [
            "http://127.0.0.1:7777/mcp",
            "https://example.test/mcp?a=1",
            "https://example.test/mcp#section",
            "https://a@example.test/mcp",
            "https://mcp.slack.com/mcp",
            "https://docsmcp.googleapis.com/mcp/v1",
        ] {
            r.server.value = value.into();
            assert_eq!(r.check(&names), Err(INVALID));
        }
        r.registered = true;
        assert_eq!(r.check(&names), Err(CHANGED));
        let mut r = request(provider);
        for name in ["--help", "uc-all-a\n", "argument", "uc-project-x&bad"] {
            r.server.name = name.into();
            assert_eq!(r.check(&names), Err(INVALID));
        }
        let mut r = request(provider);
        let mut names = Names::default();
        names.add(provider, r.server.name.to_uppercase(), false, false);
        assert_eq!(r.check(&names), Err(CHANGED));
        r.server.kind = Kind::Stdio;
        assert_eq!(r.check(&names), Err(INVALID));
    }
    assert!(request("other").check(&Names::default()).is_err());
}

#[test]
fn one_only_in_an_empty_folder() {
    for provider in ["claude", "codex"] {
        for action in [Action::Login, Action::Logout] {
            let mut r = request(provider);
            r.action = action;
            let dir = tempfile::tempdir().unwrap();
            let cmd = r.prepare(dir.path()).unwrap();
            let args = cmd
                .as_std()
                .get_args()
                .map(|s| s.to_str().unwrap())
                .collect::<Vec<_>>();
            let action = if action == Action::Login {
                "login"
            } else {
                "logout"
            };
            assert!(args.ends_with(&["mcp", action, "uc-all-calendar"]));
            assert_eq!(cmd.as_std().get_current_dir(), Some(dir.path()));
            let path = dir.path().join(".mcp.json");
            if provider == "claude" {
                assert_eq!(args[0], "--settings");
                assert_eq!(
                    serde_json::from_str::<serde_json::Value>(args[1]).unwrap(),
                    json!({"enabledMcpjsonServers":["uc-all-calendar"]})
                );
                assert_eq!(
                    serde_json::from_slice::<serde_json::Value>(&std::fs::read(&path).unwrap())
                        .unwrap(),
                    json!({"mcpServers":{"uc-all-calendar":{"type":"http","url":"https://example.test/mcp"}}})
                );
                assert!(r.prepare(dir.path()).is_err());
            } else {
                assert!(!path.exists());
                assert!(args.iter().any(|s| s.contains("keyring")));
                assert!(args
                    .iter()
                    .any(|s| s.contains("mcp_servers.uc-all-calendar=")
                        && s.contains("https://example.test/mcp")));
            }
        }
    }
}

#[test]
fn only_a_matching_cli_template_is_accepted() {
    for (provider, service, url) in [
        ("claude", "slack", "https://mcp.slack.com/mcp"),
        ("codex", "docs", "https://docsmcp.googleapis.com/mcp/v1"),
    ] {
        let mut r = request(provider);
        r.registered = true;
        r.server.value = url.into();
        r.server.name = "office".into();
        let root = tempfile::tempdir().unwrap();
        if provider == "claude" {
            std::fs::write(root.path().join(".claude.json"),json!({"mcpServers":{"office":{"type":"http","url":url,"headers":{"Example":"private-test"}}}}).to_string()).unwrap();
        } else {
            std::fs::write(
                root.path().join("config.toml"),
                format!("[mcp_servers.office]\nurl='{url}'\nother='private-test'"),
            )
            .unwrap();
        }
        let mut names = crate::mcp_names::read(provider, root.path(), None).unwrap();
        let rendered = serde_json::to_string(&names).unwrap();
        assert!(!rendered.contains(url) && !rendered.contains("private-test"));
        assert_eq!(names.service("office"), Some(service));
        assert_eq!(r.check(&names), Ok(()));
        r.server.value = "https://example.test/mcp".into();
        assert!(r.check(&names).is_err());
        r.server.value = url.into();
        names.add(provider, "office".into(), true, false);
        assert_eq!(r.check(&names), Err(CHANGED));
    }
}

// 試験用フォルダと未認証のループバック受け口だけを使って、公式CLIの到達まで確かめる。
#[tokio::test]
#[ignore]
async fn login_reaches_local_discovery_and_returns_failure() {
    let provider = std::env::var("UNICREW_MCP_LOGIN_QA").unwrap();
    assert!(matches!(provider.as_str(), "codex" | "claude"));
    let root = std::path::PathBuf::from(std::env::var_os("UNICREW_MCP_QA_DIR").unwrap());
    assert!(root.is_absolute() && root.join("fixture").is_file());
    let port: u16 = std::env::var("UNICREW_MCP_QA_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let mut r = request(&provider);
    r.server.value = format!("http://127.0.0.1:{port}/mcp");
    // 公開するコマンドはローカルの宛先を受け付けない。
    assert!(r.check(&Names::default()).is_err());
    let mut cmd = r.prepare(root.as_path()).unwrap();
    for name in ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "USERPROFILE", "HOME"] {
        cmd.env(name, &root);
    }
    cmd.env("NO_PROXY", "127.0.0.1,localhost")
        .env("HTTP_PROXY", "http://127.0.0.1:9")
        .env("HTTPS_PROXY", "http://127.0.0.1:9");
    assert_eq!(run(cmd, Duration::from_secs(15)).await, Err(FAILED));
}
