//! 利用者がその場で選んだ新しいファイルに、画面で作った写しを保存する。
use std::io::{ErrorKind, Write};
use std::path::Path;
use tauri_plugin_dialog::{DialogExt, FilePath};

const LIMIT: usize = 8 * 1024 * 1024;
const ERROR: &str = "COPY_WRITE";
const NAME: &str = "COPY_NAME";

// 元の名前に拡張子が無いもの（.env や Makefile）は、種類を照合しない。
fn new_file(path: &Path, extension: Option<&str>, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or(NAME)?;
    let name = path.file_name().and_then(|s| s.to_str()).ok_or(NAME)?;
    if !path.is_absolute()
        || name.contains(':')
        || name.chars().any(char::is_control)
        || extension.is_some_and(|want| {
            !path
                .extension()
                .is_some_and(|s| s.eq_ignore_ascii_case(want))
        })
    {
        return Err(NAME.into());
    }
    // 書き終わるまでは同じフォルダーの一時ファイル。選んだ後に同名で作られても上書きしない。
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|_| ERROR)?;
    file.write_all(bytes).map_err(|_| ERROR)?;
    file.as_file().sync_all().map_err(|_| ERROR)?;
    file.persist_noclobber(path)
        .map_err(|err| match err.error.kind() {
            ErrorKind::AlreadyExists => "COPY_EXISTS",
            _ => ERROR,
        })?;
    Ok(())
}

fn conversation(content: String) -> Result<Vec<u8>, String> {
    if content.len() > LIMIT {
        return Err("COPY_LIMIT".into());
    }
    if content.trim().is_empty() || content.contains('\0') {
        return Err(ERROR.into());
    }
    Ok(content.into_bytes())
}

#[tauri::command]
pub(crate) async fn save_conversation_copy(
    window: tauri::WebviewWindow,
    english: bool,
    content: String,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err(ERROR.into());
    }
    let bytes = conversation(content)?;
    let title = if english {
        "Save messages to a new Markdown file"
    } else {
        "発言を新しいMarkdownファイルに保存"
    };
    save_copy(window, bytes, title, None, Some("md"), "Markdown").await
}

// 色の書き出しには、端末の設定や手順を含めない。新しい JSON ファイルに限る。
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PaletteSide {
    canvas: String,
    accent: String,
    #[serde(default, deserialize_with = "color_value", skip_serializing_if = "Option::is_none")]
    surface: Option<String>,
    #[serde(default, deserialize_with = "color_value", skip_serializing_if = "Option::is_none")]
    border: Option<String>,
    #[serde(default, deserialize_with = "color_value", skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(default, deserialize_with = "color_value", skip_serializing_if = "Option::is_none")]
    muted: Option<String>,
    #[serde(default, deserialize_with = "color_value", skip_serializing_if = "Option::is_none")]
    accent_soft: Option<String>,
}

