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

/// 名前ではこの PC の中に見える提供元。
const HERE_PROVIDERS: [&str; 3] = ["ollama", "lmstudio", "llama.cpp"];

/// 設定から読んだ、提供元の使い方。off＝使わない設定。remote＝接続先がこの PC 自身ではない。
#[derive(Debug, Default, PartialEq)]
struct Reach {
    off: Vec<&'static str>,
    remote: Vec<&'static str>,
    /// remote の提供元ごとの、設定に書かれた接続先のホスト名（読めなければ None）。確認の文に出す。
    hosts: Vec<(&'static str, Option<String>)>,
}

/// 外とみなす提供元と、そのうち接続先が別の PC と分かっている物。
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Away {
    /// 名前はこの PC の中でも、外とみなす提供元（接続先が別の PC・使わない設定・読めない設定）。
    pub providers: Vec<&'static str>,
    /// そのうち、設定の接続先が別の PC の物と、そのホスト名。使わない設定・読めない設定の物は入れない。
    pub remote: Vec<(&'static str, Option<String>)>,
}

/// 接続先がこのパソコン自身を指すか（127.0.0.1・localhost・::1）。差し込み（{env:…}）など読めない物は外とみなす。
fn loopback(url: &str) -> bool {
    reqwest::Url::parse(url).ok()
        .and_then(|u| u.host_str().map(str::to_ascii_lowercase))
        .is_some_and(|host| matches!(host.as_str(), "127.0.0.1" | "localhost" | "[::1]"))
}

/// OpenCode が重ねる順の設定の中身から、提供元の使い方を読む。読めない設定が1つでもあれば None（全部を外とみなす）。
/// 接続先は後の設定が勝つ。使わない設定は、どれか1つにあれば使わないとみなす。
fn reach_in(texts: impl IntoIterator<Item = Option<String>>) -> Option<Reach> {
    let mut reach = Reach::default();
    let mut url: std::collections::HashMap<&'static str, (bool, Option<String>)> = std::collections::HashMap::new();
    for text in texts {
        let v = serde_json::from_str::<serde_json::Value>(&strip_jsonc(&text?)).ok().filter(|v| v.is_object())?;
        let listed = |key: &str| -> Option<Option<Vec<String>>> {
            match v.get(key) {
                None => Some(None),
                Some(list) => list.as_array()?.iter().map(|p| p.as_str().map(str::to_owned)).collect::<Option<Vec<_>>>().map(Some),
            }
        };
        let (disabled, enabled) = (listed("disabled_providers")?, listed("enabled_providers")?);
        for provider in HERE_PROVIDERS {
            let named = |list: &Option<Vec<String>>| list.as_ref().map(|l| l.iter().any(|p| p == provider));
            if named(&disabled) == Some(true) || named(&enabled) == Some(false) {
                reach.off.push(provider);
            }
            if let Some(base) = v["provider"][provider]["options"].get("baseURL") {
                let host = base.as_str().and_then(|b| reqwest::Url::parse(b).ok())
                    .and_then(|u| u.host_str().map(|h| h.trim_start_matches('[').trim_end_matches(']').to_owned()));
                url.insert(provider, (base.as_str().is_some_and(loopback), host));
            }
        }
    }
    reach.off.sort();
    reach.off.dedup();
    reach.remote = HERE_PROVIDERS.into_iter().filter(|p| url.get(p).is_some_and(|(here, _)| !here)).collect();
    reach.hosts = reach.remote.iter().map(|p| (*p, url.get(p).and_then(|(_, host)| host.clone()))).collect();
    Some(reach)
}

/// 利用者の設定（全体・作業フォルダ・OPENCODE_CONFIG）と、最後に重なる中身（UNICREW が渡す設定か、利用者の OPENCODE_CONFIG_CONTENT）を読む。
fn reach(workspace: Option<&Path>, written: Option<&str>) -> Option<Reach> {
    if std::env::var_os("OPENCODE_CONFIG_DIR").is_some_and(|dir| !dir.is_empty()) {
        return None;
    }
    let env = std::env::var("OPENCODE_CONFIG_CONTENT").ok().filter(|env| !env.trim().is_empty());
    let last = written.map(str::to_owned).or(env);
    let files = config_candidates(workspace).into_iter().filter(|p| p.exists()).map(|p| std::fs::read_to_string(p).ok());
    reach_in(files.chain(last.map(Some)))
}

/// 名前はこの PC の中でも、設定で接続先が外か、使わない設定か、設定を読めない提供元。送る前に外へ出る確認を出す。
pub fn away_providers(workspace: Option<&Path>, written: Option<&str>) -> Away {
    away_from(reach(workspace, written))
}

fn away_from(reach: Option<Reach>) -> Away {
    match reach {
        Some(Reach { off, remote, hosts }) => {
            let mut providers: Vec<&'static str> = off.iter().copied().chain(remote).collect();
            providers.sort();
            providers.dedup();
            // 使わない設定の物は、別の PC へ送るとは言えない（確かめられない側にする）
            let remote = hosts.into_iter().filter(|(p, _)| !off.contains(p)).collect();
            Away { providers, remote }
        }
        None => Away { providers: HERE_PROVIDERS.to_vec(), remote: Vec::new() },
    }
}

/// on_this_pc に、設定で外になった提供元を重ねる。
pub fn here_with(model: &str, away: &[&str]) -> bool {
    on_this_pc(model) && model.split_once('/').is_some_and(|(provider, _)| !away.contains(&provider))
}

/// 会話に使えるモデルか。Ollama が示す capabilities（/api/tags・/api/show）に completion があるかで見る。
/// 示されていない古い Ollama では、埋め込み専用の系統（BERT）だけを外す。それ以外は分からない（None）。
fn talks(model: &serde_json::Value) -> Option<bool> {
    if let Some(caps) = model["capabilities"].as_array() {
        return Some(caps.iter().any(|c| c.as_str() == Some("completion")));
    }
    let details = &model["details"];
    let families = details["families"].as_array().into_iter().flatten().chain(std::iter::once(&details["family"]));
    let bert = families.filter_map(|f| f.as_str()).any(|f| f.to_lowercase().contains("bert"));
    bert.then_some(false)
}

/// /api/tags の順を保ち、外のサーバーで動くモデルと、会話に使えないと分かっているモデルを除く。
/// 2つ目は、会話に使えるか分からない（/api/show で確かめる）モデル。読めない場合は空の一覧と区別する。
fn local_models(tags_json: &str) -> Option<Vec<(String, Option<bool>)>> {
    let v: serde_json::Value = serde_json::from_str(tags_json).ok()?;
    let models = v.get("models")?.as_array()?;
    // 項目があるのに名前が1つも読めない場合は、未導入とは断定できない。
    if !models.is_empty() && !models.iter().any(|m| m["name"].is_string()) {
        return None;
    }
    let names = models
        .iter()
        .filter_map(|m| m["name"].as_str().filter(|n| !runs_elsewhere(m, n)).map(|n| (n, talks(m))))
        .filter(|(n, chat)| *chat != Some(false) && !n.to_lowercase().contains("embed"))
        .map(|(n, chat)| (n.to_owned(), chat))
        .collect();
    Some(names)
}

/// 会話に使えないと分かっているモデルを除いた名前（分からない物は残す）。
#[cfg(test)]
fn local_model_names(tags_json: &str) -> Option<Vec<String>> {
    Some(local_models(tags_json)?.into_iter().map(|(name, _)| name).collect())
}

/// 無料の準備で入れたもの → 名前に coder → 最初のもの。
fn pick_model(names: &[String]) -> Option<String> {
    names.iter().find(|n| n.as_str() == FREE_MODE_MODEL)
        .or_else(|| names.iter().find(|n| n.to_lowercase().contains("coder")))
        .or_else(|| names.first())
        .cloned()
}

/// OPENCODE_CONFIG_CONTENT に入れる中身（Ollama を OpenAI 互換でつなぎ、そのモデルを既定にする）
pub fn config_content(model: &str) -> String {
    merged_config_content(None, model, &[model.to_owned()])
}

/// 利用者が OPENCODE_CONFIG_CONTENT にモデル以外の設定を入れていれば、それを残したまま Ollama を足す（監査 第3回 HIGH）
fn merged_config_content(base: Option<&str>, model: &str, names: &[String]) -> String {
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
    // OpenCode は一覧にある名前でだけ切り替えられる。Ollama の既定タグは省略した名前でも選べるようにする。
    let mut models = serde_json::Map::new();
    for name in names {
        models.insert(name.clone(), serde_json::json!({ "name": name }));
        if let Some(alias) = name.strip_suffix(":latest") {
            models.insert(alias.to_owned(), serde_json::json!({ "name": alias }));
        }
    }
    provider.as_object_mut().expect("object").insert(
        "ollama".into(),
        serde_json::json!({
            "npm": "@ai-sdk/openai-compatible",
            "name": "Ollama",
            "options": { "baseURL": format!("{OLLAMA_BASE}/v1") },
            "models": models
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

/// UNICREW が書いた PC の中の設定（choose の Local）のまま動くか。ほかの設定が、答える AI や送り先を変えないか。
/// この PC の中だけで話した前の話を渡してよいかは、これで決める。モデルの名前だけでは送り先（接続先の URL）を確かめられない（第21回 監査 HIGH）。
/// 設定ファイルと OPENCODE_CONFIG_CONTENT に、エージェント・モードごとのモデルか、ollama の提供元の設定があれば false。
/// エージェント・モードのファイル（.md）にモデルの行があれば false。読めない設定・別の設定フォルダ（OPENCODE_CONFIG_DIR）も、確かめられないので false。
pub fn setup_untouched(workspace: Option<&Path>) -> bool {
    if std::env::var_os("OPENCODE_CONFIG_DIR").is_some_and(|dir| !dir.is_empty()) {
        return false;
    }
    // 作業フォルダの指定が無い時も、OpenCode はアプリの今のフォルダで動き、そこの設定を読む（第22回 監査 MEDIUM）
    let Some(places) = places(workspace) else { return false };
    let mut files: Vec<PathBuf> = places.iter().flat_map(|p| config_candidates(Some(p))).collect();
    let mut dirs: Vec<PathBuf> = places.iter().flat_map(|p| agent_dirs(Some(p))).collect();
    files.sort();
    files.dedup();
    dirs.sort();
    dirs.dedup();
    let env = std::env::var("OPENCODE_CONFIG_CONTENT").ok().filter(|env| !env.trim().is_empty());
    let texts = files.into_iter().filter(|p| p.exists()).map(|p| std::fs::read_to_string(p).ok());
    untouched(texts.chain(env.map(Some)), &dirs)
}

/// OpenCode が動く作業フォルダ。相対の指定は、アプリの今のフォルダにつなぐだけ（ACP の cwd の作り方と同じ。.. は畳まず、場所の解決は OS に任せる＝第24回 監査 MEDIUM）。
/// 指定が無い時は、アプリの今のフォルダ（起動は current_dir を変えないので、OpenCode はそこで動く）。今のフォルダが分からなければ None
pub fn effective(workspace: Option<&Path>) -> Option<PathBuf> {
    match workspace {
        Some(dir) if dir.is_absolute() => Some(dir.to_path_buf()),
        Some(dir) => Some(std::env::current_dir().ok()?.join(dir)),
        None => std::env::current_dir().ok(),
    }
}

/// 設定を確かめる場所の全部：書いたとおり・. と .. を文字の上で畳んだ形（Windows が今のフォルダにする形）・近道の先まで辿った本当の場所（Mac・Linux が使う形）。
/// どれで OpenCode が設定を探しても見落とさないよう、全部を見る（多く見る＝止める側）。本当の場所が分からなければ、確かめられないので None
fn places(workspace: Option<&Path>) -> Option<Vec<PathBuf>> {
    let here = effective(workspace)?;
    let real = std::fs::canonicalize(&here).ok()?;
    let mut folded = PathBuf::new();
    for part in here.components() {
        match part {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                folded.pop();
            }
            other => folded.push(other),
        }
    }
    Some(vec![here, folded, real])
}

fn untouched(texts: impl Iterator<Item = Option<String>>, dirs: &[PathBuf]) -> bool {
    for text in texts {
        let Some(v) = text.and_then(|t| serde_json::from_str::<serde_json::Value>(&strip_jsonc(&t)).ok()) else { return false };
        if names_model(&v["agent"]) || names_model(&v["mode"]) || !v["provider"]["ollama"].is_null() {
            return false;
        }
    }
    dirs.iter().all(|dir| md_without_model(dir, 8))
}

/// フォルダの下（下のフォルダも）の .md の設定に、モデルの項目が無いか。読めない物・深すぎる物があれば、確かめられないので false
fn md_without_model(dir: &Path, depth: u8) -> bool {
    match std::fs::read_dir(dir) {
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        Ok(entries) => entries.into_iter().all(|entry| {
            let Ok(entry) = entry else { return false };
            let path = entry.path();
            if path.is_dir() {
                return depth > 0 && md_without_model(&path, depth - 1);
            }
            path.extension().is_none_or(|ext| ext != "md")
                || std::fs::read_to_string(&path).ok().and_then(|t| head_names_model(&t)) == Some(false)
        }),
    }
}

/// .md の設定（先頭の --- と --- の間）に、モデルの項目があるか。本文（説明・コードの例）は設定ではない（第22回 監査 LOW）。
/// | や > で始めた説明の中身（その行より深い行）だけを飛ばし、ほかの行は深さに関わらず項目の名前を見る（中の項目の model でも止める＝止める側。第23回 LOW・第24回 MEDIUM）。
/// 設定が無ければ false。設定が閉じていない・{ } や ? の書き方・逃がし文字のある名前で確かめられなければ None
fn head_names_model(text: &str) -> Option<bool> {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return Some(false);
    }
    let mut named = false;
    let mut block: Option<usize> = None;
    for line in lines {
        if line.trim_end() == "---" {
            return Some(named);
        }
        let body = line.trim_start_matches(' ');
        let depth = line.len() - body.len();
        if let Some(header) = block {
            if body.trim().is_empty() || depth > header {
                continue;
            }
            block = None;
        }
        if body.trim().is_empty() || body.trim_start().starts_with('#') {
            continue;
        }
        named |= key_is_model(body)?;
        if opens_block(body) {
            block = Some(depth);
        }
    }
    None
}

/// 設定の1行の項目の名前が model か。前に付いた - ・型タグ（!）・アンカー（&）は外して見る。{ [ ? * で始まる書き方と、逃がし文字のある名前は確かめられないので None
fn key_is_model(body: &str) -> Option<bool> {
    let mut rest = body.trim();
    loop {
        if rest == "-" {
            return Some(false);
        }
        if let Some(after) = rest.strip_prefix("- ") {
            rest = after.trim_start();
        } else if rest.starts_with(['!', '&']) {
            match rest.split_once(char::is_whitespace) {
                Some((_, after)) => rest = after.trim_start(),
                None => return Some(false),
            }
        } else {
            break;
        }
    }
    if rest.starts_with(['{', '[', '?', '*']) || (rest.starts_with('"') && rest.split(':').next().is_some_and(|key| key.contains('\\'))) {
        return None;
    }
    let key = rest.trim_start_matches(['"', '\'']);
    Some(key.strip_prefix("model").is_some_and(|after| after.trim_start_matches(['"', '\'']).trim_start().starts_with(':')))
}

/// この行で | や > の説明（次の行から、この行より深い行が中身）が始まるか
fn opens_block(body: &str) -> bool {
    let text = body.split(" #").next().unwrap_or(body).trim_end();
    let text = text.trim_end_matches(|c: char| c.is_ascii_digit() || c == '+' || c == '-');
    let Some(before) = text.strip_suffix(['|', '>']) else { return false };
    let before = before.trim_end();
    before.is_empty() || before.ends_with(':') || before == "-" || before.ends_with(" -")
        || before.rsplit(char::is_whitespace).next().is_some_and(|last| last.starts_with(['!', '&']))
}

/// 中のどこかに "model" の項目があるか。
fn names_model(v: &serde_json::Value) -> bool {
    match v {
        serde_json::Value::Object(map) => map.iter().any(|(key, x)| key == "model" || names_model(x)),
        serde_json::Value::Array(items) => items.iter().any(names_model),
        _ => false,
    }
}

/// エージェントとモードを .md で置くフォルダ（全体と、作業フォルダから git の根まで）。
fn agent_dirs(workspace: Option<&Path>) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = dirs::home_dir().map(|h| h.join(".config").join("opencode")).into_iter().collect();
    for dir in workspace.into_iter().flat_map(Path::ancestors) {
        roots.push(dir.join(".opencode"));
        if dir.join(".git").exists() {
            break;
        }
    }
    roots.iter().flat_map(|r| ["agent", "agents", "mode", "modes"].map(|d| r.join(d))).collect()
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

/// この PC の Ollama の一覧だけを読む。起動時も選択画面でも 1.5 秒だけ待つ。
#[tauri::command]
pub(crate) async fn ollama_local_models() -> Option<Vec<String>> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(1500))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build().ok()?;
    let response = client.get(format!("{OLLAMA_BASE}/api/tags")).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let models = local_models(&response.text().await.ok()?)?;
    // 一覧に capabilities が無い Ollama では、分からない物だけ /api/show で確かめる（同時に聞く）。読めなければ残す。
    let mut asks = tokio::task::JoinSet::new();
    for (index, (name, chat)) in models.iter().enumerate() {
        if chat.is_none() {
            let (client, name) = (client.clone(), name.clone());
            asks.spawn(async move {
                let reply = client.post(format!("{OLLAMA_BASE}/api/show")).json(&serde_json::json!({ "model": name })).send().await.ok()
                    .filter(|r| r.status().is_success())?.text().await.ok()?;
                Some((index, serde_json::from_str::<serde_json::Value>(&reply).ok().as_ref().and_then(talks)?))
            });
        }
    }
    let mut silent = std::collections::HashSet::new();
    while let Some(done) = asks.join_next().await {
        if let Ok(Some((index, false))) = done {
            silent.insert(index);
        }
    }
    Some(models.into_iter().enumerate().filter(|(i, _)| !silent.contains(i)).map(|(_, (name, _))| name).collect())
}

/// 利用者の OpenCode の設定が、使えるモデルを決めているか。モデルを決めていれば UNICREW は手元の一覧を渡さない（choose と同じ判定）。
/// Ollama を使わない設定や、読めない設定のときも、OpenCode の一覧で確かめるまで分からないので true。
#[tauri::command]
pub(crate) fn opencode_model_is_set(workspace: Option<String>) -> bool {
    let workspace = workspace.as_deref().map(Path::new);
    user_model(workspace).is_some() || reach(workspace, None).is_none_or(|r| r.off.contains(&"ollama"))
}

/// 起動のたびに決める。
pub async fn choose(workspace: Option<&Path>) -> LocalChoice {
    if let Some(model) = user_model(workspace) {
        return LocalChoice::UserChosen { model };
    }
    let names = ollama_local_models().await.unwrap_or_default();
    match pick_model(&names) {
        Some(model) => {
            let env = std::env::var("OPENCODE_CONFIG_CONTENT").ok().filter(|e| !e.trim().is_empty());
            LocalChoice::Local { config: merged_config_content(env.as_deref(), &model, &names), model }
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
    fn only_the_setup_unicrew_wrote_is_trusted_with_talk_kept_on_this_pc() {
        let t = |s: &str| Some(s.to_owned());
        let none: &[PathBuf] = &[];
        assert!(untouched(std::iter::empty(), none));
        assert!(untouched([t(r#"{"theme":"dark","provider":{"openai":{}},"agent":{"plan":{"temperature":0.1}}}"#)].into_iter(), none));
        // エージェント・モードごとのモデル、ollama の提供元の設定（接続先の URL を変えられる）、読めない設定は信じない
        for bad in [r#"{"agent":{"build":{"model":"x/y"}}}"#, r#"{"mode":{"a":{"options":{"model":"x"}}}}"#,
                    r#"{"provider":{"ollama":{"options":{"baseURL":"https://inference.example/v1"}}}}"#, "{ model: "] {
            assert!(!untouched([t(bad)].into_iter(), none), "{bad}");
        }
        assert!(!untouched([None].into_iter(), none));
        let dir = std::env::temp_dir().join(format!("uc-oc-agents-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let dirs = [dir.clone(), dir.join("missing")];
        std::fs::write(dir.join("review.md"), "---\ndescription: x\n---\n本文").unwrap();
        std::fs::write(dir.join("notes.txt"), "model: x/y").unwrap();
        assert!(untouched(std::iter::empty(), &dirs));
        std::fs::write(dir.join("build.md"), "---\n  model: anthropic/x\n---").unwrap();
        assert!(!untouched(std::iter::empty(), &dirs));
        // 本文（説明・コードの例）の model: は設定ではない。設定は先頭の --- の間だけ（第22回 監査 LOW）
        std::fs::write(dir.join("build.md"), "---\ndescription: 台紙の確認\n---\n```yaml\nmodel: 例示用\n```").unwrap();
        assert!(untouched(std::iter::empty(), &dirs));
        std::fs::write(dir.join("build.md"), "説明だけ\nmodel: 例示用").unwrap();
        assert!(untouched(std::iter::empty(), &dirs));
        // 閉じていない設定は確かめられない。引用符の付いた項目も見る
        std::fs::write(dir.join("build.md"), "---\nmodels: x\nmodel: anthropic/x\n").unwrap();
        assert!(!untouched(std::iter::empty(), &dirs));
        std::fs::write(dir.join("build.md"), "---\ndescription: x\n").unwrap();
        assert!(!untouched(std::iter::empty(), &dirs), "閉じていない設定は、モデルの行が無くても確かめられない");
        std::fs::write(dir.join("build.md"), "---\n\"model\" : anthropic/x\n---").unwrap();
        assert!(!untouched(std::iter::empty(), &dirs));
        std::fs::write(dir.join("build.md"), "---\nmodels: x\n---").unwrap();
        assert!(untouched(std::iter::empty(), &dirs));
        // | や > の説明の中身にある "model": は項目ではない（第23回 監査 LOW）
        for good in ["---\ndescription: |\n  台紙の確認に使う項目の例\n  \"model\": 例示用\n---\n", "---\ndescription: >-\n  model: 例示用\n\n  続き\nmodels: x\n---",
                     "---\n- |\n  model: 例示用\n---", "---\ndescription: !!str |\n  model: 例示用\n---", "---\ndescription: 台紙の model: の例\n---"] {
            std::fs::write(dir.join("build.md"), good).unwrap();
            assert!(untouched(std::iter::empty(), &dirs), "{good}");
        }
        // 型タグ・アンカーの付いた設定・中の項目・説明のあとの項目・字下げ・注釈のあとの項目は見る。{ } ? * の書き方・逃がし文字は確かめられない（第24回 監査 MEDIUM）
        for bad in ["---\n!!map\n  description: 校正\n  model: ollama/paper\n---\n", "---\n!!str model: anthropic/x\n---", "---\n&a model: anthropic/x\n---",
                    "---\ntools:\n  model: true\n---", "---\ndescription: |\n  例\nmodel: anthropic/x\n---", "---\n  description: x\n  model: anthropic/x\n---",
                    "---\n# 注釈\n\ndescription: x\nmodel: anthropic/x\n---", "---\n{description: x, model: anthropic/x}\n---", "---\n!!map {model: anthropic/x}\n---",
                    "---\n? model\n: anthropic/x\n---", "---\n\"mod\\x65l\": anthropic/x\n---", "---\nx: &k model\n*k : anthropic/x\n---"] {
            std::fs::write(dir.join("build.md"), bad).unwrap();
            assert!(!untouched(std::iter::empty(), &dirs), "{bad}");
        }
        // 下のフォルダの .md も見る（上の .md を通る中身に戻してから。戻さないと、上の .md だけで止まり、下を見ていなくても通る）
        std::fs::write(dir.join("build.md"), "---\nmodels: x\n---").unwrap();
        assert!(untouched(std::iter::empty(), &dirs));
        std::fs::create_dir_all(dir.join("team")).unwrap();
        std::fs::write(dir.join("team").join("deep.md"), "---\nmodel: anthropic/x\n---").unwrap();
        assert!(!untouched(std::iter::empty(), &dirs));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_folder_opencode_runs_in_is_the_one_checked() {
        // 作業フォルダの指定が無い時、OpenCode はアプリの今のフォルダで動く。確かめるのもそこ（第22回 監査 MEDIUM）
        let here = std::env::current_dir().unwrap();
        assert_eq!(effective(None).as_deref(), Some(here.as_path()));
        assert_eq!(effective(Some(&here.join("w"))).as_deref(), Some(here.join("w").as_path()));
        assert!(agent_dirs(effective(None).as_deref()).contains(&here.join(".opencode").join("agents")));
        // 相対の指定は、アプリの今のフォルダにつなぐだけ（ACP の cwd と同じ）。.. は畳まない（第23回・第24回 監査 MEDIUM）
        assert_eq!(effective(Some(Path::new("paper"))).as_deref(), Some(here.join("paper").as_path()));
        assert_eq!(effective(Some(Path::new("./a/../x"))).as_deref(), Some(here.join("./a/../x").as_path()));
        let up = here.parent().map(|p| p.join("opencode.json"));
        assert!(up.is_none() || here.join(".git").exists() || config_candidates(effective(Some(Path::new("paper"))).as_deref()).contains(&up.unwrap()));
        assert!(agent_dirs(effective(Some(Path::new("paper"))).as_deref()).contains(&here.join(".opencode").join("agents")));
        // 確かめる場所：書いたとおり・.. を畳んだ形・近道の先まで辿った本当の場所の全部。本当の場所が分からない（無いフォルダ）なら確かめない
        let root = std::env::temp_dir().join(format!("uc-oc-places-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("a").join("paper")).unwrap();
        std::fs::create_dir_all(root.join("paper")).unwrap();
        let odd = root.join("a").join("..").join("paper");
        let seen = places(Some(&odd)).unwrap();
        assert!(seen.contains(&odd) && seen.contains(&root.join("paper")) && seen.contains(&std::fs::canonicalize(root.join("paper")).unwrap()), "{seen:?}");
        assert!(places(Some(&root.join("missing"))).is_none());
        // 上の場所の .opencode に、モデルを指定した .md があれば止める（.. を畳んだ先の親も見る）
        std::fs::create_dir_all(root.join(".opencode").join("agents")).unwrap();
        std::fs::write(root.join(".opencode").join("agents").join("x.md"), "---\nmodel: anthropic/x\n---").unwrap();
        let dirs: Vec<PathBuf> = seen.iter().flat_map(|p| agent_dirs(Some(p))).collect();
        assert!(!untouched(std::iter::empty(), &dirs));
        let _ = std::fs::remove_dir_all(&root);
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
            let v: serde_json::Value = serde_json::from_str(&merged_config_content(base, "qwen3:8b", &["qwen3:8b".into()])).unwrap();
            assert_eq!((&v["model"], &v["small_model"]), (&serde_json::json!("ollama/qwen3:8b"), &serde_json::json!("ollama/qwen3:8b")));
            assert_eq!(v["theme"], base.map_or(serde_json::Value::Null, |_| "dark".into()));
        }
    }

    #[test]
    fn embedding_only_models_are_not_offered_for_chat() {
        // 第7回 監査 R7-2・R7-13：名前に embed が無い埋め込み専用（all-minilm）も外す。自動の1つにも選ばない
        let tags = r#"{"models":[
            {"name":"all-minilm:latest","capabilities":["embedding"]},
            {"name":"bge-m3:latest","details":{"family":"bert","families":["bert"]}},
            {"name":"nomic-v2:latest","details":{"family":"nomic-bert"}},
            {"name":"muse-glimmer-1.5:latest","capabilities":["completion","tools"]},
            {"name":"qwen2.5-coder:7b","details":{"family":"qwen2"}}]}"#;
        assert_eq!(local_model_names(tags).unwrap(), ["muse-glimmer-1.5:latest", "qwen2.5-coder:7b"]);
        // 分からない物は /api/show で確かめる印（None）を付けて残す
        assert_eq!(local_models(tags).unwrap(), [("muse-glimmer-1.5:latest".to_owned(), Some(true)), ("qwen2.5-coder:7b".to_owned(), None)]);
        let first = r#"{"models":[{"name":"all-minilm:latest","capabilities":["embedding"]},{"name":"muse-glimmer-1.5:latest"}]}"#;
        assert_eq!(pick_model(&local_model_names(first).unwrap()).as_deref(), Some("muse-glimmer-1.5:latest"));
        // /api/show の返事の形
        assert_eq!(talks(&serde_json::json!({"capabilities":["embedding"],"details":{"family":"bert"}})), Some(false));
        assert_eq!(talks(&serde_json::json!({"capabilities":["completion","vision"]})), Some(true));
        assert_eq!(talks(&serde_json::json!({"details":{"family":"llama"}})), None);
    }

    #[test]
    fn the_address_of_another_pc_is_kept_for_the_question() {
        // 第8回 監査 R8-1：別の PC の接続先は、確認の文に出すホスト名を持つ。使わない設定・読めない設定は、別の PC とは言わない
        let base = |url: &str| Some(format!(r#"{{"provider":{{"ollama":{{"options":{{"baseURL":"{url}"}}}}}}}}"#));
        let remote = away_from(reach_in([base("http://192.168.1.50:11434/v1")]));
        assert_eq!(remote, Away { providers: vec!["ollama"], remote: vec![("ollama", Some("192.168.1.50".into()))] });
        let v6 = away_from(reach_in([base("http://[fd00::5]:11434/v1")]));
        assert_eq!(v6.remote, [("ollama", Some("fd00::5".to_owned()))]);
        let unread = away_from(reach_in([base("{env:OLLAMA_URL}")]));
        assert_eq!(unread.remote, [("ollama", None)]);
        let off = away_from(reach_in([Some(r#"{"disabled_providers":["ollama"],"provider":{"ollama":{"options":{"baseURL":"http://192.168.1.50:11434/v1"}}}}"#.to_owned())]));
        assert_eq!(off, Away { providers: vec!["ollama"], remote: vec![] });
        let broken = away_from(reach_in([Some("{ 書きかけ".to_owned())]));
        assert_eq!(broken, Away { providers: HERE_PROVIDERS.to_vec(), remote: vec![] });
    }

    #[test]
    fn an_ollama_address_counts_as_here_only_when_it_points_to_this_pc() {
        // 第7回 監査 R7-1・R7-5・R7-7
        let one = |text: &str| reach_in([Some(text.to_owned())]);
        let remote = |text: &str| one(text).map(|r| r.remote);
        let base = |url: &str| format!(r#"{{"provider":{{"ollama":{{"options":{{"baseURL":"{url}"}}}}}}}}"#);
        for url in ["http://127.0.0.1:11434/v1", "http://localhost:11434/v1", "http://[::1]:11434/v1", "http://LOCALHOST:11434"] {
            assert_eq!(remote(&base(url)), Some(vec![]), "{url}");
        }
        for url in ["http://192.168.1.50:11434/v1", "https://ollama.example.com/v1", "http://127.0.0.1.example.com/v1", "{env:OLLAMA_URL}"] {
            assert_eq!(remote(&base(url)), Some(vec!["ollama"]), "{url}");
        }
        // 接続先が書いていなければ既定（この PC）。数字など文字列でない物は外
        assert_eq!(remote(r#"{"model":"ollama/muse-glimmer-1.5"}"#), Some(vec![]));
        assert_eq!(remote(r#"{"provider":{"ollama":{"options":{"baseURL":1}}}}"#), Some(vec!["ollama"]));
        // 後の設定が勝つ（UNICREW が渡す中身が手元を指せば、手元）
        let both = reach_in([Some(base("http://192.168.1.50:11434/v1")), Some(base("http://127.0.0.1:11434/v1"))]).unwrap();
        assert!(both.remote.is_empty());
        // 使わない設定
        assert_eq!(one(r#"{"disabled_providers":["ollama"]}"#).unwrap().off, ["ollama"]);
        assert_eq!(one(r#"{"enabled_providers":["openai","lmstudio"]}"#).unwrap().off, ["llama.cpp", "ollama"]);
        assert_eq!(one(r#"{"enabled_providers":["ollama","lmstudio","llama.cpp"]}"#).unwrap().off, Vec::<&str>::new());
        // 読めない設定・読めないファイルは、全部を外とみなす（None）
        assert_eq!(one("{ 書きかけ"), None);
        assert_eq!(one(r#"{"disabled_providers":"ollama"}"#), None);
        assert_eq!(reach_in([Some("{}".to_owned()), None]), None);
        // 名前とあわせて見る
        assert!(here_with("ollama/muse-glimmer-1.5", &[]) && here_with("ollama/muse-glimmer-1.5", &["lmstudio"]));
        assert!(!here_with("ollama/muse-glimmer-1.5", &["ollama"]) && !here_with("openai/gpt-5.5", &[]));
    }

    #[test]
    fn local_models_include_glimmer_with_and_without_the_default_tag() {
        let tags = r#"{"models":[
            {"name":"muse-glimmer-1.5:latest"}, {"name":"qwen2.5-coder:7b"},
            {"name":"nomic-embed-text"}, {"name":"x:cloud"}
        ]}"#;
        let names = local_model_names(tags).unwrap();
        assert_eq!(names, ["muse-glimmer-1.5:latest", "qwen2.5-coder:7b"]);
        let model = pick_model(&names).unwrap();
        assert_eq!(model, FREE_MODE_MODEL);
        let base = r#"{"theme":"dark","provider":{"other":{"name":"Other"}}}"#;
        let config = merged_config_content(Some(base), &model, &names);
        let v: serde_json::Value = serde_json::from_str(&config).unwrap();
        assert_eq!(v["model"], "ollama/qwen2.5-coder:7b");
        assert_eq!(v["small_model"], v["model"]);
        assert_eq!(v["theme"], "dark");
        assert_eq!(v["provider"]["other"]["name"], "Other");
        assert_eq!(v["provider"]["ollama"]["models"], serde_json::json!({
            "qwen2.5-coder:7b": { "name": "qwen2.5-coder:7b" },
            "muse-glimmer-1.5:latest": { "name": "muse-glimmer-1.5:latest" },
            "muse-glimmer-1.5": { "name": "muse-glimmer-1.5" }
        }));
    }

    #[test]
    fn an_empty_local_list_is_distinct_from_an_unreadable_reply() {
        assert_eq!(local_model_names(r#"{"models":[]}"#), Some(Vec::new()));
        assert_eq!(local_model_names(r#"{"models":[{"name":"x:cloud"}]}"#), Some(Vec::new()));
        for bad in ["not json", "{}", r#"{"models":null}"#, r#"{"models":[{}]}"#] {
            assert_eq!(local_model_names(bad), None);
        }
    }

    fn pick_from_tags(tags: &str) -> Option<String> {
        pick_model(&local_model_names(tags)?)
    }

    #[test]
    fn picks_free_mode_model_then_coder_then_first() {
        let tags = |names: &[&str]| {
            serde_json::json!({ "models": names.iter().map(|n| serde_json::json!({ "name": n })).collect::<Vec<_>>() }).to_string()
        };
        assert_eq!(pick_from_tags(&tags(&["qwen3:8b", "qwen2.5-coder:7b"])), Some("qwen2.5-coder:7b".into()));
        assert_eq!(pick_from_tags(&tags(&["nomic-embed-text", "qwen3:8b", "deepseek-coder:6.7b"])), Some("deepseek-coder:6.7b".into()));
        assert_eq!(pick_from_tags(&tags(&["nomic-embed-text", "qwen3:8b"])), Some("qwen3:8b".into()));
        assert_eq!(pick_from_tags(&tags(&["nomic-embed-text"])), None);
        assert_eq!(pick_from_tags(&tags(&[])), None);
        assert_eq!(pick_from_tags("not json"), None);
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
            assert_eq!(pick_from_tags(&serde_json::json!({ "models": [model] }).to_string()), None, "{model}");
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
        assert_eq!(pick_from_tags(&tags.to_string()), Some("qwen3:8b".into()));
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
        let base = r#"{"theme":"dark","provider":{"x":{"a":1}}}"#;
        let v: serde_json::Value = serde_json::from_str(&merged_config_content(Some(base), "qwen2.5:7b", &["qwen2.5:7b".into()])).unwrap();
        assert_eq!(v["theme"], "dark", "利用者の設定は残す");
        assert_eq!(v["provider"]["x"]["a"], 1);
        assert_eq!(v["model"], "ollama/qwen2.5:7b");
        assert_eq!(v["provider"]["ollama"]["options"]["baseURL"], "http://127.0.0.1:11434/v1");
        // 読めない中身・配列は捨てて作り直す
        let v: serde_json::Value = serde_json::from_str(&merged_config_content(Some("[1]"), "m", &["m".into()])).unwrap();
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
