//! OpenCode を「このPCの無料のAI（Ollama）」につなぐ（2026-12-06 社長「直して」）。
//!
//! 監査（2026-12-05）と実測（OpenCode 1.14.48）で分かったこと：
//! - 無料の準備は Ollama と OpenCode を入れるだけで、OpenCode を Ollama に向けていなかった
//! - OpenCode は Ollama を自分では見つけない。使えるのは OpenCode のネットの無料のAI（`opencode/…-free`）で、
//!   会話はPCの外へ出ていた（画面の「パソコン上で動く無料のAI」と食い違う）
//! - `OPENCODE_CONFIG_CONTENT` に設定を入れて起動すると、その起動だけ Ollama のモデルで動く（ファイルは書かない）
//!
//! 決め方：
//! 1. 利用者が OpenCode の設定でモデルを選んでいれば（全体・作業フォルダ・`OPENCODE_CONFIG`）、それに従う
//! 2. 選んでいなければ、このPCの Ollama にあるモデルへつなぐ（無料の準備で入れた qwen2.5-coder:7b を優先）
//! 3. Ollama が動いていない・モデルが無いときは、ネットのAIで動くことを会話の頭で知らせる

use std::path::{Path, PathBuf};
use std::time::Duration;

/// 無料の準備（FreeModeWizard の DEFAULT_MODEL）で入れるモデル
pub const FREE_MODE_MODEL: &str = "qwen2.5-coder:7b";
const OLLAMA_BASE: &str = "http://127.0.0.1:11434";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocalChoice {
    /// 利用者が OpenCode の設定で選んだモデルのまま動かす
    UserChosen,
    /// このPCの Ollama のモデルで動かす（OPENCODE_CONFIG_CONTENT に入れる中身とモデル名）
    Local { config: String, model: String },
    /// Ollama が見つからない（ネットのAIで動く）
    NoOllama,
}

