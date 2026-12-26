//! 本物の CLI・保管庫・外部サイトを一切使わない。
use super::*;
use std::{
    path::Path,
    time::{Duration, Instant},
};

const SITE: &str = "https://mocklogin.fixture.test";

fn registration(cli: bool) -> Registration {
    Registration {
        site: SITE.into(),
        profile: "work".into(),
        job: fresh_id().unwrap(),
        label: "確認用".into(),
        login_path: "/login".into(),
        item: cli.then(|| Item {
            account: "a".repeat(26),
            vault: "b".repeat(26),
            item: "c".repeat(26),
        }),
    }
}

fn open(book: &mut Book, request: &LoginRequest) -> (String, PathBuf) {
    assert_eq!(book.request(request.clone()).unwrap(), State::Waiting);
    assert!(book.workspace(request).is_err());
    let id = book.active.as_ref().unwrap().id.clone();
    assert!(book.finish(&id).is_err());
    let (_, dir) = book.begin(&id).unwrap();
    book.update(&id, Phase::Opening, Phase::Manual).unwrap();
    (id, dir)
}

#[test]
fn typed_request_excludes_any_op_input_and_rejects_ambiguous_targets() {
    let config = registration(true);
    assert!(config.valid());
    for site in [
        "http://example.net",
        "https://example.net/",
        "https://example.net:443",
        "https://example.net/login",
        "https://example.net?key=example",
        "https://tauri.localhost",
        "https://user@example.net",
        "https://example.net#fragment",
        "https://localhost",
    ] {
        assert!(!Registration {
            site: site.into(),
            ..config.clone()
        }
        .valid());
    }
    for path in [
        "//example.com",
        "/a/../b",
        "/login#token",
        "/a?code=x",
        "/a%20b",
    ] {
        assert!(!Registration {
            login_path: path.into(),
            ..config.clone()
        }
        .valid());
    }
    for profile in ["private", "../work", "p-bad"] {
        assert!(!Registration {
            profile: profile.into(),
            ..config.clone()
        }
        .valid());
    }
    let mut item = config.item.clone().unwrap();
    for id in [
        "password",
        "arbitrary/field",
        "--account",
        "",
        "lookup?attribute=otp",
    ] {
        item.item = id.into();
        assert!(!item.valid());
    }
    let mut req = serde_json::json!({ "site": SITE, "profile": "work", "job": config.job, "connectionID": fresh_id().unwrap() });
    assert!(serde_json::from_value::<LoginRequest>(req.clone()).is_ok());
    for field in ["field", "item", "command", "account", "approval", "url"] {
        req[field] = serde_json::json!("x");
        assert!(serde_json::from_value::<LoginRequest>(req.clone()).is_err());
        req.as_object_mut().unwrap().remove(field);
    }
}

#[test]
fn four_keys_and_current_attempt_are_required_for_every_workspace_access() {
    let tmp = tempfile::tempdir().unwrap();
    let mut b = Book::open(tmp.path()).unwrap();
    let req = b.add(registration(false)).unwrap();
    let other = b.add(registration(true)).unwrap();
    let (id, dir) = open(&mut b, &req);
    assert!(b.request(other.clone()).is_err());
    assert!(b.workspace(&req).is_err());
    assert!(b.finish(&fresh_id().unwrap()).is_err());
    b.finish(&id).unwrap();
    assert_eq!(b.workspace(&req).unwrap(), dir);
    for bad in [
        LoginRequest {
            job: other.job.clone(),
            ..req.clone()
        },
        LoginRequest {
            site: String::from("https://elsewhere.test"),
            ..req.clone()
        },
        LoginRequest {
            profile: "default".into(),
            ..req.clone()
        },
        LoginRequest {
            connection_id: other.connection_id.clone(),
            ..req.clone()
        },
    ] {
        assert!(b.workspace(&bad).is_err());
        assert!(b.request(bad).is_err());
    }
    assert!(b.current(&id).is_err());
    assert!(b.move_to(&req, fresh_id().unwrap()).is_err());
    b.active.as_mut().unwrap().deadline = Instant::now();
    assert!(b.workspace(&req).is_err());
    b.end(Phase::Expired);
    let (_, dir2) = open(&mut b, &other);
    assert_ne!(dir, dir2);
}

