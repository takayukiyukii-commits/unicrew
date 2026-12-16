//! Codex がこのターンに記録した利用枠だけを読む。ファイル名も本文も画面へ渡さない。
use super::types::NormalizedEvent;
use chrono::{DateTime, Local, NaiveDate, Utc};
use serde::Deserialize;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;

const MAX_TAIL: u64 = 512 * 1024;

#[derive(Deserialize)]
struct Record {
    timestamp: String,
    #[serde(rename = "type")]
    kind: String,
    payload: Payload,
}

#[derive(Deserialize)]
struct Payload {
    #[serde(rename = "type")]
    kind: String,
    rate_limits: Windows,
}

#[derive(Deserialize)]
struct Windows {
    limit_id: Option<String>,
    primary: Option<Window>,
    secondary: Option<Window>,
}

#[derive(Deserialize)]
struct Window {
    used_percent: Option<f64>,
    window_minutes: Option<u64>,
    resets_at: Option<u64>,
}

fn parse_tail(bytes: &[u8], session: &str, start: i64, now: i64) -> Vec<NormalizedEvent> {
    let mut found = Vec::with_capacity(2);
    for line in bytes.rsplit(|b| *b == b'\n') {
        let Ok(row) = serde_json::from_slice::<Record>(line) else {
            continue;
        };
        let limits = row.payload.rate_limits;
        if row.kind != "event_msg"
            || row.payload.kind != "token_count"
            || !matches!(limits.limit_id.as_deref(), None | Some("codex"))
        {
            continue;
        }
        let Ok(at) = DateTime::parse_from_rfc3339(&row.timestamp) else {
            continue;
        };
        let at = at.timestamp_millis();
        if at < start || at > now || at <= 0 {
            continue;
        }
        for item in [limits.primary, limits.secondary].into_iter().flatten() {
            let (Some(percent), Some(minutes), Some(reset)) =
                (item.used_percent, item.window_minutes, item.resets_at)
            else {
                continue;
            };
            let window = match minutes {
                300 => "five_hour",
                10080 => "seven_day",
                _ => continue,
            };
            if !(0.0..=100.0).contains(&percent) || reset <= now as u64 / 1000
                || reset > at as u64 / 1000 + (minutes + 1) * 60
                || found.iter().any(|ev| matches!(ev, NormalizedEvent::RateLimit { window: key, .. } if key == window)) {
                continue;
            }
            found.push(NormalizedEvent::RateLimit {
                session_id: session.to_owned(),
                window: window.to_owned(),
                utilization: percent / 100.0,
                resets_at: reset,
                source: Some("codex".to_owned()),
                observed_at: Some(at as u64),
            });
        }
        if found.len() == 2 {
            break;
        }
    }
    found
}

// 会話の開始日を UUID v7 から求める。旧形式の v4 は今日の分だけに限る。
fn started(thread: &str, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    if thread.len() != 36
        || !thread.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
        || !matches!(thread.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
    {
        return None;
    }
    match thread.as_bytes()[14] {
        b'7' => DateTime::from_timestamp_millis(
            i64::from_str_radix(&thread[..13].replace('-', ""), 16).ok()?,
        ),
        b'4' => Some(now),
        _ => None,
    }
}

fn ordinary(path: &Path, dir: bool) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    if dir {
        meta.is_dir()
    } else {
        meta.is_file()
    }
}

fn rollout(root: &Path, day: NaiveDate, id: &str) -> Option<PathBuf> {
    let mut dir = root.to_owned();
    for name in ["sessions", "%Y", "%m", "%d"] {
        dir.push(day.format(name).to_string());
        if !ordinary(&dir, true) {
            return None;
        }
    }
    let suffix = format!("-{id}.jsonl");
    let mut file = None;
    for entry in fs::read_dir(dir).ok()?.take(2048).flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.starts_with("rollout-") && name.ends_with(&suffix) && ordinary(&entry.path(), false)
        {
            if file.is_some() {
                return None;
            }
            file = Some(entry.path());
        }
    }
    file
}

fn read_tail(mut file: impl Read + Seek) -> std::io::Result<Vec<u8>> {
    let size = file.seek(SeekFrom::End(0))?;
    let offset = size.saturating_sub(MAX_TAIL);
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = Vec::new();
    file.take(size - offset).read_to_end(&mut bytes)?;
    // 途中から始まった行は、本文の一部を独立した記録と取り違えない。
    if offset > 0 {
        let skip = bytes
            .iter()
            .position(|b| *b == b'\n')
            .map_or(bytes.len(), |i| i + 1);
        bytes.drain(..skip);
    }
    Ok(bytes)
}

