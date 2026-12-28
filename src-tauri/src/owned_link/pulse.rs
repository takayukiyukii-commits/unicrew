//! 端末側で共有期限を見張る。画面が隠れている間も権限の確認を続ける。
use super::*;
use std::{collections::HashMap, time::SystemTime};

const LIMIT: Duration = Duration::from_secs(45);
// 画面側は共有中16秒ごとに確かめる。届かなかったときだけ、ここから代わりに確かめる。
const QUIET: Duration = Duration::from_secs(20);
const RETRYING: &str = "CONNECTION_RETRYING";
const IDLE: &str = "CONNECTION_IDLE";
const ENDED: &str = "CONNECTION_ENDED";

fn end_reason(reason: Option<&str>) -> &'static str {
    match reason {
        Some("idle") => IDLE,
        Some("policy") => "CONNECTION_POLICY",
        Some("paused") => "CONNECTION_PAUSED",
        _ => ENDED,
    }
}

pub(super) struct Pulse {
    steady: Instant,
    wall: SystemTime,
}

impl Pulse {
    pub(super) fn now() -> Self {
        Self {
            steady: Instant::now(),
            wall: SystemTime::now(),
        }
    }

    // 取り消しが閲覧に届くまでの上限。
    pub(super) fn recent(&self) -> bool {
        self.age() < QUIET
    }

    #[cfg(test)]
    pub(super) fn ago(past: Duration) -> Self {
        Self {
            steady: Instant::now(),
            wall: SystemTime::now() - past,
        }
    }

    pub(super) fn age(&self) -> Duration {
        // OSによってはスリープ中に単調時計が進まない。時計を戻しても許可は延長しない。
        elapsed(
            self.steady.elapsed(),
            self.wall.elapsed().unwrap_or_default(),
        )
    }
}

fn elapsed(steady: Duration, wall: Duration) -> Duration {
    steady.max(wall)
}

fn remaining(age: Duration) -> Duration {
    LIMIT.saturating_sub(age)
}

fn retry(error: &str, age: Duration) -> bool {
    error == OFFLINE && !remaining(age).is_zero()
}

pub(super) fn watch(window: WebviewWindow, epoch: u64) {
    tauri::async_runtime::spawn(async move {
        loop {
            sleep(Duration::from_secs(2)).await;
            let state = window.state::<OwnerState>();
            if state.epoch.load(Ordering::Acquire) != epoch {
                break;
            }
            let Some(age) = state.age().await else { break };
            // 画面から正常に照会された直後は重ねて送らない。
            if age < QUIET {
                continue;
            }
            let Ok(mut local) = state.local.try_lock() else {
                continue;
            };
            let Some(account) = local.account.clone() else {
                break;
            };
            if state.epoch.load(Ordering::Acquire) != epoch {
                break;
            }
            match state.poll(&window, &mut local, &account, epoch).await {
                Ok(profile) if profile["phase"] == "live" => {}
                Ok(profile) => {
                    local.pending_end = Some(end_reason(profile["ended"].as_str()));
                    break;
                }
                Err(RETRYING) => {}
                Err(broker::BUSY) => break,
                Err(code) => {
                    local.pending_end = Some(code);
                    break;
                }
            }
        }
    });
}

impl OwnerState {
    async fn age(&self) -> Option<Duration> {
        self.live.lock().await.as_ref().map(|l| l.pulse.age())
    }

    async fn stop_unexpected(&self, window: &WebviewWindow, account: &Account, epoch: u64) -> LinkResult<()> {
        self.cut_if_current(epoch).await?;
        // 段2も、UNIHUB への知らせの返事（最長4秒）を待たずに止める（門が閉じているときは何もしない）
        window.state::<crate::remote_relay::app::RelayState>().owner_stopped();
        // 復帰のない回線でも、手元で止めたことを利用者に伝える。サーバーは期限でも失効させる。
        let stopped = timeout(
            Duration::from_secs(4),
            account.post(json!({"action":"stop"})),
        )
        .await;
        if !matches!(stopped, Ok(Ok(_))) {
            eprintln!("共有を停止しました。経路の片付けはUNIHUBで再確認します");
        }
        Ok(())
    }

