//! 本物の `CommandSink`。端末の命令を、既存の端末接続（owned_link）と同じ道で本体の会話へ渡す。
//!
//! - 紐付け（`is_bound`）は、窓が知らせる「共有中の会話と仕事」だけから作る（`Bindings::set`）。会話の番号は共有の番号
//!   （owned_link の共有の scope）、仕事の番号は、共有の表示の印（stamp・送る／止める）と確認の番号（prompt・承認／却下）。
//! - 世代（`binding_gen`）は、この起動のあいだ増えるだけの数で付ける。外して付け直した仕事には前より大きい値を付ける
//!   （PC 役を作り直しても `Bindings` は作り直さないので、世代は巻き戻らない）。
//! - 命令は owned_link の `Message` と同じ形にし、同じ確かめ（操作の許可で通るもの）を通ったものだけを窓へ渡す。
//!   窓では lib/office/owner-link.ts が、共有がいまも同じか（会話・設定・組織の制限）を確かめ、owner-view.ts の
//!   `RemoteView.act` が既存と同じ決まりで会話へ入れる。返事は `{ok:true}`（入れた）か `{ok:false}`（入れなかった）。
//! - 窓の返事は待たない（`Dispatch::Pending`）。PC 役（pc.rs）が札ごとに覚え、返事（`window_reply`）か期限（8 秒・owned_link と同じ）
//!   で終える。待つあいだも線の糸は止まらない（ほかの出来事・端末の切断・取り消しをその場で受ける）。
//! - 窓は会話へ入れる直前に、札で PC 役へ確かめる（`RemotePc::claim`：その接続がいまも生きていて、紐付けが渡したときと同じ世代か）。
//!   確かめを通らなければ入れない。窓へ渡せなかったら「受け付ける前に断った」。

use super::commands::{AcceptedCommand, CommandSink, Dispatch, SinkError};
use super::protocol::{CommandKind, ConvId, JobId};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// 窓が知らせる、共有中の会話1つ分。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SharedConv {
    pub conv: ConvId,
    pub jobs: Vec<JobId>,
    /// 操作を許している共有か（組織の制限が「見るだけ」なら false）
    pub control: bool,
}

#[derive(Default)]
struct ConvBind {
    /// この会話が共有に現れたときの世代（外して付け直すと新しくなる）
    gen: u64,
    control: bool,
    jobs: HashMap<JobId, u64>,
}

#[derive(Default)]
struct BindState {
    /// これまでに付けた世代のいちばん大きい値（減らさない）
    last_gen: u64,
    convs: HashMap<ConvId, ConvBind>,
}

/// 共有中の会話と仕事の紐付け。窓が `set` で置き換え、PC 役が読む。
#[derive(Default)]
pub struct Bindings {
    s: Mutex<BindState>,
}

impl Bindings {
    /// 共有中の会話と仕事を置き換える。前からある仕事は同じ世代のまま、新しく現れた仕事には前より大きい世代を付ける。
    /// 一覧に無い会話・仕事は外す（外した仕事が後で同じ番号で現れても、新しい世代になる）。
    pub fn set(&self, shared: &[SharedConv]) {
        let Ok(mut s) = self.s.lock() else { return };
        let mut next = HashMap::new();
        for sc in shared {
            let before = match s.convs.remove(&sc.conv) {
                Some(b) => b,
                None => {
                    s.last_gen += 1;
                    ConvBind { gen: s.last_gen, ..ConvBind::default() }
                }
            };
            let mut b = ConvBind { gen: before.gen, control: sc.control, jobs: HashMap::new() };
            for j in &sc.jobs {
                let g = match before.jobs.get(j) {
                    Some(g) => *g,
                    None => {
                        s.last_gen += 1;
                        s.last_gen
                    }
                };
                b.jobs.insert(j.clone(), g);
            }
            next.insert(sc.conv.clone(), b);
        }
        s.convs = next;
    }

    /// その会話の紐付けだけを外す（ほかの会話はそのまま）。終わった共有の後始末に使う（新しい共有の紐付けを消さない）。
    pub fn remove(&self, conv: &ConvId) {
        if let Ok(mut s) = self.s.lock() {
            s.convs.remove(conv);
        }
    }

    pub fn is_bound(&self, conv: &ConvId, job: Option<&JobId>) -> bool {
        let Ok(s) = self.s.lock() else { return false };
        match (s.convs.get(conv), job) {
            (Some(_), None) => true,
            (Some(c), Some(j)) => c.jobs.contains_key(j),
            (None, _) => false,
        }
    }

