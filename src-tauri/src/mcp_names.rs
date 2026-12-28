//! 接続を試さず、CLI の設定から MCP の登録名・範囲と、連携できる2種類の公式アドレスだけを判別する。
// Claude Code の mcp list は接続先を起動し得るため設定画面では呼ばない。
use serde::{de::IgnoredAny, Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
};
const FAILED: &str = "MCP_NAMES_FAILED";
const LIMIT: u64 = 4 * 1024 * 1024;

#[derive(Deserialize, Default)]
struct Rules {
    #[serde(default, rename = "mcpServers")]
    names: BTreeMap<String, IgnoredAny>,
}
#[derive(Deserialize)]
struct Claude {
    #[serde(default, rename = "mcpServers")]
    names: BTreeMap<String, Config>,
    #[serde(default)]
    projects: BTreeMap<String, Rules>,
}
#[derive(Deserialize)]
struct Codex {
    #[serde(default)]
    mcp_servers: BTreeMap<String, Config>,
}
#[derive(Deserialize)]
struct Config {
    enabled: Option<bool>,
    #[serde(rename = "type")]
    transport: Option<String>,
    command: Option<IgnoredAny>,
    auth: Option<String>,
    url: Option<Destination>,
}

// URL の原文は画面へ送らない。クエリ、別のホスト、登録先の追加ヘッダーも返さない。
#[derive(Deserialize, Copy, Clone, PartialEq, Eq, Debug)]
enum Destination {
    #[serde(rename = "https://mcp.slack.com/mcp")]
    Slack,
    #[serde(rename = "https://docsmcp.googleapis.com/mcp/v1")]
    Docs,
    #[serde(other)]
    Other,
}
impl Config {
    fn service(&self, provider: &str) -> Option<&'static str> {
        if self.command.is_some()
            || self.enabled == Some(false)
            || self.transport.as_deref().is_some_and(|t| t != "http")
            || (provider == "claude" && self.transport.is_none())
            || self.auth.as_deref().is_some_and(|auth| auth != "oauth")
        {
            return None;
        }
        match self.url? {
            Destination::Slack => Some("slack"),
            Destination::Docs => Some("docs"),
            Destination::Other => None,
        }
    }
}

#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Scope {
    user: bool,
    project: bool,
    disabled_in_cli: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    service: Option<&'static str>,
}
#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Names {
    entries: BTreeMap<String, Scope>,
    pub(crate) partial: bool,
    can_add: bool,
}

pub(crate) fn valid(provider: &str, name: &str) -> bool {
    (1..=100).contains(&name.len())
        && !matches!(name, "constructor" | "prototype" | "__proto__")
        && name.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || b"-_".contains(&b)
                || (provider == "claude" && b".:".contains(&b))
        })
}
impl Names {
    pub(crate) fn add(&mut self, provider: &str, name: String, project: bool, disabled: bool) {
        if !valid(provider, &name) || self.entries.len() >= 512 {
            self.partial = true;
            return;
        }
        let row = self.entries.entry(name).or_default();
        row.user |= !project;
        row.project |= project;
        row.disabled_in_cli |= disabled;
        if project || disabled {
            row.service = None;
        }
    }
    fn registered(&mut self, provider: &str, name: String, config: Config) {
        self.add(provider, name.clone(), false, config.enabled == Some(false));
        if let Some(entry) = self.entries.get_mut(&name) {
            entry.service = config.service(provider);
        }
    }
    pub(crate) fn service(&self, name: &str) -> Option<&'static str> {
        if self.partial
            || self
                .entries
                .keys()
                .filter(|key| key.eq_ignore_ascii_case(name))
                .count()
                != 1
        {
            return None;
        }
        self.entries.get(name)?.service
    }
    pub(crate) fn conflicts(&self, name: &str) -> bool {
        self.entries
            .keys()
            .any(|key| key.eq_ignore_ascii_case(name))
    }
    pub(crate) fn contains(&self, name: &str) -> bool {
        self.entries.contains_key(name)
    }
}

pub(crate) fn file_at(root: &Path, parts: &[&str]) -> Result<Option<Vec<u8>>, String> {
    let mut path = root.to_path_buf();
    for (i, part) in parts.iter().enumerate() {
        path.push(part);
        let m = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(FAILED.into()),
        };
        if crate::composer_reference::link(&m)
            || if i + 1 == parts.len() {
                !m.is_file() || m.len() > LIMIT
            } else {
                !m.is_dir()
            }
        {
            return Err(FAILED.into());
        }
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|_| FAILED)?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| FAILED)?;
    if bytes.len() as u64 > LIMIT {
        return Err(FAILED.into());
    }
    Ok(Some(bytes))
}
fn matching(a: &str, root: &Path) -> bool {
    fn key(s: &str) -> String {
        let s = s.trim_end_matches(['/', '\\']);
        if cfg!(windows) {
            s.replace('\\', "/").to_lowercase()
        } else {
            s.into()
        }
    }
    root.to_str().is_some_and(|s| key(a) == key(s))
}

