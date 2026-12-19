//! 端末内の CLI だけを調べる。利用者の契約や残りの利用枠を推測しない。
//! Claude Code の対応下限は T3 Code 64fe9a63 の apps/server/src/provider/model-manifest.json
//! を参照。Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)

use crate::{build_silent_command, extract_semver, parse_semver, status_output};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tokio::process::Command;

pub(crate) mod online;

const UNAVAILABLE: &str = "MODEL_UNAVAILABLE";
const UNSUPPORTED: &str = "MODEL_UNSUPPORTED";
const NO_COMPACT: &str = "COMPACT_UNAVAILABLE";

#[derive(Serialize, Debug, Clone)]
pub(crate) struct Catalog {
    version: String,
    models: Vec<Model>,
    auto_compact_window: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    claude_details: Option<crate::claude_details::Support>,
}

#[derive(Serialize, Debug, Clone)]
struct Model {
    id: String,
    efforts: Vec<String>,
    default_effort: Option<String>,
    /// Codex の一覧に「Fast（priority）」が載っているモデルだけ true。
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    fast: bool,
}

impl Catalog {
    // 短文用の起動引数をこの端末で確認できた版に限る。別名と独自のモデルは対象外。
    pub(crate) fn short_model(&self, provider: &str, id: &str, effort: Option<&str>) -> bool {
        let version = parse_semver(&self.version);
        let ready = match provider {
            "claude" => version >= (2, 1, 346) && CLAUDE.iter().any(|(name, _)| *name == id),
            "codex" => version >= (0, 177, 3) && id.starts_with("gpt-"),
            _ => false,
        };
        ready && self.supports(id, effort)
    }

    fn supports(&self, id: &str, effort: Option<&str>) -> bool {
        self.models.iter().any(|row| {
            row.id == id && effort.is_none_or(|e| row.efforts.iter().any(|level| level == e))
        })
    }
}

const CLAUDE: [(&str, (u64, u64, u64)); 4] = [
    ("claude-opus-5-5", (2, 1, 280)),
    ("claude-sonnet-5-5", (2, 1, 284)),
    ("claude-haiku-5-5", (2, 1, 293)),
    ("claude-fable-5-2", (2, 1, 321)),
];
const LEVELS: [&str; 7] = [
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultra",
    "persistent",
];

// https://code.claude.com/docs/en/cli-reference の --autocompact。版と実行対象の両方で確認する。
fn supports_window(version: &str, help: &str) -> bool {
    parse_semver(version) >= (2, 1, 221)
        && help
            .lines()
            .any(|line| line.split_ascii_whitespace().next() == Some("--autocompact"))
}

fn valid_window(value: &str) -> bool {
    matches!(
        value,
        "auto" | "100000" | "150000" | "200000" | "300000" | "500000"
    )
}

fn claude_models(version: &str, help: &str) -> Vec<Model> {
    let current = parse_semver(version);
    let flags = help.split_ascii_whitespace().collect::<HashSet<_>>();
    if !flags.contains("--model") {
        return vec![];
    }
    // 別名は利用先によって別の版にもなる。固定版にだけ推論の段階を表示する。
    let mut efforts = Vec::new();
    if flags.contains("--effort") {
        let choices = help
            .split_once("--effort ")
            .map_or("", |(_, tail)| tail.split("\n  -").next().unwrap_or(""));
        let choices = choices
            .split(|c: char| !c.is_ascii_alphabetic())
            .collect::<HashSet<_>>();
        for level in &LEVELS[..5] {
            if choices.contains(level) {
                efforts.push(level.to_string());
            }
        }
    }
    CLAUDE
        .iter()
        .filter(|(_, since)| current >= *since)
        .map(|(id, _)| Model {
            id: id.to_string(),
            efforts: efforts.clone(),
            default_effort: None,
            fast: false,
        })
        .collect()
}

#[derive(Deserialize)]
struct Bundled {
    models: Vec<BundledModel>,
}
#[derive(Deserialize)]
struct BundledModel {
    slug: String,
    visibility: Option<String>,
    default_reasoning_level: Option<String>,
    #[serde(default)]
    supported_reasoning_levels: Vec<Reasoning>,
    #[serde(default)]
    service_tiers: Vec<Tier>,
}
#[derive(Deserialize)]
struct Tier {
    id: String,
}
#[derive(Deserialize)]
struct Reasoning {
    effort: String,
}

