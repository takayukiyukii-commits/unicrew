//! Claude Code の文脈上限と Thinking。自動短縮のタイミングと推論の強さは別の設定。
//! https://code.claude.com/docs/en/model-config と settings-reference の alwaysThinkingEnabled。
use serde::{Deserialize, Serialize};
use tokio::process::Command;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
pub(crate) enum Context {
    #[serde(rename = "200k")]
    Standard,
    #[serde(rename = "1m")]
    Extended,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Details {
    context_window: Option<Context>,
    thinking: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Support {
    one_million: bool,
    thinking: bool,
    ultrathink: bool,
}

// 環境で止めている機能は候補から外す。値そのものは画面に渡さない。
fn disabled(key: &str) -> bool {
    std::env::var_os(key).is_some_and(|value| !value.is_empty() && value != "0")
}

pub(crate) fn support(version: (u64, u64, u64), help: &str) -> Option<Support> {
    let flag = |name| {
        help.lines()
            .any(|line| line.split_ascii_whitespace().next() == Some(name))
    };
    if version.0 != 2 || version < (2, 1, 346) || !flag("--model") {
        return None;
    }
    Some(Support {
        one_million: !disabled("CLAUDE_CODE_DISABLE_1M_CONTEXT"),
        thinking: flag("--settings"),
        ultrathink: !disabled("CLAUDE_CODE_DISABLE_ULTRATHINK"),
    })
}

impl Details {
    // 一覧への掲載と利用者が追加したIDの一致は model_catalog::validate でも確かめる。
    pub(crate) fn allowed(self, model: &str, support: Option<&Support>) -> bool {
        let Some(caps) = support else {
            return false;
        };
        let native = matches!(
            model,
            "claude-opus-5-5"
                | "claude-sonnet-5-5"
                | "claude-haiku-5-5"
                | "claude-fable-5-2"
                | "claude-opus-5"
                | "claude-sonnet-5"
        );
        let toggle = matches!(
            model,
            "claude-opus-5" | "claude-sonnet-5" | "claude-haiku-4-5"
        );
        (self.context_window.is_some() || self.thinking.is_some())
            && self
                .context_window
                .is_none_or(|size| native && (size == Context::Standard || caps.one_million))
            && (self.thinking.is_none() || (toggle && caps.thinking))
    }

    pub(crate) fn apply(self, cmd: &mut Command, switches: &crate::tool_switches::Switches) {
        // 1M が標準の版には [1m] を付けない。CLI の設定ファイルや他のプロセスは変えない。
        if let Some(size) = self.context_window {
            cmd.env(
                "CLAUDE_CODE_DISABLE_1M_CONTEXT",
                if size == Context::Standard { "1" } else { "0" },
            );
        }
        switches.claude_settings(cmd, self.thinking);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn caps() -> Support {
        Support {
            one_million: true,
            thinking: true,
            ultrathink: true,
        }
    }

    #[test]
    fn rejects_unknown_data_and_cli_without_support() {
        for raw in [
            r#"{"context_window":"400k"}"#,
            r#"{"thinking":"false"}"#,
            r#"{"settings":{},"thinking":true}"#,
        ] {
            assert!(serde_json::from_str::<Details>(raw).is_err());
        }
        assert!(support((2, 1, 345), "--model\n--settings").is_none());
        assert!(support((3, 0, 0), "--model\n--settings").is_none());
        assert!(support((2, 1, 346), "--model-name").is_none());
        assert!(
            !support((2, 1, 346), "--model\n--settings-file")
                .unwrap()
                .thinking
        );
        assert!(
            support((2, 1, 346), " --model <id>\n  --settings <file-or-json>")
                .unwrap()
                .thinking
        );
        let empty = Details {
            context_window: None,
            thinking: None,
        };
        assert!(!empty.allowed("claude-opus-5-5", Some(&caps())));
        let large = Details {
            context_window: Some(Context::Extended),
            thinking: None,
        };
        assert!(!large.allowed("claude-opus-5-5", None));
        assert!(!large.allowed(
            "claude-opus-5-5",
            Some(&Support {
                one_million: false,
                ..caps()
            })
        ));
        for id in [
            "sonnet",
            "gpt-5.5",
            "claude-demo",
            "claude-haiku-4-5",
            "vendor/claude-opus-5-5",
        ] {
            assert!(!large.allowed(id, Some(&caps())));
        }
    }

    #[test]
    fn fixed_thinking_and_native_windows_apply_to_both_start_and_resume() {
        for size in [Context::Standard, Context::Extended] {
            let choice = Details {
                context_window: Some(size),
                thinking: None,
            };
            for id in [
                "claude-opus-5-5",
                "claude-sonnet-5-5",
                "claude-haiku-5-5",
                "claude-fable-5-2",
            ] {
                assert!(choice.allowed(id, Some(&caps())));
                assert!(!Details {
                    thinking: Some(false),
                    ..choice
                }
                .allowed(id, Some(&caps())));
                for resume in [true, false] {
                    let mut cmd = Command::new("claude");
                    if resume {
                        cmd.args(["--resume", "same"]);
                    }
                    crate::model_catalog::set_claude_model(&mut cmd, id, Some("max"));
                    crate::model_catalog::set_claude_window(&mut cmd, Some("150000"));
                    choice.apply(&mut cmd, &Default::default());
                    let args: Vec<_> = cmd
                        .as_std()
                        .get_args()
                        .map(|a| a.to_string_lossy().into_owned())
                        .collect();
                    assert_eq!(args.contains(&"--resume".to_string()), resume);
                    assert!(args.ends_with(&[
                        "--model".into(),
                        id.into(),
                        "--effort".into(),
                        "max".into(),
                        "--autocompact".into(),
                        "150000".into()
                    ]));
                    let value = cmd
                        .as_std()
                        .get_envs()
                        .find(|(k, _)| *k == "CLAUDE_CODE_DISABLE_1M_CONTEXT")
                        .unwrap()
                        .1
                        .unwrap();
                    assert_eq!(value, if size == Context::Standard { "1" } else { "0" });
                }
            }
        }
    }

    #[test]
    fn only_exact_legacy_models_get_a_thinking_switch() {
        for enabled in [false, true] {
            let choice = Details {
                context_window: None,
                thinking: Some(enabled),
            };
            for id in ["claude-opus-5", "claude-sonnet-5", "claude-haiku-4-5"] {
                assert!(choice.allowed(id, Some(&caps())));
                assert!(!choice.allowed(
                    id,
                    Some(&Support {
                        thinking: false,
                        ..caps()
                    })
                ));
            }
            for id in [
                "claude-opus-5-5",
                "claude-fable-5-2",
                "claude-opus-5-x",
                "vendor/claude-opus-5",
                "opus",
            ] {
                assert!(!choice.allowed(id, Some(&caps())));
            }
            let mut cmd = Command::new("claude");
            choice.apply(&mut cmd, &Default::default());
            let args: Vec<_> = cmd.as_std().get_args().collect();
            assert_eq!(args.len(), 2);
            assert_eq!(args[0], "--settings");
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(args[1].to_str().unwrap()).unwrap(),
                serde_json::json!({"alwaysThinkingEnabled":enabled})
            );
            assert_eq!(cmd.as_std().get_envs().count(), 0);
        }
    }
}