pub(crate) fn read(provider: &str, home: &Path, workspace: Option<&Path>) -> Result<Names, String> {
    let mut list = Names {
        can_add: cfg!(desktop),
        ..Default::default()
    };
    match provider {
        "claude" => {
            if let Some(bytes) = file_at(home, &[".claude.json"])? {
                let data: Claude = serde_json::from_slice(&bytes).map_err(|_| FAILED)?;
                for (name, config) in data.names {
                    list.registered(provider, name, config);
                }
                if let Some(root) = workspace {
                    for (key, scope) in data.projects {
                        if matching(&key, root) {
                            for (name, _) in scope.names {
                                list.add(provider, name, true, false);
                            }
                        }
                    }
                }
            }
            if let Some(root) = workspace {
                if let Some(bytes) = file_at(root, &[".mcp.json"])? {
                    let data: Rules = serde_json::from_slice(&bytes).map_err(|_| FAILED)?;
                    for (name, _) in data.names {
                        list.add(provider, name, true, false);
                    }
                }
            }
        }
        "codex" => {
            for (project, root, parts) in [
                (false, Some(home), &["config.toml"][..]),
                (true, workspace, &[".codex", "config.toml"][..]),
            ] {
                let Some(root) = root else { continue };
                let Some(bytes) = file_at(root, parts)? else {
                    continue;
                };
                let data: Codex = toml::from_str(std::str::from_utf8(&bytes).map_err(|_| FAILED)?)
                    .map_err(|_| FAILED)?;
                for (name, row) in data.mcp_servers {
                    if project {
                        list.add(provider, name, true, row.enabled == Some(false));
                    } else {
                        list.registered(provider, name, row);
                    }
                }
            }
        }
        _ => return Err(FAILED.into()),
    }
    Ok(list)
}

fn base(provider: &str) -> Result<PathBuf, String> {
    let home = crate::home_dir().map_err(|_| FAILED)?;
    let (key, default) = match provider {
        "claude" => ("CLAUDE_CONFIG_DIR", home),
        "codex" => ("CODEX_HOME", home.join(".codex")),
        _ => return Err(FAILED.into()),
    };
    let path = std::env::var_os(key).map(PathBuf::from).unwrap_or(default);
    if !path.is_absolute() {
        return Err(FAILED.into());
    }
    Ok(path)
}

#[tauri::command]
pub(crate) async fn agent_mcp_names(
    provider: String,
    workspace: Option<String>,
) -> Result<Names, String> {
    // 設定フォルダは担当を動かすタスクだけで選ばれる。別スレッドに移る前に確定する。
    let home = match crate::cli_profile::folder(&provider) {
        Some(path) => path,
        None => base(&provider)?,
    };
    tauri::async_runtime::spawn_blocking(move || {
        let dir = workspace.as_deref().map(Path::new);
        if dir.is_some_and(|p| {
            !p.is_absolute()
                || p.components()
                    .any(|part| part == std::path::Component::ParentDir)
        }) {
            return Err(FAILED.into());
        }
        read(&provider, &home, dir)
    })
    .await
    .map_err(|_| FAILED.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn reads_only_names_and_scopes_without_connecting() {
        let root = tempfile::tempdir().unwrap();
        let user = root.path();
        let project = user.join("work");
        fs::create_dir(&project).unwrap();
        let hidden = "not-for-display";
        fs::write(user.join(".claude.json"),json!({"mcpServers":{"local":{"command":"example","args":[hidden]},"skip with spaces":{}},"projects":{
            (project.to_str().unwrap()):{"mcpServers":{"selected":{"env":{"DATA":hidden}}}},
            "other":{"mcpServers":{"wrong":{}}}
        }}).to_string()).unwrap();
        fs::write(
            project.join(".mcp.json"),
            json!({"mcpServers":{"local":{"url":hidden},"shared":{}}}).to_string(),
        )
        .unwrap();
        let book = read("claude", user, Some(&project)).unwrap();
        assert_eq!(book.entries.len(), 3);
        assert!(book.contains("selected") && book.contains("shared") && !book.contains("wrong"));
        assert!(book.entries["local"].user && book.entries["local"].project && book.partial);
        assert!(!serde_json::to_string(&book).unwrap().contains(hidden));
        assert_eq!(read("claude", user, None).unwrap().entries.len(), 1);
    }
    #[test]
    fn codex_keeps_provider_and_project_separate() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path();
        fs::create_dir(home.join(".codex")).unwrap();
        fs::write(
            home.join("config.toml"),
            "[mcp_servers.local]\nenabled = false\ncommand='example'\n[other]\nvalue='secret-test'",
        )
        .unwrap();
        fs::write(
            home.join(".codex/config.toml"),
            "[mcp_servers.project]\nurl='secret-test'\n[mcp_servers.'not.usable']\ncommand='other'",
        )
        .unwrap();
        let book = read("codex", home, Some(home)).unwrap();
        assert!(
            book.partial
                && book.entries["local"].disabled_in_cli
                && book.entries["project"].project
        );
        assert_eq!(book.entries.len(), 2);
        assert!(!serde_json::to_string(&book)
            .unwrap()
            .contains("secret-test"));
        assert_eq!(read("claude", home, Some(home)).unwrap().entries.len(), 0);
        fs::write(home.join("config.toml"), "broken private value").unwrap();
        assert_eq!(read("codex", home, None).unwrap_err(), FAILED);
    }
    #[test]
    fn refuses_malformed_and_large_data() {
        let home = tempfile::tempdir().unwrap();
        fs::write(
            home.path().join(".claude.json"),
            "a".repeat(LIMIT as usize + 2),
        )
        .unwrap();
        assert_eq!(read("claude", home.path(), None).unwrap_err(), FAILED);
        assert!(!valid("codex", "hidden.env"));
        assert!(!valid("claude", "mcp testing"));
        assert!(valid("claude", "plugin:notes.tools"));
        assert!(valid("codex", "a-b_2"));
    }
}
