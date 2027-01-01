//! 手元用の門と、本人が有効にした UNIHUB 経由の線。配布先が空の版では管理へ問い合わせない。
//! 本体で共有が確定した会話だけを結び、停止・サインアウトは応答を待たずに手元で外す。
//! 開発用の情報の書き出しは手元の門だけ。管理経由では OS の保管庫に残せた鍵だけを使う。

mod managed;
use managed::Slot;
use super::gate::{self, Gate};
use super::line::{self, Ctl, LineConfig, LineHandle};
use super::feed::{self, FeedBase, FeedConfig};
use super::keystore::{self, KeySource, OsStore};
use super::noise::device_id_for;
use super::pc::DeviceAccess;
use super::protocol::{ConvId, DeviceId, JobId, PcId};
use super::window::{Bindings, SharedConv, WindowPort, WindowSink};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, EventTarget, Manager, WebviewWindow};

const DENIED: &str = "CONNECTION_REFUSED";
/// 窓へ渡す出来事の名前（owned_link の `owner-link://request` とは別。owner-link.ts が別の受け口で受ける）
pub const REQUEST_EVENT: &str = "remote-relay://request";
/// 窓の確かめ（会話へ入れる直前）の答えを待つ時間。線の糸は待たずに動くので、ふだんはすぐ返る
const CHECK_WAIT: Duration = Duration::from_secs(2);

pub(crate) struct Live {
    line: LineHandle,
    bindings: Arc<Bindings>,
    pc: PcId,
    /// 開発用の情報の書き先（`UNICREW_REMOTE_RELAY_DEV_INFO`。無ければ書かない）
    info: Option<PathBuf>,
    /// この起動の PC の鍵がどこから来たか（置いてあった・新しく置いた・この起動だけ）
    key: KeySource,
    /// つないでいる PC の数と区分の模擬の値（画面に出すだけ。接続を許す・断るには使わない）
    plan: Option<gate::DevPlan>,
}

pub struct RelayState {
    /// 開発用の線は一度だけ起動し、管理の線と同時には使わない。
    live: OnceLock<Arc<Live>>,
    slot: tokio::sync::watch::Sender<Slot>,
}

impl Default for RelayState {
    fn default() -> Self {
        Self { live: OnceLock::new(), slot: tokio::sync::watch::channel(Slot::default()).0 }
    }
}

impl RelayState {
    fn current(&self) -> Option<Arc<Live>> {
        self.live.get().cloned().or_else(|| self.slot.borrow().active.clone())
    }

    #[cfg(test)]
    pub(crate) fn with_live(line: LineHandle, bindings: Arc<Bindings>, pc: PcId, info: Option<PathBuf>) -> Self {
        let s = Self::default();
        let _ = s.live.set(Arc::new(Live { line, bindings, pc, info, key: KeySource::Temporary, plan: None }));
        s
    }

    #[cfg(test)]
    pub(crate) fn share_for_test(&self, list: Vec<SharedConv>) {
        self.share(&self.current().expect("線が無い"), list);
    }

    #[cfg(test)]
    pub(crate) fn line(&self) -> Option<&LineHandle> {
        self.live.get().map(|l| &l.line)
    }

    /// 本体の共有と線の切替は同じ状態の変更として扱う。古い窓の知らせで終了した共有を戻さない。
    fn update_owner(&self, scope: Option<ConvId>, revoke: bool, signout: bool) {
        let mut changed = None;
        self.slot.send_modify(|slot| {
            slot.quiet_ticks=0;
            slot.control=true;
            slot.scope = scope;
            if let Some(l) = self.live.get().or(slot.active.as_ref()) {
                l.bindings.set(&[]);
                if revoke {
                    let _ = l.line.send(Ctl::Revoke { device: None });
                }
                changed = Some(l.clone());
            }
            if revoke { slot.revoke_saved(); }
            if signout { slot.forget(); }
        });
        if let Some(l) = changed {
            write_info(&l);
        }
    }

