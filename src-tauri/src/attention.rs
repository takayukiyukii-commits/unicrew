//! 作業が終わったことを知らせる仕組み（2026-10-07 追加）。
//!
//! - タスクトレイ（通知領域）にアイコンを常駐させる。左クリックで UNICREW を前に出す。
//!   右クリックのメニューに「開く」「終了」
//! - 未確認の完了があると、トレイのアイコンとタスクバーのボタンに赤い印を付ける
//!   （Windows はタスクバーの数字バッジが無いので overlay icon。macOS は Dock の数字）
//! - 作業完了を OS の通知で出す
//! - 「×で閉じても常駐」が ON なら、メイン窓の × は終了ではなく隠すだけにする
//!
//! 🚨 常駐の既定は Rust 側では OFF。画面側が設定を読んで `set_tray_resident(true)` を
//!    送ってきてから ON になる。画面が壊れて起動しなかったときに「× で終われない」を作らない。
//! 🚨 印の画像はファイルを足さず、アプリのアイコンから実行時に作る（版を上げても絵がずれない）。

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const TRAY_ID: &str = "unicrew-main";
const MAIN_WINDOW: &str = "main";

static TRAY_RESIDENT: AtomicBool = AtomicBool::new(false);
/// 画面が立ち上がって設定を送ってきた。まだなら書きかけも無いので、画面の返事は待たない。
static SCREEN_READY: AtomicBool = AtomicBool::new(false);
static TOLD_RESIDENT: AtomicBool = AtomicBool::new(false);
static UNREAD: AtomicU32 = AtomicU32::new(0);

/// 赤い印の色（RGBA）。
const DOT: [u8; 4] = [0xF0, 0x3E, 0x3E, 0xFF];
const RIM: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];

/// タスクバーに重ねる印の一辺（px）。16px だと高 DPI で拡大されて粗く見えるので 32px で作る。
pub const DOT_ICON_SIZE: u32 = 32;

/// 1 画素のうち円（半径 r）に入る割合（4x4 の点で数える＝縁をなめらかにする）。
fn coverage(px: u32, py: u32, cx: f32, cy: f32, r: f32) -> f32 {
    let mut hit = 0u32;
    for sy in 0..4 {
        for sx in 0..4 {
            let dx = px as f32 + (sx as f32 + 0.5) / 4.0 - cx;
            let dy = py as f32 + (sy as f32 + 0.5) / 4.0 - cy;
            if dx * dx + dy * dy <= r * r {
                hit += 1;
            }
        }
    }
    hit as f32 / 16.0
}

/// `color` を割合 `a` で重ねる（下の画素の透明度も保つ）。
fn blend(dst: &mut [u8], color: [u8; 4], a: f32) {
    if a <= 0.0 {
        return;
    }
    let da = dst[3] as f32 / 255.0;
    let oa = a + da * (1.0 - a);
    for k in 0..3 {
        let c = (color[k] as f32 * a + dst[k] as f32 * da * (1.0 - a)) / oa;
        dst[k] = c.round().clamp(0.0, 255.0) as u8;
    }
    dst[3] = (oa * 255.0).round().clamp(0.0, 255.0) as u8;
}

/// 白い細い縁つきの赤い丸を、中心 (cx, cy)・半径 r で描く。
fn paint_dot(out: &mut [u8], w: u32, h: u32, cx: f32, cy: f32, r: f32, rim: f32) {
    for y in 0..h {
        for x in 0..w {
            let outer = coverage(x, y, cx, cy, r + rim);
            if outer <= 0.0 {
                continue;
            }
            let inner = coverage(x, y, cx, cy, r);
            let i = ((y * w + x) * 4) as usize;
            blend(&mut out[i..i + 4], RIM, outer);
            blend(&mut out[i..i + 4], DOT, inner);
        }
    }
}

/// アイコンの右上に小さな赤い丸を重ねた RGBA を返す（元の画像は変えない）。
pub fn with_badge(rgba: &[u8], w: u32, h: u32) -> Vec<u8> {
    let mut out = rgba.to_vec();
    let size = w.min(h) as f32;
    let r = size * 0.17;
    let rim = size * 0.035;
    let cx = w as f32 - r - rim - size * 0.03;
    let cy = r + rim + size * 0.03;
    paint_dot(&mut out, w, h, cx, cy, r, rim);
    out
}

/// タスクバーのボタンに重ねる小さな赤丸（Windows の overlay icon 用）。
/// Windows は印をボタンの右下に置くので、丸も画像の右下寄りに描いてアイコンの角に添わせる。
pub fn dot_icon() -> Vec<u8> {
    let n = DOT_ICON_SIZE;
    let mut out = vec![0u8; (n * n * 4) as usize];
    let s = n as f32;
    let r = s * 0.21;
    let rim = s * 0.055;
    let c = s - r - rim - s * 0.04;
    paint_dot(&mut out, n, n, c, c, r, rim);
    out
}

fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

// 通知領域からの「終了」と、窓の「閉じる」は別々に扱う。
// 取り消しや窓の作り直しをまたいで、前の確認が終了を許可しないようにする。
static QUIT_SEQUENCE: AtomicU32 = AtomicU32::new(0);
static QUIT_PENDING: AtomicU32 = AtomicU32::new(0);

fn take_quit(pending: &AtomicU32, id: u32) -> bool {
    id != 0 && pending.compare_exchange(id, 0, Ordering::SeqCst, Ordering::SeqCst).is_ok()
}

pub fn forget_editor_quit() {
    QUIT_PENDING.store(0, Ordering::SeqCst);
}

pub(super) fn request_quit<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let Some(editor) = app.get_webview_window("editor") else {
        app.exit(0);
        return Ok(());
    };
    let id = QUIT_SEQUENCE.fetch_add(1, Ordering::SeqCst).wrapping_add(1).max(1);
    QUIT_PENDING.store(id, Ordering::SeqCst);
    let _ = editor.unminimize();
    let _ = editor.show();
    let _ = editor.set_focus();
    if let Err(err) = app.emit_to(tauri::EventTarget::window("editor"), "editor://quit-requested", id) {
        take_quit(&QUIT_PENDING, id);
        return Err(format!("エディターの終了確認に失敗しました: {err}"));
    }
    Ok(())
}

#[tauri::command]
pub async fn answer_editor_quit(window: tauri::WebviewWindow, id: u32, confirmed: bool) -> Result<(), String> {
    if window.label() != "editor" || !take_quit(&QUIT_PENDING, id) {
        return Err("終了の要求が変わりました".into());
    }
    if confirmed {
        window.app_handle().exit(0);
    }
    Ok(())
}

// 通知領域の「終了」と、常駐を切った人の×。書きかけは画面しか知らないので、先に画面へ確認の文を頼む。
// 画面が固まっている・隠れて止まっているときも終われるように、返事が無ければこちらだけで確認を出す。
const SCREEN_REPLY: Duration = Duration::from_secs(3);
const UNSEEN: Duration = Duration::from_millis(300);
/// 確認の窓が前に出るまでの猶予。この間の続け押しは、頼み直しと読まない。
const SHOWING: Duration = Duration::from_secs(1);
static TRAY_PENDING: AtomicU32 = AtomicU32::new(0);
static CLOSE_PENDING: AtomicU32 = AtomicU32::new(0);
/// 確認を出したのに、人の答えをまだ受け取っていない（出した時刻）。
static UNANSWERED: Mutex<Option<Instant>> = Mutex::new(None);
/// 続けて2回、人には押せない速さで確認が返った＝確認の窓を出せていない。1回だけなら Alt+F4 の二度押しで消えたと読む。
const BLIND: u32 = 2;
/// 続けてと数える間。古い失敗を理由に、次の終了で確認を飛ばさない。
const BLIND_FOR: Duration = Duration::from_secs(10);
/// 速すぎる返りが続いた数と、最後の時刻。
static EARLY: Mutex<Option<(u32, Instant)>> = Mutex::new(None);

/// 確認の後にすること。途切れるものが無いまま×が押されたら、メインの窓だけを閉じ、エディターや資料の窓は残す。
#[derive(Debug, Clone, Copy, PartialEq)]
enum Leave {
    App,
    Window,
}

/// もう一度「終了」や×が押されたときにすること。
#[derive(Debug, PartialEq)]
enum Again {
    Ask,
    Wait,
    Go,
}

/// waiting＝画面の返事待ち。asked＝答えの無い確認を出してからの時間。early＝速すぎる返りが続いた数と、最後からの時間。
fn again(waiting: bool, asked: Option<Duration>, early: Option<(u32, Duration)>) -> Again {
    match asked {
        // 確認に答えが無いまま、もう一度選ばれた＝確認の窓が見えていない。終われなくしない。
        Some(time) if time >= SHOWING => Again::Go,
        Some(_) => Again::Wait,
        None if waiting => Again::Wait,
        None => match early {
            Some((times, time)) if times >= BLIND && time < SHOWING => Again::Wait,
            Some((times, time)) if times >= BLIND && time < BLIND_FOR => Again::Go,
            _ => Again::Ask,
        },
    }
}

/// 続いた数。間が空いたら数え直す。
fn count_early(before: Option<(u32, Duration)>) -> u32 {
    match before {
        Some((times, time)) if time < BLIND_FOR => times + 1,
        _ => 1,
    }
}

