//! Provider 抽象レイヤ。
//!
//! 各 CLI を子プロセスとして動かす。Claude は既存の Agent SDK 経由と CLI 直接起動を切り替える。
//! ここでは provider ごとの差異（CLI 名、フラグ、stream-json フォーマット）を
//! 共通 trait で吸収する。
//!
//! 現在の provider:
//!  - claude  → `claude` CLI（Anthropic公式、Pro/Max OAuth または ANTHROPIC_API_KEY）
//!  - codex   → `codex` CLI（OpenAI公式、ChatGPT Plus/Pro OAuth または OPENAI_API_KEY）
//!  - gemini  → `gemini`（毎回確認は ACP、ほかは stream-json）
//!  - cursor  → `cursor-agent`（毎回確認は ACP、Windows は WSL）
//!  - grok    → `grok agent stdio`（ACP）
//!  - goose     → `goose acp` subprocess（業界標準 ACP プロトコル経由、Apache-2.0、Sprint 1 で追加）
//!  - opencode  → `opencode acp` subprocess（同上、MIT、Sprint 2 で追加）
//!  - codex-acp → `codex-acp`（zed-industries 製、Apache-2.0、Codex と同じログイン）
//!  - kiro      → `kiro-cli acp`（問い合わせは標準入出力から渡す）
//!  - qwen      → `qwen --acp`（許可を聞く度合いで起動。QwenLM/Alibaba、Apache-2.0。接続先は `qwen` の `/auth` で選ぶ）
//!  - kimi      → `kimi acp`（Moonshot AI、公式スクリプトで配布、OAuth login で認証、Sprint 3）
//!  - antigravity → `agy acp`（Google の個人アカウントまたは本人が登録・確認した API の接続）
//!
//!  - fx        → `fx acp`（Windows は利用者の WSL）
//!  - muse      → `muse serve`（標準入出力・MSP）
//!  - pi        → `pi --mode rpc`（使う前に確認する拡張を明示）
//!
//! 将来追加候補:
//!  - copilot   → `copilot` CLI（GitHub）

pub mod acp_transport;
pub mod antigravity;
pub mod claude;
mod questions;
mod mcp_form;
pub(crate) mod claude_models;
pub(crate) mod claude_sdk;
mod claude_context;
pub mod codex;
mod codex_child;
#[cfg(windows)]
pub(crate) use codex_child::windows::Group as ProcessGroup;
mod codex_limits;
pub mod codex_acp;
pub mod cursor;
pub mod gemini;
pub mod goose;
pub mod grok;
pub mod images;
mod snapshots;
pub(crate) use snapshots::{prepare_images, Snapshot};
pub mod kimi;
pub mod kiro;
pub mod opencode;
mod prompt_usage;
pub mod opencode_local;
pub mod fx;
pub mod muse;
pub mod pi;
pub mod qwen;
pub mod stream_parser;
pub mod types;

use crate::process_group::ProcessGroup as Group;
use crate::providers::images::InputImage;
use crate::providers::types::{NormalizedEvent, ProviderError, SpawnOpts};
use std::sync::{atomic::{AtomicBool, Ordering}, Arc, Weak};
use std::time::{Duration, Instant};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

/// 全 provider 共通インターフェイス。
#[async_trait::async_trait]
pub trait CliProvider: Send + Sync {
    /// プロバイダ識別子（"claude" / "codex" / 等）
    fn id(&self) -> &'static str;

    /// CLI subprocess を起動して、永続セッションハンドルを返す。
    ///
    /// 返ってきたハンドルに対して `send_user_message` / `stop` を呼ぶことで
    /// 会話を継続できる。stdout から流れてくる stream-json は内部で
    /// `NormalizedEvent` に正規化されて event_sender に流される。
    async fn spawn_session(
        self: Arc<Self>,
        opts: SpawnOpts,
        event_sender: tokio::sync::mpsc::UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError>;
}

/// セッションハンドル：spawn 済 subprocess を制御する。
#[async_trait::async_trait]
pub trait SessionHandle: Send + Sync {
    /// 開始済みの指定した依頼だけに追送する。非対応なら新規の依頼として送らない。
    fn steer(&mut self, _turn: &str, _text: &str) -> Result<tokio::sync::oneshot::Receiver<bool>, ProviderError> {
        Err(ProviderError::Session("STEER_UNAVAILABLE".into()))
    }

