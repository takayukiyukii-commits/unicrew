//! 本人のログインと Job の作業用区画を結ぶ。AI に返すものは LoginResult のみ。
mod model;
#[cfg(windows)]
mod op;
mod reference;
#[cfg(all(test, windows))]
mod tests;
#[cfg(windows)]
mod trusted;
#[cfg(windows)]
mod window;

use model::*;
use serde::Deserialize;
use tauri::WebviewWindow;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum OwnerAction {
    Approve {
        attempt: String,
        #[serde(rename = "jobLabel")]
        job_label: String,
        #[serde(rename = "profileLabel")]
        profile_label: String,
    },
    Focus {
        attempt: String,
    },
    Fill {
        attempt: String,
    },
    Finish {
        attempt: String,
    },
    Cancel {
        attempt: String,
    },
    Reassign {
        request: LoginRequest,
        job: String,
    },
    Revoke {
        request: LoginRequest,
    },
    Erase {
        request: LoginRequest,
    },
}

#[cfg(windows)]
use std::{
    cell::RefCell,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};
#[cfg(windows)]
use tauri::{Emitter, EventTarget, Manager};
#[cfg(windows)]
use tokio::sync::oneshot;

#[cfg(windows)]
thread_local! {
    // WebView と同じ画面スレッドでのみ変更。await や窓の生成をまたいで借用しない。
    static BOOK: RefCell<Option<Book>> = const { RefCell::new(None) };
    static READING: RefCell<Option<oneshot::Sender<()>>> = const { RefCell::new(None) };
}

#[cfg(windows)]
static PROTECTED: AtomicBool = AtomicBool::new(false);

#[cfg(windows)]
pub(crate) fn authenticating() -> bool {
    PROTECTED.load(Ordering::Acquire)
}

#[cfg(windows)]
pub(crate) fn secure_workspace(view: &wry::WebView) -> Result<(), &'static str> {
    window::secure(view)
}

#[cfg(windows)]
fn book<T>(task: impl FnOnce(&mut Book) -> Result<T, &'static str>) -> Result<T, &'static str> {
    BOOK.with(|s| {
        task(
            s.try_borrow_mut()
                .map_err(|_| INACTIVE)?
                .as_mut()
                .ok_or(INACTIVE)?,
        )
    })
}

// 呼出元は通常閲覧の窓や遠隔の会話窓を含まない。ブラウザの作業側からも毎操作で照合する。
#[cfg(windows)]
pub(crate) fn workspace_directory(
    window: &WebviewWindow,
    site: &str,
    profile: &str,
    job: &str,
    connection_id: &str,
) -> Result<PathBuf, &'static str> {
    if window.label() != "main" {
        return Err(INACTIVE);
    }
    let request = LoginRequest {
        site: site.into(),
        profile: profile.into(),
        job: job.into(),
        connection_id: connection_id.into(),
    };
    book(|b| b.workspace(&request))
}

#[cfg(windows)]
fn changed(owner: &WebviewWindow) {
    if owner
        .emit_to(
            EventTarget::webview_window("main"),
            "browser-auth://change",
            (),
        )
        .is_err()
    {
        eprintln!("ログイン状態の更新を本人画面に伝えられませんでした");
    }
}

#[cfg(windows)]
fn end(owner: &WebviewWindow, phase: Phase) {
    if let Ok(Some(old)) = book(|b| Ok(b.end(phase))) {
        READING.with(|tx| {
            if let Some(tx) = tx.borrow_mut().take() {
                let _ = tx.send(());
            }
        });
        window::dismiss(&old.id);
        crate::browser_surface::revoke_workspace(&old.request.job);
        window::keep(None);
        PROTECTED.store(false, Ordering::Release);
        changed(owner);
    }
}

// main の破棄時。閉じる途中の画面に通知しない。
#[cfg(windows)]
pub(crate) fn release() {
    let active = BOOK.with(|slot| slot.borrow_mut().take().and_then(|b| b.active));
    if let Some(old) = active {
        READING.with(|tx| {
            tx.borrow_mut().take();
        });
        window::dismiss(&old.id);
        crate::browser_surface::revoke_workspace(&old.request.job);
        window::keep(None);
    }
    PROTECTED.store(false, Ordering::Release);
}

