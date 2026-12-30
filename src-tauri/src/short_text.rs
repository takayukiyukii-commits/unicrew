//! 会話の題やGitの名前の候補。依頼ごとに空の一時フォルダを使い、会話のセッションを作り直さない。

use crate::{build_silent_command, model_catalog, process_group::ProcessGroup};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::{watch, Mutex},
    time::timeout,
};

const INVALID: &str = "SHORT_INVALID";
const LOGIN: &str = "SHORT_LOGIN";
const MODEL: &str = "SHORT_MODEL";
const FAILED: &str = "SHORT_FAILED";
const CANCEL: &str = "SHORT_CANCEL";
const TIMEOUT: &str = "SHORT_TIMEOUT";
const LIMIT: u64 = 1024 * 1024;
const DURATION: Duration = Duration::from_secs(75);
static ACTIVE: Mutex<Option<(String, watch::Sender<()>)>> = Mutex::const_new(None);

#[derive(Debug, Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Provider {
    Claude,
    Codex,
}

impl Provider {
    fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    id: String,
    provider: Provider,
    model: String,
    effort: Option<String>,
    prompt: String,
}

impl Request {
    fn valid(&self) -> bool {
        (12..=64).contains(&self.id.len())
            && self
                .id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            && self.model.starts_with(match self.provider {
                Provider::Claude => "claude-",
                Provider::Codex => "gpt-",
            })
            && self.model.len() <= 80
            && self
                .model
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'-' | b'.'))
            && self
                .effort
                .as_ref()
                .is_none_or(|s| s.len() <= 16 && s.bytes().all(|c| c.is_ascii_lowercase()))
            && !self.prompt.trim().is_empty()
            && !self.prompt.contains('\0')
            && self.prompt.len() <= 48 * 1024
    }
}

// 公式CLIの状態確認だけを使う。画面にはアカウント情報、パス、CLIの生出力を返さない。
fn signed_in(provider: Provider, stdout: &[u8], stderr: &[u8]) -> bool {
    match provider {
        Provider::Claude => {
            let Ok(s) = serde_json::from_slice::<Value>(stdout) else {
                return false;
            };
            s["loggedIn"] == true
                && s["authMethod"] == "claude.ai"
                && (s["apiProvider"].is_null() || s["apiProvider"] == "firstParty")
                && s["apiKeySource"].is_null()
        }
        Provider::Codex => {
            let (Ok(out), Ok(err)) = (std::str::from_utf8(stdout), std::str::from_utf8(stderr))
            else {
                return false;
            };
            // 成功の文言と別方式の表示が同時に出た時は判定しない。
            matches!(
                (out.trim(), err.trim()),
                ("Logged in using ChatGPT" | "Logged in with ChatGPT", "")
                    | ("", "Logged in using ChatGPT" | "Logged in with ChatGPT")
            )
        }
    }
}

/// Codex のログインの種類。Plan＝ChatGPT の契約、Key＝API キー、Out＝まだログインしていない。
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum CodexLogin {
    Plan,
    Key,
    Out,
}

/// 分からないときは None（未ログインと言い切らない）。キーの一部が続けて出るので、始めの言葉だけを見る。
fn codex_login_kind(success: bool, stdout: &[u8], stderr: &[u8]) -> Option<CodexLogin> {
    if success && signed_in(Provider::Codex, stdout, stderr) {
        return Some(CodexLogin::Plan);
    }
    let text = [stdout, stderr].map(String::from_utf8_lossy).join("\n");
    let says = |words: &str| text.lines().any(|line| line.trim().starts_with(words));
    if says("Logged in using ChatGPT") || says("Logged in with ChatGPT") {
        return None;
    }
    match success {
        true => says("Logged in using an API key").then_some(CodexLogin::Key),
        false => says("Not logged in").then_some(CodexLogin::Out),
    }
}

fn command(provider: Provider, folder: &Path) -> Command {
    let mut cmd = build_silent_command(provider.name());
    cmd.current_dir(folder)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .env("NO_COLOR", "1")
        .env("DISABLE_AUTOUPDATER", "1")
        .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    for k in [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_BASE_URL",
        "CLAUDE_CODE_USE_BEDROCK",
        "CLAUDE_CODE_USE_VERTEX",
        "CLAUDE_CODE_USE_FOUNDRY",
        "OPENAI_API_KEY",
        "CODEX_API_KEY",
        "OPENAI_BASE_URL",
        "CODEX_THREAD_ID",
    ] {
        cmd.env_remove(k);
    }
    cmd
}

