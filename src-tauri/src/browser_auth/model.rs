//! 保存するのは本人が指定した接続先と参照だけ。承認と実行中の印は毎回作り直す。
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub(super) const INVALID: &str = "BROWSER_AUTH_INVALID";
pub(super) const INACTIVE: &str = "BROWSER_AUTH_INACTIVE";
pub(super) const STORAGE: &str = "BROWSER_AUTH_STORAGE";
pub(super) const WAIT: Duration = Duration::from_secs(5 * 60);
pub(super) const USE: Duration = Duration::from_secs(15 * 60);

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LoginRequest {
    pub site: String,
    pub profile: String,
    pub job: String,
    #[serde(rename = "connectionID")]
    pub connection_id: String,
}

#[derive(Serialize, Copy, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub(crate) enum State {
    Waiting,
    Success,
    Stopped,
    Failed,
}

#[derive(Serialize)]
pub(crate) struct LoginResult {
    pub status: State,
}

#[derive(Serialize, Copy, Clone, PartialEq, Eq, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Phase {
    #[default]
    Restarted,
    Idle,
    Approval,
    Opening,
    Manual,
    Reading,
    LockedOrDenied,
    SetupRequired,
    Unavailable,
    UnsupportedForm,
    Verify,
    Ready,
    Cancelled,
    Moved,
    Expired,
    Revoked,
    Failed,
}

impl Phase {
    pub(super) fn status(self) -> State {
        match self {
            Self::Ready => State::Success,
            Self::Failed => State::Failed,
            Self::Idle
            | Self::Restarted
            | Self::Expired
            | Self::Moved
            | Self::Cancelled
            | Self::Revoked => State::Stopped,
            _ => State::Waiting,
        }
    }

    pub(super) fn can_finish(self) -> bool {
        matches!(
            self,
            Self::Manual
                | Self::Verify
                | Self::LockedOrDenied
                | Self::SetupRequired
                | Self::Unavailable
                | Self::UnsupportedForm
        )
    }

    pub(super) fn can_fill(self) -> bool {
        self.can_finish() && self != Self::Verify
    }
}

// 1Password の項目名は重複し得る。アカウント・保管庫・項目とも、本人が指定した ID に限る。
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Item {
    pub account: String,
    pub vault: String,
    pub item: String,
}

impl Item {
    pub(super) fn valid(&self) -> bool {
        [&self.account, &self.vault, &self.item]
            .into_iter()
            .all(|s| s.len() == 26 && s.bytes().all(|c| c.is_ascii_alphanumeric()))
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Registration {
    pub site: String,
    pub profile: String,
    pub job: String,
    pub label: String,
    pub login_path: String,
    #[serde(skip_serializing)]
    pub item: Option<Item>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Connection {
    pub id: String,
    pub config: Registration,
    pub one_password: bool,
    pub revoked: bool,
    #[serde(skip)]
    pub phase: Phase,
}

// 本人画面にも保管庫の参照を読み戻さない。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Summary {
    pub request: LoginRequest,
    pub label: String,
    pub login_path: String,
    pub one_password: bool,
    pub phase: Phase,
    pub attempt: Option<String>,
    pub expires_at: Option<u64>,
}

pub(super) fn uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit() && !c.is_ascii_uppercase()
            }
        })
}

pub(super) fn fresh_id() -> Result<String, &'static str> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| INACTIVE)?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let s = format!("{:032x}", u128::from_be_bytes(bytes));
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &s[..8],
        &s[8..12],
        &s[12..16],
        &s[16..20],
        &s[20..]
    ))
}

fn site_is_valid(site: &str) -> bool {
    site.len() <= 300
        && crate::browser_surface::destination(site).is_ok_and(|url| {
            url.scheme() == "https"
                && url.origin().ascii_serialization() == site
                && url.host_str().is_some_and(|h| {
                    !h.ends_with('.') && !h.ends_with(".localhost") && h != "localhost"
                })
        })
}

impl Registration {
    pub(super) fn valid(&self) -> bool {
        let path = &self.login_path;
        let safe_path = path.len() <= 256
            && path.starts_with('/')
            && !path.starts_with("//")
            && path
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"/-._~".contains(&c))
            && !path.split('/').any(|s| matches!(s, "." | ".."));
        site_is_valid(&self.site)
            && safe_path
            && uuid(&self.job)
            && (matches!(self.profile.as_str(), "default" | "work")
                || self.profile.strip_prefix("p-").is_some_and(uuid))
            && !self.label.trim().is_empty()
            && self.label.chars().count() <= 48
            && !self.label.chars().any(|c| {
                c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
            && self.item.as_ref().is_none_or(Item::valid)
    }

    pub(super) fn address(&self) -> String {
        format!("{}{}", self.site, self.login_path)
    }
}

impl Connection {
    pub(super) fn request(&self) -> LoginRequest {
        LoginRequest {
            site: self.config.site.clone(),
            profile: self.config.profile.clone(),
            job: self.config.job.clone(),
            connection_id: self.id.clone(),
        }
    }
}

pub(super) struct Attempt {
    pub id: String,
    pub request: LoginRequest,
    pub deadline: Instant,
    wall_end: SystemTime,
    pub directory: Option<PathBuf>,
}

impl Attempt {
    fn new(request: LoginRequest, duration: Duration) -> Result<Self, &'static str> {
        Ok(Self {
            id: fresh_id()?,
            request,
            deadline: Instant::now() + duration,
            wall_end: SystemTime::now() + duration,
            directory: None,
        })
    }

