//! 依頼用の一時タブに限り、画面で確認した操作を一度だけ行う。
//! ページに Tauri を注入しない。入力はデータとして固定のコードへ渡す。
use crate::browser_surface::{destination, valid_id};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::WebviewWindow;

const INVALID: &str = "PREVIEW_INACTIVE";
const CHECK: &str = include_str!("browser_assist.js");

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Operation {
    Click,
    Fill,
    Select,
    Scroll,
    Hover,
    Check,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Query {
    Dialog {},
    Answer {
        ticket: String,
        accept: bool,
        text: Option<String>,
    },
    Snapshot {},
    Evaluate {
        expression: String,
    },
    Wait {
        selector: Option<String>,
        text: Option<String>,
    },
    Act {
        op: Operation,
        selector: String,
        value: Option<String>,
        expected: Option<String>,
    },
}

fn input(raw: &str, max: usize) -> bool {
    !raw.trim().is_empty() && raw.len() <= max && !raw.chars().any(char::is_control)
}

fn valid(request: &Query) -> bool {
    let small = |s: &str| input(s, 512);
    let value_ok = |s: &String| s.len() <= 2048 && !s.chars().any(char::is_control);
    match request {
        Query::Dialog {} | Query::Snapshot {} => true,
        Query::Answer {
            ticket,
            accept,
            text,
        } => {
            input(ticket, 24)
                && ticket.bytes().all(|v| v.is_ascii_digit())
                && text.as_ref().is_none_or(|s| *accept && value_ok(s))
        }
        Query::Evaluate { expression } => input(expression, 1024),
        Query::Wait { selector, text } => {
            (selector.is_some() || text.is_some())
                && selector.as_deref().is_none_or(small)
                && text.as_deref().is_none_or(small)
        }
        Query::Act {
            op,
            selector,
            value,
            expected,
        } => {
            small(selector)
                && (value.is_some()
                    == (expected.is_some() && matches!(op, Operation::Fill | Operation::Select)))
                && value.as_ref().is_none_or(value_ok)
                && expected.as_deref().is_none_or(|s| input(s, 4096))
        }
    }
}

fn script(expected_url: &str, request: &Query) -> Result<String, &'static str> {
    if !valid(request) || matches!(request, Query::Dialog {} | Query::Answer { .. }) {
        return Err(INVALID);
    }
    let json = serde_json::to_string(&(expected_url, request)).map_err(|_| INVALID)?;
    Ok(format!("({CHECK})({json})"))
}

#[tauri::command]
pub(crate) async fn inspect_page(
    window: WebviewWindow,
    id: String,
    url: String,
    request: Query,
) -> Result<Value, String> {
    if window.label() != "main"
        || !valid_id(&id)
        || !id.starts_with("ucp-")
        || destination(&url).is_err()
        || !valid(&request)
    {
        return Err(INVALID.to_owned());
    }
    #[cfg(not(windows))]
    {
        Err(INVALID.to_owned())
    }
    #[cfg(windows)]
    native::perform(&window, id, url, request)
        .await
        .map_err(str::to_owned)
}

#[cfg(windows)]
pub(crate) use native::Dialogs;

#[cfg(windows)]
mod native {
    use super::*;
    use crate::browser_surface::native::present;
    use serde_json::json;
    use std::{
        cell::RefCell,
        rc::Rc,
        sync::atomic::{AtomicU64, Ordering},
        time::Duration,
    };
    use webview2_com::{
        take_pwstr, Microsoft::Web::WebView2::Win32::*, ScriptDialogOpeningEventHandler,
    };
    use windows::core::{HSTRING, PWSTR};
    use wry::{WebView, WebViewExtWindows};

    struct Pending {
        args: ICoreWebView2ScriptDialogOpeningEventArgs,
        deferral: ICoreWebView2Deferral,
        ticket: String,
        kind: &'static str,
        message: String,
    }
    impl Drop for Pending {
        fn drop(&mut self) {
            // 画面を閉じた場合と時間切れは不許可で返す。
            if unsafe { self.deferral.Complete() }.is_err() {
                eprintln!("確認を待っていたページへの返答を終了できませんでした");
            }
        }
    }
    #[derive(Default)]
    pub(crate) struct Dialogs {
        pending: Rc<RefCell<Option<Pending>>>,
        opened: Rc<RefCell<Option<tokio::sync::oneshot::Sender<()>>>>,
    }