#[cfg(windows)]
fn has_attempt(id: &str) -> bool {
    book(|b| Ok(b.active.as_ref().is_some_and(|a| a.id == id))).unwrap_or(false)
}

#[cfg(windows)]
fn cancel(owner: &WebviewWindow, id: &str) {
    if has_attempt(id) {
        end(owner, Phase::Cancelled);
    }
}

#[cfg(windows)]
fn check_opening(id: &str) -> Result<(), &'static str> {
    book(|b| {
        if b.current(id)?.phase == Phase::Opening {
            Ok(())
        } else {
            Err(INACTIVE)
        }
    })
}

#[cfg(windows)]
fn expire(owner: &WebviewWindow) {
    if book(|b| Ok(b.active.as_ref().is_some_and(Attempt::expired))).unwrap_or(false) {
        end(owner, Phase::Expired);
    }
}

#[cfg(windows)]
fn watch(owner: &WebviewWindow) {
    let Ok((id, deadline)) = book(|b| {
        let a = b.active.as_ref().ok_or(INACTIVE)?;
        Ok((a.id.clone(), a.deadline))
    }) else {
        return;
    };
    let owner = owner.clone();
    tauri::async_runtime::spawn(async move {
        // 休止の間も進む壁時計と、時計を戻しても延びない単調時計を併用。
        loop {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            tokio::time::sleep(left.min(std::time::Duration::from_secs(10))).await;
            let (tx, rx) = oneshot::channel();
            let main = owner.clone();
            let id = id.clone();
            if owner
                .run_on_main_thread(move || {
                    expire(&main);
                    let _ = tx.send(has_attempt(&id));
                })
                .is_err()
                || !rx.await.unwrap_or(false)
            {
                break;
            }
        }
    });
}

async fn on_main<T: Send + 'static>(
    owner: &WebviewWindow,
    act: impl FnOnce(&WebviewWindow) -> Result<T, &'static str> + Send + 'static,
) -> Result<T, &'static str> {
    if owner.label() != "main" {
        return Err(INACTIVE);
    }
    #[cfg(not(windows))]
    {
        let _ = act;
        Err("BROWSER_AUTH_UNAVAILABLE")
    }
    #[cfg(windows)]
    {
        let (tx, rx) = oneshot::channel();
        let main = owner.clone();
        owner
            .run_on_main_thread(move || {
                let init = BOOK.with(|s| {
                    let mut slot = s.try_borrow_mut().map_err(|_| INACTIVE)?;
                    if slot.is_none() {
                        let base = main.path().app_local_data_dir().map_err(|_| STORAGE)?;
                        *slot = Some(Book::open(&base)?);
                    }
                    Ok(())
                });
                let _ = tx.send(init.and_then(|_| {
                    expire(&main);
                    act(&main)
                }));
            })
            .map_err(|_| INACTIVE)?;
        rx.await.map_err(|_| INACTIVE)?
    }
}

#[tauri::command]
pub(crate) async fn request_login(window: WebviewWindow, request: LoginRequest) -> LoginResult {
    #[cfg(not(windows))]
    let status = {
        let _ = (window, request);
        State::Failed
    };
    #[cfg(windows)]
    let status = on_main(&window, move |owner| {
        let (fresh, status) = book(|b| {
            let fresh = b.active.is_none();
            Ok((fresh, b.request(request)?))
        })?;
        if fresh {
            PROTECTED.store(true, Ordering::Release);
            watch(owner);
            changed(owner);
        }
        Ok(status)
    })
    .await
    .unwrap_or(State::Failed);
    LoginResult { status }
}

#[tauri::command]
pub(crate) async fn browser_auth_status(
    window: WebviewWindow,
    request: LoginRequest,
) -> LoginResult {
    #[cfg(not(windows))]
    let status = {
        let _ = (window, request);
        State::Failed
    };
    #[cfg(windows)]
    let status = on_main(&window, move |_| book(|b| Ok(b.status(&request))))
        .await
        .unwrap_or(State::Failed);
    LoginResult { status }
}

