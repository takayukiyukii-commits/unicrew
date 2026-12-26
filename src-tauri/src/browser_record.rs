//! 利用者が選んだ、表示中のページだけを録画する。デスクトップやほかの窓は使わない。
use serde::Deserialize;
use tauri::WebviewWindow;

const INVALID: &str = "RECORD_UNAVAILABLE";
const STOPPED: &str = "RECORD_STOPPED";
#[cfg(windows)]
const PAUSED: &str = "RECORD_PAUSED";
const PROTECTED: &str = "RECORD_PROTECTED";
const TOO_LARGE: &str = "RECORD_SIZE";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Action {
    Start { clicks: bool, keys: bool },
    Frame,
    Stop,
}

#[tauri::command]
pub(crate) async fn record_page(
    window: WebviewWindow,
    id: String,
    session: String,
    request: Action,
) -> Result<tauri::ipc::Response, String> {
    use crate::browser_surface::{caller, valid_id};
    if !caller(window.label()) || !valid_id(&id) || !valid_id(&session) {
        return Err(INVALID.to_owned());
    }
    #[cfg(not(windows))]
    {
        let _ = request;
        Err(INVALID.to_owned())
    }
    #[cfg(windows)]
    capture::perform(&window, &id, &session, request)
        .await
        .map(tauri::ipc::Response::new)
        .map_err(str::to_owned)
}

#[cfg(windows)]
pub(crate) use capture::Recording;

#[cfg(windows)]
mod capture {
    use super::*;
    use crate::browser_surface::native::present;
    use std::{
        cell::RefCell,
        time::{Duration, Instant},
    };
    use tokio::sync::{oneshot, Mutex};
    use webview2_com::{
        CapturePreviewCompletedHandler,
        Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
    };
    use windows::Win32::System::Com::{
        IStream, StructuredStorage::CreateStreamOnHGlobal, STATFLAG_NONAME, STREAM_SEEK_SET,
    };
    use wry::{WebView, WebViewExtWindows};

    const ENABLE: &str = include_str!("browser_record.js");
    const VERIFY: &str =
        r#"globalThis[Symbol.for("unicrew.recording.controls")]?.check() === true"#;
    const REMOVE: &str = r#"globalThis[Symbol.for("unicrew.recording.controls")]?.stop()"#;
    type ResultBytes = Result<Vec<u8>, &'static str>;
    type Reply = oneshot::Sender<ResultBytes>;

    // 画像は同じ窓に常に1枚だけ。用意が遅れた分を待ち列に積まない。
    static MAIN: Mutex<()> = Mutex::const_new(());
    static FLOAT: Mutex<()> = Mutex::const_new(());

    #[derive(Default)]
    pub(crate) struct Recording {
        current: RefCell<Option<(String, Instant)>>,
    }

    impl Recording {
        pub(crate) fn cancel(&self, view: &WebView, session: Option<&str>) {
            let mut active = self.current.borrow_mut();
            if active
                .as_ref()
                .is_some_and(|(id, _)| session.is_none_or(|s| s == id))
            {
                *active = None;
                drop(active);
                // 失敗してもページ内の表示は、次の更新がなければ4秒で自動的に元に戻る。
                if view.evaluate_script(REMOVE).is_err() {
                    eprintln!("録画の操作表示を戻せませんでした");
                }
            }
        }

        fn owns(&self, session: &str) -> bool {
            self.current.borrow().as_ref().is_some_and(|(id, start)| {
                id == session && start.elapsed() < Duration::from_secs(310)
            })
        }
    }

    fn setup(clicks: bool, keys: bool) -> String {
        // スクリプトや入力内容、送り先を操作側から渡せる形にしない。
        ENABLE
            .replace("__CLICKS__", if clicks { "true" } else { "false" })
            .replace("__KEYS__", if keys { "true" } else { "false" })
    }

    fn read(stream: &IStream) -> ResultBytes {
        let mut stat = Default::default();
        // 画像を書き終えた通知を受けてから、確保したメモリーの長さの範囲だけを読む。
        unsafe {
            stream
                .Stat(&mut stat, STATFLAG_NONAME)
                .map_err(|_| INVALID)?;
            if !(4..=12 * 1024 * 1024).contains(&stat.cbSize) {
                return Err(TOO_LARGE);
            }
            let len = stat.cbSize as u32;
            let mut bytes = vec![0; len as usize];
            let mut count = 0;
            stream.Seek(0, STREAM_SEEK_SET, None).map_err(|_| INVALID)?;
            stream
                .Read(bytes.as_mut_ptr().cast(), len, Some(&mut count))
                .ok()
                .map_err(|_| INVALID)?;
            if count != len || !bytes.starts_with(&[0xff, 0xd8]) || !bytes.ends_with(&[0xff, 0xd9])
            {
                return Err(INVALID);
            }
            Ok(bytes)
        }
    }

