//! 契約の利用枠だけを読む。会話や作業場所は開かず、上限の解除・購入は行わない。
use super::{json, response, write, AsyncBufRead, AsyncWrite, Result, Value};

pub(crate) async fn read_account_limits(
    input: &mut (impl AsyncBufRead + Unpin),
    out: &mut (impl AsyncWrite + Unpin),
) -> Result<Value> {
    write(
        out,
        json!({"method":"initialize","id":1,"params":{
            "clientInfo":{"name":"unicrew","title":"UNICREW","version":env!("CARGO_PKG_VERSION")},
            "capabilities":{"experimentalApi":false}
        }}),
    )
    .await?;
    response(input, 1).await?;
    write(out, json!({"method":"initialized","params":{}})).await?;
    write(out, json!({"method":"account/rateLimits/read","id":2})).await?;
    response(input, 2).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_requests_limits_and_never_opens_a_thread() {
        let mut input = &b"{\"id\":1,\"result\":{}}\n{\"method\":\"account/updated\",\"params\":{}}\n{\"id\":2,\"result\":{\"rateLimits\":{}}}\n"[..];
        let mut out = vec![];
        let answer = read_account_limits(&mut input, &mut out).await.unwrap();
        assert_eq!(answer, json!({"rateLimits":{}}));
        let calls: Vec<Value> = std::str::from_utf8(&out)
            .unwrap()
            .lines()
            .map(|s| serde_json::from_str(s).unwrap())
            .collect();
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[0]["method"], "initialize");
        assert_eq!(calls[1]["method"], "initialized");
        assert_eq!(calls[2], json!({"method":"account/rateLimits/read","id":2}));
        let mut reject = &b"{\"id\":1,\"result\":{}}\n{\"id\":2,\"method\":\"item/tool/requestUserInput\",\"params\":{}}\n"[..];
        assert!(read_account_limits(&mut reject, &mut vec![]).await.is_err());
    }
}
