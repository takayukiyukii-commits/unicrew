//! スマホの共有。直接接続の期限・中継の札・窓からの応答は別々に扱う。
use super::*;
use crate::remote_relay::app::RelayState;
use tauri::Emitter;

pub(crate) fn interval(success: bool, random: u64) -> Duration {
    Duration::from_secs(if success { 90 + random % 61 } else { 60 })
}

fn delay(success: bool) -> Duration {
    let mut bytes = [0; 8];
    let n = if getrandom::fill(&mut bytes).is_ok() {
        u64::from_le_bytes(bytes)
    } else {
        30
    };
    interval(success, n)
}

fn reason(code: &str) -> &'static str {
    match code {
        "clock" => "CONNECTION_CLOCK",
        "limit" => "CONNECTION_PCS",
        "storage" => "CONNECTION_STORAGE",
        "tls" => "CONNECTION_TLS",
        "offline" => "CONNECTION_OFFLINE",
        "disabled" => "CONNECTION_DISABLED",
        _ => "CONNECTION_RELAY",
    }
}

fn allowed(policy: &policy::Policy, ask: bool) -> LinkResult<bool> {
    if !policy.allowed(Access::View) || policy.conversation(ask).is_err() {
        return Err("CONNECTION_POLICY");
    }
    Ok(policy.allowed(Access::Control))
}

impl OwnerState {
    pub(super) async fn begin_relay(
        &self,
        window: &WebviewWindow,
        account: &Arc<Account>,
        scope: &str,
        epoch: u64,
        ask: bool,
        notify: bool,
    ) -> LinkResult<()> {
        let relay = window.state::<RelayState>();
        let control = allowed(&self.policy, ask)?;
        relay.owner_shared(scope);
        relay.restrict_control(control);
        relay.set_notifications(notify)?;
        let start = async {
            timeout(
                Duration::from_secs(15),
                relay.renew(window.app_handle(), account),
            )
            .await
            .map_err(|_| "CONNECTION_RELAY_TIMEOUT")?
            .map_err(reason)
        };
        if let Err(error) = self.until_cut(epoch, start).await {
            relay.owner_stopped();
            return Err(error);
        }
        if self.epoch.load(Ordering::Acquire) != epoch || !relay.sharing() {
            relay.owner_stopped();
            return Err(broker::BUSY);
        }
        watch(window.clone(), scope.to_string(), epoch, ask);
        Ok(())
    }
}

fn ended(window: &WebviewWindow, scope: &str, error: &str) {
    if window
        .emit("remote-relay://ended", json!({"scope":scope,"error":error}))
        .is_err()
    {
        eprintln!("共有終了の合図を送れませんでした");
    }
}

fn watch(window: WebviewWindow, scope: String, epoch: u64, ask: bool) {
    let (w, id) = (window.clone(), scope.clone());
    // 通信が遅くても、窓への合図は止めない。スリープ中を応答なしの回数に含めない。
    tauri::async_runtime::spawn(async move {
        loop {
            sleep(Duration::from_secs(1)).await;
            let owner = w.state::<OwnerState>();
            let relay = w.state::<RelayState>();
            if owner.epoch.load(Ordering::Acquire) != epoch || !relay.sharing_scope(&id) {
                break;
            }
            let blocked = relay.off_by_policy();
            if blocked || relay.missed_window() {
                relay.owner_stopped();
                ended(
                    &w,
                    &id,
                    if blocked {
                        "CONNECTION_POLICY"
                    } else {
                        "CONNECTION_ENDED"
                    },
                );
                break;
            }
            if w.emit("remote-relay://pulse", &id).is_err() {
                eprintln!("会話の更新を窓に伝えられませんでした");
            }
        }
    });
    // 1つの周期でサインイン・組織の制限・札を更新。窓の時計にも、その応答にも依存しない。
    tauri::async_runtime::spawn(async move {
        let owner = window.state::<OwnerState>();
        let relay = window.state::<RelayState>();
        let mut since = pulse::Pulse::now();
        let mut next = delay(true);
        loop {
            sleep(Duration::from_secs(1)).await;
            if owner.epoch.load(Ordering::Acquire) != epoch || !relay.sharing_scope(&scope) {
                break;
            }
            if since.age() < next {
                continue;
            }
            let Ok(mut local) = owner.local.try_lock() else {
                continue;
            };
            let Some(account) = local.account.clone() else {
                relay.owner_stopped();
                break;
            };
            since = pulse::Pulse::now();
            let result = owner.poll(&window, &mut local, &account, epoch).await;
            drop(local);
            if owner.epoch.load(Ordering::Acquire) != epoch || !relay.sharing_scope(&scope) {
                ended(&window, &scope, result.err().unwrap_or("CONNECTION_ENDED"));
                break;
            }
            match result {
                Ok(profile) if profile["phase"] == "paired" && profile["closing"] != true => {
                    let Ok(control) = allowed(&owner.policy, ask) else {
                        relay.owner_stopped();
                        ended(&window, &scope, "CONNECTION_POLICY");
                        break;
                    };
                    relay.restrict_control(control);
                    if window
                        .emit(
                            "remote-relay://profile",
                            json!({"scope":scope,"profile":profile}),
                        )
                        .is_err()
                    {
                        eprintln!("共有の制限を窓に伝えられませんでした");
                    }
                    next = delay(
                        owner
                            .until_cut(epoch, relay.renew(window.app_handle(), &account))
                            .await
                            .is_ok(),
                    );
                }
                Err(OFFLINE | broker::BUSY | "CONNECTION_DISABLED") => next = delay(false),
                other => {
                    relay.owner_stopped();
                    ended(&window, &scope, other.err().unwrap_or("CONNECTION_ENDED"));
                    break;
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closed_intake_keeps_its_own_reason() {
        assert_eq!(reason("disabled"), "CONNECTION_DISABLED");
        assert_eq!(reason("limit"), "CONNECTION_PCS");
        assert_eq!(reason("closed"), "CONNECTION_RELAY");
    }

    #[test]
    fn policy_controls_sharing_and_operation_separately() {
        let policy = policy::Policy::default();
        for (remote, ask, expected) in [
            ("control", false, Ok(true)),
            ("view", false, Ok(false)),
            ("off", false, Err("CONNECTION_POLICY")),
            ("control", true, Err("CONNECTION_POLICY")),
        ] {
            policy
                .update(
                    &json!({"remote":remote,"askOnly":ask,"outside":false}),
                    false,
                )
                .unwrap();
            assert_eq!(allowed(&policy, false), expected);
            if ask {
                assert_eq!(allowed(&policy, true), Ok(true))
            }
        }
    }
}