fn request_command(req: &Request, folder: &Path) -> Command {
    let mut cmd = command(req.provider, folder);
    cmd.stdin(Stdio::piped()).stderr(Stdio::null());
    // 作業場所・ファイル・追加のツールは渡さない。依頼文はコマンドラインに載せず標準入力へ。
    match req.provider {
        Provider::Claude => {
            cmd.args([
                "--print",
                "--safe-mode",
                "--no-chrome",
                "--no-session-persistence",
                "--disable-slash-commands",
                "--strict-mcp-config",
                "--tools",
                "",
                "--permission-mode",
                "dontAsk",
                "--output-format",
                "json",
            ]);
            model_catalog::set_claude_model(&mut cmd, &req.model, req.effort.as_deref());
        }
        Provider::Codex => {
            cmd.args([
                "exec",
                "--ephemeral",
                "--ignore-user-config",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "--color",
                "never",
                "--json",
                "-c",
                "forced_login_method=chatgpt",
                "-c",
                "features.shell_tool=false",
                "-c",
                "features.view_image=false",
                "-c",
                "features.multi_agent=false",
                "-c",
                "web_search=disabled",
                "--model",
                &req.model,
            ]);
            if let Some(effort) = &req.effort {
                cmd.arg("-c")
                    .arg(format!("model_reasoning_effort={effort}"));
            }
            cmd.arg("-");
        }
    }
    cmd
}

#[derive(Serialize, Debug)]
pub(crate) struct Answer {
    text: String,
    input: Option<u64>,
    output: Option<u64>,
    read: Option<u64>,
    write: Option<u64>,
    usd: Option<f64>,
}

fn answer(provider: Provider, raw: &[u8]) -> Result<Answer, &'static str> {
    let (text, usage, usd) = match provider {
        Provider::Claude => {
            let data: Value = serde_json::from_slice(raw).map_err(|_| FAILED)?;
            if data["is_error"] != false || data["type"] != "result" || data["subtype"] != "success"
            {
                return Err(FAILED);
            }
            (
                data["result"].as_str().ok_or(FAILED)?.to_owned(),
                data["usage"].clone(),
                data["total_cost_usd"].as_f64(),
            )
        }
        Provider::Codex => {
            let mut text = None;
            let mut usage = None;
            for line in std::str::from_utf8(raw)
                .map_err(|_| FAILED)?
                .lines()
                .filter(|l| !l.trim().is_empty())
            {
                let event: Value = serde_json::from_str(line).map_err(|_| FAILED)?;
                match event["type"].as_str() {
                    Some("turn.failed" | "error") => return Err(FAILED),
                    Some("item.completed")
                        if matches!(
                            event["item"]["type"].as_str(),
                            Some("agent_message" | "assistant_message")
                        ) =>
                    {
                        text = event["item"]["text"].as_str().map(str::to_owned);
                        usage = None;
                    }
                    Some("turn.completed") => usage = Some(event["usage"].clone()),
                    _ => {}
                }
            }
            (text.ok_or(FAILED)?, usage.ok_or(FAILED)?, None)
        }
    };
    let text = text.trim();
    if text.is_empty() || text.len() > 4096 || text.contains('\0') {
        return Err(FAILED);
    }
    let (read, write) = match provider {
        Provider::Claude => (
            usage["cache_read_input_tokens"].as_u64(),
            usage["cache_creation_input_tokens"].as_u64(),
        ),
        Provider::Codex => (usage["cached_input_tokens"].as_u64(), Some(0)),
    };
    let input = usage["input_tokens"].as_u64().and_then(|n| match provider {
        Provider::Claude => n
            .checked_add(read.unwrap_or(0))?
            .checked_add(write.unwrap_or(0)),
        Provider::Codex => Some(n),
    });
    Ok(Answer {
        text: text.into(),
        input,
        output: usage["output_tokens"].as_u64(),
        read,
        write,
        usd,
    })
}

async fn read_output(stream: impl AsyncRead + Unpin, limit: u64) -> Result<Vec<u8>, &'static str> {
    let mut buf = Vec::new();
    stream
        .take(limit + 1)
        .read_to_end(&mut buf)
        .await
        .map_err(|_| FAILED)?;
    if buf.len() as u64 > limit {
        return Err(FAILED);
    }
    Ok(buf)
}

