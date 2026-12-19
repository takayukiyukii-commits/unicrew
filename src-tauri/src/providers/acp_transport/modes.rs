//! 役割の切り替えと許可の切り替えを区別する。以前の自動許可を黙って引き継がない。
use serde_json::Value;

#[derive(Debug, PartialEq)]
pub(super) enum Choice<'a> {
    Keep,
    Change {
        key: Option<&'a str>,
        value: &'a str,
    },
    Refuse,
}

fn normal(value: &str) -> String {
    value.to_ascii_lowercase().replace(['-', '_', ' '], "")
}

fn automatic(value: &str) -> bool {
    matches!(
        normal(value).as_str(),
        "auto"
            | "autoedit"
            | "autoapprove"
            | "autoaccept"
            | "autopilot"
            | "fullauto"
            | "yolo"
            | "fullaccess"
            | "bypasspermissions"
            | "acceptedits"
            | "trustall"
            | "dangerfullaccess"
            | "allowall"
            | "dontask"
            | "never"
            | "unrestricted"
    )
}

fn safe(value: &str) -> bool {
    matches!(
        normal(value).as_str(),
        "ask"
            | "approve"
            | "untrusted"
            | "prompt"
            | "default"
            | "readonly"
            | "plan"
            | "chat"
            | "askalways"
            | "onrequest"
    )
}

pub(super) fn option(reply: &Value) -> Option<&Value> {
    reply["configOptions"]
        .as_array()?
        .iter()
        .filter(|item| {
            let Some(id) = item["id"].as_str().filter(|id| super::models::valid_id(id)) else {
                return false;
            };
            matches!(
                normal(id).as_str(),
                "permissions"
                    | "permissionmode"
                    | "approvalmode"
                    | "approvalpolicy"
                    | "approvals"
                    | "approval"
                    | "accessmode"
            ) || ((id == "mode" || item["category"] == "mode")
                && item["currentValue"]
                    .as_str()
                    .is_some_and(|v| automatic(v) || safe(v)))
        })
        .min_by_key(|item| {
            if item["currentValue"].as_str().is_some_and(automatic) {
                0
            } else {
                1
            }
        })
}

pub(super) fn choice<'a>(
    reply: &'a Value,
    ask: bool,
    required: Option<&'static str>,
) -> Choice<'a> {
    let modern = option(reply);
    let (key, current, options, field) = match modern {
        Some(c) => (
            c["id"].as_str(),
            c["currentValue"].as_str(),
            &c["options"],
            "value",
        ),
        None => (
            None,
            reply["modes"]["currentModeId"].as_str(),
            &reply["modes"]["availableModes"],
            "id",
        ),
    };
    // 計画・閲覧だけの権限や、許可の取り方とは関係のない役割は変えない。
    if current.is_some_and(safe) || (!ask && required.is_none()) {
        return Choice::Keep;
    }
    if key.is_none() && required.is_some() {
        return Choice::Change {
            key,
            value: required.unwrap(),
        };
    }
    if modern.is_none() && !current.is_some_and(automatic) {
        return Choice::Keep;
    }
    let candidates = options
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|item| {
            std::iter::once(item).chain(item["options"].as_array().into_iter().flatten())
        })
        .filter_map(|item| {
            item[field]
                .as_str()
                .filter(|id| super::models::valid_id(id))
        });
    for wanted in [
        "ask",
        "askalways",
        "untrusted",
        "prompt",
        "approve",
        "default",
        "onrequest",
        "readonly",
        "plan",
    ] {
        if let Some(value) = candidates.clone().find(|value| normal(value) == wanted) {
            return Choice::Change { key, value };
        }
    }
    Choice::Refuse
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn never_confuses_roles_with_approvals() {
        let agent =
            json!({"configOptions":[{"id":"mode","category":"mode","currentValue":"build"}]});
        assert_eq!(choice(&agent, true, None), Choice::Keep);
        let restricted = json!({"modes":{"currentModeId":"read-only"}});
        assert_eq!(choice(&restricted, true, Some("default")), Choice::Keep);
        let active = json!({"modes":{"currentModeId":"full-access","availableModes":[{"id":"auto"},{"id":"read-only"}]}});
        assert_eq!(
            choice(&active, true, None),
            Choice::Change {
                key: None,
                value: "read-only"
            }
        );
        assert_eq!(choice(&active, false, None), Choice::Keep);
    }
    #[test]
    fn permission_config_requires_supported_value() {
        let unsafe_mode = json!({"configOptions":[{"id":"approval-mode","currentValue":"yolo","options":[{"value":"auto"}]}]});
        assert_eq!(choice(&unsafe_mode, true, None), Choice::Refuse);
        let grouped = json!({"configOptions":[{"id":"permissionMode","currentValue":"acceptEdits",
            "options":[{"options":[{"value":"plan"},{"value":"ask"}]}]}]});
        assert_eq!(
            choice(&grouped, true, None),
            Choice::Change {
                key: Some("permissionMode"),
                value: "ask"
            }
        );
    }
}
