//! ACP の累計を返信ごとの記録に変換する。接続ごとに新しい集計を作り、本文は保持しない。
//! https://agentclientprotocol.com/rfds/session-usage
//! https://agentclientprotocol.com/rfds/token-usage

use agent_client_protocol::schema::UsageUpdate;
use serde::Deserialize;
use serde_json::{json, Value};

// 表示と保存は JavaScript の整数。大きすぎる値は丸めて予算判定に渡さない。
const MAX_SAFE: u64 = (1 << 53) - 1;

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tokens {
    total_tokens: u64,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
}

impl Tokens {
    const ZERO: Self = Self {
        total_tokens: 0,
        input_tokens: Some(0),
        output_tokens: Some(0),
    };

    fn read(value: &Value) -> Option<Self> {
        let item = Self::deserialize(value).ok()?;
        if item.total_tokens > MAX_SAFE
            || item.input_tokens.is_some_and(|n| n > item.total_tokens)
            || item.output_tokens.is_some_and(|n| n > item.total_tokens)
            || item
                .input_tokens
                .zip(item.output_tokens)
                .is_some_and(|(i, o)| i + o != item.total_tokens)
        {
            return None;
        }
        Some(item)
    }

    fn delta(self, old: Self) -> Option<Value> {
        let total = self.total_tokens.checked_sub(old.total_tokens)?;
        if total == 0 {
            return None;
        }
        // 入力にはキャッシュ分、出力には推論分が含まれる。内訳は二重に足さない。
        let input = self
            .input_tokens
            .zip(old.input_tokens)
            .and_then(|(n, base)| n.checked_sub(base));
        let output = self
            .output_tokens
            .zip(old.output_tokens)
            .and_then(|(n, base)| n.checked_sub(base));
        if let Some((i, o)) = input.zip(output).filter(|(i, o)| i + o == total) {
            Some(json!({ "input_tokens": i, "output_tokens": o }))
        } else {
            // 合計だけの場合、入力・出力の単価を当てはめない。
            Some(json!({ "unsplit_tokens": total }))
        }
    }
}

struct Counter<T> {
    last: Option<T>,
    start: Option<T>,
    updated: bool,
}

impl<T: Copy> Counter<T> {
    fn fresh(zero: T) -> Self {
        Self {
            last: Some(zero),
            start: None,
            updated: false,
        }
    }

    fn resumed() -> Self {
        Self {
            last: None,
            start: None,
            updated: false,
        }
    }

    fn begin(&mut self) {
        self.start = self.last;
        self.updated = false;
    }

    fn observe(&mut self, next: Option<T>, monotonic: impl FnOnce(T, T) -> bool) {
        if !self
            .last
            .zip(next)
            .is_some_and(|(old, new)| monotonic(old, new))
        {
            self.start = None;
        }
        self.last = next;
        self.updated = true;
    }

    fn finish(&mut self) -> Option<(T, T)> {
        // 空欄を挟んだ差を次の返信へ付け替えない。再び値を得たところから計測する。
        if !self.updated {
            self.last = None;
        }
        self.start.take().zip(self.last)
    }
}

pub(super) struct Meter {
    tokens: Counter<Tokens>,
    usd: Counter<f64>,
    /// この返事で AI を呼んだ分の合計（入力・出力・入力のうち再利用した分）。
    calls: Option<(u64, u64, Option<u64>)>,
}

impl Meter {
    pub fn fresh() -> Self {
        Self {
            tokens: Counter::fresh(Tokens::ZERO),
            usd: Counter::fresh(0.0),
            calls: None,
        }
    }

    /// 前の会話の続き。届く累計には前回までの分が入っているので、0 からの差を取らない。
    pub fn resumed() -> Self {
        Self {
            tokens: Counter::resumed(),
            usd: Counter::resumed(),
            calls: None,
        }
    }

    pub fn begin(&mut self) {
        self.tokens.begin();
        self.usd.begin();
        self.calls = None;
    }

    /// Qwen は累計を送らない。AI を1回呼ぶたびの数が、返事の断片に付いて届くので足す。
    pub fn add_call(&mut self, usage: &Value) {
        let count = |key: &str| usage[key].as_u64().filter(|n| *n <= MAX_SAFE);
        let Some((input, output)) = count("inputTokens").zip(count("outputTokens")) else {
            return;
        };
        let (inputs, outputs, reused) = self.calls.unwrap_or((0, 0, Some(0)));
        // 1回でも分からない回があれば、再利用した分の合計も分からない。
        let reused = reused.zip(count("cachedReadTokens").filter(|n| *n <= input)).map(|(sum, n)| sum + n);
        self.calls = Some((inputs + input, outputs + output, reused));
    }

    pub fn observe(&mut self, update: &Value) {
        // used は今の文脈に入る量。短縮で減るので消費量には使わない。
        // 0.12 の schema にまだない公式草案の cumulativeUsage は、受け取った時だけ読む。
        // 省略は前の値を維持、明示した null は取り消し。費用とトークンは別々に扱う。
        let report = UsageUpdate::deserialize(update).ok();
        if let Some(value) = update.get("cumulativeUsage") {
            let value = report.as_ref().and_then(|_| Tokens::read(value));
            self.tokens
                .observe(value, |old, new| new.total_tokens >= old.total_tokens);
        }
        if update.get("cost").is_some() {
            let cost = report
                .and_then(|r| r.cost)
                .filter(|c| c.currency == "USD" && c.amount.is_finite() && c.amount >= 0.0);
            self.usd
                .observe(cost.map(|c| c.amount), |old, new| new >= old);
        }
    }

    pub fn finish(&mut self) -> (Option<Value>, Option<f64>) {
        let usage = self
            .tokens
            .finish()
            .and_then(|(first, last)| last.delta(first))
            // 両方を送る AI でも、足して二重に数えない。
            .or_else(|| {
                let (input, output, reused) = self.calls?;
                let mut usage = json!({ "input_tokens": input, "output_tokens": output });
                if let Some(reused) = reused {
                    usage["cached_input_tokens"] = reused.into();
                }
                Some(usage)
            });
        let usd = self.usd.finish().map(|(first, last)| last - first);
        (usage, usd)
    }
}