async fn run_child(
    mut cmd: Command,
    prompt: &[u8],
    stop: &mut watch::Receiver<()>,
    duration: Duration,
) -> Result<Vec<u8>, &'static str> {
    if stop.has_changed().unwrap_or(true) {
        return Err(CANCEL);
    }
    let (mut child, group) = ProcessGroup::task(&mut cmd).map_err(|_| FAILED)?;
    let operation = async {
        let mut pipe = child.stdin.take().ok_or(FAILED)?;
        let stdout = child.stdout.take().ok_or(FAILED)?;
        let write = async {
            pipe.write_all(prompt).await.map_err(|_| FAILED)?;
            drop(pipe);
            Ok(())
        };
        let wait = async { child.wait().await.map_err(|_| FAILED) };
        let ((), data, status) = tokio::try_join!(write, read_output(stdout, LIMIT), wait)?;
        if !status.success() {
            return Err(FAILED);
        }
        Ok(data)
    };
    let result = tokio::select! {
        biased;
        _ = stop.changed() => Err(CANCEL),
        result = timeout(duration, operation) => result.unwrap_or(Err(TIMEOUT)),
    };
    if result.is_err() {
        group.stop().map_err(|_| "SHORT_STOP")?;
        timeout(Duration::from_secs(5), child.wait())
            .await
            .map_err(|_| "SHORT_STOP")?
            .map_err(|_| "SHORT_STOP")?;
    }
    result
}

async fn login_status(provider: Provider, folder: &Path) -> Result<std::process::Output, &'static str> {
    let mut status = command(provider, folder);
    status.args(match provider {
        Provider::Claude => &["--safe-mode", "auth", "status", "--json"][..],
        Provider::Codex => &["login", "status"][..],
    });
    crate::status_output(&mut status)
        .await
        .map_err(|_| LOGIN)?
        .map_err(|_| LOGIN)
}

async fn verify_login(provider: Provider, folder: &Path) -> Result<(), &'static str> {
    let login = login_status(provider, folder).await?;
    if !login.status.success() || !signed_in(provider, &login.stdout, &login.stderr) {
        return Err(LOGIN);
    }
    Ok(())
}

// 外から届いた依頼で料金が発生する経路に切り替わらないよう、公式CLIの契約であることだけを確かめる。
pub(crate) async fn subscription_ready(name: &str) -> Result<(), &'static str> {
    let provider = match name {
        "claude" => Provider::Claude,
        "codex" => Provider::Codex,
        _ => return Err(LOGIN),
    };
    let dir = tempfile::tempdir().map_err(|_| FAILED)?;
    verify_login(provider, dir.path()).await?;
    dir.close().map_err(|_| FAILED)
}

/// 使用量の画面で、契約の枠を聞けない理由を分けるため。料金の出る経路に進む前の確認は subscription_ready。
pub(crate) async fn codex_login(folder: &Path) -> Option<CodexLogin> {
    let login = login_status(Provider::Codex, folder).await.ok()?;
    codex_login_kind(login.status.success(), &login.stdout, &login.stderr)
}

async fn generate(req: &Request, stop: &mut watch::Receiver<()>) -> Result<Answer, &'static str> {
    let catalog = model_catalog::read(req.provider.name(), None, None)
        .await
        .map_err(|_| MODEL)?;
    if !catalog.short_model(req.provider.name(), &req.model, req.effort.as_deref()) {
        return Err(MODEL);
    }
    let dir = tempfile::tempdir().map_err(|_| FAILED)?;
    verify_login(req.provider, dir.path()).await?;
    let cmd = request_command(req, dir.path());
    let result = run_child(cmd, req.prompt.as_bytes(), stop, DURATION).await;
    dir.close().map_err(|_| FAILED)?;
    answer(req.provider, &result?)
}

#[tauri::command]
pub(crate) async fn short_text(window: tauri::Window, request: Request) -> Result<Answer, String> {
    if window.label() != "main" || !request.valid() {
        return Err(INVALID.into());
    }
    let (signal, mut stop) = watch::channel(());
    {
        let mut active = ACTIVE.lock().await;
        if active.is_some() {
            return Err("SHORT_BUSY".into());
        }
        *active = Some((request.id.clone(), signal));
    }
    let result = generate(&request, &mut stop).await;
    ACTIVE.lock().await.take();
    result.map_err(String::from)
}

