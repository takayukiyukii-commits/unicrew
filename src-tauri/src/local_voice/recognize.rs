//! 確認済みのファイルを指定してローカルの Whisper を1回だけ起動する。
//! CLI に渡すのはモノラルの音声のみ。辞書の適用、編集、下書きへの追加は画面側。
use super::{
    models::{executable, Model},
    Language, Result,
};
use crate::process_group::ProcessGroup;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    sync::oneshot,
    time::timeout,
};

const SAMPLE_RATE: u32 = 16_000;
pub(super) const MAX_BYTES: usize = SAMPLE_RATE as usize * 2 * 60;
const MAX_TEXT: u64 = 16_384;

/// 画面から届いた音。任意の形式のファイルやファイル名は受け取らない。
pub(super) fn pcm16(encoded: &str) -> Result<Vec<u8>> {
    if encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err("invalid");
    }
    let pcm = STANDARD.decode(encoded).map_err(|_| "invalid")?;
    if pcm.len() > MAX_BYTES || pcm.len() % 2 != 0 {
        return Err("invalid");
    }
    Ok(pcm)
}

fn wav(encoded: &str) -> Result<Vec<u8>> {
    let pcm = pcm16(encoded)?;
    if pcm.len() < 8_000 {
        return Err("invalid");
    }
    // 無音のときに無関係の文字列が返ることを避ける。
    if !pcm
        .chunks_exact(2)
        .any(|p| i16::from_le_bytes([p[0], p[1]]).unsigned_abs() >= 64)
    {
        return Err("silent");
    }
    let n = pcm.len() as u32;
    let mut out = Vec::with_capacity(44 + pcm.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(n + 36).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    out.extend_from_slice(&(SAMPLE_RATE * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&n.to_le_bytes());
    out.extend_from_slice(&pcm);
    Ok(out)
}

async fn read_text(dir: &Path) -> Result<String> {
    // Whisperは一部の変換エラーでも終了番号0を返す。今回の出力を必ず確かめる。
    let path = dir.join("-.txt");
    let file = tokio::fs::File::open(path).await.map_err(|_| "recognize")?;
    let mut text = String::new();
    file.take(MAX_TEXT + 1)
        .read_to_string(&mut text)
        .await
        .map_err(|_| "recognize")?;
    let text = clean(&text)?;
    if text.is_empty() {
        return Err("silent");
    }
    Ok(text)
}

/// 変換した文字を確かめて整える。見えない文字や長すぎる文は通さない。
pub(super) fn clean(text: &str) -> Result<String> {
    if text.len() as u64 > MAX_TEXT || text.chars().any(|ch| {
        (ch.is_control() && !matches!(ch, '\r' | '\n' | '\t')) ||
        matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{200b}' | '\u{feff}')
    }) {
        return Err("invalid");
    }
    Ok(text.trim().replace("\r\n", "\n"))
}

/// PC の中だけで動かす。モデルの自動取得と、ほかの道具の鍵を渡すことを防ぐ。
pub(super) fn local_only(cmd: &mut Command) {
    cmd.env("PYTHONUTF8", "1")
        .env("HF_HUB_OFFLINE", "1")
        .env("OMP_NUM_THREADS", "2")
        .env_remove("OPENAI_API_KEY")
        .env_remove("ANTHROPIC_API_KEY")
        .env_remove("PYTHONPATH")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
}

/// 今回起動した物を、その子も含めて止める。もう終わっていてもよい。
pub(super) async fn shut(child: &mut Child, group: &ProcessGroup) -> Result<()> {
    group.stop().map_err(|_| "stop")?;
    timeout(Duration::from_secs(5), child.wait())
        .await
        .map_err(|_| "stop")?
        .map_err(|_| "stop")?;
    Ok(())
}

fn command(program: &Path, model: &Path, dir: &Path, language: Language) -> Command {
    let mut cmd = Command::new(program);
    local_only(&mut cmd);
    cmd.current_dir(dir)
        .args(["-", "--model"])
        .arg(model)
        .args([
            "--device",
            "cpu",
            "--fp16",
            "False",
            "--threads",
            "2",
            "--task",
            if matches!(language, Language::Translate) {
                "translate"
            } else {
                "transcribe"
            },
            "--output_dir",
        ])
        .arg(dir)
        .args([
            "--output_format",
            "txt",
            "--verbose",
            "False",
            "--temperature",
            "0",
            "--temperature_increment_on_fallback",
            "None",
            "--condition_on_previous_text",
            "False",
        ]);
    match language {
        Language::Ja => {
            cmd.args(["--language", "ja"]);
        }
        Language::En => {
            cmd.args(["--language", "en"]);
        }
        Language::Auto | Language::Translate => {}
    }
    cmd
}

pub(super) async fn transcribe(
    model: Model,
    language: Language,
    pcm: String,
    mut stop: oneshot::Receiver<()>,
) -> Result<String> {
    let program = executable("whisper").ok_or("tools")?;
    executable("ffmpeg").ok_or("tools")?;
    let bytes = wav(&pcm)?;
    let path = tokio::select! {
        biased;
        _ = &mut stop => return Err("canceled"),
        verified = timeout(Duration::from_secs(45), model.verified()) => verified.map_err(|_| "timeout")??,
    };
    // モデル名だけを渡すとCLIが自動取得するため、照合済みの絶対パスだけを渡す。
    let dir = tempfile::tempdir().map_err(|_| "storage")?;
    let mut cmd = command(&program, &path, dir.path(), language);
    let (mut child, group) = ProcessGroup::task(&mut cmd).map_err(|_| "tools")?;
    let operation = async {
        let mut pipe = child.stdin.take().ok_or("recognize")?;
        pipe.write_all(&bytes).await.map_err(|_| "recognize")?;
        drop(pipe);
        let status = child.wait().await.map_err(|_| "recognize")?;
        if !status.success() {
            return Err("recognize");
        }
        read_text(dir.path()).await
    };
    let result = tokio::select! {
        biased;
        _ = stop => Err("canceled"),
        result = timeout(Duration::from_secs(180), operation) => result.unwrap_or(Err("timeout")),
    };
    // 変換中の取り消しでは、今回のCLIが起動したデコーダーも同時に終了する。
    if result.is_err() && child.id().is_some() {
        shut(&mut child, &group).await?;
    }
    dir.close().map_err(|_| "storage")?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_only_mono_pcm16_and_caps_length() {
        let pcm = [0, 128].repeat(8_000);
        let data = wav(&STANDARD.encode(&pcm)).unwrap();
        assert_eq!(&data[..4], b"RIFF");
        assert_eq!(&data[8..16], b"WAVEfmt ");
        assert_eq!(&data[22..24], &1u16.to_le_bytes());
        assert_eq!(&data[24..28], &16_000u32.to_le_bytes());
        assert_eq!(&data[34..36], &16u16.to_le_bytes());
        assert_eq!(&data[40..44], &16_000u32.to_le_bytes());
        assert_eq!(&data[44..], pcm);
        assert_eq!(wav(&STANDARD.encode([0; 8_000])), Err("silent"));
        assert_eq!(wav("not-a-file"), Err("invalid"));
        for len in [0, 7_998, 8_001, MAX_BYTES + 2] {
            assert_eq!(wav(&STANDARD.encode(vec![42; len])), Err("invalid"));
        }
    }

    #[tokio::test]
    async fn requires_output_even_for_a_successful_exit() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        assert_eq!(read_text(dir).await, Err("recognize"));
        let file = dir.join("-.txt");
        for (value, error) in [
            (" ", "silent"),
            ("A\u{202e} B", "invalid"),
            ("a\0b", "invalid"),
        ] {
            std::fs::write(&file, value).unwrap();
            assert_eq!(read_text(dir).await, Err(error));
        }
        std::fs::write(&file, "a".repeat(MAX_TEXT as usize + 1)).unwrap();
        assert_eq!(read_text(dir).await, Err("invalid"));
        std::fs::write(&file, " 今日は\r\n晴れです。\n").unwrap();
        assert_eq!(read_text(dir).await.unwrap(), "今日は\n晴れです。");
    }

    #[test]
    fn never_accepts_a_url_or_model_name_for_download_in_transcription() {
        let temp = tempfile::tempdir().unwrap();
        let model = temp.path().join("sample model.pt");
        let cmd = command(Path::new("whisper"), &model, temp.path(), Language::En);
        let args: Vec<_> = cmd.as_std().get_args().collect();
        for lang in [Language::Auto, Language::Translate] {
            let c = command(Path::new("whisper"), &model, temp.path(), lang);
            let a: Vec<_> = c.as_std().get_args().collect();
            assert!(!a.iter().any(|s| *s == "--language"));
            assert_eq!(
                a.iter().any(|s| *s == "translate"),
                matches!(lang, Language::Translate)
            );
        }
        assert_eq!(args[0], "-");
        assert!(args
            .windows(2)
            .any(|v| v[0] == "--model" && v[1] == model.as_os_str()));
        assert!(args
            .windows(2)
            .any(|v| v[0] == "--language" && v[1] == "en"));
        assert!(!args.iter().any(|a| a.to_string_lossy().contains("://")));
    }

    // 実機の準備があるときだけ、マイクを使わず16kHzの合成音声で経路を通す。
    #[tokio::test]
    #[ignore = "手元のWhisper、FFmpeg、モデル、合成音声が必要"]
    async fn offline_synthetic_sample() {
        let base =
            std::path::PathBuf::from(std::env::var_os("UNICREW_VOICE_TEST_SAMPLES").unwrap());
        for (lang, file, expected) in [
            (Language::Ja, "ja.pcm", "明日の予定"),
            (Language::En, "en.pcm", "tomorrow"),
        ] {
            let bytes = std::fs::read(base.join(file)).unwrap();
            let (_tx, stop) = oneshot::channel();
            let result = transcribe(Model::Tiny, lang, STANDARD.encode(bytes), stop)
                .await
                .unwrap();
            assert!(result.contains(expected));
        }
    }
}
