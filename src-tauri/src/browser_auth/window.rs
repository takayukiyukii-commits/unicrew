//! 認証用の空の親窓に、Tauri の IPC も一般ブラウザの操作経路も持たない WebView2 を載せる。
use super::model::{Registration, INACTIVE};
use crate::{browser_surface::destination, ui_lang::tr};
use std::{
    cell::{Cell, RefCell},
    path::PathBuf,
    rc::Rc,
};
use tauri::{Manager, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings4;
use windows::core::Interface;
use wry::{WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

struct Frame {
    attempt: String,
    host: WebviewWindow,
    view: WebView,
    revision: Rc<Cell<u64>>,
    _context: WebContext,
}

thread_local! {
    static FRAME: RefCell<Option<Rc<Frame>>> = const { RefCell::new(None) };
    static SESSION: RefCell<Option<(WebView, WebContext)>> = const { RefCell::new(None) };
}

// データフォルダーを共有しても最後の WebView を閉じるとセッション Cookie が失われる。
// WebView2 に管理を任せたまま、表示・移動・読取の入口がない空の枠を許可中だけ保持する。
pub(super) fn blank(context: &mut WebContext) -> WebViewBuilder<'_> {
    crate::browser_surface::native::builder(context, false)
        .with_visible(false)
        .with_navigation_handler(|_| false)
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_download_started_handler(|_, _| false)
}

pub(super) fn session(
    owner: &WebviewWindow,
    path: PathBuf,
) -> Result<(WebView, WebContext), &'static str> {
    let mut context = WebContext::new(Some(path));
    let view = blank(&mut context)
        .build_as_child(owner)
        .map_err(|_| INACTIVE)?;
    secure(&view)?;
    Ok((view, context))
}

pub(super) fn keep(value: Option<(WebView, WebContext)>) {
    let old = SESSION.with(|slot| slot.replace(value));
    drop(old);
}

pub(super) fn build_host(
    owner: &WebviewWindow,
    id: &str,
    site: &str,
) -> Result<WebviewWindow, &'static str> {
    let blank = tauri::Url::parse("about:blank").map_err(|_| INACTIVE)?;
    WebviewWindowBuilder::new(
        owner.app_handle(),
        format!("login-{id}"),
        tauri::WebviewUrl::External(blank),
    )
    .on_navigation(|url| url.as_str() == "about:blank")
    .title(format!(
        "{} · {site} · UNICREW",
        tr("本人のログイン", "Sign in yourself")
    ))
    .visible(false)
    .devtools(false)
    .content_protected(true)
    .disable_drag_drop_handler()
    .inner_size(880.0, 680.0)
    .min_inner_size(320.0, 340.0)
    .center()
    .build()
    .map_err(|_| INACTIVE)
}

pub(super) fn protected(host: &WebviewWindow) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE,
    };
    let Ok(hwnd) = host.hwnd() else {
        return false;
    };
    let mut affinity = 0;
    // 窓の作成ライブラリは設定失敗を返さない。OS側の設定を読み直してからページを載せる。
    unsafe {
        GetWindowDisplayAffinity(hwnd.0, &mut affinity) != 0 && affinity == WDA_EXCLUDEFROMCAPTURE
    }
}

pub(super) fn builder<'a>(
    context: &'a mut WebContext,
    site: String,
    revision: Rc<Cell<u64>>,
) -> WebViewBuilder<'a> {
    crate::browser_surface::native::builder(context, false)
        .with_browser_accelerator_keys(false)
        .with_navigation_handler(move |raw| {
            revision.set(revision.get().wrapping_add(1));
            destination(&raw).is_ok_and(|url| url.origin().ascii_serialization() == site)
        })
        .with_download_started_handler(|_, _| false)
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
}

pub(super) fn secure(view: &WebView) -> Result<(), &'static str> {
    // 古いランタイムが自動保存の無効化に対応しなければ、ログインページを開かない。
    unsafe {
        let settings = view.webview().Settings().map_err(|_| INACTIVE)?;
        settings
            .SetAreDevToolsEnabled(false)
            .map_err(|_| INACTIVE)?;
        settings
            .SetAreDefaultContextMenusEnabled(false)
            .map_err(|_| INACTIVE)?;
        settings
            .SetIsStatusBarEnabled(false)
            .map_err(|_| INACTIVE)?;
        settings
            .SetIsWebMessageEnabled(false)
            .map_err(|_| INACTIVE)?;
        let extra = settings
            .cast::<ICoreWebView2Settings4>()
            .map_err(|_| INACTIVE)?;
        extra
            .SetIsPasswordAutosaveEnabled(false)
            .map_err(|_| INACTIVE)?;
        extra
            .SetIsGeneralAutofillEnabled(false)
            .map_err(|_| INACTIVE)?;
    }
    Ok(())
}