    pub(super) fn image(view: &WebView, send: Reply) -> Result<(), &'static str> {
        let mut rect = Default::default();
        // Windows の画像取得先には、この表示部品専用のメモリーだけを渡す。
        // 書き込みの完了まで同じ画面スレッドで保持し、ファイルには置かない。
        unsafe {
            view.controller().Bounds(&mut rect).map_err(|_| INVALID)?;
            let width = i64::from(rect.right) - i64::from(rect.left);
            let height = i64::from(rect.bottom) - i64::from(rect.top);
            if width < 1
                || height < 1
                || width > 8192
                || height > 8192
                || width * height > 8_500_000
            {
                let _ = send.send(Err(TOO_LARGE));
                return Ok(());
            }
            let stream = CreateStreamOnHGlobal(Default::default(), true).map_err(|_| INVALID)?;
            let held = stream.clone();
            view.webview()
                .CapturePreview(
                    COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
                    &stream,
                    &CapturePreviewCompletedHandler::create(Box::new(move |result| {
                        let _ = send.send(result.map_err(|_| INVALID).and_then(|_| read(&held)));
                        Ok(())
                    })),
                )
                .map_err(|_| INVALID)
        }
    }

    fn probe(view: &WebView, code: &str, send: Reply) -> Result<(), &'static str> {
        let channel = RefCell::new(Some(send));
        view.evaluate_script_with_callback(code, move |answer| {
            let result = if answer == "true" {
                Ok(Vec::new())
            } else {
                Err(PROTECTED)
            };
            if let Some(tx) = channel.borrow_mut().take() {
                let _ = tx.send(result);
            }
        })
        .map_err(|_| INVALID)
    }

    #[derive(Clone, Copy)]
    enum Step {
        Begin { clicks: bool, keys: bool },
        Check,
        Image,
        End,
    }
    async fn part(window: &WebviewWindow, id: &str, session: &str, step: Step) -> ResultBytes {
        let (tx, rx) = oneshot::channel();
        let id = id.to_owned();
        let session = session.to_owned();
        let parent = window.clone();
        window
            .run_on_main_thread(move || {
                let Ok(page) = present(parent.label(), &id) else {
                    let _ = tx.send(if matches!(step, Step::End) {
                        Ok(Vec::new())
                    } else {
                        Err(STOPPED)
                    });
                    return;
                };
                let view = &page.view;
                let rec = &page.recording;
                if matches!(step, Step::End) {
                    rec.cancel(view, Some(&session));
                    let _ = tx.send(Ok(Vec::new()));
                    return;
                }
                if crate::browser_auth::authenticating() {
                    rec.cancel(view, Some(&session));
                    let _ = tx.send(Err(PROTECTED));
                    return;
                }
                let mut visible = Default::default();
                // 非表示のページからは画像を受け取らない。画面スレッドで操作中の窓と照合。
                let shown = unsafe { view.controller().IsVisible(&mut visible) }.is_ok()
                    && visible.as_bool();
                // 確認ダイアログが依頼用タブを覆っている間は撮影せず、同じ録画だけ再開できる。
                if !shown
                    && page.dialogs.is_some()
                    && rec.owns(&session)
                    && matches!(step, Step::Check | Step::Image)
                    && parent.is_visible().unwrap_or(false)
                    && !parent.is_minimized().unwrap_or(true)
                {
                    let _ = tx.send(Err(PAUSED));
                    return;
                }
                if !shown
                    || !parent.is_visible().unwrap_or(false)
                    || parent.is_minimized().unwrap_or(true)
                {
                    let _ = tx.send(Err(STOPPED));
                    return;
                }
                let op = if let Step::Begin { clicks, keys } = step {
                    if rec.current.borrow().is_some() {
                        let _ = tx.send(Err(STOPPED));
                        return;
                    }
                    *rec.current.borrow_mut() = Some((session.clone(), Instant::now()));
                    probe(view, &setup(clicks, keys), tx)
                } else if !rec.owns(&session) {
                    let _ = tx.send(Err(STOPPED));
                    return;
                } else if matches!(step, Step::Check) {
                    probe(view, VERIFY, tx)
                } else {
                    image(view, tx)
                };
                if op.is_err() {
                    rec.cancel(view, Some(&session));
                }
            })
            .map_err(|_| INVALID)?;
        tokio::time::timeout(Duration::from_secs(3), rx)
            .await
            .map_err(|_| STOPPED)?
            .map_err(|_| INVALID)?
    }

    pub(super) async fn perform(
        window: &WebviewWindow,
        id: &str,
        session: &str,
        request: Action,
    ) -> ResultBytes {
        if matches!(request, Action::Stop) {
            return part(window, id, session, Step::End).await;
        }
        let gate = if window.label() == "main" {
            &MAIN
        } else {
            &FLOAT
        };
        let _lock = gate.try_lock().map_err(|_| STOPPED)?;
        let result = match request {
            Action::Start { clicks, keys } => {
                async {
                    part(window, id, session, Step::Begin { clicks, keys }).await?;
                    // 描画の合図を待つ間も録画の取り消しに応じる。画像はまだ取得しない。
                    for _ in 0..25 {
                        tokio::time::sleep(Duration::from_millis(24)).await;
                        match part(window, id, session, Step::Check).await {
                            Err(PROTECTED) => continue,
                            result => return result,
                        }
                    }
                    Err(PROTECTED)
                }
                .await
            }
            Action::Frame => {
                async {
                    // 確認と取得の合間にページや入力欄が変わっても、その画像を表示側へ返さない。
                    part(window, id, session, Step::Check).await?;
                    let bytes = part(window, id, session, Step::Image).await?;
                    part(window, id, session, Step::Check).await?;
                    Ok(bytes)
                }
                .await
            }
            Action::Stop => unreachable!(),
        };
        if result.as_ref().is_err_and(|e| *e != PAUSED) {
            let _ = part(window, id, session, Step::End).await;
        }
        result
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn one_recording_is_confined_to_its_page_and_time() {
            let session = Recording::default();
            assert!(!session.owns("before"));
            *session.current.borrow_mut() = Some(("recording-one".into(), Instant::now()));
            assert!(session.owns("recording-one"));
            assert!(!session.owns("recording-two"));
            *session.current.borrow_mut() = Some((
                "recording-one".into(),
                Instant::now() - Duration::from_secs(320),
            ));
            assert!(!session.owns("recording-one"));
        }

        // 実際のWebView2で見本の入力欄を隠す。表示中の利用者の窓を撮影しない。
        #[test]
        #[ignore = "Windows の画面と WebView2 がある端末で実行"]
        fn recording_sample_in_webview() {
            use tao::{
                event_loop::{ControlFlow, EventLoopBuilder},
                platform::{
                    run_return::EventLoopExtRunReturn, windows::EventLoopBuilderExtWindows,
                },
                window::WindowBuilder,
            };
            use wry::{
                dpi::{PhysicalPosition, PhysicalSize},
                Rect, WebContext,
            };
            let mut events = EventLoopBuilder::new().with_any_thread(true).build();
            let host = WindowBuilder::new()
                .with_visible(false)
                .with_inner_size(PhysicalSize::new(860, 540))
                .build(&events)
                .unwrap();
            let data = tempfile::tempdir().unwrap();
            let mut context = WebContext::new(Some(data.path().to_owned()));
            let (posted, loaded) = std::sync::mpsc::channel();
            let view = crate::browser_surface::native::builder(&mut context, true)
                .with_bounds(Rect { position: PhysicalPosition::new(0,40).into(), size: PhysicalSize::new(800,460).into() })
                .with_document_title_changed_handler(move |s| {let _ = posted.send(s);})
                .with_html(r#"<!doctype html><html lang="ja"><meta charset="utf-8">
                    <style>
                    body { color:#1f4135; margin:0; background:#ecf4ed; font:16px "Yu Gothic UI",system-ui }
                    main { margin:7vh 8vw } h1 { font-size:clamp(17px,5vw,38px); margin:2vh 0 }
                    b { font:600 14px "Segoe UI"; color:#316848; letter-spacing:2px }
                    p { font-size:clamp(13px,3vw,20px) } progress { display:block; width:76vw; accent-color:#1d7352; margin:5vh 0 2vh }
                    input { background:#f30000; width:35vw; height:8vh; border:none; margin-top:3vh }
                    </style>
                    <main><b>TRAIL 02</b><h1>駅から湖畔までの散歩道</h1><p>展望台を通る道　·　1.2 km　·　徒歩 14 分</p>
                    <progress max="100" value="60"></progress>駅前広場　→　展望台　→　湖畔<br><input></main>
                    <script>document.title="local-sample";</script></html>"#)
                .build_as_child(&host).unwrap();
            view.set_visible(true).unwrap();
            let mut wait = |done: &mut dyn FnMut() -> bool| {
                let end = Instant::now() + Duration::from_secs(5);
                let mut ok = false;
                events.run_return(|_, _, flow| {
                    if !ok {
                        ok = done();
                    }
                    *flow = if ok || Instant::now() > end {
                        ControlFlow::Exit
                    } else {
                        ControlFlow::WaitUntil(Instant::now() + Duration::from_millis(5))
                    };
                });
                assert!(ok, "表示部品の応答がありません");
            };
            wait(&mut || loaded.try_recv().ok().as_deref() == Some("local-sample"));
            let mut step = |script: Option<&str>| {
                let (send, mut receive) = oneshot::channel();
                if let Some(code) = script {
                    probe(&view, code, send).unwrap();
                } else {
                    image(&view, send).unwrap();
                }
                let mut result = None;
                wait(&mut || {
                    result = receive.try_recv().ok();
                    result.is_some()
                });
                result.unwrap()
            };
            let red = |data: &[u8]| {
                let pixels = ::image::load_from_memory(data).unwrap().to_rgb8();
                // 画面倍率による論理座標との往復で端が1画素動く端末がある。
                assert!(pixels.width().abs_diff(800) <= 2 && pixels.height().abs_diff(460) <= 2);
                pixels
                    .pixels()
                    .filter(|p| p[0] > 185 && p[1] < 35 && p[2] < 35)
                    .count()
            };
            let mut original = 0;
            for _ in 0..10 {
                original = red(&step(None).unwrap());
                if original > 1000 {
                    break;
                }
            }
            assert!(original > 1000, "赤い見本欄があることを先に確認");
            step(Some(&setup(true, true))).unwrap();
            for _ in 0..25 {
                std::thread::sleep(Duration::from_millis(24));
                if step(Some(VERIFY)).is_ok() {
                    break;
                }
            }
            step(Some(VERIFY)).unwrap();
            let hidden = step(None).unwrap();
            step(Some(VERIFY)).unwrap();
            assert_eq!(red(&hidden), 0, "録画の先頭の一枚から入力欄を隠す");
            if let Some(out) = std::env::var_os("UNICREW_RECORDING_EXAMPLE_DIR") {
                use std::io::Write;
                let file = std::path::PathBuf::from(out).join("sample.jpg");
                std::fs::File::create_new(file)
                    .unwrap()
                    .write_all(&hidden)
                    .unwrap();
            }
            println!(
                "入力欄の赤い画素 {original} → 0、{} × {}、{} bytes",
                ::image::load_from_memory(&hidden).unwrap().width(),
                ::image::load_from_memory(&hidden).unwrap().height(),
                hidden.len()
            );
            step(Some("document.querySelector('input').type='password';true")).unwrap();
            assert_eq!(step(Some(VERIFY)), Err(PROTECTED));
            step(Some(REMOVE)).unwrap();
            assert_eq!(step(Some(&setup(false, false))), Err(PROTECTED));
            assert_eq!(step(Some(VERIFY)), Err(PROTECTED));
        }

        #[test]
        fn fixed_controls_only_and_no_typed_text() {
            for (clicks, keys) in [(false, false), (false, true), (true, false), (true, true)] {
                let text = setup(clicks, keys);
                assert!(text.contains(&format!("const keys = {keys}")));
                assert!(text.contains(&format!("const clicks = {clicks}")));
                assert!(!text.contains("event.key") && !text.contains(".value"));
                assert!(text.contains("password") && text.contains("one-time-code"));
            }
            assert!(serde_json::from_str::<Action>(
                r#"{"action":"start","keys":true,"clicks":true,"code":"text"}"#
            )
            .is_err());
            assert!(serde_json::from_str::<Action>(r#"{"action":"start","keys":true}"#).is_err());
        }
    }
}
