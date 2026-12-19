//! 同じ本人の別PC。移動の要約・空き具合・新しい仕事を直接交換する。
use super::{
    broker::{self, Account, OFFLINE},
    crypto::{Channel, Handshake, Packet},
    port::Message,
    valid_id, Access, LinkResult, DENIED,
};
use serde_json::{json, Value};
use std::{collections::HashMap, time::Duration};

// 空き具合の回答は決めた幅の数値だけを通す。
fn capacity(msg: &Value) -> LinkResult<Value> {
    if msg["status"] == "refused" {
        return Ok(json!({"status":"refused"}));
    }
    if msg["status"] != "ready" {
        return Err(DENIED);
    }
    let weight = msg["weight"]
        .as_u64()
        .filter(|n| (1..=3).contains(n))
        .ok_or(DENIED)?;
    let free = |key: &str| msg[key].as_u64().filter(|n| *n <= 100).ok_or(DENIED);
    Ok(json!({"status":"ready","weight":weight,"cpu":free("cpu")?,"ram":free("ram")?}))
}

// 送信側の画面で確認したJPEGの画像だけを、改めて項目を絞って返す。
fn picture(msg: &Value) -> LinkResult<Value> {
    if msg["status"] == "missing" {
        return Ok(json!({"status":"missing"}));
    }
    if msg["status"] != "ready" { return Err(DENIED); }
    let port = msg["port"].as_u64().filter(|n| (1024..=65535).contains(n)).ok_or(DENIED)?;
    let image = msg["image"].as_str().filter(|s| {
        s.len() <= 160000 && s.len() % 4 == 0 && s.starts_with("/9j/") &&
            s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'+' | b'='))
    }).ok_or(DENIED)?;
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(image).map_err(|_| DENIED)?;
    if !bytes.ends_with(&[0xff,0xd9]) {return Err(DENIED)}
    let (width,height)=image::ImageReader::with_format(std::io::Cursor::new(bytes),image::ImageFormat::Jpeg)
        .into_dimensions().map_err(|_| DENIED)?;
    if !(1..=1400).contains(&width)||!(1..=1200).contains(&height) {return Err(DENIED)}
    Ok(json!({"status":"ready","port":port,"image":image}))
}

