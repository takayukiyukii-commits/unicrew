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

fn paid(name: &str) -> Profile {
    Profile {
        id: format!("id-{name}"),
        nonce: "a".repeat(64),
        provider: "antigravity".into(),
        name: name.into(),
        folder: std::env::temp_dir(),
        program: None,
        google: Some(Google::Gemini),
        startup: Vec::new(),
    }
}

/// 本人が確かめた従量制の依頼は、同じ会話・同じ接続先・同じ本文に、短い間に1回だけ使える
/// （確かめと書き込みの間に画面側が照合し直す。違うもの・古いもの・2回目には使わせない）。
#[test]
fn a_reviewed_paid_request_is_used_once_for_the_same_session_connection_and_text() {
    let p = paid("a");
    let now = std::time::Instant::now();
    let me: Owner = std::sync::Arc::new(1u8);
    let put = |s: &str, t: &str| put_permit(s, Some(Permit { owner: std::sync::Arc::downgrade(&me), profile: p.clone(), text: t.into(), at: now }));
    put("permit-1", "本文");
    assert!(take_permit("permit-1", &me, &p, "本文", now));
    assert!(!take_permit("permit-1", &me, &p, "本文", now), "使い切る");
    put("permit-2", "本文");
    assert!(!take_permit("permit-2", &me, &p, "本文（変えた）", now));
    assert!(!take_permit("permit-2", &me, &p, "本文", now), "合わなかったら捨てる");
    put("permit-3", "本文");
    assert!(!take_permit("permit-3", &me, &paid("b"), "本文", now), "接続先の設定が変わったら使わない");
    put("permit-4", "本文");
    assert!(!take_permit("permit-4", &me, &p, "本文", now + PERMIT_TTL + std::time::Duration::from_secs(1)), "古い");
    put("permit-5", "本文");
    assert!(!take_permit("permit-6", &me, &p, "本文", now), "別の会話");
    put_permit("permit-5", None);
    assert!(!take_permit("permit-5", &me, &p, "本文", now), "確かめ直しの前に消す");
    put("permit-7", "本文");
    assert!(take_permit("permit-7", &me, &p, "本文", now + PERMIT_TTL), "期限ちょうどは使える（毒味の対）");
}

/// 確かめた本文として送るのに許しが揃わないときは、窓を出し直さず断る（窓を待ったあと照合せずに書き込む経路を作らない）。
/// 確かめを経ていない前からの経路だけが、ここで窓を出す。
#[test]
fn a_reviewed_send_without_a_matching_permit_is_refused_without_a_new_dialog() {
    assert_eq!(gate(true, true), Gate::Pass);
    assert_eq!(gate(true, false), Gate::Review, "前からの経路は許しを使わない");
    assert_eq!(gate(false, true), Gate::Stale);
    assert_eq!(gate(false, false), Gate::Review);
    // 期限切れ・使い済み・本文の違い・接続先の違いは、どれも許しが揃わない＝reviewed なら Stale
    let p = paid("gate");
    let now = std::time::Instant::now();
    let me: Owner = std::sync::Arc::new(2u8);
    let fresh = |s: &str| put_permit(s, Some(Permit { owner: std::sync::Arc::downgrade(&me), profile: p.clone(), text: "本文".into(), at: now }));
    fresh("gate-1");
    assert_eq!(gate(take_permit("gate-1", &me, &p, "本文", now + PERMIT_TTL + std::time::Duration::from_secs(1)), true), Gate::Stale);
    fresh("gate-2");
    assert_eq!(gate(take_permit("gate-2", &me, &p, "本文", now), true), Gate::Pass);
    assert_eq!(gate(take_permit("gate-2", &me, &p, "本文", now), true), Gate::Stale);
    fresh("gate-3");
    assert_eq!(gate(take_permit("gate-3", &me, &p, "本文（足した）", now), true), Gate::Stale);
    fresh("gate-4");
    let mut changed = p.clone();
    changed.program = Some(std::path::PathBuf::from("other-cli"));
    assert_eq!(gate(take_permit("gate-4", &me, &changed, "本文", now), true), Gate::Stale);
}

/// 同じ会話番号でも、確かめた接続とは別の接続（閉じて開き直した等）には使わせない。閉じたら捨てる。
#[test]
fn a_permit_belongs_to_the_connection_that_was_reviewed() {
    let p = paid("owner");
    let now = std::time::Instant::now();
    let first: Owner = std::sync::Arc::new(3u8);
    let second: Owner = std::sync::Arc::new(4u8);
    let put = |owner: &Owner| put_permit("owner-1", Some(Permit { owner: std::sync::Arc::downgrade(owner), profile: p.clone(), text: "本文".into(), at: now }));
    put(&first);
    assert!(!take_permit("owner-1", &second, &p, "本文", now), "開き直した別の接続");
    put(&first);
    assert!(take_permit("owner-1", &first, &p, "本文", now), "確かめた接続（毒味の対）");
    put(&first);
    drop_permit("owner-1");
    assert!(!take_permit("owner-1", &first, &p, "本文", now), "閉じたら捨てる");
    let gone: Owner = std::sync::Arc::new(5u8);
    put(&gone);
    drop(gone);
    assert!(!take_permit("owner-1", &second, &p, "本文", now), "持ち主が無くなった");
}