fn early() -> Option<(u32, Duration)> {
    EARLY.lock().unwrap_or_else(|e| e.into_inner()).map(|(times, at)| (times, at.elapsed()))
}

fn set_early(times: Option<u32>) {
    *EARLY.lock().unwrap_or_else(|e| e.into_inner()) = times.map(|times| (times, Instant::now()));
}

/// 待たせた押しでも時刻を進める。キーを押しっぱなしにしただけで、確認なしに終わらせない。
fn keep_waiting() {
    if let Some((times, _)) = early().filter(|(_, time)| *time < BLIND_FOR) {
        set_early(Some(times));
    }
}

fn set_unanswered(at: Option<Instant>) {
    *UNANSWERED.lock().unwrap_or_else(|e| e.into_inner()) = at;
}

fn unanswered() -> Option<Duration> {
    UNANSWERED.lock().unwrap_or_else(|e| e.into_inner()).map(|at| at.elapsed())
}

/// 終了の確認に出す文。
#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
pub struct QuitAsk {
    body: String,
    ok: String,
    cancel: String,
}

/// 画面の助けなしで作る確認の文。途切れるものが無いと分かったときだけ None（そのまま終わる）。
fn fallback_ask(risks: Result<Vec<crate::quit_shortcut::Risk>, String>, how: Leave, english: bool) -> Option<QuitAsk> {
    use crate::quit_shortcut::Risk;
    let tr = |ja: &'static str, en: &'static str| if english { en } else { ja };
    let lines: Vec<&str> = match risks {
        // ×だけなら資料の窓は残る。ほかに途切れるものが無ければ聞かない。
        Ok(risks) if how == Leave::Window && risks.iter().all(|risk| *risk == Risk::Preview) => vec![],
        Ok(risks) => risks
            .iter()
            .map(|risk| match risk {
                Risk::Agent => tr("作業中の AI があります。", "An AI is still working."),
                Risk::Terminal => tr("ターミナルや実行中の処理も閉じます。", "Terminals and running processes will also close."),
                Risk::Preview => tr("資料の別窓も閉じます。保存前の変更は失われます。", "Separate file windows will also close, and unsaved changes will be lost."),
            })
            .collect(),
        Err(_) => vec![tr("作業の状態を確かめられませんでした。途中の作業があれば止まります。", "Couldn't check what is running. Any work in progress will stop.")],
    };
    (!lines.is_empty()).then(|| QuitAsk {
        body: format!("{}\n\n{}", lines.join("\n"), tr("UNICREW を終了しますか？", "Quit UNICREW?")),
        ok: tr("終了する", "Quit").into(),
        cancel: tr("終了しない", "Don't quit").into(),
    })
}

/// 人が答えたか。窓が出せないと、人には押せない速さで「終了しない」が返る。
fn answered(confirmed: bool, shown_for: Duration) -> bool {
    confirmed || shown_for >= UNSEEN
}

fn leave<R: Runtime>(app: &AppHandle<R>, how: Leave) {
    let done = match how {
        Leave::App => request_quit(app),
        Leave::Window => match app.get_webview_window(MAIN_WINDOW) {
            Some(main) => main.destroy().map_err(|error| error.to_string()),
            None => Ok(()),
        },
    };
    if let Err(error) = done {
        eprintln!("[unicrew/quit] {error}");
    }
}

fn confirm_quit<R: Runtime>(app: &AppHandle<R>, ask: Option<QuitAsk>, how: Leave) {
    let Some(ask) = ask else { return leave(app, how) };
    show_main(app);
    set_unanswered(Some(Instant::now()));
    let mut dialog = app
        .dialog()
        .message(ask.body)
        .title("UNICREW")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(ask.ok, ask.cancel));
    if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
        dialog = dialog.parent(&main);
    }
    let handle = app.clone();
    let shown = Instant::now();
    dialog.show(move |confirmed| {
        set_unanswered(None);
        set_early((!answered(confirmed, shown.elapsed())).then(|| count_early(early())));
        // 聞いた文のとおり全部終える。メインの窓だけを閉じると、AI とターミナルが画面の無いまま動き続ける。
        if confirmed {
            leave(&handle, Leave::App);
        }
    });
}

fn quit_from_tray<R: Runtime>(app: &AppHandle<R>) {
    match again(false, unanswered(), early()) {
        Again::Ask => {
            // ×の返事を待っていても、アプリごと終えるほうを優先する。
            CLOSE_PENDING.store(0, Ordering::SeqCst);
            ask_leave(app, Leave::App);
        }
        Again::Wait => keep_waiting(),
        Again::Go => {
            set_unanswered(None);
            set_early(None);
            leave(app, Leave::App);
        }
    }
}

