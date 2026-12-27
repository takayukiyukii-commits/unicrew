//! 本人が RUNner の承認を扱う専用窓。依頼の内容や判定、認証情報をアプリに取り込まない。
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

const LABEL: &str = "runner-approvals";
const ENTRY: &str = "https://hub.uni-core.jp/app/run/approvals?view=unicrew";
const FAILED: &str = "RUNNER_APPROVALS_UNAVAILABLE";

// ログイン・多要素認証・組織の確認も、同じ Hub のページで行う。
fn hub(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("hub.uni-core.jp")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}

// URL、依頼のID、承認の可否はいずれも呼び出し側から受け取らない。
#[tauri::command]
pub(super) async fn runner_approvals(window: WebviewWindow) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err(FAILED);
    }
    let app = window.app_handle();
    if let Some(current) = app.get_webview_window(LABEL) {
        // 途中の本人確認や入力を、開き直しで消さない。
        if !cfg!(test) {
            current.unminimize().map_err(|_| FAILED)?;
            current.show().map_err(|_| FAILED)?;
            current.set_focus().map_err(|_| FAILED)?;
        }
        return Ok(());
    }
    #[cfg(not(test))]
    let (url, directory) = (
        Url::parse(ENTRY).map_err(|_| FAILED)?,
        app.path().app_local_data_dir().map_err(|_| FAILED)?,
    );
    #[cfg(test)]
    let LocalPage(url, directory) = app.state::<LocalPage>().inner().clone();
    // 仕事用ブラウザーのタブとは独立。AI操作・撮影・ページ読取やアプリの権限を登録しない。
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url.clone()))
        .title("RUNner · hub.uni-core.jp · UNICREW")
        .on_navigation(move |next| if cfg!(test) { next == &url } else { hub(next) })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .incognito(true)
        .data_directory(directory.join(LABEL))
        .devtools(false)
        .content_protected(true)
        .disable_drag_drop_handler()
        .inner_size(900., 720.)
        .min_inner_size(360., 440.)
        .center()
        .visible(!cfg!(test));
    #[cfg(test)]
    let builder = builder.on_document_title_changed(|view, title| {
        view.set_title(&title).expect("合成画面の題名");
    });
    builder.build().map_err(|_| FAILED)?;
    Ok(())
}

pub(super) fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        if window.destroy().is_err() {
            eprintln!("[unicrew] RUNner の本人確認用の窓を閉じられませんでした");
        }
    }
}

#[cfg(test)]
#[derive(Clone)]
pub(super) struct LocalPage(pub Url, pub std::path::PathBuf);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entry_and_sign_in_stay_on_the_same_hub() {
        let entry = Url::parse(ENTRY).unwrap();
        assert_eq!(entry.path(), "/app/run/approvals");
        assert_eq!(entry.query(), Some("view=unicrew"));
        assert!(hub(&entry));
        for path in [
            "/login?next=%2Fapp%2Frun%2Fapprovals",
            "/mfa-challenge",
            "/app/settings/security",
            "/access-blocked",
            "/logout",
        ] {
            assert!(hub(&entry.join(path).unwrap()));
        }
        for other in [
            "http://hub.uni-core.jp/",
            "https://hub.uni-core.jp:444/",
            "https://other.invalid/",
            "about:blank",
            "tauri://localhost/",
        ] {
            assert!(!hub(&Url::parse(other).unwrap()));
        }
    }
}
