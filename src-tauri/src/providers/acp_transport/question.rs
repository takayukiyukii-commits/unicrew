//! ひとつの操作を許す確認と、別々の候補から答えを選ぶ質問を分ける。
use crate::providers::questions::{visible, Pick};
use agent_client_protocol::schema::{
    ContentBlock, PermissionOptionKind as Kind, RequestPermissionOutcome as Outcome,
    RequestPermissionRequest as Request, SelectedPermissionOutcome, ToolCallContent, ToolKind,
};
use serde_json::{json, Value};
use std::collections::HashSet;

/// Kimi 2.10.1 の形式。質問番号の違う選択肢や、操作・変更を伴う求めには答えない。
pub(super) fn choices(provider: &str, request: &Request) -> Option<Value> {
    let call = &request.tool_call;
    let fields = &call.fields;
    if provider != "kimi"
        || fields.title.as_deref() != Some("AskUserQuestion")
        || request.meta.is_some()
        || call.meta.is_some()
        || fields.kind.is_some()
        || fields.status.is_some()
        || fields.locations.is_some()
        || fields.raw_input.is_some()
        || fields.raw_output.is_some()
    {
        return None;
    }
    let [ToolCallContent::Content(item)] = fields.content.as_deref()? else {
        return None;
    };
    let ContentBlock::Text(text) = &item.content else {
        return None;
    };
    if item.meta.is_some()
        || text.meta.is_some()
        || text.annotations.is_some()
        || !visible(&text.text)
    {
        return None;
    }
    let (skip, items) = request.options.split_last()?;
    let id = skip.option_id.0.strip_suffix("_skip")?;
    if !(2..=12).contains(&items.len())
        || skip.kind != Kind::RejectOnce
        || skip.meta.is_some()
        || !matches!(id.as_bytes(), [b'q', b'0'..=b'7'])
    {
        return None;
    }
    let mut labels = HashSet::new();
    let mut options = Vec::new();
    for (index, row) in items.iter().enumerate() {
        if row.kind != Kind::AllowOnce
            || row.meta.is_some()
            || row.option_id.0.as_ref() != format!("{id}_opt_{index}")
            || !visible(&row.name)
            || row.name.trim() != row.name
            || !labels.insert(row.name.as_str())
        {
            return None;
        }
        options.push(json!({"label":row.name}));
    }
    Some(
        json!({"acpQuestion":true, "questions":[{"id":id,"question":text.text,
        "isOther":false,"options":options}]}),
    )
}

/// 選択した番号だけを、同じ要求の選択肢の ID に戻す。単なる「許す」は質問への返事にならない。
pub(super) fn answer(request: &Request, decision: &str) -> Outcome {
    let pick = || {
        if decision.len() > 160 {
            return None;
        }
        let answers: Vec<Pick> = serde_json::from_str(decision.strip_prefix("answer:")?).ok()?;
        let [pick] = answers.as_slice() else {
            return None;
        };
        let [index] = pick.selected.as_slice() else {
            return None;
        };
        let option = request.options.get(*index)?;
        (option.kind == Kind::AllowOnce && pick.text.is_none())
            .then(|| Outcome::Selected(SelectedPermissionOutcome::new(option.option_id.clone())))
    };
    pick().unwrap_or_else(|| super::select_outcome_for_decision(request, "deny"))
}

/// Qwen の計画では「元の設定に戻す」も今回だけの許可に含まれる。以後も確認を続ける候補を明示して選ぶ。
pub(super) fn plan(provider: &str, request: &Request) -> bool {
    let fields = &request.tool_call.fields;
    if provider != "qwen"
        || fields.kind != Some(ToolKind::SwitchMode)
        || request.tool_call.meta.is_some()
        || fields.locations.is_some()
        || !fields.raw_input.as_ref().is_some_and(|raw| {
            raw["plan"]
                .as_str()
                .is_some_and(|plan| !plan.trim().is_empty() && plan.len() <= 65_536)
        })
    {
        return false;
    }
    let mut ids = HashSet::new();
    request.options.iter().all(|row| {
        let id = &*row.option_id.0;
        ids.insert(id)
            && matches!(
                (id, &row.kind),
                ("proceed_once" | "restore_previous", Kind::AllowOnce)
                    | ("proceed_always", Kind::AllowAlways)
                    | ("cancel", Kind::RejectOnce)
            )
    }) && ids.contains("proceed_once")
        && ids.contains("cancel")
}