fn codex_models(version: &str, output: &[u8]) -> Result<Vec<Model>, String> {
    let source: Bundled = serde_json::from_slice(output).map_err(|_| UNAVAILABLE.to_string())?;
    let mut seen = HashSet::new();
    let mut models = vec![];
    for entry in source.models {
        let id = entry.slug;
        if entry.visibility.as_deref() != Some("list")
            || !id.starts_with("gpt-")
            || id.len() > 80
            || id.len() < 5
            || !id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-')
        {
            continue;
        }
        if id == "gpt-6.3-astra" && parse_semver(version) < (0, 177, 3) {
            continue;
        }
        if !seen.insert(id.clone()) {
            return Err(UNAVAILABLE.into());
        }
        let efforts: Vec<String> = LEVELS
            .iter()
            .filter(|&&level| {
                entry
                    .supported_reasoning_levels
                    .iter()
                    .any(|v| v.effort == level)
            })
            .map(|level| level.to_string())
            .collect();
        let default_effort = entry
            .default_reasoning_level
            .filter(|level| efforts.contains(level));
        let fast = entry.service_tiers.iter().any(|tier| tier.id == FAST);
        models.push(Model {
            id,
            efforts,
            default_effort,
            fast,
        });
    }
    Ok(models)
}

pub(crate) async fn probe(tool: &str, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut cmd = build_silent_command(tool);
    cmd.args(args)
        .env("DISABLE_AUTOUPDATER", "1")
        .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    let output = status_output(&mut cmd)
        .await?
        .map_err(|_| UNAVAILABLE.to_string())?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(UNAVAILABLE.into())
    }
}

async fn probe_wsl(distro: &str, args: &[&str]) -> Result<Vec<u8>, String> {
    crate::wsl::codex_output(distro, args).await?.ok_or_else(|| UNAVAILABLE.to_string())
}

/// WSL ごとに、最後に読めた一覧。
static SEEN: std::sync::Mutex<std::collections::BTreeMap<String, Catalog>> = std::sync::Mutex::new(std::collections::BTreeMap::new());

/// 一覧は Codex の中に入っている物（--bundled）なので、版が同じなら中身も同じ。
/// 送る直前は版だけを確かめて読み直しを省く。入れ替わっていれば読み直すので、消えたモデルでは送らない。
async fn wsl_catalog<F, R>(distro: &str, reuse: bool, ask: F) -> Result<Catalog, String>
where
    F: Fn(&'static [&'static str]) -> R,
    R: std::future::Future<Output = Result<Vec<u8>, String>>,
{
    let version = plain_version(&ask(&["--version"]).await?)?;
    let seen = SEEN.lock().unwrap().get(distro).filter(|c| reuse && c.version == version).cloned();
    if let Some(catalog) = seen {
        return Ok(catalog);
    }
    let models = codex_models(&version, &ask(&["debug", "models", "--bundled"]).await?)?;
    let catalog = Catalog { version, models, auto_compact_window: false, claude_details: None };
    SEEN.lock().unwrap().insert(distro.into(), catalog.clone());
    Ok(catalog)
}

/// 送る直前の一覧。WSL の名前は、呼ぶ前に agent_start が確かめている。
async fn before_send(provider: &str, model: &str, effort: Option<&str>, place: Option<&str>) -> Result<Catalog, String> {
    if provider == "claude" && model.starts_with("live:") {
        return online::agent_connected_models(provider.into(), None).await;
    }
    let local = match place {
        Some(distro) => wsl_catalog(distro, true, |args| probe_wsl(distro, args)).await,
        None => read(provider, Some(model), None).await,
    };
    if provider == "codex" && !model.is_empty() && !local.as_ref().is_ok_and(|c| c.supports(model, effort)) {
        return online::agent_connected_models(provider.into(), place.map(str::to_owned)).await;
    }
    local
}

fn plain_version(bytes: &[u8]) -> Result<String, String> {
    extract_semver(&String::from_utf8_lossy(bytes))
        .filter(|s| s.split('.').count() == 3 && s.split('.').all(|n| n.parse::<u64>().is_ok()))
        .ok_or_else(|| UNAVAILABLE.to_string())
}