/// メインの窓の × が押されたとき（常駐が OFF）。確かめ終わるまで閉じるのを止めるなら true。
pub fn review_close<R: Runtime>(window: &tauri::Window<R>) -> bool {
    if window.label() != MAIN_WINDOW {
        return false;
    }
    let waiting = [&TRAY_PENDING, &CLOSE_PENDING].iter().any(|id| id.load(Ordering::SeqCst) != 0);
    match again(waiting, unanswered(), early()) {
        Again::Ask => ask_leave(window.app_handle(), Leave::Window),
        Again::Wait => keep_waiting(),
        Again::Go => {
            set_unanswered(None);
            set_early(None);
            leave(window.app_handle(), Leave::App);
        }
    }
    true
}

/// 返事待ちの番号の置き場と、画面に送る知らせの名前（lib/tauri.ts の listenTrayQuit が受ける）。
fn quit_event(how: Leave) -> (&'static AtomicU32, &'static str) {
    match how {
        Leave::App => (&TRAY_PENDING, "tray://quit-requested"),
        Leave::Window => (&CLOSE_PENDING, "window://close-requested"),
    }
}

fn ask_leave<R: Runtime>(app: &AppHandle<R>, how: Leave) {
    let (pending, event) = quit_event(how);
    let id = QUIT_SEQUENCE.fetch_add(1, Ordering::SeqCst).wrapping_add(1).max(1);
    pending.store(id, Ordering::SeqCst);
    let asked = SCREEN_READY.load(Ordering::SeqCst)
        && app.get_webview_window(MAIN_WINDOW).is_some()
        && app.emit_to(tauri::EventTarget::window(MAIN_WINDOW), event, id).is_ok();
    let app = app.clone();
    std::thread::spawn(move || {
        if asked {
            std::thread::sleep(SCREEN_REPLY);
        }
        if take_quit(pending, id) {
            let risks = crate::quit_shortcut::current_risks(&app, &app.state::<crate::AgentState>());
            confirm_quit(&app, fallback_ask(risks, how, crate::ui_lang::is_en()), how);
        }
    });
}

/// 画面が調べた結果。途切れるものが無ければ ask は空で、そのまま終わる。
/// stay＝画面の側がもう止めて知らせている（録画中の×）。確認を重ねない。
#[tauri::command]
pub async fn answer_tray_quit(
    window: tauri::WebviewWindow,
    id: u32,
    ask: Option<QuitAsk>,
    stay: Option<bool>,
) -> Result<(), String> {
    if window.label() != MAIN_WINDOW {
        return Err("終了の要求が変わりました".into());
    }
    let how = if take_quit(&TRAY_PENDING, id) {
        Leave::App
    } else if take_quit(&CLOSE_PENDING, id) {
        Leave::Window
    } else {
        return Err("終了の要求が変わりました".into());
    };
    if stay != Some(true) {
        confirm_quit(window.app_handle(), ask, how);
    }
    Ok(())
}

/// 通知領域の項目（開く・終了）。画面の案内の文は、この名前で書いてある。
fn tray_labels(english: bool) -> [&'static str; 2] {
    if english { ["Open UNICREW", "Quit UNICREW"] } else { ["UNICREW を開く", "UNICREW を終了"] }
}

/// 通知領域のアイコンに重ねたときの文。
fn tray_tip(english: bool, count: u32) -> String {
    match count {
        0 => "UNICREW Beta".into(),
        _ if english => format!("UNICREW Beta — finished tasks: {count}"),
        _ => format!("UNICREW Beta — 終わった作業が {count} 件あります"),
    }
}

fn tray_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let [open, quit] = tray_labels(crate::ui_lang::is_en());
    let open = MenuItem::with_id(app, "unicrew-open", open, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "unicrew-quit", quit, true, None::<&str>)?;
    Menu::with_items(app, &[&open, &quit])
}

/// 表示言語が変わったとき、通知領域の項目も同じ言語にする。
pub fn relabel_tray<R: Runtime>(app: &AppHandle<R>) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id(TRAY_ID), tray_menu(app)) {
        let _ = tray.set_menu(Some(menu));
        let _ = tray.set_tooltip(Some(tray_tip(crate::ui_lang::is_en(), UNREAD.load(Ordering::Relaxed))));
    }
}