#[tauri::command]
pub(crate) async fn browser_auth_accounts(
    window: WebviewWindow,
) -> Result<Vec<Summary>, &'static str> {
    #[cfg(windows)]
    return on_main(&window, |_| book(|b| Ok(b.choices()))).await;
    #[cfg(not(windows))]
    on_main(&window, |_| Ok(Vec::new())).await
}

#[tauri::command]
pub(crate) async fn browser_auth_register(
    window: WebviewWindow,
    registration: Registration,
) -> Result<LoginRequest, &'static str> {
    #[cfg(windows)]
    return on_main(&window, move |owner| {
        let request = book(|b| b.add(registration))?;
        changed(owner);
        Ok(request)
    })
    .await;
    #[cfg(not(windows))]
    {
        let _ = (window, registration);
        Err("BROWSER_AUTH_UNAVAILABLE")
    }
}

#[tauri::command]
pub(crate) async fn browser_auth_stop(
    window: WebviewWindow,
    job: String,
) -> Result<(), &'static str> {
    #[cfg(windows)]
    return on_main(&window, move |owner| {
        if book(|b| Ok(b.active.as_ref().is_some_and(|a| a.request.job == job)))? {
            end(owner, Phase::Moved);
        }
        Ok(())
    })
    .await;
    #[cfg(not(windows))]
    {
        let _ = (window, job);
        Ok(())
    }
}

// 実行ファイルのパスを IPC から受け取らない。検出結果のうち、版番号だけを本人画面へ返す。
#[tauri::command]
pub(crate) async fn browser_auth_cli(
    window: WebviewWindow,
    choose: bool,
) -> Result<Option<String>, &'static str> {
    if window.label() != "main" {
        return Err(INACTIVE);
    }
    #[cfg(not(windows))]
    {
        let _ = choose;
        Err("BROWSER_AUTH_UNAVAILABLE")
    }
    #[cfg(windows)]
    {
        let path = if choose {
            let Some(file) = rfd::AsyncFileDialog::new()
                .set_parent(&window)
                .set_title("1Password CLI · op.exe")
                .add_filter("op.exe", &["exe"])
                .pick_file()
                .await
            else {
                return Ok(None);
            };
            Some(file.path().to_path_buf())
        } else {
            None
        };
        op::choose(path).await.map(Some)
    }
}

// 本人画面の操作だけがこの入口を使う。ログイン許可に投稿・支払い等の許可を含めない。
#[tauri::command]
pub(crate) async fn browser_auth_action(
    window: WebviewWindow,
    operation: OwnerAction,
) -> Result<(), &'static str> {
    #[cfg(not(windows))]
    {
        let _ = (window, operation);
        Err("BROWSER_AUTH_UNAVAILABLE")
    }
    #[cfg(windows)]
    {
        match operation {
            OwnerAction::Approve {
                attempt,
                job_label,
                profile_label,
            } => approve(&window, attempt, job_label, profile_label).await,
            OwnerAction::Fill { attempt } => fill(&window, attempt).await,
            OwnerAction::Finish { attempt } => finish(&window, attempt).await,
            OwnerAction::Focus { attempt } => {
                on_main(&window, move |_| window::focus(&attempt)).await
            }
            OwnerAction::Cancel { attempt } => {
                on_main(&window, move |owner| {
                    cancel(owner, &attempt);
                    Ok(())
                })
                .await
            }
            OwnerAction::Reassign { request, job } => {
                on_main(&window, move |owner| {
                    book(|b| b.move_to(&request, job))?;
                    changed(owner);
                    Ok(())
                })
                .await
            }
            OwnerAction::Revoke { request } => {
                on_main(&window, move |owner| {
                    if book(|b| Ok(b.active.as_ref().is_some_and(|a| a.request == request)))? {
                        end(owner, Phase::Cancelled);
                    }
                    let result = book(|b| b.forget(&request));
                    changed(owner);
                    result
                })
                .await
            }
            OwnerAction::Erase { request } => erase(&window, request).await,
        }
    }
}