fn read(root: &Path, id: &str, session: &str, start: i64) -> Option<Vec<NormalizedEvent>> {
    let time = started(id, Utc::now())?;
    if !root.is_absolute()
        || root.to_string_lossy().starts_with(r"\\")
        || root.to_string_lossy().starts_with("//")
        || !root.ancestors().all(|p| ordinary(p, true))
    {
        return None;
    }
    let local = time.with_timezone(&Local).date_naive();
    let utc = time.date_naive();
    let path = rollout(root, local, id).or_else(|| {
        if local == utc {
            None
        } else {
            rollout(root, utc, id)
        }
    })?;
    let bytes = read_tail(File::open(path).ok()?).ok()?;
    Some(parse_tail(
        &bytes,
        session,
        start,
        Utc::now().timestamp_millis(),
    ))
}

pub(super) enum Turn {
    Waiting,
    Bound(String),
    Closed,
}

impl Turn {
    pub(super) fn new(subscription: bool) -> Self {
        if subscription {
            Self::Waiting
        } else {
            Self::Closed
        }
    }

    pub(super) fn bind(&mut self, announced: Option<&str>, saved: Option<&str>) {
        // 二重の開始通知や再開先との不一致があれば、この回の取得を見送る。
        *self = match (matches!(self, Self::Waiting), announced, saved) {
            (true, Some(id), Some(expected)) if id == expected => Self::Bound(id.to_owned()),
            _ => Self::Closed,
        }
    }

    pub(super) async fn finish(
        &mut self,
        session: &str,
        start: i64,
        sender: &tokio::sync::mpsc::UnboundedSender<NormalizedEvent>,
    ) {
        if let Self::Bound(id) = std::mem::replace(self, Self::Closed) {
            for limit in recent(session, id, start).await {
                if sender.send(limit).is_err() {
                    return;
                }
            }
        }
    }
}

fn read_after_flush(
    mut lookup: impl FnMut() -> Option<Vec<NormalizedEvent>>,
) -> Option<Vec<NormalizedEvent>> {
    // 途中の数字があっても、終了通知のすぐ後に最終的な枠が追記される場合がある。
    let first = lookup();
    std::thread::sleep(Duration::from_millis(60));
    lookup().or(first)
}

