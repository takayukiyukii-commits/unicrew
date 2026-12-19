//! インストールせず、実際の自動更新と同じ公開鍵とライブラリで配布物を確かめる。
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use std::{env, error::Error, fs, path::PathBuf};

fn decode(text: &str) -> Result<String, Box<dyn Error>> {
    Ok(String::from_utf8(STANDARD.decode(text.trim())?)?)
}

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = env::args().skip(1);
    let public_key = PublicKey::decode(&decode(&args.next().ok_or("更新用の公開鍵が必要です")?)?)?;
    let mut count = 0;
    for file in args {
        let path = PathBuf::from(&file);
        let signature = Signature::decode(&decode(&fs::read_to_string(format!("{file}.sig"))?)?)?;
        public_key.verify(&fs::read(&path)?, &signature, true)?;
        println!("署名を確認しました {}", path.display());
        count += 1;
    }
    if count == 0 {
        return Err("配布物がありません".into());
    }
    Ok(())
}