    pub(crate) fn owner_revoked(&self) {
        if self.live.get().is_none(){self.owner_stopped();}
        let mut changed=None;
        self.slot.send_modify(|slot| {
            if let Some(l) = self.live.get().or(slot.active.as_ref()) {
                l.bindings.set(&[]);
                let _ = l.line.send(Ctl::Revoke { device: None });
                changed=Some(l.clone());
            }
            slot.revoke_saved();
        });
        if let Some(l)=changed { write_info(&l); }
    }

    pub(crate) fn owner_signed_out(&self) {
        self.owner_stopped();
        self.update_owner(None, true, true);
    }

    pub(crate) fn owner_shared(&self, scope: &str) {
        self.update_owner(ConvId::parse(scope), false, false);
    }

    pub(crate) fn owner_stopped(&self) {
        if let Some(notice)=self.end_share() {tauri::async_runtime::spawn(notice.send());}
    }
}

/// 開発用の情報：端末役が要る値（PC の番号・PC の静的公開鍵・いま共有中の会話の番号）。秘密鍵・札は入れない。
/// 開発用の門が開いているとき（開発用の版＋環境変数）だけ作られる。
pub(crate) fn dev_info(pc: &PcId, pc_public: &[u8; 32], bindings: &Bindings) -> Value {
    let mut shares: Vec<String> = bindings.convs().iter().map(|c| c.as_str().to_string()).collect();
    shares.sort();
    json!({ "pc": pc.as_str(), "pcPublic": URL_SAFE_NO_PAD.encode(pc_public), "shares": shares })
}

/// 開発用の情報を書き先へ書く（書き先が無ければ何もしない）。
pub(crate) fn write_dev_info(path: &std::path::Path, info: &Value) -> std::io::Result<()> {
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, info.to_string())?;
    std::fs::rename(&tmp, path)
}

fn write_info(l: &Live) {
    if let Some(path) = &l.info {
        if write_dev_info(path, &dev_info(&l.pc, &l.line.pc_public(), &l.bindings)).is_err() {
            eprintln!("[unicrew/remote-relay] 開発用の情報を書けませんでした");
        }
    }
}

struct TauriPort {
    app: AppHandle,
}

impl WindowPort for TauriPort {
    fn request(&self, msg: Value) -> Result<(), ()> {
        self.app.emit_to(EventTarget::webview_window("main"), REQUEST_EVENT, msg).map_err(|_| ())
    }
}

/// 画面へ渡す形（lib/remote/plan-view.ts の `RelayPlan`）。無ければ null。
pub(crate) fn plan_json(plan: Option<gate::DevPlan>) -> Value {
    match plan {
        None => Value::Null,
        Some(p) => json!({ "pcs": p.pcs, "limit": p.limit, "runner": p.runner, "choose": p.choose }),
    }
}

/// 残す状態（本人の部屋の番号・制限・許した端末）の置き場所。
/// 開発用の環境変数（`UNICREW_REMOTE_RELAY_DEV_STATE`）があればそれ。無ければアプリ専用フォルダの `remote-relay/state-<PC の番号>.json`。
/// PC の番号は英数字と `-` `_` だけなので、そのままファイル名に使える。アプリ専用フォルダが分からなければ残さない。
pub(crate) fn state_path(from_env: Option<PathBuf>, app_dir: Option<PathBuf>, pc: &PcId) -> Option<PathBuf> {
    from_env.or_else(|| app_dir.map(|d| d.join("remote-relay").join(format!("state-{}.json", pc.as_str()))))
}

