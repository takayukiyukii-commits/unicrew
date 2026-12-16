//! MCP の道具が返す画面（MCP Apps・追補636）。つなぎ役から届いた画面をこの PC に保存し、画面からの呼び出しを動いている AI に渡す。
//! T3 Code 64fe9a63 apps/server/src/mcpApps/{McpAppSnapshot,McpAppRequests}.ts の、保存した結果から接続先を決める・
//! 画面に接続先を選ばせない決まりを移植。Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
use crate::providers::types::NormalizedEvent;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

const MAX_HTML: usize = 5 * 1024 * 1024;
const MAX_JSON: usize = 1024 * 1024;
/// 画面からの呼び出しを同時に待つ数。
const MAX_CALLS: usize = 16;
/// 保存しておく画面の数と合計の大きさ。超えたら古いものから消す。
const KEEP: usize = 100;
const KEEP_BYTES: u64 = 200 * 1024 * 1024;
/// 読み直す1件の上限。保存のときに付く記号の分まで見込む。
const MAX_FILE: u64 = 64 * 1024 * 1024;
/// つなぎ役の上限（120秒）より長く待つ。ここまで来たら、動いたかどうかは分からない。
const WAIT: Duration = Duration::from_secs(135);
/// 動いたか分からないまま待つのをやめた呼び出しを、動いている数に入れておく時間。
const UNSURE: Duration = Duration::from_secs(120);

/// 画面からの操作を渡せないつなぎ方で動いている印。
pub const OFF: &str = "MCP_APP_OFF";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    name: String,
    read_only: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Card {
    id: String,
    /// この画面を出した会話と社員（接続ごとの番号を除いたもの）。
    owner: String,
    server: String,
    tool: String,
    uri: String,
    html: String,
    connect: Vec<String>,
    resource: Vec<String>,
    border: bool,
    tools: Vec<Tool>,
    input: Value,
    result: Value,
}

/// 画面に渡す形。持ち主の番号は要らないので渡さない。
#[derive(Serialize)]
pub struct Opened {
    server: String,
    tool: String,
    html: String,
    connect: Vec<String>,
    resource: Vec<String>,
    border: bool,
    tools: Vec<Tool>,
    input: Value,
    result: Value,
}

type Reply = Result<Value, String>;

/// 1つの接続（AI の1本）と画面のあいだの受け渡し。
pub struct Bridge {
    dir: PathBuf,
    owner: String,
    /// None は接続が終わった印。
    pending: Mutex<Option<HashMap<String, oneshot::Sender<Reply>>>>,
    /// 終わったか分からない呼び出しを、ここまで動いていると見る。
    unsure: Mutex<Option<Instant>>,
}

/// `office.staff.<接続ごとの番号>` から、会話と社員の部分だけを取り出す。
pub fn owner_of(session_id: &str) -> &str {
    session_id.rsplit_once('.').map_or(session_id, |(stable, _)| stable)
}

fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn new_id() -> String {
    use sha2::{Digest, Sha256};
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let seed = format!("{now}.{}.{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed));
    Sha256::digest(seed.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect()
}

fn size(v: &Value) -> usize {
    v.to_string().len()
}

fn names(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(|d| d.as_str()).filter(|d| d.len() <= 256).take(32).map(str::to_owned).collect()
}

/// つなぎ役の1行を確かめて画面にする。形や大きさが違えば出さない。
fn read_card(v: &Value, owner: &str) -> Option<Card> {
    let text = |key: &str, max: usize| v[key].as_str().filter(|s| !s.trim().is_empty() && s.len() <= max).map(str::to_owned);
    let uri = text("uri", 4096)?;
    if !uri.starts_with("ui://") || !v["input"].is_object() || !v["result"].is_object() {
        return None;
    }
    if size(&v["input"]) > MAX_JSON || size(&v["result"]) > MAX_JSON {
        return None;
    }
    Some(Card {
        id: new_id(),
        owner: owner.to_owned(),
        server: text("server", 256)?,
        tool: text("tool", 256)?,
        uri,
        html: text("html", MAX_HTML)?,
        connect: names(&v["connect"]),
        resource: names(&v["resource"]),
        border: v["border"].as_bool().unwrap_or(true),
        tools: v["tools"].as_array().into_iter().flatten().take(200)
            .filter_map(|t| Some(Tool { name: t["name"].as_str().filter(|n| n.len() <= 256)?.to_owned(), read_only: t["readOnly"].as_bool()? })).collect(),
        input: v["input"].clone(),
        result: v["result"].clone(),
    })
}

fn file(dir: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("MCP_APP_INVALID".into());
    }
    Ok(dir.join(format!("{id}.json")))
}

fn save(dir: &Path, card: &Card) -> Result<(), String> {
    use std::io::Write;
    let failed = |_| "MCP_APP_SAVE".to_string();
    std::fs::create_dir_all(dir).map_err(failed)?;
    let path = file(dir, &card.id)?;
    let tmp = dir.join(format!("{}.tmp", card.id));
    let body = serde_json::to_vec(card).map_err(|_| "MCP_APP_SAVE")?;
    if body.len() as u64 > MAX_FILE {
        return Err("MCP_APP_SAVE".into());
    }
    let put = || {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(&body)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, &path)
    };
    put().map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        failed(e)
    })?;
    prune(dir, &card.id, KEEP, KEEP_BYTES);
    Ok(())
}

