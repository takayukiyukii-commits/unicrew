//! wsl.exe の呼び出しと、利用者の WSL（Ubuntu など）の選び方。wsl.exe を使う所はここを通す。
//!
//! 🚨 AI 専用の部屋（vm.rs）も WSL の1つ。利用者の WSL が無い PC では、部屋が「既定」になることがある。
//! 名前を指定せずに `wsl.exe -e …` を呼ぶと、守りの中に別の道具が入るので、必ず `user_distro` の名前を `-d` で渡す。
//!
//! 一覧の読み取りと名前の決まりは T3 Code 64fe9a63 apps/desktop/src/wsl/wslPathParsing.ts から。
//! Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)

use std::io::Write as _;
use std::process::{Command, Stdio};
use std::time::Duration;

/// 部屋の名前の一覧（wsl -l -q）から、その名前があるか。
pub fn list_has(output: &str, name: &str) -> bool {
    output.lines().map(|l| l.trim().trim_matches('\u{feff}').trim_matches('\0')).any(|l| l.eq_ignore_ascii_case(name))
}

/// 窓を出さずに起動する（同期版。呼ぶ側が spawn_blocking の中で動かす）。
pub fn silent(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    c
}

/// wsl.exe。部屋の中の作業に、PC 側の中継を持ち込まない（部屋は自分の関所を使う）
pub fn wsl() -> Command {
    let mut c = silent("wsl.exe");
    c.env("WSL_UTF8", "1");
    for k in crate::egress::PROXY_VARS {
        c.env_remove(k);
    }
    c
}

/// wsl の出力を読む（WSL_UTF8 が効かない古い版の UTF-16 も読む）。
fn decode(b: &[u8]) -> String {
    // UTF-8 の文字列に 0 のバイトは出てこない。BOM があるか、0 が混ざっていれば UTF-16LE として読む
    // （先頭の数文字だけで決めると、日本語の名前が先に来たときに読み違えて「部屋が無い」と判断していた）
    let utf16 = b.starts_with(&[0xFF, 0xFE]) || (b.len() % 2 == 0 && b.contains(&0));
    if utf16 {
        let body = if b.starts_with(&[0xFF, 0xFE]) { &b[2..] } else { b };
        let u: Vec<u16> = body.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        return String::from_utf16_lossy(&u);
    }
    String::from_utf8_lossy(b).to_string()
}

pub struct Out {
    pub ok: bool,
    pub text: String,
}

pub fn run(mut c: Command, input: Option<&[u8]>) -> Result<Out, String> {
    c.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() });
    c.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = c.spawn().map_err(|e| crate::trf!("WSL を起動できませんでした（{e}）", "Couldn't start WSL ({e})"))?;
    if let Some(data) = input {
        if let Some(mut si) = child.stdin.take() {
            let _ = si.write_all(data);
        }
    }
    let o = child.wait_with_output().map_err(|e| crate::trf!("WSL の結果を読めませんでした（{e}）", "Couldn't read the result from WSL ({e})"))?;
    let mut text = decode(&o.stdout);
    let err = decode(&o.stderr);
    if !err.trim().is_empty() {
        text.push('\n');
        text.push_str(&err);
    }
    Ok(Out { ok: o.status.success(), text })
}

/// 標準出力を読む。決まった時間で終わらなければ、起動した物を止めて諦める。
fn read_within(mut c: Command, limit: Duration) -> Result<String, String> {
    c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = c.spawn().map_err(|e| crate::trf!("WSL を起動できませんでした（{e}）", "Couldn't start WSL ({e})"))?;
    let mut out = child.stdout.take().ok_or("WSL")?;
    let (done, text) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = std::io::Read::read_to_end(&mut out, &mut bytes);
        let _ = done.send(bytes);
    });
    let got = text.recv_timeout(limit);
    if got.is_err() {
        let _ = child.kill();
    }
    let _ = child.wait();
    got.map(|bytes| decode(&bytes)).map_err(|_| silence())
}

/// 待っても WSL が動かなかったときの文
pub fn silence() -> String {
    crate::ui_lang::tr(
        "WSL が返事をしません。少し待ってから、もう一度試してください。続くときは PC を再起動してください。",
        "WSL isn't responding. Wait a moment and try again. If this keeps happening, restart your PC.",
    )
}

