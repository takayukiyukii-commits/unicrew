//! 本人が依頼した新しい API キーの登録だけに使う。ログイン情報や置き換えは扱わない。
use super::{KEYRING_SERVICE, KEYRING_USER, KEYRING_USER_OPENAI};
use keyring::Entry;
use tokio::sync::Mutex;

pub(super) static WRITING: Mutex<()> = Mutex::const_new(());

fn account(target: &str, key: &str) -> Option<&'static str> {
    use super::user_keys::Slot;
    let (slot, name) = match target {
        "anthropic_api" => (Slot::Anthropic, KEYRING_USER),
        "openai_api" => (Slot::Openai, KEYRING_USER_OPENAI),
        _ => return None,
    };
    // 専用欄で本人が直接渡せるのはプロジェクト用の鍵と参照先だけ。
    if slot == Slot::Openai && !key.starts_with("sk-proj-") && !key.starts_with("op://") {
        return None;
    }
    slot.accepts(key).then_some(name)
}

fn first_save(
    state: Result<String, keyring::Error>,
    store: impl FnOnce() -> Result<(), keyring::Error>,
) -> bool {
    // 読み取りに失敗したときは既存の登録を保護する。
    if !matches!(state, Err(keyring::Error::NoEntry)) {
        return false;
    }
    store().is_ok()
}

#[tauri::command]
pub(super) async fn add_private_entry(
    window: tauri::WebviewWindow,
    target: String,
    key: String,
) -> bool {
    if window.label() != "main" {
        return false;
    }
    let Some(name) = account(&target, &key) else {
        return false;
    };
    let _guard = WRITING.lock().await;
    let Ok(entry) = Entry::new(KEYRING_SERVICE, name) else {
        return false;
    };
    first_save(entry.get_password(), || entry.set_password(&key))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 保存先は二つに限り決まった形式だけを受け取る() {
        let example = "x".repeat(30);
        let a = format!("sk-ant-api{example}");
        let o = format!("sk-proj-{example}");
        assert_eq!(account("anthropic_api", &a), Some(KEYRING_USER));
        assert_eq!(account("openai_api", &o), Some(KEYRING_USER_OPENAI));
        assert_eq!(account("other", &o), None);
        assert_eq!(
            account("openai_api", "op://My Vault/Chat/Key"),
            Some(KEYRING_USER_OPENAI)
        );
        assert_eq!(
            account("anthropic_api", "op://My Vault/Chat/Key?attribute=otp"),
            None
        );
        assert_eq!(account("other", "op://Vault/Chat/Key"), None);
        assert_eq!(account("anthropic_api", &o), None);
        assert_eq!(account("openai_api", &a), None);
        assert_eq!(account("openai_api", &format!("{o}\n")), None);
        assert_eq!(account("anthropic_api", "sk-ant-api"), None);
        assert_eq!(
            account("anthropic_api", &format!("sk-ant-oat-{example}")),
            None
        );
    }

    #[test]
    fn 登録済みや読み出し失敗では書き込まない() {
        assert!(!first_save(Ok("registered".into()), || panic!()));
        assert!(!first_save(
            Err(keyring::Error::BadEncoding(vec![])),
            || panic!()
        ));
        assert!(!first_save(Err(keyring::Error::NoEntry), || Err(
            keyring::Error::NoEntry
        )));
        assert!(first_save(Err(keyring::Error::NoEntry), || Ok(())));
    }
}