/// 起動時に1回呼ぶ。トレイのアイコンを作る。
pub fn setup_tray<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let menu = tray_menu(app)?;
    let mut b = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("UNICREW Beta")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, ev| match ev.id.as_ref() {
            "unicrew-open" => show_main(app),
            "unicrew-quit" => quit_from_tray(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = ev
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    b.build(app)?;
    Ok(())
}

/// 未確認の件数を反映する（0 で印を消す）。
pub fn apply_unread<R: Runtime>(app: &AppHandle<R>, count: u32) {
    UNREAD.store(count, Ordering::Relaxed);
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Some(base) = app.default_window_icon() {
            let img = if count > 0 {
                Image::new_owned(
                    with_badge(base.rgba(), base.width(), base.height()),
                    base.width(),
                    base.height(),
                )
            } else {
                base.clone().to_owned()
            };
            let _ = tray.set_icon(Some(img));
        }
        let _ = tray.set_tooltip(Some(tray_tip(crate::ui_lang::is_en(), count)));
    }
    if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
        #[cfg(target_os = "windows")]
        {
            let icon = if count > 0 {
                Some(Image::new_owned(dot_icon(), DOT_ICON_SIZE, DOT_ICON_SIZE))
            } else {
                None
            };
            let _ = w.set_overlay_icon(icon);
        }
        #[cfg(target_os = "macos")]
        {
            let _ = w.set_badge_count(if count > 0 { Some(count as i64) } else { None });
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            let _ = &w;
        }
    }
}

pub fn notify<R: Runtime>(app: &AppHandle<R>, title: &str, body: &str) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| e.to_string())
}

/// メイン窓の × が押されたとき。常駐が ON なら隠して true を返す（呼び出し側が閉じるのを止める）。
pub fn hide_instead_of_close<R: Runtime>(window: &tauri::Window<R>) -> bool {
    if window.label() != MAIN_WINDOW || !TRAY_RESIDENT.load(Ordering::Relaxed) {
        return false;
    }
    let _ = window.hide();
    // 1回目だけ「終わったのではなく常駐している」と知らせる（消えたと思われないように）
    if !TOLD_RESIDENT.swap(true, Ordering::Relaxed) {
        let _ = notify(
            window.app_handle(),
            &crate::ui_lang::tr("UNICREW は通知領域で動いています", "UNICREW is still running in the system tray"),
            &crate::ui_lang::tr(
                "作業が終わったらお知らせします。終了するときは通知領域のアイコンを右クリック →「UNICREW を終了」",
                "You'll be notified when work finishes. To quit, right-click the tray icon and choose “Quit UNICREW”.",
            ),
        );
    }
    true
}

#[tauri::command]
pub fn set_tray_resident(enabled: bool) {
    TRAY_RESIDENT.store(enabled, Ordering::Relaxed);
    SCREEN_READY.store(true, Ordering::SeqCst);
}

// 窓の題に本文や作業場所の名前を出さない。状態は決められた値だけを受け取る。
#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkStatus {
    Working,
    Permission,
    Approval,
    Input,
    Idle,
    Budget,
    Limit,
}

fn work_title(status: Option<WorkStatus>, english: bool, own_screen: bool) -> String {
    let mark = match (own_screen, english) {
        (false, _) => "",
        (true, false) => "（自分で作った画面）",
        (true, true) => " (your own screen)",
    };
    let (ja, en) = match status {
        Some(WorkStatus::Working) => ("作業中", "Working"),
        Some(WorkStatus::Permission) => ("許可待ち", "Needs permission"),
        Some(WorkStatus::Approval) => ("承認待ち", "Needs approval"),
        Some(WorkStatus::Input) => ("回答待ち", "Needs your input"),
        Some(WorkStatus::Idle) => ("待機中", "Idle"),
        Some(WorkStatus::Budget) => ("使用量の上限で停止", "Stopped at the usage limit"),
        Some(WorkStatus::Limit) => ("利用枠の回復待ち", "Waiting for the usage limit to reset"),
        None => return format!("UNICREW Beta{mark}"),
    };
    format!("{} · UNICREW Beta{mark}", if english { en } else { ja })
}

/// 自分で作った画面で開いたとき、窓の題に印を付ける。画面の側が題を送ってこなくても分かるよう、窓を作ったらすぐに付ける。
pub fn mark_own_screen(app: &AppHandle) {
    if let (Some(english), Some(window)) = (crate::custom_screen::active(), app.get_webview_window(MAIN_WINDOW)) {
        let _ = window.set_title(&work_title(None, english, true));
    }
}

#[tauri::command]
pub fn set_work_title(
    window: tauri::WebviewWindow,
    status: Option<WorkStatus>,
    english: bool,
) -> Result<(), String> {
    if window.label() != MAIN_WINDOW {
        return Err("main window required".to_owned());
    }
    window
        .set_title(&work_title(status, english, crate::custom_screen::active().is_some()))
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub fn set_unread_badge(app: AppHandle, count: u32) {
    apply_unread(&app, count);
}

#[tauri::command]
pub fn notify_work_done(app: AppHandle, title: String, body: String) -> Result<(), String> {
    notify(&app, &title, &body)
}

/// 通知に付けるボタン1つ（id＝押されたときに画面へ返す名前／label＝ボタンの文）。
#[derive(Debug, Clone, serde::Deserialize)]
pub struct AskAction {
    pub id: String,
    pub label: String,
}

/// 通知のボタンが押されたときに画面へ送る中身（イベント名 `attention:action`）。
/// action はボタンの id。通知の本文を押したときは空。
#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct ActionPayload {
    pub tag: String,
    pub action: String,
}

