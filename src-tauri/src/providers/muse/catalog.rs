//! 表示や起動に使うのは、現在の接続先が返した候補と段階だけ。
use super::{types::PermissionMode, wire, Result, Value, BROKEN, MISMATCH};
use crate::providers::acp_transport::models::valid_id;
use serde_json::json;
use std::path::Path;

#[derive(Default)]
pub(crate) struct Selection {
    route: Option<(String, String)>,
    pub(super) effort: Option<String>,
}
fn split(id: &str) -> Option<(&str, &str)> {
    let (owner, name) = id.split_once('/')?;
    (valid_id(id) && valid_id(owner) && !owner.contains(':') && valid_id(name))
        .then_some((owner, name))
}
fn permitted(level: &str) -> bool {
    matches!(
        level,
        "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
    )
}

impl Selection {
    pub(crate) fn parse(value: &str, effort: Option<&str>) -> Result<Self> {
        if matches!(value, "" | "sonnet" | "opus" | "haiku") && effort.is_none() {
            return Ok(Self::default());
        }
        let (provider, model) = value
            .strip_prefix("uc-muse:")
            .and_then(split)
            .ok_or(MISMATCH)?;
        if effort.is_some_and(|level| !permitted(level)) {
            return Err(MISMATCH);
        }
        Ok(Self {
            route: Some((provider.to_owned(), model.to_owned())),
            effort: effort.map(str::to_owned),
        })
    }
    pub(super) fn matches(&self, session: &Value) -> bool {
        self.route.as_ref().is_none_or(|(provider, model)| {
            session["modelId"] == *model && session["providerId"] == *provider
        })
    }
    pub(super) async fn apply(&self, wire: &mut wire::Wire, params: &mut Value) -> Result<()> {
        if let Some((provider, model)) = &self.route {
            let list = wire.request("model/list", json!({})).await?;
            let levels = choices(&list, Some(&format!("{provider}/{model}")))?;
            if self
                .effort
                .as_ref()
                .is_some_and(|level| !levels.contains(level))
            {
                return Err(MISMATCH);
            }
            // 接続先を入力から切り替えない。現在の一覧と実際に開いた会話の両方を照合する。
            params["modelId"] = model.clone().into();
        }
        Ok(())
    }
}

pub(super) fn choices(list: &Value, selected: Option<&str>) -> Result<Vec<String>> {
    let provider = list["providerId"]
        .as_str()
        .filter(|s| valid_id(s))
        .ok_or(MISMATCH)?;
    let mut ids = Vec::new();
    let mut found = None;
    for row in list["models"].as_array().ok_or(MISMATCH)? {
        if row["providerId"] != provider || row["profileId"] != list["profileId"] {
            continue;
        }
        let Some(name) = row["modelId"].as_str() else {
            continue;
        };
        let id = format!("{provider}/{name}");
        if split(&id).is_none() {
            continue;
        }
        if selected == Some(&id) && found.replace(row).is_some() {
            return Err(MISMATCH);
        }
        if ids.len() < 256 && !ids.contains(&id) {
            ids.push(id)
        }
    }
    if selected.is_none() {
        return Ok(ids);
    }
    let row = found.ok_or(MISMATCH)?;
    let mut levels = Vec::new();
    for level in row["variants"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if permitted(level) && !levels.iter().any(|item| item == level) {
            levels.push(level.to_owned())
        }
    }
    Ok(levels)
}

pub(crate) async fn list(
    workspace: &str,
    model: Option<&str>,
) -> std::result::Result<Vec<String>, String> {
    let path = Path::new(workspace);
    if !path.is_absolute() || !path.is_dir() || model.is_some_and(|id| split(id).is_none()) {
        return Err(MISMATCH.into());
    }
    let (mut running, mut wire) =
        wire::Wire::open(&mut wire::command(path, PermissionMode::Plan, true))?;
    let result = async {
        wire.initialize().await?;
        let data = wire.request("model/list", json!({})).await?;
        choices(&data, model)
    }
    .await;
    drop(wire);
    running.stop().await.map_err(|_| BROKEN)?;
    result.map_err(str::to_owned)
}

#[tauri::command]
pub(crate) async fn muse_model_levels(
    workspace: String,
    model: String,
) -> std::result::Result<Vec<String>, String> {
    list(&workspace, Some(&model)).await
}
