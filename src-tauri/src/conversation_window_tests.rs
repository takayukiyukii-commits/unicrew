// Tauri の画面を使う Windows 試験には、アプリ用の共通コントロール v6 の指定が必要。
// ビルド時にこの指定が付く実行ファイル側で、テスト用の空の窓だけを開く。
#[path = "conversation_window.rs"]
mod conversation_window;

use conversation_window::{
    close_views, conversation_view, create_main, hold_like_webview, prepare, wait_for_last_view,
};
use tauri::{Manager, WebviewUrl};

#[test]
#[ignore = "非表示の WebView2 二つで会話の描画先と親画面の関係を確認する"]
fn shared_document_in_webview() {
    use std::{sync::mpsc, time::Duration};
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = format!("test.unicrew.popout.{}", std::process::id());
    let config = &mut context.config_mut().app.windows[0];
    config.visible = false;
    config.url = WebviewUrl::External("about:blank".parse().unwrap());
    prepare(&mut context);
    let (tx, rx) = mpsc::channel();
    let app = tauri::Builder::default()
        .any_thread()
        .setup(move |app| {
            create_main(app.handle())?;
            let data = app.path().app_local_data_dir()?;
            // 起動の待ちは、動いている画面を「使用中」と読めることに頼っている。本物で確かめる。
            let in_use = !wait_for_last_view(&data, Duration::from_millis(300));
            let main = app.get_webview_window("main").unwrap();
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(500));
                let id = tauri::async_runtime::block_on(conversation_view(main.clone(), "reserve".into(), None)).unwrap();
                main.eval(
                    r#"(() => {
                  const child = window.open("about:blank", "unicrew-test", "popup");
                  if (!child) {document.title="blocked";return}
                  const first=child.document;
                  let checks=0;
                  const timer=setInterval(()=>{
                    if(++checks>100){clearInterval(timer);document.title="timeout";return}
                    try {
                      const doc=child.document;
                      if(!doc.body)return;
                      if (doc !== first || doc.URL !== "about:blank") { document.title="changed-"+doc.URL;clearInterval(timer);return; }
                      Object.defineProperty(doc,"createElement",{value:document.createElement.bind(document)});
                      const field=doc.createElement("textarea");
                      doc.body.appendChild(field);
                      field.value="原稿";
                      field.addEventListener("input",()=>{document.title = "shared-"+field.value});
                      const style=document.createElement("style");
                      style.textContent="textarea{box-sizing:border-box;width:237px}";
                      doc.head.appendChild(doc.importNode(style,true));
                      if (field instanceof HTMLTextAreaElement && field.offsetWidth===237)
                        field.dispatchEvent(new Event("input"));
                      clearInterval(timer);

                    } catch(e) {document.title="error-"+e.name}
                  },50);
                })()"#,
                )
                .unwrap();
                let mut seen = String::new();
                for _ in 0..120 {
                    std::thread::sleep(Duration::from_millis(60));
                    if let Some(view) = handle
                        .webview_windows()
                        .into_iter()
                        .find(|(label, _)| label.starts_with("conversation-"))
                        .map(|(_, view)| view)
                    {
                        if view.is_visible().unwrap_or(true) {
                            break;
                        }
                        seen = main.title().unwrap_or_default();
                        if seen.starts_with("shared-") {
                            break;
                        }
                    }
                }
                if seen.starts_with("shared-") {
                    tauri::async_runtime::block_on(conversation_view(main.clone(), "close".into(), Some(id))).unwrap();
                    for _ in 0..60 {
                        std::thread::sleep(Duration::from_millis(50));
                        if !handle.webview_windows().keys().any(|label| label.starts_with("conversation-")) {
                            seen.push_str("-closed");
                            break;
                        }
                    }
                }
                close_views(&handle);
                let _ = tx.send((seen, in_use));
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    app.run_return(|_, _| {});
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(1)).unwrap(),
        ("shared-原稿-closed".into(), true)
    );
}