    pub(super) async fn poll(
        &self,
        window: &WebviewWindow,
        local: &mut Local,
        account: &Arc<Account>,
        epoch: u64,
    ) -> LinkResult<Value> {
        let sharing = self.live.lock().await.is_some();
        let result = self.ask(window, local, account, epoch).await;
        // 直接接続が終了したら、窓が知らせを受ける前に残っている紐付けを外す。
        let relay = window.state::<crate::remote_relay::app::RelayState>();
        if sharing && self.live.lock().await.is_none() {
            relay.owner_stopped();
        }
        // 本人と PC の紐付けが済んだ応答だけを使う。番号の照合待ちはサインイン前。
        match &result {
            Ok(v) if matches!(v["phase"].as_str(), Some("paired" | "preparing" | "live"))
                && v["closing"] != true && self.epoch.load(Ordering::Acquire) == epoch => {
                self.desktop.paired(local.accepted, v);
                if self.desktop.open() {
                    self.desktop.restore_relay(window.app_handle());
                    local.direct=v["direct"]==true;
                }
            }
            // 期限切れは ask 内で接続を破棄し、既存の経路だけ後始末している。
            _ if local.account.is_none() => self.desktop.lock(),
            Err(code) if matches!(*code, OFFLINE | RETRYING | broker::BUSY) => {}
            _ => {
                if matches!(result, Ok(_) | Err(DENIED | "CONNECTION_DISABLED")) {
                    self.desktop.lock();
                }
                relay.pause_managed();
            }
        }
        result
    }

