use super::*;
use crate::ui_lang::tr;
use tauri_plugin_dialog::{DialogExt, FilePath, MessageDialogButtons, MessageDialogKind};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Change {
    List,
    Add {
        provider: String,
        name: String,
        custom: bool,
        #[serde(default)]
        google: Option<google::Google>,
        #[serde(default)]
        startup: Vec<startup::OptionId>,
    },
    Check {
        provider: String,
        id: String,
    },
    Login {
        provider: String,
        id: String,
    },
    Forget {
        provider: String,
        id: String,
    },
}
#[derive(Serialize)]
pub(crate) struct Entry {
    id: String,
    provider: String,
    name: String,
    custom: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    billing: Option<&'static str>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    startup: Vec<startup::OptionId>,
}

async fn choose(window: &WebviewWindow, provider: &str, program: bool) -> Result<PathBuf, String> {
    let what = if program {
        tr("公式の実行ファイルを選択", "Choose the official executable")
    } else {
        tr(
            "ログインと設定に使うフォルダを選択",
            "Choose a folder for this CLI's sign-in and settings",
        )
    };
    let dialog = window
        .dialog()
        .file()
        .set_parent(window)
        .set_title(format!("{provider} — {what}"));
    let (tx, rx) = tokio::sync::oneshot::channel();
    if program {
        dialog.pick_file(move |p| {
            let _ = tx.send(p);
        });
    } else {
        dialog.pick_folder(move |p| {
            let _ = tx.send(p);
        });
    }
    match rx.await.map_err(|_| FAILED)? {
        Some(FilePath::Path(path)) => {
            let resolved = canonical(&plain_path(&path))?;
            if program && !valid_program(&resolved, provider) {
                return Err("CLI_PROFILE_PROGRAM".into());
            }
            Ok(resolved)
        }
        None => Err("CLI_PROFILE_CANCEL".into()),
        _ => Err(FAILED.into()),
    }
}

pub(super) async fn confirm(
    window: &WebviewWindow,
    profile: &Profile,
    text: String,
) -> Result<(), String> {
    let program = profile
        .program
        .as_ref()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| tr("いつもの場所から起動", "Use the usual executable"));
    let message = format!(
        "{} · {}\n{}\n{}\n\n{}",
        profile.provider,
        profile.name,
        profile.folder.display(),
        format_args!("{program}{}", startup::describe(&profile.startup)),
        text
    );
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .message(message)
        .parent(window)
        .title(tr("AIの接続先を確認", "Review AI connection"))
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            tr("続ける", "Continue"),
            tr("キャンセル", "Cancel"),
        ))
        .show(move |v| {
            let _ = tx.send(v);
        });
    if rx.await.map_err(|_| FAILED)? {
        Ok(())
    } else {
        Err("CLI_PROFILE_CANCEL".into())
    }
}

fn save(file: &Path, all: &[Profile]) -> Result<(), String> {
    let json = serde_json::to_string(all).map_err(|_| FAILED)?;
    if json.len() > 256 * 1024 {
        return Err(FAILED.into());
    }
    crate::cli_command::write_atomic(file, &json).map_err(|_| FAILED.into())
}

pub(super) fn add(file: &Path, profile: Profile) -> Result<(), String> {
    profile.verify()?;
    let mut all = load(file)?;
    if all.len() >= MAX
        || all.iter().any(|p| {
            p.provider == profile.provider
                && (p.name.to_lowercase() == profile.name.to_lowercase()
                    || p.folder == profile.folder)
        })
    {
        return Err("CLI_PROFILE_DUPLICATE".into());
    }
    all.push(profile);
    save(file, &all)
}

pub(super) fn forget(file: &Path, profile: &Profile) -> Result<(), String> {
    let mut all = load(file)?;
    let index = all.iter().position(|p| p == profile).ok_or(FAILED)?;
    all.remove(index);
    save(file, &all)
}

