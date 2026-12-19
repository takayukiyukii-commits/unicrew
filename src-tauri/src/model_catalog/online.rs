//! 利用者が接続先の候補を読み直す場合と、その候補で起動するときの再確認。
use super::{
    codex_models, plain_version, probe, probe_wsl, read, Catalog, Model, LEVELS, UNAVAILABLE,
    UNSUPPORTED,
};
use serde_json::Value;

const ALIASES: [&str; 5] = ["default", "opus", "sonnet", "haiku", "fable"];

/// 保存時の印を CLI に渡さない。確認した別名と従来の固定版を区別する。
pub(super) fn alias_value(model: &str) -> Option<&str> {
    model
        .strip_prefix("live:")
        .filter(|id| ALIASES.contains(id))
}

pub(crate) fn selected(model: &str) -> Result<&str, String> {
    if !model.starts_with("live:") {
        return Ok(model);
    }
    match alias_value(model) {
        Some("default") => Ok(""),
        Some(id) => Ok(id),
        None => Err(UNSUPPORTED.into()),
    }
}

fn aliases(rows: &[Value]) -> Result<Vec<Model>, String> {
    let mut models = Vec::<Model>::new();
    for row in rows {
        let Some(value) = row["value"].as_str().filter(|id| ALIASES.contains(id)) else {
            continue;
        };
        let id = format!("live:{value}");
        if models.iter().any(|model| model.id == id) {
            return Err(UNAVAILABLE.into());
        }
        let efforts = LEVELS[..5]
            .iter()
            .filter(|&&level| {
                row["supportsEffort"] == true
                    && row["supportedEffortLevels"]
                        .as_array()
                        .is_some_and(|levels| levels.iter().any(|v| v == level))
            })
            .map(|level| level.to_string())
            .collect();
        models.push(Model {
            id,
            efforts,
            default_effort: None,
            fast: false,
        });
    }
    Ok(models)
}

#[tauri::command]
pub(crate) async fn agent_connected_models(
    provider: String,
    place: Option<String>,
) -> Result<Catalog, String> {
    let catalog = match provider.as_str() {
        "codex" => {
            let (version, bytes) = if let Some(distro) = place {
                crate::wsl::check_place("codex", &distro).await?;
                (
                    plain_version(&probe_wsl(&distro, &["--version"]).await?)?,
                    probe_wsl(&distro, &["debug", "models"]).await?,
                )
            } else {
                (
                    plain_version(&probe("codex", &["--version"]).await?)?,
                    probe("codex", &["debug", "models"]).await?,
                )
            };
            let models = codex_models(&version, &bytes)?;
            Catalog {
                version,
                models,
                auto_compact_window: false,
                claude_details: None,
            }
        }
        "claude" if place.is_none() => {
            let mut result = read("claude", None, None).await?;
            let reported = crate::providers::claude_models::connected().await?;
            result.models = aliases(&reported)?;
            result
        }
        _ => return Err(UNSUPPORTED.into()),
    };
    if catalog.models.is_empty() {
        return Err(UNAVAILABLE.into());
    }
    Ok(catalog)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn agents_report_only_known_choices_and_actual_efforts() {
        let first = json!({"value":"opus","supportsEffort":true,"supportedEffortLevels":["test","max","medium","max"],"description":"見せない"});
        let rows = aliases(&[
            first.clone(),
            json!({"value":"wrong"}),
            json!({"value":"default","supportedEffortLevels":["high"]}),
        ])
        .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, "live:opus");
        assert_eq!(rows[0].efforts, ["medium", "max"]);
        assert!(rows[1].efforts.is_empty());
        assert!(aliases(&[first.clone(), first]).is_err());
        assert_eq!(selected("live:default").unwrap(), "");
        assert_eq!(selected("live:fable").unwrap(), "fable");
        assert_eq!(selected("claude-fable-5-2").unwrap(), "claude-fable-5-2");
        assert!(selected("live:unknown").is_err());
        assert!(selected("live:--help").is_err());
    }

    #[tokio::test]
    #[ignore = "実機 CLI の初期化と候補更新。AI に依頼しない"]
    async fn installed_connected_models() {
        for provider in ["claude", "codex"] {
            let catalog = agent_connected_models(provider.to_string(), None)
                .await
                .unwrap();
            let levels = catalog
                .models
                .iter()
                .filter(|row| !row.efforts.is_empty())
                .count();
            println!(
                "{provider} models={} efforts={levels}",
                catalog.models.len()
            );
            assert!(levels > 0);
            if provider == "claude" {
                let shown = catalog.models.iter().find(|m| m.id == "live:opus").unwrap();
                let checked = super::super::validate(
                    provider,
                    &shown.id,
                    shown.efforts.first().map(String::as_str),
                    None,
                    None,
                    None,
                )
                .await
                .unwrap();
                assert!(checked.is_some());
            }
        }
    }
}