/// 利用者の WSL の1つ
#[derive(Debug, Clone, PartialEq)]
pub struct Distro {
    pub name: String,
    pub default: bool,
}

/// `wsl -l -v` の一覧を読む。見出し・注意の文・壊れた行は、3つ目の欄が 1 か 2 でないので入らない。
pub fn parse_distros(text: &str) -> Vec<Distro> {
    text.trim_start_matches('\u{feff}')
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            let (default, line) = match line.strip_prefix('*') {
                Some(rest) => (true, rest.trim()),
                None => (false, line),
            };
            // 名前には空白が入ることがある。欄どうしは空白2つ以上で離れている
            let mut cells = line.split("  ").map(str::trim).filter(|s| !s.is_empty());
            let (name, _state, version) = (cells.next()?, cells.next()?, cells.next()?);
            (matches!(version, "1" | "2") && valid_name(name)).then(|| Distro { name: name.into(), default })
        })
        .collect()
}

/// wsl.exe に渡してよい名前か。空白は間にだけ入ってよい。「-」で始まる名前は引数と読まれるので通さない。
pub fn valid_name(name: &str) -> bool {
    let word = |c: char| c.is_alphanumeric() || matches!(c, '_' | '.' | '-');
    !matches!(name, "." | "..")
        && !name.starts_with('-')
        && name.chars().all(|c| word(c) || c == ' ')
        && name.chars().next().is_some_and(word)
        && name.chars().last().is_some_and(word)
}

/// 利用者が中で道具を使う物ではない（部屋と、Docker が自分のために入れた物）
fn reserved(name: &str, room: &str) -> bool {
    name.eq_ignore_ascii_case(room) || name.to_lowercase().starts_with("docker-desktop")
}

fn users(list: Vec<Distro>, room: &str) -> Vec<Distro> {
    list.into_iter().filter(|d| !reserved(&d.name, room)).collect()
}

/// 既定が利用者の物ならそれ、違えば先頭。1つも無ければ None
fn pick(list: Vec<Distro>, room: &str) -> Option<String> {
    let mut users = users(list, room);
    let at = users.iter().position(|d| d.default).unwrap_or(0);
    (!users.is_empty()).then(|| users.swap_remove(at).name)
}

/// 一覧を読むだけなので、止まっている WSL は起こさない（ふだんは1秒かからない）。
/// WSL 自体が固まると返ってこないので、設定の画面と会話の開始が待ち続けないよう時間を区切る。
fn installed() -> Result<Vec<Distro>, String> {
    let mut c = wsl();
    c.args(["-l", "-v"]);
    // 1つも入っていないときも失敗で返るので、終了コードは見ない
    Ok(parse_distros(&read_within(c, Duration::from_secs(20))?))
}

/// 利用者の WSL の名前。部屋では動かさない。
pub fn user_distro() -> Result<String, String> {
    pick(installed()?, &crate::vm::room_name()).ok_or_else(|| {
        crate::ui_lang::tr(
            "WSL に Ubuntu などが入っていません。PowerShell で wsl --install を実行し、PC を再起動してから使ってください。",
            "No Linux distribution such as Ubuntu is installed in WSL. Run wsl --install in PowerShell, restart your PC, and try again.",
        )
    })
}

/// 画面から、WSL の中で動く道具（ターミナルの Muse など）を起動する直前に聞く
#[tauri::command]
pub async fn wsl_user_distro() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(user_distro).await.map_err(|e| e.to_string())?
}

// ---------- 会話の画面の Codex を、利用者の WSL で動かす ----------

/// 設定の画面に出す、利用者の WSL の名前
#[tauri::command]
pub async fn wsl_distros() -> Result<Vec<String>, String> {
    let list = tauri::async_runtime::spawn_blocking(installed).await.map_err(|e| e.to_string())??;
    Ok(users(list, &crate::vm::room_name()).into_iter().map(|d| d.name).collect())
}

/// 選んだ名前で動かしてよいか。Codex 以外・部屋・消えた WSL・変な名前は断る（黙って PC で動かさない）。
fn placed(provider: &str, name: &str, list: Vec<Distro>, room: &str) -> Result<(), String> {
    if provider == "codex" && users(list, room).iter().any(|d| d.name == name) {
        return Ok(());
    }
    Err(crate::trf!("「{name}」が WSL に見つかりません。設定の「Codex を動かす場所」で選び直してください。", "\"{name}\" wasn't found in WSL. Choose again in Settings under Where Codex runs."))
}

