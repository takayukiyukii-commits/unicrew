//! Pi 自身が利用できると答えた接続先とモデルだけを示す。照会では会話を保存しない。
use super::{read_line, BufReader, Command, Path, Running, Stdio, Value, MAX_LINE};
use crate::providers::acp_transport::models::valid_id;
use std::time::Duration;
use tokio::io::{AsyncBufRead, AsyncWriteExt};

pub(super) const MISMATCH: &str = "ACP_SELECTION_UNAVAILABLE";

#[derive(Default)]
pub(crate) struct Selection {
    id: Option<String>,
    level: Option<String>,
}

fn selected(value: &str) -> Option<(&str, &str)> {
    let (name, model) = value.split_once('/')?;
    (valid_id(value) && valid_id(name) && valid_id(model) && !name.contains(':'))
        .then_some((name, model))
}
fn permitted(level: &str) -> bool {
    matches!(
        level,
        "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
    )
}

impl Selection {
    pub(crate) fn parse(value: &str, level: Option<&str>) -> Result<Self, &'static str> {
        if matches!(value, "" | "sonnet" | "opus" | "haiku") && level.is_none() {
            return Ok(Self::default());
        }
        let id = value
            .strip_prefix("uc-pi:")
            .filter(|s| selected(s).is_some())
            .ok_or(MISMATCH)?;
        if level.is_some_and(|name| !permitted(name)) {
            return Err(MISMATCH);
        }
        Ok(Self {
            id: Some(id.to_owned()),
            level: level.map(str::to_owned),
        })
    }
    pub(super) fn apply(&self, cmd: &mut Command) {
        if let Some((name, model)) = self.id.as_deref().and_then(selected) {
            cmd.args(["--provider", name, "--model", model]);
        }
        if let Some(level) = self.level.as_deref() {
            cmd.args(["--thinking", level]);
        }
    }
    pub(super) fn matches(&self, state: &Value) -> bool {
        let Some((name, model)) = self.id.as_deref().and_then(selected) else {
            return true;
        };
        state["model"]["provider"] == name
            && state["model"]["id"] == model
            && self
                .level
                .as_deref()
                .is_none_or(|level| state["thinkingLevel"] == level)
    }
}

fn ids(data: &Value) -> Result<Vec<String>, ()> {
    let mut rows = Vec::new();
    for entry in data["models"].as_array().ok_or(())? {
        let (Some(name), Some(model)) = (entry["provider"].as_str(), entry["id"].as_str()) else {
            continue;
        };
        let id = format!("{name}/{model}");
        if selected(&id) == Some((name, model)) && !rows.contains(&id) {
            rows.push(id)
        }
        if rows.len() == 256 {
            break;
        }
    }
    Ok(rows)
}
async fn query(
    reader: &mut (impl AsyncBufRead + Unpin),
    input: &mut (impl AsyncWriteExt + Unpin),
    name: &str,
) -> Result<Value, ()> {
    let line = serde_json::json!({"type":name,"id":"uc-model-list"}).to_string() + "\n";
    input.write_all(line.as_bytes()).await.map_err(|_| ())?;
    input.flush().await.map_err(|_| ())?;
    for _ in 0..32 {
        let raw = read_line(reader, MAX_LINE)
            .await
            .map_err(|_| ())?
            .ok_or(())?;
        let answer: Value = serde_json::from_slice(&raw).map_err(|_| ())?;
        if answer["type"] == "response"
            && answer["command"] == name
            && answer["id"] == "uc-model-list"
            && answer["success"] == true
        {
            return Ok(answer["data"].clone());
        }
        if answer["type"] != "extension_ui_request" || answer["method"] != "setStatus" {
            return Err(());
        }
    }
    Err(())
}

pub(crate) async fn list(workspace: &str, model: Option<&str>) -> Result<Vec<String>, String> {
    let folder = Path::new(workspace);
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("FAILED".into());
    }
    let choice = match model {
        Some(id) => Selection::parse(&format!("uc-pi:{id}"), None)?,
        None => Selection::default(),
    };
    let mut cmd = super::command();
    cmd.current_dir(folder)
        .args(["--no-session", "--no-context-files", "--no-skills"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    choice.apply(&mut cmd);
    let mut process = Running::launch(&mut cmd).map_err(|_| "FAILED")?;
    let result = tokio::time::timeout(Duration::from_secs(18), async {
        let mut input = process.child.stdin.take().ok_or(())?;
        let mut reader = BufReader::new(process.child.stdout.take().ok_or(())?);
        if model.is_none() {
            return ids(&query(&mut reader, &mut input, "get_available_models").await?);
        }
        if !choice.matches(&query(&mut reader, &mut input, "get_state").await?) {
            return Err(());
        }
        let data = query(&mut reader, &mut input, "get_available_thinking_levels").await?;
        let mut levels = Vec::new();
        for label in data["levels"]
            .as_array()
            .ok_or(())?
            .iter()
            .filter_map(Value::as_str)
        {
            if permitted(label) && !levels.iter().any(|v| v == label) {
                levels.push(label.to_owned())
            }
        }
        Ok(levels)
    })
    .await;
    process.stop().await.map_err(|_| "FAILED")?;
    result
        .map_err(|_| "TIMEOUT")?
        .map_err(|_| "FAILED".to_string())
}

#[tauri::command]
pub(crate) async fn pi_model_levels(
    workspace: String,
    model: String,
) -> Result<Vec<String>, String> {
    list(&workspace, Some(&model)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn only_safe_ids_and_supported_levels() {
        let data = json!({"models":[{"id":"alpha","provider":"lab","baseUrl":"private"},
            {"id":"alpha","provider":"lab"},{"provider":"lab","id":"x/y:beta"},
            {"provider":"lab/other","id":"abc"},{"id":"a key","provider":"lab"},{"id":"sk-hidden","provider":"lab"}]});
        assert_eq!(ids(&data).unwrap(), ["lab/alpha", "lab/x/y:beta"]);
        for bad in [
            "",
            "-x/a",
            "a/",
            "a/b&calc",
            "a/..",
            "a://test",
            "plain",
            "a/--hidden",
        ] {
            assert!(Selection::parse(&format!("uc-pi:{bad}"), None).is_err());
        }
        assert!(Selection::parse("uc-pi:lab/bet", Some("ultra")).is_err());
        let choice = Selection::parse("uc-pi:lab/bet", Some("medium")).unwrap();
        let mut state = json!({"model":{"provider":"lab","id":"bet"},"thinkingLevel":"medium"});
        assert!(choice.matches(&state));
        state["thinkingLevel"] = json!("low");
        assert!(!choice.matches(&state));
        state["thinkingLevel"] = json!("medium");
        state["model"]["provider"] = json!("other");
        assert!(!choice.matches(&state));
    }
}
