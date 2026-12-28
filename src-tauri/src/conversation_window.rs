//! 一つの画面の接続と原稿を共有したまま、会話の描画先だけを別窓にする。
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tauri::{
    webview::NewWindowResponse, AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindowBuilder, Wry,
};

const PREFIX: &str = "conversation-";
/// 画面が窓のボタンを自分で出すための印（lib/window-frame.ts が読む）。題名の行を外した窓にだけ置く。
#[cfg(windows)]
const OWN_BUTTONS: &str = "window.__UNICREW_WINDOW_BUTTONS__=true;";
static SEQUENCE: AtomicU64 = AtomicU64::new(1);
static REQUEST: AtomicU64 = AtomicU64::new(0);

fn reserve() -> Result<u64, &'static str> {
    let id = SEQUENCE.fetch_add(1, Ordering::Relaxed);
    REQUEST
        .compare_exchange(0, id, Ordering::AcqRel, Ordering::Acquire)
        .map_err(|_| "CONVERSATION_OPENING")?;
    Ok(id)
}

fn release(id: u64) {
    let _ = REQUEST.compare_exchange(id, 0, Ordering::AcqRel, Ordering::Acquire);
}

fn label(id: &str) -> Result<String, &'static str> {
    let number = id.parse::<u64>().map_err(|_| "CONVERSATION_ID")?;
    if number == 0 || number.to_string() != id {
        return Err("CONVERSATION_ID");
    }
    Ok(format!("{PREFIX}{number}"))
}

// WebView2 では window.close() を呼ぶだけだと外枠が残る。
// 元の画面にだけ、その画面が開いた会話用の窓を指定させる。
#[tauri::command]
pub(super) async fn conversation_view(
    window: tauri::WebviewWindow,
    action: String,
    id: Option<String>,
) -> Result<String, &'static str> {
    if window.label() != "main" {
        return Err("CONVERSATION_OWNER");
    }
    if action == "reserve" {
        let id = reserve()?;
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(10)).await;
            release(id);
        });
        return Ok(id.to_string());
    }
    let app = window.app_handle();
    let key = id.as_deref().unwrap_or("");
    let name = label(key)?;
    let view = app.get_webview_window(&name);
    if action == "close" {
        release(key.parse().map_err(|_| "CONVERSATION_ID")?);
        if let Some(view) = view {
            view.destroy().map_err(|_| "CONVERSATION_CLOSE")?;
        }
        return Ok(String::new());
    }
    let target = match action.as_str() {
        "focus" => view.ok_or("CONVERSATION_MISSING")?,
        "return" => window,
        _ => return Err("CONVERSATION_ACTION"),
    };
    target
        .show()
        .and_then(|_| target.unminimize())
        .and_then(|_| target.set_focus())
        .map_err(|_| "CONVERSATION_FOCUS")?;
    Ok(String::new())
}

// about:blank のほかに移動できる窓に、元の文書や会話は渡さない。
fn blank(url: &Url) -> bool {
    url.as_str() == "about:blank"
}

/// 会話用に予約した窓だけを開く。外のページは、画面の側がいつものブラウザに渡す（lib/outside-links.ts）。
/// ここで開くと、道具の画面が確認なしで外のサイトへ行けてしまう。
fn reserved(url: &Url) -> Option<u64> {
    if !blank(url) {
        return None;
    }
    let id = REQUEST.swap(0, Ordering::AcqRel);
    (id != 0).then_some(id)
}

fn child(
    app: &AppHandle,
    url: Url,
    features: tauri::webview::NewWindowFeatures,
) -> NewWindowResponse<Wry> {
    let Some(id) = reserved(&url) else {
        // 右クリックの「新しいウィンドウで開く」など。何も起きないように見えるので、開き方を知らせる。
        if matches!(url.scheme(), "http" | "https") {
            let _ = app.emit_to("main", "outside-window", ());
        }
        return NewWindowResponse::Deny;
    };
    let label = format!("{PREFIX}{id}");
    let result = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .window_features(features)
        .on_navigation(blank)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .disable_drag_drop_handler()
        .title("UNICREW Beta")
        .inner_size(860., 780.)
        .min_inner_size(340., 380.)
        .visible(!cfg!(test))
        .build();
    match result {
        Ok(window) => NewWindowResponse::Create { window },
        Err(error) => {
            eprintln!("会話用の窓を開けませんでした: {error}");
            NewWindowResponse::Deny
        }
    }
}

