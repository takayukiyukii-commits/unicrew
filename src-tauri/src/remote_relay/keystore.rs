//! PC の鍵の置き場。
//!
//! 端末は、登録のときに受け取った PC の公開鍵で PC を確かめる。起動のたびに鍵が変わると、登録をやり直すことになる。
//! そこで秘密鍵を OS の鍵の保管庫（Windows の資格情報・macOS のキーチェーン・Linux の Secret Service）に置き、次の起動でも同じ鍵を使う。
//! - 秘密鍵をファイル・記録・画面・開発用の情報に出さない
//! - 保管庫を読めなかったときは、上書きしない（読めないだけで中身は残っているかもしれない）。その起動だけの鍵で動かす
//! - 試験は保管庫を使わず、メモリの置き場で確かめる
use super::noise::{NoiseFail, PcKeys};
use super::protocol::PcId;
use zeroize::Zeroizing;

/// 置き場で起きた失敗（理由の中身は持たない）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StoreFail;

pub trait KeyStore {
    /// `Ok(None)`＝まだ置いていない。`Err`＝読めなかった（置いてあるかどうか分からない）。
    fn load(&self) -> Result<Option<Zeroizing<Vec<u8>>>, StoreFail>;
    fn save(&self, private: &[u8]) -> Result<(), StoreFail>;
}

/// この起動で使う鍵がどこから来たか。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeySource {
    /// 置いてあった鍵を使った
    Kept,
    /// 新しく作って置いた（次の起動でも同じ鍵）
    New,
    /// 置き場を使えなかった。この起動だけの鍵（次の起動で変わる）
    Temporary,
}

impl KeySource {
    pub fn label(self) -> &'static str {
        match self {
            KeySource::Kept => "kept",
            KeySource::New => "new",
            KeySource::Temporary => "temporary",
        }
    }
}

/// 置いてあれば使い、無ければ作って置く。
/// 読めない・中身の形が違う・置けない、のどれでも、置いてあるものには手を付けずにその起動だけの鍵を返す。
pub fn load_or_create(store: &dyn KeyStore) -> Result<(PcKeys, KeySource), NoiseFail> {
    match store.load() {
        Ok(Some(private)) => match PcKeys::from_private(private) {
            Ok(keys) => Ok((keys, KeySource::Kept)),
            Err(_) => Ok((PcKeys::generate()?, KeySource::Temporary)),
        },
        Ok(None) => {
            let keys = PcKeys::generate()?;
            let source = if store.save(keys.private()).is_ok() { KeySource::New } else { KeySource::Temporary };
            Ok((keys, source))
        }
        Err(StoreFail) => Ok((PcKeys::generate()?, KeySource::Temporary)),
    }
}

/// OS の鍵の保管庫。PC の番号ごとに1つ。
pub struct OsStore {
    account: String,
}

impl OsStore {
    pub fn new(pc: &PcId) -> Self {
        Self { account: account_for(pc) }
    }

    fn entry(&self) -> Result<keyring::Entry, StoreFail> {
        keyring::Entry::new(crate::KEYRING_SERVICE, &self.account).map_err(|_| StoreFail)
    }
}

/// 保管庫での名前（API キーの名前と重ならない）。
fn account_for(pc: &PcId) -> String {
    format!("remote-relay-pc-key.{}", pc.as_str())
}

