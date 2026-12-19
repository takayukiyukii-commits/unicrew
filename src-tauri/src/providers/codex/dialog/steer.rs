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
                    biased;
                    value = &mut line => break value?,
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
