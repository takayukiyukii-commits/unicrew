//! Windows の専用ページと、その外側の操作欄で同じキーを使う。
//! ページの本文、入力欄、検索語は受け取らない。親に渡すのは決められた操作名だけ。
use serde::Deserialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    PreviewIn,
    PreviewOut,
    PreviewReset,
    PreviewAddress,
    PreviewReload,
    PreviewFind,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Binding {
    action: Action,
    key: String,
}

#[cfg(any(windows, test))]
impl Action {
    fn name(self) -> &'static str {
        match self {
            Self::PreviewIn => "previewIn",
            Self::PreviewOut => "previewOut",
            Self::PreviewReset => "previewReset",
            Self::PreviewAddress => "previewAddress",
            Self::PreviewReload => "previewReload",
            Self::PreviewFind => "previewFind",
        }
    }

    fn repeat(self) -> bool {
        matches!(self, Self::PreviewIn | Self::PreviewOut)
    }
}

#[cfg(any(windows, test))]
fn validate(list: Vec<Binding>) -> Result<Vec<Binding>, &'static str> {
    let error = "BROWSER_KEYS";
    let mut unique = std::collections::HashSet::new();
    if list.len() > 64 {
        return Err(error);
    }
    for item in &list {
        let chord = item.key.strip_prefix("Ctrl+").ok_or(error)?;
        if !unique.insert(chord) {
            return Err(error);
        }
        if matches!(chord, "=" | "-" | "0") {
            continue;
        }
        let shifted = chord.strip_prefix("Shift+");
        let letter = shifted.unwrap_or(chord);
        let reserved = if shifted.is_some() {
            "ACFLVWXZQ"
        } else {
            "ACFVWXYZQ"
        };
        if letter.len() != 1
            || !letter.as_bytes()[0].is_ascii_uppercase()
            || (reserved.contains(letter) && !(chord == "F" && item.action == Action::PreviewFind))
        {
            return Err(error);
        }
    }
    Ok(list)
}

