use super::*;
use serde_json::Value;
use tokio::time::{timeout, Duration};

/// 本人の月額契約でだけ、専用の一時フォルダを使い、公式 CLI で計画の入口を確認する。
#[tokio::test]
#[ignore]
async fn installed_cli_plan() {
    let root = tempfile::Builder::new()
        .prefix("unicrew-plan-")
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
    let sample = format!("UCPLAN-{}", std::process::id());
    std::fs::write(root.path().join("input.txt"), &sample).unwrap();
    let opts = SpawnOpts {
        session_id:"plan-test".into(), workspace:Some(root.path().to_str().unwrap().into()),
        system_prompt:"The only task is a plan. No editing, coding, network or delegation. Use Read only for input.txt in this workspace.".into(),
        model:"sonnet".into(), effort:None, service_tier:None, auto_compact_window:None, wsl_distro:None,
        claude_connection:Connection::Cli, apps:None, papers:None, prompt_suggestions:false, tool_switches:Default::default(), claude_details:None,
        auth_mode:AuthMode::Subscription, api_key:None, resume_cli_session_id:None, resume_on_this_pc:false, history_on_this_pc:false,
        permission_mode:PermissionMode::Plan,
    };
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut session = Arc::new(ClaudeProvider::new())
        .spawn_session(opts, tx)
        .await
        .unwrap();
    session.send_user_message("Read input.txt once, then reply with its exact value and a single sentence proposing a review plan. No other tools. Stay in plan mode.").await.unwrap();
    let mut output = String::new();
    let mut read = false;
    let mut other = false;
    let ok = timeout(Duration::from_secs(150), async {
        while let Some(ev) = rx.recv().await {
            match ev {
                NormalizedEvent::PermissionRequest {
                    request_id,
                    tool_name,
                    input,
                    ..
                } => {
                    let approved = tool_name == "Read"
                        && input["file_path"].as_str().is_some_and(|p| {
                            p == "input.txt"
                                || std::path::Path::new(p) == root.path().join("input.txt")
                        });
                    session
                        .send_permission_response(
                            &request_id,
                            if approved { "allow_once" } else { "deny" },
                        )
                        .await
                        .unwrap();
                }
                NormalizedEvent::ToolUse { tool_name, .. } => {
                    if tool_name == "Read" {
                        read = true
                    } else {
                        other = true
                    }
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
    let files = std::fs::read_dir(root.path()).unwrap().count();
    let accurate = output.contains(&sample);
    eprintln!("計画の読み取り {read}、識別子一致 {accurate}、他の道具 {other}、ファイル数 {files}");
    assert!(matches!(ok, Ok(true)) && read && !other && accurate && files == 1);
    assert_eq!(
        std::fs::read_to_string(root.path().join("input.txt")).unwrap(),
        sample
    );
}
