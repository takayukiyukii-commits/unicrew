use super::*;

fn target() -> Google {
    Google::Platform {
        project: "work-77".into(),
        location: "asia-northeast1".into(),
    }
}

#[test]
fn choose_only_a_known_connection_and_an_explicit_model() {
    assert!(eligible("antigravity", Some(&Google::Gemini), false));
    assert!(eligible("antigravity", Some(&target()), false));
    assert!(!eligible("antigravity", Some(&target()), true));
    assert!(!eligible("codex", Some(&target()), false));
    assert!(!eligible("antigravity", None, false));
    assert!(!eligible("gemini", None, false));
    assert_eq!(model_id("uc-acp:demo/a").unwrap(), "demo/a");
    for invalid in ["", "uc-acp:", "uc-acp:../bad", "uc-acp:a\n", "sonnet"] {
        assert!(model_id(invalid).is_err());
    }
    for bad in [
        "",
        "-first",
        "foo-",
        "UPPER",
        "a.b.c.d",
        "one:two",
        "123456",
        "東京リージョン",
        "x\ntest",
    ] {
        assert!(!Google::Platform {
            project: bad.into(),
            location: "global".into()
        }
        .valid());
        assert!(!Google::Platform {
            project: "valid-7".into(),
            location: bad.into()
        }
        .valid());
    }
}

#[test]
fn the_key_and_the_cloud_project_never_use_each_others_routes() {
    let temp = tempfile::tempdir().unwrap();
    let folder = temp.path();
    let marker = "local-only-example";
    let mut a = antigravity::acp_command();
    let mut b = antigravity::acp_command();
    assert!(Google::Gemini.apply(&mut a, folder, None).is_err());
    assert!(target().apply(&mut b, folder, Some(marker)).is_err());
    for route in [Google::Gemini, target()] {
        let mut cmd = antigravity::acp_command();
        let api = matches!(route, Google::Gemini);
        route
            .apply(&mut cmd, folder, api.then_some(marker))
            .unwrap();
        let args = cmd.as_std().get_args().collect::<Vec<_>>();
        assert!(!args.contains(&marker.as_ref()));
        assert!(args.contains(&"--include-default-customizations=false".as_ref()));
        let env: std::collections::HashMap<_, _> = cmd.as_std().get_envs().collect();
        let get = |name: &str| {
            env.get(std::ffi::OsStr::new(name))
                .copied()
                .flatten()
                .and_then(|v| v.to_str())
        };
        assert_eq!(get("GEMINI_API_KEY"), api.then_some(marker));
        assert_eq!(get("GOOGLE_CLOUD_PROJECT"), (!api).then_some("work-77"));
        assert_eq!(
            get("GOOGLE_CLOUD_LOCATION"),
            (!api).then_some("asia-northeast1")
        );
        for key in [
            "GOOGLE_API_KEY",
            "GOOGLE_APPLICATION_CREDENTIALS",
            "GOOGLE_VERTEX_BASE_URL",
            "GOOGLE_GEMINI_BASE_URL",
        ] {
            assert!(get(key).is_none());
        }
        assert_eq!(get("GEMINI_HOME"), folder.to_str());
        assert_eq!(
            route.method(),
            if api {
                "gemini-api-key"
            } else {
                "agent-platform"
            }
        );
    }
}

#[test]
fn the_destination_is_bound_to_the_registration() {
    let root = tempfile::tempdir().unwrap();
    let mut p = Profile {
        provider: "antigravity".into(),
        name: "Work".into(),
        folder: canonical(root.path()).unwrap(),
        google: Some(target()),
        startup: Vec::new(),
        id: String::new(),
        program: None,
        nonce: "c".repeat(64),
    };
    p.id = p.binding().unwrap();
    assert!(p.verify().is_ok());
    p.google = Some(Google::Platform {
        project: "work-78".into(),
        location: "asia-northeast1".into(),
    });
    assert!(p.verify().is_err());
    p.google = Some(Google::Gemini);
    assert!(p.verify().is_err());
    p.google = None;
    assert!(p.verify().is_err());
    assert!(serde_json::from_str::<Google>(
        r#"{"kind":"platform","project":"trial-2","location":"global","api_key":"hidden"}"#
    )
    .is_err());
}
