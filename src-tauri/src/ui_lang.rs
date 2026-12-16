//! 画面の言語（日本語／英語）を Rust 側でも知るための小さな仕組み（2026-12-05 引継ぎの残り3）。
//!
//! - 画面は言語を決めたとき（起動時・切り替え時）に `set_ui_locale` を呼ぶ。届くまでは日本語
//! - Rust から画面に出る文は `tr("日本語", "English")`、差し込みがあるものは `trf!` で書く
//! - 🚨 記録ファイルに残す理由（note）や、比べるのに使う文は訳さない（言語を変えると一致しなくなる）。画面に出す文だけを訳す

use std::sync::atomic::{AtomicBool, Ordering};

static EN: AtomicBool = AtomicBool::new(false);

/// いま英語で出すか
pub fn is_en() -> bool {
    EN.load(Ordering::Relaxed)
}

/// 言語に合わせて文を選ぶ
pub fn tr(ja: &str, en: &str) -> String {
    if is_en() { en.to_string() } else { ja.to_string() }
}

/// 差し込みのある文を言語に合わせて組み立てる。例：`trf!("部屋を消せませんでした（{e}）", "Couldn't delete the room ({e})")`
#[macro_export]
macro_rules! trf {
    ($ja:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        if $crate::ui_lang::is_en() { format!($en $(, $arg)*) } else { format!($ja $(, $arg)*) }
    };
}

/// "en" 以外は日本語。言語が変わったら true
fn set_locale(locale: &str) -> bool {
    let en = locale.trim().eq_ignore_ascii_case("en");
    EN.swap(en, Ordering::Relaxed) != en
}

/// 画面から言語を受け取る
#[tauri::command]
pub fn set_ui_locale(app: tauri::AppHandle, locale: String) {
    if set_locale(&locale) {
        crate::attention::relabel_tray(&app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_language_and_formats() {
        assert!(set_locale("en"));
        assert!(!set_locale("en"), "同じ言語なら、変わっていない");
        assert_eq!(tr("部屋", "room"), "room");
        let e = "x";
        assert_eq!(trf!("消せません（{e}）", "Couldn't delete ({e})"), "Couldn't delete (x)");
        assert!(set_locale("ja"));
        assert_eq!(tr("部屋", "room"), "部屋");
        assert_eq!(trf!("消せません（{}）", "Couldn't delete ({})", 3), "消せません（3）");
        set_locale("fr");
        assert!(!is_en(), "英語以外は日本語");
    }
}