    /// 会話の紐付けの世代（共有に現れるたびに新しくなる）。紐付けが無ければ None。
    pub fn conv_gen(&self, conv: &ConvId) -> Option<u64> {
        self.s.lock().ok()?.convs.get(conv).map(|c| c.gen)
    }

    pub fn gen(&self, conv: &ConvId, job: &JobId) -> Option<u64> {
        self.s.lock().ok()?.convs.get(conv)?.jobs.get(job).copied()
    }

    pub fn view_only(&self) {
        if let Ok(mut state)=self.s.lock() {
            for binding in state.convs.values_mut() { binding.control=false; }
        }
    }
    pub fn allows_control(&self, conv: &ConvId) -> bool {
        self.s.lock().map(|s| s.convs.get(conv).is_none_or(|c| c.control)).unwrap_or(false)
    }

    /// 共有中の会話の番号
    pub fn convs(&self) -> Vec<ConvId> {
        self.s.lock().map(|s| s.convs.keys().cloned().collect()).unwrap_or_default()
    }
}

/// 窓へ渡す道（本番は Tauri の emit。試験では差し替える）。
pub trait WindowPort: Send + Sync {
    /// 窓へ1件渡す。渡せなかったら Err。
    fn request(&self, msg: Value) -> Result<(), ()>;
}

/// 命令を owned_link の `Message` の形にする（窓の owner-link.ts が読む形）。仕事の番号の要らない種類でも、
/// 既存の決まり（送る・止めるは表示の印、承認・却下は確認の番号が要る）に合わせて仕事の番号を求める。
pub fn owner_message(cmd: &AcceptedCommand) -> Option<Value> {
    let job = cmd.job()?.as_str();
    Some(match cmd.kind() {
        CommandKind::Send => {
            let text = cmd.payload()?.get("text")?.as_str()?;
            json!({ "action": "send", "text": text, "stamp": job })
        }
        CommandKind::Stop => json!({ "action": "stop", "stamp": job }),
        CommandKind::Approve => json!({ "action": "answer", "prompt": job, "allow": true }),
        CommandKind::Deny => json!({ "action": "answer", "prompt": job, "allow": false }),
    })
}

/// 本物の受け口。
pub struct WindowSink {
    bindings: Arc<Bindings>,
    port: Arc<dyn WindowPort>,
    /// 窓へ渡す前の確かめ（owned_link と同じ確かめ）
    check: fn(Value) -> Option<Value>,
}

impl WindowSink {
    pub fn new(bindings: Arc<Bindings>, port: Arc<dyn WindowPort>) -> Self {
        Self { bindings, port, check: crate::owned_link::control_request }
    }

    /// 窓へ渡す1件（札・共有の番号・命令だけ。端末の番号・命令の番号・接続の番号は渡さない。確かめは札で PC 役に聞く）。
    /// 既存の端末接続と同じ形・同じ確かめを通らないものは None（窓へ渡さない）。
    /// RUNner からの操作だけは、端末・命令・接続の番号も渡す（窓は、許した端末か・どの画面から届いたかを見て受ける）。
    pub fn request_for(&self, cmd: &AcceptedCommand, ticket: &str) -> Option<Value> {
        // 文の送信とは決して混ぜない。本人の操作は従来の札と二重実行防止を通す。
        if let Some(call) = cmd.payload().and_then(|p| p.get("desk")) {
            let super::commands::Origin::Remote { device, command_id } = cmd.origin() else { return None };
            if cmd.kind()!=CommandKind::Send || cmd.job()?.as_str()!="desk_v1" || !call.is_object() { return None }
            let (conn, opened) = cmd.line()?;
            return Some(json!({"scope":cmd.conv().as_str(),"conn":conn.as_str(),"opened":opened,"device":device.as_str(),"ticket":ticket,
                "request":{"action":"do","id":command_id.as_str(),"call":call}}));
        }
        let request = owner_message(cmd).and_then(self.check)?;
        Some(json!({ "ticket": ticket, "scope": cmd.conv().as_str(), "request": request }))
    }
}

impl CommandSink for WindowSink {
    fn desk(&self, msg: Value) -> bool {
        self.port.request(msg).is_ok()
    }
    fn is_bound(&self, conv: &ConvId, job: Option<&JobId>) -> bool {
        self.bindings.is_bound(conv, job)
    }