#[test]
fn stop_revoke_reassign_expiry_and_restart_clear_grants() {
    let tmp = tempfile::tempdir().unwrap();
    let mut b = Book::open(tmp.path()).unwrap();
    let req = b.add(registration(true)).unwrap();
    let (attempt, _) = open(&mut b, &req);
    b.update(&attempt, Phase::Manual, Phase::Reading).unwrap();
    assert!(b.finish(&attempt).is_err());
    b.end(Phase::Moved);
    let (second, dir) = open(&mut b, &req);
    assert!(b.update(&attempt, Phase::Reading, Phase::Verify).is_err());
    b.update(&second, Phase::Manual, Phase::Reading).unwrap();
    b.update(&second, Phase::Reading, Phase::LockedOrDenied)
        .unwrap();
    assert!(b.workspace(&req).is_err());
    b.end(Phase::Cancelled);
    assert_eq!(b.status(&req), State::Stopped);
    let (id, _) = open(&mut b, &req);
    b.finish(&id).unwrap();
    drop(b);
    let mut b = Book::open(tmp.path()).unwrap();
    assert_eq!(b.entry(&req).unwrap().phase, Phase::Restarted);
    assert!(b.workspace(&req).is_err());
    let job = fresh_id().unwrap();
    b.move_to(&req, job.clone()).unwrap();
    assert!(b.request(req.clone()).is_err());
    let moved = LoginRequest { job, ..req };
    let (id, current) = open(&mut b, &moved);
    assert_eq!(current, dir);
    b.active.as_mut().unwrap().deadline = Instant::now();
    assert!(b.finish(&id).is_err());
    b.end(Phase::Expired);
    assert!(b.erase(&moved).is_err());
    assert!(super::reference::get(b.entry(&moved).unwrap()).is_ok());
    b.forget(&moved).unwrap();
    let mut after = Book::open(tmp.path()).unwrap();
    assert!(after.request(moved.clone()).is_err());
    assert_eq!(after.status(&moved), State::Stopped);
    assert_eq!(after.choices()[0].phase, Phase::Revoked);
    assert!(dir.is_dir());
    after.erase(&moved).unwrap();
    assert!(!dir.exists());
    assert!(after.choices().is_empty());
}

#[test]
fn reference_is_bound_to_the_selected_site_and_erasure_is_scoped() {
    let tmp = tempfile::tempdir().unwrap();
    let mut b = Book::open(tmp.path()).unwrap();
    let first = b.add(registration(true)).unwrap();
    let second = b.add(registration(true)).unwrap();
    let mut copy = b.entry(&first).unwrap().clone();
    copy.config.site = "https://other.fixture.test".into();
    assert!(reference::get(&copy).is_err());
    let (_, first_dir) = open(&mut b, &first);
    b.end(Phase::Cancelled);
    let (id, second_dir) = open(&mut b, &second);
    b.finish(&id).unwrap();
    assert!(b.forget(&second).is_err());
    assert!(b.erase(&second).is_err());
    let old = b.entry(&first).unwrap().clone();
    b.forget(&first).unwrap();
    assert!(reference::get(&old).is_err());
    assert!(b
        .erase(&LoginRequest {
            job: second.job.clone(),
            ..first.clone()
        })
        .is_err());
    assert!(first_dir.exists());
    b.erase(&first).unwrap();
    assert!(!first_dir.exists());
    assert_eq!(b.workspace(&second).unwrap(), second_dir);
    assert!(second_dir.is_dir());
    assert!(reference::get(b.entry(&second).unwrap()).is_ok());
}