#[tauri::command]
pub(crate) async fn cli_profiles(
    window: WebviewWindow,
    request: Change,
) -> Result<Vec<Entry>, String> {
    let file = store_file(&window)?;
    if window.label() != "main" && !matches!(request, Change::List) {
        return Err(FAILED.into());
    }
    match request {
        Change::List => (),
        Change::Add {
            provider,
            name,
            custom,
            google,
            startup,
        } => {
            if !label(&name)
                || !startup::valid(&provider, &startup)
                || !google::eligible(&provider, google.as_ref(), custom)
                || (google.is_some() && !cfg!(desktop))
            {
                return Err(FAILED.into());
            }
            let folder = choose(&window, &provider, false).await?;
            if google.is_some() && folder.read_dir().map_err(|_| FAILED)?.next().is_some() {
                return Err("CLI_PROFILE_EMPTY".into());
            }
            let program = if custom {
                Some(choose(&window, &provider, true).await?)
            } else {
                None
            };
            let mut raw = [0; 32];
            getrandom::fill(&mut raw).map_err(|_| FAILED)?;
            let mut item = Profile {
                id: String::new(),
                nonce: format!("{:x}", Sha256::digest(raw)),
                provider,
                name,
                folder,
                program,
                google,
                startup,
            };
            item.id = item.binding()?;
            if let Some(route) = &item.google {
                confirm(&window,&item,format!("{}\n{}",route.label(),tr(
                    "この空のフォルダを公式 agy 専用に登録します。契約に応じて料金が発生します。登録しただけでは Google に接続しません。",
                    "Register this empty folder for the official agy CLI. Charges may apply. Registration itself does not connect to Google."))).await?;
            } else {
                confirm(&window,&item,tr("信頼する公式CLIと設定フォルダか確かめてください。指定した担当の会話・履歴・追加の道具に、この場所の設定が適用されます。登録だけではログインも送信もしません。",
                "Only register a trusted CLI and settings folder. Its settings, history and tools apply to people you assign it to. Registering does not sign in or send a prompt.")).await?;
            }
            let _guard = WRITE.lock().await;
            if item.google.is_some() && item.folder.read_dir().map_err(|_| FAILED)?.next().is_some()
            {
                return Err("CLI_PROFILE_EMPTY".into());
            }
            add(&file, item)?;
        }
        Change::Forget { provider, id } => {
            // 既にフォルダがなくても、登録だけを外せるようにする。
            let item = load(&file)?
                .into_iter()
                .find(|p| p.id == id && p.provider == provider)
                .ok_or(FAILED)?;
            confirm(&window,&item,tr("このPCの登録だけを外します。ログイン、設定、履歴には触れません。この接続を選んだ担当は、再び選ぶまで送信できなくなります。",
                "Remove this entry from this PC? The CLI stays signed in and keeps its settings and history. Select another connection before sending again.")).await?;
            let _guard = WRITE.lock().await;
            forget(&file, &item)?;
        }
        Change::Check { provider, id } => {
            let item = lookup(&file, &provider, &id)?;
            if item.google.is_some() {
                let work = tempfile::tempdir().map_err(|_| FAILED)?;
                let options =
                    google::inspect(&window, item, work.path().to_path_buf(), None).await?;
                if options.is_empty() {
                    return Err("CLI_PROFILE_LOGIN".into());
                }
            } else {
                let _guard = crate::cli_maintenance::start(&provider)?;
                scope(Some(item), signed_in(&provider)).await?;
            }
        }
        Change::Login { provider, id } => {
            if provider == "antigravity" {
                return Err("CLI_PROFILE_PAID".into());
            }
            let item = lookup(&file, &provider, &id)?;
            confirm(&window,&item,tr("この設定フォルダで公式CLIのログインを始めます。現在のログインが解除される場合があります。アカウントと接続先をブラウザーで確認してください。",
                "Sign in with the official CLI using this folder? It may replace the current login. Check the account and destination in your browser.")).await?;
            let item = lookup(&file, &provider, &id)?;
            let state = window.state::<crate::AgentState>();
            if state
                .sessions
                .lock()
                .await
                .values()
                .any(|s| s.provider == provider && s.busy())
            {
                return Err("BUSY".into());
            }
            scope(Some(item), async {
                let app = window.app_handle().clone();
                let attempt = Some(format!("profile-{}", id));
                if provider == "codex" {
                    crate::start_codex_login(app, state, attempt).await
                } else {
                    crate::start_claude_login(app, attempt).await
                }
            })
            .await
            .map_err(|_| "CLI_PROFILE_LOGIN".to_string())?;
        }
    }
    Ok(load(&file)?
        .into_iter()
        .map(|p| Entry {
            id: p.id,
            name: p.name,
            provider: p.provider,
            custom: p.program.is_some(),
            billing: p.google.as_ref().map(google::Google::kind),
            startup: p.startup,
        })
        .collect())
}