/// 数と大きさの上限まで、古い画面から消す。いま足したものは残す。書きかけで残ったものも片付ける。
fn prune(dir: &Path, newest: &str, keep: usize, keep_bytes: u64) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut all: Vec<(std::time::SystemTime, u64, PathBuf)> = entries.flatten().filter_map(|e| {
        let path = e.path();
        let stem = path.file_stem()?.to_str()?.to_owned();
        let ext = path.extension()?.to_str()?.to_owned();
        if !valid_id(&stem) || stem == newest || (ext != "json" && ext != "tmp") {
            return None;
        }
        let meta = e.metadata().ok()?;
        let at = meta.modified().ok()?;
        // ほかの会話がいま書いている途中のものは消さない。
        if ext == "tmp" && at.elapsed().is_ok_and(|d| d.as_secs() < 600) {
            return None;
        }
        Some((if ext == "tmp" { std::time::UNIX_EPOCH } else { at }, meta.len(), path))
    }).collect();
    all.sort_by_key(|entry| std::cmp::Reverse(entry.0));
    let mut total = file(dir, newest).ok().and_then(|p| std::fs::metadata(p).ok()).map_or(0, |m| m.len());
    for (n, (at, len, path)) in all.into_iter().enumerate() {
        total += len;
        if at == std::time::UNIX_EPOCH || n + 1 >= keep || total > keep_bytes {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn load(dir: &Path, id: &str) -> Result<Card, String> {
    let path = file(dir, id)?;
    if std::fs::metadata(&path).map_err(|_| "MCP_APP_MISSING")?.len() > MAX_FILE {
        return Err("MCP_APP_BROKEN".into());
    }
    let body = std::fs::read(path).map_err(|_| "MCP_APP_MISSING")?;
    let card: Card = serde_json::from_slice(&body).map_err(|_| "MCP_APP_BROKEN")?;
    if card.id != id || card.html.len() > MAX_HTML || !card.uri.starts_with("ui://") {
        return Err("MCP_APP_BROKEN".into());
    }
    Ok(card)
}

impl Bridge {
    pub fn new(dir: PathBuf, session_id: &str) -> Self {
        Self { dir, owner: owner_of(session_id).to_owned(), pending: Mutex::new(Some(HashMap::new())), unsure: Mutex::new(None) }
    }

    /// つなぎ役の行のうち、画面のための物だけを受け取る。会話に出すものがあれば返す。
    pub fn receive(&self, session_id: &str, v: &Value) -> Option<NormalizedEvent> {
        match v["type"].as_str()? {
            "unicrew_app_card" => {
                let card = read_card(v, &self.owner)?;
                if let Err(e) = save(&self.dir, &card) {
                    eprintln!("[unicrew/mcp-apps] 画面を保存できませんでした: {e}");
                    return None;
                }
                Some(NormalizedEvent::McpApp {
                    session_id: session_id.to_owned(),
                    tool_use_id: v["tool_use_id"].as_str().unwrap_or_default().to_owned(),
                    id: card.id,
                    server: card.server,
                    tool: card.tool,
                })
            }
            "unicrew_app_response" => {
                let wait = self.pending.lock().ok()?.as_mut()?.remove(v["id"].as_str()?)?;
                if v["error"] == "unknown" {
                    self.doubt();
                }
                let reply = if v["result"].is_object() {
                    Ok(v["result"].clone())
                } else {
                    Err(v["error"].as_str().unwrap_or("failed").to_owned())
                };
                let _ = wait.send(reply);
                None
            }
            _ => None,
        }
    }

    fn begin(&self, call: &str) -> Result<oneshot::Receiver<Reply>, String> {
        let mut pending = self.pending.lock().map_err(|_| "failed")?;
        let calls = pending.as_mut().ok_or("session")?;
        if calls.len() >= MAX_CALLS {
            return Err("busy".into());
        }
        if calls.contains_key(call) {
            return Err("invalid".into());
        }
        let (tx, rx) = oneshot::channel();
        calls.insert(call.to_owned(), tx);
        Ok(rx)
    }

    /// 画面から頼まれた道具が、まだ動いている（かもしれない）。
    pub fn busy(&self) -> bool {
        self.busy_at(Instant::now())
    }

    fn busy_at(&self, now: Instant) -> bool {
        self.pending.lock().map_or(true, |p| p.as_ref().is_some_and(|calls| !calls.is_empty()))
            || self.unsure.lock().map_or(true, |until| until.is_some_and(|until| now < until))
    }

    /// 終わったかどうか分からないまま待つのをやめた。接続先で続いているかもしれないので、しばらく動いている数に入れる。
    fn doubt(&self) {
        if let Ok(mut until) = self.unsure.lock() {
            *until = Some(Instant::now() + UNSURE);
        }
    }

    fn forget(&self, call: &str) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.as_mut().map(|calls| calls.remove(call));
        }
    }

    /// 接続が終わった。待っている呼び出しは、動いたか分からないものとして返す。前から続く120秒の期限は消さない。
    pub fn close(&self) {
        let waiting: Vec<_> = self.pending.lock().ok().and_then(|mut calls| calls.take()).into_iter().flatten().collect();
        // つなぎ役が急に終わっても、接続先の仕事まで終わったとは限らない。待っていた分だけ、しばらく動いている数に残す。
        if !waiting.is_empty() {
            self.doubt();
        }
        for (_, wait) in waiting {
            let _ = wait.send(Err("unknown".into()));
        }
    }
}

