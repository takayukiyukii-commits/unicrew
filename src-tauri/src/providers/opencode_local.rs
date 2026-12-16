//! OpenCode を「このPCの無料のAI（Ollama）」につなぐ。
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
//! 3. Ollama が動いていない・この PC の中で動くモデルが無いときは、ネットのAIで動くことを会話の頭で知らせる

use std::path::{Path, PathBuf};
use std::time::Duration;

/// 無料の準備（FreeModeWizard の DEFAULT_MODEL）で入れるモデル
pub const FREE_MODE_MODEL: &str = "qwen2.5-coder:7b";
const OLLAMA_BASE: &str = "http://127.0.0.1:11434";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocalChoice {
    /// 利用者が OpenCode の設定で選んだモデルのまま動かす（読み取れなければ None）
    UserChosen { model: Option<String> },
    /// このPCの Ollama のモデルで動かす（OPENCODE_CONFIG_CONTENT に入れる中身とモデル名）
    Local { config: String, model: String },
    /// Ollama が無いか、この PC の中で動くモデルが無い（ネットのAIで動く）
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

/// 設定ファイルの中身の、いちばん外側の "model"。選んでいなければ None、選んだ物が分からなければ Some(None)。
fn config_model(text: &str) -> Option<Option<String>> {
    match serde_json::from_str::<serde_json::Value>(&strip_jsonc(text)) {
        // {env:…} などの差し込みは OpenCode が読むときに決まる
        Ok(v) => v["model"].as_str().filter(|m| !m.trim().is_empty()).map(|m| (!m.contains('{')).then(|| m.to_owned())),
        // 読めない設定を勝手に上書きしない（利用者が手で書いている途中かもしれない）
        Err(_) => Some(None),
    }
}

/// Ollama のクラウドのモデルか。/api/tags には手元のモデルと並んで出るが、会話は外のサーバーで処理される。
fn runs_elsewhere(model: &serde_json::Value, name: &str) -> bool {
    ["remote_host", "remote_model"].iter().any(|key| model[*key].as_str().is_some_and(|v| !v.is_empty())) || cloud_name(name)
}

fn cloud_name(name: &str) -> bool {
    let name = name.to_lowercase();
    name.ends_with(":cloud") || name.ends_with("-cloud")
}

/// OpenCode のモデル名（提供元/モデル）が、この PC の中で動く物か。提供元の名前は OpenCode の案内にある物。
pub fn on_this_pc(model: &str) -> bool {
    model.split_once('/').is_some_and(|(provider, name)| {
        matches!(provider, "ollama" | "lmstudio" | "llama.cpp") && !cloud_name(name)
    })
}

/// Ollama の /api/tags の答えから、つなぐモデルを選ぶ（無料の準備で入れたもの → 名前に coder → 最初のもの。
/// 文字を埋め込みにするだけのモデルと、外のサーバーで動くモデルは除く）
pub fn pick_model(tags_json: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(tags_json).ok()?;
    let names: Vec<String> = v
        .get("models")?
        .as_array()?
        .iter()
        .filter_map(|m| m.get("name").and_then(|n| n.as_str()).filter(|n| !runs_elsewhere(m, n)).map(str::to_string))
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
    // small_model は会話の題を付けるのに使われ、最初の依頼の文が渡る。片方だけ外の AI に残さない。
    for key in ["model", "small_model"] {
        obj.insert(key.into(), serde_json::json!(format!("ollama/{model}")));
    }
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

/// OpenCode が読む設定ファイルの候補（全体・OPENCODE_CONFIG・作業フォルダとその親）。
/// OpenCode が重ねる順（後の物が勝つ）に並べる。1.19.6 の実物で確かめた。
fn config_candidates(workspace: Option<&Path>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(home) = dirs::home_dir() {
        let d = home.join(".config").join("opencode");
        out.push(d.join("config.json"));
        out.push(d.join("opencode.json"));
        out.push(d.join("opencode.jsonc"));
    }
    if let Ok(p) = std::env::var("OPENCODE_CONFIG") {
        if !p.trim().is_empty() {
            out.push(PathBuf::from(p));
        }
    }
    // git で管理しているフォルダの外にある物は、OpenCode も読まない
    let mut dirs: Vec<&Path> = Vec::new();
    for dir in workspace.into_iter().flat_map(Path::ancestors) {
        dirs.push(dir);
        if dir.join(".git").exists() {
            break;
        }
    }
    for dir in dirs.iter().rev() {
        out.push(dir.join("opencode.json"));
        out.push(dir.join("opencode.jsonc"));
    }
    for dir in dirs {
        out.push(dir.join(".opencode").join("opencode.json"));
        out.push(dir.join(".opencode").join("opencode.jsonc"));
    }
    out
}

/// 利用者が OpenCode の設定で自分で選んだモデル。選んでいなければ None、選んだ物が分からなければ Some(None)
fn user_model(workspace: Option<&Path>) -> Option<Option<String>> {
    // 環境変数の中身も、モデルを選んでいるかで見る（{} のような中身だけでは選んだことにしない・監査 第3回 HIGH）
    let env = std::env::var("OPENCODE_CONFIG_CONTENT").ok().filter(|env| !env.trim().is_empty());
    config_candidates(workspace)
        .iter()
        .filter_map(|p| std::fs::read_to_string(p).ok())
        .chain(env)
        .filter_map(|t| config_model(&t))
        .next_back()
}

/// 起動のたびに決める（Ollama へは 1.5 秒だけ待つ）
pub async fn choose(workspace: Option<&Path>) -> LocalChoice {
    if let Some(model) = user_model(workspace) {
        return LocalChoice::UserChosen { model };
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

    fn config_has_model(text: &str) -> bool {
        config_model(text).is_some()
    }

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
    fn nothing_is_left_for_an_ai_outside_when_the_model_is_on_this_pc() {
        // 題を付ける小さいモデルだけ外の AI に決めてあっても、最初の依頼の文を外へ渡さない。
        let base = r#"{"small_model":"openai/gpt-5-nano","theme":"dark"}"#;
        for base in [None, Some(base)] {
            let v: serde_json::Value = serde_json::from_str(&merged_config_content(base, "qwen3:8b")).unwrap();
            assert_eq!((&v["model"], &v["small_model"]), (&serde_json::json!("ollama/qwen3:8b"), &serde_json::json!("ollama/qwen3:8b")));
            assert_eq!(v["theme"], base.map_or(serde_json::Value::Null, |_| "dark".into()));
        }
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
    fn cloud_models_alone_are_not_local() {
        for model in [
            serde_json::json!({ "name": "qwen3-coder:480b-cloud" }),
            serde_json::json!({ "name": "GLM-5:Cloud" }),
            serde_json::json!({ "name": "my-coder", "remote_host": "https://ollama.com:443" }),
            serde_json::json!({ "name": "my-coder", "remote_model": "qwen3-coder:480b" }),
            // 無料の準備と同じ名前でも、外で動く物なら選ばない
            serde_json::json!({ "name": FREE_MODE_MODEL, "remote_host": "https://ollama.com:443" }),
        ] {
            assert_eq!(pick_model(&serde_json::json!({ "models": [model] }).to_string()), None, "{model}");
        }
    }

    #[test]
    fn only_models_that_run_here_count_as_on_this_pc() {
        for here in ["ollama/qwen3:8b", "ollama/hf.co/a/b:Q4", "lmstudio/google/gemma-3n-e4b", "llama.cpp/qwen3-coder:a3b"] {
            assert!(on_this_pc(here), "{here}");
        }
        for away in ["ollama/qwen3-coder:480b-cloud", "ollama/GLM-5:Cloud", "ollama-cloud/glm-5", "opencode/big-pickle", "openrouter/ollama/x", "ollama"] {
            assert!(!on_this_pc(away), "{away}");
        }
    }

    #[test]
    fn a_model_on_this_pc_wins_over_a_cloud_coder() {
        let tags = serde_json::json!({ "models": [
            { "name": "qwen3-coder:480b-cloud", "remote_host": "https://ollama.com:443", "remote_model": "qwen3-coder:480b" },
            { "name": "qwen3:8b", "remote_host": "" },
        ] });
        assert_eq!(pick_model(&tags.to_string()), Some("qwen3:8b".into()));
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
        assert_eq!(user_model(Some(&child)), Some(Some("openai/gpt-5.5".into())));
        // 近いフォルダの物が勝ち、.opencode の中はさらに勝つ
        std::fs::write(child.join("opencode.json"), r#"{"model":"ollama/near"}"#).unwrap();
        assert_eq!(user_model(Some(&child)), Some(Some("ollama/near".into())));
        std::fs::write(child.join("opencode.jsonc"), "{\"model\":\"ollama/c\", // メモ\n}").unwrap();
        assert_eq!(user_model(Some(&child)), Some(Some("ollama/c".into())));
        std::fs::create_dir_all(base.join(".opencode")).unwrap();
        std::fs::write(base.join(".opencode/opencode.json"), r#"{"model":"{env:MODEL}"}"#).unwrap();
        assert_eq!(user_model(Some(&child)), Some(None), "差し込みは読み取れない");
        // git のフォルダの外の設定は OpenCode も読まない。選んだことにすると、知らせずに外の AI で動く
        std::fs::create_dir_all(child.join(".git")).unwrap();
        assert!(!config_candidates(Some(&child)).contains(&base.join("opencode.json")));
        std::fs::remove_dir_all(&base).ok();
    }
}