    async fn ask(
        &self,
        window: &WebviewWindow,
        local: &mut Local,
        account: &Arc<Account>,
        epoch: u64,
    ) -> LinkResult<Value> {
        let budget = self.age().await.map(remaining).unwrap_or(LIMIT);
        if budget.is_zero() {
            self.stop_unexpected(window, account, epoch).await?;
            return Err(IDLE);
        }
        // 返事の時刻ではなく、聞いた時刻から数える。
        let asked = Pulse::now();
        let reply = timeout(budget, self.until_cut(epoch,local.keep.poll(account)))
            .await
            .unwrap_or(Err(OFFLINE));
        if self.epoch.load(Ordering::Acquire) != epoch {
            return Err(broker::BUSY);
        }
        let response = match reply {
            Ok(data) => data,
            Err(error) => {
                if let Some(age) = self.age().await {
                    if retry(error, age) {
                        // 遠隔操作は通信が戻り、毎回の権限確認が成功するまで通らない。
                        return Err(RETRYING);
                    }
                    if error == OFFLINE {
                        self.stop_unexpected(window, account, epoch).await?;
                        return Err(IDLE);
                    }
                    self.cut_if_current(epoch).await?;
                }
                if local.keep.kept() || error == broker::SIGNED_OUT {
                    return Err(error);
                }
                if let Some(request) = cleanup_after_denial(
                    error,
                    &window.state::<crate::remote_relay::app::RelayState>(),
                ) {
                    local.peers.remove(None);
                    local.account = None;
                    local.accepted = false;
                    local.keep.discard().await;
                    self.desktop.lock();
                    self.policy.clear();
                    let old = account.clone();
                    tauri::async_runtime::spawn(async move {
                        if old.post(request).await.is_err() {
                            eprintln!("期限が切れた接続の終了を確認できませんでした");
                        }
                    });
                }
                return Err(error);
            }
        };
        let phase = response["phase"].as_str().unwrap_or_default();
        if local.keep.kept() && !matches!(phase, "paired" | "live" | "preparing") {
            if self.age().await.is_some() {
                self.stop_unexpected(window, account, epoch).await?;
            }
            return Err(OFFLINE);
        }
        if !matches!(phase, "new" | "matched" | "paired" | "live" | "preparing") {
            self.stop_unexpected(window, account, epoch).await?;
            return Err(ENDED);
        }
        if matches!(phase, "paired" | "live" | "preparing")
            && self
                .receive_rules(window, &response["limits"], matches!(phase, "live" | "preparing"))
                .await
                .is_err()
        {
            self.stop_unexpected(window, account, epoch).await?;
            return Err("CONNECTION_POLICY");
        }
        if local.accepted && matches!(phase, "paired" | "live" | "preparing") {
            local.keep.sync(account, &response).await?;
            if self.epoch.load(Ordering::Acquire) != epoch {
                return Err(broker::BUSY);
            }
            if local.keep.kept() {
                self.desktop.keep()
            }
        }
        let mut live = self.live.lock().await;
        if self.epoch.load(Ordering::Acquire) != epoch {
            return Err(broker::BUSY);
        }
        let mut visible = vec![];
        let mut ended = response["ended"].as_str();
        if phase != "live" || response["changed"] == true {
            let was_live = live.is_some();
            drop(live);
            if response["changed"] == true {
                local.peers.remove(None);
            }
            if was_live {
                self.cut_if_current(epoch).await?;
                ended.get_or_insert("ended");
            }
        } else {
            let active = live
                .as_mut()
                .filter(|item| !remaining(item.pulse.age()).is_zero());
            let Some(item) = active else {
                let code = if live.is_some() { IDLE } else { ENDED };
                drop(live);
                self.stop_unexpected(window, account, epoch).await?;
                return Err(code);
            };
            if !item.running()
                || response["generation"].as_str() != Some(item.port.service.generation())
            {
                drop(live);
                self.stop_unexpected(window, account, epoch).await?;
                return Err(ENDED);
            }
            let grants = response["grants"].as_array().filter(|rows| {
                rows.iter()
                    .all(|row| row["id"].as_str().is_some_and(valid_id))
            });
            let Some(grants) = grants else {
                drop(live);
                self.stop_unexpected(window, account, epoch).await?;
                return Err(ENDED);
            };
            let mut current = HashMap::new();
            for value in grants {
                let id = value["id"].as_str().ok_or(ENDED)?;
                if value["state"] == "active" {
                    // 残り時間の無い返事は0秒として扱い、読むたびに確かめる。
                    let left = Duration::from_secs(value["left"].as_u64().unwrap_or(0));
                    current.insert(id.to_owned(), left);
                }
                visible.push(json!({"id":id,"name":value["name"],"access":value["access"],"state":value["state"],
                    "code":value["code"],"key":value["key"],"expires":value["expires"]}));
            }
            item.pulse = Pulse::now();
            let service = item.port.service.clone();
            drop(live);
            service.retain(current, asked).await;
            if self.epoch.load(Ordering::Acquire) != epoch {
                return Err(broker::BUSY);
            }
        }
        Ok(
            json!({"phase":phase,"direct":response["direct"]==true,"host":account.id(),"grants":visible,"limits":response["limits"],
            "kept":local.keep.kept(),"noVault":local.keep.warning(),
            "hooks":response["hooks"],"code":response["code"],"expires":response["expires"],
            "ended":ended,"closing":response["closing"]==true}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sharing_pause_keeps_the_pc_registration() {
        assert_eq!(end_reason(Some("paused")), "CONNECTION_PAUSED");
        assert_eq!(end_reason(Some("idle")), IDLE);
        assert_eq!(end_reason(Some("policy")), "CONNECTION_POLICY");
        assert_eq!(end_reason(None), ENDED);
    }

    #[test]
    fn temporary_outage_is_not_a_revocation() {
        for age in [0, 15, 44] {
            assert!(retry(OFFLINE, Duration::from_secs(age)));
            assert!(!retry(DENIED, Duration::from_secs(age)));
            assert!(!retry("CONNECTION_DISABLED", Duration::from_secs(age)));
        }
        assert!(!retry(OFFLINE, LIMIT));
        assert_eq!(remaining(Duration::from_secs(44)), Duration::from_secs(1));
    }

    #[test]
    fn revoked_on_sleep_or_steady_timeout_even_if_clock_moves() {
        for (steady, wall) in [(1, 60), (50, 1), (45, 45)] {
            let age = elapsed(Duration::from_secs(steady), Duration::from_secs(wall));
            assert!(remaining(age).is_zero());
            assert!(!retry(OFFLINE, age));
        }
    }
}
