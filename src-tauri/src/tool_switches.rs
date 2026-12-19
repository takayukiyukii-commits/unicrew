//! 指定した接続だけに渡す。CLI の設定ファイルを書き換えず、既存の禁止を解除しない。
// T3 Code 64fe9a63 ClaudeAdapterV2.ts / CodexAdapterV2.ts のスキル無効化を CLI に合わせた。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use tokio::process::Command;

pub(crate) const UNAVAILABLE: &str = "AGENT_TOOLS_UNAVAILABLE";
pub(crate) const INVALID: &str = "AGENT_TOOLS_INVALID";

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Switches {
    disabled_skills: Vec<String>,
    disabled_mcp: Vec<String>,
    extra_mcp: Vec<crate::mcp_extra::Extra>,
    confirm_in_japanese: bool,
    conversation_tools: bool,
    /// 会話の道具に設定を読む・変える道具を足す（追補630）。conversation_tools と一緒のときだけ。
    settings_tools: bool,
    /// 手動の主会話で、毎回の確認が必要な操作を検索できる。
    workspace_tools: bool,
    tool_groups: Vec<crate::local_tools::ToolGroup>,
    #[serde(skip)]
    local: Option<crate::local_tools::Bridge>,
}

pub(super) fn valid_skill(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with(['.', ':'])
        && !name.ends_with(['.', ':'])
        && !matches!(
            name.to_ascii_lowercase().as_str(),
            "constructor" | "__proto__" | "prototype"
        )
        && !name.contains("::")
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || "._-:".contains(c))
}

fn supports(provider: &str, version: (u64, u64, u64), settings: bool) -> bool {
    match provider {
        "claude" => version.0 == 2 && version >= (2, 1, 346) && settings,
        "codex" => version.0 == 0 && version >= (0, 177, 3),
        _ => false,
    }
}

impl Switches {
    pub(crate) fn empty(&self) -> bool {
        !self.conversation_tools
            && !self.settings_tools
            && !self.workspace_tools
            && self.tool_groups.is_empty()
            && self.disabled_skills.is_empty()
            && self.disabled_mcp.is_empty()
            && self.extra_mcp.is_empty()
    }

    pub(crate) fn validate(&self, provider: &str) -> Result<(), String> {
        if self.empty() {
            return Ok(());
        }
        if self.conversation_tools
            && self
                .disabled_mcp
                .iter()
                .any(|n| n.eq_ignore_ascii_case(crate::local_tools::SERVER))
        {
            return Err(crate::local_tools::FAILED.into());
        }
        if (self.settings_tools || self.workspace_tools || !self.tool_groups.is_empty()) && !self.conversation_tools {
            return Err(INVALID.into());
        }
        if self.tool_groups.iter().collect::<HashSet<_>>().len() != self.tool_groups.len() {
            return Err(INVALID.into());
        }
        crate::mcp_extra::validate(&self.extra_mcp, &self.disabled_mcp)?;
        let mut unique = HashSet::new();
        let mut names = HashSet::new();
        if !matches!(provider, "claude" | "codex")
            || self.disabled_mcp.len() > 32
            || self.disabled_mcp.iter().map(String::len).sum::<usize>() > 1024
            || !self
                .disabled_mcp
                .iter()
                .all(|name| crate::mcp_names::valid(provider, name) && names.insert(name))
            || self.disabled_skills.len() > 64
            || self.disabled_skills.iter().map(String::len).sum::<usize>() > 2048
            || !self
                .disabled_skills
                .iter()
                .all(|s| valid_skill(s) && unique.insert(s.to_lowercase()))
        {
            return Err(INVALID.into());
        }
        Ok(())
    }

