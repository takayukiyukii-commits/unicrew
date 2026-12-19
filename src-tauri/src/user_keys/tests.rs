use super::*;

#[test]
fn address_is_for_one_field_without_flags_or_templates() {
    for address in [
        "op://Workspace/Writer/API key",
        "op://Private/Agent/Service/API_Key",
    ] {
        assert!(Slot::Openai.accepts(address));
        assert_eq!(registration(Some(address)), Registration::Vault);
    }
    for bad in [
        "op://a/b",
        "op://a/b/c/d/e",
        "op://a/b/",
        "op:///a/b",
        "op://a/../b",
        "op://a/b/c?attribute=otp",
        "op://a/b/c\n",
        "op://a/b/c}} {{op://a/x/y",
        "op://a/b/c#token",
        "op://a/b/c$ENV",
        "op://a/b/ c",
        "https://example.invalid",
    ] {
        assert!(!Slot::Anthropic.accepts(bad));
    }
    assert_eq!(registration(None), Registration::Empty);
    let item = String::from("private-example");
    let result = serde_json::to_string(&registration(Some(&item))).unwrap();
    assert_eq!(result, "\"device\"");
    assert!(!result.contains(&item));
}

#[test]
fn assigned_service_and_api_use_only() {
    let suffix = "x".repeat(40);
    for prefix in ["AIza", "AQ."] {
        let example = format!("{prefix}{suffix}");
        assert!(Slot::Gemini.valid(&example));
        assert!(!Slot::Openai.valid(&example));
        assert!(!Slot::Gemini.valid(&format!("{example} next")));
    }
    for prefix in ["Bearer ", "ya29.", "AQ-", "sk-proj-"] {
        assert!(!Slot::Gemini.valid(&format!("{prefix}{suffix}")));
    }
    let claude = format!("sk-ant-api{suffix}");
    let project = format!("sk-proj-{suffix}");
    assert!(Slot::Anthropic.valid(&claude) && Slot::Openai.valid(&project));
    assert!(!Slot::Anthropic.valid(&project) && !Slot::Openai.valid(&claude));
    for invalid in [
        &format!("sk-ant-oat-{suffix}"),
        &format!("sk-admin-{suffix}"),
        &format!("{project}\r\n"),
        &format!("Bearer {suffix}"),
        &format!("op://a/b/{suffix}"),
    ] {
        assert!(!Slot::Openai.valid(invalid) && !Slot::Anthropic.valid(invalid));
    }
}

#[tokio::test]
async fn reference_over_stdin_only_and_reject_any_extra_output() {
    // 保管庫を使わず、子プロセスとの受け渡しを同じ標準入出力で検査する。
    for kind in ["ok", "wrong", "mixed", "failed", "oversized"] {
        let mut command = crate::build_silent_command("node");
        command.arg("-e").arg(r#"
            const fs=require('node:fs'), mode=process.argv[1];
            if(process.argv.length!==2||fs.readFileSync(0,'utf8')!=='{{ op://Unit/Example/Key }}') process.exit(2);
            const body=(mode==='wrong'?'sk-ant-api':'sk-proj-')+'x'.repeat(mode==='oversized'?900:40);
            process.stderr.write('ignored');
            process.stdout.write((mode==='mixed'?'data\n':'')+body+'\n');
            if(mode==='failed')process.exitCode=1;
        "#).arg(kind);
        let result = fetch(Slot::Openai, "op://Unit/Example/Key", command).await;
        if kind == "ok" {
            assert!(result.is_ok_and(|value| value.len() == 48));
        } else {
            assert!(result.is_err_and(|message| message == KEY_ERROR));
        }
    }
}
