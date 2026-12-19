//! 診断は要求時に計測する。常時の注意表示ではCPU負荷を測らず、容量不足の有無だけを返す。
pub(crate) mod pressure;
use serde::Serialize;
use tauri::AppHandle;

#[derive(Serialize, Default)]
pub(crate) struct Resources {
    cpu_percent: Option<u64>,
    memory_percent: Option<u32>,
    free_bytes: Option<u64>,
}

#[cfg(any(target_os = "linux", target_os = "macos", test))]
mod unix;

#[cfg(any(windows, target_os = "linux", target_os = "macos", test))]
fn busy_percent(before: (u64, u64), after: (u64, u64)) -> Option<u64> {
    let total = after.1.checked_sub(before.1)?;
    let idle = after.0.checked_sub(before.0)?;
    let busy = total.checked_sub(idle)?;
    busy.checked_mul(100)?.checked_div(total)
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use windows_sys::Win32::{
        Foundation::FILETIME,
        Storage::FileSystem::GetDiskFreeSpaceExW,
        System::{
            SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
            Threading::GetSystemTimes,
        },
    };

    fn clocks() -> Option<(u64, u64)> {
        let (mut idle, mut kernel, mut user) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        // 各出力は独立した書き込み可能な FILETIME。カーネル時間には待機時間を含む。
        if unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) } == 0 {
            return None;
        }
        let ticks = |t: FILETIME| ((t.dwHighDateTime as u64) << 32) | t.dwLowDateTime as u64;
        Some((ticks(idle), ticks(kernel).checked_add(ticks(user))?))
    }

    pub(super) fn available(dir: &Path) -> Option<u64> {
        let existing = dir.ancestors().find(|p| p.is_dir())?;
        let path: Vec<u16> = existing.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut bytes = 0;
        // 終端付きのパスと利用者が書き込める容量の受け皿だけを渡す。
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                path.as_ptr(),
                &mut bytes,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        (ok != 0).then_some(bytes)
    }

    pub(super) fn measure(folder: Option<&Path>) -> Resources {
        let start = clocks();
        std::thread::sleep(std::time::Duration::from_millis(400));
        let cpu_percent = start.zip(clocks()).and_then(|(a, b)| busy_percent(a, b));
        Resources {
            cpu_percent,
            memory_percent: memory(),
            free_bytes: folder.and_then(available),
        }
    }

    pub(super) fn memory() -> Option<u32> {
        let mut info = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        // 構造体の大きさを指定してから実メモリの使用率だけを読む。
        (unsafe { GlobalMemoryStatusEx(&mut info) } != 0).then_some(info.dwMemoryLoad)
    }
}

#[tauri::command]
pub(crate) async fn resource_snapshot(app: AppHandle) -> Result<Resources, String> {
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    {
        use tauri::Manager;
        #[cfg(unix)]
        use unix::measure;
        #[cfg(windows)]
        use win::measure;
        let folder = app.path().app_data_dir().ok();
        tokio::task::spawn_blocking(move || measure(folder.as_deref()))
            .await
            .map_err(|e| e.to_string())
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        let _ = app;
        Ok(Resources::default())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn cpu_time_requires_a_valid_interval() {
        assert_eq!(super::busy_percent((100, 200), (102, 210)), Some(80));
        assert_eq!(super::busy_percent((1, 2), (1, 2)), None);
        assert_eq!(super::busy_percent((1, 2), (4, 3)), None);
    }

    #[cfg(windows)]
    #[test]
    fn reads_current_device_without_a_path_in_the_result() {
        let r = super::win::measure(Some(&std::env::temp_dir()));
        assert!(matches!(r.cpu_percent, Some(0..=100)));
        assert!(matches!(r.memory_percent, Some(0..=100)));
        assert!(r.free_bytes.is_some());
        assert_eq!(
            serde_json::to_value(r).unwrap().as_object().unwrap().len(),
            3
        );
    }
}
