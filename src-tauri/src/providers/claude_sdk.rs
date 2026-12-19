//! 会話の Claude を Agent SDK で動かす（計画 4.7）。中身は resources/claude-sdk/bridge.mjs のつなぎ役で、
//! Rust とは CLI と同じ stream-json の行で話す。引数は claude.rs が CLI 用に組んだものをそのまま渡し、
//! つなぎ役が SDK の設定に直す（sidecar/claude-sdk/args.ts）。動かせないときは CLI で起動する。
//! ログイン情報は読まない。Claude は本人が入れた claude を指定して起動する。
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Mutex, OnceLock},
    time::Duration,
};
use super::Running;
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    process::{ChildStdin, ChildStdout, Command},
};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Connection {
    #[default]
    Sdk,
    Cli,
}

static RESOURCES: OnceLock<PathBuf> = OnceLock::new();
static LAST: Mutex<Option<(Connection, Option<&'static str>)>> = Mutex::new(None);
/// Agent SDK の動作条件（package.json の engines）。
const NODE_MIN: (u64, u64, u64) = (18, 14, 0);
/// つなぎ役が Claude を呼ぶ用意を終えたときに、最初に出す1行（sidecar/claude-sdk/bridge.ts と同じ文字）。
const READY: &str = r#"{"type":"unicrew_ready"}"#;
/// 最初の1行を待つ時間。遅いディスクの初回の読み込みを見込む。
const READY_WAIT: Duration = Duration::from_secs(20);

/// Windows の `\\?\` 付きのパスを、ふつうの書き方に直す。Tauri の resource_dir と canonicalize はこの形で返すが、
/// Node 24.13・24.14 はこの形のスクリプトを開けずに終わる（EISDIR）。ドライブ名の無い物（Volume{…}）は触らない。
pub(crate) fn plain_path(path: &Path) -> PathBuf {
    let Some(rest) = path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) else {
        return path.to_path_buf();
    };
    match rest.strip_prefix(r"UNC\") {
        Some(share) => format!(r"\\{share}").into(),
        None if rest.get(1..2) == Some(":") => rest.into(),
        None => path.to_path_buf(),
    }
}

pub(crate) fn set_resource_dir(dir: PathBuf) {
    let _ = RESOURCES.set(plain_path(&dir));
}

fn bridge_dir() -> Option<PathBuf> {
    Some(RESOURCES.get()?.join("resources").join("claude-sdk"))
}

fn bridge() -> Option<PathBuf> {
    let path = bridge_dir()?.join("bridge.mjs");
    path.is_file().then_some(path)
}