    impl Dialogs {
        pub(crate) fn cancel(&self) {
            let pending = self.pending.borrow_mut().take();
            drop(pending);
        }
        fn discard(&self, ticket: &str) {
            if self
                .pending
                .borrow()
                .as_ref()
                .is_some_and(|p| p.ticket == ticket)
            {
                self.cancel();
            }
        }
        fn details(&self) -> Value {
            let pending = self.pending.borrow();
            json!({"dialog":pending.as_ref().map(|p|json!({"ticket":p.ticket,"kind":p.kind,"message":p.message}))})
        }
        fn answer(
            &self,
            ticket: &str,
            accept: bool,
            text: Option<String>,
        ) -> Result<Value, &'static str> {
            if !self
                .pending
                .borrow()
                .as_ref()
                .is_some_and(|p| p.ticket == ticket && (text.is_none() || p.kind == "prompt"))
            {
                return Err(INVALID);
            }
            let pending = self.pending.borrow_mut().take().ok_or(INVALID)?;
            if accept {
                // WebView2 のイベントと同じスレッド上で、承認した質問だけに応答。
                unsafe {
                    if let Some(text) = text {
                        pending
                            .args
                            .SetResultText(&HSTRING::from(text))
                            .map_err(|_| INVALID)?;
                    }
                    pending.args.Accept().map_err(|_| INVALID)?;
                }
            }
            drop(pending);
            Ok(json!({"answered":true}))
        }
        pub(crate) fn attach(
            view: &WebView,
            window: &WebviewWindow,
            id: &str,
            url: &tauri::Url,
        ) -> Result<Self, &'static str> {
            let parent = window.clone();
            let id = id.to_owned();
            Self::register(view, url, move |ticket| {
                let parent = parent.clone();
                let id = id.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(75)).await;
                    if parent
                        .run_on_main_thread(move || {
                            if let Ok(page) = present("main", &id) {
                                if let Some(wait) = &page.dialogs {
                                    wait.discard(&ticket);
                                }
                            }
                        })
                        .is_err()
                    {
                        eprintln!("ページの質問の期限を確認できませんでした");
                    }
                });
            })
        }

        fn register(
            view: &WebView,
            url: &tauri::Url,
            expire: impl Fn(String) + 'static,
        ) -> Result<Self, &'static str> {
            let current = Self::default();
            let weak = Rc::downgrade(&current.pending);
            let notify = Rc::downgrade(&current.opened);
            let origin = url.origin();
            let web = view.webview();
            let mut token = 0;
            // 閲覧画面の確認を保留し、通常のブラウザーや別サイトの質問と混ぜない。
            unsafe {
                web.Settings()
                    .and_then(|s| s.SetAreDefaultScriptDialogsEnabled(false))
                    .map_err(|_| INVALID)?;
                web.add_ScriptDialogOpening(
                    &ScriptDialogOpeningEventHandler::create(Box::new(move |_, args| {
                        static NEXT: AtomicU64 = AtomicU64::new(1);
                        let (Some(args), Some(state)) = (args, weak.upgrade()) else {
                            return Ok(());
                        };
                        if state.borrow().is_some() {
                            return Ok(());
                        }
                        let mut uri = PWSTR::null();
                        args.Uri(&mut uri)?;
                        let Ok(source) = destination(&take_pwstr(uri)) else {
                            return Ok(());
                        };
                        if source.origin() != origin {
                            return Ok(());
                        }
                        let mut kind = Default::default();
                        args.Kind(&mut kind)?;
                        let name = match kind {
                            COREWEBVIEW2_SCRIPT_DIALOG_KIND_ALERT => "alert",
                            COREWEBVIEW2_SCRIPT_DIALOG_KIND_CONFIRM => "confirm",
                            COREWEBVIEW2_SCRIPT_DIALOG_KIND_PROMPT => "prompt",
                            COREWEBVIEW2_SCRIPT_DIALOG_KIND_BEFOREUNLOAD => "beforeunload",
                            _ => return Ok(()),
                        };
                        let mut msg = PWSTR::null();
                        args.Message(&mut msg)?;
                        let message = take_pwstr(msg);
                        if message.len() > 4096 {
                            return Ok(());
                        }
                        let ticket = NEXT.fetch_add(1, Ordering::Relaxed).to_string();
                        let deferral = args.GetDeferral()?;
                        *state.borrow_mut() = Some(Pending {
                            args,
                            deferral,
                            ticket: ticket.clone(),
                            kind: name,
                            message,
                        });
                        if let Some(signal) = notify.upgrade().and_then(|p| p.borrow_mut().take()) {
                            let _ = signal.send(());
                        }
                        expire(ticket);
                        Ok(())
                    })),
                    &mut token,
                )
                .map_err(|_| INVALID)?;
            }
            Ok(current)
        }
    }

    #[cfg(test)]
    #[test]
    #[ignore = "Windows の非表示の試験窓と WebView2 を使用"]
    fn assisted_webview() {
        use std::time::Instant;
        use tao::{
            event_loop::{ControlFlow, EventLoopBuilder},
            platform::{run_return::EventLoopExtRunReturn, windows::EventLoopBuilderExtWindows},
            window::WindowBuilder,
        };
        let mut events = EventLoopBuilder::new().with_any_thread(true).build();
        let host = WindowBuilder::new()
            .with_visible(false)
            .with_inner_size(tao::dpi::PhysicalSize::new(700, 500))
            .build(&events)
            .unwrap();
        let root = tempfile::tempdir().unwrap();
        let mut context = wry::WebContext::new(Some(root.path().to_path_buf()));
        let view=crate::browser_surface::native::builder(&mut context,true)
            .with_custom_protocol("sample".into(),|_,_|{
                let html=r#"<!doctype html><meta charset="utf-8"><title>TEST</title>
                <h1>見出し</h1><input id="q" value="omit"><button id="b" onclick="document.title=confirm('Test dialog')?'yes':'no'">試す</button>"#;
                wry::http::Response::builder().header("Content-Type","text/html; charset=utf-8")
                    .body(std::borrow::Cow::Borrowed(html.as_bytes())).unwrap()
            }).with_url("sample://localhost/assist").build_as_child(&host).unwrap();
        view.set_bounds(wry::Rect {
            position: tao::dpi::PhysicalPosition::new(0, 0).into(),
            size: tao::dpi::PhysicalSize::new(700, 500).into(),
        })
        .unwrap();
        view.set_visible(true).unwrap();
        let mut wait = |ready: &dyn Fn() -> bool| {
            let until = Instant::now() + Duration::from_secs(8);
            events.run_return(|_, _, flow| {
                *flow = if ready() || Instant::now() >= until {
                    ControlFlow::Exit
                } else {
                    ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(25))
                };
            });
            assert!(ready());
        };
        wait(&|| view.url().is_ok_and(|s| s.ends_with("/assist")));
        let url = view.url().unwrap();
        let dialogs = Dialogs::register(&view, &destination(&url).unwrap(), |_| {}).unwrap();
        // スクリプトの確認設定は、設定を反映した後に移動する本番のタブと同じ順で使う。
        let loaded = std::sync::Arc::new(std::sync::OnceLock::new());
        let count = loaded.clone();
        view.load_url(&(url.clone() + "?review=1")).unwrap();
        wait(&|| view.url().is_ok_and(|s| s.ends_with("?review=1")));
        let url = view.url().unwrap();
        view.evaluate_script_with_callback("document.readyState", move |raw| {
            count.set(raw).unwrap()
        })
        .unwrap();
        wait(&|| loaded.get().is_some());
        let mut ask = |request: Query| {
            let received = std::sync::Arc::new(std::sync::OnceLock::new());
            let clone = received.clone();
            view.evaluate_script_with_callback(&script(&url, &request).unwrap(), move |raw| {
                clone.set(raw).unwrap()
            })
            .unwrap();
            wait(&|| received.get().is_some());
            let raw = received.get().unwrap();
            serde_json::from_str::<Value>(&raw).unwrap()
        };
        let shot = ask(Query::Snapshot {});
        assert_eq!(shot["title"], "TEST");
        assert_eq!(shot["controls"][1]["selector"], "#b");
        assert!(!shot.to_string().contains("omit"));
        let click = |expected| Query::Act {
            op: Operation::Click,
            selector: "#b".to_owned(),
            value: None,
            expected,
        };
        let before = ask(click(None));
        assert_eq!(ask(click(Some("changed".to_owned())))["ok"], false);
        let expected = before["expected"].as_str().unwrap().to_owned();
        let (sender, mut signal) = tokio::sync::oneshot::channel();
        *dialogs.opened.borrow_mut() = Some(sender);
        let answer = std::sync::Arc::new(std::sync::OnceLock::new());
        let output = answer.clone();
        view.evaluate_script_with_callback(
            &script(&url, &click(Some(expected))).unwrap(),
            move |raw| output.set(raw).unwrap(),
        )
        .unwrap();
        wait(&|| dialogs.pending.borrow().is_some() || answer.get().is_some());
        assert!(
            dialogs.pending.borrow().is_some(),
            "操作の返答 {:?}",
            answer.get()
        );
        signal.try_recv().unwrap();
        let info = dialogs.details();
        assert_eq!(info["dialog"]["message"], "Test dialog");
        assert!(dialogs.answer("0", true, None).is_err());
        dialogs
            .answer(info["dialog"]["ticket"].as_str().unwrap(), true, None)
            .unwrap();
        wait(&|| answer.get().is_some());
        assert!(dialogs.pending.borrow().is_none());
        let result = std::sync::Arc::new(std::sync::OnceLock::new());
        let output = result.clone();
        view.evaluate_script_with_callback(
            &script(
                &url,
                &Query::Evaluate {
                    expression: "document.title".into(),
                },
            )
            .unwrap(),
            move |raw| output.set(raw).unwrap(),
        )
        .unwrap();
        wait(&|| result.get().is_some());
        assert!(result.get().unwrap().contains("yes"));
    }

    pub(super) async fn perform(
        window: &WebviewWindow,
        id: String,
        url: String,
        request: Query,
    ) -> Result<Value, &'static str> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let (opened, waiting) = tokio::sync::oneshot::channel();
        let parent = window.clone();
        window
            .run_on_main_thread(move || {
                let Ok(page) = present("main", &id) else {
                    return;
                };
                let Some(dialogs) = &page.dialogs else {
                    return;
                };
                let view = &page.view;
                let mut shown = Default::default();
                if !parent.is_visible().unwrap_or(false)
                    || parent.is_minimized().unwrap_or(true)
                    || unsafe { view.controller().IsVisible(&mut shown) }.is_err()
                    || !shown.as_bool()
                    || view.url().as_deref().ok() != Some(url.as_str())
                {
                    return;
                }
                match request {
                    Query::Dialog {} => {
                        let _ = tx.send(Ok(dialogs.details()));
                    }
                    Query::Answer {
                        ticket,
                        accept,
                        text,
                    } => {
                        let _ = tx.send(dialogs.answer(&ticket, accept, text));
                    }
                    op => {
                        if dialogs.pending.borrow().is_some() {
                            return;
                        }
                        let Ok(code) = script(&url, &op) else {
                            return;
                        };
                        // confirm 等が開くと元のクリックの完了も止まる。承認待ちを先に返し、再クリックさせない。
                        if matches!(
                            op,
                            Query::Act {
                                expected: Some(_),
                                ..
                            }
                        ) {
                            *dialogs.opened.borrow_mut() = Some(opened);
                        }
                        let channel = RefCell::new(Some(tx));
                        if view
                            .evaluate_script_with_callback(&code, move |raw| {
                                let Some(reply) = channel.borrow_mut().take() else {
                                    return;
                                };
                                let value = (raw.len() <= 32768)
                                    .then(|| serde_json::from_str::<Value>(&raw).ok())
                                    .flatten()
                                    .filter(|v| {
                                        v.is_object()
                                            && v.get("ok").and_then(Value::as_bool) == Some(true)
                                    });
                                let _ = reply.send(value.ok_or(INVALID));
                            })
                            .is_err()
                        {
                            eprintln!("確認用タブで選んだ操作を実行できませんでした");
                        }
                    }
                }
            })
            .map_err(|_| INVALID)?;
        tokio::select! {
            biased;
            Ok(())=waiting=>Ok(json!({"dialogPending":true})),
            value=rx=>value.map_err(|_|INVALID)?,
            _=tokio::time::sleep(Duration::from_secs(4))=>Err(INVALID),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn arguments_are_data_and_no_raw_code_is_an_operation() {
        for value in [
            json!({"action":"script","code":"foo"}),
            json!({"action":"snapshot","full":true}),
            json!({"action":"act","selector":"button","op":"unknown"}),
        ] {
            assert!(serde_json::from_value::<Query>(value).is_err());
        }
        let q = Query::Act {
            op: Operation::Fill,
            selector: "#abc".into(),
            value: Some("a\"b)".into()),
            expected: Some("approved".into()),
        };
        let code = script("https://example.test/", &q).unwrap();
        assert!(code.ends_with(r#""value":"a\"b)","expected":"approved"}])"#));
        assert!(!CHECK.contains("eval(") && !CHECK.contains("new Function"));
    }
    #[test]
    fn mismatched_inputs_and_replies_are_blocked() {
        for value in [
            json!({"action":"wait"}),
            json!({"action":"act","selector":"button","op":"click","value":"text"}),
            json!({"action":"answer","ticket":"3","accept":false,"text":"yes"}),
            json!({"action":"answer","ticket":"bad","accept":true}),
            json!({"action":"evaluate","expression":"a\nb"}),
        ] {
            assert!(!valid(&serde_json::from_value(value).unwrap()));
        }
    }
}
