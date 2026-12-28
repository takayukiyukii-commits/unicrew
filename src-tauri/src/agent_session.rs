//! 送信と終了の順序をAIの接続ごとに守る。別の接続の入出力は待たない。
//! T3 Code 64fe9a63 orchestrationV2.ts の forceStopThread と同様、対象は確認時の実行だけ。
use crate::providers::{images::InputImage, SessionHandle};
use tokio::sync::{watch, Mutex, MutexGuard};

const CLOSED: &str = "AGENT_CLOSING";
const WRONG_WINDOW: &str = "AGENT_STOP_CHANGED";

#[derive(Clone, Copy, PartialEq, PartialOrd)]
enum State {
    Active,
    Stopping,
    Force,
}

pub(super) struct Control {
    owner: String,
    state: watch::Sender<State>,
    inner: Mutex<Option<Box<dyn SessionHandle>>>,
}

pub(super) struct Operation<'a> {
    stop: watch::Receiver<State>,
    guard: MutexGuard<'a, Option<Box<dyn SessionHandle>>>,
}

impl Control {
    pub(super) fn new(owner: String, handle: Box<dyn SessionHandle>) -> Self {
        Self {
            owner,
            state: watch::channel(State::Active).0,
            inner: Mutex::new(Some(handle)),
        }
    }

    pub(super) fn closing(&self) -> bool {
        *self.state.borrow() != State::Active
    }

    pub(super) fn owned_by(&self, label: &str) -> bool {
        self.owner == label
    }

    pub(super) async fn operation(&self) -> Result<Operation<'_>, String> {
        if self.closing() {
            return Err(CLOSED.into());
        }
        let guard = self.inner.lock().await;
        let stop = self.state.subscribe();
        if *stop.borrow() != State::Active || guard.is_none() {
            return Err(CLOSED.into());
        }
        Ok(Operation { stop, guard })
    }

    pub(super) async fn stop(&self, owner: &str, force: bool) -> Result<(), String> {
        if force && owner != self.owner {
            return Err(WRONG_WINDOW.into());
        }
        let next = if force { State::Force } else { State::Stopping };
        self.state.send_if_modified(|state| {
            if *state >= next {
                return false;
            }
            *state = next;
            true
        });
        let mut guard = self.inner.lock().await;
        let Some(handle) = guard.as_mut() else {
            return Ok(());
        };
        let mut signal = self.state.subscribe();
        // 通常は入力を閉じる。相手が読まずに詰まった場合だけ確認後に待機を打ち切る。
        tokio::select! {
            biased;
            _ = signal.wait_for(|value| *value == State::Force) => {}
            _ = handle.close_input() => {}
        }
        // ここからの終了確認は途中で破棄しない。失敗時は作業場所の保護も残す。
        handle.stop().await.map_err(|e| e.to_string())?;
        *guard = None;
        Ok(())
    }
}