fn find(id: &str) -> Result<Rc<Frame>, &'static str> {
    FRAME.with(|s| {
        s.borrow()
            .as_ref()
            .filter(|f| f.attempt == id)
            .cloned()
            .ok_or(INACTIVE)
    })
}

fn resize(view: &WebView, width: u32, height: u32) -> Result<(), &'static str> {
    view.set_bounds(wry::Rect {
        position: wry::dpi::PhysicalPosition::new(0, 0).into(),
        size: wry::dpi::PhysicalSize::new(width.max(1), height.max(1)).into(),
    })
    .map_err(|_| INACTIVE)
}

pub(super) fn show(
    owner: &WebviewWindow,
    host: &WebviewWindow,
    id: &str,
    config: Registration,
    directory: PathBuf,
) -> Result<(), &'static str> {
    if !protected(host) {
        return Err(INACTIVE);
    }
    let revision = Rc::new(Cell::new(0));
    let mut context = WebContext::new(Some(directory));
    let view = builder(&mut context, config.site.clone(), revision.clone())
        .build_as_child(host)
        .map_err(|_| INACTIVE)?;
    secure(&view)?;
    let size = host.inner_size().map_err(|_| INACTIVE)?;
    resize(&view, size.width, size.height)?;
    view.load_url(&config.address()).map_err(|_| INACTIVE)?;
    view.set_visible(true).map_err(|_| INACTIVE)?;
    // WebView2 の生成時はメッセージループが再入し得る。取り消し後の窓を表へ出さない。
    super::check_opening(id)?;
    let frame = Rc::new(Frame {
        attempt: id.to_owned(),
        host: host.clone(),
        view,
        revision,
        _context: context,
    });
    FRAME.with(|slot| {
        if slot.borrow().is_some() {
            return Err(INACTIVE);
        }
        *slot.borrow_mut() = Some(frame);
        Ok(())
    })?;
    let owner = owner.clone();
    let attempt = id.to_owned();
    host.on_window_event(move |event| match event {
        WindowEvent::Resized(size) => {
            if let Ok(f) = find(&attempt) {
                if resize(&f.view, size.width, size.height).is_err() {
                    super::cancel(&owner, &attempt);
                }
            }
        }
        WindowEvent::CloseRequested { api, .. } if find(&attempt).is_ok() => {
            api.prevent_close();
            super::cancel(&owner, &attempt);
        }
        WindowEvent::Destroyed if find(&attempt).is_ok() => super::cancel(&owner, &attempt),
        _ => {}
    });
    focus(id)
}

pub(super) fn focus(id: &str) -> Result<(), &'static str> {
    let f = find(id)?;
    f.host.show().map_err(|_| INACTIVE)?;
    f.host.unminimize().map_err(|_| INACTIVE)?;
    f.host.set_focus().map_err(|_| INACTIVE)?;
    f.view.focus().map_err(|_| INACTIVE)
}

pub(super) fn revision(id: &str, config: &Registration, exact: bool) -> Result<u64, &'static str> {
    let f = find(id)?;
    let raw = f.view.url().map_err(|_| INACTIVE)?;
    if !protected(&f.host)
        || !f.host.is_visible().unwrap_or(false)
        || f.host.is_minimized().unwrap_or(true)
        || destination(&raw)?.origin().ascii_serialization() != config.site
        || (exact && raw != config.address())
    {
        return Err(INACTIVE);
    }
    Ok(f.revision.get())
}

pub(super) fn evaluate(
    id: &str,
    config: &Registration,
    expected: u64,
    exact: bool,
    script: &str,
) -> Result<tokio::sync::oneshot::Receiver<bool>, &'static str> {
    if revision(id, config, exact)? != expected {
        return Err(INACTIVE);
    }
    let f = find(id)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let reply = RefCell::new(Some(tx));
    f.view
        .evaluate_script_with_callback(script, move |raw| {
            if let Some(tx) = reply.borrow_mut().take() {
                let _ = tx.send(raw == "true");
            }
        })
        .map_err(|_| INACTIVE)?;
    Ok(rx)
}

pub(super) fn close(id: &str) -> Result<(), &'static str> {
    let previous = FRAME.with(|s| {
        let mut frame = s.borrow_mut();
        if frame.as_ref().is_some_and(|f| f.attempt == id) {
            frame.take()
        } else {
            None
        }
    });
    let Some(frame) = previous else {
        return Err(INACTIVE);
    };
    let host = frame.host.clone();
    let alone = Rc::strong_count(&frame) == 1;
    drop(frame);
    host.destroy().map_err(|_| INACTIVE)?;
    if !alone {
        return Err(INACTIVE);
    }
    Ok(())
}

pub(super) fn dismiss(id: &str) {
    if find(id).is_ok() && close(id).is_err() {
        eprintln!("認証専用の窓を閉じられませんでした");
    }
}