/// 通知に出せるボタンの数（Windows のトーストは5つまで。多すぎる頼みは先頭だけ使う）。
pub const MAX_ASK_ACTIONS: usize = 3;

/// 押されたボタンから、画面へ送る中身と「窓を前に出すか」を決める。
/// 本文を押した（ボタンでない）・「開いて確かめる」は窓を前に出す。許可・OK などは窓を出さずに答えだけ送る。
pub fn action_outcome(tag: &str, action: Option<String>) -> (ActionPayload, bool) {
    let action = action.unwrap_or_default();
    let show = action.is_empty() || action == "open";
    (ActionPayload { tag: tag.to_string(), action }, show)
}

#[cfg(target_os = "windows")]
fn toast_app_id<R: Runtime>(app: &AppHandle<R>) -> String {
    // 開発版（target\debug・target\release から動かしたとき）は、登録済みの名前を借りないと通知が出ない
    // （tauri-plugin-notification と同じ見分け方）
    let dev = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.display().to_string()))
        .map(|d| d.ends_with("\\target\\debug") || d.ends_with("\\target\\release"))
        .unwrap_or(false);
    if dev {
        tauri_winrt_notification::Toast::POWERSHELL_APP_ID.to_string()
    } else {
        app.config().identifier.clone()
    }
}

/// ボタン付きの通知の中身を組み立てる（出すのは呼び出し側）。
#[cfg(target_os = "windows")]
fn build_ask_toast(
    app_id: &str,
    title: &str,
    body: &str,
    actions: &[AskAction],
) -> tauri_winrt_notification::Toast {
    let mut toast = tauri_winrt_notification::Toast::new(app_id)
        .title(title)
        .text1(body);
    for a in actions.iter().take(MAX_ASK_ACTIONS) {
        toast = toast.add_button(&a.label, &a.id);
    }
    toast
}