/// 起動のときに1回呼ぶ。門が開いていれば線を始める。
pub fn start_if_enabled(app: &AppHandle, state: &RelayState) {
    let cfg = match gate::from_env() {
        Gate::Off => {
            if state.available() {
                state.restore_managed(app.path().app_data_dir().ok());
            }
            return;
        }
        Gate::Refused(why) => {
            eprintln!("[unicrew/remote-relay] 開発用の中継の設定を受け付けませんでした（{why:?}）");
            return;
        }
        Gate::On(c) => c,
    };
    let Ok((keys, source)) = keystore::load_or_create(&OsStore::new(&cfg.pc)) else {
        eprintln!("[unicrew/remote-relay] PC の鍵を作れませんでした");
        return;
    };
    if source == KeySource::Temporary {
        eprintln!("[unicrew/remote-relay] PC の鍵を保管庫で扱えなかったので、この起動だけの鍵を使います（次の起動で鍵が変わり、端末の登録をやり直すことになります）");
    }
    let bindings = Arc::new(Bindings::default());
    let port: Arc<dyn WindowPort> = Arc::new(TauriPort { app: app.clone() });
    let sink = WindowSink::new(bindings.clone(), port);
    let pc = cfg.pc.clone();
    if cfg.trust.is_empty() {
        eprintln!("[unicrew/remote-relay] 札を確かめる鍵の一覧（UNICREW_REMOTE_RELAY_DEV_TRUST）が無いので、端末の接続を開きません");
    }
    let mut line_cfg = LineConfig::new(cfg.addr, cfg.ticket);
    line_cfg.trust = cfg.trust;
    // 残す状態の置き場所：開発用の環境変数があればそれ。無ければアプリ専用フォルダの中
    line_cfg.state_path = state_path(cfg.state, app.path().app_data_dir().ok(), &cfg.pc);
    if let Some(dir) = line_cfg.state_path.as_deref().and_then(|p| p.parent()) {
        if std::fs::create_dir_all(dir).is_err() {
            eprintln!("[unicrew/remote-relay] 状態を残すフォルダを作れませんでした（残せないあいだは、起動し直すと最初からになります）");
        }
    }
    line_cfg.pc_ticket_file = cfg.ticket_file;
    match line::start(line_cfg, cfg.pc, keys, cfg.devices, sink) {
        Ok(line) => {
            let _ = state.live.set(Arc::new(Live { line, bindings, pc, info: cfg.info, key: source, plan: cfg.plan }));
            if let Some(l) = state.live.get() {
                write_info(l);
                // 手元の偽の管理があれば、信頼の一覧と PC の札を取りに行く（線が終われば、これも終わる）
                if let Some((at, token)) = cfg.hub {
                    let mut feed = FeedConfig::new(FeedBase::Local(at), l.pc.clone());
                    feed.token = token;
                    tauri::async_runtime::spawn(feed::run(feed, l.line.sender()));
                }
            }
            eprintln!("[unicrew/remote-relay] 開発用の手元の中継との線を始めました");
        }
        Err(_) => eprintln!("[unicrew/remote-relay] 開発用の中継との線を始められませんでした"),
    }
}

fn live(window: &WebviewWindow, state: &RelayState) -> Result<Arc<Live>, &'static str> {
    if window.label() != "main" {
        return Err(DENIED);
    }
    state.current().ok_or(DENIED)
}

