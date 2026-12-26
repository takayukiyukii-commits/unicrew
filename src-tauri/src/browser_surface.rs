//! アプリ本体の画面とは別に、ウェブページを表示する専用の枠を作る。
//! この枠に Tauri のコマンド、アプリの記録、外部ブラウザーのデータは渡さない。
use serde::{Deserialize, Serialize};
use tauri::{Url, WebviewWindow};

const ERROR: &str = "BROWSER_SURFACE";
const INACTIVE: &str = "BROWSER_INACTIVE";
const UNSUPPORTED: &str = "BROWSER_UNAVAILABLE";

pub(crate) fn caller(label: &str) -> bool {
    matches!(label, "main" | "browser")
}

pub(crate) fn valid_id(id: &str) -> bool {
    (8..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn isolated(id: &str) -> bool {
    id.starts_with("ucp-")
        || id.starts_with("ucw-")
        || id.starts_with("uci-")
        || id.starts_with("ucm-")
}

// この4項目は本人が承認した接続の照合用。保存先は認証側で決め、外へ渡さない。
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Lease {
    site: String,
    profile: String,
    job: String,
    #[serde(rename = "connectionID")]
    connection_id: String,
}

fn workspace_target(url: &Url, site: &str) -> bool {
    url.scheme() == "https"
        && url.origin().ascii_serialization() == site
        && url.query().is_none()
        && url.fragment().is_none()
}

// 認証の戻り値を含むアドレスを表示状態や一般の読み取り API に渡さない。
pub(crate) fn public_location(url: &Url) -> bool {
    let ordinary = |url: &Url| {
        url.query_pairs().all(|(key, _)| {
            let name = key.to_ascii_lowercase().replace('-', "_");
            ![
                "token",
                "session",
                "password",
                "passcode",
                "secret",
                "signature",
                "credential",
                "cookie",
            ]
            .iter()
            .any(|word| name.contains(word))
                && !name.split('_').any(|part| {
                    matches!(
                        part,
                        "code"
                            | "state"
                            | "key"
                            | "auth"
                            | "authorization"
                            | "otp"
                            | "sig"
                            | "sid"
                            | "ticket"
                            | "assertion"
                            | "samlresponse"
                            | "jwt"
                    )
                })
                && name != "apikey"
        })
    };
    if !ordinary(url) {
        return false;
    }
    if let Some(hash) = url.fragment() {
        let mut fragment = url.clone();
        fragment.set_query(Some(hash.rsplit('?').next().unwrap_or_default()));
        if !ordinary(&fragment) {
            return false;
        }
    }
    true
}

pub(crate) fn destination(input: &str) -> Result<Url, &'static str> {
    if input.len() > 8192
        || input.trim() != input
        || input.contains('\\')
        || input.chars().any(char::is_control)
        || !input.split_once("://").is_some_and(|(_, rest)| {
            let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
            !host.is_empty() && !host.contains('@')
        })
    {
        return Err(ERROR);
    }
    let url = Url::parse(input).map_err(|_| ERROR)?;
    let host = url.host_str().ok_or(ERROR)?.trim_end_matches('.');
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || matches!(
            host,
            "" | "tauri.localhost" | "ipc.localhost" | "asset.localhost"
        )
    {
        return Err(ERROR);
    }
    Ok(url)
}

fn profile_key(profile: &str) -> Result<&str, &'static str> {
    if matches!(profile, "default" | "work" | "private")
        || profile.strip_prefix("p-").is_some_and(valid_id)
    {
        return Ok(profile);
    }
    Err(ERROR)
}

#[derive(Deserialize, Debug, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub(crate) struct Bounds {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

impl Bounds {
    fn bounded(mut self, width: u32, height: u32) -> Result<Self, &'static str> {
        self.width = self.width.min(width.saturating_sub(self.x));
        self.height = self.height.min(height.saturating_sub(self.y));
        if self.y < 24
            || self.width < 32
            || self.height < 24
            || self.x > 32768
            || self.y > 32768
            || self.width > 32768
            || self.height > 32768
        {
            return Err(ERROR);
        }
        Ok(self)
    }
}

#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Theme {
    System,
    Light,
    Dark,
}

#[derive(Deserialize, Debug, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub(crate) struct Display {
    bounds: Bounds,
    zoom: f64,
    theme: Theme,
    // 外側がページより狭いとき、指定した表示幅を保ったまま親枠の内側だけを見せる。
    #[serde(default, rename = "pageWidth")]
    page_width: u32,
    #[serde(default, rename = "scrollX")]
    scroll_x: u32,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Action {
    Open {
        profile: String,
        url: String,
    },
    Workspace {
        lease: Lease,
        url: String,
    },
    Place {
        display: Display,
    },
    Navigate {
        url: String,
    },
    Back,
    Forward,
    Reload,
    Shortcuts {
        bindings: Vec<crate::browser_keys::Binding>,
    },
    Find,
    Address,
    Focus,
    State,
    Hide,
    Close,
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    url: Option<String>,
    back: bool,
    forward: bool,
}