async fn recent(session: &str, id: String, start: i64) -> Vec<NormalizedEvent> {
    let session = session.to_owned();
    let task = tokio::task::spawn_blocking(move || {
        let root = match std::env::var_os("CODEX_HOME") {
            Some(path) => PathBuf::from(path),
            None => dirs::home_dir()?.join(".codex"),
        };
        read_after_flush(|| read(&root, &id, &session, start))
    });
    // 数字を取得できなくても会話の終了通知を長く待たせない。
    match tokio::time::timeout(Duration::from_millis(350), task).await {
        Ok(Ok(Some(rows))) => rows,
        Ok(Ok(None)) => Vec::new(),
        Ok(Err(_)) | Err(_) => {
            eprintln!("[unicrew/codex] 利用枠の確認を完了できませんでした");
            Vec::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Cursor;

    const START: i64 = 1_800_000_000_000;
    const ID: &str = "01a05ca9-f5bf-75a3-98c2-181a48ab50a0";

    fn sample(ms: i64) -> serde_json::Value {
        json!({
            "timestamp": DateTime::<Utc>::from_timestamp_millis(ms).unwrap().to_rfc3339(),
            "type":"event_msg",
            "payload": { "type":"token_count", "rate_limits": {
                "limit_id":"codex", "credits":{"balance":"do-not-copy"},
                "primary":{"used_percent":37.5,"window_minutes":10080,"resets_at":1800007200},
                "secondary":{"used_percent":100,"window_minutes":300,"resets_at":1800003600}
            }}
        })
    }

    #[test]
    fn binds_once_only_when_the_started_conversation_matches() {
        for (sub, saved) in [(false, Some(ID)), (true, Some("other")), (true, None)] {
            let mut turn = Turn::new(sub);
            turn.bind(Some(ID), saved);
            assert!(matches!(turn, Turn::Closed));
        }
        let mut turn = Turn::new(true);
        turn.bind(Some(ID), Some(ID));
        assert!(matches!(&turn,Turn::Bound(id) if id==ID));
        turn.bind(Some("other"), Some(ID));
        assert!(matches!(turn, Turn::Closed));
        turn.bind(Some(ID), Some(ID));
        assert!(matches!(turn, Turn::Closed));
    }

    #[test]
    fn delayed_write_reads_the_right_day_and_only_the_new_turn() {
        let root = tempfile::tempdir().unwrap();
        let time = Utc::now();
        let start = time.timestamp_millis();
        let day = started(ID, time).unwrap().date_naive();
        let dir = root
            .path()
            .join(day.format("sessions/%Y/%m/%d").to_string());
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("rollout-2026-01-02T03-04-05-{ID}.jsonl"));
        fs::write(&path, sample(start - 1).to_string()).unwrap();
        let mut calls = 0;
        let rows = read_after_flush(|| {
            calls += 1;
            if calls == 2 {
                let mut row = sample(start);
                row["payload"]["rate_limits"]["primary"]["resets_at"] =
                    json!(time.timestamp() + 120);
                row["payload"]["rate_limits"]["secondary"] = json!(null);
                fs::write(&path, row.to_string()).unwrap();
            }
            read(root.path(), ID, "test", start)
        })
        .unwrap();
        assert_eq!(calls, 2);
        assert_eq!(rows.len(), 1);
        assert!(
            matches!(&rows[0],NormalizedEvent::RateLimit {observed_at:Some(ms),..} if *ms==start as u64)
        );
    }

    #[test]
    fn final_sample_can_replace_an_intermediate_one() {
        let mut calls = 0;
        let rows = read_after_flush(|| {
            let mut row = sample(START + calls);
            row["payload"]["rate_limits"]["primary"]["used_percent"] =
                json!(if calls == 0 { 80 } else { 100 });
            calls += 1;
            Some(parse_tail(
                row.to_string().as_bytes(),
                "s",
                START,
                START + 100,
            ))
        })
        .unwrap();
        assert!(
            matches!(&rows[0], NormalizedEvent::RateLimit { utilization, .. } if *utilization == 1.0)
        );
    }

    #[test]
    fn latest_by_window_with_original_clock_and_no_extra_fields() {
        let mut newer = sample(START + 100);
        newer["payload"]["rate_limits"]["secondary"] = json!(null);
        newer["payload"]["rate_limits"]["primary"]["used_percent"] = json!(25);
        let bytes = format!("{}\n{}\npartial", sample(START), newer);
        let rows = parse_tail(bytes.as_bytes(), "test", START, START + 200);
        assert_eq!(rows.len(), 2);
        assert_eq!(
            serde_json::to_value(&rows[0]).unwrap(),
            json!({
                "session_id":"test","kind":"rate_limit","source":"codex","window":"seven_day",
                "observed_at":START+100,"resets_at":1800007200,"utilization":0.25
            })
        );
        assert!(
            matches!(&rows[1], NormalizedEvent::RateLimit {window,utilization, ..} if window=="five_hour" && *utilization==1.0)
        );
    }

    #[test]
    fn ignores_unrelated_stale_future_or_invalid_rows() {
        let mut bad = sample(START);
        bad["payload"]["rate_limits"]["primary"]["window_minutes"] = json!(30);
        bad["payload"]["rate_limits"]["secondary"]["used_percent"] = json!(100.1);
        let mut other = sample(START);
        other["payload"]["rate_limits"]["limit_id"] = json!("other");
        let mut message = sample(START);
        message["payload"]["type"] = json!("agent_message");
        let mut expired = sample(START);
        expired["payload"]["rate_limits"]["primary"]["resets_at"] = json!(1800000000);
        expired["payload"]["rate_limits"]["secondary"]["resets_at"] = json!(1800000000000u64);
        for row in [
            sample(START - 1),
            sample(START + 1),
            bad,
            other,
            message,
            expired,
        ] {
            assert!(parse_tail(row.to_string().as_bytes(), "s", START, START).is_empty());
        }
    }

    #[test]
    fn reads_only_complete_lines_in_the_bounded_tail() {
        let line = sample(START).to_string();
        let long = format!("{}\n{}\n{}", line, "x".repeat(MAX_TAIL as usize), line);
        assert_eq!(read_tail(Cursor::new(long)).unwrap(), line.as_bytes());
        assert!(read_tail(Cursor::new(vec![b'x'; MAX_TAIL as usize + 1]))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn matches_only_the_started_conversation_in_its_own_day() {
        for bad in [
            "",
            "../x",
            "01a05ca9-f5bf-75a3-98c2-181a48ab50a/",
            "01a05ca9-f5bf-75a3-98c2-181a48ab50ä",
        ] {
            assert!(started(bad, Utc::now()).is_none());
        }
        let root = tempfile::tempdir().unwrap();
        let day = started(ID, Utc::now()).unwrap().date_naive();
        let dir = root
            .path()
            .join(day.format("sessions/%Y/%m/%d").to_string());
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("rollout-2026-01-02T03-04-05-{ID}.jsonl"));
        fs::write(&path, sample(START).to_string()).unwrap();
        assert_eq!(rollout(root.path(), day, ID).unwrap(), path);
        assert!(rollout(root.path(), day, "01a05ca9-f5bf-75a3-98c2-181a48ab50a1").is_none());
        assert!(rollout(root.path(), day.succ_opt().unwrap(), ID).is_none());
        fs::write(dir.join(format!("rollout-copy-{ID}.jsonl")), "").unwrap();
        assert!(rollout(root.path(), day, ID).is_none());
    }
}
