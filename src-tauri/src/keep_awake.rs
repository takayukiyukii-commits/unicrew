//! AI の作業中は PC をスリープさせない（2026-12-13 段1・親の計画 4章）。
//!
//! - Windows：専用のスレッド1本が `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` を出す／止める。
//!   この指定は「出したスレッドが生きている間」だけ効くので、決まったスレッドから出し入れする
//!   （tokio のスレッドから出すと、そのスレッドが消えたときに効き目も消える）。
//! - 画面は眠ってよい（ES_DISPLAY_REQUIRED は付けない）。蓋を閉じたときの動きは OS の設定に従う。
//! - Windows 以外は何もしない。効いたかどうか（supported・active）を画面に返し、
//!   効かないときに「起こしておく」と表示させない（Codex の見直し R11）。
//! - 新しい crate は使わず kernel32 を直接呼ぶ。

use serde::Serialize;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
pub struct KeepAwakeStatus {
    /// この PC で使えるか（Windows だけ true）
    pub supported: bool,
    /// いま起こしておく指定が効いているか（関数の戻り値で確かめた値）
    pub active: bool,
}

#[cfg(windows)]
mod imp {
    use super::KeepAwakeStatus;
    use std::sync::mpsc::{channel, Sender};
    use std::sync::{Mutex, OnceLock};

    const ES_CONTINUOUS: u32 = 0x8000_0000;
    const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;

    #[link(name = "kernel32")]
    extern "system" {
        fn SetThreadExecutionState(flags: u32) -> u32;
    }

    type Request = (bool, Sender<bool>);

    fn worker() -> &'static Mutex<Sender<Request>> {
        static TX: OnceLock<Mutex<Sender<Request>>> = OnceLock::new();
        TX.get_or_init(|| {
            let (tx, rx) = channel::<Request>();
            std::thread::Builder::new()
                .name("unicrew-keep-awake".into())
                .spawn(move || {
                    for (on, reply) in rx {
                        let flags = if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS };
                        // 戻り値 0 は失敗（Microsoft の説明）
                        let prev = unsafe { SetThreadExecutionState(flags) };
                        let _ = reply.send(prev != 0);
                    }
                })
                .expect("keep-awake thread");
            Mutex::new(tx)
        })
    }

    pub fn set(on: bool) -> KeepAwakeStatus {
        let (reply_tx, reply_rx) = channel();
        let sent = worker()
            .lock()
            .map(|tx| tx.send((on, reply_tx)).is_ok())
            .unwrap_or(false);
        let ok = sent
            && reply_rx
                .recv_timeout(std::time::Duration::from_secs(2))
                .unwrap_or(false);
        KeepAwakeStatus { supported: true, active: on && ok }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::KeepAwakeStatus;
    pub fn set(_on: bool) -> KeepAwakeStatus {
        KeepAwakeStatus { supported: false, active: false }
    }
}

/// 起こしておく指定を出す（on=true）／外す（on=false）。
#[tauri::command]
pub fn set_keep_awake(on: bool) -> KeepAwakeStatus {
    imp::set(on)
}

/// アプリを閉じるときに外す（プロセスが終われば OS も外すが、明示しておく）。
pub fn release_on_exit() {
    let _ = imp::set(false);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turning_off_is_never_reported_active() {
        assert!(!set_keep_awake(false).active);
    }

    #[cfg(windows)]
    #[test]
    fn windows_reports_supported_and_on_then_off() {
        let on = set_keep_awake(true);
        assert!(on.supported);
        assert!(on.active, "SetThreadExecutionState が失敗した");
        let off = set_keep_awake(false);
        assert!(off.supported);
        assert!(!off.active);
    }
}