impl std::fmt::Debug for Bridge {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("mcp_apps::Bridge")
    }
}

/// CSP では止められない通信の口を、道具の画面の中だけで閉じる。どの窓の画面にも、台本より先に入れる。
pub fn guard() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("mcp-app-guard").js_init_script_on_all_frames(include_str!("mcp_app_guard.js")).build()
}

/// 道具の画面が `<link rel="prerender">` を書くと、CSP にかかわらず WebView2 がその住所を読みに行き、中身を外へ送れる（実測）。
/// 先読みを止める指定を、どの窓よりも先に入れる。利用者や試験が入れた指定は残す。
#[cfg(windows)]
pub fn stop_prefetch() {
    const NAME: &str = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
    std::env::set_var(NAME, browser_args(&std::env::var(NAME).unwrap_or_default()));
}

fn browser_args(now: &str) -> String {
    const KEY: &str = "--enable-features=";
    const STOP: &str = "NoStatePrefetchHoldback";
    // 同じ指定が2つあると後ろだけが効くので、後ろの指定に入っているかを見て、無ければ足す。
    // 名前がほかの指定（--disable-features など）にあるだけでは、止まっていない。
    match now.rfind(KEY) {
        Some(at) if now[at + KEY.len()..].split_whitespace().next().is_some_and(|on| on.trim_matches('"').split(',').any(|name| name == STOP)) => now.to_owned(),
        Some(at) => format!("{}{STOP},{}", &now[..at + KEY.len()], &now[at + KEY.len()..]),
        None => format!("{now} {KEY}{STOP}").trim_start().to_owned(),
    }
}

pub fn dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.path().app_local_data_dir().ok().map(|d| d.join("mcp-apps"))
}

/// 会話のカードを開く。保存してあるものを読むだけで、接続先には何も送らない。
#[tauri::command]
pub async fn mcp_app_open(app: tauri::AppHandle, id: String) -> Result<Opened, String> {
    let dir = dir(&app).ok_or("MCP_APP_MISSING")?;
    let card = tokio::task::spawn_blocking(move || load(&dir, &id)).await.map_err(|_| "MCP_APP_BROKEN")??;
    Ok(Opened {
        server: card.server, tool: card.tool, html: card.html, connect: card.connect, resource: card.resource,
        border: card.border, tools: card.tools, input: card.input, result: card.result,
    })
}