// Tauri が設定から作るメイン窓一つだけに、起動前に新しい窓の受け口を付ける。
pub(super) fn prepare(context: &mut tauri::Context<Wry>) {
    for config in &mut context.config_mut().app.windows {
        if config.label == "main" {
            config.create = false;
        }
    }
}

/// 作っている途中でもう一度頼まれたら、何もしない。
/// WebView2 の用意を待つあいだも、2回目の起動の知らせは届く。その中で作ると、同じ窓が2つできる。
fn once<T>(making: &AtomicBool, make: impl FnOnce() -> T) -> Option<T> {
    if making.swap(true, Ordering::SeqCst) {
        return None;
    }
    let made = make();
    making.store(false, Ordering::SeqCst);
    Some(made)
}

pub(super) fn create_main(app: &AppHandle) -> tauri::Result<()> {
    static MAKING: AtomicBool = AtomicBool::new(false);
    once(&MAKING, || build_main(app)).unwrap_or(Ok(()))
}

/// 前に動いていた UNICREW の画面の処理（WebView2）が終わるまで待つ。終わったら true。
/// 残っているあいだは新しい画面を作れない。PC が混み合っていると、「終了」のあと10秒以上残る（2026-12-28 実測）。
/// WebView2 は、動いているあいだ保存先の lockfile を開いたままにする。
/// 在るかどうかでは見ない：電源が落ちてファイルだけ残ると、だれも使っていないのに時間いっぱい待ってしまう。
#[cfg(windows)]
pub(super) fn wait_for_last_view(data: &std::path::Path, limit: std::time::Duration) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const IN_USE: i32 = 32; // ERROR_SHARING_VIOLATION
    let lock = data.join("EBWebView").join("lockfile");
    // ふつうの開き方では、動いている間も開けてしまう（読むことは許している）。独り占めの開き方で断られたら、使われている。
    let alone = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .clone();
    let end = std::time::Instant::now() + limit;
    while alone
        .open(&lock)
        .is_err_and(|e| e.raw_os_error() == Some(IN_USE))
    {
        if std::time::Instant::now() >= end {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    true
}

/// 動いている WebView2 と同じ開き方で lockfile を持つ（試験用）。読むことだけを許し、閉じるとファイルも消える。
#[cfg(all(test, windows))]
pub(super) fn hold_like_webview(data: &std::path::Path) -> std::fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    const SHARE_READ: u32 = 1;
    const DELETE_ON_CLOSE: u32 = 0x0400_0000;
    std::fs::create_dir_all(data.join("EBWebView")).unwrap();
    std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .share_mode(SHARE_READ)
        .custom_flags(DELETE_ON_CLOSE)
        .open(data.join("EBWebView").join("lockfile"))
        .unwrap()
}

fn build_main(app: &AppHandle) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "main window"))?;
    let owner = app.clone();
    let main = WebviewWindowBuilder::from_config(app, config)?
        .on_new_window(move |url, features| child(&owner, url, features));
    // Windows では OS の題名の行（アイコン・「UNICREW Beta」・3つのボタンの行）を出さない。
    // 3つのボタンは画面のいちばん上の行の右に出す（components/WindowButtons.tsx）。
    // 窓を作るときに外す。後から外すと、上の端をつかんで大きさを変える受け口が付かない（tauri-runtime-wry）。
    #[cfg(windows)]
    let main = main.decorations(false).initialization_script(OWN_BUTTONS);
    #[cfg(test)]
    let main = main.on_document_title_changed(|window, title| {
        window.set_title(&title).expect("window title");
    });
    let main = main.build()?;
    // 部品（tauri-runtime-wry 2.11）は、画面を作れなくても成功を返す。窓の番号を聞いて、本当に在るかを確かめる。
    // 確かめないと、窓の無いまま動き続け、もう一度起動しても何も出ない。
    #[cfg(windows)]
    main.hwnd()?;
    #[cfg(not(windows))]
    let _ = main;
    Ok(())
}

