//! 道具の呼び出しの控え。名前・入力・許可の求め・失敗が別々の知らせで届いても、番号ごとに1つの記録にまとめる。
//! 入力を後の知らせで送る AI（Kimi 2.10.1・Qwen 0.30.2）と、許可を求めた道具を知らせない AI（Qwen 0.15.10）がある。

use crate::providers::types::NormalizedEvent;
use agent_client_protocol::schema::{
    ContentBlock, Diff, Meta, PermissionOptionKind, RequestPermissionRequest, SessionUpdate, ToolCallContent, ToolCallStatus, ToolCallUpdateFields, ToolKind,
};
use serde_json::{json, Value};
use std::collections::HashMap;

/// 1回の返事の中で呼ばれた道具。番号ごとの、最初に届いた題と種類、中身のある入力。
#[derive(Default)]
pub(super) struct Tools(HashMap<String, ((String, ToolKind), Option<Value>)>);

/// 空でない入力だけ。名前だけを先に送る AI は、{} か、欄なしで送ってくる。
fn filled(input: Option<&Value>) -> Option<Value> {
    input.filter(|v| !v.is_null() && v.as_object().is_none_or(|o| !o.is_empty())).cloned()
}

/// 控える題と種類。外部の道具は、添えられた名前（mcp__場所__道具）があれば題の代わりにする。
/// Qwen は外部の道具の題に引数を並べるので、題では何をする道具か分からない。
fn called(meta: Option<&Meta>, title: &str, kind: ToolKind) -> (String, ToolKind) {
    match named(meta) {
        Some(name) => (name.into(), ToolKind::Other),
        None => (title.into(), kind),
    }
}

/// 添えられた外部の道具の名前（中身のある物だけ）。
fn named(meta: Option<&Meta>) -> Option<&str> {
    meta.and_then(|m| m.get("toolName")?.as_str())
        .filter(|name| name.strip_prefix("mcp__").is_some_and(|rest| !rest.trim().is_empty()))
}

/// 許可を求められた道具の題と種類。
/// Qwen 0.15.10 は外部の道具の題が引数だけで、名前は「Always Allow in project: 名前」の選択肢にしか無い。
fn wanted(request: &RequestPermissionRequest) -> (String, ToolKind) {
    let fields = &request.tool_call.fields;
    let title = fields.title.as_deref().unwrap_or("tool");
    let only_input = fields.raw_input.is_some() && serde_json::from_str::<Value>(title).ok() == fields.raw_input;
    // 題が引数だけでも、サーバーの名前まで添えられていればそちらを使う。
    let labelled = request.options.iter()
        .filter(|o| only_input && named(request.tool_call.meta.as_ref()).is_none() && o.kind == PermissionOptionKind::AllowAlways)
        .find_map(|o| o.name.split_once(": ").map(|(_, name)| name.trim()).filter(|name| !name.is_empty()));
    if let Some(name) = labelled {
        return (format!("mcp__{name}"), ToolKind::Other);
    }
    called(request.tool_call.meta.as_ref(), title, fields.kind.unwrap_or_default())
}

/// 読むだけ・探すだけの道具か。外部の道具は、名乗る種類を当てにしない。
pub(super) fn reads(request: &RequestPermissionRequest) -> bool {
    let (name, kind) = wanted(request);
    matches!(kind, ToolKind::Read | ToolKind::Search) && !name.starts_with("mcp__")
}

/// ネットから取ってくる道具か。PC の中は変えないが、外へ問い合わせるので本人に聞く。
pub(super) fn fetches(request: &RequestPermissionRequest) -> bool {
    let (name, kind) = wanted(request);
    kind == ToolKind::Fetch && !name.starts_with("mcp__")
}

/// 許可の札に出す道具の名前。
pub(super) fn asked_name(request: &RequestPermissionRequest) -> String {
    wanted(request).0
}

/// 題が「Writing to index.html」のような文だけの AI でも、ファイルを直した・読んだ・探したことが分かる名前にする。
/// 外部の道具やネットの検索も read・search で届く。入力がファイルの物でなければ、何を使ったか分かるよう題を残す。
fn name_of((title, kind): &(String, ToolKind), input: Option<&Value>) -> String {
    let has = |keys: &[&str]| input.is_none_or(|v| keys.iter().any(|key| v[*key].is_string()));
    const PLACE: [&str; 4] = ["file_path", "path", "filePath", "absolute_path"];
    // 引数の無い読み取り（list_agents 等）は、ファイルを読んだことにしない。
    let listing = input.is_none() && title.starts_with("list_") && !title.contains(' ');
    match kind {
        ToolKind::Edit if title != "Write" => "Edit".into(),
        ToolKind::Read if listing => title.clone(),
        ToolKind::Read if has(&PLACE) => "Read".into(),
        ToolKind::Search if has(&PLACE) || has(&["pattern"]) => "Grep".into(),
        _ => title.clone(),
    }
}