/// 会話を消したときに、その画面の保存も消す。
#[tauri::command]
pub async fn mcp_app_forget(app: tauri::AppHandle, ids: Vec<String>) -> Result<(), String> {
    let Some(dir) = dir(&app) else { return Ok(()) };
    for id in ids.iter().take(10_000) {
        if let Ok(path) = file(&dir, id) {
            let _ = std::fs::remove_file(path);
        }
    }
    Ok(())
}

/// 本人が画面の外で認めた道具の呼び出し。接続先は保存したカードから決め、画面の言うことは使わない。
#[tauri::command]
pub async fn mcp_app_call(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AgentState>,
    session_id: String,
    id: String,
    call_id: String,
    tool: String,
    arguments: Value,
    read_only: bool,
    asked: bool,
) -> Result<Value, String> {
    if !arguments.is_object() || size(&arguments) > MAX_JSON || tool.len() > 256 || call_id.is_empty() || call_id.len() > 64 {
        return Err("invalid".into());
    }
    let dir = dir(&app).ok_or("missing")?;
    let card = tokio::task::spawn_blocking(move || load(&dir, &id)).await.map_err(|_| "missing")?.map_err(|_| "missing")?;
    let session = state.sessions.lock().await.get(&session_id).cloned().ok_or("session")?;
    let bridge = session.mcp_apps.clone().ok_or("off")?;
    let line = request(&card, &session_id, &call_id, &tool, arguments, read_only, asked)?;
    let wait = {
        // 会話の送信と同じく、同じフォルダのコマンドと重ならないことを一覧の鍵の中で確かめてから、動いている数に入れる。
        let sessions = state.sessions.lock().await;
        if session.control.closing() || !sessions.get(&session_id).is_some_and(|now| std::sync::Arc::ptr_eq(now, &session)) {
            return Err("session".into());
        }
        if let Some(dir) = session.folder.as_deref() {
            crate::project_action::ensure_idle(Path::new(dir)).map_err(|_| "folder")?;
        }
        bridge.begin(&call_id)?
    };
    // 送るときだけ順番を守る鍵を持ち、返事を待つ間は放す（会話の送信と停止を止めない）。
    let sent = async { session.control.operation().await?.app(&line).await }.await;
    if let Err(e) = sent {
        bridge.forget(&call_id);
        // SDK を使えず CLI で動いているとき、一言送っても直らないので分けて伝える。
        return Err(if e.contains(OFF) { "off" } else { "session" }.into());
    }
    match tokio::time::timeout(WAIT, wait).await {
        Ok(Ok(reply)) => reply,
        _ => {
            bridge.forget(&call_id);
            bridge.doubt();
            Err("unknown".into())
        }
    }
}

/// read_only は確認で見せた説明、asked は本人がこの中身を見て認めたか。つなぎ役が、いまの道具と Claude の規則に照らす。
fn request(card: &Card, session_id: &str, call_id: &str, tool: &str, arguments: Value, read_only: bool, asked: bool) -> Result<String, String> {
    // ほかの会話の画面の番号を渡されても、その会話の AI には送らない。
    if card.owner != owner_of(session_id) {
        return Err("owner".into());
    }
    if !card.tools.iter().any(|t| t.name == tool) {
        return Err("tool".into());
    }
    Ok(json!({ "type": "unicrew_app_call", "id": call_id, "server": card.server, "tool": tool, "arguments": arguments,
        "readOnly": read_only, "asked": asked }).to_string())
}

/// 画面を閉じた・本人がやめた。すでに動いた分は取り消せない。
#[tauri::command]
pub async fn mcp_app_cancel(state: tauri::State<'_, crate::AgentState>, session_id: String, call_id: String) -> Result<(), String> {
    let Some(session) = state.sessions.lock().await.get(&session_id).cloned() else { return Ok(()) };
    if session.mcp_apps.is_some() {
        let line = json!({ "type": "unicrew_app_cancel", "id": call_id }).to_string();
        let _ = session.control.operation().await?.app(&line).await;
    }
    Ok(())
}

#[cfg(test)]
#[path = "mcp_apps/tests.rs"]
mod tests;