fn mock_cli(folder: &Path) -> PathBuf {
    let source = folder.join("mock.rs");
    let target = folder.join("op.exe");
    std::fs::write(&source, r#"
        fn main() {
            let args: Vec<_> = std::env::args().skip(1).collect();
            if args == ["--version"] { print!("2.32.1"); return; }
            if args.len()!=5 || args[0]!="read" || args[1]!="--no-newline" || args[2]!="--account"
                || std::env::var("OP_BIOMETRIC_UNLOCK_ENABLED").as_deref()!=Ok("true")
                || std::env::vars().any(|(k, _)| k.starts_with("OP_") && k!="OP_BIOMETRIC_UNLOCK_ENABLED") {
                std::process::exit(5);
            }
            eprint!("FAKE-NEVER-RETURN-DIAGNOSTIC");
            if args[3] == "l".repeat(26) { std::process::exit(1); }
            if args[3] == "s".repeat(26) { eprint!("No accounts configured"); std::process::exit(1); }
            if args[3] == "o".repeat(26) { print!("{}", "x".repeat(5000)); return; }
            let prefix = format!("op://{}/{}/", "b".repeat(26), "c".repeat(26));
            match args[4].strip_prefix(&prefix) {
                Some("username") => print!("FAKE-NEVER-RETURN-USER"),
                Some("password") => print!("FAKE-NEVER-RETURN-PASS"),
                _ => std::process::exit(2)
            }
        }
    "#).unwrap();
    let output = std::process::Command::new("rustc")
        .arg(&source)
        .arg("-o")
        .arg(&target)
        .output()
        .unwrap();
    assert!(output.status.success(), "模擬CLIを準備できません");
    target
}

fn leaked(bytes: &[u8]) -> bool {
    bytes
        .windows(b"FAKE-NEVER-RETURN-".len())
        .any(|s| s == b"FAKE-NEVER-RETURN-")
}

#[tokio::test]
async fn mock_op_returns_only_fixed_status_and_the_broken_control_is_detected() {
    let tmp = tempfile::tempdir().unwrap();
    let path = mock_cli(tmp.path());
    assert!(
        trusted::verify(&path).is_none(),
        "署名のない模擬CLIは製品の候補にできません"
    );
    assert_eq!(op::version(&path).await.unwrap(), "2.32.1");
    let mut config = registration(true);
    let mut item = config.item.take().unwrap();
    let script = op::synthetic(&path, &item, &config.address())
        .await
        .unwrap();
    // 意図的に保護を破り、専用入力を出力へ混ぜた対照を検出できること。
    let mut broken = b"ok".to_vec();
    broken.extend_from_slice(&script);
    assert!(leaked(&broken));
    for status in [
        State::Waiting,
        State::Stopped,
        State::Failed,
        State::Success,
    ] {
        let result = serde_json::to_vec(&LoginResult { status }).unwrap();
        assert!(!leaked(&result));
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&result)
                .unwrap()
                .as_object()
                .unwrap()
                .len(),
            1
        );
    }
    item.account = "s".repeat(26);
    assert!(matches!(
        op::synthetic(&path, &item, &config.address()).await,
        Err(Phase::SetupRequired)
    ));
    for code in ["l", "o"] {
        item.account = code.repeat(26);
        assert!(matches!(
            op::synthetic(&path, &item, &config.address()).await,
            Err(Phase::LockedOrDenied)
        ));
    }
    let mut b = Book::open(tmp.path()).unwrap();
    let req = b.add(registration(true)).unwrap();
    b.request(req).unwrap();
    let public = serde_json::to_string(&b.choices()).unwrap();
    assert!(
        !leaked(public.as_bytes())
            && !public.contains(&"b".repeat(26))
            && !public.contains(&"c".repeat(26))
    );
    let saved = std::fs::read(tmp.path().join("browser-auth/connections-v1.json")).unwrap();
    assert!(!leaked(&saved));
    let text = String::from_utf8(saved).unwrap();
    for part in ["a", "b", "c"] {
        assert!(!text.contains(&part.repeat(26)));
    }
}