    /// 実行中の道具を照合してから本人の追送を渡す。戻り値は優先指定の有無。
    async fn follow_up(&mut self, _text: &str, _tools: &[String], _wait: bool) -> Result<bool, ProviderError> {
        Err(ProviderError::Session("STEER_UNAVAILABLE".into()))
    }

    /// 本人が現在の会話で選んだときだけ使う。未対応のAIに文字列として送らない。
    async fn compact_context(&mut self) -> Result<(), ProviderError> {
        Err(ProviderError::Session("COMPACT_UNAVAILABLE".into()))
    }

    /// ユーザーメッセージを送信。CLI の stdin に stream-json で書き込む。
    async fn send_user_message(&mut self, text: &str) -> Result<(), ProviderError>;

    /// 添付画像つきでユーザーメッセージを送信。
    ///
    /// 従来のパス指定だけは本文でも届く。確認した画像の送信は Claude と Codex が受け持つ。
    async fn send_user_message_with_images(
        &mut self,
        text: &str,
        images: &[InputImage],
    ) -> Result<(), ProviderError> {
        if images.iter().any(|image| image.snapshot.is_some()) {
            return Err(ProviderError::Session("この AI には画像を添付できません".into()));
        }
        self.send_user_message(text).await
    }

    /// 許可応答（permission prompt が来た時）を送信。
    async fn send_permission_response(
        &mut self,
        request_id: &str,
        decision: &str,
    ) -> Result<(), ProviderError>;

    /// MCP の道具が返した画面からの1行を送る（追補636）。Claude を SDK で動かしているときだけ受け取る。
    async fn send_app_line(&mut self, _line: &str) -> Result<(), ProviderError> {
        Err(ProviderError::Session(crate::mcp_apps::OFF.into()))
    }

    /// 入力の終了を待つ。応答が無く強制停止を求められたときはここだけ中断できる。
    async fn close_input(&mut self) {}

    /// セッション終了（subprocess kill）。
    async fn stop(&mut self) -> Result<(), ProviderError>;
}

/// 止めたことを確かめる時間。過ぎたら、終わっていない物として扱う。
const STOP_WAIT: Duration = Duration::from_secs(10);

/// 止めるときに、AI が自分で片付けるのを待つ時間。
const END_WAIT: Duration = Duration::from_secs(2);

/// 起動した AI。アプリの終了と更新で、まだ終わっていない物をまとめて止める。
struct Live {
    group: Weak<Group>,
    completed: Arc<AtomicBool>,
    wsl: Option<crate::wsl::Turn>,
}

/// 中身が無ければ、アプリが終わるところ。
struct Ais(std::sync::Mutex<Option<Vec<Live>>>);

static AIS: Ais = Ais::new();

impl Ais {
    const fn new() -> Self {
        Self(std::sync::Mutex::new(Some(Vec::new())))
    }

    /// 起動と登録の間に終了が入り込まないよう、登録が済むまで一覧を離さない。
    fn start(
        &self,
        cmd: &mut Command,
        group: fn(&mut Command) -> std::io::Result<(Child, Group)>,
        wsl: Option<crate::wsl::Turn>,
    ) -> std::io::Result<Running> {
        let mut list = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let Some(list) = list.as_mut() else {
            return Err(std::io::Error::other("UNICREW を終了しています"));
        };
        let (child, group) = group(cmd.kill_on_drop(true))?;
        let running = Running { child, group: Arc::new(group), completed: Arc::default() };
        list.retain(|ai| ai.group.strong_count() > 0);
        list.push(Live { group: Arc::downgrade(&running.group), completed: Arc::clone(&running.completed), wsl });
        Ok(running)
    }