enum Peer {
    New {
        handshake: Handshake,
        target: String,
    },
    Linked {
        channel: Channel,
        target: String,
        generation: String,
    },
}
#[derive(Default)]
pub struct Peers(HashMap<String, Peer>);
impl Peers {
    pub fn remove(&mut self, id: Option<&str>) {
        if let Some(id) = id {
            self.0.remove(id);
        } else {
            self.0.clear();
        }
    }
    pub async fn list(&mut self, account: &Account) -> LinkResult<Value> {
        let mut response = account.post(json!({"action":"peers"})).await?;
        let peers = response["peers"].as_array_mut().ok_or(DENIED)?;
        self.0
            .retain(|id, _| peers.iter().any(|p| p["link"] == id.as_str()));
        for p in peers.iter_mut() {
            let Some(link) = p["link"].as_str() else {
                continue;
            };
            if !self.0.contains_key(link) {
                p["state"] = json!("detached");
            }
        }
        Ok(json!(peers))
    }
    pub async fn invite(&mut self, account: &Account, target: &str) -> LinkResult<Value> {
        if !valid_id(target) || self.0.len() >= 8 || target == account.id() {
            return Err(DENIED);
        }
        let (step, key) = Handshake::new()?;
        let link = account
            .post(json!({"action":"invite","target":target,"key":key}))
            .await?;
        let id = link["id"].as_str().filter(|s| valid_id(s)).ok_or(DENIED)?;
        if link["host"] != target {
            return Err(DENIED);
        }
        self.0.insert(
            id.to_owned(),
            Peer::New {
                handshake: step,
                target: target.to_owned(),
            },
        );
        Ok(json!({"id":id,"host":target,"code":link["code"],"expires":link["expires"]}))
    }
    pub async fn send(
        &mut self,
        account: &Account,
        id: &str,
        request: Message,
    ) -> LinkResult<Value> {
        if !valid_id(id) || !self.0.contains_key(id) || !request.allowed(Access::Transfer) {
            return Err(DENIED);
        }
        let params = account.post(json!({"action":"peerState","id":id})).await?;
        if params["state"] != "active" || params["access"] != "transfer" {
            return Err(DENIED);
        }
        let generation = params["generation"]
            .as_str()
            .filter(|s| valid_id(s))
            .ok_or(DENIED)?;
        let key = params["key"]
            .as_str()
            .filter(|key| broker::valid_public(key))
            .ok_or(DENIED)?;
        if matches!(self.0.get(id), Some(Peer::New { .. })) {
            let Some(Peer::New { handshake, target }) = self.0.remove(id) else {
                return Err(DENIED);
            };
            if params["host"] != target {
                return Err(DENIED);
            }
            let channel = handshake.finish(key, id, generation, Access::Transfer)?;
            self.0.insert(
                id.to_owned(),
                Peer::Linked {
                    channel,
                    target,
                    generation: generation.to_string(),
                },
            );
        }
        let Some(Peer::Linked {
            channel,
            target,
            generation: shared,
        }) = self.0.get_mut(id)
        else {
            return Err(DENIED);
        };
        if shared != generation || params["host"] != target.as_str() {
            return Err(DENIED);
        }
        let body = serde_json::to_vec(&request).map_err(|_| DENIED)?;
        if body.len() > 512 * 1024 {
            return Err("CONNECTION_SIZE");
        }
        let packet = channel.request(body)?;
        let host = match &params["address"] {
            Value::Null => broker::domain(generation)?,
            Value::String(value) => super::tail::address(value)?.to_owned(),
            _ => return Err(DENIED),
        };
        let url = format!("https://{}/unicrew/v1", host);
        let res = broker::http()?
            .post(url)
            .timeout(Duration::from_secs(21))
            .json(&packet)
            .send()
            .await
            .map_err(|_| OFFLINE)?;
        if res.status().is_success()
            && (res.status() != reqwest::StatusCode::OK
                || params["address"].is_null() && !broker::filtered(res.headers())
                || res.headers().get("content-type").is_none_or(|v| v != "application/json"))
        {
            return Err(DENIED);
        }
        let is_page = matches!(&request, Message::Page {});
        let limit = if is_page { 224 * 1024 } else { 16 * 1024 };
        let reply: Packet = broker::response(res, limit).await?;
        let msg: Value = serde_json::from_slice(&channel.receive(reply)?).map_err(|_| DENIED)?;
        if is_page { return picture(&msg); }
        if matches!(request, Message::Capacity { .. }) {
            return capacity(&msg);
        }
        if !matches!(
            msg["status"].as_str(),
            Some("pending" | "received" | "refused" | "missing")
        ) {
            return Err(DENIED);
        }
        Ok(json!({"status":msg["status"]}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reviewed_picture_does_not_carry_hidden_metadata() {
        use base64::Engine;
        let mut data=Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut data).encode(&[60,80,120],1,1,image::ExtendedColorType::Rgb8).unwrap();
        let picture_data=base64::engine::general_purpose::STANDARD.encode(data);
        let msg = json!({"status":"ready","image":picture_data,"port":3020,"url":"omitted"});
        assert_eq!(picture(&msg).unwrap(), json!({"status":"ready","image":picture_data,"port":3020}));
        for (key, value) in [("port",json!(80)),("port",json!(70000)),("image",json!("not a page")),("image",json!("/9j/AAA=")),
            ("image",json!("/9j/".repeat(41000))),("status",json!("pending"))] {
            let mut bad=msg.clone();
            bad[key]=value;
            assert!(picture(&bad).is_err());
        }
    }
    #[test]
    fn capacity_drops_fields_other_than_valid_percentages_and_preference() {
        let msg = json!({"status":"ready","cpu":0,"ram":100,"weight":2,"project":"local"});
        assert_eq!(
            capacity(&msg).unwrap(),
            json!({"status":"ready","cpu":0,"ram":100,"weight":2})
        );
        for (key, value) in [
            ("weight", json!(0)),
            ("cpu", json!(101)),
            ("ram", json!(-1)),
            ("ram", json!("22")),
        ] {
            let mut wrong = msg.clone();
            wrong[key] = value;
            assert!(capacity(&wrong).is_err());
        }
    }
}
