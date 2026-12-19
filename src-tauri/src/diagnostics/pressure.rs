//! 自動確認で受け渡すものは、注意が要るかどうかの2つの印だけ。
use serde::Serialize;
use std::path::Path;
use tauri::Manager;

#[derive(Serialize)]
pub(crate) struct Pressure {
    memory: Option<bool>,
    disk: Option<bool>,
}

#[cfg(any(test, target_os = "linux"))]
pub(super) fn linux_memory(data: &str) -> Option<(u64, u64)> {
    fn kib(data: &str, field: &str) -> Option<u64> {
        let mut words = data
            .lines()
            .find_map(|s| s.strip_prefix(field))?
            .split_whitespace();
        let n = words.next()?.parse().ok()?;
        (words.next()? == "kB").then_some(n)
    }
    let total = kib(data, "MemTotal:")?;
    let available = kib(data, "MemAvailable:")?;
    (total > 0 && available <= total).then_some((total, available))
}

#[cfg(any(test, target_os = "linux"))]
fn low_memory(data: &str) -> Option<bool> {
    linux_memory(data).map(|(total, available)| available <= total / 10)
}

#[cfg(target_os = "linux")]
fn memory() -> Option<bool> {
    low_memory(&std::fs::read_to_string("/proc/meminfo").ok()?)
}

#[cfg(target_os = "macos")]
fn memory() -> Option<bool> {
    let mut value: libc::c_int = 0;
    let mut size = std::mem::size_of_val(&value);
    // 読み出しだけ。OSが返す通常・警告・重大のいずれでもなければ推測しない。
    let rc = unsafe {
        libc::sysctlbyname(
            b"kern.memorystatus_vm_pressure_level\0".as_ptr().cast(),
            (&mut value as *mut libc::c_int).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 || size != std::mem::size_of_val(&value) {
        return None;
    }
    match value {
        1 => Some(false),
        2 | 4 => Some(true),
        _ => None,
    }
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn memory() -> Option<bool> {
    None
}

#[cfg(windows)]
fn memory() -> Option<bool> {
    super::win::memory().filter(|n| *n <= 100).map(|n| n >= 90)
}

#[cfg(unix)]
pub(super) fn available(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let dir = path.ancestors().find(|s| s.is_dir())?;
    let name = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut result = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // 初期化に成功した場合だけ、本人が使えるブロック数と単位を読む。
    if unsafe { libc::statvfs(name.as_ptr(), result.as_mut_ptr()) } != 0 {
        return None;
    }
    let info = unsafe { result.assume_init() };
    let block = info.f_frsize as u64;
    if block == 0 {
        return None;
    }
    (info.f_bavail as u64).checked_mul(block)
}

#[cfg(windows)]
use super::win::available;

fn measure(dir: Option<&Path>) -> Pressure {
    Pressure {
        memory: memory(),
        disk: dir.and_then(available).map(|n| n < 2 * 1024 * 1024 * 1024),
    }
}

#[tauri::command]
pub(crate) async fn resource_warning(window: tauri::WebviewWindow) -> Result<Pressure, String> {
    if window.label() != "main" {
        return Err("NOT_MAIN".into());
    }
    let dir = window.path().app_data_dir().ok();
    tokio::task::spawn_blocking(move || measure(dir.as_deref()))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn linux_available_includes_reclaimable_cache() {
        assert_eq!(
            low_memory("MemTotal: 200 kB\nMemFree: 1 kB\nMemAvailable: 21 kB"),
            Some(false)
        );
        assert_eq!(
            low_memory("MemTotal: 200 kB\nMemAvailable: 20 kB"),
            Some(true)
        );
        assert_eq!(low_memory("MemTotal: 200 kB\nMemAvailable: 201 kB"), None);
        assert_eq!(low_memory("MemTotal: 200 kB\nMemFree: 1 kB"), None);
    }

    #[test]
    fn only_two_flags_are_exposed() {
        let dir = std::env::temp_dir().join("unused-unicrew-directory");
        let snapshot = measure(Some(&dir));
        assert!(snapshot.disk.is_some());
        #[cfg(any(windows, target_os = "linux"))]
        assert!(snapshot.memory.is_some());
        assert_eq!(
            serde_json::to_value(snapshot)
                .unwrap()
                .as_object()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(measure(None).disk, None);
    }
}