#[test]
#[ignore = "前の画面の処理がまだ残っている形（保存先が使用中）を作り、窓を作れないことが失敗として返るかを、非表示の窓で確認する"]
fn a_window_that_could_not_be_made_is_an_error() {
    use std::{sync::mpsc, time::Duration};
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = format!("test.unicrew.nowindow.{}", std::process::id());
    let config = &mut context.config_mut().app.windows[0];
    config.visible = false;
    config.url = WebviewUrl::External("about:blank".parse().unwrap());
    prepare(&mut context);
    let (tx, rx) = mpsc::channel();
    let app = tauri::Builder::default()
        .any_thread()
        .setup(move |app| {
            let data = app.path().app_local_data_dir()?;
            let in_use = hold_like_webview(&data);
            let made = create_main(app.handle());
            drop(in_use);
            let _ = tx.send((made.is_err(), data));
            app.handle().exit(0);
            Ok(())
        })
        .build(context)
        .unwrap();
    app.run_return(|_, _| {});
    let (failed, data) = rx.recv_timeout(Duration::from_secs(1)).unwrap();
    let _ = std::fs::remove_dir_all(data);
    assert!(failed);
}

/// 自分で作った画面の部品のうち、本体の命令を使わない所だけを取り込む。
mod cli_command {
    pub fn installed_build() -> bool {
        false
    }
    pub fn note(state: &std::path::Path, what: &str) {
        std::fs::write(state.join("cli-command.log"), what).unwrap();
    }
    pub fn write_atomic(path: &std::path::Path, text: &str) -> Result<(), String> {
        std::fs::create_dir_all(path.parent().unwrap()).and_then(|_| std::fs::write(path, text)).map_err(|e| e.to_string())
    }
}
#[path = "custom_screen.rs"]
#[allow(dead_code)]
mod custom_screen;

/// 同じ保存場所で、自分の画面 → 元の画面の順に開き、後の画面に前の画面が混ざらないことを見る。
#[test]
#[ignore = "非表示の WebView2 で、画面を替えた後に元の画面へ戻れるかを確認する"]
fn own_screen_then_normal_screen_in_webview() {
    use std::{sync::mpsc, time::Duration};
    let data = tempfile::tempdir().unwrap();
    let page = |who: &str| {
        format!(
            r#"<!doctype html><meta charset="utf-8"><script>(async () => {{
              const sw = "serviceWorker" in navigator ? await navigator.serviceWorker.register("/sw.js").then(() => "yes", (e) => "error") : "none";
              const kept = localStorage.getItem("kept") || "new";
              localStorage.setItem("kept", "{who}");
              const part = await (await fetch("/part.txt")).text();
              document.title = ["{who}", kept, part, sw].join(" ");
            }})();</script>"#
        )
    };
    let files = |who: &str| {
        vec![
            ("index.html", page(who)),
            ("part.txt", format!("part-of-{who}")),
            ("sw.js", "addEventListener('fetch', (e) => e.respondWith(new Response('<title>hijacked</title>', { headers: { 'Content-Type': 'text/html' } })));addEventListener('install', () => skipWaiting());addEventListener('activate', (e) => e.waitUntil(clients.claim()));".into()),
        ]
    };
    let mut seen = Vec::new();
    for own in [true, false] {
        let mut context = tauri::generate_context!();
        context.config_mut().identifier = format!("test.unicrew.screen.{}", std::process::id());
        let config = &mut context.config_mut().app.windows[0];
        config.visible = false;
        config.data_directory = Some(data.path().join("web"));
        prepare(&mut context);
        custom_screen::tests::swap(&mut context, &data.path().join("state"), files("normal"), own.then(|| files("own")));
        let (tx, rx) = mpsc::channel();
        let app = tauri::Builder::default()
            .any_thread()
            .plugin(custom_screen::guard())
            .setup(move |app| {
                create_main(app.handle())?;
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let main = handle.get_webview_window("main").unwrap();
                    let mut title = String::new();
                    for _ in 0..100 {
                        std::thread::sleep(Duration::from_millis(100));
                        title = main.title().unwrap_or_default();
                        if title.contains("part-of") || title.contains("hijacked") {
                            break;
                        }
                    }
                    let _ = tx.send(title);
                    handle.exit(0);
                });
                Ok(())
            })
            .build(context)
            .unwrap();
        app.run_return(|_, _| {});
        seen.push(rx.recv_timeout(Duration::from_secs(1)).unwrap());
    }
    assert_eq!(seen, ["own new part-of-own none", "normal own part-of-normal none"]);
}
