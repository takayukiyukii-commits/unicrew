//! 一つの画面の接続と原稿を共有したまま、会話の描画先だけを別窓にする。
use std::sync::atomic::{AtomicU64, Ordering};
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

pub(super) fn create_main(app: &AppHandle) -> tauri::Result<()> {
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
    main.build()?;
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