    // Codex は一通ごとに CLI が起動し直す。対応しない版に替わったら設定を落として続けない。
    pub(crate) async fn check_cli(&self, provider: &str) -> Result<(), String> {
        if self.empty() {
            return Ok(());
        }
        self.validate(provider)?;
        let probe = crate::model_catalog::probe;
        let bytes = probe(provider, &["--version"])
            .await
            .map_err(|_| UNAVAILABLE)?;
        let raw = crate::extract_semver(&String::from_utf8_lossy(&bytes)).ok_or(UNAVAILABLE)?;
        let settings = if provider == "claude" {
            let help = probe(provider, &["--help"])
                .await
                .map_err(|_| UNAVAILABLE)?;
            let help = String::from_utf8_lossy(&help);
            let has = |flag| {
                help.lines()
                    .any(|line| line.split_ascii_whitespace().next() == Some(flag))
            };
            has("--settings")
                && ((!self.conversation_tools && self.extra_mcp.is_empty()) || has("--mcp-config"))
        } else {
            false
        };
        if !supports(provider, crate::parse_semver(&raw), settings) {
            return Err(UNAVAILABLE.into());
        }
        Ok(())
    }

    pub(crate) async fn approve_mcp(
        &self,
        window: &tauri::WebviewWindow,
        provider: &str,
        workspace: Option<&str>,
    ) -> Result<(), String> {
        crate::mcp_extra::approve(
            &self.extra_mcp,
            window,
            provider,
            workspace,
            self.confirm_in_japanese,
        )
        .await
    }

    pub(crate) async fn attach_local(
        &mut self,
        window: &tauri::WebviewWindow,
        session: &str,
        provider: &str,
        workspace: Option<&str>,
        working: std::sync::Arc<std::sync::atomic::AtomicBool>,
    ) -> Result<Option<crate::local_tools::Bridge>, String> {
        if !self.conversation_tools {
            return Ok(None);
        }
        let names =
            crate::mcp_names::agent_mcp_names(provider.into(), workspace.map(str::to_owned))
                .await?;
        self.check_local_name(&names)?;
        let local = crate::local_tools::Bridge::new(window, session, working, self.settings_tools, self.workspace_tools, self.tool_groups.clone());
        self.local = Some(local.clone());
        Ok(Some(local))
    }

    fn check_local_name(&self, names: &crate::mcp_names::Names) -> Result<(), String> {
        if self.conversation_tools && (names.partial || names.conflicts(crate::local_tools::SERVER))
        {
            return Err(crate::local_tools::FAILED.into());
        }
        Ok(())
    }

    pub(crate) fn claude_servers(&self, cmd: &mut Command) -> Result<(), String> {
        let local = if self.conversation_tools {
            Some(
                self.local
                    .as_ref()
                    .ok_or(crate::local_tools::FAILED)?
                    .claude_entry(cmd)?,
            )
        } else {
            None
        };
        crate::mcp_extra::claude_args(cmd, &self.extra_mcp, local);
        Ok(())
    }

    pub(crate) fn claude_settings(&self, cmd: &mut Command, thinking: Option<bool>) {
        // --settings を2回並べると、後から渡した指定で前の値を消してしまう。
        let mut settings = Map::new();
        if let Some(on) = thinking {
            settings.insert("alwaysThinkingEnabled".into(), json!(on));
        }
        if !self.disabled_skills.is_empty() {
            let skills = self
                .disabled_skills
                .iter()
                .map(|s| (s.clone(), json!("off")))
                .collect();
            settings.insert("skillOverrides".into(), Value::Object(skills));
        }
        if !self.disabled_mcp.is_empty() {
            let entries = self
                .disabled_mcp
                .iter()
                .map(|name| json!({"serverName":name}))
                .collect();
            settings.insert("deniedMcpServers".into(), Value::Array(entries));
        }
        if !settings.is_empty() {
            cmd.arg("--settings")
                .arg(Value::Object(settings).to_string());
        }
    }

    // Codex は定義のない名前に enabled だけを渡すと起動できない。
    // T3 Code 64fe9a63 CodexAdapterV2.ts と同じく、現にある名前との共通部分を使う。
    fn codex_names(
        &self,
        cmd: &mut Command,
        names: &crate::mcp_names::Names,
    ) -> Result<(), String> {
        for name in &self.disabled_mcp {
            if names.contains(name) {
                cmd.arg("-c")
                    .arg(format!("mcp_servers.{name}.enabled=false"));
            } else if names.partial {
                return Err("MCP_NAMES_FAILED".into());
            }
        }
        Ok(())
    }