pub(super) fn approve_plan(request: &Request, decision: &str) -> Outcome {
    if matches!(decision, "allow_once" | "allow") {
        if let Some(row) = request
            .options
            .iter()
            .find(|row| &*row.option_id.0 == "proceed_once" && row.kind == Kind::AllowOnce)
        {
            return Outcome::Selected(SelectedPermissionOutcome::new(row.option_id.clone()));
        }
    }
    super::select_outcome_for_decision(request, "deny")
}

#[cfg(test)]
mod tests {
    use super::*;
    fn ask() -> Value {
        json!({"sessionId":"test","toolCall":{"toolCallId":"test:q","title":"AskUserQuestion",
        "content":[{"type":"content","content":{"type":"text","text":"どちらにしますか"}}]},
        "options":[{"optionId":"q1_opt_0","kind":"allow_once","name":"一つ目"},
        {"optionId":"q1_opt_1","kind":"allow_once","name":"二つ目"},
        {"optionId":"q1_skip","kind":"reject_once","name":"Skip"}]})
    }

    #[test]
    fn invalid_answers_only_skip_the_current_question() {
        let req = serde_json::from_value(ask()).unwrap();
        assert!(choices("kimi", &req).is_some());
        assert!(choices("goose", &req).is_none());
        for (answer_text, id) in [
            ("allow", "q1_skip"),
            ("allow_once", "q1_skip"),
            ("deny", "q1_skip"),
            ("answer:[]", "q1_skip"),
            (r#"answer:[{"selected":[1,0]}]"#, "q1_skip"),
            (
                r#"answer:[{"selected":[0],"text":"本人の入力ではない"}]"#,
                "q1_skip",
            ),
            (r#"answer:[{"selected":[2]}]"#, "q1_skip"),
            (r#"answer:[{"selected":[0]},{"selected":[1]}]"#, "q1_skip"),
            (r#"answer:[{"selected":[1]}]"#, "q1_opt_1"),
            (r#"answer:[{"selected":[0]}]"#, "q1_opt_0"),
        ] {
            let Outcome::Selected(selection) = answer(&req, answer_text) else {
                panic!()
            };
            assert_eq!(&*selection.option_id.0, id);
        }
    }

    #[test]
    fn a_different_action_is_never_offered_as_a_question() {
        for (field, value) in [
            ("/toolCall/title", json!("Edit")),
            ("/options/1/kind", json!("allow_always")),
            ("/options/0/name", json!("二つ目")),
            ("/options/2/kind", json!("allow_once")),
            ("/options/1/optionId", json!("q3_opt_1")),
            ("/options/0/optionId", json!("q1_skip")),
            ("/toolCall/content/0/content/text", json!("色\u{202e}")),
        ] {
            let mut raw = ask();
            *raw.pointer_mut(field).unwrap() = value;
            let req = serde_json::from_value(raw).unwrap();
            assert!(choices("kimi", &req).is_none());
            assert!(super::super::is_question(&req));
        }
        let mut raw = ask();
        raw["toolCall"]["rawInput"] = json!({"command":"other"});
        let req = serde_json::from_value(raw).unwrap();
        assert!(choices("kimi", &req).is_none());
    }

    #[test]
    fn a_different_mode_cannot_replace_manual_plan_approval() {
        let mut raw = ask();
        raw["toolCall"] =
            json!({"toolCallId":"p","kind":"switch_mode","rawInput":{"plan":"修正案"}});
        raw["options"][0]["optionId"] = json!("restore_previous");
        raw["options"][1]["optionId"] = json!("proceed_once");
        raw["options"][2]["optionId"] = json!("cancel");
        let req = serde_json::from_value(raw.clone()).unwrap();
        assert!(plan("qwen", &req));
        assert!(!plan("kimi", &req));
        raw["options"][1]["optionId"] = json!("automatic");
        let req = serde_json::from_value(raw).unwrap();
        assert!(!plan("qwen", &req));
        let Outcome::Selected(choice) =
            super::super::select_outcome_for_decision(&req, "allow_once")
        else {
            panic!()
        };
        assert_eq!(&*choice.option_id.0, "cancel");
    }
}