// 項目がないときだけ自動。明示した null や文字列以外は受け取らない。
fn color_value<'de, D: serde::Deserializer<'de>>(de: D) -> Result<Option<String>, D::Error> {
    <String as serde::Deserialize>::deserialize(de).map(Some)
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct PaletteSides {
    light: PaletteSide,
    dark: PaletteSide,
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Palette {
    format: String,
    version: u8,
    name: String,
    variants: PaletteSides,
}

fn palette_bytes(theme: &Palette) -> Result<Vec<u8>, String> {
    if theme.format != "unicrew-theme"
        || theme.name.trim().is_empty()
        || theme.name.chars().count() > 48
        || theme.name.chars().any(char::is_control)
    {
        return Err(ERROR.into());
    }
    let mut version = 1;
    for side in [&theme.variants.light, &theme.variants.dark] {
        let additional = [&side.surface, &side.border, &side.text, &side.muted, &side.accent_soft];
        if additional.iter().any(|color| color.is_some()) {
            version = 2;
        }
        for color in [&side.canvas, &side.accent].into_iter().chain(additional.into_iter().flatten()) {
            if color.len() != 7
                || !color.starts_with('#')
                || !color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
            {
                return Err(ERROR.into());
            }
        }
    }
    if theme.version != version {
        return Err(ERROR.into());
    }
    let mut result = serde_json::to_vec_pretty(theme).map_err(|_| ERROR)?;
    result.push(b'\n');
    Ok(result)
}

#[tauri::command]
pub(crate) async fn save_color_theme(
    window: tauri::WebviewWindow,
    english: bool,
    theme: Palette,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err(ERROR.into());
    }
    let bytes = palette_bytes(&theme)?;
    let title = if english {
        "Save colors to a new JSON file"
    } else {
        "配色を新しいJSONファイルに保存"
    };
    save_copy(window, bytes, title, None, Some("json"), "UNICREW").await
}

fn png(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > 16 * 1024 * 1024 {
        return Err("COPY_LIMIT".into());
    }
    let reader =
        image::ImageReader::with_format(std::io::Cursor::new(bytes), image::ImageFormat::Png);
    let (width, height) = reader.into_dimensions().map_err(|_| ERROR)?;
    if width == 0 || height == 0 || width > 8192 || height > 8192 || width * height > 16_000_000 {
        return Err("COPY_LIMIT".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn save_annotated_image(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, String> {
    if !matches!(window.label(), "main" | "preview") {
        return Err(ERROR.into());
    }
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(ERROR.into());
    };
    png(bytes)?;
    let title = if request
        .headers()
        .get("x-unicrew-language")
        .is_some_and(|x| x == "en")
    {
        "Save a new PNG with your marks"
    } else {
        "書き込みを加えた画像を新しいPNGに保存"
    };
    save_copy(window, bytes.clone(), title, None, Some("png"), "PNG").await
}

// 録画は種類を中身から選ぶ。名前・拡張子・保存先をページ側から受け取らない。
fn movie(bytes: &[u8]) -> Result<(&'static str, &'static str), String> {
    if bytes.len() > 64 * 1024 * 1024 {
        return Err("COPY_LIMIT".to_owned());
    }
    if bytes.len() < 16 {
        return Err(ERROR.to_owned());
    }
    if bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3])
        && bytes[..bytes.len().min(256)]
            .windows(4)
            .any(|part| part == b"webm")
    {
        return Ok(("webm", "WebM"));
    }
    if &bytes[4..8] == b"ftyp"
        && matches!(
            &bytes[8..12],
            b"isom" | b"iso5" | b"iso6" | b"mp42" | b"avc1"
        )
    {
        return Ok(("mp4", "MP4"));
    }
    Err(ERROR.to_owned())
}

#[tauri::command]
pub(crate) async fn save_browser_recording(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, String> {
    if !crate::browser_surface::caller(window.label()) {
        return Err(ERROR.to_owned());
    }
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(ERROR.to_owned());
    };
    let (extension, format) = movie(bytes)?;
    let title = if request
        .headers()
        .get("x-unicrew-language")
        .is_some_and(|v| v == "en")
    {
        "Save a new recording"
    } else {
        "録画を新しいファイルに保存"
    };
    save_copy(window, bytes.clone(), title, None, Some(extension), format).await
}

/// 画面で見ているファイル、または編集中の文を、元と同じ名前の写しにする。元のファイルには書かない。
async fn file_copy(
    owner: &str,
    workspace: Option<&str>,
    file: &str,
    content: Option<String>,
) -> Result<(String, Vec<u8>), String> {
    let Some(content) = content else {
        return crate::side_review::copy_source(owner, workspace, file).await;
    };
    if owner != "main" || content.contains('\0') {
        return Err(ERROR.into());
    }
    if content.len() > crate::side_review::COPY {
        return Err("COPY_LIMIT".into());
    }
    // 元のファイルが消えた後でも、編集した文を残せる。
    let name = Path::new(file)
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or(NAME)?;
    Ok((name.to_owned(), content.into_bytes()))
}

#[tauri::command]
pub(crate) async fn save_file_copy(
    window: tauri::WebviewWindow,
    workspace: Option<String>,
    file: String,
    content: Option<String>,
    english: bool,
) -> Result<bool, String> {
    let (name, bytes) = file_copy(window.label(), workspace.as_deref(), &file, content).await?;
    let title = if english {
        "Save a copy to a new file"
    } else {
        "別の新しいファイルに保存"
    };
    let extension = Path::new(&name)
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_owned);
    let format = extension.as_deref().unwrap_or_default().to_uppercase();
    save_copy(window, bytes, title, Some(name), extension.as_deref(), &format).await
}

async fn save_copy(
    window: tauri::WebviewWindow,
    bytes: Vec<u8>,
    title: &str,
    name: Option<String>,
    extension: Option<&str>,
    format: &str,
) -> Result<bool, String> {
    let mut dialog = window.dialog().file().set_parent(&window).set_title(title);
    if let Some(name) = name {
        // 元のフォルダーから始めると、毎回「同じ名前があります」になる。
        if let Some(folder) = dirs::download_dir() {
            dialog = dialog.set_directory(folder);
        }
        dialog = dialog.set_file_name(name);
    } else {
        dialog = dialog.set_file_name(format!(
            "UNICREW-{}.{}",
            chrono::Local::now().format("%Y%m%d-%H%M%S"),
            extension.unwrap_or_default()
        ));
    }
    if let Some(extension) = extension {
        dialog = dialog.add_filter(format, &[extension]);
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    dialog.save_file(move |file| {
        let _ = send.send(file);
    });
    let Some(file) = receive.await.map_err(|_| ERROR)? else {
        return Ok(false);
    };
    let FilePath::Path(path) = file else {
        return Err(NAME.into());
    };
    let extension = extension.map(str::to_owned);
    tauri::async_runtime::spawn_blocking(move || new_file(&path, extension.as_deref(), &bytes))
        .await
        .map_err(|_| ERROR)??;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exports_only_the_named_color_pair() {
        let mut value = serde_json::json!({
            "format": "unicrew-theme", "version": 1, "name": "庭の色",
            "variants": {
                "light": { "canvas": "#fcfff0", "accent": "#5566CC" },
                "dark": { "canvas": "#223355", "accent": "#ffee44" }
            }
        });
        let mut item: Palette = serde_json::from_value(value.clone()).unwrap();
        let encoded = palette_bytes(&item).unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&encoded).unwrap(),
            value
        );
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("colors.json");
        new_file(&path, Some("json"), &encoded).unwrap();
        assert_eq!(new_file(&path, Some("json"), b"{}").unwrap_err(), "COPY_EXISTS");
        assert_eq!(std::fs::read(path).unwrap(), encoded);
        assert!(new_file(&folder.path().join("colors.txt"), Some("json"), &encoded).is_err());
        item.version = 2;
        assert!(palette_bytes(&item).is_err());
        let mut expanded = value.clone();
        expanded["version"] = serde_json::json!(2);
        expanded["variants"]["light"]["accentSoft"] = serde_json::json!("#cceeff");
        expanded["variants"]["dark"]["text"] = serde_json::json!("#ffffff");
        let mut more: Palette = serde_json::from_value(expanded.clone()).unwrap();
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&palette_bytes(&more).unwrap()).unwrap(), expanded);
        more.version = 1;
        assert!(palette_bytes(&more).is_err());
        more.version = 2;
        more.variants.light.border = Some("url(abc)".into());
        assert!(palette_bytes(&more).is_err());
        expanded["variants"]["light"]["text"] = serde_json::Value::Null;
        assert!(serde_json::from_value::<Palette>(expanded).is_err());
        item.version = 1;
        item.variants.dark.accent = "skyblue".to_owned();
        assert!(palette_bytes(&item).is_err());
        value["variants"]["light"]["extra"] = serde_json::json!("ignored?");
        assert!(serde_json::from_value::<Palette>(value).is_err());
    }

    #[test]
    fn movie_uses_only_known_video_extensions() {
        assert_eq!(
            movie(b"\x1a\x45\xdf\xa3\x01\x02\x03webm\x00\x01\x01\x01\x01")
                .unwrap()
                .0,
            "webm"
        );
        assert_eq!(movie(b"\0\0\0 ftypisom0000").unwrap().0, "mp4");
        for bad in [
            &b""[..],
            b"\x1a\x45\xdf\xa3\x01\x02\x03\x04matroska",
            b"xxxxftypzzzz0000",
            b"not a recording",
        ] {
            assert!(movie(bad).is_err());
        }
    }
    #[test]
    fn png_copies_have_bounded_dimensions() {
        let make = |width| {
            let mut cursor = std::io::Cursor::new(Vec::new());
            image::DynamicImage::new_rgba8(width, 2)
                .write_to(&mut cursor, image::ImageFormat::Png)
                .unwrap();
            cursor.into_inner()
        };
        assert!(png(&make(8192)).is_ok());
        assert_eq!(png(&make(8193)).unwrap_err(), "COPY_LIMIT");
        assert!(png(b"ordinary text").is_err());
        let good = make(12);
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("図.png");
        new_file(&path, Some("png"), &good).unwrap();
        assert_eq!(std::fs::read(path).unwrap(), good);
    }
    #[test]
    fn keeps_existing_files_and_exact_bytes() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("会話.MD");
        let text = "# 途中の会話\n\n文字と式\r\n  改行\n";
        new_file(&path, Some("md"), &conversation(text.into()).unwrap()).unwrap();
        assert!(new_file(&path, Some("md"), b"another").is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        assert_eq!(folder.path().read_dir().unwrap().count(), 1);
    }
    #[test]
    fn accepts_only_a_new_markdown_copy() {
        let folder = tempfile::tempdir().unwrap();
        for name in [
            "other",
            "other.txt",
            "other.md.txt",
            "other:note.md",
            "other\n.md",
        ] {
            assert_eq!(
                new_file(&folder.path().join(name), Some("md"), b"text").unwrap_err(),
                NAME
            );
        }
        assert_eq!(
            new_file(Path::new("x.md"), Some("md"), b"text").unwrap_err(),
            NAME
        );
        assert_eq!(folder.path().read_dir().unwrap().count(), 0);
        assert_eq!(
            conversation("x".repeat(LIMIT + 1)).unwrap_err(),
            "COPY_LIMIT"
        );
        assert!(conversation("\0".into()).is_err());
        assert!(conversation(" ".into()).is_err());
    }

    #[tokio::test]
    async fn a_file_copy_keeps_the_name_and_bytes_and_never_replaces() {
        let folder = tempfile::tempdir().unwrap();
        let work = folder.path().join("仕事");
        let out = folder.path().join("写し");
        std::fs::create_dir(&work).unwrap();
        std::fs::create_dir(&out).unwrap();
        std::fs::write(folder.path().join("外.txt"), "outside").unwrap();
        let ws = work.to_str().unwrap();
        // 文字にできない中身も、そのまま写す。
        for (file, body) in [
            ("表.csv", &b"\x82\xa0\r\n\0"[..]),
            (".env", b"KEY="),
            ("Makefile", b""),
        ] {
            std::fs::write(work.join(file), body).unwrap();
            let (name, bytes) = file_copy("main", Some(ws), file, None).await.unwrap();
            assert_eq!((name.as_str(), bytes.as_slice()), (file, body));
            let extension = Path::new(&name).extension().and_then(|s| s.to_str());
            new_file(&out.join(&name), extension, &bytes).unwrap();
            assert_eq!(
                new_file(&out.join(&name), extension, b"another").unwrap_err(),
                "COPY_EXISTS"
            );
            assert_eq!(std::fs::read(out.join(&name)).unwrap(), body);
        }
        let full = work.join("表.csv");
        let full = full.to_str().unwrap();
        assert_eq!(
            file_copy("preview", None, full, None).await.unwrap().0,
            "表.csv"
        );
        for (owner, place, file) in [
            ("main", Some(ws), "../外.txt"),
            ("main", Some(ws), ".git/config"),
            ("main", Some(ws), "無い.txt"),
            ("main", None, full),
            ("preview", Some(ws), "表.csv"),
            ("editor", None, full),
        ] {
            assert!(file_copy(owner, place, file, None).await.is_err(), "{file}");
        }
    }

    #[tokio::test]
    async fn an_unsaved_edit_can_be_kept_even_after_the_file_is_gone() {
        let edit = |owner: &'static str, text: &str| {
            let text = text.to_owned();
            async move { file_copy(owner, Some("C:/gone"), "C:/gone/夏の案.md", Some(text)).await }
        };
        let (name, bytes) = edit("main", "\u{feff}案\r\n").await.unwrap();
        assert_eq!(name, "夏の案.md");
        assert_eq!(bytes, "\u{feff}案\r\n".as_bytes());
        assert!(edit("main", "").await.unwrap().1.is_empty());
        assert!(edit("main", "a\0").await.is_err());
        assert!(edit("preview", "a").await.is_err());
    }
}
