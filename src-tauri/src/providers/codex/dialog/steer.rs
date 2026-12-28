//! 公式の turn/steer で進行中の依頼に追送する。CLI が同じ依頼番号を返すまで受領扱いにしない。
use super::{failed, read, write, Control, ProviderError, Result};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncBufRead, AsyncWrite},
    sync::{mpsc, oneshot},
};

pub(super) struct Update {
    turn: String,
    text: String,
    confirm: oneshot::Sender<bool>,
}

fn unavailable() -> ProviderError {
    ProviderError::Session("STEER_UNAVAILABLE".into())
}

impl Control {
    pub(in crate::providers::codex) fn steer(
        &self,
        turn: &str,
        text: &str,
    ) -> std::result::Result<oneshot::Receiver<bool>, ProviderError> {
        let pending = self.pending.try_lock().map_err(|_| unavailable())?;
        if pending.is_some() || turn.is_empty() || turn.len() > 128 || text.trim().is_empty() {
            return Err(unavailable());
        }
        let (confirm, ack) = oneshot::channel();
        self.updates
            .try_send(Update { turn: turn.to_owned(), text: text.to_owned(), confirm })
            .map_err(|_| unavailable())?;
        Ok(ack)
    }
}

#[derive(Default)]
pub(super) struct InFlight {
    sequence: u32,
    pending: Option<(String, oneshot::Sender<bool>)>,
}

impl InFlight {
    pub(super) fn pending(&self) -> bool { self.pending.is_some() }

    /// 1行の途中で追送が来ても、読みかけの通知を捨てない。
    pub(super) async fn receive(
        &mut self,
        input: &mut (impl AsyncBufRead + Unpin),
        out: &mut (impl AsyncWrite + Unpin),
        thread: &str,
        turn: &str,
        queue: &mut mpsc::Receiver<Update>,
    ) -> Result<Value> {
        loop {
            let line = read(input);
            tokio::pin!(line);
            let packet = loop {
                tokio::select! {
                    // 出力が連続しても追送（待ち1件）を先に扱う。受領前の次の追送は断る。
                    biased;
                    Some(update) = queue.recv() => {
                        if update.turn != turn || update.confirm.is_closed() || self.pending.is_some() {
                            let _ = update.confirm.send(false);
                            continue;
                        }
                        self.sequence = self.sequence.checked_add(1).ok_or_else(failed)?;
                        let id = format!("uc-steer-{}", self.sequence);
                        write(out, json!({"id":id, "method":"turn/steer","params":{
                            "threadId":thread, "expectedTurnId":turn,
                            "input":[{"type":"text","text":update.text,"text_elements":[]}]
                        }})).await?;
                        self.pending = Some((id, update.confirm));
                    }
                    value = &mut line => break value?,
                }
            };
            if packet.get("method").is_some() {
                return Ok(packet);
            }
            let Some((id, ack)) = self.pending.take() else {
                return Err(failed());
            };
            if packet["id"] != id {
                return Err(failed());
            }
            let _ = ack.send(packet.get("error").is_none() && packet["result"]["turnId"] == turn);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn stale_cancelled_and_rejected_steers_do_not_leak_or_block_next() {
        let (tx, mut rx) = mpsc::channel(1);
        let mut flight = InFlight::default();
        let mut out = Vec::new();
        let queue = |turn: &str, text: &str| {
            let (confirm, ack) = oneshot::channel();
            tx.try_send(Update { turn: turn.into(), text: text.into(), confirm }).unwrap();
            ack
        };
        let mut input = &b"{\"method\":\"a\"}\n{\"method\":\"b\"}\n{\"method\":\"c\"}\n"[..];
        drop(queue("one", "取消"));
        flight.receive(&mut input, &mut out, "job", "one", &mut rx).await.unwrap();
        let stale = queue("old", "対象違い");
        flight.receive(&mut input, &mut out, "job", "one", &mut rx).await.unwrap();
        assert!(!stale.await.unwrap());
        assert!(out.is_empty());
        let first = queue("one", "第一");
        flight.receive(&mut input, &mut out, "job", "one", &mut rx).await.unwrap();
        let duplicate = queue("one", "重複");
        let mut denied = &b"{\"id\":\"uc-steer-1\",\"error\":{}}\n{\"method\":\"d\"}\n"[..];
        flight.receive(&mut denied, &mut out, "job", "one", &mut rx).await.unwrap();
        assert!(!duplicate.await.unwrap());
        assert!(!first.await.unwrap());
        let second = queue("one", "第二");
        let mut ok = &b"{\"id\":\"uc-steer-2\",\"result\":{\"turnId\":\"one\"}}\n{\"method\":\"e\"}\n"[..];
        flight.receive(&mut ok, &mut out, "job", "one", &mut rx).await.unwrap();
        assert!(second.await.unwrap());
        let sent: Vec<Value> = serde_json::Deserializer::from_slice(&out).into_iter()
            .collect::<std::result::Result<_, _>>().unwrap();
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[0]["params"]["input"][0]["text"], "第一");
        assert_eq!(sent[1]["params"]["input"][0]["text"], "第二");
    }

    // CLI が先に大量の通知を出しても、追送が出力の末尾まで待たされない。
    #[tokio::test]
    async fn steer_during_output_burst() {
        let (tx, mut rx) = mpsc::channel(1);
        let (confirm, mut ack) = oneshot::channel();
        tx.try_send(Update { turn: "live".into(), text: "追記".into(), confirm }).unwrap();
        let bytes = b"{\"method\":\"item/agentMessage/delta\"}\n".repeat(8192);
        let mut input = &bytes[..];
        let mut out = Vec::new();
        let mut flight = InFlight::default();
        let started = std::time::Instant::now();
        let mut consumed = 0;
        while !input.is_empty() && out.is_empty() {
            let packet = flight.receive(&mut input, &mut out, "job", "live", &mut rx).await.unwrap();
            assert_eq!(packet["method"], "item/agentMessage/delta");
            consumed += 1;
        }
        println!("STEER_METRIC queued_lines=8192 read_lines={consumed} sent={} elapsed_us={}",
                 !out.is_empty(), started.elapsed().as_micros());
        assert_eq!(consumed, 1);
        let sent: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(sent["params"]["threadId"], "job");
        assert_eq!(sent["params"]["expectedTurnId"], "live");
        assert_eq!(sent["method"], "turn/steer");
        assert!(ack.try_recv().is_err());
        let mut answer = &b"{\"id\":\"uc-steer-1\",\"result\":{\"turnId\":\"live\"}}\n{\"method\":\"ok\"}\n"[..];
        flight.receive(&mut answer, &mut out, "job", "live", &mut rx).await.unwrap();
        assert!(ack.await.unwrap());
    }
}