    pub(super) fn expired(&self) -> bool {
        Instant::now() >= self.deadline || SystemTime::now() >= self.wall_end
    }
}

pub(super) struct Book {
    root: PathBuf,
    items: Vec<Connection>,
    pub active: Option<Attempt>,
}

fn directory(path: &Path) -> Result<(), &'static str> {
    fs::create_dir_all(path).map_err(|_| STORAGE)?;
    let meta = fs::symlink_metadata(path).map_err(|_| STORAGE)?;
    if !meta.is_dir() || crate::composer_reference::link(&meta) {
        return Err(STORAGE);
    }
    Ok(())
}

const FILE: &str = "connections-v1.json";
impl Book {
    pub(super) fn open(base: &Path) -> Result<Self, &'static str> {
        let root = base.join("browser-auth");
        directory(&root)?;
        let file = root.join(FILE);
        let items: Vec<Connection> = match fs::symlink_metadata(&file) {
            Ok(meta)
                if meta.is_file()
                    && meta.len() <= 256 * 1024
                    && !crate::composer_reference::link(&meta) =>
            {
                serde_json::from_slice(&fs::read(file).map_err(|_| STORAGE)?)
                    .map_err(|_| STORAGE)?
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            _ => return Err(STORAGE),
        };
        if items.len() > 128
            || items.iter().enumerate().any(|(i, e)| {
                !uuid(&e.id)
                    || !e.config.valid()
                    || e.config.item.is_some()
                    || items[..i].iter().any(|v| v.id == e.id)
            })
        {
            return Err(STORAGE);
        }
        Ok(Self {
            root,
            items,
            active: None,
        })
    }

