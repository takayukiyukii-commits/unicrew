//! scripts/verify_external_mcp.py が用意した一時サーバーと各社の公式CLIで検査する。
use crate::providers::{
    claude::ClaudeProvider,
    claude_sdk::Connection,
    codex::CodexProvider,
    types::{AuthMode, NormalizedEvent as Event, PermissionMode, SpawnOpts},
    CliProvider,
};
use serde_json::json;
use std::{path::PathBuf, sync::Arc, time::Duration};
use tokio::sync::mpsc::unbounded_channel;

#[tokio::test]
#[ignore]
async fn call_local_sample() {
    let binary = PathBuf::from(std::env::var_os("UNICREW_TEST_ECHO").unwrap());
    assert!(binary.is_absolute() && binary.is_file());
    assert_eq!(binary.file_stem().unwrap(), "uc_test_echo");
    let proof = binary.with_extension("proof");
    assert!(!proof.exists());
    let root = tempfile::Builder::new()
        .prefix("unicrew-check-")
        .tempdir()
        .unwrap();
    let id = std::env::var("UNICREW_TEST_PROVIDER").unwrap();
    let form = binary.with_extension("ask").is_file();
    let bridge=std::env::var("UNICREW_TEST_BRIDGE").as_deref()==Ok("1");
    if bridge {
        assert_eq!(id,"claude");
        crate::providers::claude_sdk::set_resource_dir(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).to_path_buf());
    }
    let provider: Arc<dyn CliProvider> = match id.as_str() {
        "codex" => Arc::new(CodexProvider::new()),
        "claude" => Arc::new(ClaudeProvider::new()),
        _ => panic!(),
    };
    let switches: crate::tool_switches::Switches = serde_json::from_value(json!({
        "extra_mcp":[{"kind":"stdio","name":"uc-all-proof","value":binary}]
    }))
    .unwrap();
    switches.validate(&id).unwrap();
    let (events, mut rx) = unbounded_channel();
    let opts = SpawnOpts {
        session_id: "qa".into(),
        workspace: Some(root.path().to_str().unwrap().into()),
        system_prompt: "Isolated test. Only use the uc-all-proof server's read_sample tool once. No shell, file access, links or other servers.".into(),
        model: if id=="codex" { "gpt-6.3-astra" } else { "sonnet" }.into(),
        effort: (id=="codex").then(|| "low".to_string()), service_tier: None,
        auto_compact_window: None, wsl_distro: None, claude_connection: if bridge { Connection::Sdk } else { Connection::Cli }, apps: None, papers: None,
        prompt_suggestions: false, tool_switches: switches, claude_details: None,
        auth_mode: AuthMode::Subscription, api_key: None, resume_cli_session_id: None,
        resume_on_this_pc: false, history_on_this_pc: false, permission_mode: PermissionMode::Ask,
    };
    let mut agent = provider.spawn_session(opts, events).await.unwrap();
    let start = std::time::Instant::now();
    agent.send_user_message("Call the MCP tool read_sample from uc-all-proof once with n=7. If deferred, search for that exact tool. Respond only with the returned QA_ECHO text. No other tasks. If unavailable respond NONE.").await.unwrap();
    if bridge {
        let status=crate::providers::claude_sdk::claude_connection_status().await;
        assert_eq!(json!(status)["last"],"sdk");
    }
    let mut decisions=0;
    let mut requests = 0;
    let mut calls = 0;
    let mut reply = String::new();
    let mut progress = false;
    let mut usage = false;
    let run = tokio::time::timeout(Duration::from_secs(180), async {
        while let Some(event) = rx.recv().await {
            match event {
                Event::PermissionRequest {
                    request_id,
                    tool_name,
                    input,
                    ..
                } => {
                    if form && decisions==0 && tool_name=="AskUserQuestion" && input["mcpForm"]==true &&
                        input["questions"][0]["header"]=="MCP · uc-all-proof" &&
                        input["questions"][0]["question"]=="QA single review\nRead the example?" &&
                        input["questions"][0]["options"][1]["description"]=="Only once" {
                        decisions+=1;
                        agent.send_permission_response(&request_id,r#"answer:[{"selected":[1]}]"#).await.unwrap();
                        continue;
                    }
                    let expected = tool_name.ends_with("__read_sample")
                        && tool_name.contains("uc-all-proof")
                        && input == json!({"n":7})
                        && requests == 0;
                    if expected {
                        requests += 1;
                    }
                    agent
                        .send_permission_response(
                            &request_id,
                            if expected { "allow_once" } else { "deny" },
                        )
                        .await
                        .unwrap();
                }
                Event::ToolUse { tool_name, .. } if tool_name.ends_with("read_sample") => {
                    calls += 1;
                    // 先に表示された「これから調べます」等の進捗とは分けて照合する。
                    progress |= !reply.trim().is_empty();
                    reply.clear();
                }
                Event::AssistantText { text, .. } => reply.push_str(&text),
                Event::Result {
                    subtype,
                    usage: used,
                    ..
                } => {
                    usage = used.is_some();
                    return subtype == "success";
                }
                Event::Error { .. } => return false,
                _ => {}
            }
        }
        false
    })
    .await;
    agent.stop().await.unwrap();
    let exact = std::fs::read_to_string(&proof).is_ok_and(|s| !s.is_empty() && reply.trim() == s);
    eprintln!(
        "呼出前の説明 {progress}、その後の文字数 {}、検査文字列の有無 {}",
        reply.chars().count(),
        reply.contains("QA_ECHO_")
    );
    eprintln!(
        "{}: 呼び出し {}、許可 {}、実行 {}、回答一致 {}、使用量 {}、所要 {}ms",
        id,
        calls,
        requests,
        proof.exists(),
        exact,
        usage,
        start.elapsed().as_millis()
    );
    eprintln!("確認回答 {decisions}、確認拒否 {}、つなぎ役 {bridge}",binary.with_extension("refused").exists());
    assert_eq!(decisions, usize::from(form));
    assert!(matches!(run, Ok(true)) && exact && calls == 1);
}
