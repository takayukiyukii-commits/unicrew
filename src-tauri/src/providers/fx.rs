//! fx は CLI 自身にある接続を使う。Windows では利用者の WSL だけで起動する。
use super::{
    acp_transport::{self, models::valid_id, Model},
    types::{NormalizedEvent, PermissionMode, ProviderError, SpawnOpts},
    CliProvider, SessionHandle,
};
use serde_json::Value;
use std::sync::Arc;
use tokio::{process::Command, sync::mpsc};

pub(crate) const ARGS: &[&str] = &[
    "acp",
    "--permission-mode",
    "ask",
    "--no-fast",
    "--no-ultrafast",
];
const BAD: &str = "ACP_SELECTION_UNAVAILABLE";

pub struct FxProvider;
#[async_trait::async_trait]
impl CliProvider for FxProvider {
    fn id(&self) -> &'static str {
        "fx"
    }
    async fn spawn_session(
        self: Arc<Self>,
        mut opts: SpawnOpts,
        events: mpsc::UnboundedSender<NormalizedEvent>,
    ) -> Result<Box<dyn SessionHandle>, ProviderError> {
        if opts.permission_mode == PermissionMode::Plan {
            return Err(ProviderError::Session("ACP_PERMISSION_UNAVAILABLE".into()));
        }
        // 0.0.20 の ACP では ask_user_question が選択肢を画面へ届けない。本文で本人に尋ねる。
        opts.system_prompt.push_str(&crate::ui_lang::tr(
            "\n確認したいことは会話の本文で尋ねて回答を待ってください。ask_user_question はこの接続では使えません。操作の許可は別に必要です。",
            "\nAsk the user in a normal reply and wait for their answer. ask_user_question is unavailable here. Action approvals are separate."));
        acp_transport::interactive::start("fx", opts, events).await
    }
}

#[cfg(windows)]
fn wsl(distro: &str) -> Command {
    let mut cmd = crate::build_silent_command("wsl.exe");
    // 端末の設定ファイルに命令を書かない。引数は固定で、作業先や依頼をシェル文に混ぜない。
    cmd.args([
        "-d",
        distro,
        "-e",
        "/bin/sh",
        "-c",
        r#"export FX_AUTO_UPGRADE=0
if [ -x "$HOME/.local/bin/fx" ]; then exec "$HOME/.local/bin/fx" "$@"; fi
exec fx "$@""#,
        "fx",
    ]);
    cmd
}

pub(crate) async fn version() -> Result<Option<String>, String> {
    #[cfg(windows)]
    let Ok(distro) = crate::wsl::wsl_user_distro().await
    else {
        return Ok(None);
    };
    #[cfg(windows)]
    let start = || wsl(&distro);
    #[cfg(not(windows))]
    let start = || {
        let mut c = crate::build_silent_command("fx");
        c.env("FX_AUTO_UPGRADE", "0");
        c
    };
    let run = |args: &'static [&'static str]| {
        let mut cmd = start();
        async move { crate::status_output(cmd.stdin(std::process::Stdio::null()).args(args)).await }
    };
    let Ok(status) = run(&["--version"]).await? else {
        return Ok(None);
    };
    let Some(version) = crate::extract_semver(&String::from_utf8_lossy(&status.stdout))
        .filter(|_| status.status.success())
    else {
        return Ok(None);
    };
    // 同名の JSON 表示コマンドを利用可能な AI と誤認しない。
    let Ok(help) = run(&["acp", "--help"]).await? else {
        return Ok(None);
    };
    let text = String::from_utf8_lossy(&help.stdout);
    Ok((help.status.success()
        && text.contains("fx acp")
        && text.contains("--permission-mode")
        && text.contains("--no-ultrafast"))
    .then_some(version))
}