#[tauri::command]
pub(crate) fn remote_relay_status(window: WebviewWindow, state: tauri::State<'_, RelayState>, scope:Option<String>) -> Value {
    if window.label() != "main" {
        return json!({ "active": false });
    }
    if let Some(id)=scope.as_deref() {
        state.slot.send_modify(|s|if s.scope.as_ref().is_some_and(|v|v.as_str()==id){ s.quiet_ticks=0; });
    }
    let slot = state.slot.borrow();
    let on = state.live.get().or(slot.active.as_ref());
    json!({ "active": on.is_some(), "connected": on.as_ref().is_some_and(|l| l.line.connected()),
        "pcKey": on.map(|l| l.key.label()), "available": state.available(), "scope":slot.scope.as_ref().map(|v|v.as_str()), "control":slot.control,
        "issue": slot.problem(), "revision": slot.revision, "plan": plan_json(slot.plan) })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SharedIn {
    conv: String,
    jobs: Vec<String>,
    control: bool,
}

/// 共有中の会話と仕事を知らせる（窓が owner-link.ts の確かめを通したものだけ）。空の一覧＝共有していない。
#[tauri::command]
pub(crate) fn remote_relay_share(window: WebviewWindow, state: tauri::State<'_, RelayState>, shared: Vec<SharedIn>) -> Result<(), &'static str> {
    let l = live(&window, &state)?;
    if shared.len() > 4 {
        return Err(DENIED);
    }
    let mut list = Vec::new();
    for s in shared {
        let conv = ConvId::parse(&s.conv).ok_or(DENIED)?;
        if s.jobs.len() > 8 {
            return Err(DENIED);
        }
        let jobs = s.jobs.iter().map(|j| JobId::parse(j)).collect::<Option<Vec<_>>>().ok_or(DENIED)?;
        list.push(SharedConv { conv, jobs, control: s.control });
    }
    state.share(&l, list);
    Ok(())
}

impl RelayState {
    fn share(&self, l: &Arc<Live>, mut list: Vec<SharedConv>) {
        let mut changed = false;
        self.slot.send_modify(|slot| {
            if !self.live.get().or(slot.active.as_ref()).is_some_and(|now| Arc::ptr_eq(now, l)) {
                return;
            }
            list.retain(|s| slot.scope.as_ref() == Some(&s.conv));
            if !slot.control { for item in &mut list {item.control=false;} }
            let before = l.bindings.convs();
            l.bindings.set(&list);
            changed = before.len() != list.len() || list.iter().any(|s| !before.contains(&s.conv));
        });
        if changed { write_info(l); }
    }
}

/// その共有の紐付けだけを外す（終わった共有の後始末。ほかの共有の紐付けは外さない）。
#[tauri::command]
pub(crate) fn remote_relay_unshare(window: WebviewWindow, state: tauri::State<'_, RelayState>, conv: String) -> Result<(), &'static str> {
    let l = live(&window, &state)?;
    let conv = ConvId::parse(&conv).ok_or(DENIED)?;
    let had = l.bindings.is_bound(&conv, None);
    l.bindings.remove(&conv);
    if had {
        write_info(&l);
    }
    Ok(())
}

/// 共有中の会話の表示が変わった。`data`＝前の出来事からの差分、`full`＝表示全体（まとめに使う）。
#[tauri::command]
pub(crate) fn remote_relay_emit(window: WebviewWindow, state: tauri::State<'_, RelayState>, conv: String, data: Value, full: Value) -> Result<(), &'static str> {
    let l = live(&window, &state)?;
    let conv = ConvId::parse(&conv).ok_or(DENIED)?;
    // 共有していない会話の出来事は流さない
    if !l.bindings.is_bound(&conv, None) || !data.is_object() || !full.is_object() {
        return Err(DENIED);
    }
    if l.line.send(Ctl::Emit { conv, data, full }) {
        Ok(())
    } else {
        Err(DENIED)
    }
}

/// 変化した表を、本人が許可した端末の線だけへ返す。
#[tauri::command]
pub(crate) async fn remote_relay_desk_send(window: WebviewWindow, state: tauri::State<'_, RelayState>,
    conn: String, opened:u64, device:String, scope:String, msg:Value) -> Result<bool,&'static str> {
    let l=live(&window,&state)?;
    let conn=super::protocol::ConnId::parse(&conn).ok_or(DENIED)?;
    let device=DeviceId::parse(&device).ok_or(DENIED)?;
    let conv=ConvId::parse(&scope).ok_or(DENIED)?;
    if !l.bindings.is_bound(&conv,None) || !matches!(msg["t"].as_str(),Some("push"|"reply"|"end"|"part"|"beat"|"access")) {
        return Err(DENIED)
    }
    let (reply,rx)=tokio::sync::oneshot::channel();
    if !l.line.send(Ctl::Desk{ conn,opened,device,conv,msg,reply }) {return Err(DENIED)}
    Ok(matches!(tokio::time::timeout(CHECK_WAIT,rx).await,Ok(Ok(true))))
}

fn ticket_ok(ticket: &str) -> bool {
    ticket.len() == 43 && ticket.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// 窓が会話へ入れる直前の確かめ。その命令を出した接続がいまも生きていて、紐付けが渡したときと同じ世代のときだけ true
/// （1 つの札で 1 回だけ）。false なら窓は入れない。
#[tauri::command]
pub(crate) async fn remote_relay_check(window: WebviewWindow, state: tauri::State<'_, RelayState>, ticket: String) -> Result<bool, &'static str> {
    let l = live(&window, &state)?;
    if !ticket_ok(&ticket) {
        return Err(DENIED);
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    if !l.line.send(Ctl::Check { ticket, reply: tx }) {
        return Err(DENIED);
    }
    let passed = matches!(tokio::time::timeout(CHECK_WAIT, rx).await, Ok(Ok(true)));
    // 先に読み終える。状態を読んだまま current() でもう一度読むと、間に書き手が並んだときに両方が止まる
    let control = state.slot.borrow().control;
    Ok(passed && control && state.current().is_some_and(|now| Arc::ptr_eq(&now, &l)))
}

/// 本人の部屋で登録して、PC の前で許すのを待っている端末と、組織の制限（端末の画面に出す。公開鍵と範囲だけで秘密ではない）。
#[tauri::command]
pub(crate) async fn remote_relay_owner_view(window: WebviewWindow, state: tauri::State<'_, RelayState>) -> Result<Value, &'static str> {
    let l = live(&window, &state)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    if !l.line.send(Ctl::Enrollments { reply: tx }) {
        return Err(DENIED);
    }
    let Ok(Ok(v)) = tokio::time::timeout(CHECK_WAIT, rx).await else { return Err(DENIED) };
    if !state.current().is_some_and(|now| Arc::ptr_eq(&now, &l)) { return Err(DENIED); }
    let enrollments: Vec<Value> = v
        .enrollments
        .iter()
        .filter_map(|(key, access)| {
            let device = device_id_for(key)?;
            Some(json!({ "key": URL_SAFE_NO_PAD.encode(key), "device": device.as_str(), "access": if *access == DeviceAccess::Control { "control" } else { "view" } }))
        })
        .collect();
    let control=state.slot.borrow().control;
    let devices:Vec<Value>=v.devices.iter().filter_map(|(key,access)|{
        let device=device_id_for(key)?;
        Some(json!({"id":device.as_str(),"online":v.online.contains(&device),"access":if *access==DeviceAccess::Control {"control"}else{"view"}}))
    }).collect();
    Ok(json!({ "gen": v.gen, "devices":devices,"limits": { "remote": v.limits.remote, "control": v.limits.control && control }, "enrollments": enrollments, "plan": plan_json(l.plan.or(state.slot.borrow().plan)) }))
}

/// PC の前で「この端末を許可」か「断る」を押した。許可＝待っている端末だけを、本人の部屋が決めた範囲で登録する。
/// 断る＝待っている一覧から外すだけ。返り値＝そのとおりにできたか（待っていない端末なら false）。
#[tauri::command]
pub(crate) async fn remote_relay_approve(window: WebviewWindow, state: tauri::State<'_, RelayState>, key: String, allow: bool) -> Result<bool, &'static str> {
    let l = live(&window, &state)?;
    let public: [u8; 32] = URL_SAFE_NO_PAD.decode(key.as_bytes()).ok().and_then(|b| b.try_into().ok()).ok_or(DENIED)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let sent = l.line.send(if allow { Ctl::Approve { public, reply: tx } } else { Ctl::Decline { public, reply: tx } });
    if !sent {
        return Err(DENIED);
    }
    Ok(matches!(tokio::time::timeout(CHECK_WAIT, rx).await, Ok(Ok(true)))
        && state.current().is_some_and(|now| Arc::ptr_eq(&now, &l)))
}

/// PC の前で、許可したスマホを1台だけ外した。
#[tauri::command]
pub(crate) fn remote_relay_revoke(window: WebviewWindow, state: tauri::State<'_, RelayState>, device: String) -> Result<(), &'static str> {
    let l = live(&window, &state)?;
    let device = DeviceId::parse(&device).ok_or(DENIED)?;
    l.line.send(Ctl::Revoke { device: Some(device) }).then_some(()).ok_or(DENIED)
}

/// 窓の返事（owner-link.ts が確かめて会話へ入れたか）。
#[tauri::command]
pub(crate) fn remote_relay_reply(window: WebviewWindow, state: tauri::State<'_, RelayState>, ticket: String, reply: Value) -> Result<(), &'static str> {
    let l = live(&window, &state)?;
    let ok = match reply.get("ok") {
        Some(Value::Bool(b)) if reply.as_object().is_some_and(|o| o.len() == 1) => *b,
        _ => return Err(DENIED),
    };
    if !ticket_ok(&ticket) || !l.line.send(Ctl::Reply { ticket, ok }) {
        return Err(DENIED);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 台数と区分は_画面の側と同じ形で渡す() {
        assert_eq!(plan_json(None), Value::Null);
        let free = gate::dev_plan(r#"{"pcs":2,"limit":3,"runner":false,"choose":false}"#);
        assert_eq!(plan_json(free), json!({ "pcs": 2, "limit": 3, "runner": false, "choose": false }));
        let runner = gate::dev_plan(r#"{"pcs":5,"limit":null,"runner":true,"choose":false}"#);
        assert_eq!(plan_json(runner), json!({ "pcs": 5, "limit": null, "runner": true, "choose": false }));
    }

    #[test]
    fn 残す状態の置き場所は_環境変数が先で_無ければアプリ専用フォルダ() {
        let dir = PathBuf::from("base");
        let env = PathBuf::from("env.json");
        let p1 = PcId::parse("pc-1").unwrap();
        // 環境変数が先。無ければアプリ専用フォルダの中で、PC ごとに分かれる。どちらも無ければ残さない
        assert_eq!(state_path(Some(env.clone()), Some(dir.clone()), &p1), Some(env));
        assert_eq!(state_path(None, Some(dir.clone()), &p1), Some(dir.join("remote-relay").join("state-pc-1.json")));
        assert_ne!(state_path(None, Some(dir.clone()), &p1), state_path(None, Some(dir), &PcId::parse("pc-2").unwrap()));
        assert_eq!(state_path(None, None, &p1), None);
    }

    #[test]
    fn dev_info_has_what_the_device_needs_and_no_secret() {
        let b = Bindings::default();
        let pc = PcId::parse("pc-dev").unwrap();
        let keys = crate::remote_relay::noise::PcKeys::generate().unwrap();
        b.set(&[SharedConv { conv: ConvId::parse("3f2b8a52-2a0e-4c55-9d5c-6c0f2b7c1a10").unwrap(), jobs: vec![], control: true }]);
        let v = dev_info(&pc, keys.public(), &b);
        assert_eq!(v["pc"], "pc-dev");
        assert_eq!(URL_SAFE_NO_PAD.decode(v["pcPublic"].as_str().unwrap()).unwrap(), keys.public().to_vec());
        assert_eq!(v["shares"], json!(["3f2b8a52-2a0e-4c55-9d5c-6c0f2b7c1a10"]));
        // 入れるのはこの3つだけ（秘密鍵・札は無い）
        assert_eq!(v.as_object().unwrap().len(), 3);
        b.set(&[]);
        assert_eq!(dev_info(&pc, keys.public(), &b)["shares"], json!([]));
    }

    #[test]
    fn tickets_from_the_window_are_read_strictly() {
        assert!(ticket_ok(&"A".repeat(43)));
        assert!(!ticket_ok(&"A".repeat(42)));
        assert!(!ticket_ok(&format!("{}=", "A".repeat(42))));
    }
}