#[tauri::command]
pub(crate) async fn cancel_short_text(window: tauri::Window, id: String) -> Result<bool, String> {
    if window.label() != "main" {
        return Err(INVALID.into());
    }
    let active = ACTIVE.lock().await;
    Ok(active
        .as_ref()
        .is_some_and(|(key, cancel)| *key == id && cancel.send(()).is_ok()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample(provider: Provider) -> Request {
        Request {
            id: "test-123456789".into(),
            provider,
            model: if provider == Provider::Claude {
                "claude-haiku-5-5"
            } else {
                "gpt-6.3-astra"
            }
            .into(),
            effort: Some("low".into()),
            prompt: "これは\n本文だけに入る文".into(),
        }
    }

    #[test]
    fn only_explicit_subscription_login_is_accepted() {
        assert!(signed_in(
            Provider::Codex,
            b"",
            b"Logged in using ChatGPT\n"
        ));
        assert!(signed_in(Provider::Codex, b"Logged in with ChatGPT", b""));
        assert!(!signed_in(Provider::Codex, b"Logged in using API key", b""));
        assert!(!signed_in(
            Provider::Codex,
            b"Logged in using API key",
            b"Logged in using ChatGPT"
        ));
        assert!(!signed_in(
            Provider::Codex,
            b"Not Logged in using ChatGPT",
            b""
        ));
        let mut data = json!({"loggedIn":true,"apiProvider":"firstParty","authMethod":"claude.ai"});
        let accept =
            |data: &Value| signed_in(Provider::Claude, &serde_json::to_vec(data).unwrap(), b"");
        assert!(accept(&data));
        data["apiKeySource"] = json!("helper");
        assert!(!accept(&data));
        data["apiKeySource"] = Value::Null;
        data["authMethod"] = json!("apiKey");
        assert!(!accept(&data));
        data["authMethod"] = json!("claude.ai");
        data["loggedIn"] = json!(false);
        assert!(!accept(&data));
        assert!(!accept(&json!({"loggedIn":true})));
    }

    #[test]
    fn tells_apart_a_plan_an_api_key_and_no_sign_in() {
        let kind = |success, stderr: &str| codex_login_kind(success, b"", stderr.as_bytes());
        assert_eq!(kind(true, "Logged in using ChatGPT\n"), Some(CodexLogin::Plan));
        assert_eq!(kind(true, "Logged in using an API key - sk-proj-***ABCDE\n"), Some(CodexLogin::Key));
        assert_eq!(kind(false, "Not logged in\n"), Some(CodexLogin::Out));
        assert_eq!(kind(false, "WARNING: could not update PATH\r\nNot logged in\r\n"), Some(CodexLogin::Out));
        // 終わり方と文が合わない・知らない文・2つの方式が同時に出たときは、言い切らない
        for (success, text) in [
            (true, "Not logged in"),
            (false, "Logged in using an API key - x"),
            (false, "Error checking login status: denied"),
            (true, "Logged in using something new"),
            (true, "Logged in using an API key - x\nLogged in using ChatGPT"),
            (true, ""),
            (false, ""),
        ] {
            assert_eq!(kind(success, text), None, "{text}");
        }
    }

    #[test]
    fn validates_source_and_does_not_expose_input_as_arguments() {
        let scratch = tempfile::tempdir().unwrap();
        for provider in [Provider::Claude, Provider::Codex] {
            let mut req = sample(provider);
            assert!(req.valid());
            let cmd = request_command(&req, scratch.path());
            let raw = cmd.as_std();
            assert_eq!(raw.get_current_dir(), Some(scratch.path()));
            let args: Vec<_> = raw.get_args().map(|s| s.to_str().unwrap()).collect();
            assert!(!args.iter().any(|s| s.contains("本文")));
            assert!(args
                .windows(2)
                .any(|w| w == ["--model", req.model.as_str()]));
            assert!(!args
                .iter()
                .any(|a| a.contains("resume") || a.contains("full-auto") || a.contains("bypass")));
            for k in [
                "ANTHROPIC_API_KEY",
                "OPENAI_API_KEY",
                "CODEX_API_KEY",
                "ANTHROPIC_AUTH_TOKEN",
            ] {
                assert!(raw.get_envs().any(|(key, v)| key == k && v.is_none()));
            }
            match provider {
                Provider::Claude => {
                    assert!(args.windows(2).any(|w| w == ["--tools", ""]));
                    for f in [
                        "--safe-mode",
                        "--disable-slash-commands",
                        "--no-session-persistence",
                        "--strict-mcp-config",
                    ] {
                        assert!(args.contains(&f));
                    }
                    assert!(args.windows(2).any(|w| w == ["--effort", "low"]));
                }
                Provider::Codex => {
                    for f in [
                        "--ignore-user-config",
                        "--ephemeral",
                        "features.shell_tool=false",
                        "forced_login_method=chatgpt",
                        "web_search=disabled",
                        "model_reasoning_effort=low",
                    ] {
                        assert!(args.contains(&f));
                    }
                    assert!(args.windows(2).any(|w| w == ["--sandbox", "read-only"]));
                    assert_eq!(args.last(), Some(&"-"));
                }
            }
            req.model.push_str(" & wrong");
            assert!(!req.valid());
            req = sample(provider);
            req.prompt = "x".repeat(48 * 1024 + 1);
            assert!(!req.valid());
            req = sample(provider);
            req.effort = Some("low\nhigh".into());
            assert!(!req.valid());
        }
    }

    #[test]
    fn discards_incomplete_or_failed_responses_and_keeps_counts() {
        let raw=br#"{"type":"result","subtype":"success","is_error":false,"result":" title ","usage":{"input_tokens":3,"output_tokens":2,"cache_read_input_tokens":5,"cache_creation_input_tokens":8},"total_cost_usd":0.01}"#;
        let a = answer(Provider::Claude, raw).unwrap();
        assert_eq!(a.text, "title");
        assert_eq!((a.input, a.output, a.usd), (Some(16), Some(2), Some(0.01)));
        assert!(answer(
            Provider::Claude,
            br#"{"type":"result","subtype":"success","is_error":true,"result":"not a title"}"#
        )
        .is_err());
        let text =
            r#"{"type":"item.completed","item":{"type":"agent_message","text":"new title"}}"#;
        let end = r#"{"type":"turn.completed","usage":{"input_tokens":50,"cached_input_tokens":48,"output_tokens":2}}"#;
        let parse = |s: &str| answer(Provider::Codex, s.as_bytes());
        let out = parse(&format!("{text}\n{end}")).unwrap();
        assert_eq!(
            (out.text.as_str(), out.input, out.read, out.output, out.usd),
            ("new title", Some(50), Some(48), Some(2), None)
        );
        assert!(parse(text).is_err());
        assert!(parse(end).is_err());
        assert!(parse(&format!("{end}\n{text}")).is_err());
        assert!(parse(&format!("{text}\n{end}\n{{\"type\":\"turn.failed\"}}")).is_err());
        assert!(parse(&format!("{text}\n{end}\ntruncated")).is_err());
    }

    // 本物のCLIを起動せず、テストバイナリのこの1件だけを子にする。
    #[test]
    fn echo_child() {
        let Ok(mode) = std::env::var("UNICREW_FAKE_SHORT_WRITER") else {
            return;
        };
        match mode.as_str() {
            "echo" => {
                let data = std::io::read_to_string(std::io::stdin()).unwrap();
                print!("answer={data}");
            }
            "slow" => std::thread::sleep(Duration::from_secs(15)),
            _ => panic!("unexpected"),
        }
    }

    #[tokio::test]
    async fn limits_output_and_only_cancels_its_own_child() {
        fn fake(mode: &str) -> Command {
            let mut c = Command::new(std::env::current_exe().unwrap());
            c.args(["--exact", "short_text::tests::echo_child", "--nocapture"])
                .env("UNICREW_FAKE_SHORT_WRITER", mode)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .kill_on_drop(true);
            c
        }
        assert!(read_output(&b"12345"[..], 4).await.is_err());
        let (stop, mut one) = watch::channel(());
        let (_other, mut two) = watch::channel(());
        let cancel = async {
            tokio::time::sleep(Duration::from_millis(150)).await;
            stop.send(()).unwrap();
        };
        let ((), a, b) = tokio::join!(
            cancel,
            run_child(fake("slow"), b"stopping", &mut one, DURATION),
            run_child(
                fake("echo"),
                "見本\n仮".as_bytes(),
                &mut two,
                Duration::from_secs(8)
            )
        );
        assert_eq!(a.unwrap_err(), CANCEL);
        assert!(String::from_utf8(b.unwrap())
            .unwrap()
            .replace("\r\n", "\n")
            .contains("answer=見本\n仮"));
        assert_eq!(
            run_child(
                fake("slow"),
                b"deadline",
                &mut two,
                Duration::from_millis(100)
            )
            .await
            .unwrap_err(),
            TIMEOUT
        );
    }
}
