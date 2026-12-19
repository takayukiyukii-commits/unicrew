//! 端末の空きを調べる操作と診断画面だけで計測する。常時監視には使わない。
#[cfg(any(target_os = "linux", test))]
fn totals(line: &str) -> Option<(u64, u64)> {
    let mut fields = line.split_whitespace();
    if fields.next()? != "cpu" {
        return None;
    }
    let mut ticks = [0u64; 8];
    for t in &mut ticks {
        *t = fields.next()?.parse().ok()?;
    }
    // 仮想マシンの実行は既に利用者の時間に含まれる。待ち時間は空きに含めない。
    Some((
        ticks[3],
        ticks.into_iter().try_fold(0u64, u64::checked_add)?,
    ))
}

#[cfg(target_os = "linux")]
fn clocks() -> Option<(u64, u64)> {
    totals(std::fs::read_to_string("/proc/stat").ok()?.lines().next()?)
}

#[cfg(target_os = "linux")]
fn pages() -> Option<(u64, u64)> {
    super::pressure::linux_memory(&std::fs::read_to_string("/proc/meminfo").ok()?)
}

#[cfg(target_os = "macos")]
fn host() -> libc::host_t {
    // 同じプロセスでは同じホストの参照を使い、計測のたびに増やさない。
    static HOST: std::sync::OnceLock<libc::host_t> = std::sync::OnceLock::new();
    *HOST.get_or_init(|| unsafe { libc::mach_host_self() })
}

#[cfg(target_os = "macos")]
fn clocks() -> Option<(u64, u64)> {
    let mut stats = std::mem::MaybeUninit::<libc::host_cpu_load_info>::uninit();
    let mut size = libc::HOST_CPU_LOAD_INFO_COUNT;
    // OSが全項目を返した場合だけ初期化済みとみなす。
    if unsafe {
        libc::host_statistics(
            host(),
            libc::HOST_CPU_LOAD_INFO,
            stats.as_mut_ptr().cast(),
            &mut size,
        )
    } != 0
        || size != libc::HOST_CPU_LOAD_INFO_COUNT
    {
        return None;
    }
    let counts = unsafe { stats.assume_init() }.cpu_ticks;
    Some((
        counts[libc::CPU_STATE_IDLE as usize] as u64,
        counts.into_iter().map(u64::from).sum(),
    ))
}

#[cfg(target_os = "macos")]
fn pages() -> Option<(u64, u64)> {
    let mut stats = std::mem::MaybeUninit::<libc::vm_statistics64>::zeroed();
    let mut size = libc::HOST_VM_INFO64_COUNT;
    // 必要なページ数の取得と単位をそろえ、未使用と非アクティブを空きの目安にする。
    let total = unsafe { libc::sysconf(libc::_SC_PHYS_PAGES) };
    if total <= 0
        || unsafe {
            libc::host_statistics64(
                host(),
                libc::HOST_VM_INFO64,
                stats.as_mut_ptr().cast(),
                &mut size,
            )
        } != 0
        || size < 2
    {
        return None;
    }
    let info = unsafe { stats.assume_init() };
    Some((
        total as u64,
        u64::from(info.free_count) + u64::from(info.inactive_count),
    ))
}

fn memory_used((total, free): (u64, u64)) -> Option<u32> {
    Some(((total.checked_sub(free)? as u128 * 100).checked_div(total as u128)?) as u32)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(super) fn measure(folder: Option<&std::path::Path>) -> super::Resources {
    let start = clocks();
    std::thread::sleep(std::time::Duration::from_millis(400));
    super::Resources {
        cpu_percent: start
            .zip(clocks())
            .and_then(|(a, b)| super::busy_percent(a, b)),
        memory_percent: pages().and_then(memory_used),
        free_bytes: folder.and_then(super::pressure::available),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn guest_time_is_already_in_user_and_nice() {
        assert_eq!(totals("cpu 5 2 9 30 2 1 4 3 5 2"), Some((30, 56)));
        assert_eq!(totals("cpu0 5 2 9 30 2 1 4 3"), None);
        assert_eq!(totals("cpu 1 2 3"), None);
        assert_eq!(totals("cpu 18446744073709551615 1 1 1 1 1 1 1"), None);
    }
    #[test]
    fn unknown_memory_is_not_free() {
        assert_eq!(memory_used((4, 1)), Some(75));
        assert_eq!(memory_used((0, 0)), None);
        assert_eq!(memory_used((1, 2)), None);
    }
}
