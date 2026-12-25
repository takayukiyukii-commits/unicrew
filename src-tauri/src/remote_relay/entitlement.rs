//! RUNner の判定の受け口と、端末接続の台数。
//!
//! - 契約中・支払いの再試行中 → 利用中
//! - trial・comp → 未決（自動で利用中にしない。扱いは設定で差し替えられる）
//! - 期限切れ・判定先の故障 → 無料の扱い（広げない側に倒す）
//! - 無料の登録台数は設定値（初期値 3）。利用中は上限なし（これも設定値）。
//! - 契約が切れても、いまの接続は切らない・登録は消さない。新しい接続だけ、選んだ台数に入っていなければ「使う台を選ぶ」を返す。
//!
//! 本番の判定先にはつながない（この段では `mock::MockJudge` だけ）。

use std::collections::HashSet;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunnerStatus {
    /// 契約中
    Active,
    /// 支払いの再試行中
    PastDue,
    /// お試し
    Trial,
    /// 無償で付けたもの
    Comp,
    /// 期限切れ・解約済み
    Expired,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RunnerVerdict {
    pub status: RunnerStatus,
    /// 期限（UNIX 時刻のミリ秒）。過ぎていたら無料の扱い。PC の壁時計（`Clock::unix_ms`）と比べる。
    pub ends_at_ms: Option<u64>,
}

/// 判定先が答えられなかった（落ちている・形が違う）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct JudgeError;

/// RUNner の判定の受け口。
pub trait RunnerJudge {
    fn judge(&self) -> Result<RunnerVerdict, JudgeError>;
}

/// 本体が持っている「RUNner につながった PC」の状態から、判定の材料を渡す受け口（段2）。
///
/// 本番の判定先にはつながない。材料を受けるだけで、区分（`classify`）・trial と comp の扱い（`PlanPolicy`）・台の数え方は
/// 段1のまま（決まっていないので、ここでは決めない）。材料が無い・RUNner につながっていないときは、判定先の故障と同じ
/// 「無料の扱い」に倒す（広げない側）。lib/office/run-link.ts が読む記録は、いまどの仕事が動いているかを表すだけで、
/// 契約の状態は書かれていない。そのため、この段では呼び出し側から材料を渡す道だけを作り、記録からは渡していない。
#[derive(Default)]
pub struct ReportedJudge {
    material: std::sync::Mutex<Option<RunnerVerdict>>,
}

impl ReportedJudge {
    /// 材料を渡す（None＝RUNner につながっていない・材料が無い）。
    pub fn report(&self, material: Option<RunnerVerdict>) {
        if let Ok(mut m) = self.material.lock() {
            *m = material;
        }
    }
}

impl RunnerJudge for ReportedJudge {
    fn judge(&self) -> Result<RunnerVerdict, JudgeError> {
        self.material.lock().ok().and_then(|m| *m).ok_or(JudgeError)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Plan {
    /// RUNner 利用中
    Runner,
    /// 未決（trial・comp の既定）。台数は無料と同じに数える
    Undecided,
    /// 無料の扱い
    Free,
}

/// 判定の扱いの設定。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PlanPolicy {
    pub trial: Plan,
    pub comp: Plan,
}

impl Default for PlanPolicy {
    fn default() -> Self {
        Self { trial: Plan::Undecided, comp: Plan::Undecided }
    }
}

/// 判定の結果を区分に分ける。`now_unix_ms` は壁時計（UNIX 時刻のミリ秒）。起動からの経過を渡さない。
pub fn classify(verdict: Result<RunnerVerdict, JudgeError>, now_unix_ms: u64, policy: &PlanPolicy) -> Plan {
    let Ok(v) = verdict else { return Plan::Free };
    if let Some(end) = v.ends_at_ms {
        if now_unix_ms >= end {
            return Plan::Free;
        }
    }
    match v.status {
        RunnerStatus::Active | RunnerStatus::PastDue => Plan::Runner,
        RunnerStatus::Trial => policy.trial,
        RunnerStatus::Comp => policy.comp,
        RunnerStatus::Expired => Plan::Free,
    }
}

/// 台数の設定。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SeatPolicy {
    /// 無料（と未決）で登録・新しく接続できる台数
    pub free_seats: usize,
    /// 利用中の上限（None＝上限なし）
    pub runner_seats: Option<usize>,
}

impl Default for SeatPolicy {
    fn default() -> Self {
        Self { free_seats: 3, runner_seats: None }
    }
}

impl SeatPolicy {
    pub fn limit(&self, plan: Plan) -> Option<usize> {
        match plan {
            Plan::Runner => self.runner_seats,
            Plan::Undecided | Plan::Free => Some(self.free_seats),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Admit {
    Ok,
    /// 使う台を選び直す必要がある
    Choose,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RegisterRefusal {
    /// 台数の上限
    Limit,
}

/// 登録した台（登録の順）と、無料の扱いで使う台の選び。登録は契約が切れても消さない。
#[derive(Default)]
pub struct SeatBook {
    order: Vec<String>,
    chosen: Option<Vec<String>>,
}

impl SeatBook {
    pub fn registered(&self) -> &[String] {
        &self.order
    }

    pub fn is_registered(&self, id: &str) -> bool {
        self.order.iter().any(|x| x == id)
    }

    /// 登録する。すでに登録してあればそのまま。上限を超えるなら断る。
    pub fn register(&mut self, id: &str, plan: Plan, policy: &SeatPolicy) -> Result<(), RegisterRefusal> {
        if self.is_registered(id) {
            return Ok(());
        }
        if let Some(limit) = policy.limit(plan) {
            if self.order.len() >= limit {
                return Err(RegisterRefusal::Limit);
            }
        }
        self.order.push(id.to_string());
        Ok(())
    }

    /// 取り消し（鍵を捨てたもの）は台からも外す。
    pub fn remove(&mut self, id: &str) {
        self.order.retain(|x| x != id);
        if let Some(c) = &mut self.chosen {
            c.retain(|x| x != id);
        }
    }

    /// 無料の扱いで使う台を選ぶ。登録していないものは無視し、上限までにする。
    pub fn choose(&mut self, ids: &[&str], policy: &SeatPolicy) -> Vec<String> {
        let mut seen = HashSet::new();
        let picked: Vec<String> = ids
            .iter()
            .filter(|id| self.is_registered(id) && seen.insert(id.to_string()))
            .take(policy.free_seats)
            .map(|s| s.to_string())
            .collect();
        self.chosen = Some(picked.clone());
        picked
    }

    /// 新しい接続を受けてよいか。いまの接続には使わない（契約が切れても切らない）。
    pub fn admit_new(&self, id: &str, plan: Plan, policy: &SeatPolicy) -> Admit {
        if !self.is_registered(id) {
            return Admit::Choose;
        }
        let Some(limit) = policy.limit(plan) else { return Admit::Ok };
        let ok = match &self.chosen {
            Some(c) => c.iter().take(limit).any(|x| x == id),
            None => self.order.iter().take(limit).any(|x| x == id),
        };
        if ok {
            Admit::Ok
        } else {
            Admit::Choose
        }
    }
}
