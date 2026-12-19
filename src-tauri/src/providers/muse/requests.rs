//! 受領と許可を分け、提示された「今回だけ」の選択肢にだけ回答する。
use super::{command_id, questions, Result, BROKEN};
use serde_json::{json, Value};
use std::collections::HashSet;

pub(super) enum Pending {
    Approval {
        id: String,
        requirement: Value,
        allow: Option<String>,
        deny: String,
    },
    Question {
        id: String,
        input: Value,
    },
}
fn name(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|s| questions::visible(s) && s.len() <= 256)
        .ok_or(BROKEN)
}
fn option(p: &Value, decision: &str) -> Option<String> {
    p["availableChoices"]
        .as_array()?
        .iter()
        .find(|x| x["decision"] == decision && x["scope"] == "once")?
        .get("choiceId")?
        .as_str()
        .filter(|s| questions::visible(s) && s.len() <= 256)
        .map(str::to_owned)
}

impl Pending {
    pub(super) fn approval(p: &Value) -> Result<(Self, String, Value)> {
        let id = name(&p["approvalId"])?.to_owned();
        let requirement = p["currentRequirementId"].clone();
        if requirement["approvalId"] != id || !requirement["sourceIndex"].is_u64() {
            return Err(BROKEN);
        }
        let deny = option(p, "denied")
            .or_else(|| option(p, "abort"))
            .ok_or(BROKEN)?;
        let allow = option(p, "approved");
        if allow.as_ref() == Some(&deny) {
            return Err(BROKEN);
        }
        let raw = p["rawArgs"]
            .as_str()
            .filter(|v| v.len() <= 64 * 1024)
            .ok_or(BROKEN)?;
        let operation = name(&p["toolName"])?;
        // 称した名前を安全な内蔵操作として扱わない。元の引数全体を確認に出す。
        let input = json!({"tool":operation,"arguments":raw,
            "protectedWrite":p["protectedWrite"]==true,
            "review":p["reviewerReason"].as_str().unwrap_or("")});
        Ok((
            Self::Approval {
                id,
                requirement,
                allow,
                deny,
            },
            "Muse".into(),
            input,
        ))
    }

    pub(super) fn question(p: &Value) -> Result<(Self, String, Value)> {
        let id = name(&p["userInputId"])?.to_owned();
        let mut rows = Vec::new();
        let mut seen = HashSet::new();
        if !questions::plain(p) {
            return Err(BROKEN);
        }
        for q in p["questions"].as_array().ok_or(BROKEN)? {
            let key = name(&q["id"])?;
            if !seen.insert(key) {
                return Err(BROKEN);
            }
            let choices = q["options"]
                .as_array()
                .filter(|v| (1..=12).contains(&v.len()))
                .ok_or(BROKEN)?;
            let mut options = Vec::new();
            for item in choices {
                let label = name(&item["label"])?;
                options.push(json!({"label":label,"description":item["description"],"preview":item["preview"]["content"]}));
            }
            let mode = &q["selection"];
            let multiple = match mode["mode"].as_str() {
                Some("single") => false,
                Some("multiple") => true,
                _ => return Err(BROKEN),
            };
            let min = mode["minSelections"].as_u64().unwrap_or(1);
            let max = mode["maxSelections"].as_u64().unwrap_or(if multiple {
                options.len() as u64
            } else {
                1
            });
            if min < 1 || max < min || max > options.len() as u64 || (!multiple && max != 1) {
                return Err(BROKEN);
            }
            rows.push(
                json!({"id":key,"header":q["header"],"question":q["question"],"options":options,
                "multiSelect":multiple,"min":min,"max":max,"isOther":false}),
            );
        }
        let input = json!({"questions":rows});
        Ok((
            Self::Question {
                id,
                input: input.clone(),
            },
            "AskUserQuestion".into(),
            input,
        ))
    }

    pub(super) fn permits(&self) -> bool {
        !matches!(self, Self::Approval { allow: None, .. })
    }

    pub(super) fn reply(self, session: &str, decision: &str) -> Result<(&'static str, Value)> {
        let mut params = json!({"commandId":command_id()?,"sessionId":session});
        match self {
            Self::Approval {
                id,
                requirement,
                allow,
                deny,
            } => {
                params["approvalId"] = id.into();
                params["requirementId"] = requirement;
                params["choiceId"] = if matches!(decision, "allow" | "allow_once") {
                    allow.unwrap_or(deny)
                } else {
                    deny
                }
                .into();
                Ok(("approval/decide", params))
            }
            Self::Question { id, input } => {
                params["userInputId"] = id.into();
                if let Some(answers) = selected(&input, decision) {
                    params["answers"] = answers.into();
                    Ok(("userInput/answer", params))
                } else {
                    Ok(("userInput/cancel", params))
                }
            }
        }
    }
}

fn selected(input: &Value, decision: &str) -> Option<Vec<Value>> {
    if decision.len() > 40_000 {
        return None;
    }
    let picks: Vec<questions::Pick> =
        serde_json::from_str(decision.strip_prefix("answer:")?).ok()?;
    let list = input["questions"].as_array()?;
    if picks.len() != list.len() {
        return None;
    }
    list.iter()
        .zip(picks)
        .map(|(q, pick)| {
            let count = pick.selected.len() as u64;
            if pick.text.is_some() || count < q["min"].as_u64()? || count > q["max"].as_u64()? {
                return None;
            }
            let mut unique = HashSet::new();
            let labels = pick
                .selected
                .into_iter()
                .map(|i| {
                    q["options"][i]["label"]
                        .as_str()
                        .filter(|s| questions::visible(s) && unique.insert(*s))
                })
                .collect::<Option<Vec<_>>>()?;
            Some(if q["multiSelect"] == true {
                json!({"questionId":q["id"],"selectedLabels":labels})
            } else {
                json!({"questionId":q["id"],"selectedLabel":labels.first()?})
            })
        })
        .collect()
}
