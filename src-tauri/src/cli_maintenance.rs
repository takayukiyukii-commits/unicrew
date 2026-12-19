//! CLIを入れ替える間だけ、その製品の新規起動と送信を止める。
//! AIの応答を待つ間は本人が選んだ更新を断る。実行中の処理の停止はしない。
use tokio::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard};

static CLAUDE: RwLock<()> = RwLock::const_new(());
static CODEX: RwLock<()> = RwLock::const_new(());

pub(super) fn product(program: &str) -> Option<&'static str> {
    let name = program.rsplit(['/', '\\']).next()?.to_ascii_lowercase();
    let name = name
        .strip_suffix(".exe")
        .or_else(|| name.strip_suffix(".cmd"))
        .or_else(|| name.strip_suffix(".bat"))
        .unwrap_or(&name);
    match name {
        "claude" => Some("claude"),
        "codex" | "codex-acp" => Some("codex"),
        _ => None,
    }
}

fn gate(provider: &str) -> Option<&'static RwLock<()>> {
    match product(provider)? {
        "claude" => Some(&CLAUDE),
        "codex" => Some(&CODEX),
        _ => None,
    }
}

pub(super) fn start(provider: &str) -> Result<Option<RwLockReadGuard<'static, ()>>, String> {
    gate(provider)
        .map(|g| {
            g.try_read().map_err(|_| {
                crate::ui_lang::tr(
                    "このAIを更新中です。終わってからもう一度お試しください。",
                    "This AI is being updated. Try again when the update is complete.",
                )
            })
        })
        .transpose()
}

pub(super) fn update(
    provider: &str,
    state: &crate::AgentState,
) -> Result<RwLockWriteGuard<'static, ()>, String> {
    let guard = gate(provider)
        .ok_or("CLI_UNKNOWN")?
        .try_write()
        .map_err(|_| "CLI_BUSY")?;
    let sessions = state.sessions.try_lock().map_err(|_| "CLI_BUSY")?;
    if sessions
        .values()
        .any(|s| product(&s.provider) == Some(provider) && s.busy())
        || crate::pty::using_cli(provider)?
    {
        return Err("CLI_BUSY".into());
    }
    Ok(guard)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn update_does_not_interrupt_launch_or_allow_another_start() {
        let state = crate::AgentState::default();
        let guard = start(r"C:\local\CODEX.CMD").unwrap();
        assert!(update("codex", &state).is_err());
        drop(guard);
        let update = update("codex", &state).unwrap();
        assert!(start("codex-acp").is_err());
        assert!(start("codex.exe").is_err());
        assert!(start("claude").is_ok());
        drop(update);
        assert!(start("codex").is_ok());
        assert_eq!(product("mycodex"), None);
        assert_eq!(product("/opt/claude"), Some("claude"));
    }
}
