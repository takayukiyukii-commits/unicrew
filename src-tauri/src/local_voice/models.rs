//! 対象は OpenAI Whisper の多言語版3種。モデル名、容量、照合値は画面から受け取らない。
//! 出典 https://github.com/openai/whisper/blob/main/whisper/__init__.py
use super::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Model {
    Tiny,
    Base,
    Small,
}

const CHOICES: [Model; 3] = [Model::Tiny, Model::Base, Model::Small];

#[derive(Clone, Copy)]
struct Spec {
    file: &'static str,
    bytes: u64,
    sha: &'static str,
}

impl Model {
    fn spec(self) -> Spec {
        match self {
            Self::Tiny => Spec {
                file: "tiny.pt",
                bytes: 75_572_083,
                sha: "65147644a518d12f04e32d6f3b26facc3f8dd46e5390956a9424a650c0ce22b9",
            },
            Self::Base => Spec {
                file: "base.pt",
                bytes: 145_262_807,
                sha: "ed3a0b6b1c0edf879ad9b11b1af5a0e6ab5db9205f891f668f8b0e6c6326e34e",
            },
            Self::Small => Spec {
                file: "small.pt",
                bytes: 483_617_219,
                sha: "9ecf779972d90ba49c06d968637d720dd632c55bbf19d441fb42bf17a411e794",
            },
        }
    }

    fn sources(self) -> Vec<PathBuf> {
        // 既存の Whisper の保存先は参照だけ。新しく取得する場合はアプリの保管場所に限る。
        let mut paths = Vec::new();
        for root in [
            private_dir(),
            std::env::var_os("XDG_CACHE_HOME").map(|p| PathBuf::from(p).join("whisper")),
            dirs::home_dir().map(|p| p.join(".cache/whisper")),
        ]
        .into_iter()
        .flatten()
        .filter(|p| p.is_absolute())
        {
            let path = root.join(self.spec().file);
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
        paths
    }

    pub(super) async fn verified(self) -> Result<PathBuf> {
        let spec = self.spec();
        let mut reason = "missing";
        for path in self.sources() {
            if !path.exists() {
                continue;
            }
            match spec.verify(&path).await {
                Ok(()) => return Ok(path),
                Err(e) => reason = e,
            }
        }
        Err(reason)
    }
}

fn private_dir() -> Option<PathBuf> {
    dirs::cache_dir()
        .filter(|p| p.is_absolute())
        .map(|p| p.join("jp.unilinks.unicrew/whisper"))
}

impl Spec {
    fn url(&self) -> String {
        format!(
            "https://openaipublic.azureedge.net/main/whisper/models/{}/{}",
            self.sha, self.file
        )
    }

    fn looks_ready(&self, file: &Path) -> bool {
        fs::symlink_metadata(file).is_ok_and(|meta| meta.is_file() && meta.len() == self.bytes)
    }

    fn check(&self, len: u64, digest: Sha256) -> Result<()> {
        if len != self.bytes || format!("{:x}", digest.finalize()) != self.sha {
            return Err("damaged");
        }
        Ok(())
    }

