//! 接続先 JSON に保管庫・アカウント・項目 ID を書かない。
//! 改めて登録することなく別サイトの項目として読み替えないよう、入力先も一緒に照合する。
use super::model::{Connection, Item, INVALID, STORAGE};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    site: String,
    profile: String,
    login_path: String,
    item: Item,
}

#[cfg(not(test))]
mod vault {
    use super::*;
    fn entry(id: &str) -> Result<keyring::Entry, &'static str> {
        keyring::Entry::new("UNICREW.browser-auth", id).map_err(|_| STORAGE)
    }

    pub(super) fn set(id: &str, value: &str) -> Result<(), &'static str> {
        entry(id)?.set_password(value).map_err(|_| STORAGE)
    }

    pub(super) fn get(id: &str) -> Result<Zeroizing<String>, &'static str> {
        entry(id)?
            .get_password()
            .map(Zeroizing::new)
            .map_err(|_| STORAGE)
    }

    pub(super) fn remove(id: &str) -> Result<(), &'static str> {
        match entry(id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(STORAGE),
        }
    }
}

pub(super) fn set(entry: &Connection, item: Item) -> Result<(), &'static str> {
    let data = Binding {
        site: entry.config.site.clone(),
        profile: entry.config.profile.clone(),
        login_path: entry.config.login_path.clone(),
        item,
    };
    let value = Zeroizing::new(serde_json::to_string(&data).map_err(|_| STORAGE)?);
    vault::set(&entry.id, &value)
}

pub(super) fn get(entry: &Connection) -> Result<Item, &'static str> {
    if !entry.one_password || entry.revoked {
        return Err(INVALID);
    }
    let data = vault::get(&entry.id)?;
    let saved: Binding = serde_json::from_str(&data).map_err(|_| STORAGE)?;
    if saved.site != entry.config.site
        || saved.profile != entry.config.profile
        || saved.login_path != entry.config.login_path
        || !saved.item.valid()
    {
        return Err(INVALID);
    }
    Ok(saved.item)
}

pub(super) fn remove(entry: &Connection) -> Result<(), &'static str> {
    if entry.one_password {
        vault::remove(&entry.id)?;
    }
    Ok(())
}

// 試験では実際の OS 保管庫への経路をコンパイルしない。
#[cfg(test)]
mod vault {
    use super::*;
    use std::{cell::RefCell, collections::HashMap};
    thread_local! {
        static VALUES: RefCell<HashMap<String, String>> = RefCell::default();
    }
    pub(super) fn set(id: &str, value: &str) -> Result<(), &'static str> {
        VALUES.with(|v| v.borrow_mut().insert(id.to_owned(), value.to_owned()));
        Ok(())
    }
    pub(super) fn get(id: &str) -> Result<Zeroizing<String>, &'static str> {
        VALUES.with(|v| {
            v.borrow()
                .get(id)
                .cloned()
                .map(Zeroizing::new)
                .ok_or(STORAGE)
        })
    }
    pub(super) fn remove(id: &str) -> Result<(), &'static str> {
        VALUES.with(|v| v.borrow_mut().remove(id));
        Ok(())
    }
}