// https://code.claude.com/docs/en/model-config#add-a-custom-model-option
// 追加済みのモデル名を本人が入力した場合だけ照合する。環境の値自体を画面に渡さない。
fn valid_extra_id(id: &str) -> bool {
    if id.len() > 100 || CLAUDE.iter().any(|(name, _)| name == &id) {
        return false;
    }
    let mut parts = id.rsplit('/');
    let model = parts.next().unwrap_or_default();
    let simple = |text: &str| {
        text.split(['-', '.', '_']).all(|segment| {
            !segment.is_empty()
                && segment
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        })
    };
    model.starts_with("claude-")
        && simple(model)
        && parts.clone().count() <= 3
        && parts.all(|part| !part.starts_with("sk-") && simple(part))
}

fn with_extra_model(
    mut models: Vec<Model>,
    version: &str,
    requested: Option<&str>,
    configured: impl FnOnce() -> Option<String>,
) -> Vec<Model> {
    if let Some(id) = requested {
        // models が空ならその CLI で --model の対応を確認できていない。
        if !models.is_empty()
            && parse_semver(version) >= (2, 1, 346)
            && valid_extra_id(id)
            && configured().as_deref() == Some(id)
        {
            // 追加先の推論の段階や価格、利用枠は推定しない。
            models.push(Model {
                id: id.into(),
                efforts: vec![],
                default_effort: None,
                fast: false,
            });
        }
    }
    models
}

/// `place` は Codex を動かす WSL の名前。無ければこの PC。
pub(crate) async fn read(provider: &str, requested: Option<&str>, place: Option<&str>) -> Result<Catalog, String> {
    if let Some(distro) = place {
        crate::wsl::check_place(provider, distro).await?;
        return wsl_catalog(distro, false, |args| probe_wsl(distro, args)).await;
    }
    let cmd = match provider {
        "claude" => "claude",
        "codex" => "codex",
        _ => return Err(UNSUPPORTED.into()),
    };
    let bytes = probe(cmd, &["--version"]).await?;
    let version = plain_version(&bytes)?;
    let (models, auto_compact_window, claude_details) = match cmd {
        "claude" => {
            let bytes = probe(cmd, &["--help"]).await?;
            let help = String::from_utf8_lossy(&bytes);
            (
                with_extra_model(claude_models(&version, &help), &version, requested, || {
                    std::env::var("ANTHROPIC_CUSTOM_MODEL_OPTION").ok()
                }),
                supports_window(&version, &help),
                crate::claude_details::support(parse_semver(&version), &help),
            )
        }
        _ => (
            codex_models(
                &version,
                &probe(cmd, &["debug", "models", "--bundled"]).await?,
            )?,
            false,
            None,
        ),
    };
    Ok(Catalog {
        version,
        models,
        auto_compact_window,
        claude_details,
    })
}

// Codex の速さ。https://github.com/openai/codex codex-rs/protocol/src/config_types.rs の
// ServiceTier（"priority"＝Fast、"default"＝標準を明示）。一覧に Fast が無いモデルには渡さない。
const FAST: &str = "priority";
const STANDARD: &str = "default";

/// 渡してよい速さの指定を返す。Fast に対応しないモデルや既定のモデルでは指定を外す。
/// validate が読んだ一覧があれば使い回す。一覧を読めないときは速さだけを外し、起動は止めない。
pub(crate) async fn service_tier(
    provider: &str,
    model: &str,
    requested: Option<&str>,
    known: Option<Catalog>,
    place: Option<&str>,
) -> Result<Option<String>, String> {
    let Some(tier) = requested else {
        return Ok(None);
    };
    if provider != "codex" || (tier != FAST && tier != STANDARD) {
        return Err(UNSUPPORTED.into());
    }
    if model.is_empty() {
        return Ok(None);
    }
    let catalog = match known {
        Some(catalog) => catalog,
        None => match before_send(provider, model, None, place).await {
            Ok(catalog) => catalog,
            Err(_) => return Ok(None),
        },
    };
    Ok(catalog.tier_for(model, tier))
}

