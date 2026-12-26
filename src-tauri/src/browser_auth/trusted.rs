//! 本人が別途導入した Windows 版の発行元を、毎回 OS の Authenticode 検証で確認する。
use std::{
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    mem::size_of,
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle},
    path::{Component, Path, PathBuf, Prefix},
    ptr,
};
use windows_sys::Win32::{
    Security::{
        Cryptography::{szOID_ORGANIZATION_NAME, CertGetNameStringW, CERT_NAME_ATTR_TYPE},
        WinTrust::*,
    },
    Storage::FileSystem::{GetDriveTypeW, FILE_SHARE_READ},
};

pub(super) struct Verified {
    pub path: PathBuf,
    // 版の確認・認証処理の終了まで、検証したファイルの書き換え・置換を許さない。
    _file: File,
}

fn local(path: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let (Prefix::Disk(drive) | Prefix::VerbatimDisk(drive)) = prefix.kind() else {
        return false;
    };
    let root = [drive as u16, b':' as u16, b'\\' as u16, 0];
    // DRIVE_FIXED。共有フォルダやネットワークドライブのプログラムを起動しない。
    path.is_absolute() && unsafe { GetDriveTypeW(root.as_ptr()) == 3 }
}

fn accepted_org(name: &str) -> bool {
    // 公式 WinGet パッケージの署名 O（2026-12-26 実物照合）と規約記載の法人名。
    // Windows の署名検証が通った署名者だけを完全一致で照合する。証明書の拇印には依存しない。
    matches!(name, "Agilebits" | "AgileBits Inc.")
}

fn publisher(trust: &WINTRUST_DATA) -> bool {
    // 署名検証に成功した同じ状態から署名者の組織だけ取得する。証明書は OS が所有する。
    unsafe {
        if trust.hWVTStateData.is_null() {
            return false;
        }
        let provider = WTHelperProvDataFromStateData(trust.hWVTStateData);
        if provider.is_null() {
            return false;
        }
        let signer = WTHelperGetProvSignerFromChain(provider, 0, 0, 0);
        if signer.is_null() {
            return false;
        }
        let cert = WTHelperGetProvCertFromChain(signer, 0);
        if cert.is_null() || (*cert).pCert.is_null() {
            return false;
        }
        let mut name = [0u16; 256];
        let n = CertGetNameStringW(
            (*cert).pCert,
            CERT_NAME_ATTR_TYPE,
            0,
            szOID_ORGANIZATION_NAME.cast(),
            name.as_mut_ptr(),
            name.len() as u32,
        ) as usize;
        n > 1
            && n < name.len()
            && String::from_utf16(&name[..n - 1]).is_ok_and(|value| accepted_org(&value))
    }
}

pub(super) fn verify(path: &Path) -> Option<Verified> {
    if !local(path) || !path.file_name()?.eq_ignore_ascii_case(OsStr::new("op.exe")) {
        return None;
    }
    let path = fs::canonicalize(path).ok()?;
    if !local(&path) || !path.file_name()?.eq_ignore_ascii_case(OsStr::new("op.exe")) {
        return None;
    }
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&path)
        .ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let wide = path
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let mut info = WINTRUST_FILE_INFO {
        cbStruct: size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: wide.as_ptr(),
        hFile: file.as_raw_handle(),
        pgKnownSubject: ptr::null_mut(),
    };
    let mut trust = WINTRUST_DATA {
        cbStruct: size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut info },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: WTD_CACHE_ONLY_URL_RETRIEVAL,
        ..Default::default()
    };
    let mut policy = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // ファイル・参照先・署名状態を検証の終了まで保持し、失敗時にも状態を解放する。
    let valid = unsafe {
        let ok =
            WinVerifyTrustEx(ptr::null_mut(), &mut policy, &mut trust) == 0 && publisher(&trust);
        trust.dwStateAction = WTD_STATEACTION_CLOSE;
        WinVerifyTrustEx(ptr::null_mut(), &mut policy, &mut trust) == 0 && ok
    };
    valid.then_some(Verified { path, _file: file })
}

pub(super) fn discover() -> Option<Verified> {
    let official =
        std::env::var_os("ProgramFiles").map(|dir| PathBuf::from(dir).join("1Password CLI"));
    let links = std::env::var_os("LOCALAPPDATA")
        .map(|dir| PathBuf::from(dir).join("Microsoft/WinGet/Links"));
    let path = std::env::var_os("PATH").unwrap_or_default();
    official
        .into_iter()
        .chain(links)
        .chain(std::env::split_paths(&path).take(96))
        .find_map(|dir| verify(&dir.join("op.exe")))
}

#[cfg(test)]
#[test]
fn publisher_is_an_exact_match() {
    assert!(accepted_org("Agilebits"));
    assert!(accepted_org("AgileBits Inc."));
    assert!(!accepted_org("Agilebits LLC"));
    assert!(!accepted_org("Agilebits "));
}

#[cfg(test)]
#[test]
#[ignore = "署名の検査だけを行う。CLIや保管庫は起動しない"]
fn official_installed_binary_signature_only() {
    assert!(
        discover().is_some(),
        "検証できる公式インストールがありません"
    );
}
