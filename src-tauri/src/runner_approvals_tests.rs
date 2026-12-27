// 実アプリのデータや本当のログインは使わず、非表示の WebView2 で本人窓の寿命と区分を確認する。
#[path = "runner_approvals.rs"]
mod runner_approvals;

use runner_approvals::{close, runner_approvals, LocalPage};
use std::time::Duration;
use tauri::{Manager, Url, WebviewUrl, WebviewWindow};

fn wait_for(view: &WebviewWindow, expected: &str) {
    for _ in 0..120 {
        if view.title().as_deref().ok() == Some(expected) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("合成画面を確認できませんでした: {expected}");
}

#[test]
#[ignore = "Windows の非表示 WebView2 で本人専用窓を開く"]
fn private_review_window() {
    exercise(None);
}

#[test]
#[ignore = "Hub が用意した無通信の承認画面と架空の依頼2件で行う"]
fn review_offline_fixture() {
    let source = std::env::var_os("UNICREW_TEST_APPROVALS_HTML").expect("無通信の試験用HTML");
    let html = std::fs::read_to_string(source).unwrap();
    assert!(html.contains("default-src 'none'") && html.contains("connect-src 'none'"));
    exercise(Some(html));
}

fn exercise(fixture: Option<String>) {
    let data = tempfile::tempdir().unwrap();
    let page = data.path().join("fixture.html");
    let markup = fixture
        .as_deref()
        .unwrap_or("<!doctype html><meta charset=utf-8>");
    std::fs::write(
        &page,
        format!(
            r#"{markup}<script>
        document.title = localStorage.getItem("screen") || "fresh";
        </script>"#
        ),
    )
    .unwrap();
    let initial = Url::from_file_path(&page).unwrap();
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = format!("test.unicrew.approvals.{}", std::process::id());
    let config = &mut context.config_mut().app.windows[0];
    config.create = false;
    config.visible = false;
    config.data_directory = Some(data.path().join("parent"));
    config.url = WebviewUrl::External(initial.clone());
    let (tx, rx) = std::sync::mpsc::channel();
    let app = tauri::Builder::default()
        .any_thread()
        .manage(LocalPage(initial, data.path().to_path_buf()))
        .setup(move |app| {
            tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .on_document_title_changed(|view, title| view.set_title(&title).unwrap())
                .build()?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let checked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let main = handle.get_webview_window("main").unwrap();
                    wait_for(&main, "fresh");
                    main.eval("localStorage.setItem('screen','main');document.title='main'")
                        .unwrap();
                    wait_for(&main, "main");
                    let open = |view| tauri::async_runtime::block_on(runner_approvals(view));
                    open(main.clone()).unwrap();
                    let review = handle.get_webview_window("runner-approvals").unwrap();
                    wait_for(&review, "fresh");
                    assert!(open(review.clone()).is_err());
                    review
                        .eval("localStorage.setItem('screen','review');document.title='review'")
                        .unwrap();
                    wait_for(&review, "review");
                    open(main.clone()).unwrap();
                    assert_eq!(handle.webview_windows().len(), 2);
                    wait_for(&review, "review");
                    main.eval("document.title=localStorage.getItem('screen')+'-only'")
                        .unwrap();
                    wait_for(&main, "main-only");
                    if fixture.is_some() {
                        check_offline_actions(&review);
                    }
                    let only_main = || {
                        for _ in 0..100 {
                            if handle.get_webview_window("runner-approvals").is_none() {
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(50));
                        }
                        assert!(handle.get_webview_window("runner-approvals").is_none());
                        assert!(handle.get_webview_window("main").is_some());
                    };
                    if fixture.is_none() {
                        // 本人が窓を閉じて開き直すと、前回の窓にだけ置いた印を引き継がない。
                        review.close().unwrap();
                        drop(review);
                        only_main();
                        open(main.clone()).unwrap();
                        let reopened = handle.get_webview_window("runner-approvals").unwrap();
                        wait_for(&reopened, "fresh");
                        wait_for(&main, "main-only");
                    }
                    close(&handle);
                    only_main();
                }));
                let _ = tx.send(checked.is_ok());
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    app.run_return(|_, _| {});
    assert!(rx.recv_timeout(Duration::from_secs(2)).unwrap());
}

// 実際の依頼画面には入れない。照合用の文字列も非表示の試験窓の中だけで扱う。
fn check_offline_actions(view: &WebviewWindow) {
    view.eval(r#"(() => {
      const get = id => document.querySelector('[data-testid="' + id + '"]');
      const timer = setInterval(() => {
        const normal = get("run-approvals-approve");
        const money = get("run-approval-money");
        if (!money || !normal || normal.disabled) return;
        clearInterval(timer);
        if (document.querySelectorAll('[data-testid="run-approval-item"]').length !== 2 ||
            !money.querySelector("button").disabled) return;
        normal.click();
        const wait = setInterval(() => {
          const left = get("run-approval-money");
          if (!left || document.querySelectorAll('[data-testid="run-approval-item"]').length !== 1) return;
          clearInterval(wait);
          if (!left.querySelector("button").disabled) return;
          left.querySelector("input").click();
          setTimeout(() => {
            left.querySelector("button").click();
            const done = setInterval(() => {
              if (!get("run-approvals-empty")) return;
              clearInterval(done);
              document.title = "fixture-complete";
            }, 30);
          }, 30);
        }, 30);
      }, 30);
    })()"#).unwrap();
    wait_for(view, "fixture-complete");
}
