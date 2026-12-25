//! 時計。2種類の時刻を持つ。
//!
//! - `now_ms`：戻らない時計（起点はどこでもよい・差だけを使う）。命令の番号を覚える期間（24時間）と待機の線（20秒）に使う。
//! - `unix_ms`：壁時計（UNIX 時刻のミリ秒）。外から来る時刻（契約の期限 `ends_at_ms` など）と比べるときだけに使う。
//!
//! 起点が違う2つを混ぜて比べない（起動からの経過と UNIX 時刻を比べると、期限を過ぎた契約がいつまでも利用中に見える）。
//! 試験では、両方を手で進める時計に差し替え、わざと違う起点を持たせる。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

pub trait Clock {
    /// 戻らない時計（ミリ秒・起点は任意）
    fn now_ms(&self) -> u64;
    /// 壁時計（UNIX 時刻のミリ秒）。利用者が PC の時計を変えると前後する
    fn unix_ms(&self) -> u64;
}

/// 本番用：戻らない時計は起動からの経過、壁時計は OS の時刻。
pub struct SystemClock {
    start: Instant,
}

impl SystemClock {
    pub fn new() -> Self {
        Self { start: Instant::now() }
    }
}

impl Default for SystemClock {
    fn default() -> Self {
        Self::new()
    }
}

impl Clock for SystemClock {
    fn now_ms(&self) -> u64 {
        u64::try_from(self.start.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    fn unix_ms(&self) -> u64 {
        // 1970 年より前に合わせてある時計は、いちばん先の時刻とみなす（期限を過ぎた側＝広げない側に倒す）
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX)).unwrap_or(u64::MAX)
    }
}

/// 試験用：手で進める時計。複製しても同じ時刻を指す。`advance` は両方を同じだけ進める。
#[derive(Clone, Default)]
pub struct ManualClock {
    t: Arc<AtomicU64>,
    unix: Arc<AtomicU64>,
}

impl ManualClock {
    /// 両方の起点を同じ値にする。
    pub fn new(start_ms: u64) -> Self {
        Self::with_unix(start_ms, start_ms)
    }

    /// 戻らない時計と壁時計に、別々の起点を持たせる。
    pub fn with_unix(start_ms: u64, unix_ms: u64) -> Self {
        Self { t: Arc::new(AtomicU64::new(start_ms)), unix: Arc::new(AtomicU64::new(unix_ms)) }
    }

    pub fn advance(&self, ms: u64) {
        self.t.fetch_add(ms, Ordering::SeqCst);
        self.unix.fetch_add(ms, Ordering::SeqCst);
    }
}

impl Clock for ManualClock {
    fn now_ms(&self) -> u64 {
        self.t.load(Ordering::SeqCst)
    }

    fn unix_ms(&self) -> u64 {
        self.unix.load(Ordering::SeqCst)
    }
}
