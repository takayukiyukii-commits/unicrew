//! 添付を一括で検査する。形式が違う物や読めない物があれば一通ごと止める。
use super::images::{InputImage, MAX_IMAGES_PER_MESSAGE, MAX_TOTAL_IMAGE_BYTES};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageFormat, ImageReader, Limits};
use std::io::{Cursor, Write};
use tempfile::NamedTempFile;

const INVALID: &str = "画像を読み取れません。形式と大きさを確認してください";
const MAX_BYTES: usize = 2_000_000;

#[derive(serde::Deserialize)]
pub(crate) struct Snapshot {
    mime: String,
    data: String,
}

pub(crate) fn prepare_images(items: Vec<Snapshot>) -> Result<Vec<InputImage>, &'static str> {
    if items.len() > MAX_IMAGES_PER_MESSAGE {
        return Err(INVALID);
    }
    // 各画像の端数とパディングを除いた実際のバイト数で合計を制限する。
    let mut total = 0u64;
    for item in &items {
        if item.data.len() > MAX_BYTES.div_ceil(3) * 4 {
            return Err(INVALID);
        }
        total += (item.data.trim_end_matches('=').len() * 3 / 4) as u64;
    }
    if total > MAX_TOTAL_IMAGE_BYTES {
        return Err(INVALID);
    }
    items.into_iter().map(prepare_image).collect()
}

fn prepare_image(item: Snapshot) -> Result<InputImage, &'static str> {
    let format = match item.mime.as_str() {
        "image/png" => ImageFormat::Png,
        "image/jpeg" => ImageFormat::Jpeg,
        _ => return Err(INVALID),
    };
    if item.data.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(INVALID);
    }
    let bytes = STANDARD.decode(item.data).map_err(|_| INVALID)?;
    if bytes.len() > MAX_BYTES || image::guess_format(&bytes).ok() != Some(format) {
        return Err(INVALID);
    }
    let reader = || ImageReader::with_format(Cursor::new(&bytes), format);
    let (width, height) = reader().into_dimensions().map_err(|_| INVALID)?;
    if u64::from(width) * u64::from(height) > 16_000_000 {
        return Err(INVALID);
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(160_000_000);
    let mut bounded = reader();
    bounded.limits(limits);
    bounded.decode().map_err(|_| INVALID)?;
    Ok(InputImage {
        path: String::new(),
        mime: Some(item.mime),
        snapshot: Some(bytes),
    })
}

