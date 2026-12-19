//! 同じ Tailscale ネットワークの端末だけで使う経路。本人が接続済みの公式CLIに限る。
//! https://tailscale.com/docs/reference/tailscale-cli/serve
use super::{LinkResult, DENIED};
use serde_json::Value;
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    io::AsyncReadExt,
    process::{Child, Command},
    time::timeout,
};

const OFFLINE: &str = "CONNECTION_TAIL_OFF";
const BUSY: &str = "CONNECTION_TAIL_BUSY";
const LIMIT: u64 = 64 * 1024;
// Funnel用のポートは使わない。利用中の別の共有を書き換える操作も持たない。
const SUFFIX: &str = ".ts.net:28443";

pub(super) fn address(value: &str) -> LinkResult<&str> {
    let parts: Vec<_> = value
        .strip_suffix(SUFFIX)
        .ok_or(DENIED)?
        .split('.')
        .collect();
    if parts.len() != 2
        || parts.iter().any(|v| {
            v.is_empty()
                || v.len() > 63
                || v.starts_with('-')
                || v.ends_with('-')
                || !v
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
    {
        return Err(DENIED);
    }
    Ok(value)
}

fn cli_path() -> LinkResult<PathBuf> {
    #[cfg(windows)]
    let locations = vec![
        PathBuf::from(std::env::var_os("ProgramFiles").ok_or(OFFLINE)?)
            .join("Tailscale")
            .join("tailscale.exe"),
    ];
    #[cfg(not(windows))]
    let locations = vec![
        PathBuf::from("/usr/bin/tailscale"),
        PathBuf::from("/usr/local/bin/tailscale"),
        PathBuf::from("/opt/homebrew/bin/tailscale"),
        PathBuf::from("/Applications/Tailscale.app/Contents/MacOS/Tailscale"),
    ];
    locations
        .into_iter()
        .find(|p| p.is_absolute() && p.is_file())
        .ok_or(OFFLINE)
}

fn cli(path: &std::path::Path) -> Command {
    let mut cmd = Command::new(path);
    cmd.current_dir(path.parent().unwrap_or(path))
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    for name in [
        "SYSTEMROOT",
        "WINDIR",
        "PROGRAMDATA",
        "USERPROFILE",
        "LOCALAPPDATA",
        "HOME",
        "TMPDIR",
        "XDG_RUNTIME_DIR",
    ] {
        if let Some(value) = std::env::var_os(name) {
            cmd.env(name, value);
        }
    }
    #[cfg(target_os = "macos")]
    cmd.env("TAILSCALE_BE_CLI", "1");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd
}

async fn status(path: &std::path::Path, args: &[&str]) -> LinkResult<Value> {
    timeout(Duration::from_secs(6), async {
        let mut child = cli(path)
            .args(args)
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|_| OFFLINE)?;
        let mut buf = Vec::new();
        child
            .stdout
            .take()
            .ok_or(OFFLINE)?
            .take(LIMIT + 1)
            .read_to_end(&mut buf)
            .await
            .map_err(|_| OFFLINE)?;
        if buf.len() as u64 > LIMIT || !child.wait().await.map_err(|_| OFFLINE)?.success() {
            return Err(OFFLINE);
        }
        serde_json::from_slice(&buf).map_err(|_| OFFLINE)
    })
    .await
    .map_err(|_| OFFLINE)?
}

fn own_address(info: &Value) -> LinkResult<String> {
    if info["BackendState"] != "Running" || info["Self"]["Online"] != true {
        return Err(OFFLINE);
    }
    let dns = info["Self"]["DNSName"].as_str().ok_or(OFFLINE)?;
    let name = dns.strip_suffix('.').unwrap_or(dns);
    if !info["CertDomains"]
        .as_array()
        .is_some_and(|all| all.iter().any(|v| v.as_str() == Some(name)))
    {
        return Err("CONNECTION_TAIL_CERT");
    }
    let remote = format!("{name}:28443");
    address(&remote)?;
    Ok(remote)
}

fn unused(config: &Value) -> bool {
    config.is_null() || config.as_object().is_some_and(|map| map.is_empty())
}

pub(super) struct Program {
    path: PathBuf,
    pub(super) host: String,
}
impl Program {
    pub(super) async fn inspect() -> LinkResult<Self> {
        let path = cli_path()?;
        let info = status(&path, &["status", "--json", "--peers=false"]).await?;
        let host = own_address(&info)?;
        if !unused(&status(&path, &["serve", "status", "--json"]).await?) {
            return Err(BUSY);
        }
        Ok(Self { path, host })
    }
    pub(super) async fn start(&self, port: u16) -> LinkResult<Child> {
        // OS確認および共有準備中に持ち主・名前・使用中の共有が変わったら開始しない。
        let now = Self::inspect().await?;
        if now.host != self.host || now.path != self.path || port < 1024 {
            return Err(DENIED);
        }
        cli(&self.path)
            .args([
                "serve",
                "--https=28443",
                &format!("http://127.0.0.1:{port}"),
            ])
            .spawn()
            .map_err(|_| OFFLINE)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn only_the_local_signed_in_device_with_https_already_enabled() {
        let mut live = json!({"BackendState":"Running","Self":{"Online":true,"DNSName":"my-pc.home-team.ts.net."},
           "CertDomains":["my-pc.home-team.ts.net"],"Peer":{"no":{"DNSName":"other.home-team.ts.net."}}});
        assert_eq!(own_address(&live).unwrap(), "my-pc.home-team.ts.net:28443");
        live["Self"]["Online"] = json!(false);
        assert!(own_address(&live).is_err());
        live["Self"]["Online"] = json!(true);
        live["CertDomains"] = json!(["other.home-team.ts.net"]);
        assert_eq!(own_address(&live).unwrap_err(), "CONNECTION_TAIL_CERT");
    }
    #[test]
    fn refuse_any_existing_share_or_custom_host() {
        assert!(unused(&json!({})));
        for config in [
            json!({"TCP":{}}),
            json!({"Web":{"a":{}}}),
            json!({"Foreground":{}}),
            json!({"AllowFunnel":true}),
            json!([]),
        ] {
            assert!(!unused(&config));
        }
        for value in [
            "abc.ts.net:28443",
            "-a.b.ts.net:28443",
            "a.b-.ts.net:28443",
            "a.b.ts.net:8443",
            "a.b.ts.net",
            "a@b.c.ts.net:28443",
            "x.d.e.ts.net:28443",
            "t.h.ts.net:28443/",
            "127.0.0.1:28443",
            "b.c.ts.net:28443?x",
            "Ａ.b.ts.net:28443",
            "a.b.ts.net:28443\n",
        ] {
            assert!(address(value).is_err());
        }
    }
}
