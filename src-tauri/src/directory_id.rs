//! フォルダの位置と実体を照合する。中のファイルを編集しても同じフォルダとみなす。
use sha2::{Digest, Sha256};
use std::{io, path::Path};

pub(super) fn identity(path: &Path) -> io::Result<String> {
    let mut hash = Sha256::new();
    hash.update(path.as_os_str().as_encoded_bytes());
    #[cfg(windows)]
    {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS,
        };
        // 読み書き権限を求めず、作成日時が同じフォルダでもドライブとファイル番号で区別する。
        let dir = std::fs::OpenOptions::new()
            .access_mode(0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)?;
        let mut data = BY_HANDLE_FILE_INFORMATION::default();
        // dir は呼び出し中ずっと開いたままで、data を書き込める範囲も確保済み。
        if unsafe { GetFileInformationByHandle(dir.as_raw_handle(), &mut data) } == 0 {
            return Err(io::Error::last_os_error());
        }
        hash.update(data.dwVolumeSerialNumber.to_le_bytes());
        hash.update(data.nFileIndexHigh.to_le_bytes());
        hash.update(data.nFileIndexLow.to_le_bytes());
        hash.update(data.ftCreationTime.dwHighDateTime.to_le_bytes());
        hash.update(data.ftCreationTime.dwLowDateTime.to_le_bytes());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let info = path.metadata()?;
        hash.update(info.dev().to_le_bytes());
        hash.update(info.ino().to_le_bytes());
    }
    Ok(format!("{:x}", hash.finalize()))
}