#[tauri::command]
pub(crate) fn browser_available(window: WebviewWindow) -> bool {
    cfg!(windows) && caller(window.label())
}

// 別窓を開いた直後にまだ受け手がいない場合にも、宛先を1度だけ正しい窓へ渡す。
// 表示するURLをアプリのURLや保存領域に書かない。通常の資料のプレビューと窓を分ける。
#[derive(Serialize)]
pub(crate) struct Visit {
    url: String,
    profile: String,
}
static NEXT: tokio::sync::Mutex<Option<Visit>> = tokio::sync::Mutex::const_new(None);

#[tauri::command]
pub(crate) async fn browser_window(
    window: WebviewWindow,
    url: Option<String>,
    profile: Option<String>,
    new_only: Option<bool>,
) -> Result<(), String> {
    use tauri::{Emitter, EventTarget, Manager};
    if !cfg!(windows) || window.label() != "main" {
        return Err(UNSUPPORTED.to_owned());
    }
    let site = url
        .as_deref()
        .map(destination)
        .transpose()?
        .map(String::from);
    let profile = profile_key(profile.as_deref().unwrap_or("default"))?.to_owned();
    let mut waiting = NEXT.lock().await;
    let app = window.app_handle();
    let floating = match app.get_webview_window("browser") {
        Some(_) if new_only == Some(true) => return Err(INACTIVE.to_owned()),
        Some(existing) => existing,
        None => {
            *waiting = None;
            tauri::WebviewWindowBuilder::new(
                app,
                "browser",
                tauri::WebviewUrl::App("browser".into()),
            )
            .title("UNICREW Beta")
            .inner_size(1100.0, 780.0)
            .min_inner_size(360.0, 360.0)
            .center()
            .build()
            .map_err(|_| ERROR)?
        }
    };
    floating.unminimize().map_err(|_| ERROR)?;
    floating.show().map_err(|_| ERROR)?;
    floating.set_focus().map_err(|_| ERROR)?;
    if let Some(site) = site {
        *waiting = Some(Visit { url: site, profile });
    }
    if app
        .emit_to(
            EventTarget::webview_window("browser"),
            "web-view://visit",
            (),
        )
        .is_err()
    {
        *waiting = None;
        return Err(ERROR.to_owned());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_take(window: WebviewWindow) -> Result<Option<Visit>, String> {
    if window.label() != "browser" {
        return Err(ERROR.to_owned());
    }
    Ok(NEXT.lock().await.take())
}

#[tauri::command]
pub(crate) async fn browser_surface(
    window: WebviewWindow,
    id: String,
    request: Action,
) -> Result<Status, String> {
    if !caller(window.label()) || !valid_id(&id) {
        return Err(ERROR.to_owned());
    }
    #[cfg(not(windows))]
    {
        let _ = request;
        Err(UNSUPPORTED.to_owned())
    }
    #[cfg(windows)]
    {
        // WebView2 の作成と破棄・操作は同じ画面スレッドにそろえる。
        let (send, receive) = tokio::sync::oneshot::channel();
        let parent = window.clone();
        window
            .run_on_main_thread(move || {
                let result = native::handle(&parent, id, request);
                let _ = send.send(result);
            })
            .map_err(|_| ERROR.to_owned())?;
        receive
            .await
            .map_err(|_| ERROR.to_owned())?
            .map_err(str::to_owned)
    }
}

pub(crate) fn release(label: &str) {
    #[cfg(windows)]
    native::release(label, None);
    #[cfg(not(windows))]
    let _ = label;
}

#[cfg(windows)]
pub(crate) fn revoke_workspace(job: &str) {
    native::revoke(job);
}

#[cfg(windows)]
pub(crate) mod native {
    use super::*;
    use std::{
        cell::RefCell,
        collections::HashMap,
        path::{Path, PathBuf},
        rc::Rc,
    };
    use tauri::{Emitter, EventTarget, Manager};
    use wry::{WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

    #[derive(Clone, Serialize)]
    struct Update {
        id: String,
        state: &'static str,
    }

    pub(crate) struct Surface {
        pub(crate) view: WebView,
        pub(crate) recording: crate::browser_record::Recording,
        pub(crate) dialogs: Option<crate::browser_assist::Dialogs>,
        origin: Option<String>,
        inspection_address: Option<Url>,
        lease: Option<Lease>,
        shortcuts: crate::browser_keys::Shortcuts,
        report_find: Box<dyn Fn()>,
        _context: WebContext,
        _temporary: Option<tempfile::TempDir>,
    }

    // Windows 側が作成中にイベントを処理することがある。表示する枠の入れ替え中に
    // 古い画面の終了が届いても、新しい画面まで閉じない。
    struct Slot {
        id: String,
        page: Option<Rc<Surface>>,
    }
    thread_local! {
        static PAGES: RefCell<HashMap<String, Slot>> = RefCell::default();
    }

    // 主画面の通常のブラウザーとは別に、依頼用タブだけを最大4枚保持する。
    fn key(label: &str, id: &str) -> String {
        if isolated(id) {
            format!("{label}/{id}")
        } else {
            label.to_owned()
        }
    }

    fn start(label: &str, id: &str) -> Result<(), &'static str> {
        let old = PAGES.with(|pages| {
            let key = key(label, id);
            let mut pages = pages.borrow_mut();
            if isolated(id)
                && (label != "main"
                    || pages.contains_key(&key)
                    || if id.starts_with("uci-") {
                        pages.keys().any(|k| k.starts_with("main/uci-"))
                    } else {
                        pages
                            .keys()
                            .filter(|k| k.starts_with("main/") && !k.starts_with("main/uci-"))
                            .count()
                            >= 4
                    })
            {
                return Err(ERROR);
            }
            Ok(pages.insert(
                key,
                Slot {
                    id: id.to_owned(),
                    page: None,
                },
            ))
        })?;
        drop(old);
        Ok(())
    }

    pub(super) fn release(label: &str, id: Option<&str>) {
        let old = PAGES.with(|pages| {
            let mut pages = pages.borrow_mut();
            let prefix = format!("{label}/");
            let keys = pages
                .iter()
                .filter(|(k, slot)| {
                    (k.as_str() == label || k.starts_with(&prefix))
                        && id.is_none_or(|want| slot.id == want)
                })
                .map(|(k, _)| k.clone())
                .collect::<Vec<_>>();
            keys.iter()
                .filter_map(|k| pages.remove(k))
                .collect::<Vec<_>>()
        });
        drop(old);
    }

    pub(super) fn revoke(job: &str) {
        let ids = PAGES.with(|pages| {
            pages
                .borrow()
                .values()
                .filter_map(|slot| {
                    let lease = slot.page.as_ref()?.lease.as_ref()?;
                    (lease.job == job).then(|| slot.id.clone())
                })
                .collect::<Vec<_>>()
        });
        for id in ids {
            release("main", Some(&id));
        }
    }

    // 一般の引用・録画・DOM 読み取りには認証済みの枠も点検中の枠も返さない。
    pub(crate) fn present(label: &str, id: &str) -> Result<Rc<Surface>, &'static str> {
        if isolated(id) && !id.starts_with("ucp-") {
            return Err(INACTIVE);
        }
        lookup(label, id)
    }

    pub(crate) fn inspection(id: &str) -> Result<Rc<Surface>, &'static str> {
        if !id.starts_with("uci-") {
            return Err(INACTIVE);
        }
        lookup("main", id)
    }

    fn lookup(label: &str, id: &str) -> Result<Rc<Surface>, &'static str> {
        PAGES.with(|pages| {
            pages
                .borrow()
                .get(&key(label, id))
                .filter(|slot| slot.id == id)
                .and_then(|slot| slot.page.clone())
                .ok_or(INACTIVE)
        })
    }

    fn allowed(url: &Url, origin: Option<&str>) -> bool {
        origin.is_none_or(|site| url.origin().ascii_serialization() == site)
    }

    fn directory(
        root: &Path,
        profile: &str,
    ) -> Result<(PathBuf, Option<tempfile::TempDir>), &'static str> {
        let name = profile_key(profile)?;
        if name == "private" {
            let temp = tempfile::Builder::new()
                .prefix("unicrew-web-")
                .tempdir()
                .map_err(|_| ERROR)?;
            return Ok((temp.path().to_owned(), Some(temp)));
        }
        // 名前の変更で履歴を取り違えないように、利用者が付けた表示名はパスにしない。
        let base = root.join("browser-profiles");
        let folder = base.join(name);
        for dir in [&base, &folder] {
            std::fs::create_dir_all(dir).map_err(|_| ERROR)?;
            let meta = std::fs::symlink_metadata(dir).map_err(|_| ERROR)?;
            if !meta.is_dir() || crate::composer_reference::link(&meta) {
                return Err(ERROR);
            }
        }
        Ok((folder, None))
    }

    fn scheme(theme: Theme) -> wry::Theme {
        match theme {
            Theme::Light => wry::Theme::Light,
            Theme::Dark => wry::Theme::Dark,
            Theme::System => wry::Theme::Auto,
        }
    }

    fn frame(bounds: Bounds) -> wry::Rect {
        wry::Rect {
            position: wry::dpi::PhysicalPosition::new(bounds.x as i32, bounds.y as i32).into(),
            size: wry::dpi::PhysicalSize::new(bounds.width, bounds.height).into(),
        }
    }

    pub(crate) fn builder(context: &mut WebContext, private: bool) -> WebViewBuilder<'_> {
        // 閲覧用。新しい窓とダウンロードは既定のブラウザーで本人が行う。
        WebViewBuilder::new_with_web_context(context)
            .with_visible(false)
            .with_incognito(private)
            .with_clipboard(false)
            .with_focused(false)
            .with_general_autofill_enabled(false)
            .with_autoplay(false)
            .with_hotkeys_zoom(false)
            .with_devtools(false)
            .with_browser_extensions_enabled(false)
            .with_bounds(frame(Bounds {
                x: 0,
                y: 32,
                width: 100,
                height: 100,
            }))
    }

    // 同じ文書の目次移動などはページの読込完了が届かない。URLと前後の有無を読み直す。
    fn watch_history(
        view: &WebView,
        changed: impl Fn() + Clone + 'static,
    ) -> Result<(), &'static str> {
        use webview2_com::{HistoryChangedEventHandler, SourceChangedEventHandler};
        let address = changed.clone();
        let web = view.webview();
        let mut token = 0;
        // 通知の受け手はWebViewと同じ画面スレッドで動き、WebView自身への参照を持たない。
        unsafe {
            web.add_SourceChanged(
                &SourceChangedEventHandler::create(Box::new(move |_, _| {
                    address();
                    Ok(())
                })),
                &mut token,
            )
            .map_err(|_| ERROR)?;
            web.add_HistoryChanged(
                &HistoryChangedEventHandler::create(Box::new(move |_, _| {
                    changed();
                    Ok(())
                })),
                &mut token,
            )
            .map_err(|_| ERROR)?;
        }
        Ok(())
    }

    fn authorized(window: &WebviewWindow, lease: &Lease) -> Result<PathBuf, &'static str> {
        crate::browser_auth::workspace_directory(
            window,
            &lease.site,
            &lease.profile,
            &lease.job,
            &lease.connection_id,
        )
        .map_err(|_| INACTIVE)
    }

    fn create(
        window: &WebviewWindow,
        id: &str,
        profile: &str,
        url: &Url,
        lease: Option<Lease>,
    ) -> Result<Surface, &'static str> {
        let root = window
            .app_handle()
            .path()
            .app_local_data_dir()
            .map_err(|_| ERROR)?;
        let (dir, temporary) = match &lease {
            Some(access) => (authorized(window, access)?, None),
            None => directory(&root, profile)?,
        };
        let mut context = WebContext::new(Some(dir));
        let notify = {
            let owner = window.label().to_owned();
            let id = id.to_owned();
            let app = window.app_handle().clone();
            move |state: &'static str| {
                let update = Update {
                    id: id.clone(),
                    state,
                };
                if app
                    .emit_to(
                        EventTarget::webview_window(&owner),
                        "web-view://change",
                        update,
                    )
                    .is_err()
                {
                    eprintln!("閲覧中のページの変化を伝えられませんでした");
                }
            }
        };
        let label = window.label().to_owned();
        let page_id = id.to_owned();
        let history = notify.clone();
        let keys = notify.clone();
        let find_failed = notify.clone();
        let denied = notify.clone();
        let popup = notify.clone();
        let download = notify.clone();
        let origin = isolated(id).then(|| url.origin().ascii_serialization());
        let approved = origin.clone();
        let inspection_address = id.starts_with("uci-").then(|| url.clone());
        let inspection_url = inspection_address.clone();
        let frame = builder(&mut context, temporary.is_some());
        let frame = if inspection_url.is_some() {
            frame
                .with_bounds(frame_for_inspection())
                .with_initialization_script(include_str!("browser_diagnostics.js"))
        } else if id.starts_with("ucp-") {
            // 背景のまま開く場合も、100px 幅の初期枠で判定しない。
            frame.with_bounds(frame_for_inspection())
        } else {
            frame
        };
        let frame = frame
            .with_navigation_handler(move |raw| {
                if destination(&raw).is_ok_and(|url| {
                    allowed(&url, approved.as_deref())
                        && inspection_url
                            .as_ref()
                            .is_none_or(|expected| expected == &url)
                }) {
                    return true;
                }
                denied("blocked");
                false
            })
            .with_download_started_handler(move |_, _| {
                download("blocked");
                false
            })
            .with_new_window_req_handler(move |_, _| {
                popup("blocked");
                wry::NewWindowResponse::Deny
            })
            .with_on_page_load_handler(move |event, _| {
                notify(match event {
                    wry::PageLoadEvent::Started => {
                        if let Ok(page) = lookup(&label, &page_id) {
                            page.recording.cancel(&page.view, None);
                            if let Some(dialogs) = &page.dialogs {
                                dialogs.cancel();
                            }
                        }
                        "loading"
                    }
                    wry::PageLoadEvent::Finished => "ready",
                });
            });
        let frame = if origin.is_some() {
            frame
        } else {
            frame.with_url(url.as_str())
        };
        let view = frame.build_as_child(window).map_err(|_| UNSUPPORTED)?;
        if lease.is_some() {
            crate::browser_auth::secure_workspace(&view).map_err(|_| INACTIVE)?;
        }
        let dialogs = if id.starts_with("ucp-") {
            Some(crate::browser_assist::Dialogs::attach(
                &view, window, id, url,
            )?)
        } else {
            if origin.is_some() {
                // 専用枠の確認ダイアログをAIやメッセージ履歴へ流さない。
                unsafe {
                    view.webview()
                        .Settings()
                        .and_then(|s| s.SetAreDefaultScriptDialogsEnabled(false))
                }
                .map_err(|_| ERROR)?;
            }
            None
        };
        watch_history(&view, move || history("history"))?;
        if origin.is_some() {
            view.load_url(url.as_str()).map_err(|_| ERROR)?;
        }
        let shortcuts =
            crate::browser_keys::Shortcuts::attach(&view, keys).unwrap_or_else(|error| {
                eprintln!("ページのキー操作を準備できませんでした {error}");
                Default::default()
            });
        Ok(Surface {
            dialogs,
            origin,
            inspection_address,
            lease,
            view,
            shortcuts,
            report_find: Box::new(move || find_failed("findFailed")),
            recording: Default::default(),
            _context: context,
            _temporary: temporary,
        })
    }

    fn frame_for_inspection() -> wry::Rect {
        frame(Bounds {
            x: 0,
            y: 32,
            width: 1280,
            height: 800,
        })
    }

    fn surface_status(page: &Surface) -> Status {
        if page.lease.is_some() {
            return Status {
                url: page.origin.clone(),
                ..Status::default()
            };
        }
        let mut current = status(&page.view);
        if page.origin.is_some() {
            current.url = current.url.filter(|address| {
                destination(address).is_ok_and(|url| {
                    allowed(&url, page.origin.as_deref())
                        && public_location(&url)
                        && page
                            .inspection_address
                            .as_ref()
                            .is_none_or(|expected| expected == &url)
                })
            });
        }
        current
    }

    fn status(view: &WebView) -> Status {
        let mut back = Default::default();
        let mut forward = Default::default();
        let web = view.webview();
        // 同じ画面スレッドで生存中の WebView2 から前後の有無だけを読む。
        unsafe {
            let _ = web.CanGoBack(&mut back);
            let _ = web.CanGoForward(&mut forward);
        }
        let url = view
            .url()
            .ok()
            .and_then(|s| destination(&s).ok())
            .map(String::from);
        Status {
            url,
            back: back.as_bool(),
            forward: forward.as_bool(),
        }
    }

    fn place(
        view: &WebView,
        display: Display,
        width: u32,
        height: u32,
    ) -> Result<(), &'static str> {
        let area = display.bounds.bounded(width, height)?;
        if !display.zoom.is_finite() || !(0.25..=5.0).contains(&display.zoom) {
            return Err(ERROR);
        }
        let whole = display.page_width.max(area.width);
        if whole > 65536 {
            return Err(ERROR);
        }
        view.set_bounds(frame(area)).map_err(|_| ERROR)?;
        if whole > area.width {
            let offset = display.scroll_x.min(whole - area.width) as i32;
            let controller = view.controller();
            let mut inner = Default::default();
            // Wry の子窓の内側だけを横にずらす。親画面の他の操作には重ねない。
            unsafe {
                controller.Bounds(&mut inner).map_err(|_| ERROR)?;
                inner.left = -offset;
                inner.right = whole as i32 - offset;
                controller.SetBounds(inner).map_err(|_| ERROR)?;
            }
        }
        view.zoom(display.zoom).map_err(|_| ERROR)?;
        view.set_theme(scheme(display.theme)).map_err(|_| ERROR)?;
        view.set_visible(true).map_err(|_| ERROR)
    }

    pub(super) fn handle(
        window: &WebviewWindow,
        id: String,
        request: Action,
    ) -> Result<Status, &'static str> {
        let label = window.label();
        if isolated(&id)
            && crate::browser_auth::authenticating()
            && !matches!(
                request,
                Action::Close | Action::Hide | Action::Place { .. } | Action::State
            )
        {
            return Err(INACTIVE);
        }
        if id.starts_with("uci-")
            && !matches!(request, Action::Open { .. } | Action::State | Action::Close)
        {
            return Err(ERROR);
        }
        match request {
            Action::Open { .. } | Action::Workspace { .. } => {
                let (profile, site, lease) = match request {
                    Action::Open { profile, url } => {
                        let site = destination(&url)?;
                        profile_key(&profile)?;
                        if id.starts_with("ucw-")
                            || (isolated(&id) && profile != "private")
                            || (id.starts_with("uci-")
                                && (site.scheme() != "https"
                                    || site.query().is_some()
                                    || site.fragment().is_some()))
                        {
                            return Err(ERROR);
                        }
                        (profile, site, None)
                    }
                    Action::Workspace { lease, url } => {
                        let site = destination(&url)?;
                        if !id.starts_with("ucw-")
                            || label != "main"
                            || !workspace_target(&site, &lease.site)
                        {
                            return Err(ERROR);
                        }
                        (String::new(), site, Some(lease))
                    }
                    _ => return Err(ERROR),
                };
                start(label, &id)?;
                let page = match create(window, &id, &profile, &site, lease) {
                    Ok(page) => Rc::new(page),
                    Err(error) => {
                        release(label, Some(&id));
                        return Err(error);
                    }
                };
                // 作成中にも失効の通知が届く。挿入前にもう一度確認する。
                if page
                    .lease
                    .as_ref()
                    .is_some_and(|lease| authorized(window, lease).is_err())
                {
                    release(label, Some(&id));
                    return Err(INACTIVE);
                }
                let placed = PAGES.with(|pages| {
                    let mut map = pages.borrow_mut();
                    let Some(slot) = map.get_mut(&key(label, &id)).filter(|slot| slot.id == id)
                    else {
                        return false;
                    };
                    slot.page = Some(page.clone());
                    true
                });
                if !placed {
                    return Err(INACTIVE);
                }
                Ok(surface_status(&page))
            }
            Action::Close => {
                release(label, Some(&id));
                Ok(Status::default())
            }
            operation => {
                let page = lookup(label, &id)?;
                if let Some(lease) = &page.lease {
                    if authorized(window, lease).is_err() {
                        release(label, Some(&id));
                        return Err(INACTIVE);
                    }
                    if !matches!(
                        operation,
                        Action::Place { .. }
                            | Action::Hide
                            | Action::State
                            | Action::Navigate { .. }
                    ) {
                        return Err(ERROR);
                    }
                }
                let view = &page.view;
                match operation {
                    Action::Place { display } => {
                        let size = window.inner_size().map_err(|_| ERROR)?;
                        place(view, display, size.width, size.height)?;
                    }
                    Action::Navigate { url } => {
                        let target = destination(&url)?;
                        if !allowed(&target, page.origin.as_deref())
                            || page
                                .lease
                                .as_ref()
                                .is_some_and(|lease| !workspace_target(&target, &lease.site))
                        {
                            return Err(ERROR);
                        }
                        view.load_url(target.as_str()).map_err(|_| ERROR)?;
                    }
                    // 移動先はこの枠自身の履歴に限る。文字列のコードを実行しない。
                    Action::Back => unsafe { view.webview().GoBack().map_err(|_| ERROR)? },
                    Action::Forward => unsafe { view.webview().GoForward().map_err(|_| ERROR)? },
                    Action::Reload => view.reload().map_err(|_| ERROR)?,
                    Action::Shortcuts { bindings } => page.shortcuts.set(bindings)?,
                    Action::Find => {
                        let current = Rc::downgrade(&page);
                        crate::browser_keys::find(view, move |success| {
                            if let Some(active) = current.upgrade().filter(|_| !success) {
                                (active.report_find)();
                            }
                        })?;
                    }
                    Action::Address => {
                        let host: &tauri::Webview = window.as_ref();
                        host.set_focus().map_err(|_| ERROR)?;
                    }
                    Action::Focus => view.focus().map_err(|_| ERROR)?,
                    Action::Hide => {
                        if page.dialogs.is_none() {
                            page.recording.cancel(view, None);
                        }
                        view.set_visible(false).map_err(|_| ERROR)?;
                    }
                    Action::State => {}
                    _ => return Err(ERROR),
                }
                Ok(surface_status(&page))
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn profiles_are_local_and_do_not_share_directories() {
            let root = tempfile::tempdir().unwrap();
            let base = root.path();
            let (a, _) = directory(base, "default").unwrap();
            let (b, _) = directory(base, "work").unwrap();
            let (c, _) = directory(base, "p-9612-abcdef").unwrap();
            assert_ne!(a, b);
            assert_ne!(a, c);
            assert_eq!(directory(base, "default").unwrap().0, a);
            let (session, hold) = directory(base, "private").unwrap();
            let (second, other) = directory(base, "private").unwrap();
            assert!(
                hold.is_some()
                    && other.is_some()
                    && session != second
                    && !session.starts_with(base)
            );
            for invalid in [
                "..",
                "D:/work",
                "p-xy",
                "profile/main",
                "p-12345678.",
                "p-01234567/../../file",
            ] {
                assert!(directory(base, invalid).is_err());
            }
        }

        // インストール中のUNICREWは起動しない。独立した非表示の試験窓と端末内のHTMLだけを使う。
        #[test]
        #[ignore = "Windows の画面と WebView2 がある端末で実行"]
        fn isolated_webview_smoke() {
            use std::time::{Duration, Instant};
            use tao::{
                event_loop::{ControlFlow, EventLoopBuilder},
                platform::{
                    run_return::EventLoopExtRunReturn, windows::EventLoopBuilderExtWindows,
                },
                window::WindowBuilder,
            };
            let mut events = EventLoopBuilder::new().with_any_thread(true).build();
            let host = WindowBuilder::new()
                .with_visible(false)
                .with_inner_size(tao::dpi::PhysicalSize::new(900, 600))
                .build(&events)
                .unwrap();
            let scratch = tempfile::tempdir().unwrap();
            let (profile, _) = directory(scratch.path(), "work").unwrap();
            let mut context = WebContext::new(Some(profile));
            let title = Rc::new(RefCell::new(String::new()));
            let changed = title.clone();
            let view = builder(&mut context, false)
                .with_document_title_changed_handler(move |s| *changed.borrow_mut() = s)
                .with_custom_protocol("sample".into(), |_, _| {
                    let html = r#"<!doctype html><meta charset="utf-8"><h1>Local test</h1>
                  <script>
                    const media = matchMedia("(prefers-color-scheme: dark)");
                    const show = () => document.title = (media.matches ? "dark" : "light")
                      + ("__TAURI_INTERNALS__" in window ? "-app" : "-standalone");
                    media.addEventListener("change", show);
                    show();
                    setTimeout(() => { location.hash = "contents"; }, 30);
                  </script>"#;
                    wry::http::Response::builder()
                        .header(wry::http::header::CONTENT_TYPE, "text/html; charset=utf-8")
                        .header(
                            "Content-Security-Policy",
                            "default-src 'none'; script-src 'unsafe-inline'",
                        )
                        .body(std::borrow::Cow::Borrowed(html.as_bytes()))
                        .unwrap()
                })
                .with_url("sample://localhost/test")
                .build_as_child(&host)
                .unwrap();
            let shortcuts = crate::browser_keys::Shortcuts::attach(&view, |_| {}).unwrap();
            shortcuts
                .set(serde_json::from_str(r#"[{"action":"previewFind","key":"Ctrl+F"}]"#).unwrap())
                .unwrap();
            let history = Rc::new(std::cell::Cell::new(0));
            let calls = history.clone();
            watch_history(&view, move || calls.set(calls.get() + 1)).unwrap();
            let bounds = Bounds {
                x: 30,
                y: 65,
                width: 390,
                height: 460,
            };
            for (theme, zoom, expected) in [
                (Theme::Dark, 1.5, "dark-standalone"),
                (Theme::Light, 0.75, "light-standalone"),
            ] {
                place(
                    &view,
                    Display {
                        bounds,
                        theme,
                        zoom,
                        page_width: if theme == Theme::Dark { 1280 } else { 0 },
                        scroll_x: 300,
                    },
                    900,
                    600,
                )
                .unwrap();
                let until = Instant::now() + Duration::from_secs(6);
                events.run_return(|_, _, flow| {
                    *flow = if (*title.borrow() == expected
                        && view.url().is_ok_and(|url| url.ends_with("#contents")))
                        || Instant::now() >= until
                    {
                        ControlFlow::Exit
                    } else {
                        ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(32))
                    };
                });
                assert_eq!(*title.borrow(), expected);
                let size = view.bounds().unwrap().size.to_physical::<u32>(1.0);
                assert_eq!((size.width, size.height), (390, 460));
                let mut value = 0.0;
                // 直前に作成したテスト用のコントローラーを、その画面スレッドで確認する。
                unsafe {
                    view.controller().ZoomFactor(&mut value).unwrap();
                }
                assert!((value - zoom).abs() < 0.001);
                let mut content = Default::default();
                unsafe {
                    view.controller().Bounds(&mut content).unwrap();
                }
                let expected_bounds = if theme == Theme::Dark {
                    (-300, 980)
                } else {
                    (0, 390)
                };
                assert_eq!((content.left, content.right), expected_bounds);
                view.set_visible(false).unwrap();
                let mut visible = Default::default();
                unsafe {
                    view.controller().IsVisible(&mut visible).unwrap();
                }
                assert!(!visible.as_bool());
                println!("専用枠 {expected}、390 × 460、倍率 {value}、非表示を確認");
            }
            let current = view.url().unwrap();
            assert!(current.ends_with("#contents"), "{current}");
            assert_eq!(status(&view).url.as_deref(), Some(current.as_str()));
            assert!(history.get() > 0, "文書内の移動も通知する");
            let found = Rc::new(std::cell::Cell::new(None));
            let done = found.clone();
            view.set_visible(true).unwrap();
            crate::browser_keys::find_sample(&view, move |ok| done.set(Some(ok)));
            let until = Instant::now() + Duration::from_secs(8);
            events.run_return(|_, _, flow| {
                *flow = if found.get().is_some() || Instant::now() >= until {
                    ControlFlow::Exit
                } else {
                    ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(32))
                };
            });
            let count = crate::browser_keys::sample_count(&view);
            println!(
                "試験用ページ内の一致 {count}、検索の完了通知 {:?}",
                found.get()
            );
            assert_eq!(count, 1);
            assert_eq!(found.get(), Some(true), "ページ内検索を開く");
            crate::browser_keys::find(&view, |_| {}).unwrap();
            view.set_visible(false).unwrap();
            println!("検索欄とキーの登録を確認");
            assert!(place(
                &view,
                Display {
                    bounds,
                    theme: Theme::Dark,
                    zoom: 6.0,
                    page_width: 0,
                    scroll_x: 0,
                },
                900,
                600
            )
            .is_err());
        }

        #[test]
        fn only_new_private_tabs_share_a_window_and_never_cross_origins() {
            start("main", "ordinary").unwrap();
            for i in 0..4 {
                start("main", &format!("ucp-{i:04}")).unwrap();
            }
            assert!(start("main", "ucp-0000").is_err());
            assert!(start("main", "ucp-0004").is_err());
            assert!(start("browser", "ucp-0005").is_err());
            release("main", Some("ucp-0001"));
            start("main", "ucp-0004").unwrap();
            PAGES.with(|pages| assert_eq!(pages.borrow().len(), 5));
            release("main", None);
            PAGES.with(|pages| assert!(pages.borrow().is_empty()));
            let site = Some("https://example.test");
            assert!(allowed(
                &destination("https://example.test/path").unwrap(),
                site
            ));
            for raw in [
                "http://example.test",
                "https://other.test",
                "https://example.test:8000",
            ] {
                assert!(!allowed(&destination(raw).unwrap(), site));
            }
        }
        #[test]
        fn a_late_close_cannot_hide_a_different_page() {
            start("main", "surface-1").unwrap();
            start("browser", "surface-2").unwrap();
            start("main", "surface-3").unwrap();
            release("main", Some("surface-1"));
            PAGES.with(|pages| {
                assert_eq!(pages.borrow().len(), 2);
                assert_eq!(pages.borrow()["main"].id, "surface-3");
            });
            release("main", None);
            release("browser", Some("surface-2"));
            PAGES.with(|pages| assert!(pages.borrow().is_empty()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_web_addresses_and_expected_windows() {
        assert!(
            caller("main")
                && caller("browser")
                && !caller("editor")
                && !caller("preview")
                && !caller("guest")
        );
        for addr in [
            "https://example.org/",
            "http://localhost:3000/日本語",
            "https://example.com/?q=%7c#text",
            "http://[::1]:8000/",
        ] {
            assert!(destination(addr).is_ok(), "{addr}");
        }
        for addr in [
            "",
            "javascript:void(0)",
            "mailto:example@example.com",
            "file:///notes.txt",
            "https://user@example.org",
            "https://a:b@example.org",
            "https:///a",
            "http://tauri.localhost/",
            "https://ipc.localhost.",
            "tauri://localhost/",
            "https://asset.localhost",
            "https://example.org/a\nb",
            "https:\\example.org",
            "//example.org",
        ] {
            assert!(destination(addr).is_err(), "{addr}");
        }
        assert!(destination(&format!("https://example.org/{}", "a".repeat(8192))).is_err());
    }

    #[test]
    fn require_a_visible_bounded_area_below_the_controls() {
        let area = Bounds {
            x: 6,
            y: 60,
            width: 300,
            height: 170,
        };
        let clipped = area.bounded(200, 180).unwrap();
        assert_eq!((clipped.width, clipped.height), (194, 120));
        for bad in [
            Bounds { x: 201, ..area },
            Bounds { y: 8, ..area },
            Bounds {
                y: u32::MAX,
                ..area
            },
            Bounds { height: 0, ..area },
        ] {
            assert!(bad.bounded(200, 240).is_err());
        }
    }

    #[test]
    fn fixed_operations_only() {
        for action in [
            "back", "forward", "reload", "hide", "focus", "close", "state", "find", "address",
        ] {
            assert!(serde_json::from_value::<Action>(serde_json::json!({"action":action})).is_ok());
        }
        for bad in [
            r#"{"action":"open","url":"https://example.com","profile":"work","dataDir":"D:/tmp"}"#,
            r#"{"action":"workspace","url":"https://example.com","lease":{"site":"https://example.com","profile":"work","job":"job","connectionID":"id","path":"dir"}}"#,
            r#"{"action":"script","text":"pass"}"#,
            r#"{"action":"place","display":{"theme":"red"}}"#,
        ] {
            assert!(serde_json::from_str::<Action>(bad).is_err());
        }
    }

    #[test]
    fn private_return_values_are_not_browser_status() {
        for path in [
            "/?%63ode=fixture",
            "/#token=fixture",
            "/path#return?state=fixture",
            "/?API_KEY=fixture",
            "/?access%5Ftoken=fixture",
            "/?sessionId=fixture",
            "/?samlresponse=fixture",
        ] {
            assert!(!public_location(
                &destination(&format!("https://example.org{path}")).unwrap()
            ));
        }
        assert!(public_location(
            &destination("https://example.org/docs?q=guide#top").unwrap()
        ));
    }

    #[test]
    fn signed_in_navigation_uses_the_same_https_site_without_login_parameters() {
        let site = "https://example.org";
        for raw in [
            "http://example.org",
            "https://other.example.org",
            "https://example.org:8443",
            "https://example.org/?code=test",
            "https://example.org/#return",
        ] {
            assert!(!workspace_target(&destination(raw).unwrap(), site));
        }
        assert!(workspace_target(
            &destination("https://example.org/reports").unwrap(),
            site
        ));
    }
}
