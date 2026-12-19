use super::*;
use catalog::{choices, Selection};

#[test]
fn commands_have_unique_time_based_ids() {
    let a = command_id().unwrap();
    assert!(valid_session(&a));
    assert_eq!(&a[14..15], "7");
    assert!(matches!(&a[19..20], "8" | "9" | "a" | "b"));
    assert_ne!(a, command_id().unwrap());
    assert!(!valid_session("../other"));
}

#[test]
fn model_and_tier_belong_to_the_connected_profile() {
    let mut list = json!({"providerId":"local","profileId":"profile","models":[
        {"providerId":"local","profileId":"profile","modelId":"m","variants":["high","free",false,"low","high"]},
        {"providerId":"other","profileId":"profile","modelId":"m"},
        {"providerId":"local","profileId":"other","modelId":"also"},
        {"providerId":"local","profileId":"profile","modelId":"sk-example"}
    ]});
    assert_eq!(choices(&list, None).unwrap(), ["local/m"]);
    assert_eq!(choices(&list, Some("local/m")).unwrap(), ["high", "low"]);
    assert!(choices(&list, Some("other/m")).is_err());
    let choice = Selection::parse("uc-muse:local/m", Some("high")).unwrap();
    assert!(choice.matches(&list["models"][0]));
    assert!(!choice.matches(&list["models"][1]));
    list["models"][1]["providerId"] = "local".into();
    assert!(choices(&list, Some("local/m")).is_err());
    assert!(Selection::parse("uc-muse:local/m", Some("off")).is_err());
    assert!(Selection::parse("uc-muse:local/../x", None).is_err());
    assert!(Selection::parse("uc-acp:other", None).is_err());
}

#[test]
fn no_policy_extension_or_session_allowance_is_selected() {
    let mut p = json!({"approvalId":"a","currentRequirementId":{"approvalId":"a","sourceIndex":2},
    "rawArgs":"{\"command\":\"echo QA\"}","toolName":"Bash","availableChoices":[
        {"choiceId":"all","decision":"approvedForSession","scope":"session"},
        {"choiceId":"always","decision":"approved","scope":"localPersistent"},
        {"choiceId":"no","decision":"denied","scope":"once"}
    ]});
    let (approval, _, _) = Pending::approval(&p).unwrap();
    assert!(!approval.permits());
    assert_eq!(
        approval.reply("session", "allow").unwrap().1["choiceId"],
        "no"
    );
    p["availableChoices"][1]["scope"] = "once".into();
    p["availableChoices"][1]["choiceId"] = "just".into();
    for (decision, value) in [("allow_once", "just"), ("deny", "no"), ("unknown", "no")] {
        let (approval, tool, raw) = Pending::approval(&p).unwrap();
        assert!(approval.permits());
        assert_eq!(tool, "Muse");
        assert_eq!(raw["arguments"], p["rawArgs"]);
        let (method, answer) = approval.reply("session", decision).unwrap();
        assert_eq!(method, "approval/decide");
        assert_eq!(answer["choiceId"], value);
        assert_eq!(answer["requirementId"], p["currentRequirementId"]);
    }
    p["currentRequirementId"]["approvalId"] = "old".into();
    assert!(Pending::approval(&p).is_err());
}

