//! 会話ごとの直近の出来事と、差分の復元。
//! 端末は最後に受けた番号を送り、PC は続きだけを返す。続きを持っていないとき・続きがまとめより大きいときは、まとめ（とそのあとの続き）を返す。
//! まとめには、まとめを作った時点の番号を付ける（いちばん新しい番号を付けない。付けると、間の出来事が欠けたまま追いついたことになる）。
//! まとめからも戻れない（まとめのあとの出来事をもう持っていない）ときは、戻れないことを返す。

use super::protocol::ConvId;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};

/// 続きがこれより小さければ（1 枠ごとの包みを足したバイト数）、まとめに替えずにそのまま送る（替えても、ほとんど速くならない）
const SHORT_DELTA: usize = 4 * 1024;
/// 1 枠ごとに増える分の見込み（枠の形・暗号の印・中継の包み。base64 にする前の大きさに直したもの）
const PER_FRAME: usize = 110;

#[derive(Default)]
struct ConvLog {
    seq: u64,
    events: VecDeque<(u64, Value)>,
    /// いちばん新しいまとめと、その時点の番号。None＝まとめを受けていない（番号 0 の空の状態から出来事だけで組み立てる）
    snapshot: Option<(u64, Value)>,
}

impl ConvLog {
    /// 番号 `k` の時点から、続きだけで今に追いつけるか（k+1 からいままでを全部持っているか）。
    fn can_follow(&self, k: u64) -> bool {
        if k > self.seq {
            return false;
        }
        if k == self.seq {
            return true;
        }
        self.events.front().map(|e| k + 1 >= e.0).unwrap_or(false)
    }

    fn after(&self, k: u64) -> Vec<(u64, Value)> {
        self.events.iter().filter(|e| e.0 > k).cloned().collect()
    }

    /// 番号 `k` からの続きを、まとめに替えたほうが小さいか。比べるのは、まとめが置き換える分（k+1 からまとめの番号まで）だけ
    /// （まとめのあとの続きは、どちらでも送る）。上限を超えた所で数えるのをやめるので、数える量はまとめ 1 つと出来事 1 つ分ほどで済む。
    fn snapshot_is_smaller(&self, k: u64) -> bool {
        let Some((s, body)) = self.snapshot.as_ref().filter(|(s, _)| *s > k) else { return false };
        let limit = SHORT_DELTA.max(body.to_string().len() + PER_FRAME);
        let mut size = 0;
        self.events.iter().filter(|e| e.0 > k && e.0 <= *s).any(|e| {
            size += e.1.to_string().len() + PER_FRAME;
            size > limit
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum ResumePlan {
    /// 続き（空なら追いついている）
    Delta { events: Vec<(u64, Value)>, head: u64 },
    /// まとめ（`seq`＝まとめを作った時点の番号）と、そのあとの続き。端末はまとめで置き換えてから続きを足す。
    /// まとめを受けていない会話で、最初から全部持っているときは、`seq: 0`・`snapshot: null`（空の状態）になる。
    Snapshot { seq: u64, snapshot: Value, events: Vec<(u64, Value)> },
    /// 続きも、まとめからの続きも持っていない。端末は欠けがあることを知り、別の手段で読み直す。
    Lost { head: u64 },
}

pub struct History {
    keep: usize,
    convs: HashMap<ConvId, ConvLog>,
}

impl History {
    pub fn new(keep: usize) -> Self {
        Self { keep: keep.max(1), convs: HashMap::new() }
    }

    /// 出来事を1つ足す。`snapshot` はこの出来事を足したあとの状態のまとめ。返り値＝付けた番号（会話ごとに 1 から）。
    pub fn push(&mut self, conv: &ConvId, data: Value, snapshot: Option<Value>) -> u64 {
        let c = self.convs.entry(conv.clone()).or_default();
        c.seq += 1;
        c.events.push_back((c.seq, data));
        while c.events.len() > self.keep {
            c.events.pop_front();
        }
        if let Some(s) = snapshot {
            c.snapshot = Some((c.seq, s));
        }
        c.seq
    }

    pub fn head(&self, conv: &ConvId) -> u64 {
        self.convs.get(conv).map(|c| c.seq).unwrap_or(0)
    }

    /// `last` は端末が最後に受けた番号（None＝まだ何も受けていない）。
    pub fn resume(&self, conv: &ConvId, last: Option<u64>) -> ResumePlan {
        let empty = ConvLog::default();
        let c = self.convs.get(conv).unwrap_or(&empty);
        // 続きで追いつけるなら続きだけ（まとめのほうが小さければ、まとめから）。
        // まだ何も受けていない端末は、まとめがあればまとめから（短く済む）、無ければ最初から
        if let Some(k) = last {
            if c.can_follow(k) && !c.snapshot_is_smaller(k) {
                return ResumePlan::Delta { events: c.after(k), head: c.seq };
            }
        }
        match &c.snapshot {
            Some((s, body)) if c.can_follow(*s) => ResumePlan::Snapshot { seq: *s, snapshot: body.clone(), events: c.after(*s) },
            // まとめは古すぎるが、最初から全部持っている（または、まとめが無い）
            _ if c.can_follow(0) => match last {
                None => ResumePlan::Delta { events: c.after(0), head: c.seq },
                // 端末のほうが先にいる（PC が作り直した等）：空の状態から全部
                Some(_) => ResumePlan::Snapshot { seq: 0, snapshot: Value::Null, events: c.after(0) },
            },
            _ => ResumePlan::Lost { head: c.seq },
        }
    }
}
