//! アプリが止まると途切れる作業を調べる。終了キー・通知領域の終了・更新の入れ替えが同じ判定を使う。
use crate::{attention, branch_switch, pty, AgentState};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Risk {
    Agent,
    Terminal,
    Preview,
}

fn decision(
    main: bool,
    focused: bool,
    risks: Vec<Risk>,
    confirmed: Option<Vec<Risk>>,
) -> Result<Option<Vec<Risk>>, String> {
    if !main || !focused {
        return Err("QUIT_FOCUS".into());
    }
    // 最初の問い合わせでは終了しない。画面側の未保存の入力も含めて一度に確認する。
    if confirmed.as_deref() != Some(&risks) {
        return Ok(Some(risks));
    }
    Ok(None)
}

/// いま止めると途切れるもの。終了はしない。
pub(super) fn current_risks<R: Runtime>(
    app: &AppHandle<R>,
    state: &AgentState,
) -> Result<Vec<Risk>, String> {
    let mut risks = Vec::new();
    if state
        .sessions
        .try_lock()
        .map_err(|_| "QUIT_WRITING")?
        .values()
        .any(|session| session.busy())
    {
        risks.push(Risk::Agent);
    }
    if pty::has_open_terminal()? {
        risks.push(Risk::Terminal);
    }
    if app.get_webview_window("preview").is_some() {
        risks.push(Risk::Preview);
    }
    Ok(risks)
}

/// 更新の入れ替えと通知領域の終了の前に、画面が確認の文を作るための問い合わせ。
#[tauri::command]
pub(super) async fn quit_risks(
    window: WebviewWindow,
    state: State<'_, AgentState>,
) -> Result<Vec<Risk>, String> {
    if window.label() != "main" {
        return Err("QUIT_FOCUS".into());
    }
    let _write = branch_switch::WRITE
        .try_lock()
        .map_err(|_| "QUIT_WRITING")?;
    current_risks(window.app_handle(), &state)
}

#[tauri::command]
pub(super) async fn quit_from_shortcut(
    window: WebviewWindow,
    state: State<'_, AgentState>,
    confirmed: Option<Vec<Risk>>,
) -> Result<Option<Vec<Risk>>, String> {
    if window.label() != "main" {
        return Err("QUIT_FOCUS".into());
    }
    // 作業場所の移動、復元、ブランチの切り替えの途中では終了しない。
    let _write = branch_switch::WRITE
        .try_lock()
        .map_err(|_| "QUIT_WRITING")?;
    let risks = current_risks(window.app_handle(), &state)?;
    let answer = decision(
        window.label() == "main",
        window.is_focused().map_err(|_| "QUIT_FOCUS")?,
        risks,
        confirmed,
    )?;
    if answer.is_none() {
        // 編集中のファイルがあれば、従来どおりエディターの確認を経てから終了する。
        attention::request_quit(window.app_handle())?;
    }
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::{decision, Risk::*};

    #[test]
    fn never_exits_from_another_window_or_after_focus_is_lost() {
        for (main, focus) in [(false, false), (false, true), (true, false)] {
            assert!(decision(main, focus, vec![], None).is_err());
            assert!(decision(main, focus, vec![Agent], Some(vec![Agent])).is_err());
        }
    }

    #[test]
    fn changes_during_confirm_need_review_again() {
        assert_eq!(decision(true, true, vec![], None), Ok(Some(vec![])));
        assert_eq!(decision(true, true, vec![], Some(vec![])), Ok(None));
        for risks in [
            vec![Terminal],
            vec![Agent],
            vec![Preview],
            vec![Agent, Terminal, Preview],
        ] {
            assert_eq!(
                decision(true, true, risks.clone(), None),
                Ok(Some(risks.clone()))
            );
            assert_eq!(decision(true, true, risks.clone(), Some(risks)), Ok(None));
        }
        assert_eq!(
            decision(true, true, vec![Agent, Terminal], Some(vec![Agent])),
            Ok(Some(vec![Agent, Terminal]))
        );
        assert_eq!(
            decision(true, true, vec![Preview], Some(vec![Terminal])),
            Ok(Some(vec![Preview]))
        );
    }
}
