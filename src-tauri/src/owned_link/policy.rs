//! 組織が制限できるのは本人が接続したPCだけ。認める範囲をUNIHUBより広くしない。
use super::{pulse::Pulse, Access, LinkResult, DENIED};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

const ASK: u8 = 1;
const OUTSIDE_BLOCKED: u8 = 2;
const NO_DEVICE: u8 = 4;
const VIEW_ONLY: u8 = 8;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Off,
    View,
    Control,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Limits {
    remote: Mode,
    ask_only: bool,
    outside: bool,
}
/// 登録だけのときの照会の間隔（lib/office/owner-link.ts の checkEvery と同じ）。
const RECHECK: Duration = Duration::from_secs(10 * 60);
#[derive(Default)]
pub(super) struct Policy {
    value: AtomicU64,
    /// 最後に確かめた時と、その確認を使える長さ。スリープ中に止まる時計でも期限を見落とさない。
    checked: Mutex<Option<(Pulse, Duration)>>,
    /// 自動実行の前の確認に最後に失敗した時。圏外の間、依頼のたびに待たせない。
    missed: Mutex<Option<Pulse>>,
}
fn now() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_secs()
}
// 0 はサインアウト中。期限後は共有・引き渡し・外部接続を閉じる。
// PC内の会話では、最後に確かめた本人の制限を維持する。未確認・応答不正時は restrict で全て制限する。
fn effective(value: u64, at: u64) -> u8 {
    if value == 0 {
        return 0;
    }
    if value >> 8 <= at {
        return (value as u8 & ASK) | OUTSIDE_BLOCKED | NO_DEVICE;
    }
    value as u8
}
// 共有中は短く、登録だけのときは10分ごとの確認に合わせる。
fn lease(sharing: bool) -> u64 {
    if sharing {
        60
    } else {
        12 * 60
    }
}
impl Policy {
    pub(super) fn restore(&self, limits: &Limits) {
        // 期限欄は0でも、制限なしの人を含め値全体は必ず非0にする。
        let flags = NO_DEVICE | OUTSIDE_BLOCKED | if limits.ask_only { ASK } else { 0 };
        self.value.store(u64::from(flags), Ordering::Release);
        self.mark(Some((Pulse::now(), Duration::ZERO)));
    }
    fn flags(&self) -> u8 {
        let value = self.value.load(Ordering::Acquire);
        effective(value, if self.stale() { u64::MAX } else { now() })
    }
    /// 登録中で、確認の期限が過ぎているか。サインアウト中は制限が無いので false。
    pub(super) fn stale(&self) -> bool {
        self.checked
            .lock()
            .is_ok_and(|at| at.as_ref().is_some_and(|(asked, limit)| asked.age() >= *limit))
    }
    /// 自動実行の前に、もう一度確かめるか。画面に「10分ほど」と出しているので、外への接続を閉じる期限より早く聞く。
    pub(super) fn should_ask(&self) -> bool {
        self.checked
            .lock()
            .is_ok_and(|at| at.as_ref().is_some_and(|(asked, limit)| asked.age() >= (*limit).min(RECHECK)))
            && self.missed.lock().is_ok_and(|at| {
                at.as_ref()
                    .is_none_or(|last| last.age() >= Duration::from_secs(60))
            })
    }
    pub(super) fn missed(&self) {
        if let Ok(mut at) = self.missed.lock() {
            *at = Some(Pulse::now());
        }
    }
    fn mark(&self, checked: Option<(Pulse, Duration)>) {
        if let Ok(mut at) = self.checked.lock() {
            *at = checked;
        }
        if let Ok(mut at) = self.missed.lock() {
            *at = None;
        }
    }
    pub(super) fn clear(&self) {
        self.value.store(0, Ordering::Release);
        self.mark(None);
    }
    pub(super) fn update(&self, raw: &Value, sharing: bool) -> LinkResult<Limits> {
        let limits: Limits = serde_json::from_value(raw.clone()).map_err(|_| {
            self.restrict();
            DENIED
        })?;
        let mut next = match limits.remote {
            Mode::Off => NO_DEVICE,
            Mode::View => VIEW_ONLY,
            Mode::Control => 0,
        };
        if limits.ask_only {
            next |= ASK
        }
        if !limits.outside {
            next |= OUTSIDE_BLOCKED
        }
        self.value.store(
            ((now() + lease(sharing)) << 8) | u64::from(next),
            Ordering::Release,
        );
        self.mark(Some((Pulse::now(), Duration::from_secs(lease(sharing)))));
        Ok(limits)
    }
    pub(super) fn restrict(&self) {
        self.value.store(
            u64::from(ASK | OUTSIDE_BLOCKED | NO_DEVICE),
            Ordering::Release,
        )
    }
    pub(super) fn conversation(&self, asks: bool) -> Result<(), String> {
        if !asks && self.flags() & ASK != 0 {
            return Err("ORGANIZATION_ASK".into());
        }
        Ok(())
    }
    pub(super) fn outside(&self) -> bool {
        self.flags() & OUTSIDE_BLOCKED == 0
    }
    pub(super) fn allowed(&self, access: Access) -> bool {
        let flags = self.flags();
        flags & NO_DEVICE == 0 && (access == Access::View || flags & VIEW_ONLY == 0)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn connection_cannot_reuse_stale_limits() {
        assert_eq!(effective(0, 100), 0);
        assert_eq!(effective(60 << 8, 59), 0);
        assert_eq!(effective(60 << 8, 60), OUTSIDE_BLOCKED | NO_DEVICE);
        assert_eq!(
            effective((60 << 8) | u64::from(VIEW_ONLY), 100),
            OUTSIDE_BLOCKED | NO_DEVICE
        );
        assert_eq!(
            effective((60 << 8) | u64::from(ASK), 100),
            ASK | OUTSIDE_BLOCKED | NO_DEVICE
        );
    }
    #[test]
    fn local_work_keeps_verified_restriction_through_offline_poll() {
        for flag in 0..=15_u8 {
            let value = (60 << 8) | u64::from(flag);
            assert_eq!(effective(value, 59), flag);
            for at in [60, 61, 12 * 3600] {
                let expired = effective(value, at);
                assert_eq!(expired & ASK, flag & ASK);
                assert_eq!(expired & NO_DEVICE, NO_DEVICE);
                assert_eq!(expired & OUTSIDE_BLOCKED, OUTSIDE_BLOCKED);
            }
        }
    }
    #[test]
    fn sharing_expires_before_an_idle_registration() {
        assert_eq!(lease(true), 60);
        // 10分ごとの確認が1回遅れるだけでは閉じない。
        assert!((660..=900).contains(&lease(false)));
    }
    #[test]
    fn waking_up_asks_again_before_new_automatic_work() {
        let policy = Policy::default();
        assert!(!policy.should_ask(), "サインアウト中は確かめる相手がいない");
        let free = json!({"remote":"control","askOnly":false,"outside":true});
        policy.update(&free, false).unwrap();
        assert!(!policy.should_ask() && policy.outside());
        // スリープ中に経過時間の時計が止まる OS でも、壁の時計で期限を過ぎたと分かる。
        let slept = |minutes: u64| {
            *policy.checked.lock().unwrap() = Some((
                Pulse::ago(Duration::from_secs(minutes * 60)),
                Duration::from_secs(lease(false)),
            ));
        };
        slept(9);
        assert!(!policy.should_ask());
        slept(11);
        assert!(policy.should_ask() && policy.outside(), "聞き直すが、外への接続はまだ閉じない");
        slept(20);
        assert!(policy.should_ask() && !policy.outside());
        // 確かめられなかったら、最後に確かめた制限のまま進め、しばらく聞き直さない。
        policy.missed();
        assert!(!policy.should_ask() && policy.conversation(false).is_ok());
        *policy.missed.lock().unwrap() = Some(Pulse::ago(Duration::from_secs(61)));
        assert!(policy.should_ask());
        let asks = json!({"remote":"control","askOnly":true,"outside":true});
        policy.update(&asks, false).unwrap();
        assert!(!policy.should_ask() && policy.conversation(false).is_err());
        slept(20);
        policy.clear();
        assert!(!policy.should_ask());
    }
    #[test]
    fn restrictions_follow_signed_in_owner_and_fail_closed() {
        let policy = Policy::default();
        assert!(policy.outside() && policy.conversation(false).is_ok());
        policy
            .update(
                &json!({"remote":"view","askOnly":true,"outside":false}),
                true,
            )
            .unwrap();
        assert!(!policy.outside());
        assert!(policy.allowed(Access::View));
        assert!(!policy.allowed(Access::Control) && !policy.allowed(Access::Transfer));
        assert!(policy.conversation(false).is_err() && policy.conversation(true).is_ok());
        policy
            .update(
                &json!({"remote":"off","askOnly":false,"outside":true}),
                false,
            )
            .unwrap();
        assert!(!policy.allowed(Access::View) && policy.outside());
        for bad in [
            json!(null),
            json!({"remote":"control","askOnly":false}),
            json!({"remote":"ctrl","askOnly":false,"outside":true}),
        ] {
            assert!(policy.update(&bad, true).is_err());
            assert!(
                !policy.outside()
                    && !policy.allowed(Access::View)
                    && policy.conversation(false).is_err()
            );
        }
        policy.clear();
        assert!(
            policy.conversation(false).is_ok()
                && policy.outside()
                && policy.allowed(Access::Transfer)
        );
    }
}
