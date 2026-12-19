//! Windowsの、本人がここで開いたAndroidの見本に限る。実端末と接続済みの別の端末は列挙しない。
//! T3 Code 64fe9a63 apps/server/src/device/DeviceHubOperations.ts の仮想端末の列挙・重複除外を移植。
//! Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
use serde::{Deserialize, Serialize};

const UNAVAILABLE: &str = "ANDROID_UNAVAILABLE";
const INVALID: &str = "ANDROID_INVALID";
const MISSING: &str = "ANDROID_MISSING";
const BUSY: &str = "ANDROID_BUSY";
const CHANGED: &str = "ANDROID_CHANGED";
const FAILED: &str = "ANDROID_FAILED";
const STARTING: &str = "ANDROID_STARTING";

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Action {
    Home {},
    Back {},
    Up {},
    Down {},
    Left {},
    Right {},
    Tap {
        x: u16,
        y: u16,
    },
    Swipe {
        x: u16,
        y: u16,
        to_x: u16,
        to_y: u16,
    },
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Request {
    List {},
    Open {
        name: String,
    },
    Check {
        session: String,
    },
    Capture {
        session: String,
        version: u32,
    },
    Close {
        session: String,
        version: u32,
    },
    Apply {
        session: String,
        version: u32,
        action: Action,
    },
}

#[derive(Serialize, Clone, PartialEq, Debug)]
pub(crate) struct Target {
    name: String,
    session: String,
    version: u32,
}

#[derive(Serialize, Default)]
pub(crate) struct Reply {
    devices: Vec<String>,
    current: Option<Target>,
    #[serde(skip_serializing_if = "Option::is_none")]
    picture: Option<String>,
}

#[tauri::command]
pub(crate) async fn android_preview(
    window: tauri::WebviewWindow,
    request: Request,
) -> Result<Reply, String> {
    if window.label() != "main" {
        return Err(UNAVAILABLE.into());
    }
    #[cfg(not(windows))]
    {
        let _ = request;
        Err(UNAVAILABLE.into())
    }
    #[cfg(windows)]
    native::handle(request).await.map_err(str::to_string)
}

#[cfg(any(windows, test))]
mod native {
    use super::*;
    use std::path::{Path, PathBuf};

    // 起動した見本ごとに印を発行。端末の名前や番号が同じでも再利用しない。
    const PORT: u16 = 5584;
    const MARK: &str = "qemu.unicrew.preview";

    fn valid_name(name: &str) -> bool {
        (1..=96).contains(&name.len())
            && name.as_bytes()[0].is_ascii_alphanumeric()
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            && !name.contains("..")
    }

    fn list(output: &str) -> Vec<String> {
        let mut names = Vec::new();
        for name in output.lines().map(str::trim).filter(|s| valid_name(s)) {
            if !names.iter().any(|n| n == name) {
                names.push(name.to_owned());
            }
            if names.len() >= 100 {
                break;
            }
        }
        names
    }

    #[derive(Debug)]
    struct Tools {
        emulator: PathBuf,
        adb: PathBuf,
    }

    fn find(root: &Path) -> Option<Tools> {
        if !root.is_absolute() {
            return None;
        }
        let emulator = root.join("emulator").join("emulator.exe");
        let adb = root.join("platform-tools").join("adb.exe");
        (emulator.is_file() && adb.is_file()).then_some(Tools { emulator, adb })
    }

    fn launch(target: &Target, devices: &[String]) -> Result<Vec<String>, &'static str> {
        if !valid_name(&target.name) || !devices.contains(&target.name) {
            return Err(INVALID);
        }
        let tag = format!("{MARK}={}", target.session);
        Ok([
            "-avd",
            &target.name,
            "-port",
            &PORT.to_string(),
            "-prop",
            &tag,
            "-read-only",
            "-no-snapshot",
            "-no-audio",
            "-camera-back",
            "none",
            "-camera-front",
            "none",
        ]
        .into_iter()
        .map(String::from)
        .collect())
    }

    fn confirm(
        target: &Target,
        session: &str,
        version: u32,
        actual: &str,
    ) -> Result<(), &'static str> {
        if target.session != session || target.version != version {
            return Err(CHANGED);
        }
        if actual.trim().is_empty() {
            return Err(STARTING);
        }
        if actual.trim() != session {
            return Err(CHANGED);
        }
        Ok(())
    }

    // 座標は画面左上を原点とするピクセル。文字入力・任意のコマンド・URLは受け付けない。
    fn arguments(action: Action) -> Result<Vec<String>, &'static str> {
        let key = match action {
            Action::Home {} => "KEYCODE_HOME",
            Action::Back {} => "KEYCODE_BACK",
            Action::Up {} => "KEYCODE_DPAD_UP",
            Action::Down {} => "KEYCODE_DPAD_DOWN",
            Action::Left {} => "KEYCODE_DPAD_LEFT",
            Action::Right {} => "KEYCODE_DPAD_RIGHT",
            Action::Tap { x, y } => {
                if x >= 8192 || y >= 8192 {
                    return Err(INVALID);
                }
                return Ok(vec!["tap".into(), x.to_string(), y.to_string()]);
            }
            Action::Swipe { x, y, to_x, to_y } => {
                if [x, y, to_x, to_y].iter().any(|&n| n >= 8192) || (x, y) == (to_x, to_y) {
                    return Err(INVALID);
                }
                return Ok(vec![
                    "swipe".into(),
                    x.to_string(),
                    y.to_string(),
                    to_x.to_string(),
                    to_y.to_string(),
                    "350".into(),
                ]);
            }
        };
        Ok(vec!["keyevent".into(), key.into()])
    }

    // 最後の照合と操作を同じ接続で行う。照合後に別の見本が同じ番号になっても押さない。
    fn same_boot(target: &Target, operation: &[&'static str]) -> Result<Vec<String>, &'static str> {
        if !(4..=40).contains(&target.session.len())
            || !target.session.starts_with("uc")
            || !target.session.as_bytes()[2..]
                .iter()
                .all(u8::is_ascii_hexdigit)
        {
            return Err(CHANGED);
        }
        let mut words = vec![
            "[".into(),
            format!("\"$(getprop {MARK})\""),
            "=".into(),
            target.session.clone(),
            "]".into(),
            "&&".into(),
        ];
        words.extend(operation.iter().map(|s| s.to_string()));
        Ok(words)
    }

    fn checked_input(target: &Target, action: Action) -> Result<Vec<String>, &'static str> {
        let mut words = same_boot(target, &["input"])?;
        words.extend(arguments(action)?);
        Ok(words)
    }

    fn screenshot(bytes: &[u8]) -> Result<String, &'static str> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use image::{codecs::jpeg::JpegEncoder, ImageFormat, ImageReader};
        if bytes.is_empty() || bytes.len() > 8_000_000 {
            return Err(FAILED);
        }
        let (w, h) = ImageReader::with_format(std::io::Cursor::new(bytes), ImageFormat::Png)
            .into_dimensions()
            .map_err(|_| FAILED)?;
        if w == 0 || h == 0 || w > 8192 || h > 8192 || w as u64 * h as u64 > 16_000_000 {
            return Err(FAILED);
        }
        let raw =
            image::load_from_memory_with_format(bytes, ImageFormat::Png).map_err(|_| FAILED)?;
        let small = raw.thumbnail(1400.min(w), 1400.min(h)).to_rgb8();
        let mut data = Vec::new();
        JpegEncoder::new_with_quality(&mut data, 90)
            .encode_image(&small)
            .map_err(|_| FAILED)?;
        Ok(STANDARD.encode(data))
    }

    #[cfg(windows)]
    use {std::process::Stdio, tokio::process::Command};

    #[cfg(windows)]
    struct Opened {
        target: Target,
        tools: Tools,
        child: tokio::process::Child,
    }

    #[cfg(windows)]
    static OPENED: tokio::sync::Mutex<Option<Opened>> = tokio::sync::Mutex::const_new(None);

    #[cfg(windows)]
    fn locate() -> Result<Tools, &'static str> {
        use std::env::var_os;
        let dirs = [
            var_os("ANDROID_HOME").map(PathBuf::from),
            var_os("ANDROID_SDK_ROOT").map(PathBuf::from),
            var_os("LOCALAPPDATA").map(|d| Path::new(&d).join("Android").join("Sdk")),
        ];
        // SDKの固定の場所だけを使う。会話で選んだ作業フォルダやPATHからは探さない。
        dirs.into_iter()
            .flatten()
            .filter(|root| {
                matches!(root.components().next(), Some(std::path::Component::Prefix(p))
                if matches!(p.kind(), std::path::Prefix::Disk(_)))
            })
            .find_map(|root| find(&root))
            .ok_or(MISSING)
    }

    #[cfg(windows)]
    fn program(path: &Path) -> Command {
        let mut cmd = Command::new(path);
        if let Some(dir) = path.parent() {
            cmd.current_dir(dir);
        }
        cmd.creation_flags(crate::CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .env_remove("ADB_SERVER_SOCKET")
            .env_remove("ANDROID_SERIAL")
            .env_remove("ANDROID_ADB_SERVER_ADDRESS")
            .env_remove("ANDROID_ADB_SERVER_PORT")
            .env_remove("ADB_SERVER_PORT");
        cmd
    }

    #[cfg(windows)]
    async fn read_bytes(mut cmd: Command, limit: usize) -> Result<Vec<u8>, &'static str> {
        use tokio::{
            io::AsyncReadExt,
            time::{timeout, Duration},
        };
        let mut child = cmd
            .kill_on_drop(true)
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|_| FAILED)?;
        let out = child.stdout.take().ok_or(FAILED)?;
        timeout(Duration::from_secs(8), async {
            let mut data = Vec::new();
            out.take((limit + 1) as u64)
                .read_to_end(&mut data)
                .await
                .map_err(|_| FAILED)?;
            if data.len() > limit || !child.wait().await.map_err(|_| FAILED)?.success() {
                return Err(FAILED);
            }
            Ok(data)
        })
        .await
        .map_err(|_| FAILED)?
    }

    #[cfg(windows)]
    async fn output(cmd: Command) -> Result<String, &'static str> {
        String::from_utf8(read_bytes(cmd, 65536).await?).map_err(|_| FAILED)
    }

    #[cfg(windows)]
    async fn devices(tools: &Tools) -> Result<Vec<String>, &'static str> {
        let mut cmd = program(&tools.emulator);
        cmd.arg("-list-avds");
        output(cmd).await.map(|s| list(&s))
    }

    #[cfg(windows)]
    fn adb(tools: &Tools) -> Command {
        adb_command(tools, "shell")
    }

    #[cfg(windows)]
    fn adb_command(tools: &Tools, operation: &'static str) -> Command {
        let mut cmd = program(&tools.adb);
        cmd.args([
            "-H",
            "127.0.0.1",
            "-P",
            "5037",
            "-s",
            &format!("emulator-{PORT}"),
            operation,
        ]);
        cmd
    }

    #[cfg(windows)]
    async fn verify(page: &Opened, session: &str, version: u32) -> Result<(), &'static str> {
        if session != page.target.session || page.target.version != version {
            return Err(CHANGED);
        }
        let mut cmd = adb(&page.tools);
        cmd.args(["getprop", MARK]);
        let actual = output(cmd).await.map_err(|_| STARTING)?;
        confirm(&page.target, session, version, &actual)
    }

    #[cfg(windows)]
    fn open(tools: Tools, name: String, devices: &[String]) -> Result<Opened, &'static str> {
        use std::{net::TcpListener, time::SystemTime};
        let tag = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .map_err(|_| FAILED)?
            .as_nanos();
        let target = Target {
            name,
            session: format!("uc{:x}{:x}", std::process::id(), tag),
            version: 0,
        };
        let args = launch(&target, devices)?;
        // 既存の見本を閉じたりそこに接続したりせず、指定番号の組が空いている時だけ新規に開く。
        let pair = [PORT, PORT + 1].map(|n| TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, n)));
        if pair.iter().any(Result::is_err) {
            return Err(BUSY);
        }
        let mut cmd = program(&tools.emulator);
        cmd.args(args).stdout(Stdio::null());
        drop(pair);
        let child = cmd.spawn().map_err(|_| FAILED)?;
        Ok(Opened {
            tools,
            target,
            child,
        })
    }

    #[cfg(windows)]
    pub(super) async fn handle(request: Request) -> Result<Reply, &'static str> {
        let mut opened = OPENED.try_lock().map_err(|_| BUSY)?;
        if let Some(page) = opened.as_mut() {
            // ポートがまだ開いていなくても、起動の途中で同じ番号を二重に使わない。
            match page.child.try_wait().map_err(|_| FAILED)? {
                Some(exit) if !exit.success() => *opened = None,
                None if matches!(request, Request::Open { .. }) => return Err(BUSY),
                _ => {}
            }
        }
        match request {
            Request::List {} => {
                let names = devices(&locate()?).await?;
                return Ok(Reply {
                    devices: names,
                    current: opened.as_ref().map(|page| page.target.clone()),
                    picture: None,
                });
            }
            Request::Open { name } => {
                let tools = locate()?;
                let names = devices(&tools).await?;
                *opened = Some(open(tools, name, &names)?);
            }
            Request::Check { session } => {
                let page = opened.as_ref().ok_or(CHANGED)?;
                verify(page, &session, page.target.version).await?;
            }
            Request::Capture { session, version } => {
                let page = opened.as_ref().ok_or(CHANGED)?;
                verify(page, &session, version).await?;
                let mut cmd = adb_command(&page.tools, "exec-out");
                cmd.args(same_boot(&page.target, &["screencap", "-p"])?);
                let bytes = read_bytes(cmd, 8_000_000).await?;
                let picture = tokio::task::spawn_blocking(move || screenshot(&bytes))
                    .await
                    .map_err(|_| FAILED)??;
                verify(page, &session, version).await?;
                return Ok(Reply {
                    current: Some(page.target.clone()),
                    picture: Some(picture),
                    ..Default::default()
                });
            }
            Request::Close { session, version } => {
                let page = opened.as_mut().ok_or(CHANGED)?;
                verify(page, &session, version).await?;
                let mut cmd = adb(&page.tools);
                // 名前やポート番号だけで終了しない。同じ起動に対する通常の終了要求だけを送る。
                cmd.args(same_boot(&page.target, &["svc", "power", "shutdown"])?);
                page.target.version = version.checked_add(1).ok_or(CHANGED)?;
                let result = output(cmd).await?;
                if !result.trim().is_empty() {
                    return Err(FAILED);
                }
                *opened = None;
            }
            Request::Apply {
                session,
                version,
                action,
            } => {
                let page = opened.as_mut().ok_or(CHANGED)?;
                let args = checked_input(&page.target, action)?;
                verify(page, &session, version).await?;
                // 応答の行き違いで同じ操作をやり直さない。失敗時も直前の合図を使えなくする。
                page.target.version = version.checked_add(1).ok_or(CHANGED)?;
                let mut cmd = adb(&page.tools);
                cmd.args(args);
                output(cmd).await?;
            }
        }
        Ok(Reply {
            current: opened.as_ref().map(|page| page.target.clone()),
            ..Default::default()
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn target() -> Target {
            Target {
                name: "Pixel_8_API_34".into(),
                session: "uc4089fdd00a253c".into(),
                version: 1,
            }
        }

        #[test]
        fn only_avds_in_the_selected_sdk() {
            let temp = tempfile::tempdir().unwrap();
            let root = temp.path();
            assert!(find(root).is_none());
            for sub in ["emulator/emulator.exe", "platform-tools/adb.exe"] {
                let file = root.join(sub);
                std::fs::create_dir_all(file.parent().unwrap()).unwrap();
                std::fs::write(file, b"").unwrap();
            }
            assert_eq!(
                find(root).unwrap().emulator,
                root.join("emulator/emulator.exe")
            );
            assert_eq!(find(root).unwrap().adb, root.join("platform-tools/adb.exe"));
            assert!(find(Path::new(".")).is_none());
            let choices = list("Pixel_8_API_34\r\n Pixel_8_API_34 \n\n--help\nPixel_2.0-test\n C:/Tests \nINFO | emulator\n");
            assert_eq!(choices, vec!["Pixel_8_API_34", "Pixel_2.0-test"]);
            assert_eq!(
                list(&(0..133).map(|i| format!("a{i}\n")).collect::<String>()).len(),
                100
            );
        }

        #[test]
        fn use_one_exact_device_without_writing_back_or_opening_a_camera() {
            let goal = target();
            assert_eq!(launch(&goal, &["Pixel_8_API_340".into()]), Err(INVALID));
            for bad in [
                "-avd", "/file", "../dir", "a;test", "@user", "a b", "a|b", "a.b\n", "",
            ] {
                assert!(!valid_name(bad));
            }
            let flags = launch(&goal, &[goal.name.clone()]).unwrap();
            assert_eq!(
                flags,
                [
                    "-avd",
                    "Pixel_8_API_34",
                    "-port",
                    "5584",
                    "-prop",
                    "qemu.unicrew.preview=uc4089fdd00a253c",
                    "-read-only",
                    "-no-snapshot",
                    "-no-audio",
                    "-camera-back",
                    "none",
                    "-camera-front",
                    "none"
                ]
            );
        }

        #[test]
        fn an_old_receipt_a_different_device_and_an_unready_device_all_stop() {
            let goal = target();
            let id = goal.session.as_str();
            assert_eq!(confirm(&goal, id, 1, &format!("{id}\r\n")), Ok(()));
            assert_eq!(confirm(&goal, "another", 1, "another"), Err(CHANGED));
            assert_eq!(confirm(&goal, id, 2, id), Err(CHANGED));
            assert_eq!(confirm(&goal, id, 1, ""), Err(STARTING));
            assert_eq!(confirm(&goal, id, 1, &format!("{id}a")), Err(CHANGED));
            assert_eq!(confirm(&goal, id, 1, &format!("{id}\nother")), Err(CHANGED));
        }

        #[test]
        fn capture_and_close_are_bound_to_this_emulator() {
            let mut t = target();
            for args in [&["screencap", "-p"][..], &["svc", "power", "shutdown"][..]] {
                let words = same_boot(&t, args).unwrap();
                assert_eq!(words[3], t.session);
                assert_eq!(&words[6..], args);
            }
            t.session.clear();
            assert!(same_boot(&t, &["screencap", "-p"]).is_err());
            let mut image = std::io::Cursor::new(Vec::new());
            image::DynamicImage::new_rgb8(20, 30)
                .write_to(&mut image, image::ImageFormat::Png)
                .unwrap();
            assert!(screenshot(image.get_ref()).unwrap().starts_with("/9j/"));
            assert!(screenshot(b"unavailable").is_err());
        }

        #[test]
        fn all_steps_have_fixed_arguments_and_require_the_same_boot() {
            let goal = target();
            for (action, key) in [
                (Action::Home {}, "HOME"),
                (Action::Back {}, "BACK"),
                (Action::Up {}, "DPAD_UP"),
                (Action::Down {}, "DPAD_DOWN"),
                (Action::Left {}, "DPAD_LEFT"),
                (Action::Right {}, "DPAD_RIGHT"),
            ] {
                let words = checked_input(&goal, action).unwrap();
                assert_eq!(
                    &words[..7],
                    [
                        "[",
                        "\"$(getprop qemu.unicrew.preview)\"",
                        "=",
                        &goal.session,
                        "]",
                        "&&",
                        "input"
                    ]
                );
                assert_eq!(words[7], "keyevent");
                assert_eq!(words[8], format!("KEYCODE_{key}"));
            }
            let mut other = target();
            other.session = "uc1 test".into();
            assert_eq!(checked_input(&other, Action::Home {}), Err(CHANGED));
            assert_eq!(
                arguments(Action::Tap { x: 0, y: 83 }).unwrap(),
                ["tap", "0", "83"]
            );
            assert_eq!(arguments(Action::Tap { x: 31, y: 8192 }), Err(INVALID));
            assert_eq!(
                arguments(Action::Swipe {
                    x: 1,
                    y: 2,
                    to_x: 1,
                    to_y: 2
                }),
                Err(INVALID)
            );
            assert_eq!(
                arguments(Action::Swipe {
                    x: 1,
                    y: 2,
                    to_x: 3,
                    to_y: 4
                })
                .unwrap(),
                ["swipe", "1", "2", "3", "4", "350"]
            );
            assert!(serde_json::from_str::<Request>(r#"{"op":"list"}"#).is_ok());
            assert!(serde_json::from_str::<Request>(r#"{"op":"list","device":"other"}"#).is_err());
            assert!(serde_json::from_str::<Request>(r#"{"op":"apply","session":"uc1234","version":1,"action":{"kind":"tap","x":50,"y":290}}"#).is_ok());
            for bad in [
                r#"{"kind":"text","value":"anything"}"#,
                r#"{"kind":"home","args":[]}"#,
                r#"{"kind":"tap","x":-1,"y":0}"#,
                r#"{"kind":"tap","x":"1","y":0}"#,
                r#"{"kind":"swipe","x":1,"y":2,"to_x":3.1,"to_y":4}"#,
            ] {
                assert!(serde_json::from_str::<Action>(bad).is_err(), "{bad}");
            }
        }
    }
}