#[cfg(windows)]
async fn erase(owner: &WebviewWindow, request: LoginRequest) -> Result<(), &'static str> {
    use crate::ui_lang::tr;
    use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult};
    let check = request.clone();
    let name = on_main(owner, move |_| {
        book(|b| {
            b.choices()
                .into_iter()
                .find(|a| a.request == check && a.phase == Phase::Revoked)
                .map(|a| a.label)
                .ok_or(INVALID)
        })
    })
    .await?;
    let choice = AsyncMessageDialog::new().set_parent(owner)
        .set_title(tr("この接続の保存データを削除しますか？", "Delete this connection’s stored data?"))
        .set_description(format!("{}\n{}\n\n{}", request.site, name,
            tr("この端末の専用区画からCookieとサイトのデータを削除します。元には戻せません。サイトのアカウントや1Passwordの項目は残ります。",
               "Permanently delete this connection’s cookies and site data on this device. The site account and 1Password item will remain.")))
        .set_buttons(MessageButtons::OkCancel).show().await;
    if choice != MessageDialogResult::Ok {
        return Err("BROWSER_AUTH_CANCELLED");
    }
    on_main(owner, move |main| {
        book(|b| b.erase(&request))?;
        changed(main);
        Ok(())
    })
    .await
}

#[cfg(windows)]
async fn approve(
    owner: &WebviewWindow,
    id: String,
    job_label: String,
    profile_label: String,
) -> Result<(), &'static str> {
    use crate::ui_lang::tr;
    use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult};
    let attempt = id.clone();
    let (config, dir, cli) = on_main(owner, move |main| {
        let cli = book(|b| Ok(b.current(&attempt)?.one_password))?;
        let value = book(|b| b.begin(&attempt))?;
        changed(main);
        Ok((value.0, value.1, cli))
    })
    .await?;
    // 表示名は本人の判断材料だけに使う。許可の照合は登録時と同じ実 ID に限定する。
    let short = |s: &str| {
        s.chars()
            .filter(|c| {
                !c.is_control()
                    && !matches!(c,
        '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
            .take(100)
            .collect::<String>()
    };
    let description = format!("{}\n{} · {}\n{} · {}\n{}\n\n{}",
        config.address(), config.label, short(&profile_label), tr("仕事", "Job"), short(&job_label),
        if cli { "1Password".to_owned() } else { tr("本人が入力","Manual sign-in") },
        tr("要求から5分以内にログインを確認してください。確認後の利用は15分間です。通常のブラウザとは別の接続専用区画を使います。投稿や支払いの許可は含みません。",
           "Confirm sign-in within 5 minutes of the request. This job can then use its dedicated profile for 15 minutes. Posting and payments require separate approval."));
    let choice = AsyncMessageDialog::new()
        .set_parent(owner)
        .set_title(tr("このログインを許可しますか？", "Allow this sign-in?"))
        .set_description(description)
        .set_buttons(MessageButtons::OkCancel)
        .show()
        .await;
    if choice != MessageDialogResult::Ok {
        return on_main(owner, move |main| {
            cancel(main, &id);
            Ok(())
        })
        .await;
    }
    let attempt = id.clone();
    on_main(owner, move |_| check_opening(&attempt)).await?;
    let host = window::build_host(owner, &id, &config.site);
    on_main(owner, move |main| {
        let result = host.and_then(|host| {
            let opened = check_opening(&id)
                .and_then(|_| window::show(main, &host, &id, config, dir))
                .and_then(|_| book(|b| b.update(&id, Phase::Opening, Phase::Manual)));
            if opened.is_err() && host.destroy().is_err() {
                eprintln!("認証画面の準備を中断できませんでした");
            }
            opened
        });
        if result.is_err() && has_attempt(&id) {
            end(main, Phase::Failed);
        } else {
            changed(main);
        }
        result
    })
    .await
}

#[cfg(windows)]
async fn fill(owner: &WebviewWindow, id: String) -> Result<(), &'static str> {
    let attempt = id.clone();
    let (item, address, revision, cancel, form) = on_main(owner, move |main| {
        let (config, item, phase) = book(|b| {
            let e = b.current(&attempt)?;
            if !e.phase.can_fill() {
                return Err(INACTIVE);
            }
            Ok((e.config.clone(), reference::get(e)?, e.phase))
        })?;
        let revision = window::revision(&attempt, &config, true)?;
        let check = op::check_form(&config.address())?;
        let form = window::evaluate(&attempt, &config, revision, true, &check)?;
        book(|b| b.update(&attempt, phase, Phase::Reading))?;
        let (tx, cancel) = oneshot::channel();
        READING.with(|s| *s.borrow_mut() = Some(tx));
        changed(main);
        Ok((item, config.address(), revision, cancel, form))
    })
    .await?;
    let action = tokio::select! {
        biased;
        _ = cancel => return Ok(()),
        value = async {
            if !matches!(tokio::time::timeout(std::time::Duration::from_secs(4), form).await, Ok(Ok(true))) {
                return Err(Phase::UnsupportedForm);
            }
            op::input(&item, &address).await
        } => value,
    };
    let attempt = id.clone();
    let response = on_main(owner, move |_| {
        let config = book(|b| {
            let e = b.current(&attempt)?;
            if e.phase != Phase::Reading {
                return Err(INACTIVE);
            }
            Ok(e.config.clone())
        })?;
        READING.with(|s| {
            s.borrow_mut().take();
        });
        let code = match action {
            Ok(value) => value,
            Err(phase) => return Ok(Err(phase)),
        };
        let script = std::str::from_utf8(&code).map_err(|_| INVALID)?;
        Ok(window::evaluate(&attempt, &config, revision, true, script)
            .map_err(|_| Phase::UnsupportedForm))
    })
    .await?;
    let phase = match response {
        Err(phase) => phase,
        Ok(rx) => match tokio::time::timeout(std::time::Duration::from_secs(4), rx).await {
            Ok(Ok(true)) => Phase::Verify,
            _ => Phase::UnsupportedForm,
        },
    };
    on_main(owner, move |main| {
        book(|b| b.update(&id, Phase::Reading, phase))?;
        changed(main);
        if phase == Phase::Verify {
            window::focus(&id)?;
        }
        Ok(())
    })
    .await
}

#[cfg(windows)]
async fn finish(owner: &WebviewWindow, id: String) -> Result<(), &'static str> {
    // サイトの成功を推測しない。本人が確認し、認証欄が残っていない同一サイトの文書のみを認める。
    let attempt = id.clone();
    let (rx, revision) = on_main(owner, move |_| {
        let config = book(|b| {
            let e = b.current(&attempt)?;
            if !e.phase.can_finish() { return Err(INACTIVE); }
            Ok(e.config.clone())
        })?;
        let revision = window::revision(&attempt, &config, false)?;
        let check = r#"document.readyState === 'complete' && ![...document.querySelectorAll('input[type=password],input[autocomplete="one-time-code"],input[autocomplete="current-password"]')].some(e => e.getClientRects().length)"#;
        Ok((window::evaluate(&attempt, &config, revision, false, check)?, revision))
    }).await?;
    match tokio::time::timeout(std::time::Duration::from_secs(4), rx).await {
        Ok(Ok(true)) => (),
        Ok(Ok(false)) => return Err("BROWSER_AUTH_LOGIN_PENDING"),
        _ => return Err(INACTIVE),
    }
    on_main(owner, move |main| {
        let config = book(|b| Ok(b.current(&id)?.config.clone()))?;
        if window::revision(&id, &config, false)? != revision {
            return Err(INACTIVE);
        }
        let folder = book(|b| {
            b.active
                .as_ref()
                .and_then(|a| a.directory.clone())
                .ok_or(INACTIVE)
        })?;
        let session = window::session(main, folder)?;
        if !has_attempt(&id) || window::revision(&id, &config, false)? != revision {
            return Err(INACTIVE);
        }
        if window::close(&id).is_err() || book(|b| b.finish(&id)).is_err() {
            if has_attempt(&id) {
                end(main, Phase::Failed);
            }
            return Err(INACTIVE);
        }
        window::keep(Some(session));
        PROTECTED.store(false, Ordering::Release);
        watch(main);
        changed(main);
        Ok(())
    })
    .await
}
