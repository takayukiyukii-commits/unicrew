//! OpenCode の設定フックで、この起動中の自動許可だけを確認待ちに下げる。
//! OPENCODE_PERMISSION の一括指定は既存の拒否より後から適用されるので使わない。
use crate::providers::{opencode_local::strip_jsonc, types::ProviderError};
use serde_json::{json, Value};
use tokio::process::Command;

const SCRIPT: &str = include_str!("review.mjs");
const CONFIG: &str = "OPENCODE_CONFIG_CONTENT";

pub(crate) struct Review(tempfile::TempDir);

fn unavailable() -> ProviderError {
    ProviderError::Session("OPENCODE_REVIEW_UNAVAILABLE".into())
}

fn with_plugin(base: Option<&str>, plugin: &str) -> Result<String, ProviderError> {
    let mut config: Value = match base.filter(|s| !s.trim().is_empty()) {
        None => json!({}),
        Some(raw) => serde_json::from_str(&strip_jsonc(raw)).map_err(|_| unavailable())?,
    };
    let settings = config.as_object_mut().ok_or_else(unavailable)?;
    let plugins = settings
        .entry("plugin")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or_else(unavailable)?;
    plugins.push(Value::String(plugin.into()));
    serde_json::to_string(&config).map_err(|_| unavailable())
}

impl Review {
    pub(super) fn install(
        cmd: &mut Command,
        local: Option<&str>,
        read_only: bool,
    ) -> Result<Self, ProviderError> {
        let dir = tempfile::Builder::new()
            .prefix("unicrew-opencode-")
            .tempdir()
            .map_err(|_| unavailable())?;
        let file = dir.path().join("review.mjs");
        std::fs::write(&file, SCRIPT).map_err(|_| unavailable())?;
        if read_only {
            std::fs::write(dir.path().join("readonly"), "1").map_err(|_| unavailable())?;
        }
        let url = tauri::Url::from_file_path(&file).map_err(|_| unavailable())?;
        let inherited = std::env::var_os(CONFIG);
        let raw = match local {
            Some(config) => Some(config),
            None => inherited
                .as_ref()
                .map(|v| v.to_str().ok_or_else(unavailable))
                .transpose()?,
        };
        cmd.env(CONFIG, with_plugin(raw, url.as_str())?);
        Ok(Self(dir))
    }

    /// フックを使えない版や設定のときは、本文を一文字も渡さず終了する。
    pub(crate) fn applied(&self) -> bool {
        std::fs::symlink_metadata(self.0.path().join("applied"))
            .is_ok_and(|entry| entry.is_file() && entry.len() == 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_appends_the_review_plugin_for_the_current_process() {
        let source = r#"{"permission":{"edit":"deny"},"plugin":["before"],"model":"ollama/qa"}"#;
        let mut cmd = Command::new("opencode");
        let review = Review::install(&mut cmd, Some(source), false).unwrap();
        assert!(!review.applied());
        let raw = cmd
            .as_std()
            .get_envs()
            .find(|(k, _)| *k == CONFIG)
            .unwrap()
            .1
            .unwrap()
            .to_str()
            .unwrap();
        let mut value: Value = serde_json::from_str(raw).unwrap();
        let ours = value["plugin"].as_array_mut().unwrap().pop().unwrap();
        let script = tauri::Url::parse(ours.as_str().unwrap())
            .unwrap()
            .to_file_path()
            .unwrap();
        assert_eq!(std::fs::read_to_string(&script).unwrap(), SCRIPT);
        assert_eq!(value, serde_json::from_str::<Value>(source).unwrap());
        assert!(!script.with_file_name("readonly").exists());
        let plan = Review::install(&mut Command::new("opencode"), None, true).unwrap();
        assert!(plan.0.path().join("readonly").is_file());
        let ready = script.with_file_name("applied");
        std::fs::write(&ready, "1").unwrap();
        assert!(review.applied());
        std::fs::remove_file(&ready).unwrap();
        assert!(!review.applied());
        drop(review);
        assert!(!script.exists());
    }
    #[test]
    fn an_unreadable_config_cannot_fall_back_to_permissive_defaults() {
        for raw in [
            "bad",
            "[]",
            "null",
            r#"{"plugin":false}"#,
            r#"{"plugin":"disabled"}"#,
        ] {
            assert!(with_plugin(Some(raw), "file:///test").is_err());
        }
        assert!(with_plugin(None, "file:///test").is_ok());
    }
}
