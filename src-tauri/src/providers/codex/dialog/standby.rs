//! 招待を出した親が担当の返事を受け取る時など、同じ会話へ続けて送るときだけ橋を残す。
//! 一度でも道具を使った接続は残さない。後の停止で先に起動した開発用サーバーを巻き込まないため。
use super::{read, Dialog, Event, Result};
use serde_json::Value;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock,
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite},
    sync::{oneshot, watch, Mutex, Semaphore},
    time::timeout,
};

static SPACES: Semaphore = Semaphore::const_new(2);
static ACCOUNT: LazyLock<watch::Sender<()>> = LazyLock::new(|| watch::channel(()).0);
const IDLE: Duration = Duration::from_secs(35);

pub(crate) fn invalidate() {
    ACCOUNT.send_replace(());
}

type Ready = oneshot::Sender<String>;
struct Offer {
    thread: String,
    claim: oneshot::Sender<oneshot::Sender<Ready>>,
}

#[derive(Clone, Default)]
pub(super) struct Standby(Arc<Mutex<Option<Offer>>>);

impl Standby {
    /// 待機の期限と競合しても本文を渡すのは一度。渡した後の失敗を再送しない。
    pub(super) async fn submit(&self, thread: &str, text: &str) -> bool {
        let Some(offer) = self.0.lock().await.take() else {
            return false;
        };
        let (claim, accepted) = oneshot::channel();
        if thread != offer.thread || offer.claim.send(claim).is_err() {
            return false;
        }
        match timeout(Duration::from_secs(1), accepted).await {
            Ok(Ok(ready)) => ready.send(text.to_owned()).is_ok(),
            _ => false,
        }
    }
}

pub(super) struct Policy {
    pub(super) slot: Standby,
    plain: AtomicBool,
    login: watch::Receiver<()>,
}

impl Policy {
    pub(super) fn new(plain: bool) -> Self {
        Self {
            slot: Standby::default(),
            plain: AtomicBool::new(plain),
            login: ACCOUNT.subscribe(),
        }
    }

    pub(super) fn retire(&self) {
        self.plain.store(false, Ordering::Release);
    }

    pub(super) fn observe(&self, packet: &Value) {
        let method = packet["method"].as_str();
        if packet.get("id").is_some()
            || matches!(method, Some("account/updated" | "account/login/completed"))
            || matches!(method, Some("item/started" | "item/completed"))
                && !matches!(
                    packet["params"]["item"]["type"].as_str(),
                    Some("reasoning" | "userMessage" | "agentMessage" | "plan")
                )
        {
            self.retire();
        }
    }

    fn eligible(&self) -> bool {
        self.plain.load(Ordering::Acquire) && matches!(self.login.has_changed(), Ok(false))
    }
}

async fn accept(
    input: &mut (impl AsyncBufRead + Unpin),
    thread: &str,
    mut claims: oneshot::Receiver<oneshot::Sender<Ready>>,
) -> Option<oneshot::Sender<Ready>> {
    loop {
        // fill_buf は取り消しても読みかけを失わない。途中の行があれば最後まで照合してから受ける。
        tokio::select! {
            biased;
            buffer = input.fill_buf() => {
                if buffer.ok()?.is_empty() {return None}
                let packet = read(input).await.ok()?;
                if packet.get("id").is_some() {return None}
                match packet["method"].as_str()? {
                    "thread/status/changed" if packet["params"]["threadId"] == thread
                        && packet["params"]["status"]["type"] == "idle" => {}
                    "account/rateLimits/updated" => {}
                    _ => return None,
                }
            }
            signal = &mut claims => return signal.ok(),
        }
    }
}

impl Dialog {
    async fn next_turn(
        &self,
        input: &mut (impl AsyncBufRead + Unpin),
        out: &mut (impl AsyncWrite + Unpin),
        usage: Option<Value>,
    ) -> Option<(String, String)> {
        let tell = || {
            self.event(Event::Result {
                session_id: self.sid.clone(),
                subtype: "success".into(),
                cost_usd: None,
                usage,
            })
        };
        let thread = self.thread.lock().await.clone();
        let Some((thread, _space)) = thread
            .filter(|_| self.keep.eligible())
            .zip(SPACES.try_acquire().ok())
        else {
            let _ = tell();
            return None;
        };
        let (claim, mut requests) = oneshot::channel();
        *self.keep.slot.0.lock().await = Some(Offer {
            thread: thread.clone(),
            claim,
        });
        tell().ok()?;
        let mut login = self.keep.login.clone();
        // 実際の返答と次の依頼を待たせない。途中で次の依頼が来たら標準の再開経路へ戻す。
        if let Some(turn) = self.sample_turn.lock().await.take() {
            let sampled = tokio::select! {
                biased;
                _ = login.changed() => false,
                _ = &mut requests => false,
                done = timeout(Duration::from_secs(10), self.sample(input, out, &thread, &turn)) =>
                    matches!(done, Ok(Ok(()))),
            };
            if !sampled {
                self.keep.slot.0.lock().await.take();
                return None;
            }
        }
        let result = tokio::select! {
            biased;
            _ = login.changed() => None,
            result = timeout(IDLE, accept(input, &thread, requests)) => result.ok().flatten(),
        };
        self.keep.slot.0.lock().await.take();
        let request = result?;
        if !self.keep.eligible() {
            return None;
        }
        let (ready, received) = oneshot::channel();
        request.send(ready).ok()?;
        // ここからは期限で切らない。本文を受け取れた場合は上位で再起動しない。
        Some((thread, received.await.ok()?))
    }

    pub(super) async fn after(
        &self,
        input: &mut (impl AsyncBufRead + Unpin),
        out: &mut (impl AsyncWrite + Unpin),
        finished: &AtomicBool,
        mut result: Result<Option<Value>>,
    ) {
        loop {
            self.pending.lock().await.take();
            let usage = match result {
                Ok(usage) => usage,
                Err(message) => {
                    let _ = self.event(Event::TurnEnded);
                    let _ = self.event(Event::Error {
                        session_id: self.sid.clone(),
                        message,
                    });
                    return;
                }
            };
            finished.store(true, Ordering::Release);
            let Some((thread, text)) = self.next_turn(input, out, usage).await else {
                return;
            };
            finished.store(false, Ordering::Release);
            result = self.turn(input, out, &thread, true, &text, vec![]).await;
        }
    }
}

#[cfg(test)]
impl Policy {
    pub(super) fn replace_login_for_test(&mut self) {
        let (tx, rx) = watch::channel(());
        self.login = rx;
        tx.send_replace(());
    }
}