    fn binding_gen(&self, conv: &ConvId, job: &JobId) -> Option<u64> {
        self.bindings.gen(conv, job)
    }

    fn allows_control(&self, conv: &ConvId) -> bool {
        self.bindings.allows_control(conv)
    }

    fn conv_gen(&self, conv: &ConvId) -> Option<u64> {
        self.bindings.conv_gen(conv)
    }

    /// 段2では、PC の前での操作をこの道では渡さない（画面から直接入れる）。端末からの命令は `dispatch` だけ。
    fn execute(&mut self, _cmd: &AcceptedCommand) -> Result<Value, SinkError> {
        Err(SinkError::NotAccepted)
    }

    fn dispatch(&mut self, cmd: &AcceptedCommand, ticket: &str) -> Dispatch {
        // 既存の端末接続と同じ形・同じ確かめを通らないものは、窓へ渡さない（受け付ける前に断る）
        let Some(msg) = self.request_for(cmd, ticket) else { return Dispatch::Done(Err(SinkError::NotAccepted)) };
        if self.port.request(msg).is_err() {
            return Dispatch::Done(Err(SinkError::NotAccepted));
        }
        // 返事は待たない（PC 役が札で覚え、窓の返事か期限で終える）
        Dispatch::Pending
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(s: &str) -> ConvId {
        ConvId::parse(s).unwrap()
    }
    fn j(s: &str) -> JobId {
        JobId::parse(s).unwrap()
    }
    fn shared(conv: &str, jobs: &[&str], control: bool) -> SharedConv {
        SharedConv { conv: c(conv), jobs: jobs.iter().map(|x| j(x)).collect(), control }
    }

    #[test]
    fn binding_generations_never_go_back() {
        let b = Bindings::default();
        b.set(&[shared("share-1", &["a", "b"], true)]);
        let (ga, gb) = (b.gen(&c("share-1"), &j("a")).unwrap(), b.gen(&c("share-1"), &j("b")).unwrap());
        assert_ne!(ga, gb);
        // 前からある仕事は同じ世代のまま
        b.set(&[shared("share-1", &["a", "b", "c"], true)]);
        assert_eq!(b.gen(&c("share-1"), &j("a")), Some(ga));
        let gc = b.gen(&c("share-1"), &j("c")).unwrap();
        assert!(gc > ga.max(gb));
        // 外して付け直すと、前より大きい世代
        b.set(&[shared("share-1", &["b"], true)]);
        assert_eq!(b.gen(&c("share-1"), &j("a")), None);
        assert!(!b.is_bound(&c("share-1"), Some(&j("a"))));
        b.set(&[shared("share-1", &["a", "b"], true)]);
        let again = b.gen(&c("share-1"), &j("a")).unwrap();
        assert!(again > gc, "{again} > {gc}");
        // 会話ごと外しても、付け直したら前より大きい
        b.set(&[]);
        assert!(!b.is_bound(&c("share-1"), None));
        b.set(&[shared("share-1", &["a"], true)]);
        assert!(b.gen(&c("share-1"), &j("a")).unwrap() > again);
    }

    #[test]
    fn conversation_generations_change_when_a_share_ends_and_comes_back() {
        let b = Bindings::default();
        assert_eq!(b.conv_gen(&c("share-1")), None);
        b.set(&[shared("share-1", &["a"], true)]);
        let g1 = b.conv_gen(&c("share-1")).unwrap();
        // 仕事が変わっても、共有が続いていれば会話の世代は同じ
        b.set(&[shared("share-1", &["b"], false)]);
        assert_eq!(b.conv_gen(&c("share-1")), Some(g1));
        // 共有が終わって同じ番号で戻ると、前より大きい世代
        b.set(&[]);
        assert_eq!(b.conv_gen(&c("share-1")), None);
        b.set(&[shared("share-1", &["b"], true)]);
        assert!(b.conv_gen(&c("share-1")).unwrap() > g1);
    }

    #[test]
    fn view_only_shares_do_not_allow_control() {
        let b = Bindings::default();
        b.set(&[shared("share-1", &[], false), shared("share-2", &[], true)]);
        assert!(!b.allows_control(&c("share-1")));
        assert!(b.allows_control(&c("share-2")));
        // 紐付けの無い会話は、紐付けの確かめに任せる
        assert!(b.allows_control(&c("other")));
        assert!(!b.is_bound(&c("other"), None));
    }
}
