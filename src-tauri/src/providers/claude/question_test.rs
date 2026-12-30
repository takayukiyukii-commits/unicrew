use super::*;
use serde_json::Value;
use tokio::time::{timeout, Duration};

/// 本人の月額契約でだけ、専用の一時フォルダを使い、公式 CLI で選択肢の返事を確認する。
#[tokio::test]
#[ignore]
async fn installed_cli_question() {
    let root = tempfile::Builder::new()
        .prefix("unicrew-question-")
        .tempdir()
        .unwrap();
    let mut cmd = crate::build_silent_command("claude");
    let status = cmd
        .current_dir(root.path())
        .args(["auth", "status", "--json"])
        .env_remove("ANTHROPIC_API_KEY")
        .env_remove("ANTHROPIC_AUTH_TOKEN")
        .output()
        .await
        .unwrap();
    let info: Value = serde_json::from_slice(&status.stdout).unwrap();
    assert!(
        status.status.success()
            && info["loggedIn"] == true
            && info["authMethod"] == "claude.ai"
            && info["subscriptionType"]
                .as_str()
                .is_some_and(|s| !s.is_empty())
    );
    let opts = SpawnOpts {
        session_id:"question-test".into(), workspace:Some(root.path().to_str().unwrap().into()),
        system_prompt:"This is a choice UI test. Only use AskUserQuestion once. Never use other tools. No file access, editing, shell, web or delegation.".into(),
        model:"sonnet".into(), effort:None, service_tier:None, auto_compact_window:None, wsl_distro:None,
        claude_connection:Connection::Cli, apps:None, papers:None, prompt_suggestions:false, tool_switches:Default::default(), claude_details:None,
        auth_mode:AuthMode::Subscription, api_key:None, resume_cli_session_id:None, resume_on_this_pc:false, history_on_this_pc:false,
        permission_mode:PermissionMode::Ask,
    };
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut session = Arc::new(ClaudeProvider::new())
        .spawn_session(opts, tx)
        .await
        .unwrap();
    session.send_user_message("Use the built-in AskUserQuestion tool with a single-select question about a test color. Include exactly the two labels Aqua and Amber. Do not choose yourself. After I answer, return only QA_ followed by the selected label.").await.unwrap();
    let mut output = String::new();
    let mut asked = 0;
    let mut other = false;
    let ok = timeout(Duration::from_secs(120), async {
        while let Some(event) = rx.recv().await {
            match event {
                NormalizedEvent::PermissionRequest {
                    request_id,
                    tool_name,
                    input,
                    ..
                } => {
                    let options = input["questions"][0]["options"].as_array();
                    let picked = options
                        .filter(|v| v.len() == 2)
                        .and_then(|v| v.iter().position(|choice| choice["label"] == "Amber"));
                    let decision =
                        if tool_name == "AskUserQuestion" && asked == 0 && picked.is_some() {
                            asked += 1;
                            format!("answer:{}", serde_json::json!([{"selected":[picked]}]))
                        } else {
                            other = true;
                            "deny".to_owned()
                        };
                    session
                        .send_permission_response(&request_id, &decision)
                        .await
                        .unwrap();
                }
                NormalizedEvent::ToolUse { tool_name, .. } => {
                    other |= tool_name != "AskUserQuestion"
                }
                NormalizedEvent::AssistantText { text, .. } => output.push_str(&text),
                NormalizedEvent::Result { subtype, .. } => return subtype == "success",
                NormalizedEvent::Error { .. } => return false,
                _ => {}
            }
        }
        false
    })
    .await;
    session.stop().await.unwrap();
    let accurate = output.trim_end().ends_with("QA_Amber");
    let files = std::fs::read_dir(root.path()).unwrap().count();
    eprintln!(
        "question={} other={} correct={} files={} ok={}",
        asked,
        other,
        accurate,
        files,
        matches!(ok, Ok(true))
    );
    assert!(matches!(ok, Ok(true)) && asked == 1 && !other && accurate && files == 0);
}