    /// まだ終わっていない AI を止め、この後は起動しない。返事を終えた依頼が残した物（開発用サーバーなど）は止めない。
    fn end(&self) {
        let list = self.0.lock().unwrap_or_else(|e| e.into_inner()).take().unwrap_or_default();
        let mut ending = Vec::new();
        for ai in list.iter().filter(|ai| !ai.completed.load(Ordering::Acquire)) {
            let Some(group) = ai.group.upgrade() else { continue };
            #[cfg(windows)]
            let _ = group.stop_ai();
            // AI が別のまとまりで動かした道具には、こちらからの指示が届かない。AI に片付ける間を与える。
            #[cfg(unix)]
            let _ = group.ask_to_end();
            if let Some(turn) = &ai.wsl {
                turn.leave();
            }
            ending.push(group);
        }
        // Windows で窓を残したときは、止める間に生まれた物を left が止める。
        let until = Instant::now() + END_WAIT;
        while Instant::now() < until {
            ending.retain(|group| group.left().is_ok_and(|left| left != 0));
            if ending.is_empty() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        #[cfg(unix)]
        for group in &ending {
            let _ = group.stop();
        }
    }
}

/// 会話のために起動した AI と、その AI が起動した物のまとまり。
/// Windows で npm から入れた AI は、直接の子が cmd.exe で、本体は孫になる。直接の子だけを止めると、
/// 本体が残ってファイルを書き続ける。
pub(crate) struct Running {
    child: Child,
    group: Arc<Group>,
    /// 返事を受け取り終えた。1回の依頼ごとに起動する AI だけが使う。
    completed: Arc<AtomicBool>,
}

impl Running {
    /// 会話の間ずっと動く AI。Claude のつなぎ役と同じ扱いで、止めたときもアプリが落ちたときも、
    /// AI が起動した物（開発用サーバーを含む）ごと終わる。画面に窓が見えている物だけは残す（Windows）。
    pub(crate) fn launch(cmd: &mut Command) -> std::io::Result<Self> {
        AIS.start(cmd, Group::task, None)
    }

    /// 1回の依頼ごとに起動する AI。Codex と同じ扱いで、返事を終えた後に残る物（開発用サーバーなど）は止めない。
    /// 返事の途中なら、会話の停止・アプリの終了・更新で止める。
    fn request(cmd: &mut Command) -> std::io::Result<Self> {
        AIS.start(cmd, Group::launch, None)
    }

    /// 対象は自分で起動した物だけ。全部が終わったのを確かめてから返す。
    pub(crate) async fn stop(&mut self) -> Result<(), ProviderError> {
        if self.completed.load(Ordering::Acquire) {
            return stop_child(&mut self.child).await;
        }
        // アプリの終了（Ais::end）と同じ。AI が別のまとまりで動かした道具は、AI にしか片付けられない。
        #[cfg(unix)]
        if self.group.ask_to_end().is_ok() && matches!(tokio::time::timeout(END_WAIT, self.ended()).await, Ok(Ok(()))) {
            return Ok(());
        }
        let asked = self.group.stop_ai();
        match tokio::time::timeout(STOP_WAIT, self.ended()).await {
            Ok(ended) => Ok(ended?),
            Err(_) => {
                asked?;
                Err(ProviderError::Session("AI の処理が終わったことを確かめられませんでした".into()))
            }
        }
    }