/// 元の名前や場所を渡さない。途中で作れなくなった場合も、それまでの分がここで片付く。
pub(super) fn codex_files(images: &[InputImage]) -> Result<Vec<NamedTempFile>, String> {
    if !images.iter().any(|image| image.snapshot.is_some()) {
        return Ok(Vec::new());
    }
    images
        .iter()
        .map(|image| {
            let bytes = image.snapshot.as_ref().ok_or(INVALID)?;
            let suffix = match image.mime.as_deref() {
                Some("image/png") => ".png",
                Some("image/jpeg") => ".jpg",
                _ => return Err(INVALID.to_string()),
            };
            let mut builder = tempfile::Builder::new();
            builder.prefix("unicrew-").suffix(suffix);
            // Windows でアプリが終了処理を通れなくても、最後の読み手が閉じた時点で片付ける。
            #[cfg(windows)]
            let created = builder.make(|path| {
                use std::os::windows::fs::OpenOptionsExt;
                use windows_sys::Win32::Storage::FileSystem::{
                    FILE_ATTRIBUTE_TEMPORARY, FILE_FLAG_DELETE_ON_CLOSE,
                };
                std::fs::OpenOptions::new()
                    .create_new(true)
                    .read(true)
                    .write(true)
                    .custom_flags(FILE_ATTRIBUTE_TEMPORARY | FILE_FLAG_DELETE_ON_CLOSE)
                    .open(path)
            });
            #[cfg(not(windows))]
            let created = builder.tempfile();
            let mut file = created.map_err(|_| "添付画像を一時保存できません")?;
            file.write_all(bytes)
                .and_then(|_| file.flush())
                .map_err(|_| "添付画像を一時保存できません")?;
            Ok(file)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::images::build_user_payload;

    fn sample(format: ImageFormat) -> Snapshot {
        let mut buf = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 3)
            .write_to(&mut buf, format)
            .unwrap();
        Snapshot {
            mime: format.to_mime_type().into(),
            data: STANDARD.encode(buf.into_inner()),
        }
    }

    #[test]
    fn both_providers_receive_the_same_bytes_and_files_are_scoped() {
        let png = sample(ImageFormat::Png);
        let jpeg = sample(ImageFormat::Jpeg);
        let expected = [png.data.clone(), jpeg.data.clone()];
        let items = prepare_images(vec![png, jpeg]).unwrap();
        let (payload, skipped) = build_user_payload("確認", &items);
        assert_eq!(skipped, 0);
        let files = codex_files(&items).unwrap();
        assert_eq!(files.len(), 2);
        let paths: Vec<_> = files.iter().map(|f| f.path().to_owned()).collect();
        assert_ne!(paths[0], paths[1]);
        for (i, path) in paths.iter().enumerate() {
            let source = &payload["message"]["content"][i]["source"];
            assert_eq!(source["data"], expected[i]);
            assert_eq!(
                source["media_type"],
                items[i].mime.as_ref().unwrap().as_str()
            );
            assert_eq!(STANDARD.encode(std::fs::read(path).unwrap()), expected[i]);
        }
        drop(files);
        assert!(paths.iter().all(|p| !p.exists()));
    }

    #[test]
    fn bad_item_rejects_entire_message_even_after_valid_image() {
        for (mime, data) in [
            ("image/png", "!!!".into()),
            ("image/png", STANDARD.encode(b"\x89PNG\r\n\x1a\n")),
            ("image/png", sample(ImageFormat::Jpeg).data),
            ("image/svg+xml", sample(ImageFormat::Png).data),
            ("image/jpeg", "a".repeat(2_666_669)),
        ] {
            let wrong = Snapshot {
                mime: mime.into(),
                data,
            };
            assert!(prepare_images(vec![sample(ImageFormat::Png), wrong]).is_err());
        }
        assert!(prepare_images((0..9).map(|_| sample(ImageFormat::Png)).collect()).is_err());
        assert!(prepare_images((0..8).map(|_| sample(ImageFormat::Png)).collect()).is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn windows_removes_image_even_without_drop() {
        // 子は Rust の後始末を通さずに終了する。親は OS が片付けたことだけを調べる。
        const KEY: &str = "UNICREW_TEST_SNAPSHOT_CHILD";
        if std::env::var_os(KEY).is_some() {
            let items = prepare_images(vec![sample(ImageFormat::Png)]).unwrap();
            let files = codex_files(&items).unwrap();
            assert!(std::fs::read(files[0].path())
                .unwrap()
                .starts_with(b"\x89PNG"));
            println!("TEST_IMAGE={}", files[0].path().display());
            std::mem::forget(files);
            return;
        }
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "providers::snapshots::tests::windows_removes_image_even_without_drop",
                "--nocapture",
            ])
            .env(KEY, "1")
            .output()
            .unwrap();
        assert!(output.status.success());
        let log = String::from_utf8(output.stdout).unwrap();
        let path = log
            .lines()
            .find_map(|line| line.strip_prefix("TEST_IMAGE="))
            .unwrap();
        assert!(!std::path::Path::new(path).try_exists().unwrap());
    }

    #[test]
    fn legacy_paths_do_not_create_temporary_files() {
        let legacy: InputImage =
            serde_json::from_str(r#"{"path":"old.png","snapshot":[1]}"#).unwrap();
        assert!(legacy.snapshot.is_none());
        assert!(codex_files(&[legacy]).unwrap().is_empty());
    }
}