impl Catalog {
    fn tier_for(&self, model: &str, tier: &str) -> Option<String> {
        if parse_semver(&self.version) < (0, 177, 3) {
            return None;
        }
        let row = self.models.iter().find(|row| row.id == model)?;
        (tier == STANDARD || row.fast).then(|| tier.to_owned())
    }
}

/// UI の候補取得後に CLI が入れ替わった場合も、別モデルに落として送らない。
pub(crate) async fn validate(
    provider: &str,
    model: &str,
    effort: Option<&str>,
    window: Option<&str>,
    details: Option<crate::claude_details::Details>,
    place: Option<&str>,
) -> Result<Option<Catalog>, String> {
    if window.is_some_and(|w| provider != "claude" || !valid_window(w)) {
        return Err(NO_COMPACT.into());
    }
    if matches!(provider, "antigravity" | "goose" | "codex-acp") {
        if details.is_some() || place.is_some() ||
            !crate::providers::acp_transport::thought::valid(provider, model, effort) {return Err(UNSUPPORTED.into())}
        return Ok(None);
    }
    if provider == "muse" {
        if details.is_some() || place.is_some() {return Err(UNSUPPORTED.into())}
        crate::providers::muse::catalog::Selection::parse(model, effort).map_err(|_| UNSUPPORTED)?;
        return Ok(None);
    }
    if provider == "pi" {
        if details.is_some() || place.is_some() {return Err(UNSUPPORTED.into())}
        crate::providers::pi::catalog::Selection::parse(model, effort).map_err(|_| UNSUPPORTED)?;
        return Ok(None);
    }
    let fixed = match provider {
        "claude" => !matches!(model, "" | "sonnet" | "opus" | "haiku"),
        "codex" => !model.is_empty(),
        _ => false,
    };
    if (!fixed && effort.is_some()) || (details.is_some() && (provider != "claude" || !fixed)) {
        return Err(UNSUPPORTED.into());
    }
    if !fixed && window.is_none() {
        return Ok(None);
    }
    let catalog = before_send(provider, model, effort, place).await.map_err(|err| {
        if window.is_some() {
            NO_COMPACT.into()
        } else {
            err
        }
    })?;
    if window.is_some() && !catalog.auto_compact_window {
        return Err(NO_COMPACT.into());
    }
    if details.is_some_and(|d| !d.allowed(model, catalog.claude_details.as_ref()))
        || (fixed && !catalog.supports(model, effort))
    {
        return Err(UNSUPPORTED.into());
    }
    Ok(Some(catalog))
}

pub(crate) fn set_claude_window(cmd: &mut Command, window: Option<&str>) {
    // 明示したときだけ子プロセスの設定を変える。自動短縮の無効化は上書きしない。
    if let Some(size) = window {
        cmd.env_remove("CLAUDE_CODE_AUTO_COMPACT_WINDOW")
            .arg("--autocompact")
            .arg(size);
    }
}

