//! 共有を選んだときだけ、利用者の確認を得て公式の接続用プログラムを取得する。
//! https://github.com/cloudflare/cloudflared/releases/tag/2026.12.1
use super::{broker::OFFLINE, LinkResult};
use reqwest::redirect::Policy;
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    path::Path,
    process::Stdio,
    time::Duration,
};
use tempfile::TempDir;
use tokio::process::{Child, Command};

const VERSION: &str = "2026.12.1";
const BAD: &str = "CONNECTION_PROGRAM";
const MISSING: &str = "CONNECTION_INSTALL";
const MAX: u64 = 96 * 1024 * 1024;
#[derive(Clone, Copy)]
struct Asset {
    file: &'static str,
    download: &'static str,
    binary: &'static str,
}
fn asset(os: &str, arch: &str) -> LinkResult<Asset> {
    // macOS は配布された圧縮ファイルと、その中の実行ファイルをそれぞれ照合する。
    Ok(match (os, arch) {
        ("macos", "x86_64") => Asset {
            file: "cloudflared-darwin-amd64.tgz",
            download: "647e4c9fdad530636928e855c40a8d612c54d3901e3082382589a459204d30b4",
            binary: "74334170b013434334d5575d868b82006fed7a69ce8de14639382a6c4608b43e",
        },
        ("macos", "aarch64") => Asset {
            file: "cloudflared-darwin-arm64.tgz",
            download: "9d632cca1a44988dc173a7de348589e5b0bdb67d37903f0474dfb0d62215aebb",
            binary: "872ccacd4f19360dd8a96f24b80bdae766ed7a8771cf3b8d69dbad864d6da079",
        },
        ("linux", "x86_64") => Asset {
            file: "cloudflared-linux-amd64",
            download: "0b11d07d65a43a66da5f9a883a8defe8aa5da0d69b4cfcf461601cd32cbf7657",
            binary: "0b11d07d65a43a66da5f9a883a8defe8aa5da0d69b4cfcf461601cd32cbf7657",
        },
        ("linux", "aarch64") => Asset {
            file: "cloudflared-linux-arm64",
            download: "b577984c074b37547753266775915340caf31b43893d26f62093bec172b89ae9",
            binary: "b577984c074b37547753266775915340caf31b43893d26f62093bec172b89ae9",
        },
        ("windows", "x86_64") => Asset {
            file: "cloudflared-windows-amd64.exe",
            download: "a2d069c637a199e208a83fc38247ae7cccd128d90d2335ed74f31224cb83db3b",
            binary: "a2d069c637a199e208a83fc38247ae7cccd128d90d2335ed74f31224cb83db3b",
        },
        _ => return Err("CONNECTION_PLATFORM"),
    })
}
fn target() -> LinkResult<Asset> {
    asset(std::env::consts::OS, std::env::consts::ARCH)
}
fn matches(bytes: &[u8], expected: &str) -> bool {
    format!("{:x}", Sha256::digest(bytes)) == expected
}
fn unpack(data: Vec<u8>, target: Asset) -> LinkResult<Vec<u8>> {
    if !matches(&data, target.download) {
        return Err(BAD);
    }
    let file = if target.file.ends_with(".tgz") {
        let archive = flate2::read::GzDecoder::new(&data[..]);
        let mut tar = tar::Archive::new(archive.take(MAX + 65536));
        let mut raw = Vec::new();
        for entry in tar.entries().map_err(|_| BAD)? {
            let entry = entry.map_err(|_| BAD)?;
            if entry.path_bytes().as_ref() != b"cloudflared" {
                continue;
            }
            if !entry.header().entry_type().is_file() || !raw.is_empty() || entry.size() > MAX {
                return Err(BAD);
            }
            entry.take(MAX + 1).read_to_end(&mut raw).map_err(|_| BAD)?;
        }
        raw
    } else {
        data
    };
    if file.len() as u64 > MAX || !matches(&file, target.binary) {
        return Err(BAD);
    }
    Ok(file)
}
fn trusted_redirect(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
            )
        )
}
async fn download(target: Asset) -> LinkResult<Vec<u8>> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() < 4 && trusted_redirect(attempt.url()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .timeout(Duration::from_secs(150))
        .build()
        .map_err(|_| OFFLINE)?;
    let url = format!(
        "https://github.com/cloudflare/cloudflared/releases/download/{VERSION}/{}",
        target.file
    );
    let mut res = client.get(url).send().await.map_err(|_| OFFLINE)?;
    if !res.status().is_success() || res.content_length().is_some_and(|n| n > MAX) {
        return Err(OFFLINE);
    }
    let mut data = Vec::new();
    while let Some(next) = res.chunk().await.map_err(|_| OFFLINE)? {
        if data.len() + next.len() > MAX as usize {
            return Err(BAD);
        }
        data.extend_from_slice(&next);
    }
    Ok(data)
}
pub async fn install(root: &Path) -> LinkResult<()> {
    let spec = target()?;
    let dir = root.join("connect").join(VERSION);
    let body = download(spec).await?;
    tokio::task::spawn_blocking(move || {
        let bytes = unpack(body, spec)?;
        std::fs::create_dir_all(&dir).map_err(|_| BAD)?;
        let mut destination = tempfile::NamedTempFile::new_in(&dir).map_err(|_| BAD)?;
        destination.write_all(&bytes).map_err(|_| BAD)?;
        destination.as_file().sync_all().map_err(|_| BAD)?;
        destination
            .persist(dir.join("program.bin"))
            .map_err(|_| BAD)?;
        Ok(())
    })
    .await
    .map_err(|_| BAD)?
}
pub fn installed(root: &Path) -> LinkResult<bool> {
    target()?;
    Ok(root
        .join("connect")
        .join(VERSION)
        .join("program.bin")
        .is_file())
}
pub struct Program {
    directory: TempDir,
    path: std::path::PathBuf,
}
pub async fn prepare(root: &Path) -> LinkResult<Program> {
    let file = root.join("connect").join(VERSION).join("program.bin");
    let spec = target()?;
    tokio::task::spawn_blocking(move || {
        let mut bytes = Vec::new();
        let src = std::fs::File::open(file).map_err(|_| MISSING)?;
        if !src.metadata().is_ok_and(|m| m.is_file() && m.len() <= MAX) {
            return Err(BAD);
        }
        src.take(MAX + 1).read_to_end(&mut bytes).map_err(|_| BAD)?;
        if !matches(&bytes, spec.binary) {
            return Err(BAD);
        }
        // 毎回、確認したバイト列だけを新しい専用フォルダに置く。PATH上の同名プログラムは起動しない。
        let directory = tempfile::Builder::new()
            .prefix("unicrew-share-")
            .tempdir()
            .map_err(|_| BAD)?;
        let path = directory.path().join(if cfg!(windows) {
            "cloudflared.exe"
        } else {
            "cloudflared"
        });
        let mut temp = std::fs::File::create_new(&path).map_err(|_| BAD)?;
        temp.write_all(&bytes).map_err(|_| BAD)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            temp.set_permissions(std::fs::Permissions::from_mode(0o700))
                .map_err(|_| BAD)?;
        }
        drop(temp);
        std::fs::write(directory.path().join("config.yml"), "{}\n").map_err(|_| BAD)?;
        Ok(Program { directory, path })
    })
    .await
    .map_err(|_| BAD)?
}
impl Program {
    pub fn start(&self, token: &str) -> LinkResult<Child> {
        if !(32..=8192).contains(&token.len()) || !token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(BAD);
        }
        let mut cmd = Command::new(&self.path);
        cmd.current_dir(self.directory.path())
            .env_clear()
            .args([
                "tunnel",
                "--no-autoupdate",
                "--config",
                "config.yml",
                "--metrics",
                "127.0.0.1:0",
                "--loglevel",
                "error",
                "run",
            ])
            .env("TUNNEL_TOKEN", token)
            .env("HOME", self.directory.path())
            .env("USERPROFILE", self.directory.path())
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        for key in ["SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR", "LANG"] {
            if let Some(value) = std::env::var_os(key) {
                cmd.env(key, value);
            }
        }
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        cmd.spawn().map_err(|_| BAD)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separate_hashes_for_archive_and_executable() {
        for (os, cpu) in [
            ("windows", "x86_64"),
            ("macos", "x86_64"),
            ("macos", "aarch64"),
            ("linux", "x86_64"),
            ("linux", "aarch64"),
        ] {
            let item = asset(os, cpu).unwrap();
            assert_eq!(item.download.len(), 64);
            assert_eq!(item.binary.len(), 64);
            assert_eq!(item.download != item.binary, os == "macos");
            assert!(unpack(vec![0, 1], item).is_err());
        }
        assert!(!trusted_redirect(
            &"https://github.com.example.org/test".parse().unwrap()
        ));
        assert!(trusted_redirect(
            &"https://release-assets.githubusercontent.com/test"
                .parse()
                .unwrap()
        ));
    }
}
