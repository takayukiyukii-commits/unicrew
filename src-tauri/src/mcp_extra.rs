//! UNICREW に追加した接続先を、確認した AI の起動時だけ渡す。
// T3 Code 64fe9a63 ClaudeAdapterV2.ts / CodexAdapterV2.ts の追加設定を CLI 向けに変更。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
use crate::mcp_names::{agent_mcp_names, Names};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::path::Path;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::process::Command;

#[cfg(test)]
mod real;
pub(crate) mod signin;

pub(crate) const INVALID: &str = "MCP_INVALID";
const TAKEN: &str = "MCP_NAME_TAKEN";
const STOP: &str = "MCP_DECLINED";

#[derive(Clone, Deserialize, Serialize, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Http,
    Stdio,
}

#[derive(Clone, Deserialize, Serialize, Debug)]
#[serde(deny_unknown_fields)]
pub(crate) struct Extra {
    pub(crate) name: String,
    kind: Kind,
    value: String,
}

fn clean(s: &str) -> bool {
    !s.is_empty() && s.trim() == s && !s.chars().any(|c| {
        c.is_control() || matches!(c, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
    })
}

fn valid_http(s: &str) -> bool {
    if !s
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || b":/.-_~[]".contains(&c))
    {
        return false;
    }
    let Ok(url) = tauri::Url::parse(s) else {
        return false;
    };
    url.as_str() == s
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && (url.scheme() == "https"
            || (url.scheme() == "http"
                && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
}

fn valid_file(s: &str) -> bool {
    let path = Path::new(s);
    if !path.is_absolute()
        || s.starts_with("//")
        || s.starts_with('\\')
        || s.contains(['*', '"', '\'', '`', '<', '>', '|', '?', '#', '%'])
        || s.split(['/', '\\']).any(|p| p == "." || p == "..")
        || path.file_name().is_none()
    {
        return false;
    }
    #[cfg(windows)]
    return s.as_bytes().get(1) == Some(&b':')
        && !s[2..].contains(':')
        && s.to_ascii_lowercase().ends_with(".exe");
    #[cfg(not(windows))]
    return !s.contains([':', '\\']);
}

impl Extra {
    fn valid(&self) -> bool {
        let Some(slug) = self
            .name
            .strip_prefix("uc-all-")
            .or_else(|| self.name.strip_prefix("uc-project-"))
        else {
            return false;
        };
        slug.len() <= 32
            && slug.starts_with(|c: char| c.is_ascii_lowercase())
            && slug
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"-_".contains(&c))
            && self.value.chars().count() <= 320
            && clean(&self.value)
            && match self.kind {
                Kind::Http => valid_http(&self.value),
                Kind::Stdio => valid_file(&self.value),
            }
    }

    fn check_file(&self) -> Result<(), String> {
        if self.kind == Kind::Http {
            return Ok(());
        }
        let path = Path::new(&self.value);
        let meta = std::fs::symlink_metadata(path).map_err(|_| INVALID)?;
        if !meta.is_file() || crate::composer_reference::link(&meta) {
            return Err(INVALID.into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if meta.permissions().mode() & 0o111 == 0 {
                return Err(INVALID.into());
            }
        }
        Ok(())
    }
}

pub(crate) fn validate(rows: &[Extra], denied: &[String]) -> Result<(), String> {
    if rows.is_empty() {
        return Ok(());
    }
    // 追加先の検査と、起動ごとの本人確認は配布版でも同じように行う。
    if !cfg!(desktop) {
        return Err("MCP_LOCAL_ONLY".into());
    }
    if rows.len() > 8
        || rows.iter().enumerate().any(|(i, row)| {
            !row.valid()
                || denied.contains(&row.name)
                || rows[..i].iter().any(|x| x.name == row.name)
        })
        || serde_json::to_string(rows)
            .map_err(|_| INVALID)?
            .encode_utf16()
            .count()
            > 3072
    {
        return Err(INVALID.into());
    }
    Ok(())
}

pub(crate) fn check_taken(rows: &[Extra], registered: &Names) -> Result<(), String> {
    if rows.is_empty() {
        return Ok(());
    }
    if registered.partial {
        return Err("MCP_NAMES_FAILED".into());
    }
    for row in rows {
        if registered.conflicts(&row.name) {
            return Err(TAKEN.into());
        }
        row.check_file()?;
    }
    Ok(())
}

pub(crate) async fn approve(
    rows: &[Extra],
    window: &tauri::WebviewWindow,
    provider: &str,
    folder: Option<&str>,
    ja: bool,
) -> Result<(), String> {
    if rows.is_empty() {
        return Ok(());
    }
    let agent = match provider {
        "claude" => "Claude",
        "codex" => "Codex",
        _ => return Err(INVALID.into()),
    };
    let workspace = folder
        .filter(|s| clean(s) && s.len() <= 1024 && Path::new(s).is_absolute())
        .ok_or(INVALID)?;
    let names = || agent_mcp_names(provider.into(), Some(workspace.into()));
    check_taken(rows, &names().await?)?;
    let (title, warning, ok, cancel) = if ja {
        ("MCP の接続先を確認", "この AI の起動中、下記のサーバーに作業内容が届く場合があります。選んだプログラムはこの PC で実行されます。", "今回の起動を許可", "送信をやめる")
    } else {
        ("Review MCP servers", "These servers may receive work data during this AI session. Any listed programs will run on this computer.", "Allow for this session", "Cancel send")
    };
    let mut text = format!("{warning}\n\n{agent}\n{workspace}");
    for row in rows {
        text.push_str(&format!("\n\n{}\n{}", row.name, row.value));
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .message(text)
        .parent(window)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            ok.into(),
            cancel.into(),
        ))
        .show(move |answer| {
            let _ = send.send(answer);
        });
    if !receive.await.map_err(|_| STOP)? {
        return Err(STOP.into());
    }
    // 確認中に CLI の設定を先に変更した場合も、同じ名前で置き換えない。
    check_taken(rows, &names().await?)
}

pub(crate) fn claude_args(cmd: &mut Command, rows: &[Extra], local: Option<Value>) {
    if rows.is_empty() && local.is_none() {
        return;
    }
    let mut entries = Map::new();
    if let Some(entry) = local {
        entries.insert(crate::local_tools::SERVER.into(), entry);
    }
    for row in rows {
        let body = match row.kind {
            Kind::Http => json!({"type":"http","url":row.value}),
            Kind::Stdio => json!({"type":"stdio","command":row.value,"args":[]}),
        };
        entries.insert(row.name.clone(), body);
    }
    cmd.arg("--mcp-config")
        .arg(json!({"mcpServers": Value::Object(entries)}).to_string());
}

pub(crate) fn codex_args(cmd: &mut Command, rows: &[Extra]) {
    for row in rows {
        let key = if row.kind == Kind::Http {
            "url"
        } else {
            "command"
        };
        let value = toml::Value::String(row.value.clone());
        cmd.arg("-c")
            .arg(format!("mcp_servers.{}={{{key}={value}}}", row.name));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn http() -> Extra {
        Extra {
            name: "uc-project-reports".into(),
            kind: Kind::Http,
            value: "https://example.test/mcp".into(),
        }
    }
    fn file() -> Extra {
        Extra {
            name: "uc-all-local".into(),
            kind: Kind::Stdio,
            value: if cfg!(windows) {
                r"C:\Demo Tools\local.exe"
            } else {
                "/demo tools/local"
            }
            .into(),
        }
    }

    #[test]
    fn limits_names_and_transports() {
        if cfg!(desktop) {
            validate(&[http(), file()], &[]).unwrap()
        } else {
            assert!(validate(&[http()], &[]).is_err())
        }
        for s in [
            "https://user@example.test/mcp",
            "https://example.test/?key=x",
            "https://example.test/#login",
            "https://test/ab%23",
            "http://example.test/mcp",
            "http://127.0.0.1.example.test/",
            "https://example.test/a/b\n",
            "file:///C:/test",
            "https://127.0.0.1/a/../b",
            "https://example.test/'a'",
        ] {
            assert!(!valid_http(s), "{s}");
        }
        for s in [
            "https://example.test/",
            "http://[::1]:4000/mcp",
            "http://127.0.0.1/mcp",
            "http://localhost:456/mcp",
        ] {
            assert!(valid_http(s), "{s}");
        }
        for s in [
            "tool.exe",
            "./tool.exe",
            r"\\host\share\tool.exe",
            "C:/demo/../tool.exe",
            "C:/some/f.cmd",
            "/dev/../temp",
            "/test?a",
            "//host/local",
        ] {
            assert!(!valid_file(s), "{s}");
        }
        assert!(!clean("d:/x\u{202e}exe"));
        for name in [
            "official",
            "uc-project-",
            "uc-all-1",
            "uc-all-.bad",
            "uc-project-name=other",
            "uc-all-a.b",
        ] {
            let row = Extra {
                name: name.into(),
                ..http()
            };
            assert!(!row.valid());
        }
        assert!(validate(&[http(), http()], &[]).is_err());
        assert!(validate(&[http()], &[http().name]).is_err());
        assert!(serde_json::from_value::<Extra>(
            json!({"name":"uc-all-x","kind":"stdio","value":"/test","args":["x"]})
        )
        .is_err());
    }

    #[test]
    fn rejects_cli_collisions_and_incomplete_list() {
        let mut list = Names::default();
        check_taken(&[http()], &list).unwrap();
        list.add("claude", "UC-project-reports".into(), false, true);
        assert_eq!(check_taken(&[http()], &list).unwrap_err(), TAKEN);
        let mut list = Names::default();
        list.partial = true;
        assert!(check_taken(&[http()], &list).is_err());
        check_taken(&[], &list).unwrap();
    }

    #[test]
    fn passes_one_argument_per_definition_and_no_other_fields() {
        let mut cmd = Command::new("claude");
        claude_args(&mut cmd, &[http(), file()], None);
        let args: Vec<_> = cmd.as_std().get_args().collect();
        assert_eq!(args.len(), 2);
        assert_eq!(args[0], "--mcp-config");
        let data: Value = serde_json::from_str(args[1].to_str().unwrap()).unwrap();
        assert_eq!(
            data,
            json!({"mcpServers":{"uc-project-reports":{"type":"http","url":http().value},"uc-all-local":{"type":"stdio","command":file().value,"args":[]}}})
        );
        let mut cmd = Command::new("codex");
        codex_args(&mut cmd, &[http(), file()]);
        let args: Vec<_> = cmd.as_std().get_args().collect();
        assert_eq!(args.len(), 4);
        assert_eq!(args[0], "-c");
        assert_eq!(args[2], "-c");
        let parsed: toml::Value = toml::from_str(&format!(
            "{}\n{}",
            args[1].to_str().unwrap(),
            args[3].to_str().unwrap()
        ))
        .unwrap();
        assert_eq!(
            parsed["mcp_servers"]["uc-all-local"]["command"].as_str(),
            Some(file().value.as_str())
        );
        assert_eq!(
            parsed["mcp_servers"]["uc-project-reports"]["url"].as_str(),
            Some(http().value.as_str())
        );
    }
}