/// つなぎ役に入れた SDK が前提にする claude の版（ビルド時に bridge.json へ書く）。
/// 古い claude だと追加の指示が黙って落ちることがあるので、その版より前なら CLI で動かす。
fn claude_min() -> Option<(u32, u32, u32)> {
    let text = std::fs::read_to_string(bridge_dir()?.join("bridge.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let (a, b, c) = crate::parse_semver(value["claude_min"].as_str()?);
    Some((u32::try_from(a).ok()?, u32::try_from(b).ok()?, u32::try_from(c).ok()?))
}

/// 版が読めないとき・前提の版が分からないときは SDK を使わない。
fn claude_new_enough(version: Option<(u32, u32, u32)>, min: Option<(u32, u32, u32)>) -> bool {
    matches!((version, min), (Some(v), Some(m)) if v >= m)
}

/// npm の起動用ファイル（.cmd など）は Node から直接起動できないので、同じ場所の本体を探す。
fn claude_entry(found: PathBuf) -> Option<PathBuf> {
    let ext = found
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    match ext.as_deref() {
        Some("cmd" | "bat" | "ps1") => {
            let package = found.parent()?.join("node_modules/@anthropic-ai/claude-code");
            ["cli.js", "bin/claude.exe", "bin/claude"]
                .into_iter()
                .map(|name| package.join(name))
                .find(|path| path.is_file())
        }
        _ => Some(found),
    }
}

async fn node_ok(node: &Path) -> bool {
    let Some(text) = node.to_str() else {
        return false;
    };
    let Ok(out) = crate::build_silent_command(text)
        .arg("--version")
        .output()
        .await
    else {
        return false;
    };
    let version = crate::parse_semver(String::from_utf8_lossy(&out.stdout).trim().trim_start_matches('v'));
    out.status.success() && version >= NODE_MIN
}

pub(crate) struct Launched {
    pub(crate) running: Running,
    pub(crate) stdin: ChildStdin,
    pub(crate) stdout: BufReader<ChildStdout>,
}

/// 起動の中身を渡し、用意ができたという1行を待つ。利用者の依頼はまだ渡していないので、
/// だめなら CLI で始め直しても、依頼が2回届くことはない。
async fn greeted(
    stdin: &mut (impl AsyncWrite + Unpin),
    stdout: &mut (impl AsyncBufRead + Unpin),
    start: &str,
    wait: Duration,
) -> bool {
    let talk = async {
        stdin.write_all(format!("{start}\n").as_bytes()).await?;
        stdin.flush().await?;
        let mut line = String::new();
        stdout.read_line(&mut line).await?;
        std::io::Result::Ok(line)
    };
    matches!(tokio::time::timeout(wait, talk).await, Ok(Ok(line)) if line.trim_end() == READY)
}

/// 起動できなかった理由は画面の短い説明に使う（node・bridge・claude・claude_old・args・spawn・ended）。
pub(crate) async fn launch(
    cli: &Command,
    claude_version: Option<(u32, u32, u32)>,
    apps: bool,
) -> Result<Launched, &'static str> {
    let bridge = bridge().ok_or("bridge")?;
    if !claude_new_enough(claude_version, claude_min()) {
        return Err("claude_old");
    }
    let node = crate::resolve_on_path("node").ok_or("node")?;
    if !node_ok(&node).await {
        return Err("node");
    }
    let claude = crate::cli_profile::program("claude").or_else(||crate::resolve_on_path("claude"))
        .and_then(claude_entry)
        .ok_or("claude")?;
    let std = cli.as_std();
    let argv = std
        .get_args()
        .map(|a| a.to_str().map(str::to_owned))
        .collect::<Option<Vec<_>>>()
        .ok_or("args")?;
    let start = serde_json::json!({
        "type": "unicrew_start",
        "claude": claude.to_str().ok_or("claude")?,
        "argv": argv,
        "apps": apps,
    })
    .to_string();
    let mut cmd = crate::build_silent_command(node.to_str().ok_or("node")?);
    for (key, value) in std.get_envs() {
        match value {
            Some(v) => cmd.env(key, v),
            None => cmd.env_remove(key),
        };
    }
    if let Some(dir) = std.get_current_dir() {
        cmd.current_dir(dir);
    }
    cmd.arg(bridge)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // つなぎ役が起動した claude も同じまとまり（Windows はジョブ、Mac・Linux はプロセスグループ）に入り、
    // 止めるときにまとめて終わる。
    let mut running = Running::launch(&mut cmd).map_err(|_| "spawn")?;
    let mut stdin = running.child.stdin.take().ok_or("spawn")?;
    let mut stdout = BufReader::new(running.child.stdout.take().ok_or("spawn")?);
    if !greeted(&mut stdin, &mut stdout, &start, READY_WAIT).await {
        let _ = running.stop().await;
        return Err("ended");
    }
    Ok(Launched { running, stdin, stdout })
}

pub(crate) fn note(used: Connection, reason: Option<&'static str>) {
    if let Ok(mut last) = LAST.lock() {
        *last = Some((used, reason));
    }
}

#[derive(Serialize)]
pub(crate) struct Status {
    bridge: bool,
    node: bool,
    claude: bool,
    last: Option<Connection>,
    reason: Option<&'static str>,
}

#[tauri::command]
pub(crate) async fn claude_connection_status() -> Status {
    let node = match crate::resolve_on_path("node") {
        Some(path) => node_ok(&path).await,
        None => false,
    };
    let last = LAST.lock().ok().and_then(|l| *l);
    Status {
        bridge: bridge().is_some(),
        node,
        claude: crate::resolve_on_path("claude").and_then(claude_entry).is_some(),
        last: last.map(|(c, _)| c),
        reason: last.and_then(|(_, r)| r),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn npm_shims_resolve_to_the_package_entry_and_native_paths_stay() {
        let dir = tempfile::tempdir().unwrap();
        let shim = dir.path().join("claude.cmd");
        std::fs::write(&shim, "").unwrap();
        assert_eq!(claude_entry(shim.clone()), None);
        let js = dir.path().join("node_modules/@anthropic-ai/claude-code/cli.js");
        std::fs::create_dir_all(js.parent().unwrap()).unwrap();
        std::fs::write(&js, "").unwrap();
        assert_eq!(claude_entry(shim), Some(js.clone()));
        let native = dir.path().join("claude.exe");
        assert_eq!(claude_entry(native.clone()), Some(native));
        // cli.js が無く、本体が bin/ にある入れ方でも見つける。
        std::fs::remove_file(&js).unwrap();
        let bin = dir.path().join("node_modules/@anthropic-ai/claude-code/bin/claude.exe");
        std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
        std::fs::write(&bin, "").unwrap();
        assert_eq!(claude_entry(dir.path().join("claude.cmd")), Some(bin));
    }

    #[test]
    fn old_or_unknown_claude_falls_back_to_cli() {
        let min = Some((2, 1, 346));
        assert!(claude_new_enough(Some((2, 1, 346)), min));
        assert!(claude_new_enough(Some((2, 2, 0)), min));
        assert!(!claude_new_enough(Some((2, 1, 345)), min));
        assert!(!claude_new_enough(None, min));
        assert!(!claude_new_enough(Some((9, 9, 9)), None));
    }

    /// 実機の Node・claude・Claude の枠を使う。手で回すときだけ：
    /// cargo test --lib claude_sdk -- --ignored --nocapture
    #[tokio::test]
    #[ignore = "本人の claude と Node・利用枠を使う"]
    async fn bridge_round_trip_with_installed_claude() {
        set_resource_dir(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).to_path_buf());
        let mut cli = Command::new("claude");
        cli.args(["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose",
            "--model", "claude-haiku-5-5", "--permission-mode", "plan", "--permission-prompt-tool", "stdio"]);
        cli.env_remove("ANTHROPIC_API_KEY");
        let mut launched = launch(&cli, Some((99, 0, 0)), false).await.expect("SDK で起動できること");
        let mut stdin = launched.stdin;
        stdin.write_all(b"{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"Reply with exactly: BRIDGE-OK\"}}\n").await.unwrap();
        let mut lines = launched.stdout.lines();
        let mut result = None;
        while let Ok(Ok(Some(l))) = tokio::time::timeout(std::time::Duration::from_secs(90), lines.next_line()).await {
            let v: serde_json::Value = serde_json::from_str(&l).unwrap();
            println!("{} {}", v["type"], v["subtype"]);
            if v["type"] == "result" { result = v["result"].as_str().map(str::to_owned); break; }
        }
        assert_eq!(result.as_deref(), Some("BRIDGE-OK"));
        drop(stdin);
        let status = tokio::time::timeout(std::time::Duration::from_secs(10), launched.running.child.wait()).await;
        assert!(status.is_ok(), "入力を閉じたらつなぎ役が終わること");
    }

    /// Node へ渡すスクリプトの場所に `\\?\` を残さない。canonicalize は Tauri の resource_dir と同じ形で返す。
    #[test]
    fn the_bridge_path_has_no_windows_prefix() {
        for (given, plain) in [
            (r"\\?\C:\Program Files\UNICREW", r"C:\Program Files\UNICREW"),
            (r"\\?\UNC\server\share\UNICREW", r"\\server\share\UNICREW"),
            (r"\\?\Volume{0}\UNICREW", r"\\?\Volume{0}\UNICREW"),
            (r"C:\UNICREW", r"C:\UNICREW"),
            (r"\\server\share", r"\\server\share"),
            ("/opt/unicrew", "/opt/unicrew"),
        ] {
            assert_eq!(plain_path(Path::new(given)), PathBuf::from(plain));
        }
        set_resource_dir(Path::new(env!("CARGO_MANIFEST_DIR")).canonicalize().unwrap());
        let dir = bridge_dir().unwrap();
        assert!(!dir.to_str().unwrap().starts_with(r"\\?\"), "{dir:?}");
        assert!(dir.join("README.md").is_file());
    }

    #[tokio::test]
    async fn only_a_ready_bridge_is_used_and_nothing_after_the_first_line_is_lost() {
        let wait = Duration::from_secs(5);
        let reply = format!("{READY}\nnext\n");
        let (mut sent, mut out) = (Vec::new(), BufReader::new(reply.as_bytes()));
        assert!(greeted(&mut sent, &mut out, "start", wait).await);
        assert_eq!(sent, b"start\n");
        assert_eq!(out.lines().next_line().await.unwrap().as_deref(), Some("next"));
        // 何も言わずに終わった・失敗を返した・別の物が答えたときは、SDK を使わない。
        for said in ["", "{\"type\":\"unicrew_bridge_error\",\"message\":\"x\"}\n", "hello\n"] {
            assert!(!greeted(&mut Vec::new(), &mut said.as_bytes(), "start", wait).await, "{said}");
        }
        // 黙ったままでも待ち続けない。
        let (_held, silent) = tokio::io::duplex(8);
        assert!(!greeted(&mut Vec::new(), &mut BufReader::new(silent), "start", Duration::from_millis(50)).await);
    }

    #[test]
    fn connection_defaults_to_sdk_and_reads_only_known_names() {
        assert_eq!(Connection::default(), Connection::Sdk);
        assert_eq!(serde_json::from_str::<Connection>("\"cli\"").unwrap(), Connection::Cli);
        assert!(serde_json::from_str::<Connection>("\"CLI\"").is_err());
    }
}