    async fn verify(&self, file: &Path) -> Result<()> {
        if !self.looks_ready(file) {
            return Err("damaged");
        }
        let mut source = tokio::fs::File::open(file).await.map_err(|_| "storage")?;
        let mut hasher = Sha256::new();
        let mut buf = vec![0; 128 * 1024];
        let mut total = 0;
        loop {
            let n = source.read(&mut buf).await.map_err(|_| "storage")?;
            if n == 0 {
                break;
            }
            total += n as u64;
            if total > self.bytes {
                return Err("damaged");
            }
            hasher.update(&buf[..n]);
        }
        self.check(total, hasher)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Inventory {
    whisper: bool,
    ffmpeg: bool,
    models: Vec<Entry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    model: Model,
    bytes: u64,
    present: bool,
    can_download: bool,
}

impl Inventory {
    pub(super) fn inspect() -> Self {
        // 設定を開いただけでは大きなファイルの読み込みも通信も行わない。
        Self {
            whisper: executable("whisper").is_some(),
            ffmpeg: executable("ffmpeg").is_some(),
            models: CHOICES
                .iter()
                .map(|&model| {
                    let spec = model.spec();
                    Entry {
                        model,
                        bytes: spec.bytes,
                        present: model.sources().iter().any(|p| spec.looks_ready(p)),
                        can_download: private_dir()
                            .is_some_and(|dir| !dir.join(spec.file).exists()),
                    }
                })
                .collect(),
        }
    }
}

pub(super) fn executable(name: &str) -> Option<PathBuf> {
    crate::program_in(
        &std::env::var_os("PATH")?,
        &format!("{name}{}", std::env::consts::EXE_SUFFIX),
    )
}

pub(super) async fn download(model: Model) -> Result<()> {
    let spec = model.spec();
    let dir = private_dir().ok_or("storage")?;
    let target = dir.join(spec.file);
    if target.exists() {
        return Err("exists");
    }
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|_| "storage")?;
    let tmp = tempfile::NamedTempFile::new_in(&dir).map_err(|_| "storage")?;
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(900))
        .build()
        .map_err(|_| "download")?;
    let mut response = client
        .get(spec.url())
        .send()
        .await
        .map_err(|_| "download")?;
    if response.status() != reqwest::StatusCode::OK
        || response.content_length().is_some_and(|n| n != spec.bytes)
    {
        return Err("download");
    }
    let mut writer = tokio::fs::File::from_std(tmp.reopen().map_err(|_| "storage")?);
    let mut digest = Sha256::new();
    let mut total = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| "download")? {
        total += chunk.len() as u64;
        if total > spec.bytes {
            return Err("damaged");
        }
        digest.update(&chunk);
        writer.write_all(&chunk).await.map_err(|_| "storage")?;
    }
    writer.flush().await.map_err(|_| "storage")?;
    drop(writer);
    finish(tmp, &target, spec, total, digest)
}

fn finish(
    tmp: tempfile::NamedTempFile,
    target: &Path,
    spec: Spec,
    total: u64,
    digest: Sha256,
) -> Result<()> {
    spec.check(total, digest)?;
    tmp.persist_noclobber(target).map_err(|e| {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            "exists"
        } else {
            "storage"
        }
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEST: Spec = Spec {
        file: "test.pt",
        bytes: 3,
        sha: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    };

    #[test]
    fn names_are_fixed_and_all_urls_have_the_expected_digest() {
        for invalid in [
            "base.en",
            "../tiny",
            "large",
            "https://example.invalid/model",
        ] {
            assert!(serde_json::from_value::<Model>(invalid.into()).is_err());
        }
        for model in CHOICES {
            let spec = model.spec();
            assert!(spec
                .url()
                .starts_with("https://openaipublic.azureedge.net/main/whisper/models/"));
            assert_eq!(spec.sha.len(), 64);
            assert!(spec.sha.bytes().all(|c| c.is_ascii_hexdigit()));
            assert!(spec.url().ends_with(&format!("{}/{}", spec.sha, spec.file)));
        }
    }

    #[tokio::test]
    async fn verifies_bytes_not_just_size() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join(TEST.file);
        for contents in ["", "ab", "abd", "abcd"] {
            fs::write(&file, contents).unwrap();
            assert_eq!(TEST.verify(&file).await, Err("damaged"));
        }
        fs::write(&file, "abc").unwrap();
        TEST.verify(&file).await.unwrap();
    }

    #[test]
    fn refuses_partial_and_never_replaces_another_copy() {
        let temp = tempfile::tempdir().unwrap();
        let target = temp.path().join(TEST.file);
        let save = |data: &[u8]| {
            use std::io::Write;
            let mut tmp = tempfile::NamedTempFile::new_in(temp.path()).unwrap();
            tmp.write_all(data).unwrap();
            finish(
                tmp,
                &target,
                TEST,
                data.len() as u64,
                Sha256::new().chain_update(data),
            )
        };
        assert_eq!(save(b"ab"), Err("damaged"));
        assert_eq!(save(b"xyz"), Err("damaged"));
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 0);
        save(b"abc").unwrap();
        fs::write(&target, "existing").unwrap();
        assert_eq!(save(b"abc"), Err("exists"));
        assert_eq!(fs::read_to_string(&target).unwrap(), "existing");
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 1);
    }
}