#[test]
fn only_labels_in_the_choice_and_count_range_are_sent() {
    let mut p = json!({"userInputId":"i","questions":[
        {"id":"q","question":"色","selection":{"mode":"multiple","minSelections":2,"maxSelections":2},
         "options":[{"label":"赤"},{"label":"白"},{"label":"青"}]}]});
    let sent = |q: &Value, a: &str| Pending::question(q).unwrap().0.reply("s", a).unwrap();
    let (method, result) = sent(&p, r#"answer:[{"selected":[0,2]}]"#);
    assert_eq!(method, "userInput/answer");
    assert_eq!(
        result["answers"][0],
        json!({"questionId":"q","selectedLabels":["赤","青"]})
    );
    for answer in [
        r#"answer:[{"selected":[0]}]"#,
        r#"answer:[{"selected":[1,1]}]"#,
        r#"answer:[{"selected":[1,9]}]"#,
        r#"answer:[{"selected":[0,1],"text":"別の指示"}]"#,
        "allow",
    ] {
        assert_eq!(sent(&p, answer).0, "userInput/cancel");
    }
    p["questions"][0]["isSecret"] = true.into();
    assert!(Pending::question(&p).is_err());
}

#[test]
fn partial_text_excludes_internal_messages_and_counts_each_child_once() {
    let mut s = stream::Stream::default();
    let mut texts = String::new();
    for (method, record) in [
        (
            "item/started",
            json!({"item":{"kind":"agentMessage","itemId":"a","text":"最"}}),
        ),
        ("item/delta", json!({"itemId":"a","delta":"初"})),
        (
            "item/delta",
            json!({"itemId":"a","field":"summary","delta":"考え"}),
        ),
        (
            "item/completed",
            json!({"item":{"kind":"reasoning","itemId":"r","text":"非公開"}}),
        ),
        (
            "item/completed",
            json!({"item":{"kind":"agentMessage","itemId":"a","text":"最初です"}}),
        ),
        (
            "item/completed",
            json!({"item":{"kind":"agentMessage","itemId":"a","text":"最初です"}}),
        ),
        (
            "item/started",
            json!({"item":{"kind":"subagent","itemId":"b","usage":{"inputTokens":1,"outputTokens":2}}}),
        ),
        (
            "item/completed",
            json!({"item":{"kind":"subagent","itemId":"b","usage":{"inputTokens":4,"outputTokens":3}}}),
        ),
        (
            "session/tokenUsage",
            json!({"usage":{"cachedTokens":7,"inputTokens":9,"outputTokens":2},"promptTokens":16,"totalTokens":18}),
        ),
    ] {
        if let Some(NormalizedEvent::AssistantText { text, .. }) =
            s.record(method, &record, "s").unwrap()
        {
            texts += &text
        }
    }
    assert_eq!(texts, "最初です");
    assert_eq!(
        s.usage().unwrap(),
        json!({"input_tokens":20,"output_tokens":5})
    );
}

/// 実際の CLI のローカル応答モード。独立した HOME の試験用環境でだけ行う。
#[tokio::test]
#[ignore = "Muse Code 本体・専用の空の試験環境が必要"]
async fn real_muse_echo() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let exe = std::env::var_os("UNICREW_TEST_MUSE_BIN").expect("試験用のCLI");
    let mut old = None;
    for round in 0..2 {
        let mut cmd = tokio::process::Command::new(&exe);
        cmd.env_clear();
        for name in [
            "PATH",
            "SystemRoot",
            "PROGRAMDATA",
            "PATHEXT",
            "COMSPEC",
            "PROGRAMFILES",
            "SystemDrive",
            "USER",
            "USERNAME",
            "TMP",
            "TEMP",
        ] {
            if let Some(value) = std::env::var_os(name) {
                cmd.env(name, value);
            }
        }
        cmd.env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("APPDATA", home.path().join("roam"))
            .env("LOCALAPPDATA", home.path().join("local"))
            .env("DO_NOT_TRACK", "1")
            .args([
                "serve",
                "--provider",
                "echo",
                "--disable-write",
                "--disable-shell",
                "--contributor-mode",
                "off",
            ])
            .current_dir(root.path())
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null());
        let setup = Setup {
            id: "qa".into(),
            root: root.path().to_owned(),
            instructions: "QA".into(),
            resume: old.clone(),
            selection: Selection::default(),
            read_only: true,
        };
        let (events, mut inbox) = mpsc::unbounded_channel();
        let mut handle = launch(setup, events, &mut cmd).unwrap();
        handle.send_user_message("QA_MUSE_ECHO").await.unwrap();
        let mut visible = String::new();
        loop {
            let event = tokio::time::timeout(Duration::from_secs(38), inbox.recv())
                .await
                .unwrap()
                .unwrap();
            match event {
                NormalizedEvent::Ready { .. } => {}
                NormalizedEvent::CliSessionId { cli_session_id, .. } => {
                    if round == 1 {
                        assert_eq!(old.as_ref(), Some(&cli_session_id))
                    }
                    old = Some(cli_session_id);
                }
                NormalizedEvent::AssistantText { text, .. } => visible += &text,
                NormalizedEvent::Result { subtype, usage, .. } => {
                    assert_eq!(subtype, "success");
                    assert!(visible.contains("QA_MUSE_ECHO") && old.is_some());
                    assert!(usage.is_some());
                    break;
                }
                NormalizedEvent::Error { message, .. } => panic!("試験で接続に失敗 {message}"),
                _ => panic!("想定外の通知"),
            }
        }
        handle.stop().await.unwrap();
    }
}