    async fn ended(&mut self) -> std::io::Result<()> {
        self.child.wait().await?;
        while self.group.left()? != 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        Ok(())
    }
}

/// アプリが終わるとき。AI は終え、AI が開いた利用者の窓は残す（Windows）。
pub(crate) fn end_all() {
    AIS.end();
}

/// Windows の更新は、終了の処理（RunEvent::Exit）を通らずにアプリを終わらせる。その直前に必ず呼ぶ
/// `cleanup_before_exit` が、アプリに預けた物を全部手放すので、手放されたときに止める。
/// 更新を入れられずに動き続けるときは手放されないので、動いている AI にも守りにも触らない。
// 呼ぶ所（lib.rs の setup）が消えても、困るのは更新のときだけで気づけない。消えたらビルドも試験も止める。
#[deny(dead_code)]
pub(crate) fn end_with_app(app: &tauri::AppHandle) {
    use tauri::Manager;
    app.resources_table().add(EndWithApp(&AIS));
}

struct EndWithApp(&'static Ais);

impl tauri::Resource for EndWithApp {}

impl Drop for EndWithApp {
    fn drop(&mut self) {
        self.0.end();
    }
}

/// 止め終わるまで持っておき、確かめられなければ次の停止でもう一度止める。
async fn stop_running(running: &Mutex<Option<Running>>) -> Result<(), ProviderError> {
    let mut guard = running.lock().await;
    if let Some(current) = guard.as_mut() {
        current.stop().await?;
        *guard = None;
    }
    Ok(())
}

/// 起動した子だけを終了し、終了を確かめるまで持ち主に戻さない。
async fn stop_child(child: &mut Child) -> Result<(), ProviderError> {
    if child.try_wait()?.is_some() {
        return Ok(());
    }
    if let Err(error) = child.start_kill() {
        // 確認から終了要求までの間に自然終了した場合もある。
        if child.try_wait()?.is_none() {
            return Err(error.into());
        }
    }
    child.wait().await?;
    Ok(())
}

/// provider id から具象 provider を生成。
pub fn build_provider(id: &str) -> Option<Arc<dyn CliProvider>> {
    match id {
        "claude" => Some(Arc::new(claude::ClaudeProvider::new())),
        "codex" => Some(Arc::new(codex::CodexProvider::new())),
        "gemini" => Some(Arc::new(gemini::GeminiProvider::new())),
        "goose" => Some(Arc::new(goose::GooseProvider::new())),
        "grok" => Some(Arc::new(grok::GrokProvider::new())),
        "pi" => Some(Arc::new(pi::PiProvider::new())),
        "muse" => Some(Arc::new(muse::MuseProvider)),
        "fx" => Some(Arc::new(fx::FxProvider)),
        "opencode" => Some(Arc::new(opencode::OpenCodeProvider::new())),
        "codex-acp" => Some(Arc::new(codex_acp::CodexAcpProvider::new())),
        "cursor" => Some(Arc::new(cursor::CursorProvider::new())),
        "kiro" => Some(Arc::new(kiro::KiroProvider::new())),
        "qwen" => Some(Arc::new(qwen::QwenProvider::new())),
        "kimi" => Some(Arc::new(kimi::KimiProvider::new())),
        "antigravity" => Some(Arc::new(antigravity::AntigravityProvider)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// cmd.exe → 子 → 孫の形の実物。npm の .cmd から起動した AI と同じ並びになる。入力を閉じるまで待ち続ける。
    #[cfg(windows)]
    mod tree {
        use super::super::*;
        use std::{os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle}, process::Stdio};
        use windows_sys::Win32::{
            Foundation::{INVALID_HANDLE_VALUE, WAIT_TIMEOUT},
            System::{
                Diagnostics::ToolHelp::{
                    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
                },
                Threading::{OpenProcess, TerminateProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE},
            },
        };

        pub fn command() -> Command {
            let mut cmd = Command::new("cmd.exe");
            cmd.args(["/d", "/q", "/c", "cmd.exe", "/d", "/q", "/c", "cmd.exe", "/d", "/q", "/k"])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            cmd
        }

        /// 起動した番号から親子をたどり、子と孫をつかむ。番号が使い回されても、別の物を見ない。
        pub async fn below(top: u32) -> Vec<OwnedHandle> {
            let mut line = vec![top];
            for _ in 0..200 {
                while let Some(next) = child_of(*line.last().unwrap()) {
                    line.push(next);
                }
                if line.len() == 3 {
                    return line[1..].iter().map(|&pid| hold(pid)).collect();
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            panic!("試験用の子と孫が起動しない");
        }

        pub fn child_of(parent: u32) -> Option<u32> {
            find(|info| {
                info.th32ParentProcessID == parent
                    && String::from_utf16_lossy(&info.szExeFile).to_lowercase().starts_with("cmd.exe")
            }).map(|info| info.th32ProcessID)
        }

        pub fn parent_of(child: u32) -> Option<u32> {
            find(|info| info.th32ProcessID == child).map(|info| info.th32ParentProcessID)
        }

        pub fn hold(pid: u32) -> OwnedHandle {
            let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_TERMINATE, 0, pid) };
            assert!(!handle.is_null());
            unsafe { OwnedHandle::from_raw_handle(handle) }
        }

        pub fn end(processes: &[OwnedHandle]) {
            for process in processes {
                unsafe { TerminateProcess(process.as_raw_handle(), 1) };
            }
        }

        fn find(wanted: impl Fn(&PROCESSENTRY32W) -> bool) -> Option<PROCESSENTRY32W> {
            let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
            assert_ne!(snapshot, INVALID_HANDLE_VALUE);
            let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot) };
            let mut info = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            let mut more = unsafe { Process32FirstW(snapshot.as_raw_handle(), &mut info) };
            while more != 0 {
                if wanted(&info) {
                    return Some(info);
                }
                more = unsafe { Process32NextW(snapshot.as_raw_handle(), &mut info) };
            }
            None
        }

        pub fn alive(processes: &[OwnedHandle]) -> Vec<bool> {
            processes.iter().map(|p| unsafe { WaitForSingleObject(p.as_raw_handle(), 0) } == WAIT_TIMEOUT).collect()
        }

        pub async fn gone(processes: &[OwnedHandle]) {
            for _ in 0..250 {
                if alive(processes) == [false, false] { return; }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            panic!("残っている：{:?}", alive(processes));
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn stopping_ends_the_real_ai_behind_the_launcher() {
        // 終わる前に成功を返す間違いは、毎回は出ない。
        for start in [Running::launch, Running::request].repeat(5) {
            let mut ai = start(&mut tree::command()).unwrap();
            let mut other = start(&mut tree::command()).unwrap();
            let _inputs = (ai.child.stdin.take(), other.child.stdin.take());
            let inside = tree::below(ai.child.id().unwrap()).await;
            let outside = tree::below(other.child.id().unwrap()).await;
            assert_eq!(tree::alive(&inside), [true, true]);
            ai.stop().await.unwrap();
            // 成功を返した時点で、もう残っていない。ほかの会話の AI には触らない。
            assert_eq!(tree::alive(&inside), [false, false]);
            assert_eq!(tree::alive(&outside), [true, true]);
            ai.stop().await.unwrap();
            other.stop().await.unwrap();
        }
    }

    /// 目に見える窓を1つ出して待つ。AI が開いた Excel などの代わり。
    #[cfg(windows)]
    #[test]
    #[ignore = "ほかの試験が、窓のあるアプリの代わりに起動する"]
    fn an_app_with_a_window() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{CreateWindowExW, WS_EX_TOOLWINDOW, WS_POPUP, WS_VISIBLE};
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let window = unsafe {
            CreateWindowExW(WS_EX_TOOLWINDOW, class.as_ptr(), std::ptr::null(), WS_POPUP | WS_VISIBLE, 0, 0, 1, 1,
                std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null())
        };
        assert!(!window.is_null());
        // 窓の無い子も持つ（ブラウザーと同じ形）。起動の途中で AI の側を止められると、残す・残さないと関係なく自分で終わるので、動き出してから知らせる。
        let mut helper = std::process::Command::new("cmd.exe").args(["/d", "/q", "/k", "echo ready"])
            .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).spawn().unwrap();
        let mut said = String::new();
        std::io::BufRead::read_line(&mut std::io::BufReader::new(helper.stdout.as_mut().unwrap()), &mut said).unwrap();
        assert_eq!(said.trim(), "ready");
        println!("\nhelper {}", helper.id());
        std::thread::sleep(Duration::from_secs(60));
        let _ = helper.kill();
    }

    /// AI（cmd.exe）と、AI が開いた窓のあるアプリ・その子。止めた後に残ってよいのは、後の2つだけ。
    #[cfg(windows)]
    #[tokio::test]
    async fn windows_the_ai_opened_stay_when_the_ai_is_stopped_or_the_app_closes() {
        use tokio::io::{AsyncBufReadExt, BufReader};
        for (how, start) in [("stop", Group::task as fn(&mut Command) -> _), ("close", Group::task), ("close", Group::launch)] {
            let ais = Ais::new();
            let app = std::env::current_exe().unwrap();
            let mut cmd = Command::new("cmd.exe");
            cmd.args(["/d", "/q", "/c", "cmd.exe", "/d", "/q", "/c"]).arg(&app)
                .args(["--ignored", "--exact", "--nocapture", "providers::tests::an_app_with_a_window"])
                .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
            let mut ai = ais.start(&mut cmd, start, None).unwrap();
            let mut lines = BufReader::new(ai.child.stdout.take().unwrap()).lines();
            let mut helper = None;
            while helper.is_none() {
                let line = tokio::time::timeout(Duration::from_secs(20), lines.next_line()).await.unwrap().unwrap().unwrap();
                helper = line.strip_prefix("helper ").map(|id| id.trim().parse::<u32>().unwrap());
            }
            let launcher = tree::hold(tree::child_of(ai.child.id().unwrap()).unwrap());
            let window = tree::hold(tree::parent_of(helper.unwrap()).unwrap());
            let theirs = [window, tree::hold(helper.unwrap())];
            match how {
                "stop" => ai.stop().await.unwrap(),
                _ => ais.end(),
            }
            let ended = tree::alive(std::slice::from_ref(&launcher)) == [false];
            drop(ai);
            tokio::time::sleep(Duration::from_millis(500)).await;
            let left = tree::alive(&theirs);
            tree::end(&theirs);
            assert_eq!(left, [true, true], "{how}");
            assert!(ended, "AI の側は終わる：{how}");
        }
    }

    /// 終了でも更新でも、返事の途中の AI だけが終わる。返事を終えた依頼が残した物は残り、この後は新しく起動しない。
    #[cfg(windows)]
    #[tokio::test]
    async fn closing_or_updating_ends_unfinished_ais_and_starts_no_more() {
        for how in ["close", "update"] {
            let ais: &'static Ais = Box::leak(Box::new(Ais::new()));
            let mut ended = Vec::new();
            let mut kept = Vec::new();
            for (start, completed) in [(Group::task as fn(&mut Command) -> _, false), (Group::launch, false), (Group::launch, true)] {
                let mut ai = ais.start(&mut tree::command(), start, None).unwrap();
                let input = ai.child.stdin.take();
                let inside = tree::below(ai.child.id().unwrap()).await;
                ai.completed.store(completed, Ordering::Release);
                if completed { kept.push((ai, input, inside)) } else { ended.push((ai, input, inside)) }
            }
            match how {
                "close" => ais.end(),
                _ => drop(EndWithApp(ais)),
            }
            for (_, _, inside) in &ended {
                assert_eq!(tree::alive(inside), [false, false], "{how}");
            }
            assert!(ais.start(&mut tree::command(), Group::launch, None).is_err());
            let (ai, input, left) = kept.pop().unwrap();
            assert_eq!(tree::alive(&left), [true, true], "{how}");
            drop((ai.group, input));
            tree::gone(&left).await;
        }
    }

    /// 道具は AI と別のまとまりで動く。終わらせられるのは、終わる前に片付ける AI だけ。
    #[cfg(unix)]
    #[tokio::test]
    async fn closing_the_app_lets_unfinished_ais_clean_up_and_ends_the_rest() {
        for stubborn in [false, true] {
            let ais = Ais::new();
            let (mut tool, _) = Group::launch(Command::new("sleep").arg("600").kill_on_drop(true)).unwrap();
            let clean_up = format!("trap 'kill -9 {}; exit' TERM; echo; sleep 600 & wait", tool.id().unwrap());
            let begin = async |script: &str, completed: bool| {
                let mut cmd = Command::new("/bin/sh");
                cmd.args(["-c", script]).stdout(std::process::Stdio::piped());
                let mut ai = ais.start(&mut cmd, Group::launch, None).unwrap();
                ai.completed.store(completed, Ordering::Release);
                // 合図が出たら、終わる指示の受け方が決まっている。
                tokio::io::AsyncReadExt::read_u8(ai.child.stdout.as_mut().unwrap()).await.unwrap();
                ai
            };
            let working = begin(&clean_up, false).await;
            let ignoring = if stubborn { Some(begin("trap '' TERM; echo; sleep 600; sleep 600", false).await) } else { None };
            let mut finished = begin("echo; sleep 600 & wait", true).await;
            let began = Instant::now();
            ais.end();
            // 片付けが済んだら待ち続けない。従わない物は、待った後に終える。
            assert_eq!(began.elapsed() >= Duration::from_secs(2), stubborn);
            tokio::time::timeout(Duration::from_secs(1), tool.wait()).await.expect("道具が残っている").unwrap();
            tokio::time::timeout(Duration::from_secs(1), async {
                for ai in [Some(&working), ignoring.as_ref()].into_iter().flatten() {
                    while ai.group.left().unwrap() != 0 {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                }
            }).await.expect("AI が残っている");
            assert!(finished.child.try_wait().unwrap().is_none());
            assert!(ais.start(&mut Command::new("/bin/sh"), Group::launch, None).is_err());
            finished.group.stop().unwrap();
            finished.child.wait().await.unwrap();
        }
    }

    /// ハンドルを全部閉じる＝アプリが落ちたときと同じ。
    #[cfg(windows)]
    #[tokio::test]
    async fn an_ai_never_outlives_the_app() {
        let mut ai = Running::launch(&mut tree::command()).unwrap();
        let _input = ai.child.stdin.take();
        let inside = tree::below(ai.child.id().unwrap()).await;
        drop(ai);
        tree::gone(&inside).await;
    }

    /// 返事を終えた依頼が残した物は、後から会話を止めても止めない（Codex と同じ）。
    #[cfg(windows)]
    #[tokio::test]
    async fn what_a_finished_request_left_running_stays() {
        let mut ai = Running::request(&mut tree::command()).unwrap();
        let input = ai.child.stdin.take();
        let left = tree::below(ai.child.id().unwrap()).await;
        ai.completed.store(true, Ordering::Release);
        ai.stop().await.unwrap();
        drop(ai);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(tree::alive(&left), [true, true]);
        drop(input);
        tree::gone(&left).await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stopping_ends_everything_the_ai_started() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "/bin/sh -c 'sleep 600 & wait' & wait"]);
        let mut ai = Running::launch(&mut cmd).unwrap();
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_ne!(ai.group.active().unwrap(), 0);
        ai.stop().await.unwrap();
        assert_eq!(ai.group.active().unwrap(), 0);
    }

    /// AI が別のまとまりで動かした道具。AI は、終わるよう言われたら少しかけて片付ける。
    #[cfg(unix)]
    pub(super) fn ai_with_a_tool(stubborn: bool) -> (Child, Command) {
        let (tool, _) = Group::launch(Command::new("sleep").arg("600").kill_on_drop(true)).unwrap();
        let script = if stubborn {
            "trap '' TERM; echo; sleep 600; sleep 600".to_owned()
        } else {
            format!("trap 'sleep 0.3; kill -9 {}; exit' TERM; echo; while :; do sleep 0.1; done", tool.id().unwrap())
        };
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", &script]).stdout(std::process::Stdio::piped());
        (tool, cmd)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stopping_a_conversation_lets_the_ai_clean_up_first() {
        for start in [Running::launch, Running::request] {
            for stubborn in [false, true] {
                let (mut tool, mut cmd) = ai_with_a_tool(stubborn);
                let mut ai = start(&mut cmd).unwrap();
                // 合図が出たら、終わる指示の受け方が決まっている。
                tokio::io::AsyncReadExt::read_u8(ai.child.stdout.as_mut().unwrap()).await.unwrap();
                let began = Instant::now();
                ai.stop().await.unwrap();
                // 片付けが済んだら待ち続けない。従わない AI も、3秒までに終える。
                assert_eq!(began.elapsed() >= END_WAIT, stubborn);
                assert!(began.elapsed() < Duration::from_secs(3));
                assert_eq!(ai.group.active().unwrap(), 0);
                if !stubborn {
                    tokio::time::timeout(Duration::from_secs(1), tool.wait()).await.expect("道具が残っている").unwrap();
                }
                ai.stop().await.unwrap();
            }
        }
    }

    /// 起動は AI ごとに別のファイルにある。1つでも直接起動に戻ると、その AI だけ本体が残る。
    #[test]
    fn every_ai_is_started_as_a_group_and_acp_errors_never_fill_up() {
        for (name, code) in [
            ("claude", include_str!("claude.rs")),
            ("claude_sdk", include_str!("claude_sdk.rs")),
            ("cursor", include_str!("cursor.rs")),
            ("gemini", include_str!("gemini.rs")),
        ] {
            assert!(!code.contains(".spawn()"), "{name}");
            assert!(code.contains("Running::launch(") || code.contains("Running::request("), "{name}");
        }
        for (name, code) in [
            ("antigravity", include_str!("antigravity.rs")),
            ("codex-acp", include_str!("codex_acp.rs")),
            ("goose", include_str!("goose.rs")),
            ("grok", include_str!("grok.rs")),
            ("kimi", include_str!("kimi.rs")),
            ("kiro", include_str!("kiro.rs")),
            ("opencode", include_str!("opencode.rs")),
            ("qwen", include_str!("qwen.rs")),
        ] {
            assert!(!code.contains(".spawn()") && code.contains("Running::launch("), "{name}");
            // 読む所が無い出力をつなぐと、たまったところで AI が止まる。
            assert!(code.contains(".stderr(Stdio::null())"), "{name}");
        }
    }
}