    fn save(&mut self, items: Vec<Connection>) -> Result<(), &'static str> {
        directory(&self.root)?;
        let mut file = tempfile::NamedTempFile::new_in(&self.root).map_err(|_| STORAGE)?;
        serde_json::to_writer(&mut file, &items).map_err(|_| STORAGE)?;
        file.flush().map_err(|_| STORAGE)?;
        file.as_file().sync_all().map_err(|_| STORAGE)?;
        file.persist(self.root.join(FILE)).map_err(|_| STORAGE)?;
        self.items = items;
        Ok(())
    }

    pub(super) fn add(&mut self, mut config: Registration) -> Result<LoginRequest, &'static str> {
        if !config.valid() || self.items.len() >= 128 {
            return Err(INVALID);
        }
        let mut list = self.items.clone();
        let item = config.item.take();
        let entry = Connection {
            id: fresh_id()?,
            one_password: item.is_some(),
            revoked: false,
            config,
            phase: Phase::Idle,
        };
        let request = entry.request();
        if let Some(item) = item {
            super::reference::set(&entry, item)?;
        }
        list.push(entry.clone());
        if let Err(error) = self.save(list) {
            super::reference::remove(&entry)?;
            return Err(error);
        }
        Ok(request)
    }

    pub(super) fn move_to(
        &mut self,
        request: &LoginRequest,
        job: String,
    ) -> Result<(), &'static str> {
        if !uuid(&job) || self.active.is_some() {
            return Err(INVALID);
        }
        let mut list = self.items.clone();
        let entry = list
            .iter_mut()
            .find(|e| !e.revoked && &e.request() == request)
            .ok_or(INVALID)?;
        entry.config.job = job;
        entry.phase = Phase::Idle;
        self.save(list)
    }

    pub(super) fn forget(&mut self, request: &LoginRequest) -> Result<(), &'static str> {
        self.entry(request)?;
        if self.active.as_ref().is_some_and(|a| &a.request == request) {
            return Err(INACTIVE);
        }
        let mut list = self.items.clone();
        let entry = list
            .iter_mut()
            .find(|e| e.id == request.connection_id)
            .ok_or(INVALID)?;
        entry.revoked = true;
        let old = entry.clone();
        self.save(list)?;
        super::reference::remove(&old)
    }

    // 解除と削除は別操作。WebView2 が使用中なら記録を残し、本人が再試行できるようにする。
    pub(super) fn erase(&mut self, request: &LoginRequest) -> Result<(), &'static str> {
        let old = self
            .items
            .iter()
            .find(|e| e.revoked && &e.request() == request)
            .ok_or(INVALID)?;
        super::reference::remove(old)?;
        directory(&self.root)?;
        let path = self.root.join(&old.id);
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_dir() && !crate::composer_reference::link(&meta) => {
                let root = fs::canonicalize(&self.root).map_err(|_| STORAGE)?;
                let target = fs::canonicalize(&path).map_err(|_| STORAGE)?;
                if !target.is_absolute()
                    || target.parent() != Some(&root)
                    || !uuid(&old.id)
                    || target.file_name() != Some(old.id.as_ref())
                {
                    return Err(STORAGE);
                }
                fs::remove_dir_all(&target).map_err(|_| STORAGE)?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(STORAGE),
        }
        let mut list = self.items.clone();
        list.retain(|e| e.id != request.connection_id);
        self.save(list)
    }

    pub(super) fn choices(&self) -> Vec<Summary> {
        self.items
            .iter()
            .map(|e| {
                let active = self
                    .active
                    .as_ref()
                    .filter(|a| e.id == a.request.connection_id);
                Summary {
                    request: e.request(),
                    label: e.config.label.clone(),
                    login_path: e.config.login_path.clone(),
                    one_password: e.one_password,
                    phase: if e.revoked { Phase::Revoked } else { e.phase },
                    attempt: active.map(|a| a.id.clone()),
                    expires_at: active.and_then(|a| {
                        a.wall_end
                            .duration_since(UNIX_EPOCH)
                            .ok()
                            .map(|d| d.as_millis() as u64)
                    }),
                }
            })
            .collect()
    }

    pub(super) fn entry(&self, request: &LoginRequest) -> Result<&Connection, &'static str> {
        self.items
            .iter()
            .find(|e| !e.revoked && &e.request() == request)
            .ok_or(INVALID)
    }

    pub(super) fn status(&self, request: &LoginRequest) -> State {
        if self
            .active
            .as_ref()
            .is_some_and(|a| &a.request == request && a.expired())
        {
            return State::Stopped;
        }
        self.items
            .iter()
            .find(|e| &e.request() == request)
            .map_or(State::Failed, |e| {
                if e.revoked {
                    State::Stopped
                } else {
                    e.phase.status()
                }
            })
    }

    pub(super) fn request(&mut self, request: LoginRequest) -> Result<State, &'static str> {
        self.entry(&request)?;
        if let Some(a) = &self.active {
            if a.request != request {
                return Err(INACTIVE);
            }
            return Ok(self.status(&request));
        }
        let attempt = Attempt::new(request.clone(), WAIT)?;
        self.active = Some(attempt);
        self.transition(&request, Phase::Approval);
        Ok(State::Waiting)
    }

    fn transition(&mut self, request: &LoginRequest, phase: Phase) {
        if let Some(e) = self
            .items
            .iter_mut()
            .find(|e| e.id == request.connection_id)
        {
            e.phase = phase;
        }
    }

    pub(super) fn current(&self, id: &str) -> Result<&Connection, &'static str> {
        let a = self
            .active
            .as_ref()
            .filter(|a| a.id == id && !a.expired())
            .ok_or(INACTIVE)?;
        self.entry(&a.request)
    }

    pub(super) fn update(&mut self, id: &str, from: Phase, to: Phase) -> Result<(), &'static str> {
        let e = self.current(id)?;
        if e.phase != from {
            return Err(INACTIVE);
        }
        self.transition(&e.request(), to);
        Ok(())
    }

    pub(super) fn begin(&mut self, id: &str) -> Result<(Registration, PathBuf), &'static str> {
        let entry = self.current(id)?;
        if entry.phase != Phase::Approval {
            return Err(INACTIVE);
        }
        let config = entry.config.clone();
        let dir = self.root.join(&entry.id);
        directory(&self.root)?;
        directory(&dir)?;
        self.update(id, Phase::Approval, Phase::Opening)?;
        self.active.as_mut().ok_or(INACTIVE)?.directory = Some(dir.clone());
        Ok((config, dir))
    }

    // 画面の破棄に成功したあとだけ呼ぶ。認証中の印は作業用の許可に流用しない。
    pub(super) fn finish(&mut self, id: &str) -> Result<(), &'static str> {
        let e = self.current(id)?;
        if !e.phase.can_finish() {
            return Err(INACTIVE);
        }
        let request = e.request();
        let mut grant = Attempt::new(request.clone(), USE)?;
        grant.directory = Some(
            self.active
                .as_ref()
                .and_then(|a| a.directory.clone())
                .ok_or(INACTIVE)?,
        );
        self.active = Some(grant);
        self.transition(&request, Phase::Ready);
        Ok(())
    }

    pub(super) fn workspace(&self, req: &LoginRequest) -> Result<PathBuf, &'static str> {
        self.active
            .as_ref()
            .filter(|a| &a.request == req && !a.expired() && self.status(req) == State::Success)
            .and_then(|a| a.directory.clone())
            .ok_or(INACTIVE)
    }

    pub(super) fn end(&mut self, why: Phase) -> Option<Attempt> {
        let a = self.active.take()?;
        self.transition(&a.request, why);
        Some(a)
    }
}
