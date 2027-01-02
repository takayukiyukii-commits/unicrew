//! アドオンの画面が、Claude の設定ファイルを読み書きする所（2027-01-02）。
//!
//! - MCP の登録は ~/.claude.json の mcpServers。止めるときは ~/.claude/settings.json の deniedMcpServers（公式の「拒む一覧」）に
//!   名前を足す。登録は動かさないので、鍵を別の所に写さずに止められ、いつでも戻せる
//! - 0.15.0 までが書いていた disabledMcpjsonServers は、プロジェクトの .mcp.json の許可にだけ効く欄。
//!   ここの MCP は「無効」と出ても動き続けていた（本物の Claude Code 2.1.358 で実測）
//! - 拒む一覧の名前は、消す・足し直すときには外さない。別のプロジェクトの同じ名前にも効き、本人が手で書いた分と見分けが付かない。
//!   外すのは、本人がスイッチを入れたときだけ
//! - 🚨 空から作り直すのは、ファイルが無いときだけ。読めない・壊れているときは断る（ほかの設定を消さない）
use crate::{ui_lang::tr, write_json_atomic, McpAddRequest};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

const OLD_MARKS: [&str; 2] = ["disabledMcpjsonServers", "enabledMcpjsonServers"];
const DENIED: &str = "deniedMcpServers";

fn registry(home: &Path) -> PathBuf {
    home.join(".claude.json")
}

fn rules(home: &Path) -> PathBuf {
    home.join(".claude").join("settings.json")
}

/// 書き換える前の読み込み。
fn read_to_edit(path: &Path) -> Result<Map<String, Value>, String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Map::new()),
        Err(e) => return Err(refused(path, &e.to_string())),
    };
    let text = std::str::from_utf8(&bytes).map_err(|_| refused(path, "UTF-8"))?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    if text.trim().is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_str(text) {
        Ok(Value::Object(map)) => Ok(map),
        Ok(_) => Err(refused(path, "JSON")),
        Err(e) => Err(refused(path, &e.to_string())),
    }
}

fn refused(path: &Path, why: &str) -> String {
    trf!(
        "Claude の設定ファイルを読めないため、何も変えませんでした。{}（{}）",
        "Couldn't read Claude's settings file, so nothing was changed. {} ({})",
        path.display(),
        why
    )
}

fn write(path: &Path, map: Map<String, Value>) -> Result<(), String> {
    write_json_atomic(path, &serde_json::to_string_pretty(&map).map_err(|e| e.to_string())?)
}

fn named(rule: &Value, name: &str) -> bool {
    rule.get("serverName").and_then(Value::as_str) == Some(name)
}

fn denied(rules: &Map<String, Value>, name: &str) -> bool {
    rules.get(DENIED).and_then(Value::as_array).is_some_and(|list| list.iter().any(|rule| named(rule, name)))
}

/// settings.json が壊れているとき、Claude Code はその中身を使わない（＝止まらない）
fn rules_in_use(home: &Path) -> Map<String, Value> {
    read_to_edit(&rules(home)).unwrap_or_default()
}

/// 拒む一覧に名前を足す・外す。変えたら true。
fn deny(rules: &mut Map<String, Value>, name: &str, on: bool) -> Result<bool, String> {
    let list = match rules.get_mut(DENIED) {
        Some(Value::Array(list)) => list,
        None | Some(Value::Null) if on => {
            rules.insert(DENIED.into(), json!([{ "serverName": name }]));
            return Ok(true);
        }
        None | Some(Value::Null) => return Ok(false),
        Some(_) => return Err(tr("Claude の設定の deniedMcpServers が読めない形です。何も変えませんでした。",
            "deniedMcpServers in Claude's settings has an unexpected form. Nothing was changed.")),
    };
    if on {
        if list.iter().any(|rule| named(rule, name)) {
            return Ok(false);
        }
        list.push(json!({ "serverName": name }));
        return Ok(true);
    }
    let before = list.len();
    list.retain(|rule| !named(rule, name));
    let changed = list.len() != before;
    if changed && list.is_empty() {
        rules.remove(DENIED);
    }
    Ok(changed)
}

/// 0.15.0 までの「無効」の印を外す。外したら true。
fn drop_marks(registry: &mut Map<String, Value>, name: &str) -> bool {
    let mut changed = false;
    for key in OLD_MARKS {
        if let Some(list) = registry.get_mut(key).and_then(Value::as_array_mut) {
            let before = list.len();
            list.retain(|x| x.as_str() != Some(name));
            changed |= list.len() != before;
        }
    }
    changed
}

pub(crate) struct Server {
    pub name: String,
    pub kind: String,
    /// 起動するコマンドか、接続先の URL
    pub target: String,
    pub on: bool,
    /// 0.15.0 までに「無効」にしたが、止まっていない
    pub still_on: bool,
}