/// JSONC（`//` と `/* */` の注釈・末尾のカンマ）を JSON として読める形にする。文字列の中は触らない・日本語の文字を壊さない
pub fn strip_jsonc(src: &str) -> String {
    let b = src.as_bytes();
    let mut keep = vec![true; b.len()];
    let mut i = 0;
    let mut in_str = false;
    while i < b.len() {
        let c = b[i];
        if in_str {
            if c == b'\\' {
                i += 2;
                continue;
            }
            if c == b'"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if c == b'"' {
            in_str = true;
            i += 1;
        } else if c == b'/' && i + 1 < b.len() && b[i + 1] == b'/' {
            while i < b.len() && b[i] != b'\n' {
                keep[i] = false;
                i += 1;
            }
        } else if c == b'/' && i + 1 < b.len() && b[i + 1] == b'*' {
            let start = i;
            i += 2;
            while i + 1 < b.len() && !(b[i] == b'*' && b[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(b.len());
            for k in keep.iter_mut().take(i).skip(start) {
                *k = false;
            }
        } else {
            i += 1;
        }
    }
    let bytes: Vec<u8> = b.iter().zip(keep).filter(|(_, k)| *k).map(|(c, _)| *c).collect();
    let s = String::from_utf8_lossy(&bytes).into_owned();
    drop_trailing_commas(&s)
}

/// `,}` `,]` の末尾のカンマを外す（文字列の外だけ）
fn drop_trailing_commas(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    let mut in_str = false;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if in_str {
            out.push(c);
            if c == '\\' && i + 1 < chars.len() {
                out.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if c == '"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if c == '"' {
            in_str = true;
        }
        if c == ',' {
            let mut j = i + 1;
            while j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            if j < chars.len() && (chars[j] == '}' || chars[j] == ']') {
                i += 1;
                continue;
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

/// 設定ファイルの中身に、いちばん外側の "model" があるか（読めないファイルは「選んでいない」とみなさない＝選んだ扱い）
pub fn config_has_model(text: &str) -> bool {
    match serde_json::from_str::<serde_json::Value>(&strip_jsonc(text)) {
        Ok(v) => v.get("model").and_then(|m| m.as_str()).map(|m| !m.trim().is_empty()).unwrap_or(false),
        // 読めない設定を勝手に上書きしない（利用者が手で書いている途中かもしれない）
        Err(_) => true,
    }
}

/// Ollama の /api/tags の答えから、つなぐモデルを選ぶ（無料の準備で入れたもの → 名前に coder → 最初のもの。文字を埋め込みにするだけのモデルは除く）
pub fn pick_model(tags_json: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(tags_json).ok()?;
    let names: Vec<String> = v
        .get("models")?
        .as_array()?
        .iter()
        .filter_map(|m| m.get("name").and_then(|n| n.as_str()).map(str::to_string))
        .filter(|n| !n.to_lowercase().contains("embed"))
        .collect();
    if let Some(n) = names.iter().find(|n| n.as_str() == FREE_MODE_MODEL) {
        return Some(n.clone());
    }
    if let Some(n) = names.iter().find(|n| n.to_lowercase().contains("coder")) {
        return Some(n.clone());
    }
    names.into_iter().next()
}

/// OPENCODE_CONFIG_CONTENT に入れる中身（Ollama を OpenAI 互換でつなぎ、そのモデルを既定にする）
pub fn config_content(model: &str) -> String {
    merged_config_content(None, model)
}

/// 利用者が OPENCODE_CONFIG_CONTENT にモデル以外の設定を入れていれば、それを残したまま Ollama を足す（監査 第3回 HIGH）
pub fn merged_config_content(base: Option<&str>, model: &str) -> String {
    let mut v = base
        .and_then(|b| serde_json::from_str::<serde_json::Value>(&strip_jsonc(b)).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| serde_json::json!({}));
    let obj = v.as_object_mut().expect("object");
    obj.insert("model".into(), serde_json::json!(format!("ollama/{model}")));
    let provider = obj.entry("provider").or_insert_with(|| serde_json::json!({}));
    if !provider.is_object() {
        *provider = serde_json::json!({});
    }
    provider.as_object_mut().expect("object").insert(
        "ollama".into(),
        serde_json::json!({
            "npm": "@ai-sdk/openai-compatible",
            "name": "Ollama",
            "options": { "baseURL": format!("{OLLAMA_BASE}/v1") },
            "models": { model: { "name": model } }
        }),
    );
    v.to_string()
}

/// OpenCode が読む設定ファイルの候補（全体・OPENCODE_CONFIG・作業フォルダとその親）
fn config_candidates(workspace: Option<&Path>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(home) = dirs::home_dir() {
        let d = home.join(".config").join("opencode");
        out.push(d.join("opencode.json"));
        out.push(d.join("opencode.jsonc"));
        out.push(d.join("config.json"));
    }
    if let Ok(p) = std::env::var("OPENCODE_CONFIG") {
        if !p.trim().is_empty() {
            out.push(PathBuf::from(p));
        }
    }
    let mut cur = workspace.map(Path::to_path_buf);
    while let Some(dir) = cur {
        out.push(dir.join("opencode.json"));
        out.push(dir.join("opencode.jsonc"));
        out.push(dir.join(".opencode").join("opencode.json"));
        out.push(dir.join(".opencode").join("opencode.jsonc"));
        cur = dir.parent().map(Path::to_path_buf);
    }
    out
}

/// 利用者が OpenCode のモデルを自分で選んでいるか
pub fn user_chose_model(workspace: Option<&Path>) -> bool {
    // 環境変数の中身も、モデルを選んでいるかで見る（{} のような中身だけでは選んだことにしない・監査 第3回 HIGH）
    if let Ok(env) = std::env::var("OPENCODE_CONFIG_CONTENT") {
        if !env.trim().is_empty() && config_has_model(&env) {
            return true;
        }
    }
    config_candidates(workspace)
        .iter()
        .filter_map(|p| std::fs::read_to_string(p).ok())
        .any(|t| config_has_model(&t))
}

/// 起動のたびに決める（Ollama へは 1.5 秒だけ待つ）
pub async fn choose(workspace: Option<&Path>) -> LocalChoice {
    if user_chose_model(workspace) {
        return LocalChoice::UserChosen;
    }
    let client = match reqwest::Client::builder().timeout(Duration::from_millis(1500)).no_proxy().build() {
        Ok(c) => c,
        Err(_) => return LocalChoice::NoOllama,
    };
    let body = match client.get(format!("{OLLAMA_BASE}/api/tags")).send().await {
        Ok(r) if r.status().is_success() => r.text().await.unwrap_or_default(),
        _ => return LocalChoice::NoOllama,
    };
    match pick_model(&body) {
        Some(model) => {
            let env = std::env::var("OPENCODE_CONFIG_CONTENT").ok().filter(|e| !e.trim().is_empty());
            LocalChoice::Local { config: merged_config_content(env.as_deref(), &model), model }
        }
        None => LocalChoice::NoOllama,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_in_config_is_respected() {
        assert!(config_has_model(r#"{"model":"anthropic/claude-sonnet-5-5"}"#));
        assert!(config_has_model("{\n  // 自分で選んだ\n  \"model\": \"ollama/qwen3:8b\", /* 末尾 */\n}"));
        assert!(!config_has_model(r#"{"theme":"dark"}"#));
        // 中の agent の model は「既定のモデル」ではない
        assert!(!config_has_model(r#"{"agent":{"plan":{"model":"x/y"}}}"#));
        // 文字列の中の // は注釈ではない
        assert!(!config_has_model(r#"{"share":"https://example.com//a"}"#));
        assert!(!config_has_model(r#"{"model":""}"#));
        // 読めない設定は上書きしない
        assert!(config_has_model("{ model: "));
        // 日本語を含んでも読める
        assert!(config_has_model("{\"model\":\"ollama/日本語\", /* メモ */}"));
    }

    #[test]
    fn picks_free_mode_model_then_coder_then_first() {
        let tags = |names: &[&str]| {
            serde_json::json!({ "models": names.iter().map(|n| serde_json::json!({ "name": n })).collect::<Vec<_>>() }).to_string()
        };
        assert_eq!(pick_model(&tags(&["qwen3:8b", "qwen2.5-coder:7b"])), Some("qwen2.5-coder:7b".into()));
        assert_eq!(pick_model(&tags(&["nomic-embed-text", "qwen3:8b", "deepseek-coder:6.7b"])), Some("deepseek-coder:6.7b".into()));
        assert_eq!(pick_model(&tags(&["nomic-embed-text", "qwen3:8b"])), Some("qwen3:8b".into()));
        assert_eq!(pick_model(&tags(&["nomic-embed-text"])), None);
        assert_eq!(pick_model(&tags(&[])), None);
        assert_eq!(pick_model("not json"), None);
    }

    #[test]
    fn config_points_to_local_ollama_only() {
        let v: serde_json::Value = serde_json::from_str(&config_content("qwen2.5:7b")).unwrap();
        assert_eq!(v["model"], "ollama/qwen2.5:7b");
        assert_eq!(v["provider"]["ollama"]["options"]["baseURL"], "http://127.0.0.1:11434/v1");
        assert_eq!(v["provider"]["ollama"]["models"]["qwen2.5:7b"]["name"], "qwen2.5:7b");
    }

    #[test]
    fn env_content_without_model_is_merged_not_skipped() {
        // {} やテーマだけの中身は「選んでいない」
        assert!(!config_has_model("{}"));
        let v: serde_json::Value = serde_json::from_str(&merged_config_content(Some(r#"{"theme":"dark","provider":{"x":{"a":1}}}"#), "qwen2.5:7b")).unwrap();
        assert_eq!(v["theme"], "dark", "利用者の設定は残す");
        assert_eq!(v["provider"]["x"]["a"], 1);
        assert_eq!(v["model"], "ollama/qwen2.5:7b");
        assert_eq!(v["provider"]["ollama"]["options"]["baseURL"], "http://127.0.0.1:11434/v1");
        // 読めない中身・配列は捨てて作り直す
        let v: serde_json::Value = serde_json::from_str(&merged_config_content(Some("[1]"), "m")).unwrap();
        assert_eq!(v["model"], "ollama/m");
    }

    #[test]
    fn project_config_in_parent_is_found() {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("unicrew_oc_test_{}", std::process::id()));
        let child = base.join("a").join("b");
        std::fs::create_dir_all(&child).unwrap();
        assert!(config_candidates(Some(&child)).contains(&base.join("opencode.json")));
        std::fs::write(base.join("opencode.json"), r#"{"model":"openai/gpt-5.5"}"#).unwrap();
        assert!(user_chose_model(Some(&child)));
        std::fs::remove_dir_all(&base).ok();
    }
}
