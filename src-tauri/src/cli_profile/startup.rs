//! 接続ごとの会話用の引数と環境変数。文字列をコマンドに組み立てず、確認した選択肢だけを渡す。
//! ログイン、モデル照会、別の接続、ツールの登録、アプリ自体の環境は変更しない。
use super::{Command, SELECTED};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum OptionId {
    NoChrome,
    NoTelemetry,
    NoAutoUpdate,
    NoSearch,
    NoAnalytics,
    NoGitLocks,
    NoGitPrompt,
}

impl OptionId {
    fn allowed(self, provider: &str) -> bool {
        match self {
            Self::NoChrome | Self::NoTelemetry | Self::NoAutoUpdate => provider == "claude",
            Self::NoSearch | Self::NoAnalytics => provider == "codex",
            Self::NoGitLocks | Self::NoGitPrompt => matches!(provider, "codex" | "claude"),
        }
    }

    fn setting(self) -> (&'static str, &'static str) {
        match self {
            Self::NoChrome => ("--no-chrome", ""),
            Self::NoTelemetry => ("DISABLE_TELEMETRY", "1"),
            Self::NoAutoUpdate => ("DISABLE_AUTOUPDATER", "1"),
            Self::NoSearch => ("-c", "web_search=\"disabled\""),
            Self::NoAnalytics => ("-c", "analytics.enabled=false"),
            Self::NoGitLocks => ("GIT_OPTIONAL_LOCKS", "0"),
            Self::NoGitPrompt => ("GIT_TERMINAL_PROMPT", "0"),
        }
    }
}

pub(super) fn valid(provider: &str, selected: &[OptionId]) -> bool {
    selected.len() <= 5
        && selected
            .iter()
            .enumerate()
            .all(|(i, mode)| mode.allowed(provider) && !selected[..i].contains(mode))
}

pub(super) fn describe(selected: &[OptionId]) -> String {
    let mut text = String::new();
    for id in selected {
        let (key, value) = id.setting();
        text.push('\n');
        text.push_str(key);
        if !value.is_empty() {
            text.push(if key.starts_with('-') { ' ' } else { '=' });
            text.push_str(value);
        }
    }
    text
}

pub(crate) fn conversation(provider: &str, command: &mut Command) {
    let _ = SELECTED.try_with(|profile| {
        if profile.provider != provider {
            return;
        }
        for option in &profile.startup {
            let (key, value) = option.setting();
            if key.starts_with('-') {
                command.arg(key);
                if !value.is_empty() {
                    command.arg(value);
                }
            } else {
                command.env(key, value);
            }
        }
    });
}