impl KeyStore for OsStore {
    fn load(&self) -> Result<Option<Zeroizing<Vec<u8>>>, StoreFail> {
        match self.entry()?.get_secret() {
            Ok(v) => Ok(Some(Zeroizing::new(v))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(StoreFail),
        }
    }

    fn save(&self, private: &[u8]) -> Result<(), StoreFail> {
        self.entry()?.set_secret(private).map_err(|_| StoreFail)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    /// メモリの置き場。読み・書きの失敗を起こせる。
    #[derive(Default)]
    struct MemStore {
        held: RefCell<Option<Vec<u8>>>,
        fail_load: Cell<bool>,
        fail_save: Cell<bool>,
        saves: Cell<u32>,
    }

    impl KeyStore for MemStore {
        fn load(&self) -> Result<Option<Zeroizing<Vec<u8>>>, StoreFail> {
            if self.fail_load.get() {
                return Err(StoreFail);
            }
            Ok(self.held.borrow().clone().map(Zeroizing::new))
        }
        fn save(&self, private: &[u8]) -> Result<(), StoreFail> {
            if self.fail_save.get() {
                return Err(StoreFail);
            }
            self.saves.set(self.saves.get() + 1);
            *self.held.borrow_mut() = Some(private.to_vec());
            Ok(())
        }
    }

    #[test]
    fn 初回は作って置き_次の起動では同じ鍵を使う() {
        let store = MemStore::default();
        let (first, s1) = load_or_create(&store).unwrap();
        assert_eq!(s1, KeySource::New);
        let (second, s2) = load_or_create(&store).unwrap();
        assert_eq!(s2, KeySource::Kept);
        assert_eq!(first.public(), second.public());
        assert_eq!(store.saves.get(), 1, "2回目は置き直さない");
    }

    #[test]
    fn 置いた秘密鍵から出した公開鍵は_作ったときの公開鍵と同じ() {
        let made = PcKeys::generate().unwrap();
        let back = PcKeys::from_private(Zeroizing::new(made.private().to_vec())).unwrap();
        assert_eq!(made.public(), back.public());
    }

    #[test]
    fn 読めないときは置いてある鍵を上書きしない() {
        let store = MemStore::default();
        let (first, _) = load_or_create(&store).unwrap();
        let before = store.held.borrow().clone();
        store.fail_load.set(true);
        let (temp, s) = load_or_create(&store).unwrap();
        assert_eq!(s, KeySource::Temporary);
        assert_ne!(first.public(), temp.public());
        assert_eq!(*store.held.borrow(), before);
        assert_eq!(store.saves.get(), 1);
        // 読めるようになれば、元の鍵に戻る
        store.fail_load.set(false);
        let (again, s) = load_or_create(&store).unwrap();
        assert_eq!(s, KeySource::Kept);
        assert_eq!(first.public(), again.public());
    }

    #[test]
    fn 形の違う中身は使わず_上書きもしない() {
        let store = MemStore::default();
        *store.held.borrow_mut() = Some(vec![7u8; 31]);
        let (_, s) = load_or_create(&store).unwrap();
        assert_eq!(s, KeySource::Temporary);
        assert_eq!(*store.held.borrow(), Some(vec![7u8; 31]));
        assert_eq!(store.saves.get(), 0);
    }

    #[test]
    fn 置けないときはその起動だけの鍵になる() {
        let store = MemStore::default();
        store.fail_save.set(true);
        let (a, s) = load_or_create(&store).unwrap();
        assert_eq!(s, KeySource::Temporary);
        let (b, s) = load_or_create(&store).unwrap();
        assert_eq!(s, KeySource::Temporary);
        assert_ne!(a.public(), b.public());
    }

    #[test]
    fn 保管庫での名前は_pc_の番号ごとに分かれ_api_キーの名前と重ならない() {
        let a = account_for(&PcId::parse("pc-1").unwrap());
        let b = account_for(&PcId::parse("pc-2").unwrap());
        assert_ne!(a, b);
        assert!(a.starts_with("remote-relay-pc-key."));
        assert_ne!(a, crate::KEYRING_USER);
        assert_ne!(a, crate::KEYRING_USER_OPENAI);
    }

    /// 本物の OS の保管庫で、置く・読む・消すを1回通す。ふだんの試験では動かさない（保管庫に書くため）。
    /// 動かし方：`cargo test --lib keystore -- --ignored`。試験用の名前だけを使い、最後に消す。
    #[test]
    #[ignore]
    fn os_の保管庫で置いて読める() {
        let store = OsStore { account: "remote-relay-pc-key.selftest-only".into() };
        let _ = store.entry().unwrap().delete_credential();
        assert_eq!(store.load().map(|v| v.is_some()), Ok(false));
        let (first, s1) = load_or_create(&store).unwrap();
        assert_eq!(s1, KeySource::New);
        let (second, s2) = load_or_create(&store).unwrap();
        assert_eq!(s2, KeySource::Kept);
        assert_eq!(first.public(), second.public());
        store.entry().unwrap().delete_credential().unwrap();
        assert_eq!(store.load().map(|v| v.is_some()), Ok(false));
    }
}
