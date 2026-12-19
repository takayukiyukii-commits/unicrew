use super::*;

// 圧縮要求に対する空の返事は受付だけ。開始したターンに圧縮の記録と成功がそろうまで待つ。
impl Dialog {
    pub(super) async fn shorten(
        &self,
        input: &mut (impl AsyncBufRead + Unpin),
        out: &mut (impl AsyncWrite + Unpin),
        thread: &str,
    ) -> Result<Option<Value>> {
        write(
            out,
            json!({"method":"thread/compact/start","params":{"threadId":thread},"id":3}),
        )
        .await?;
        let mut acknowledged = false;
        let mut turn = None;
        let mut boundary = false;
        let mut finished = false;
        let mut total = None;
        while !acknowledged || !finished {
            let packet = read(input).await?;
            if let Some(id) = packet.get("id") {
                if *id != 3
                    || packet.get("method").is_some()
                    || acknowledged
                    || !packet["result"].is_object()
                    || packet.get("error").is_some()
                {
                    return Err(failed());
                }
                acknowledged = true;
                continue;
            }
            let p = &packet["params"];
            if p["threadId"] != thread {
                continue;
            }
            match packet["method"].as_str() {
                Some("turn/started") if turn.is_none() => {
                    turn = Some(number(&p["turn"]["id"])?);
                }
                Some("turn/started") => return Err(failed()),
                Some("item/completed") if p["item"]["type"] == "contextCompaction" => {
                    if turn.is_none() || turn.as_deref() != p["turnId"].as_str() {
                        return Err(failed());
                    }
                    boundary = true;
                }
                Some("thread/tokenUsage/updated")
                    if turn.is_some() && turn.as_deref() == p["turnId"].as_str() =>
                {
                    total = usage(&p["tokenUsage"]["total"]);
                }
                Some("turn/completed") => {
                    if !boundary
                        || turn.as_deref() != p["turn"]["id"].as_str()
                        || p["turn"]["status"] != "completed"
                    {
                        return Err(failed());
                    }
                    finished = true;
                }
                _ => {}
            }
        }
        self.event(Event::ContextCompacted {
            session_id: self.sid.clone(),
        })?;
        if let Some(total) = total {
            let before = super::super::TOTALS
                .lock()
                .await
                .insert(thread.to_string(), total.clone());
            return Ok(super::super::used_this_turn(before.as_ref(), &total));
        }
        Ok(None)
    }
}
