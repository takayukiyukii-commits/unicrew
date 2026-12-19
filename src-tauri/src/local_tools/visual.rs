//! 画像を返せる操作を分けて、通常の応答に画像や大きなデータを混ぜない。
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageFormat, ImageReader};
use serde_json::{json, Value};
use std::io::Cursor;

pub(super) const LIMIT: usize = 192 * 1024;
pub(super) const PREFIX: &str = "UNICREW_IMAGE\n";

pub(super) fn supported(action: &str) -> bool {
    matches!(action, "html_preview" | "device_screenshot" | "preview_snapshot")
}

pub(super) fn result(reply: &str) -> Option<Value> {
    if reply.len() > LIMIT { return None; }
    let parsed: Value = serde_json::from_str(reply.strip_prefix(PREFIX)?).ok()?;
    let text = parsed["text"].as_str()?;
    if text.len() > 16_000 || text.contains('\0') { return None; }
    let (mime, format) = match parsed["mime"].as_str()? {
        "image/jpeg" => ("image/jpeg", ImageFormat::Jpeg),
        "image/png" => ("image/png", ImageFormat::Png),
        _ => return None,
    };
    let data = parsed["data"].as_str()?;
    let bytes = STANDARD.decode(data).ok()?;
    if image::guess_format(&bytes).ok()? != format { return None; }
    let (w,h) = ImageReader::with_format(Cursor::new(&bytes),format).into_dimensions().ok()?;
    if w == 0 || h == 0 || w > 2048 || h > 2048 || w as u64 * h as u64 > 2_000_000 { return None; }
    Some(json!({"content":[{"type":"text","text":text},
        {"type":"image","mimeType":mime,"data":data}],"isError":false}))
}

#[test]
fn only_checked_image_and_short_metadata() {
    let mut data = Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(20,10).write_to(&mut data,ImageFormat::Png).unwrap();
    let encoded = STANDARD.encode(data.get_ref());
    let reply = |mime:&str, text:&str| format!("{PREFIX}{}", json!({"data":encoded,"mime":mime,"text":text}));
    let value = result(&reply("image/png","ready")).unwrap();
    assert_eq!(value["content"][1]["type"],"image");
    assert_eq!(value["content"][0]["text"],"ready");
    assert!(result(&reply("image/jpeg","ready")).is_none());
    assert!(result(&reply("image/png",&"z".repeat(16001))).is_none());
    assert!(result("invalid").is_none());
    assert!(!supported("html_render") && !supported("thread_read"));
}