pub(crate) fn servers(home: &Path) -> Result<Vec<Server>, String> {
    let registry = read_to_edit(&registry(home))?;
    let rules = rules_in_use(home);
    let marked = registry.get(OLD_MARKS[0]).and_then(Value::as_array);
    let Some(servers) = registry.get("mcpServers").and_then(Value::as_object) else {
        return Ok(Vec::new());
    };
    Ok(servers
        .iter()
        .map(|(name, config)| {
            let text = |key: &str| config.get(key).and_then(Value::as_str);
            let on = !denied(&rules, name);
            Server {
                name: name.clone(),
                kind: text("type").unwrap_or("stdio").into(),
                target: text("command").or_else(|| text("url")).unwrap_or("").into(),
                on,
                still_on: on && marked.is_some_and(|list| list.iter().any(|x| x.as_str() == Some(name))),
            }
        })
        .collect())
}

/// 止める・動かす。
pub(crate) fn set_server(home: &Path, name: &str, on: bool) -> Result<(), String> {
    let (registry_file, rules_file) = (registry(home), rules(home));
    let mut registry = read_to_edit(&registry_file)?;
    let mut rules = read_to_edit(&rules_file)?;
    if registry.get("mcpServers").and_then(|list| list.get(name)).is_none() {
        return Err(trf!("「{}」の登録が見つかりません。「再読み込み」を押してください。", "\"{}\" is no longer registered. Press Reload.", name));
    }
    if deny(&mut rules, name, !on)? {
        write(&rules_file, rules)?;
    }
    if drop_marks(&mut registry, name) {
        write(&registry_file, registry)?;
    }
    Ok(())
}

/// 登録する。返すのは、動く状態か（前に止めた名前なら、止めたままなので false）。
pub(crate) fn add_server(home: &Path, req: McpAddRequest) -> Result<bool, String> {
    let file = registry(home);
    let mut registry = read_to_edit(&file)?;
    let name = req.name.clone();
    let entry = server_entry(req)?;
    let servers = registry.entry("mcpServers").or_insert_with(|| json!({}));
    if servers.is_null() {
        *servers = json!({});
    }
    servers.as_object_mut().ok_or_else(|| refused(&file, "mcpServers"))?.insert(name.clone(), entry);
    drop_marks(&mut registry, &name);
    write(&file, registry)?;
    Ok(!denied(&rules_in_use(home), &name))
}

fn server_entry(req: McpAddRequest) -> Result<Value, String> {
    let mut entry = Map::new();
    entry.insert("type".into(), req.kind.clone().into());
    match req.kind.as_str() {
        "stdio" => {
            entry.insert("command".into(), req.command.ok_or("stdio タイプには command が必要です")?.into());
            if let Some(args) = req.args {
                entry.insert("args".into(), args.into());
            }
        }
        "sse" | "http" => {
            entry.insert("url".into(), req.url.ok_or("sse/http タイプには url が必要です")?.into());
        }
        other => return Err(format!("未対応の MCP タイプ: {other}")),
    }
    for (key, pairs) in [("env", req.env), ("headers", req.headers)] {
        if let Some(pairs) = pairs {
            entry.insert(key.into(), json!(pairs));
        }
    }
    Ok(entry.into())
}

pub(crate) fn remove_server(home: &Path, name: &str) -> Result<(), String> {
    let file = registry(home);
    let mut registry = read_to_edit(&file)?;
    let gone = registry.get_mut("mcpServers").and_then(Value::as_object_mut).is_some_and(|list| list.remove(name).is_some());
    if drop_marks(&mut registry, name) || gone {
        write(&file, registry)?;
    }
    Ok(())
}

/// CLI で消せなかったプラグインを、登録の控えから外す。範囲と場所が合う1件だけ。
pub(crate) fn drop_plugin(file: &Path, id: &str, scope: &str, project: Option<&str>) -> Result<bool, String> {
    let mut map = read_to_edit(file)?;
    let Some(plugins) = map.get_mut("plugins").and_then(Value::as_object_mut) else {
        return Ok(false);
    };
    let Some(rows) = plugins.get_mut(id).and_then(Value::as_array_mut) else {
        return Ok(false);
    };
    let text = |row: &Value, key: &str| row.get(key).and_then(Value::as_str).map(str::to_owned);
    let before = rows.len();
    rows.retain(|row| text(row, "scope").as_deref().unwrap_or("user") != scope || text(row, "projectPath").as_deref() != project);
    let gone = rows.len() != before;
    if rows.is_empty() {
        plugins.remove(id);
    }
    if gone {
        write(file, map)?;
    }
    Ok(gone)
}

#[cfg(test)]
mod tests;