pub(crate) async fn command(folder: &str) -> Result<(Command, String), ProviderError> {
    #[cfg(windows)]
    {
        let distro = crate::wsl::wsl_user_distro()
            .await
            .map_err(ProviderError::SpawnFailed)?;
        let cwd = crate::wsl::linux_path(&distro, folder)
            .await
            .map_err(ProviderError::Session)?;
        let mut cmd = wsl(&distro);
        cmd.current_dir(folder).args(ARGS);
        Ok((cmd, cwd))
    }
    #[cfg(not(windows))]
    {
        let cmd = acp_transport::launch::conversation("fx", Some(folder))?;
        Ok((cmd, folder.to_owned()))
    }
}

fn setting<'a>(reply: &'a Value, key: &str) -> Option<&'a Value> {
    let mut options = reply["configOptions"]
        .as_array()?
        .iter()
        .filter(|opt| opt["id"] == key);
    let first = options.next()?;
    if options.next().is_some() {
        return None;
    }
    Some(&first["currentValue"])
}

pub(super) fn route(reply: &Value) -> Option<&str> {
    // fx の権限変更は利用者の設定にも保存されるため切替コマンドを送らない。
    // 起動時の指定が無視されたときや有料の加速が残ったときは送信を止める。
    if setting(reply, "mode")? != "ask"
        || reply["modes"]["currentModeId"]
            .as_str()
            .is_some_and(|id| id != "ask")
        || reply["configOptions"].as_array()?.iter().any(|o| {
            matches!(o["id"].as_str(), Some("fast" | "ultrafast"))
                && o["currentValue"] != false
                && o["currentValue"] != "false"
        })
    {
        return None;
    }
    setting(reply, "provider")?
        .as_str()
        .filter(|s| valid_id(s) && !s.contains(['/', ':']))
}

pub(super) fn choices(reply: &Value) -> Vec<String> {
    let Some(active) = route(reply) else {
        return vec![];
    };
    acp_transport::models::choices(reply)
        .into_iter()
        .map(|id| format!("{active}/{id}"))
        .filter(|id| valid_id(id))
        .collect()
}
pub(super) fn selected(value: &str) -> Result<Model, ProviderError> {
    if matches!(value, "" | "sonnet" | "opus" | "haiku") {
        return Ok(Model::Fx(None));
    }
    let (provider, model) = value
        .strip_prefix("uc-acp:")
        .filter(|s| valid_id(s))
        .and_then(|s| s.split_once('/'))
        .filter(|(owner, id)| valid_id(owner) && !owner.contains(':') && valid_id(id))
        .ok_or_else(|| ProviderError::Session(BAD.into()))?;
    Ok(Model::Fx(Some((provider.to_owned(), model.to_owned()))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn opened() -> Value {
        json!({"configOptions":[
        {"id":"provider","currentValue":"local","options":[{"value":"other"}]},
        {"id":"mode","currentValue":"ask"},{"id":"ultrafast","currentValue":"false"},
        {"id":"model","category":"model","type":"select","currentValue":"small","options":[{"value":"small"},{"value":"large"},{"value":"sk-example"}]}
    ],"modes":{"currentModeId":"ask"}})
    }
    #[test]
    fn choices_include_only_the_live_route() {
        let value = opened();
        assert_eq!(choices(&value), ["local/small", "local/large"]);
        let mut unknown = value.clone();
        unknown["configOptions"][3]["type"] = json!("text");
        assert_eq!(choices(&unknown), ["local/small"]);
        assert!(
            matches!(selected("uc-acp:local/large").unwrap(),Model::Fx(Some((a,b))) if a=="local" && b=="large")
        );
        for id in [
            "uc-acp:small",
            "uc-acp:other/../m",
            "uc-acp:admin/--off",
            "uc-acp:/local",
            "unknown",
        ] {
            assert!(selected(id).is_err())
        }
    }
    #[test]
    fn rejects_missing_permission_or_unexpected_fast_mode() {
        for (index, value) in [
            (1, json!("auto")),
            (1, Value::Null),
            (2, json!(true)),
            (2, json!("true")),
        ] {
            let mut reply = opened();
            reply["configOptions"][index]["currentValue"] = value;
            assert!(choices(&reply).is_empty())
        }
        let mut reply = opened();
        reply["modes"]["currentModeId"] = "full-access".into();
        assert!(route(&reply).is_none());
    }
}
