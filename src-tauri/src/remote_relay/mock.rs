//! 模擬の実装。この段では本体の会話・本番の RUNner の判定先にはつながず、これだけを使う。

use super::commands::{AcceptedCommand, CommandSink, Dispatch, SinkError};
use super::entitlement::{JudgeError, RunnerJudge, RunnerVerdict};
use super::protocol::{CommandKind, ConvId, JobId};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;

/// 模擬の会話。会話と仕事の紐付けを持ち、実行した命令を数える。
/// payload の `"fail": "after_accept"` で受け付けたあとの失敗、`"fail": "refuse"` で受け付ける前の拒否を作る。
#[derive(Default)]
pub struct MockSink {
    /// 会話ごとの仕事と、その紐付けの世代
    bound: HashMap<ConvId, HashMap<JobId, u64>>,
    next_gen: u64,
    /// 実行した命令（種類と会話だけ）
    pub executed: Vec<(CommandKind, ConvId)>,
    /// 見るだけにした共有の会話（組織の制限などの代わり）
    pub view_only: Vec<ConvId>,
    /// 段2の窓の代わり：true なら命令をその場で実行せず、札だけを覚えて `Dispatch::Pending` を返す
    pub defer: bool,
    /// 窓へ渡したことにした命令（札と命令）
    pub deferred: Vec<(String, AcceptedCommand)>,
    /// 窓へ渡したことにした、RUNner の購読
    pub desks: RefCell<Vec<Value>>,
    /// 会話の紐付けの世代（無ければ 0。`end_share` で外し、`bind` で新しい世代を付ける）
    conv_gens: HashMap<ConvId, u64>,
}

impl MockSink {
    pub fn bind(&mut self, conv: &str, jobs: &[&str]) {
        let c = ConvId::parse(conv).expect("会話の番号");
        if !self.bound.contains_key(&c) {
            self.next_gen += 1;
            self.conv_gens.insert(c.clone(), self.next_gen);
        }
        let set = self.bound.entry(c).or_default();
        for j in jobs {
            let id = JobId::parse(j).expect("仕事の番号");
            if !set.contains_key(&id) {
                self.next_gen += 1;
                set.insert(id, self.next_gen);
            }
        }
    }

    /// 仕事の紐付けを外す（仕事が終わった・会話から外れた）
    pub fn unbind(&mut self, conv: &str, job: &str) {
        let c = ConvId::parse(conv).expect("会話の番号");
        if let Some(set) = self.bound.get_mut(&c) {
            set.remove(&JobId::parse(job).expect("仕事の番号"));
        }
    }

    /// 共有が終わった：会話ごと紐付けを外す（同じ番号で `bind` し直すと、新しい世代になる）
    pub fn end_share(&mut self, conv: &str) {
        let c = ConvId::parse(conv).expect("会話の番号");
        self.bound.remove(&c);
        self.conv_gens.remove(&c);
    }

    /// 窓が実際に会話へ入れた（defer のときに試験が呼ぶ）
    pub fn ran(&mut self, cmd: &AcceptedCommand) {
        self.executed.push((cmd.kind(), cmd.conv().clone()));
    }

    pub fn execs(&self) -> usize {
        self.executed.len()
    }

    pub fn execs_of(&self, kind: CommandKind) -> usize {
        self.executed.iter().filter(|(k, _)| *k == kind).count()
    }
}

impl CommandSink for MockSink {
    fn desk(&self, msg: Value) -> bool {
        self.desks.borrow_mut().push(msg);
        true
    }

    fn is_bound(&self, conv: &ConvId, job: Option<&JobId>) -> bool {
        match (self.bound.get(conv), job) {
            (Some(_), None) => true,
            (Some(jobs), Some(j)) => jobs.contains_key(j),
            (None, _) => false,
        }
    }

    fn binding_gen(&self, conv: &ConvId, job: &JobId) -> Option<u64> {
        self.bound.get(conv).and_then(|jobs| jobs.get(job)).copied()
    }

    fn allows_control(&self, conv: &ConvId) -> bool {
        !self.view_only.contains(conv)
    }

    fn conv_gen(&self, conv: &ConvId) -> Option<u64> {
        self.bound.contains_key(conv).then(|| self.conv_gens.get(conv).copied().unwrap_or(0))
    }

    fn dispatch(&mut self, cmd: &AcceptedCommand, ticket: &str) -> Dispatch {
        if self.defer {
            self.deferred.push((ticket.to_string(), cmd.clone()));
            return Dispatch::Pending;
        }
        Dispatch::Done(self.execute(cmd))
    }

    fn execute(&mut self, cmd: &AcceptedCommand) -> Result<Value, SinkError> {
        let fail = cmd.payload().and_then(|p| p.get("fail")).and_then(Value::as_str);
        if fail == Some("refuse") {
            return Err(SinkError::NotAccepted);
        }
        self.executed.push((cmd.kind(), cmd.conv().clone()));
        if fail == Some("after_accept") {
            return Err(SinkError::AfterAccept);
        }
        Ok(json!({ "done": cmd.kind().as_str() }))
    }
}

/// 模擬の RUNner の判定先。
pub struct MockJudge {
    answer: Cell<Result<RunnerVerdict, JudgeError>>,
}

impl MockJudge {
    pub fn new(answer: Result<RunnerVerdict, JudgeError>) -> Self {
        Self { answer: Cell::new(answer) }
    }

    pub fn set(&self, answer: Result<RunnerVerdict, JudgeError>) {
        self.answer.set(answer);
    }
}

impl RunnerJudge for MockJudge {
    fn judge(&self) -> Result<RunnerVerdict, JudgeError> {
        self.answer.get()
    }
}