#[cfg(windows)]
mod win {
    use super::{validate, Binding};
    use std::{cell::RefCell, rc::Rc};
    use webview2_com::{
        AcceleratorKeyPressedEventHandler, FindStartCompletedHandler,
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2Environment15, ICoreWebView2_28, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
        },
    };
    use windows::core::{w, Interface};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyState, VkKeyScanW, VK_ADD, VK_CONTROL, VK_LWIN, VK_MENU, VK_NUMPAD0, VK_RWIN,
        VK_SHIFT, VK_SUBTRACT,
    };
    use wry::{WebView, WebViewExtWindows};

    const FAILED: &str = "BROWSER_KEYS";
    const NO_FIND: &str = "BROWSER_FIND";
    type Keys = Rc<RefCell<Vec<Binding>>>;

    #[derive(Default)]
    pub(crate) struct Shortcuts {
        keys: Keys,
        ready: bool,
    }

    fn symbol(code: u32, shift: bool, character: u8) -> bool {
        // JIS と US で異なる記号の位置を、現在の配列で解決する。
        let scan = unsafe { VkKeyScanW(character as u16) };
        scan != -1 && (scan >> 8) == i16::from(shift) && (scan & 0xff) as u32 == code
    }

    fn matches_key(chord: &str, code: u32, shift: bool) -> bool {
        match chord {
            "Ctrl+=" => {
                (!shift && code == VK_ADD as u32)
                    || symbol(code, shift, b'+')
                    || symbol(code, shift, b'=')
            }
            "Ctrl+-" => (!shift && code == VK_SUBTRACT as u32) || symbol(code, shift, b'-'),
            "Ctrl+0" => (!shift && code == VK_NUMPAD0 as u32) || symbol(code, shift, b'0'),
            other => {
                let prefix = if shift { "Ctrl+Shift+" } else { "Ctrl+" };
                other
                    .strip_prefix(prefix)
                    .is_some_and(|letter| letter.len() == 1 && letter.as_bytes()[0] as u32 == code)
            }
        }
    }

    fn built_in(code: u32, shift: bool) -> bool {
        ["Ctrl+=", "Ctrl+-", "Ctrl+0", "Ctrl+F", "Ctrl+L", "Ctrl+R"]
            .iter()
            .any(|key| matches_key(key, code, shift))
    }

    fn held(key: u16) -> bool {
        // この専用画面で届いたショートカットの修飾キーだけを判定。
        unsafe { GetKeyState(key as i32) < 0 }
    }

    impl Shortcuts {
        pub(crate) fn attach(
            view: &WebView,
            notify: impl Fn(&'static str) + 'static,
        ) -> Result<Self, &'static str> {
            let keys = Keys::default();
            let registered = keys.clone();
            let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, event| {
                let Some(event) = event else {
                    return Ok(());
                };
                if !held(VK_CONTROL) || held(VK_MENU) || held(VK_LWIN) || held(VK_RWIN) {
                    return Ok(());
                }
                let mut kind = Default::default();
                let mut code = 0;
                let mut flags = 0;
                // Microsoft Learn の AcceleratorKeyPressed。WebView2 の画面スレッドで、
                // 処理を引き受ける旨を先に通知する。ページのスクリプトは使わない。
                unsafe {
                    event.KeyEventKind(&mut kind)?;
                    if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN {
                        return Ok(());
                    }
                    event.VirtualKey(&mut code)?;
                    event.KeyEventLParam(&mut flags)?;
                }
                let shift = held(VK_SHIFT);
                let action = registered
                    .borrow()
                    .iter()
                    .find(|item| matches_key(&item.key, code, shift))
                    .map(|item| item.action);
                // 設定で既定キーを外したとき、WebView2 自身の再読み込みなども止める。
                if action.is_some() || built_in(code, shift) {
                    unsafe {
                        event.SetHandled(true)?;
                    }
                }
                if let Some(action) = action {
                    if flags & (1 << 30) == 0 || action.repeat() {
                        notify(action.name());
                    }
                }
                Ok(())
            }));
            let mut token = 0;
            unsafe {
                view.controller()
                    .add_AcceleratorKeyPressed(&handler, &mut token)
                    .map_err(|_| FAILED)?;
            }
            Ok(Self { keys, ready: true })
        }

        pub(crate) fn set(&self, bindings: Vec<Binding>) -> Result<(), &'static str> {
            if !self.ready {
                return Err(FAILED);
            }
            let list = validate(bindings)?;
            *self.keys.borrow_mut() = list;
            Ok(())
        }
    }

    // 検索語は本人が WebView2 の検索バーに入力する。アプリの履歴には加えない。
    pub(crate) fn find(
        view: &WebView,
        done: impl FnOnce(bool) + 'static,
    ) -> Result<(), &'static str> {
        start(view, w!(""), done)
    }

    fn start(
        view: &WebView,
        term: windows::core::PCWSTR,
        done: impl FnOnce(bool) + 'static,
    ) -> Result<(), &'static str> {
        let search = view
            .webview()
            .cast::<ICoreWebView2_28>()
            .map_err(|_| NO_FIND)?;
        let env = view
            .environment()
            .cast::<ICoreWebView2Environment15>()
            .map_err(|_| NO_FIND)?;
        view.focus().map_err(|_| NO_FIND)?;
        unsafe {
            let find = search.Find().map_err(|_| NO_FIND)?;
            let options = env.CreateFindOptions().map_err(|_| NO_FIND)?;
            options.SetFindTerm(term).map_err(|_| NO_FIND)?;
            options
                .SetSuppressDefaultFindDialog(false)
                .map_err(|_| NO_FIND)?;
            find.Start(
                &options,
                &FindStartCompletedHandler::create(Box::new(move |result| {
                    done(result.is_ok());
                    Ok(())
                })),
            )
            .map_err(|_| NO_FIND)
        }
    }

    #[cfg(test)]
    pub(crate) fn find_sample(view: &WebView, done: impl FnOnce(bool) + 'static) {
        start(view, w!("Local test"), done).unwrap();
    }

    #[cfg(test)]
    pub(crate) fn sample_count(view: &WebView) -> i32 {
        let mut count = 0;
        let web = view.webview().cast::<ICoreWebView2_28>().unwrap();
        unsafe {
            web.Find().unwrap().MatchCount(&mut count).unwrap();
        }
        count
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn zoom_supports_the_numeric_keypad_and_the_active_layout() {
            assert!(built_in(b'R' as u32, false));
            assert!(built_in(b'F' as u32, false));
            assert!(!built_in(b'C' as u32, false));
            assert!(!built_in(b'V' as u32, true));
            assert!(!built_in(b'L' as u32, true));
            assert!(matches_key("Ctrl+=", VK_ADD as u32, false));
            assert!(matches_key("Ctrl+-", VK_SUBTRACT as u32, false));
            assert!(matches_key("Ctrl+0", VK_NUMPAD0 as u32, false));
            assert!(!matches_key("Ctrl+L", b'L' as u32, true));
            assert!(matches_key("Ctrl+Shift+G", b'G' as u32, true));
            for (key, symbol) in [
                ("Ctrl+=", b'+'),
                ("Ctrl+=", b'='),
                ("Ctrl+-", b'-'),
                ("Ctrl+0", b'0'),
            ] {
                let scan = unsafe { VkKeyScanW(symbol as u16) };
                if scan >= 0 && (scan >> 8) <= 1 {
                    assert!(matches_key(key, (scan & 255) as u32, (scan >> 8) == 1));
                }
            }
        }
    }
}

#[cfg(windows)]
pub(crate) use win::{find, Shortcuts};

#[cfg(all(windows, test))]
pub(crate) use win::{find_sample, sample_count};

#[cfg(test)]
mod tests {
    use super::*;

    fn binding(key: &str) -> Binding {
        Binding {
            action: Action::PreviewIn,
            key: key.into(),
        }
    }

    #[test]
    fn shortcut_input_is_limited_to_the_configured_page_actions() {
        for bad in [
            "A",
            "Ctrl+C",
            "Ctrl+Shift+C",
            "Ctrl+F",
            "Ctrl+Shift+V",
            "Ctrl+Q",
            "Ctrl+Alt+L",
            "Ctrl+Shift+ArrowUp",
            "Ctrl+Enter",
            "Ctrl+1",
        ] {
            assert!(validate(vec![binding(bad)]).is_err());
        }
        assert!(validate(vec![binding("Ctrl+-"), binding("Ctrl+-")]).is_err());
        assert!(validate(vec![
            binding("Ctrl+="),
            Binding {
                action: Action::PreviewFind,
                key: "Ctrl+F".into()
            }
        ])
        .is_ok());
        assert_eq!(Action::PreviewReload.name(), "previewReload");
        assert!(!Action::PreviewReload.repeat());
        assert!(Action::PreviewOut.repeat());
        assert!(serde_json::from_str::<Binding>(r#"{"action":"send","key":"Ctrl+K"}"#).is_err());
        assert!(serde_json::from_str::<Binding>(
            r#"{"action":"previewFind","key":"Ctrl+F","term":"test"}"#
        )
        .is_err());
    }
}