#[test]
fn locked_setup_or_missing_cli_allow_retry_but_do_not_grant_access() {
    let tmp = tempfile::tempdir().unwrap();
    let mut b = Book::open(tmp.path()).unwrap();
    let req = b.add(registration(true)).unwrap();
    let (id, _) = open(&mut b, &req);
    let mut moved = b.entry(&req).unwrap().clone();
    moved.config.site = "https://other.example.test".into();
    assert!(reference::get(&moved).is_err());
    b.update(&id, Phase::Manual, Phase::Reading).unwrap();
    for phase in [
        Phase::LockedOrDenied,
        Phase::SetupRequired,
        Phase::Unavailable,
        Phase::UnsupportedForm,
    ] {
        b.update(&id, Phase::Reading, phase).unwrap();
        assert!(b.current(&id).unwrap().phase.can_fill());
        assert!(b.workspace(&req).is_err());
        b.update(&id, phase, Phase::Reading).unwrap();
    }
    b.update(&id, Phase::Reading, Phase::Verify).unwrap();
    assert!(!b.current(&id).unwrap().phase.can_fill());
    b.end(Phase::Cancelled);
    assert!(b.workspace(&req).is_err());
}

#[test]
#[ignore = "Windows の非表示の試験窓とWebView2。ネットワークや実保管庫は使用しない"]
fn local_webview_handoff_manual_and_cli() {
    use std::{
        cell::Cell,
        rc::Rc,
        sync::{Arc, OnceLock},
    };
    use tao::{
        event_loop::{ControlFlow, EventLoopBuilder},
        platform::{run_return::EventLoopExtRunReturn, windows::EventLoopBuilderExtWindows},
        window::WindowBuilder,
    };
    use wry::{WebContext, WebView, WebViewBuilderExtWindows};
    let tmp = tempfile::tempdir().unwrap();
    let fake = mock_cli(tmp.path());
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let mut b = Book::open(tmp.path()).unwrap();
    let mut events = EventLoopBuilder::new().with_any_thread(true).build();
    let host = WindowBuilder::new()
        .with_visible(false)
        .with_inner_size(tao::dpi::PhysicalSize::new(700, 500))
        .build(&events)
        .unwrap();
    let mut wait = |check: &dyn Fn() -> bool| {
        let until = Instant::now() + Duration::from_secs(15);
        events.run_return(|_, _, flow| {
            *flow = if check() || Instant::now() >= until {
                ControlFlow::Exit
            } else {
                ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(20))
            };
        });
        assert!(check(), "ローカルページの準備が時間切れです");
    };
    let show = |dir: PathBuf, auth: bool| {
        let mut context = WebContext::new(Some(dir));
        let ready = Rc::new(Cell::new(false));
        let signal = ready.clone();
        let builder = if auth {
            window::builder(&mut context, SITE.into(), Rc::new(Cell::new(0)))
        } else {
            crate::browser_surface::native::builder(&mut context, false)
        };
        let view = builder.with_https_scheme(true).with_custom_protocol("mocklogin".into(), |_,_| {
            let html = r#"<!doctype html><form method="post" action="/login"><input name="username" autocomplete="username"><input type="password" autocomplete="current-password"></form>
                <script>function submitSample(){const f=document.forms[0];
                  if(f[0].value!=='FAKE-NEVER-RETURN-USER'||f[1].value!=='FAKE-NEVER-RETURN-PASS')return false;
                  f.remove();localStorage.setItem('sample-session','active');
                  document.cookie='fixture=active; Max-Age=120; Path=/; Secure; SameSite=Strict';
                  document.cookie='sessionFixture=active; Path=/; Secure; SameSite=Strict';
                  document.body.textContent='FAKE-NEVER-RETURN-POST';return true}</script>"#;
            wry::http::Response::builder().header("Content-Type", "text/html; charset=utf-8")
                .body(std::borrow::Cow::Borrowed(html.as_bytes())).unwrap()
        }).with_on_page_load_handler(move |event, url| {
            if matches!(event,wry::PageLoadEvent::Finished) && url.ends_with("/login") { signal.set(true); }
        }).build_as_child(&host).unwrap();
        window::secure(&view).unwrap();
        view.set_bounds(wry::Rect {
            position: wry::dpi::PhysicalPosition::new(0, 0).into(),
            size: wry::dpi::PhysicalSize::new(700, 500).into(),
        })
        .unwrap();
        view.set_visible(true).unwrap();
        view.load_url(&format!("{SITE}/login")).unwrap();
        (view, context, ready)
    };
    let ask = |view: &WebView, code: &str| {
        let result = Arc::new(OnceLock::new());
        let received = result.clone();
        view.evaluate_script_with_callback(code, move |raw| {
            let _ = received.set(!leaked(raw.as_bytes()) && raw == "true");
        })
        .unwrap();
        result
    };
    for cli in [false, true] {
        let config = registration(cli);
        let req = b.add(config.clone()).unwrap();
        let (id, folder) = open(&mut b, &req);
        {
            let (auth, _context, ready) = show(folder.clone(), true);
            wait(&|| ready.get());
            let isolated = ask(&auth, "isSecureContext && location.protocol === 'https:' && localStorage.getItem('sample-session') === null && !document.cookie.includes('fixture=active') && !document.cookie.includes('sessionFixture=active')");
            wait(&|| isolated.get().is_some());
            assert!(isolated.get().copied().unwrap());
            let filled = if let Some(item) = config.item.as_ref() {
                let check = op::check_form(&config.address()).unwrap();
                assert!(!leaked(check.as_bytes()));
                let eligible = ask(&auth, &check);
                wait(&|| eligible.get().is_some());
                assert!(eligible.get().copied().unwrap());
                let script = runtime
                    .block_on(op::synthetic(&fake, item, &config.address()))
                    .unwrap();
                let script = std::str::from_utf8(&script).unwrap();
                let refused = ask(&auth, &format!(
                    "document.forms[0][1].autocomplete='one-time-code'; !({check}) && !({script}) && !document.forms[0][0].value && !document.forms[0][1].value"
                ));
                wait(&|| refused.get().is_some());
                assert!(
                    refused.get().copied().unwrap(),
                    "確認コードへの入力は拒否する"
                );
                let wrong_method = ask(&auth, &format!(
                    "document.forms[0][1].autocomplete='current-password'; document.forms[0].removeAttribute('method'); !({check}) && !({script}) && !document.forms[0][0].value && !document.forms[0][1].value"
                ));
                wait(&|| wrong_method.get().is_some());
                assert!(
                    wrong_method.get().copied().unwrap(),
                    "POST指定なしへの入力は拒否する"
                );
                let restored = ask(&auth, "document.forms[0].method='post';true");
                wait(&|| restored.get().is_some());
                ask(&auth, script)
            } else {
                ask(&auth, "document.forms[0][0].value='FAKE-NEVER-RETURN-USER';document.forms[0][1].value='FAKE-NEVER-RETURN-PASS';true")
            };
            wait(&|| filled.get().is_some());
            assert!(filled.get().copied().unwrap(), "模擬入力に失敗");
            let submitted = ask(&auth, "submitSample()");
            wait(&|| submitted.get().is_some());
            assert!(submitted.get().copied().unwrap());
            assert!(b.workspace(&req).is_err());
            let mut context = WebContext::new(Some(folder.clone()));
            let blank = window::blank(&mut context).build_as_child(&host).unwrap();
            window::secure(&blank).unwrap();
            window::keep(Some((blank, context)));
        }
        b.finish(&id).unwrap();
        {
            let (work, _context, ready) = show(b.workspace(&req).unwrap(), false);
            wait(&|| ready.get());
            let resumed = ask(&work, "localStorage.getItem('sample-session') === 'active' && document.cookie.includes('fixture=active') && document.cookie.includes('sessionFixture=active')");
            wait(&|| resumed.get().is_some());
            assert!(
                resumed.get().copied().unwrap(),
                "同じ区画で作業を再開できません"
            );
            b.end(Phase::Moved);
            window::keep(None);
            assert!(b.workspace(&req).is_err());
        }
        assert_eq!(b.status(&req), State::Stopped);
    }
}
