//! 自動確認の直前に電源と画面ロックだけを調べる。利用者名や接続情報は返さない。
use serde::Serialize;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub(super) struct Power {
    supported: bool,
    locked: Option<bool>,
    battery: Option<bool>,
    saving: Option<bool>,
}

impl Power {
    pub(super) fn pause(&self, pause_battery: bool, pause_saving: bool) -> Option<&'static str> {
        if !self.supported {
            return None;
        }
        if self.locked != Some(false) {
            return Some(if self.locked == Some(true) {
                "POWER_LOCKED"
            } else {
                "POWER_UNKNOWN"
            });
        }
        if pause_saving && self.saving != Some(false) {
            return Some(if self.saving == Some(true) {
                "POWER_SAVING"
            } else {
                "POWER_UNKNOWN"
            });
        }
        if pause_battery && self.battery != Some(false) {
            return Some(if self.battery == Some(true) {
                "POWER_BATTERY"
            } else {
                "POWER_UNKNOWN"
            });
        }
        None
    }
}

#[cfg(any(windows, test))]
fn decode(locked: Option<bool>, status: Option<(u8, u8, u8)>) -> Power {
    let battery = status.and_then(|(line, flags, _)| match line {
        1 => Some(false),
        0 => Some(true),
        _ if flags == 128 => Some(false),
        _ => None,
    });
    let saving = status.and_then(|(_, _, state)| match state {
        0 => Some(false),
        1 => Some(true),
        _ => None,
    });
    Power {
        supported: true,
        locked,
        battery,
        saving,
    }
}

#[cfg(windows)]
fn locked() -> Option<bool> {
    use windows_sys::Win32::System::RemoteDesktop::*;
    let mut raw = std::ptr::null_mut();
    let mut bytes = 0;
    // Microsoft Learn の WTSINFOEX_LEVEL1_W。Windows 10/11 の現在のセッションだけを参照。
    // SAFETY: API が確保したバッファの長さと Level を確認して、同じ呼び出し内で解放する。
    unsafe {
        let ok = WTSQuerySessionInformationW(
            WTS_CURRENT_SERVER_HANDLE,
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut raw,
            &mut bytes,
        );
        if ok == 0 || raw.is_null() {
            return None;
        }
        let state = if bytes as usize >= std::mem::size_of::<WTSINFOEXW>() {
            let result = &*raw.cast::<WTSINFOEXW>();
            if result.Level != 1 {
                None
            } else {
                let info = &result.Data.WTSInfoExLevel1;
                match info.SessionFlags as u32 {
                    WTS_SESSIONSTATE_LOCK => Some(true),
                    WTS_SESSIONSTATE_UNLOCK => Some(info.SessionState != WTSActive),
                    _ => None,
                }
            }
        } else {
            None
        };
        WTSFreeMemory(raw.cast());
        state
    }
}

#[cfg(windows)]
pub(super) fn read() -> Power {
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut s = SYSTEM_POWER_STATUS::default();
    // SAFETY: 呼び出し中はローカルの構造体に排他的に書き込める。
    let ok = unsafe { GetSystemPowerStatus(&mut s) } != 0;
    decode(
        locked(),
        ok.then_some((s.ACLineStatus, s.BatteryFlag, s.SystemStatusFlag)),
    )
}

#[cfg(not(windows))]
pub(super) fn read() -> Power {
    Power::default()
}

#[tauri::command]
pub(super) async fn background_power() -> Result<Power, &'static str> {
    tauri::async_runtime::spawn_blocking(read)
        .await
        .map_err(|_| "POWER_UNAVAILABLE")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_is_not_assumed_to_be_plugged_in_or_unlocked() {
        let unknown = decode(None, Some((255, 255, 255)));
        assert_eq!(
            unknown,
            Power {
                supported: true,
                ..Power::default()
            }
        );
        assert_eq!(decode(None, None), unknown);
        assert_eq!(decode(Some(true), Some((1, 255, 0))).locked, Some(true));
        let saving = decode(Some(false), Some((0, 2, 1)));
        assert_eq!(
            (saving.battery, saving.saving, saving.locked),
            (Some(true), Some(true), Some(false))
        );
        assert_eq!(decode(None, Some((255, 128, 0))).battery, Some(false));
        assert_eq!(decode(None, Some((1, 255, 0))).battery, Some(false));
    }

    #[test]
    fn locked_is_always_paused_and_unknown_is_never_treated_as_unlocked() {
        assert_eq!(
            decode(Some(true), None).pause(false, false),
            Some("POWER_LOCKED")
        );
        assert_eq!(
            decode(None, None).pause(false, false),
            Some("POWER_UNKNOWN")
        );
        let saved = decode(Some(false), Some((0, 2, 1)));
        assert_eq!(saved.pause(false, true), Some("POWER_SAVING"));
        assert_eq!(saved.pause(true, false), Some("POWER_BATTERY"));
        assert_eq!(saved.pause(false, false), None);
        assert_eq!(
            decode(Some(false), None).pause(true, false),
            Some("POWER_UNKNOWN")
        );
        assert_eq!(Power::default().pause(true, true), None);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Windows の対話セッションで実行"]
    fn reads_just_the_three_flags_for_the_current_pc() {
        let result = read();
        assert!(result.supported);
        assert!(result.locked.is_some(), "画面のロック状態を確認できません");
        assert!(result.saving.is_some(), "省電力の状態を確認できません");
        let json = serde_json::to_value(result).unwrap();
        assert_eq!(json.as_object().unwrap().len(), 4);
    }
}
