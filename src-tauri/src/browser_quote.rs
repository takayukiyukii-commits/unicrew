//! 人が表示中の通常タブで明示的に選んだ箇所だけを、引用前の確認用に返す。
//! 別窓や AI の操作用タブには接続せず、コードを外から受け取らない。
use crate::browser_surface::{destination, valid_id};
use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

const ERROR: &str = "QUOTE_INACTIVE";

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Pick {
    Start,
    Read,
    Stop,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(tag = "status", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum ResultView {
    Waiting,
    Stopped,
    Picked { selector: String, text: String },
}

fn response(raw: &str) -> Result<ResultView, String> {
    if raw.len() > 12_288 {
        return Err(ERROR.into());
    }
    let result: ResultView = serde_json::from_str(raw).map_err(|_| ERROR)?;
    if let ResultView::Picked { selector, text } = &result {
        if !selector.starts_with("body > ") || selector.len() > 1250 || text.chars().count() > 1200
        {
            return Err(ERROR.into());
        }
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn pick_web_quote(
    window: WebviewWindow,
    id: String,
    url: String,
    ticket: String,
    op: Pick,
) -> Result<ResultView, String> {
    if window.label() != "main"
        || id.starts_with("ucp-")
        || !valid_id(&id)
        || !valid_id(&ticket)
        || destination(&url).is_err()
    {
        return Err(ERROR.into());
    }
    #[cfg(not(windows))]
    {
        let _ = op;
        Err(ERROR.into())
    }
    #[cfg(windows)]
    {
        use crate::browser_surface::native::present;
        use std::{cell::RefCell, time::Duration};
        use wry::WebViewExtWindows;
        let args = serde_json::to_string(&(op, ticket)).map_err(|_| ERROR)?;
        let source = format!("({})({args})", include_str!("browser_quote.js"));
        let (send, receive) = tokio::sync::oneshot::channel();
        let parent = window.clone();
        window
            .run_on_main_thread(move || {
                let Ok(page) = present("main", &id) else {
                    return;
                };
                let view = &page.view;
                let mut visible = Default::default();
                if page.dialogs.is_some()
                    || view.url().ok().as_deref() != Some(url.as_str())
                    || (!matches!(op, Pick::Stop)
                        && (!parent.is_visible().unwrap_or(false)
                            || parent.is_minimized().unwrap_or(true)
                            || unsafe { view.controller().IsVisible(&mut visible) }.is_err()
                            || !visible.as_bool()))
                {
                    return;
                }
                let output = RefCell::new(Some(send));
                if view
                    .evaluate_script_with_callback(&source, move |raw| {
                        if let Some(send) = output.borrow_mut().take() {
                            let _ = send.send(response(&raw));
                        }
                    })
                    .is_err()
                {
                    eprintln!("表示中のページで引用箇所を確認できませんでした");
                }
            })
            .map_err(|_| ERROR)?;
        tokio::time::timeout(Duration::from_secs(3), receive)
            .await
            .map_err(|_| ERROR)?
            .map_err(|_| ERROR)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn allow_only_quote_data() {
        assert!(response(
            r#"{"status":"picked","selector":"body > p:nth-of-type(1)","text":"説明"}"#
        )
        .is_ok());
        assert!(response(
            r#"{"status":"picked","selector":"body > p:nth-of-type(1)","text":"","extra":1}"#
        )
        .is_err());
        assert!(response(r#"{"status":"picked","selector":"div","text":"説明"}"#).is_err());
        assert!(response(&"a".repeat(12289)).is_err());
    }
}