pub(super) fn close_views(app: &AppHandle) {
    for (label, view) in app.webview_windows() {
        if label.starts_with(PREFIX) {
            if let Err(error) = view.destroy() {
                eprintln!("会話用の窓を閉じられませんでした: {error}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asking_again_while_making_the_window_makes_nothing() {
        let making = AtomicBool::new(false);
        let mut made = 0;
        let outer = once(&making, || {
            made += 1;
            once(&making, || made += 1).is_none()
        });
        assert_eq!((outer, made), (Some(true), 1));
        // 終わったあとは、また作れる（会話の窓を閉じて、開き直したとき）。
        assert_eq!(once(&making, || 2), Some(2));
    }

    #[cfg(windows)]
    #[test]
    fn starting_waits_for_the_last_view_to_end() {
        use std::sync::Arc;
        use std::time::{Duration, Instant};
        let data = tempfile::tempdir().unwrap();
        let limit = Duration::from_secs(20);
        let at_once = |when: &str| {
            let start = Instant::now();
            assert!(wait_for_last_view(data.path(), limit), "{when}");
            assert!(start.elapsed() < Duration::from_secs(10), "{when}");
        };
        at_once("前の画面が無い（初めての起動・ふだんの起動）");
        let lock = data.path().join("EBWebView").join("lockfile");
        std::fs::create_dir_all(lock.parent().unwrap()).unwrap();
        std::fs::write(&lock, "").unwrap();
        at_once("電源が落ちて、ファイルだけ残った");
        let in_use = hold_like_webview(data.path());
        // 残り続けるときは、決めた時間であきらめる。
        assert!(!wait_for_last_view(data.path(), Duration::from_millis(300)));
        // 終わるまで待ち、終わったら時間いっぱいまで待たずに始める。
        let ended = Arc::new(AtomicBool::new(false));
        let ends = ended.clone();
        let old = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(500));
            ends.store(true, Ordering::SeqCst);
            drop(in_use);
        });
        at_once("前の画面が終わった");
        assert!(ended.load(Ordering::SeqCst));
        old.join().unwrap();
    }

    #[test]
    fn control_can_only_select_a_numbered_conversation() {
        assert_eq!(label("42").unwrap(), "conversation-42");
        for invalid in [
            "",
            "0",
            "01",
            "main",
            "editor",
            "preview",
            "conversation-42",
            "+42",
            " 1",
        ] {
            assert!(label(invalid).is_err());
        }
        let first = reserve().unwrap();
        assert!(reserve().is_err());
        release(first);
        let second = reserve().unwrap();
        release(first);
        assert_eq!(REQUEST.load(Ordering::Acquire), second);
        release(second);
        // 外のページは、予約があっても開かない。予約した窓は1回だけ開く。
        let third = reserve().unwrap();
        for outside in ["https://example.com/", "http://127.0.0.1/", "mailto:a@example.com", "file:///a.txt"] {
            assert_eq!(reserved(&Url::parse(outside).unwrap()), None);
        }
        let empty = Url::parse("about:blank").unwrap();
        assert_eq!(reserved(&empty), Some(third));
        assert_eq!(reserved(&empty), None);
    }

    #[test]
    fn only_an_empty_document_hosts_conversation_content() {
        assert!(blank(&Url::parse("about:blank").unwrap()));
        for other in [
            "https://localhost/",
            "about:blank#extra",
            "about:blank?test",
            "file:///a.txt",
            "data:text/plain,test",
        ] {
            assert!(!blank(&Url::parse(other).unwrap()));
        }
    }
}