    pub(crate) async fn codex_servers(
        &self,
        cmd: &mut Command,
        workspace: Option<&str>,
    ) -> Result<(), String> {
        if !self.conversation_tools && self.disabled_mcp.is_empty() && self.extra_mcp.is_empty() {
            return Ok(());
        }
        let names =
            crate::mcp_names::agent_mcp_names("codex".into(), workspace.map(str::to_owned)).await?;
        crate::mcp_extra::check_taken(&self.extra_mcp, &names)?;
        self.check_local_name(&names)?;
        if self.conversation_tools {
            self.local
                .as_ref()
                .ok_or(crate::local_tools::FAILED)?
                .codex_arg(cmd)?;
        }
        crate::mcp_extra::codex_args(cmd, &self.extra_mcp);
        self.codex_names(cmd, &names)
    }
    pub(crate) fn codex_settings(&self, cmd: &mut Command) {
        if !self.disabled_skills.is_empty() {
            // シェルの文字や引用符を含まない名前だけ。TOML の文字列リテラルで名前単位に指定する。
            let mut rules = String::from("skills.config=[");
            for name in &self.disabled_skills {
                rules.push_str(&format!("{{name='{name}',enabled=false}},"));
            }
            rules.push(']');
            cmd.arg("-c").arg(rules);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(cmd: &Command) -> Vec<String> {
        cmd.as_std()
            .get_args()
            .map(|s| s.to_str().unwrap().to_owned())
            .collect()
    }
    fn two() -> Switches {
        Switches {
            disabled_skills: vec!["guide".into(), "調査:notes".into()],
            ..Default::default()
        }
    }

    #[test]
    fn only_disable_existing_codex_servers_and_keep_other_settings() {
        let mut flags = two();
        flags.disabled_mcp = vec!["keep-out".into(), "missing".into()];
        flags.validate("codex").unwrap();
        let mut list = crate::mcp_names::Names::default();
        list.add("codex", "keep-out".into(), false, false);
        list.add("codex", "stay".into(), false, false);
        let mut cmd = Command::new("codex");
        flags.codex_names(&mut cmd, &list).unwrap();
        assert_eq!(args(&cmd), vec!["-c", "mcp_servers.keep-out.enabled=false"]);
        list.partial = true;
        assert!(flags.codex_names(&mut cmd, &list).is_err());

        let mut cmd = Command::new("claude");
        flags.claude_settings(&mut cmd, Some(true));
        let values = args(&cmd);
        assert_eq!(values.len(), 2);
        let settings: Value = serde_json::from_str(&values[1]).unwrap();
        assert_eq!(
            settings["deniedMcpServers"],
            json!([{"serverName":"keep-out"},{"serverName":"missing"}])
        );
        assert_eq!(settings["skillOverrides"]["guide"], "off");
        assert_eq!(settings["alwaysThinkingEnabled"], true);
        for name in [
            "",
            "bad.option",
            "bad name",
            "x=y",
            "a'",
            "a\n",
            "a/",
            "__proto__",
        ] {
            flags.disabled_mcp = vec![name.into()];
            assert!(flags.validate("codex").is_err());
        }
        flags.disabled_mcp = vec!["dup".into(), "dup".into()];
        assert!(flags.validate("claude").is_err());
    }

    #[test]
    fn settings_tools_need_chat_tools() {
        let mut switches = Switches {
            settings_tools: true,
            ..Default::default()
        };
        assert!(!switches.empty());
        assert!(switches.validate("claude").is_err());
        switches.conversation_tools = true;
        switches.validate("claude").unwrap();
        let parsed: Switches =
            serde_json::from_value(json!({"conversation_tools":true,"settings_tools":true})).unwrap();
        assert!(parsed.settings_tools);
        assert!(!parsed.workspace_tools);
        let mut workspace = Switches { workspace_tools: true, ..Default::default() };
        assert!(!workspace.empty());
        assert!(workspace.validate("codex").is_err());
        workspace.conversation_tools = true;
        workspace.validate("codex").unwrap();
    }

    #[test]
    fn chat_tools_require_opt_in_and_keep_cli_servers_separate() {
        let mut switches = Switches::default();
        assert!(switches.empty());
        let mut cmd = Command::new("claude");
        switches.claude_servers(&mut cmd).unwrap();
        assert!(args(&cmd).is_empty());
        assert!(cmd.as_std().get_envs().next().is_none());
        switches.conversation_tools = true;
        assert!(!switches.empty());
        assert!(switches.validate("gemini").is_err());
        switches.validate("claude").unwrap();
        switches.validate("codex").unwrap();
        assert!(switches.claude_servers(&mut cmd).is_err());
        let mut names = crate::mcp_names::Names::default();
        switches.check_local_name(&names).unwrap();
        names.add("codex", "UNICREW-CHAT".into(), true, true);
        assert!(switches.check_local_name(&names).is_err());
        switches.disabled_mcp = vec![crate::local_tools::SERVER.into()];
        assert!(switches.validate("claude").is_err());
    }

    #[test]
    fn supports_only_checked_cli_families() {
        assert!(supports("codex", (0, 177, 3), false));
        assert!(supports("claude", (2, 1, 346), true));
        assert!(!supports("claude", (2, 1, 346), false));
        assert!(!supports("claude", (2, 1, 345), true));
        assert!(!supports("codex", (0, 177, 2), true));
        assert!(!supports("codex-acp", (0, 177, 3), true));
        assert!(!supports("codex", (1, 0, 0), true));
    }

    #[test]
    fn rejects_unbounded_repeated_and_malformed_names() {
        for bad in [
            "",
            " x",
            "__proto__",
            "PROTOTYPE",
            "constructor",
            "a b",
            "x\nx",
            "中\u{200b}文",
            "$a",
            "..",
            "'",
            "%X%",
            "x,enabled=true",
            "a::a",
            "x/a",
            "x\\a",
            "a\u{0301}",
        ] {
            let s = Switches {
                disabled_skills: vec![bad.into()],
                ..Default::default()
            };
            assert!(s.validate("claude").is_err(), "{bad}");
        }
        for disabled_skills in [
            vec!["One".into(), "one".into()],
            vec!["a".repeat(129)],
            (0..65).map(|i| format!("a{i}")).collect(),
            (0..64).map(|i| format!("{}-{i}", "a".repeat(40))).collect(),
        ] {
            assert!(Switches {
                disabled_skills,
                ..Default::default()
            }
            .validate("codex")
            .is_err());
        }
        assert!(two().validate("codex").is_ok());
        assert!(two().validate("claude").is_ok());
        assert!(two().validate("gemini").is_err());
        assert!(serde_json::from_value::<Switches>(json!({"other":true})).is_err());
        assert!(Switches::default().validate("gemini").is_ok());
    }

    #[test]
    fn combines_claude_settings_and_preserves_toml_literal_names() {
        let mut cmd = Command::new("claude");
        Switches::default().claude_settings(&mut cmd, None);
        assert!(args(&cmd).is_empty());
        two().claude_settings(&mut cmd, Some(false));
        let a = args(&cmd);
        assert_eq!(a.len(), 2);
        assert_eq!(a[0], "--settings");
        assert_eq!(
            serde_json::from_str::<Value>(&a[1]).unwrap(),
            json!({"alwaysThinkingEnabled":false,"skillOverrides":{"guide":"off","調査:notes":"off"}})
        );
        for resume in [false, true] {
            let mut cmd = Command::new("codex");
            Switches::default().codex_settings(&mut cmd);
            assert!(args(&cmd).is_empty());
            two().codex_settings(&mut cmd);
            cmd.arg("exec");
            if resume {
                cmd.args(["resume", "abc"]);
            }
            cmd.arg("-");
            let a = args(&cmd);
            assert_eq!(a[0], "-c");
            assert_eq!(a[2], "exec");
            assert_eq!(a.last().unwrap(), "-");
            let data: toml::Value = toml::from_str(&a[1]).unwrap();
            assert_eq!(data["skills"]["config"].as_array().unwrap().len(), 2);
            assert_eq!(
                data["skills"]["config"][1]["name"].as_str(),
                Some("調査:notes")
            );
            assert_eq!(
                data["skills"]["config"][0]["enabled"].as_bool(),
                Some(false)
            );
        }
    }
}