pub async fn check_place(provider: &str, name: &str) -> Result<(), String> {
    let list = tauri::async_runtime::spawn_blocking(installed).await.map_err(|e| e.to_string())??;
    placed(provider, name, list, &crate::vm::room_name())
}

const MISSING: &str = "CODEX_WSL_MISSING";
const FOLDER: &str = "CODEX_WSL_FOLDER";
/// この行より前は、利用者の .profile が出した文字。一覧や版を読むときに混ぜない。
pub(crate) const START: &str = "CODEX_WSL_START";

/// WSL の中で Codex を見つけて起動する決まった台本。利用者の文字は混ぜず、引数と標準入力だけで渡す。
/// - 環境変数の鍵を外す（気づかず従量課金になるのを防ぐ）
/// - PATH には Windows の Codex（/mnt/c/…/npm/codex）も入っているので、Linux の物だけを使う
/// - nvm は .bashrc で PATH に足すので、ここ（対話でない bash）には届かない。置き場を直接見る。
///   ふだん使っている物に合わせて既定の版を先に、無ければ新しい版から見る（別名は lts/* → lts/jod → v22… とたどる）
/// - 起動できない理由は、Codex の出力と同じ形の1行で返す（reason が文に直す）
const CODEX: &str = r#"unset OPENAI_API_KEY CODEX_API_KEY
fail() { printf '{"type":"error","message":"%s"}\n' "$1"; exit "$2"; }
if [ -n "$1" ]; then d=$(wslpath -u "$1") && cd -- "$d" || fail CODEX_WSL_FOLDER 97; fi
shift
n=$#
for a; do
  case $a in --image=*) a="--image=$(wslpath -u "${a#--image=}")" || fail CODEX_WSL_FOLDER 97;; esac
  set -- "$@" "$a"
done
shift "$n"
nvm_codex() {
  v=$(cat "$HOME/.nvm/alias/default" 2>/dev/null)
  for _ in 1 2 3; do [ -f "$HOME/.nvm/alias/$v" ] && v=$(cat "$HOME/.nvm/alias/$v"); done
  v=${v#v}
  all=$(printf '%s\n' "$HOME"/.nvm/versions/node/*/bin/codex | sort -rV)
  while IFS= read -r c; do
    case $c in */node/v"$v"/bin/codex|*/node/v"$v".*/bin/codex) printf '%s\n' "$c";; esac
  done <<< "$all"
  printf '%s\n' "$all"
}
while IFS= read -r c <&3; do
  [ -f "$c" ] && [ -x "$c" ] || continue
  case $(readlink -f -- "$c") in ''|/mnt/*|*.exe) continue;; esac
  PATH="${c%/*}:$PATH"
  echo CODEX_WSL_START
  exec "$c" "$@" 3<&-
done 3< <(type -aP codex; printf '%s\n' "$HOME/.local/bin/codex"; nvm_codex)
fail CODEX_WSL_MISSING 98
"#;

/// 手で動かす試験が、偽の Codex を置いた WSL の中のフォルダを HOME にする
#[cfg(test)]
pub(crate) static TEST_HOME: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// 1回の依頼で動いた物に付ける印の名前。子と孫は環境変数として受け継ぐ。
const TURN: &str = "UNICREW_WSL_TURN";

pub fn new_turn() -> Result<String, String> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// 同じ印の物が無くなるまで終える。名前では探さない。
/// 終える間に増えることがあるので、1つも見つからなくなるまで繰り返す（残れば 1 で終わる）。
const END: &str = r#"for _ in 1 2 3 4 5 6; do
  left=
  for p in /proc/[0-9]*; do
    grep -qzxF -e "$1=$2" "$p/environ" 2>/dev/null || continue
    left=1
    kill -9 "${p#/proc/}" 2>/dev/null
  done
  [ "$left" ] || exit 0
  sleep 0.1
done
exit 1
"#;

/// WSL で動かした依頼。止めるときに、WSL の中に残る物も終える。
#[derive(Clone)]
pub struct Turn {
    pub distro: String,
    pub mark: String,
    /// WSL の中で Codex が動き出した。まだなら、WSL が起きている途中。
    pub started: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl Turn {
    pub fn new(distro: &str) -> Result<Self, String> {
        Ok(Self { distro: distro.to_owned(), mark: new_turn()?, started: Default::default() })
    }

    /// 動き出す前に止めたなら、WSL が起きるのを待たずに止まったことにする。待つと数十秒、次の依頼を始められない。
    /// 起きた後に動き出すことがあるので、後始末は裏で必ずする（依頼の文は、もう渡らない）。
    pub async fn end(&self) -> std::io::Result<()> {
        if self.started.load(std::sync::atomic::Ordering::Acquire) {
            return end_turn(&self.distro, &self.mark).await;
        }
        let (distro, mark) = (self.distro.clone(), self.mark.clone());
        tokio::spawn(async move {
            if let Err(error) = end_turn(&distro, &mark).await {
                eprintln!("[unicrew/codex] WSL の中の後始末を確かめられませんでした: {error}");
            }
        });
        Ok(())
    }

    /// アプリが終わるとき。WSL の中の後始末だけを始めて、待たない（アプリが終わっても最後まで動く）。
    pub fn leave(&self) {
        if self.started.load(std::sync::atomic::Ordering::Acquire) {
            let _ = end_command(&self.distro, &self.mark).spawn();
        }
    }
}

fn end_command(distro: &str, turn: &str) -> Command {
    let mut c = wsl();
    c.args(["-d", distro, "-e", "bash", "-c", END, "unicrew", TURN, turn]);
    c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    c
}

/// 止めた依頼の物だけを、WSL の中でも終える。
/// wsl.exe を止めても、別の集まり（setsid・nohup）で動いた物は WSL の中に残る（2026-12 実測）。
pub async fn end_turn(distro: &str, turn: &str) -> std::io::Result<()> {
    let mut c: tokio::process::Command = end_command(distro, turn).into();
    c.kill_on_drop(true);
    let ended = tokio::time::timeout(WAKE, c.status()).await.map_err(|_| std::io::ErrorKind::TimedOut)??;
    ended.success().then_some(()).ok_or_else(|| std::io::Error::other("WSL の中に終わらない処理があります"))
}

/// WSL の中で Codex を動かす命令。`--` はシェルが `$` などを展開するので使わない。
/// `turn` は、止めるときに見分ける印。版や一覧を読むだけのときは付けない。
pub fn codex_command(distro: &str, workspace: Option<&str>, args: &[String], turn: Option<&str>) -> tokio::process::Command {
    // wsl.exe は「\」を特別な文字として読むことがあるので、Windows の場所は「/」で渡す
    let slashes = |s: &str| s.replace('\\', "/");
    let mut c = wsl();
    c.args(["-d", distro, "-e"]);
    #[cfg(test)]
    if let Some(home) = TEST_HOME.lock().unwrap().as_deref() {
        c.args(["env", &format!("HOME={home}")]);
    }
    if let Some(turn) = turn {
        c.args(["env", &format!("{TURN}={turn}")]);
    }
    c.args(["bash", "-lc", CODEX, "codex", &slashes(workspace.unwrap_or_default())]);
    c.args(args.iter().map(|a| if a.starts_with("--image=") { slashes(a) } else { a.clone() }));
    c.into()
}

/// 台本が返した理由を、画面に出す文に直す。ほかの文はそのまま返す。
pub fn reason(message: String) -> String {
    match message.as_str() {
        MISSING => crate::ui_lang::tr("WSL の中に Codex が見つかりません。設定の「Codex を動かす場所」で入れ方を確かめてください。", "Codex wasn't found in WSL. See how to install it in Settings under Where Codex runs."),
        FOLDER => crate::ui_lang::tr("WSL からこのフォルダを開けませんでした。設定の「Codex を動かす場所」を「この PC」に戻すと、このフォルダで使えます。", "Couldn't open this folder from WSL. To use this folder, set Where Codex runs back to This PC in Settings."),
        _ => message,
    }
}

/// 止まっている WSL は、起きるまで数十秒かかることがある（実測26〜50秒）。
pub const WAKE: Duration = Duration::from_secs(120);

/// コマンドの引数として渡せない作業場所・添付のパスを、同じ WSL 環境で変換する。
pub(crate) async fn linux_path(distro: &str, path: &str) -> Result<String, String> {
    let invalid = || crate::ui_lang::tr("WSL の中の場所を確認できませんでした。", "Could not resolve this path in WSL.");
    if !std::path::Path::new(path).is_absolute() || path.contains(['\r','\n','\0']) {
        return Err(invalid());
    }
    let mut cmd = tokio::process::Command::from(wsl());
    cmd.args(["-d", distro, "-e", "wslpath", "-u", &path.replace('\\', "/")])
        .stdin(Stdio::null()).kill_on_drop(true);
    let output = tokio::time::timeout(WAKE, cmd.output()).await
        .map_err(|_| silence())?.map_err(|_| invalid())?;
    let text = String::from_utf8(output.stdout).map_err(|_| invalid())?;
    let value = text.trim_end_matches(['\r', '\n']);
    if !output.status.success() || !value.starts_with('/') || value.contains(['\r','\n','\0']) {
        return Err(invalid());
    }
    Ok(value.to_string())
}

/// 版・一覧・ログインの確かめ。
async fn ask_codex(distro: &str, args: &[&str]) -> Result<std::process::Output, String> {
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    let mut c = codex_command(distro, None, &args, None);
    c.stdin(Stdio::null()).kill_on_drop(true);
    tokio::time::timeout(WAKE, c.output())
        .await
        .map_err(|_| "PROVIDER_STATUS_TIMEOUT".to_string())?
        .map_err(|e| e.to_string())
}

fn after_start(out: &[u8]) -> Option<&[u8]> {
    let mark = format!("{START}\n");
    out.windows(mark.len()).position(|w| w == mark.as_bytes()).map(|at| &out[at + mark.len()..])
}

/// WSL の中の Codex の出力。失敗したときは、見つからないか・それ以外かだけを分ける。
pub async fn codex_output(distro: &str, args: &[&str]) -> Result<Option<Vec<u8>>, String> {
    let out = ask_codex(distro, args).await?;
    if out.status.code() == Some(98) {
        return Err(reason(MISSING.into()));
    }
    Ok(after_start(&out.stdout).filter(|_| out.status.success()).map(<[u8]>::to_vec))
}

#[derive(Debug, serde::Serialize)]
pub struct CodexWslStatus {
    found: bool,
    version: Option<String>,
    login: &'static str,
}

/// 選んだ WSL の Codex の様子。WSL を起こすので、選んだときと、もう一度確かめるときだけ呼ぶ。
#[tauri::command]
pub async fn codex_wsl_status(distro: String) -> Result<CodexWslStatus, String> {
    check_place("codex", &distro).await?;
    let out = ask_codex(&distro, &["--version"]).await?;
    if out.status.code() == Some(98) {
        return Ok(CodexWslStatus { found: false, version: None, login: "unknown" });
    }
    let text = after_start(&out.stdout).filter(|_| out.status.success()).ok_or("CODEX_WSL_UNKNOWN")?;
    let version = crate::extract_semver(&String::from_utf8_lossy(text));
    // ログインの中身は読まない。終わり方だけを見る
    let login = match ask_codex(&distro, &["login", "status"]).await.map(|o| o.status.code()) {
        Ok(Some(0)) => "ok",
        Ok(Some(1)) => "no",
        _ => "unknown",
    };
    Ok(CodexWslStatus { found: true, version, login })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_has_reads_wsl_output() {
        assert!(list_has("Ubuntu\r\nUNICREW-AI\r\n", "UNICREW-AI"));
        assert!(list_has("\u{feff}unicrew-ai\n", "UNICREW-AI"));
        assert!(!list_has("Ubuntu\nUNICREW-AI-TEST\n", "UNICREW-AI"));
    }

    #[test]
    fn decode_reads_utf16() {
        let s: Vec<u8> = "Ubuntu\n".encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        assert_eq!(decode(&s), "Ubuntu\n");
        assert_eq!(decode("部屋".as_bytes()), "部屋");
        // 日本語の名前が先に来る UTF-16、BOM つき（監査5回目の再現条件）
        let j: Vec<u8> = "開発\r\nUNICREW-AI\r\n".encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        assert!(list_has(&decode(&j), "UNICREW-AI"));
        let mut bom = vec![0xFF, 0xFE];
        bom.extend("UNICREW-AI\n".encode_utf16().flat_map(|u| u.to_le_bytes()));
        assert!(list_has(&decode(&bom), "UNICREW-AI"));
    }

    const ROOM: &str = "UNICREW-AI";
    fn utf16(text: &str) -> Vec<u8> {
        [0xFF, 0xFE].into_iter().chain(text.encode_utf16().flat_map(|u| u.to_le_bytes())).collect()
    }
    fn chosen(text: &str) -> Option<String> {
        pick(parse_distros(text), ROOM)
    }

    #[test]
    fn distro_list_keeps_names_and_skips_other_lines() {
        let text = "  名前            状態           バージョン\r\n* Ubuntu          実行中         2\r\n  My Linux 2      Stopped         1\r\n  開発            Stopped         2\r\n  Broken          Stopped\r\n  Odd             Stopped         3\r\n\r\nwsl: 注意の文  があります  2つ\r\n";
        let got = parse_distros(&decode(&utf16(text)));
        let want = [("Ubuntu", true), ("My Linux 2", false), ("開発", false)].map(|(name, default)| Distro { name: name.into(), default });
        assert_eq!(got, want);
        assert!(parse_distros("Windows Subsystem for Linux has no installed distributions.\n").is_empty());
    }

    #[test]
    fn names_that_could_be_read_as_options_or_paths_are_refused() {
        for ok in ["Ubuntu-22.04", "My Linux", "開発", "a"] {
            assert!(valid_name(ok), "{ok}");
        }
        for bad in ["", ".", "..", "-e", "--shutdown", " a", "a ", "a/b", "a\\b", "a;b", "a\nb", "a\tb", "a!"] {
            assert!(!valid_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn the_ai_room_is_never_chosen() {
        // 部屋だけの PC では、部屋が既定になる
        assert_eq!(chosen("* UNICREW-AI      Stopped   2\n"), None);
        assert_eq!(chosen("* unicrew-ai      Running   2\n  docker-desktop      Running   2\n  Docker-Desktop-data   Stopped   2\n"), None);
        assert_eq!(chosen("* UNICREW-AI      Stopped   2\n  Debian      Stopped   2\n  Ubuntu      Stopped   2\n").as_deref(), Some("Debian"));
        assert_eq!(chosen("  Debian      Stopped   2\n* Ubuntu      Stopped   2\n").as_deref(), Some("Ubuntu"));
        assert_eq!(chosen(""), None);
    }

    #[test]
    fn codex_place_refuses_other_agents_the_room_and_gone_names() {
        let list = || parse_distros("* UNICREW-AI      Stopped   2\n  Ubuntu      Stopped   2\n  docker-desktop      Running   2\n");
        assert!(placed("codex", "Ubuntu", list(), ROOM).is_ok());
        for (provider, name) in [("claude", "Ubuntu"), ("codex-acp", "Ubuntu"), ("codex", "UNICREW-AI"), ("codex", "unicrew-ai"),
            ("codex", "docker-desktop"), ("codex", "Debian"), ("codex", ""), ("codex", "-e")] {
            assert!(placed(provider, name, list(), ROOM).is_err(), "{provider} {name}");
        }
    }

    #[test]
    fn codex_arguments_stay_separate_and_never_enter_the_script() {
        let text = "改行\n\"引用\" $(id) `id` $HOME \\ 終わり";
        let shown = |turn| -> Vec<String> {
            let cmd = codex_command("My Linux", Some("D:\\仕事 $(x)\\a"), &["exec".into(), "--image=C:\\a b.png".into(), text.into()], turn);
            cmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect()
        };
        let args = shown(None);
        assert_eq!(args, ["-d", "My Linux", "-e", "bash", "-lc", CODEX, "codex", "D:/仕事 $(x)/a", "exec", "--image=C:/a b.png", text]);
        let marked = shown(Some("a1"));
        assert_eq!(marked[..5], ["-d", "My Linux", "-e", "env", "UNICREW_WSL_TURN=a1"]);
        assert_eq!(marked[5..], args[3..]);
        let (one, two) = (new_turn().unwrap(), new_turn().unwrap());
        assert!(one != two && one.len() == 32);
    }

    #[test]
    fn a_frozen_wsl_does_not_hold_the_caller_forever() {
        let command = |slow: bool| {
            #[cfg(windows)]
            let (mut c, args) = (silent("cmd.exe"), if slow { ["/c", "ping -n 30 127.0.0.1"] } else { ["/c", "echo * Ubuntu  Stopped  2"] });
            #[cfg(not(windows))]
            let (mut c, args) = (silent("sh"), if slow { ["-c", "exec sleep 30"] } else { ["-c", "echo '* Ubuntu  Stopped  2'"] });
            c.args(args);
            c
        };
        assert_eq!(parse_distros(&read_within(command(false), Duration::from_secs(20)).unwrap()).len(), 1);
        let at = std::time::Instant::now();
        assert!(read_within(command(true), Duration::from_millis(300)).unwrap_err().contains("WSL"));
        assert!(at.elapsed() < Duration::from_secs(10), "{:?}", at.elapsed());
    }

    #[test]
    fn only_the_text_after_the_start_mark_is_read() {
        assert_eq!(after_start("banner {}\nCODEX_WSL_START\n{\"models\":[]}".as_bytes()), Some(&b"{\"models\":[]}"[..]));
        assert_eq!(after_start(b"banner 1.2.3\n"), None);
    }

    /// 台本を本物の bash で動かす。Windows では手で動かす（WSL を起こすため）。
    /// 偽の Codex と、Linux 側にしか無い wslpath・readlink の偽物を、空白のあるフォルダに置く。
    #[cfg(any(unix, windows))]
    #[test]
    #[cfg_attr(windows, ignore = "WSL の中の bash で動かす")]
    fn codex_script_picks_the_linux_codex_and_reports_why_it_cannot_start() {
        const HARNESS: &str = r#"script=$1
T=$(mktemp -d); export T HOME="$T/home dir"
mkdir -p "$HOME" "$T/stub" "$T/win" "$T/exe" "$T/linux" "$T/work \$(x) 日本"
fake() { mkdir -p "${1%/*}"; { echo '#!/bin/bash'; echo "echo $2"; cat "$T/body"; } > "$1"; chmod +x "$1"; }
cat > "$T/body" <<'E'
echo "in $PWD"; echo "keys [$OPENAI_API_KEY$CODEX_API_KEY]"; n=$(command -v node); echo "node ${n#/usr/bin/node}"
printf '<%s>' "$@"; echo; cat
E
cat > "$T/stub/readlink" <<'E'
#!/bin/bash
case $3 in "$T/win/codex") echo /mnt/c/npm/codex;; "$T/exe/codex") echo /opt/codex.exe;; *) echo "$3";; esac
E
cat > "$T/stub/wslpath" <<'E'
#!/bin/bash
case $2 in C:/*) echo "$T/${2#C:/}";; *) exit 1;; esac
E
chmod +x "$T/stub/"*
fake "$T/win/codex" windows; fake "$T/exe/codex" windows-exe; fake "$T/linux/codex" linux
echo 'echo banner; PATH="$T/stub:$T/win:$T/exe:$EXTRA/usr/bin:/bin"' > "$HOME/.profile"
run() { echo "== $1"; shift; OPENAI_API_KEY=a CODEX_API_KEY=b bash -lc "$script" codex "$@" <<< "本文"; echo "exit $?"; }
{
EXTRA="$T/linux:" run path 'C:/work $(x) 日本' exec '--image=C:/a b.png' $'改行\n"y" `id` $HOME' ''
EXTRA="$T/linux:" run folder 'W:/gone' exec
EXTRA="$T/linux:" run image '' exec '--image=W:/gone.png'
export EXTRA=
run missing ''
fake "$HOME/.nvm/versions/node/v1/bin/codex" nvm; fake "$HOME/.nvm/versions/node/v1/bin/node" node
run nvm ''
fake "$HOME/.nvm/versions/node/v9.1.0/bin/codex" nvm9; fake "$HOME/.nvm/versions/node/v18.2.0/bin/codex" nvm18
fake "$HOME/.nvm/versions/node/v22.3.0/bin/codex" nvm22; fake "$HOME/.nvm/versions/node/v22.11.0/bin/codex" nvm22.11
pick() { echo "pick $(OPENAI_API_KEY= bash -lc "$script" codex '' < /dev/null | sed -n 3p)"; }
pick
mkdir -p "$HOME/.nvm/alias/lts"
for a in v18.2.0 22 9 'lts/*' node gone; do echo "$a" > "$HOME/.nvm/alias/default"; echo lts/jod > "$HOME/.nvm/alias/lts/*"; echo v22.3.0 > "$HOME/.nvm/alias/lts/jod"; pick; done
fake "$HOME/.local/bin/codex" local
run local ''
} 2>&1 | sed "s#$T#T#g" | grep -v "^in $PWD"
rm -rf "$T""#;
        #[cfg(windows)]
        let mut bash = {
            let mut c = wsl();
            c.args(["-d", &user_distro().unwrap(), "-e", "bash"]);
            c
        };
        #[cfg(unix)]
        let mut bash = Command::new("bash");
        bash.args(["-c", HARNESS, "harness", CODEX]);
        let got = run(bash, None).unwrap().text;
        let want = [
            "== path", "banner", "CODEX_WSL_START", "linux", "in T/work $(x) 日本", "keys []", "node ",
            "<exec><--image=T/a b.png><改行", "\"y\" `id` $HOME><>", "本文", "exit 0",
            "== folder", "banner", r#"{"type":"error","message":"CODEX_WSL_FOLDER"}"#, "exit 97",
            "== image", "banner", r#"{"type":"error","message":"CODEX_WSL_FOLDER"}"#, "exit 97",
            "== missing", "banner", r#"{"type":"error","message":"CODEX_WSL_MISSING"}"#, "exit 98",
            "== nvm", "banner", "CODEX_WSL_START", "nvm", "keys []", "node T/home dir/.nvm/versions/node/v1/bin/node", "<>", "本文", "exit 0",
            "pick nvm22.11", "pick nvm18", "pick nvm22.11", "pick nvm9", "pick nvm22", "pick nvm22.11", "pick nvm22.11",
            "== local", "banner", "CODEX_WSL_START", "local", "keys []", "node ", "<>", "本文", "exit 0",
        ];
        // 空の行より後は、wsl.exe 自身の知らせ
        assert_eq!(got.lines().take_while(|l| !l.is_empty()).map(str::trim_end).collect::<Vec<_>>(), want.map(str::trim_end));
    }

    /// 手で動かす：アプリが終わるときの後始末が、別の集まりで動く物まで終える
    #[cfg(windows)]
    #[test]
    #[ignore = "WSL の中の bash で動かす"]
    fn leaving_ends_what_stays_inside_wsl() {
        let turn = Turn::new(&user_distro().unwrap()).unwrap();
        let inside = |args: &[&str]| {
            let mut c = wsl();
            c.args(["-d", &turn.distro, "-e"]).args(args);
            run(c, None).unwrap().text
        };
        let mark = format!("{TURN}={}", turn.mark);
        let pid = inside(&["env", &mark, "bash", "-c", "setsid sleep 60 > /dev/null 2>&1 & echo $!; sleep 0.5"]);
        let pid = pid.lines().next().unwrap().trim().to_owned();
        let alive = || inside(&["bash", "-c", &format!("kill -0 {pid} 2>/dev/null && echo alive")]).starts_with("alive");
        assert!(alive());
        turn.leave();
        std::thread::sleep(Duration::from_secs(2));
        assert!(alive(), "動き出す前の依頼には何もしない");
        turn.started.store(true, std::sync::atomic::Ordering::Release);
        turn.leave();
        assert!((0..40).any(|_| { std::thread::sleep(Duration::from_millis(250)); !alive() }));
    }

    /// 手で動かす：この PC の WSL の Codex を見る（依頼は送らない。ログインの中身は読まない）
    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "WSL の中に Codex がある PC だけ"]
    async fn looks_at_codex_in_the_users_wsl() {
        let distro = user_distro().unwrap();
        let at = std::time::Instant::now();
        println!("{:?} {:?}", codex_wsl_status(distro.clone()).await.unwrap(), at.elapsed());
        match crate::model_catalog::read("codex", None, Some(&distro)).await {
            Ok(list) => println!("{} {:?}", serde_json::to_string(&list).unwrap(), at.elapsed()),
            Err(e) => println!("catalog {e}"),
        }
    }
}