/// ボタン付きの通知を出す。押されたら `attention:action` を画面へ送る。
/// 🚨 ボタンが出るのは Windows だけ。macOS・Linux はふつうの通知になる（押すと窓が前に出るだけ）。
#[tauri::command]
pub fn notify_with_actions(
    app: AppHandle,
    title: String,
    body: String,
    tag: String,
    actions: Vec<AskAction>,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use tauri::Emitter;
        let toast = build_ask_toast(&toast_app_id(&app), &title, &body, &actions);
        let handle = app.clone();
        toast
            .on_activated(move |action| {
                let (payload, show) = action_outcome(&tag, action);
                if show {
                    show_main(&handle);
                }
                let _ = handle.emit("attention:action", payload);
                Ok(())
            })
            .show()
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (&tag, &actions);
        notify(&app, &title, &body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_items_follow_the_display_language() {
        assert_eq!(tray_labels(false), ["UNICREW を開く", "UNICREW を終了"]);
        assert_eq!(tray_labels(true), ["Open UNICREW", "Quit UNICREW"]);
        assert_eq!(tray_tip(false, 2), "UNICREW Beta — 終わった作業が 2 件あります");
        assert_eq!(tray_tip(true, 2), "UNICREW Beta — finished tasks: 2");
        assert_eq!(tray_tip(true, 0), "UNICREW Beta");
        // 画面の案内が、その言語の項目の名前を指している
        for (english, words) in [
            (false, include_str!("../../lib/messages/ja/common.json")),
            (true, include_str!("../../lib/messages/en/common.json")),
        ] {
            let words: serde_json::Value = serde_json::from_str(words).unwrap();
            for key in ["settings.work.trayBody", "editor.guardFailed", "customScreen.recover"] {
                assert!(words[key].as_str().unwrap().contains(tray_labels(english)[1]), "{key}");
            }
        }
    }

    #[test]
    fn window_status_has_no_free_text_and_matches_the_ui() {
        let ja: serde_json::Value =
            serde_json::from_str(include_str!("../../lib/messages/ja/chat.json")).unwrap();
        let en: serde_json::Value =
            serde_json::from_str(include_str!("../../lib/messages/en/chat.json")).unwrap();
        for key in [
            "working",
            "permission",
            "approval",
            "input",
            "idle",
            "budget",
            "limit",
        ] {
            let status: WorkStatus = serde_json::from_value(key.into()).unwrap();
            for (english, labels) in [(false, &ja), (true, &en)] {
                let label = labels[format!("live.{key}")].as_str().unwrap();
                assert_eq!(
                    work_title(Some(status), english, false),
                    format!("{label} · UNICREW Beta")
                );
                let mark = if english { " (your own screen)" } else { "（自分で作った画面）" };
                assert_eq!(work_title(Some(status), english, true), format!("{label} · UNICREW Beta{mark}"));
            }
        }
        assert!(serde_json::from_value::<WorkStatus>("private file".into()).is_err());
        assert_eq!(work_title(None, true, false), "UNICREW Beta");
        assert_eq!(work_title(None, false, false), "UNICREW Beta");
        assert_eq!(work_title(None, false, true), "UNICREW Beta（自分で作った画面）");
    }

    #[test]
    fn only_latest_editor_quit_can_be_answered_once() {
        let pending = AtomicU32::new(0);
        assert!(!take_quit(&pending, 0));
        assert!(!take_quit(&pending, 1));
        pending.store(2, Ordering::SeqCst);
        assert!(!take_quit(&pending, 1));
        assert!(take_quit(&pending, 2));
        assert!(!take_quit(&pending, 2));
    }

    #[test]
    fn tray_quit_asks_when_work_would_stop_or_is_unknown() {
        use crate::quit_shortcut::Risk::*;
        assert_eq!(fallback_ask(Ok(vec![]), Leave::App, false), None);
        let ask = fallback_ask(Ok(vec![Agent, Terminal, Preview]), Leave::App, false).unwrap();
        for word in ["AI", "ターミナル", "資料", "終了しますか"] {
            assert!(ask.body.contains(word), "{word}");
        }
        // 途切れるものが無い×は、資料の窓を残して閉じるだけ。聞くときは全部終えるので、資料の窓も数える。
        assert_eq!(fallback_ask(Ok(vec![]), Leave::Window, false), None);
        assert_eq!(fallback_ask(Ok(vec![Preview]), Leave::Window, false), None);
        let ask = fallback_ask(Ok(vec![Agent, Terminal, Preview]), Leave::Window, false).unwrap();
        for word in ["AI", "ターミナル", "資料"] {
            assert!(ask.body.contains(word), "{word}");
        }
        for how in [Leave::App, Leave::Window] {
            assert!(fallback_ask(Err("QUIT_WRITING".into()), how, false).is_some());
        }
        // 英語の人に、日本語の文を混ぜない
        for risks in [Ok(vec![Agent, Terminal, Preview]), Err("QUIT_WRITING".into())] {
            let ask = fallback_ask(risks, Leave::App, true).unwrap();
            assert!([ask.body, ask.ok, ask.cancel].concat().is_ascii());
        }
    }

    #[test]
    fn repeated_close_asks_once_but_never_traps_the_user() {
        assert_eq!(again(false, None, None), Again::Ask);
        assert_eq!(again(true, None, None), Again::Wait, "返事待ちの続け押しで待ち時間を延ばさない");
        for waiting in [false, true] {
            assert_eq!(again(waiting, Some(Duration::from_millis(200)), None), Again::Wait, "二度押しで確認を飛ばさない");
            assert_eq!(again(waiting, Some(SHOWING), None), Again::Go, "確認の窓が出ていない");
        }
    }

    #[test]
    fn the_close_button_reaches_the_screen_that_knows_the_drafts() {
        assert!(include_str!("lib.rs").contains("|| attention::review_close(window)"));
        let screen = include_str!("../../lib/tauri.ts");
        for how in [Leave::App, Leave::Window] {
            assert!(screen.contains(&format!("on(\"{}\"", quit_event(how).1)), "{how:?}");
        }
    }

    #[test]
    fn an_unseen_confirm_does_not_block_the_next_quit() {
        let soon = Duration::from_millis(200);
        let later = Duration::from_secs(3);
        let once = count_early(None);
        // Alt+F4 の二度押しで確認が消えただけなら、次も必ず聞く。
        for time in [soon, later, BLIND_FOR] {
            assert_eq!(again(false, None, Some((once, time))), Again::Ask, "{time:?}");
        }
        let twice = count_early(Some((once, later)));
        assert_eq!(again(false, None, Some((twice, soon))), Again::Wait, "押しっぱなしで終わらせない");
        assert_eq!(again(false, None, Some((twice, later))), Again::Go, "確認の窓を出せていない");
        assert_eq!(again(false, None, Some((twice, BLIND_FOR))), Again::Ask, "古い失敗で確認を飛ばさない");
        assert_eq!(count_early(Some((twice, BLIND_FOR))), 1);
        assert!(!answered(false, Duration::from_millis(5)), "窓が出せずにすぐ戻った");
        assert!(answered(false, Duration::from_secs(1)), "人が「終了しない」を押した");
        assert!(answered(true, Duration::from_millis(5)));
    }

    #[test]
    fn badge_paints_top_right_and_keeps_the_rest() {
        let w = 32;
        let h = 32;
        let src = vec![10u8; (w * h * 4) as usize];
        let out = with_badge(&src, w, h);
        assert_eq!(out.len(), src.len());
        // 右上の丸の中心は赤
        let r = 32.0 * 0.17;
        let cx = (32.0 - r - 32.0 * 0.035 - 32.0 * 0.03) as u32;
        let cy = (r + 32.0 * 0.035 + 32.0 * 0.03) as u32;
        let i = ((cy * w + cx) * 4) as usize;
        assert_eq!(&out[i..i + 4], &DOT);
        // 左下は元のまま
        let j = (((h - 1) * w) * 4) as usize;
        assert_eq!(&out[j..j + 4], &[10, 10, 10, 10]);
    }

    #[test]
    fn dot_icon_is_small_round_and_smooth() {
        let n = DOT_ICON_SIZE;
        let d = dot_icon();
        assert_eq!(d.len(), (n * n * 4) as usize);
        // 左上の角は透明（丸が小さい）
        assert_eq!(&d[0..4], &[0, 0, 0, 0]);
        // 丸の中心は赤
        let s = n as f32;
        let c = (s - s * 0.21 - s * 0.055 - s * 0.04) as u32;
        let center = ((c * n + c) * 4) as usize;
        assert_eq!(&d[center..center + 4], &DOT);
        // 縁は中間の透明度を持つ画素がある（ギザギザでない）
        let partial = d.chunks(4).filter(|p| p[3] > 0 && p[3] < 255).count();
        assert!(partial >= 8, "なめらかな縁の画素が少ない: {partial}");
    }

    /// 目視確認用に PNG の元データを書き出す（通常のテストでは走らない）。
    #[test]
    #[ignore]
    fn dump_preview() {
        let dir = std::env::var("UNICREW_BADGE_DUMP").expect("UNICREW_BADGE_DUMP");
        std::fs::write(format!("{dir}/dot.rgba"), dot_icon()).unwrap();
        let src = vec![0x40u8; 64 * 64 * 4];
        std::fs::write(format!("{dir}/badge64.rgba"), with_badge(&src, 64, 64)).unwrap();
    }

    #[test]
    fn button_sends_answer_without_showing_window() {
        let (p, show) = action_outcome("perm:p-1", Some("allow".into()));
        assert_eq!(p, ActionPayload { tag: "perm:p-1".into(), action: "allow".into() });
        assert!(!show, "許可のボタンでは窓を前に出さない");
    }

    #[test]
    fn body_click_and_open_button_show_window() {
        let (p, show) = action_outcome("approval:a-1", None);
        assert_eq!(p.action, "");
        assert!(show, "本文を押したら窓を前に出す");
        let (_, show) = action_outcome("approval:a-1", Some("open".into()));
        assert!(show, "「開いて確かめる」は窓を前に出す");
    }

    /// 本物の通知を1つ出して、Windows が受け付けるかを確かめる（通常のテストでは走らない）。
    /// `UNICREW_TOAST_SMOKE` に書き出し先のファイルを入れて `--ignored` で回す。
    /// 20秒のあいだにボタンを押すと、押されたボタンの id がそのファイルに書かれる。
    #[cfg(target_os = "windows")]
    #[test]
    #[ignore]
    fn toast_smoke() {
        let out = std::env::var("UNICREW_TOAST_SMOKE").expect("UNICREW_TOAST_SMOKE");
        let actions = vec![
            AskAction { id: "allow".into(), label: "許可する".into() },
            AskAction { id: "deny".into(), label: "許可しない".into() },
        ];
        let out2 = out.clone();
        build_ask_toast(
            tauri_winrt_notification::Toast::POWERSHELL_APP_ID,
            "UNICREW 通知の試験",
            "ボタンが2つ出ていれば OK です（押さなくても構いません）",
            &actions,
        )
        .on_activated(move |action| {
            let (p, show) = action_outcome("perm:smoke", action);
            let _ = std::fs::write(&out2, format!("clicked action={:?} show={}", p.action, show));
            Ok(())
        })
        .show()
        .expect("通知を出せなかった");
        std::fs::write(&out, "shown").unwrap();
        std::thread::sleep(std::time::Duration::from_secs(20));
    }

    #[test]
    fn resident_is_off_until_the_screen_turns_it_on() {
        // 画面が設定を送る前に × を押されたら、従来どおり終了させる
        assert!(!TRAY_RESIDENT.load(Ordering::Relaxed));
    }
}