pub(crate) fn set_claude_model(cmd: &mut Command, model: &str, effort: Option<&str>) {
    if !model.is_empty() {
        cmd.arg("--model").arg(model);
    }
    if let Some(level) = effort {
        // 環境変数のほうが引数より優先される。明示した子プロセスに限り、選択を反映する。
        cmd.env_remove("CLAUDE_CODE_EFFORT_LEVEL")
            .arg("--effort")
            .arg(level);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_text_only_uses_known_fixed_models_and_available_efforts() {
        let mut catalog = Catalog {
            version: "0.177.3".into(),
            models: vec![Model {
                fast: false,
                id: "gpt-6.3-astra".into(),
                efforts: vec!["low".into()],
                default_effort: None,
            }],
            auto_compact_window: false,
            claude_details: None,
        };
        assert!(catalog.short_model("codex", "gpt-6.3-astra", Some("low")));
        assert!(!catalog.short_model("codex", "gpt-6.3-astra", Some("high")));
        assert!(!catalog.short_model("claude", "gpt-6.3-astra", None));
        catalog.version = "0.177.2".into();
        assert!(!catalog.short_model("codex", "gpt-6.3-astra", None));
        catalog.version = "2.1.346".into();
        catalog.models[0].id = "claude-haiku-5-5".into();
        assert!(catalog.short_model("claude", "claude-haiku-5-5", None));
        catalog.models[0].id = "claude-other".into();
        assert!(!catalog.short_model("claude", "claude-other", None));
    }

    #[tokio::test]
    async fn before_sending_to_wsl_only_the_version_is_read_until_codex_changes() {
        use std::cell::{Cell, RefCell};
        let asked = RefCell::new(Vec::new());
        let version = Cell::new("codex-cli 0.177.3");
        let ask = |args: &'static [&'static str]| {
            asked.borrow_mut().push(args[0]);
            let id = if version.get().ends_with('3') { "gpt-6.3-astra" } else { "gpt-6.4-new" };
            let list = format!(r#"{{"models":[{{"slug":"{id}","visibility":"list"}}]}}"#);
            let out = if args[0] == "--version" { version.get().as_bytes().to_vec() } else { list.into_bytes() };
            async move { Ok(out) }
        };
        let place = "試験の WSL";
        // まだ読んでいなければ、送る直前でも一覧まで読む
        assert!(wsl_catalog(place, true, ask).await.unwrap().supports("gpt-6.3-astra", None));
        assert_eq!(asked.take(), ["--version", "debug"]);
        assert!(wsl_catalog(place, true, ask).await.unwrap().supports("gpt-6.3-astra", None));
        assert_eq!(asked.take(), ["--version"]);
        // 画面の「もう一度確認」は、いつも読み直す
        wsl_catalog(place, false, ask).await.unwrap();
        assert_eq!(asked.take(), ["--version", "debug"]);
        // 入れ替わったら読み直し、消えたモデルでは送らない
        version.set("codex-cli 0.178.0");
        assert!(!wsl_catalog(place, true, ask).await.unwrap().supports("gpt-6.3-astra", None));
        assert_eq!(asked.take(), ["--version", "debug"]);
        // 別の WSL の一覧は使わない
        wsl_catalog("試験の WSL 2", true, ask).await.unwrap();
        assert_eq!(asked.take(), ["--version", "debug"]);
    }

    #[test]
    fn claude_version_and_help_must_agree() {
        let help = "--model <id>\n  --effort <level> (low, medium, high, xhigh, max)\n  --other";
        assert!(claude_models("2.1.279", help).is_empty());
        assert_eq!(claude_models("2.1.280", help).len(), 1);
        assert_eq!(claude_models("2.1.293", help).len(), 3);
        let rows = claude_models("2.1.321", help);
        assert_eq!(rows.len(), 4);
        assert!(rows.iter().all(|model| model.efforts == &LEVELS[..5]));
        assert!(claude_models("2.1.346", "--model abc")[0]
            .efforts
            .is_empty());
        assert!(claude_models("2.1.346", "--effort low").is_empty());
    }

    #[test]
    fn extra_model_uses_only_a_matching_requested_id_and_no_guessed_efforts() {
        let version = "2.1.346";
        let id = "my-gateway/claude-opus-5-5";
        let rows = || claude_models(version, "--model <id> --effort low, medium, high");
        for candidate in [
            None,
            Some("sonnet"),
            Some("claude-opus-5-5"),
            Some("--model"),
        ] {
            assert_eq!(
                with_extra_model(rows(), version, candidate, || panic!("不要な照合")).len(),
                4
            );
        }
        let requested = Some(id);
        assert!(with_extra_model(vec![], version, requested, || panic!()).is_empty());
        assert_eq!(
            with_extra_model(rows(), "2.1.345", requested, || panic!()).len(),
            4
        );
        assert_eq!(
            with_extra_model(rows(), version, requested, || None).len(),
            4
        );
        let missing =
            with_extra_model(rows(), version, requested, || Some("other/claude-a".into()));
        assert_eq!(missing.len(), 4);
        assert!(!serde_json::to_string(&missing).unwrap().contains("other"));
        let catalog = Catalog {
            version: version.into(),
            models: with_extra_model(rows(), version, requested, || Some(id.into())),
            auto_compact_window: false,
            claude_details: None,
        };
        assert!(catalog.supports(id, None));
        assert!(!catalog.supports(id, Some("low")));
        assert!(!catalog.supports("other/claude-a", None));
        for resumed in [false, true] {
            let mut command = Command::new("claude");
            if resumed {
                command.args(["--resume", "existing"]);
            }
            set_claude_model(&mut command, id, None);
            let args: Vec<_> = command
                .as_std()
                .get_args()
                .map(|a| a.to_str().unwrap())
                .collect();
            assert!(args.ends_with(&["--model", id]));
            assert!(!args.contains(&"--effort"));
        }
    }

    #[test]
    fn extra_model_ids_are_single_bounded_identifiers() {
        for good in [
            "claude-dev-1",
            "a.b/c-2/d_3/claude-opus-5-5",
            "my-gateway/claude-abc",
        ] {
            assert!(valid_extra_id(good), "{good}");
        }
        for bad in [
            "",
            "opus",
            "claude-fable-5-2",
            "gpt-x",
            "Claude-X",
            "claude-",
            "claude-.v",
            "team/claude-a b",
            "x/claude-x--effort",
            "x/claude-foo&x",
            "d/claude-x[1m]",
            "sk-a/claude-x",
            "../claude-a",
            "/claude-x",
            "a/b/c/d/claude-x",
            "a//claude-b",
            "https://ai/claude-s",
            "test@org/claude-s",
            "a/claude-x\n",
            "x/claude-⚑",
        ] {
            assert!(!valid_extra_id(bad), "{bad}");
        }
        assert!(valid_extra_id(&format!("claude-{}", "a".repeat(93))));
        assert!(!valid_extra_id(&format!("claude-{}", "a".repeat(94))));
    }

    #[test]
    fn codex_shows_only_listed_models_and_their_own_levels() {
        let data = br#"{"models":[
          {"slug":"gpt-6.3-astra","visibility":"list","supported_reasoning_levels":[{"effort":"persistent"},{"effort":"low"}]},
          {"slug":"gpt-5.5","visibility":"list","supported_reasoning_levels":[{"effort":"xhigh"},{"effort":"future"}]},
          {"slug":"gpt-test","visibility":"hide"}, {"slug":"gpt-fake","visibility":"none"},
          {"slug":"gpt-x --other","visibility":"list"}, {"slug":"other","visibility":"list"}
        ]}"#;
        let catalog = Catalog {
            version: "0.177.3".into(),
            models: codex_models("0.177.3", data).unwrap(),
            auto_compact_window: false,
            claude_details: None,
        };
        assert_eq!(catalog.models.len(), 2);
        assert!(catalog.supports("gpt-6.3-astra", Some("persistent")));
        assert!(catalog.supports("gpt-5.5", Some("xhigh")));
        assert!(!catalog.supports("gpt-5.5", Some("persistent")));
        assert!(!catalog.supports("gpt-5.5", Some("future")));
        assert!(!catalog.supports("gpt-test", None));
        assert_eq!(codex_models("0.177.2", data).unwrap().len(), 1);
        assert!(codex_models("0.177.3", b"invalid").is_err());
        assert_eq!(catalog.tier_for("gpt-6.3-astra", "default").as_deref(), Some("default"));
        assert_eq!(catalog.tier_for("gpt-6.3-astra", "priority"), None);
        let fast = br#"{"models":[{"slug":"gpt-6.3-astra","visibility":"list","service_tiers":[{"id":"priority"}]},
          {"slug":"gpt-5.5","visibility":"list","service_tiers":[{"id":"flex"}]}]}"#;
        let tiers = Catalog { version: "0.177.3".into(), models: codex_models("0.177.3", fast).unwrap(),
            auto_compact_window: false, claude_details: None };
        assert_eq!(tiers.tier_for("gpt-6.3-astra", "priority").as_deref(), Some("priority"));
        assert_eq!(tiers.tier_for("gpt-5.5", "priority"), None);
        assert_eq!(tiers.tier_for("gpt-unknown", "default"), None);
        let old = Catalog { version: "0.177.2".into(), models: codex_models("0.177.3", fast).unwrap(),
            auto_compact_window: false, claude_details: None };
        assert_eq!(old.tier_for("gpt-6.3-astra", "priority"), None);
        assert!(codex_models("0.177.3", br#"{"models":[{"slug":"gpt-x","visibility":"list"},{"slug":"gpt-x","visibility":"list"}]}"#).is_err());
    }

    #[test]
    fn claude_initial_and_resumed_commands_keep_model_and_effort() {
        for resume in [false, true] {
            let mut command = Command::new("claude");
            if resume {
                command.args(["--resume", "session"]);
            }
            set_claude_model(&mut command, "claude-opus-5-5", Some("max"));
            let args = command
                .as_std()
                .get_args()
                .map(|s| s.to_str().unwrap())
                .collect::<Vec<_>>();
            assert!(args.ends_with(&["--model", "claude-opus-5-5", "--effort", "max"]));
            assert_eq!(args.contains(&"--resume"), resume);
        }
        let mut cmd = Command::new("claude");
        set_claude_model(&mut cmd, "sonnet", None);
        assert_eq!(cmd.as_std().get_args().count(), 2);
    }

    #[tokio::test]
    async fn aliases_and_other_providers_never_get_effort() {
        for (provider, model) in [
            ("claude", "opus"),
            ("codex", ""),
            ("codex-acp", ""),
            ("gemini", ""),
        ] {
            assert!(validate(provider, model, None, None, None, None).await.is_ok());
            assert!(validate(provider, model, Some("high"), None, None, None).await.is_err());
        }
    }

    #[tokio::test]
    async fn reject_claude_options_on_aliases_and_other_providers() {
        for (provider, id) in [("claude", "opus"), ("claude", ""), ("codex", "gpt-5.5"), ("gemini", "")] {
            let details = serde_json::from_str(r#"{"context_window":"200k"}"#).unwrap();
            assert_eq!(validate(provider, id, None, None, Some(details), None).await.unwrap_err(), UNSUPPORTED);
        }
    }

    #[tokio::test]
    async fn compact_window_needs_a_supported_cli_and_a_known_size() {
        let help = "--other\n  --autocompact <auto|tokens>  Auto-compact";
        assert!(supports_window("2.1.221", help));
        assert!(!supports_window("2.1.220", help));
        assert!(!supports_window("2.1.346", "--autocompact-old"));
        assert!(!supports_window("2.1.346", "Disabled --autocompact"));
        for provider in ["codex", "goose", "codex-acp"] {
            assert_eq!(
                validate(provider, "", None, Some("100000"), None, None)
                    .await
                    .unwrap_err(),
                NO_COMPACT
            );
        }
        for bad in ["", "50000", "1e5", "100000 --other", "200000.0", "invalid"] {
            assert_eq!(
                validate("claude", "sonnet", None, Some(bad), None, None)
                    .await
                    .unwrap_err(),
                NO_COMPACT
            );
        }
        for window in ["auto", "100000", "150000", "200000", "300000", "500000"] {
            assert!(valid_window(window));
            for resume in [false, true] {
                let mut cmd = Command::new("claude");
                if resume {
                    cmd.args(["--resume", "original"]);
                }
                set_claude_model(&mut cmd, "claude-opus-5-5", Some("high"));
                set_claude_window(&mut cmd, Some(window));
                let args = cmd
                    .as_std()
                    .get_args()
                    .map(|s| s.to_str().unwrap())
                    .collect::<Vec<_>>();
                assert!(args.ends_with(&[
                    "--model",
                    "claude-opus-5-5",
                    "--effort",
                    "high",
                    "--autocompact",
                    window
                ]));
                assert_eq!(args.contains(&"--resume"), resume);
                assert_eq!(
                    cmd.as_std()
                        .get_envs()
                        .find(|(k, _)| *k == "CLAUDE_CODE_AUTO_COMPACT_WINDOW")
                        .unwrap()
                        .1,
                    None
                );
            }
        }
        let mut cmd = Command::new("claude");
        set_claude_window(&mut cmd, None);
        assert_eq!(cmd.as_std().get_args().count(), 0);
        assert_eq!(cmd.as_std().get_envs().count(), 0);
    }

    #[tokio::test]
    #[ignore = "実機で Claude Code と Codex の版・ヘルプと内蔵一覧だけを調べる"]
    async fn installed_model_catalog() {
        for provider in ["claude", "codex"] {
            let catalog = read(provider, None, None).await.unwrap();
            println!("{provider} {}", serde_json::to_string(&catalog).unwrap());
            assert!(!catalog.models.is_empty());
            assert!(catalog.models.iter().all(|model| !model.efforts.is_empty()));
        }
    }
}