impl Operation<'_> {
    /// 受領の応答待ちでは接続の鍵を離す。停止・本人確認をふさがない。
    pub(super) fn steer(mut self, turn: &str, text: &str) -> Result<tokio::sync::oneshot::Receiver<bool>, String> {
        self.guard.as_mut().ok_or(CLOSED)?.steer(turn, text).map_err(Into::into)
    }

    pub(super) async fn follow_up(&mut self, text: &str, tools: &[String], wait: bool) -> Result<bool, String> {
        if *self.stop.borrow() != State::Active { return Err(CLOSED.into()); }
        let handle = self.guard.as_mut().ok_or(CLOSED)?;
        tokio::select! {
            biased;
            _ = self.stop.wait_for(|value| *value == State::Force) => Err(CLOSED.into()),
            result = handle.follow_up(text, tools, wait) => result.map_err(Into::into),
        }
    }

    pub(super) async fn compact(&mut self) -> Result<(), String> {
        let handle = self.guard.as_mut().ok_or(CLOSED)?;
        tokio::select! {
            biased;
            _ = self.stop.wait_for(|value| *value == State::Force) => Err(CLOSED.into()),
            result = handle.compact_context() => result.map_err(Into::into),
        }
    }

    pub(super) async fn message(
        &mut self,
        text: &str,
        images: &[InputImage],
    ) -> Result<(), String> {
        let handle = self.guard.as_mut().ok_or(CLOSED)?;
        tokio::select! {
            biased;
            _ = self.stop.wait_for(|value| *value == State::Force) => Err(CLOSED.into()),
            result = handle.send_user_message_with_images(text, images) => result.map_err(Into::into),
        }
    }

    pub(super) async fn permission(
        &mut self,
        request_id: &str,
        decision: &str,
    ) -> Result<(), String> {
        let handle = self.guard.as_mut().ok_or(CLOSED)?;
        tokio::select! {
            biased;
            _ = self.stop.wait_for(|value| *value == State::Force) => Err(CLOSED.into()),
            result = handle.send_permission_response(request_id, decision) => result.map_err(Into::into),
        }
    }

    pub(super) async fn app(&mut self, line: &str) -> Result<(), String> {
        let handle = self.guard.as_mut().ok_or(CLOSED)?;
        tokio::select! {
            biased;
            _ = self.stop.wait_for(|value| *value == State::Force) => Err(CLOSED.into()),
            result = handle.send_app_line(line) => result.map_err(Into::into),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::types::ProviderError;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tokio::sync::Notify;
    use tokio::time::{timeout, Duration};

    #[derive(Default)]
    struct Observed {
        writing: Notify,
        closing: Notify,
        stops: AtomicUsize,
    }
    struct Fake {
        seen: Arc<Observed>,
        fail_once: bool,
    }
    #[async_trait::async_trait]
    impl SessionHandle for Fake {
        async fn follow_up(&mut self, _: &str, _: &[String], _: bool) -> Result<bool, ProviderError> {
            Ok(true)
        }
        async fn send_user_message(&mut self, _: &str) -> Result<(), ProviderError> {
            self.seen.writing.notify_one();
            std::future::pending().await
        }
        async fn send_permission_response(
            &mut self,
            _: &str,
            _: &str,
        ) -> Result<(), ProviderError> {
            self.send_user_message("").await
        }
        async fn close_input(&mut self) {
            self.seen.closing.notify_one();
            std::future::pending().await
        }
        async fn stop(&mut self) -> Result<(), ProviderError> {
            self.seen.stops.fetch_add(1, Ordering::SeqCst);
            if std::mem::take(&mut self.fail_once) {
                return Err(ProviderError::Session("test".into()));
            }
            Ok(())
        }
    }
    fn fixture(fail_once: bool) -> (Arc<Control>, Arc<Observed>) {
        let seen = Arc::new(Observed::default());
        let fake = Fake {
            seen: seen.clone(),
            fail_once,
        };
        (Arc::new(Control::new("main".into(), Box::new(fake))), seen)
    }

    #[tokio::test]
    async fn follow_up_rechecks_stop_even_after_acquiring_the_session() {
        for state in [State::Stopping, State::Force] {
            let (agent, _) = fixture(false);
            let mut op = agent.operation().await.unwrap();
            agent.state.send_replace(state);
            assert_eq!(op.follow_up("遅い指示", &["a".into()], false).await.unwrap_err(), CLOSED);
            assert!(agent.operation().await.is_err());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn force_interrupts_only_the_selected_write_or_permission() {
        for permission in [false, true] {
            let (agent, observed) = fixture(false);
            let (other, other_events) = fixture(false);
            timeout(Duration::from_secs(2), async {
                let pending = agent.clone();
                let op = tokio::spawn(async move {
                    let mut action = pending.operation().await.unwrap();
                    if permission {
                        action.permission("one", "deny").await
                    } else {
                        action.message("test", &[]).await
                    }
                });
                observed.writing.notified().await;
                assert_eq!(
                    agent.stop("elsewhere", true).await.unwrap_err(),
                    WRONG_WINDOW
                );
                assert!(!agent.closing());
                assert!(!op.is_finished());
                assert!(other.operation().await.is_ok());
                agent.stop("main", true).await.unwrap();
                assert_eq!(op.await.unwrap().unwrap_err(), CLOSED);
                assert!(agent.operation().await.is_err());
                agent.stop("main", true).await.unwrap();
                assert_eq!(observed.stops.load(Ordering::SeqCst), 1);
                assert!(!other.closing());
                assert_eq!(other_events.stops.load(Ordering::SeqCst), 0);
            })
            .await
            .unwrap();
        }
    }

    #[tokio::test(start_paused = true)]
    async fn force_releases_a_stalled_close_and_normal_stop_does_not_repeat_it() {
        let (agent, observed) = fixture(false);
        timeout(Duration::from_secs(2), async {
            let current = agent.clone();
            let waiting = tokio::spawn(async move { current.stop("main", false).await });
            observed.closing.notified().await;
            assert!(agent.closing());
            assert!(agent.operation().await.is_err());
            assert!(!waiting.is_finished());
            agent.stop("main", true).await.unwrap();
            waiting.await.unwrap().unwrap();
            assert_eq!(observed.stops.load(Ordering::SeqCst), 1);
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn unconfirmed_stop_stays_locked_until_a_real_retry_succeeds() {
        let (agent, observed) = fixture(true);
        assert!(agent.stop("main", true).await.is_err());
        assert!(agent.closing());
        assert!(agent.operation().await.is_err());
        agent.stop("main", true).await.unwrap();
        assert_eq!(observed.stops.load(Ordering::SeqCst), 2);
    }
}