impl Tools {
    /// 道具の知らせを記録に変える。道具のほかの知らせは扱わない。
    pub(super) fn observe(&mut self, session_id: &str, update: &SessionUpdate) -> Vec<NormalizedEvent> {
        let mut events = Vec::new();
        let (id, status) = match update {
            SessionUpdate::ToolCall(call) => {
                let id = &*call.tool_call_id.0;
                let input = filled(call.raw_input.as_ref());
                // 許可の求めで先に記録した道具を、後から知らせてくることがある。
                if !self.0.contains_key(id) {
                    let what = called(call.meta.as_ref(), &call.title, call.kind);
                    events.push(used(session_id, id, &name_of(&what, input.as_ref()), call.raw_input.clone().unwrap_or(Value::Null)));
                    self.0.insert(id.into(), (what, input));
                } else if let Some(input) = input {
                    events.extend(self.fill(session_id, id, called(call.meta.as_ref(), &call.title, call.kind), input));
                }
                (id, Some(call.status))
            }
            SessionUpdate::ToolCallUpdate(update) => {
                let (id, fields) = (&*update.tool_call_id.0, &update.fields);
                if let Some(input) = filled(fields.raw_input.as_ref()) {
                    let title = fields.title.as_deref().unwrap_or("tool");
                    let what = called(update.meta.as_ref(), title, fields.kind.unwrap_or_default());
                    events.extend(self.fill(session_id, id, what, input));
                }
                (id, fields.status)
            }
            _ => return events,
        };
        if status == Some(ToolCallStatus::Failed) {
            events.extend(self.failed(session_id, id));
        }
        events
    }

    /// 入力を控える。初めて中身が分かったときだけ、同じ番号の記録を送り直す（題は先に届いた物のまま）。
    fn fill(&mut self, session_id: &str, id: &str, what: (String, ToolKind), input: Value) -> Option<NormalizedEvent> {
        let (what, known) = self.0.entry(id.into()).or_insert((what, None));
        let first = known.replace(input.clone()).is_none();
        first.then(|| used(session_id, id, &name_of(what, Some(&input)), input))
    }

    /// 断った・失敗した道具。作れていない物を成果物にしない。
    pub(super) fn failed(&self, session_id: &str, id: &str) -> Option<NormalizedEvent> {
        self.0.contains_key(id).then(|| NormalizedEvent::ToolResult {
            session_id: session_id.into(),
            tool_use_id: id.into(),
            is_error: true,
            content: "".into(),
        })
    }

    /// 許可の札に出す中身。求めに入力が無ければ、控えた入力、説明の順に使う。どこにも無ければ Null。
    pub(super) fn asked(&self, request: &RequestPermissionRequest) -> Value {
        let call = &request.tool_call;
        let known = || self.0.get(&*call.tool_call_id.0).and_then(|(_, input)| input.clone());
        filled(call.fields.raw_input.as_ref())
            .or_else(known)
            .or_else(|| described(&call.fields))
            .or_else(|| call.fields.raw_input.clone())
            .unwrap_or(Value::Null)
    }

    /// 許可した道具を記録に残す。もう中身のある記録があれば何もしない。
    pub(super) fn allowed(&mut self, session_id: &str, request: &RequestPermissionRequest) -> Option<NormalizedEvent> {
        let (id, fields) = (&*request.tool_call.tool_call_id.0, &request.tool_call.fields);
        if self.0.contains_key(id) && filled(fields.raw_input.as_ref()).is_none() {
            return None;
        }
        self.fill(session_id, id, wanted(request), self.asked(request))
    }
}

fn used(session_id: &str, id: &str, name: &str, input: Value) -> NormalizedEvent {
    NormalizedEvent::ToolUse {
        session_id: session_id.into(),
        tool_use_id: id.into(),
        tool_name: name.into(),
        tool_input: input,
    }
}

/// 求めに付いた説明（文字・差分・場所）。画面は text だけの中身をそのまま見せる。
fn described(fields: &ToolCallUpdateFields) -> Option<Value> {
    let mut parts: Vec<String> = Vec::new();
    for item in fields.content.iter().flatten() {
        match item {
            ToolCallContent::Content(content) => {
                if let ContentBlock::Text(text) = &content.content {
                    parts.push(text.text.clone());
                }
            }
            ToolCallContent::Diff(diff) => parts.push(changed_lines(diff)),
            _ => {}
        }
    }
    for place in fields.locations.iter().flatten() {
        let path = place.path.display().to_string();
        if !parts.iter().any(|part| part.contains(&path)) {
            parts.push(path);
        }
    }
    parts.retain(|part| !part.trim().is_empty());
    (!parts.is_empty()).then(|| json!({ "text": parts.join("\n") }))
}

/// 場所と、変わる行だけ。前後の同じ行を並べると、肝心の所が長さの上限で切れる。
fn changed_lines(diff: &Diff) -> String {
    let old: Vec<&str> = diff.old_text.as_deref().unwrap_or_default().lines().collect();
    let new: Vec<&str> = diff.new_text.lines().collect();
    let head = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(|(a, b)| a == b).count();
    let mut text = diff.path.display().to_string();
    for (mark, lines) in [("-", &old[head..old.len() - tail]), ("+", &new[head..new.len() - tail])] {
        for line in lines {
            text.push_str(&format!("\n{mark} {line}"));
        }
    }
    text
}
