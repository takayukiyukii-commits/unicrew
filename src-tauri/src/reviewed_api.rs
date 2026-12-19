//! 利用者が内容と送り先を確認した1件だけ、指定した会社の API を直接使う。
//! 会話の道具や自動処理からは呼ばない。転送・再送・他社への切り替えはしない。
#[cfg(test)]
mod tests;
mod wire;

use super::{
    ui_lang::tr,
    user_keys::{self, Slot},
};
use serde::Deserialize;
use serde_json::Value;
use std::{collections::VecDeque, time::Duration};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::sync::{watch, Mutex};

const AVAILABLE: bool = cfg!(desktop);
const INVALID: &str = "API_INVALID";
const CANCEL: &str = "API_CANCELLED";
const UNCERTAIN: &str = "API_UNCONFIRMED";
const BUSY: &str = "API_BUSY";
type Outcome<T> = Result<T, &'static str>;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Route {
    OpenaiAudio,
    GrokAudio,
    Scribe,
    RouterScribe,
    RouterWhisper,
    ElevenVoice,
    RouterVoice,
    GrokVoice,
    OpenaiText,
    ClaudeText,
}
impl Route {
    fn slot(self) -> Slot {
        match self {
            Self::OpenaiAudio | Self::OpenaiText => Slot::Openai,
            Self::GrokAudio | Self::GrokVoice => Slot::Xai,
            Self::ElevenVoice | Self::Scribe => Slot::Elevenlabs,
            Self::RouterScribe | Self::RouterWhisper | Self::RouterVoice => Slot::Openrouter,
            Self::ClaudeText => Slot::Anthropic,
        }
    }
    fn destination(self) -> &'static str {
        match self {
            Self::OpenaiAudio | Self::OpenaiText => "OpenAI · api.openai.com",
            Self::GrokAudio | Self::GrokVoice => "xAI · api.x.ai",
            Self::Scribe | Self::ElevenVoice => "ElevenLabs · api.elevenlabs.io",
            Self::RouterVoice | Self::RouterScribe => "OpenRouter · openrouter.ai → ElevenLabs",
            Self::RouterWhisper => "OpenRouter · openrouter.ai → Groq",
            Self::ClaudeText => "Anthropic · api.anthropic.com",
        }
    }
    fn model(self) -> &'static str {
        match self {
            Self::OpenaiAudio => "gpt-transcribe",
            Self::GrokAudio => "grok-voice-transcribe-2.0",
            Self::Scribe => "scribe_v2",
            Self::RouterScribe => "elevenlabs/scribe-v2",
            Self::RouterWhisper => "openai/whisper-large-v3-turbo",
            Self::ElevenVoice => "eleven_multilingual_v2",
            Self::RouterVoice => "elevenlabs/eleven-v3",
            Self::GrokVoice => "Grok TTS",
            Self::ClaudeText => "claude-haiku-5-5",
            Self::OpenaiText => "gpt-5.4-nano-2026-03-17",
        }
    }
    fn audio(self) -> bool {
        matches!(
            self,
            Self::OpenaiAudio
                | Self::GrokAudio
                | Self::Scribe
                | Self::RouterScribe
                | Self::RouterWhisper
        )
    }
    fn speech(self) -> bool {
        matches!(
            self,
            Self::ElevenVoice | Self::RouterVoice | Self::GrokVoice
        )
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    route: Route,
    model: String,
    body: String,
    voice: Option<String>,
}

impl Request {
    fn validate(&self) -> Outcome<()> {
        if self.route.model() != self.model || self.body.trim().is_empty() {
            return Err(INVALID);
        }
        if self.route.audio() {
            if self.voice.is_some() || self.body.len() > 13_000_000 {
                return Err(INVALID);
            }
            wire::wav(&self.body)?;
            return Ok(());
        }
        if self.body.contains('\0') || self.body.len() > 48 * 1024 {
            return Err(INVALID);
        }
        if self.route.speech() && self.body.chars().count() > 4000 {
            return Err(INVALID);
        }
        match (self.route, self.voice.as_deref()) {
            (Route::GrokVoice, Some("eve" | "luna"))
            | (Route::ElevenVoice, Some("george"))
            | (Route::RouterVoice, Some("george" | "sarah"))
            | (Route::OpenaiText | Route::ClaudeText, None) => Ok(()),
            _ => Err(INVALID),
        }
    }
    fn details(&self) -> String {
        let content = if self.route.audio() {
            let bytes = self.body.len() / 4 * 3
                - self.body.bytes().rev().take_while(|c| *c == b'=').count();
            let seconds = (bytes - 44) as f64 / 32000.;
            tr(
                &format!("録音 {seconds:.1} 秒"),
                &format!("{seconds:.1} seconds of audio"),
            )
        } else {
            let n = self.body.chars().count();
            tr(
                &format!("確認した文章 {n} 文字"),
                &format!("{n} reviewed characters"),
            )
        };
        let target = self.route.destination();
        let model = self.route.model();
        let voice = self
            .voice
            .as_ref()
            .map(|v| format!(" / {v}"))
            .unwrap_or_default();
        let cost=tr("登録した鍵で、この1件を送ります。APIの利用料がかかる場合があります。送信後は取り消せません。","Send this request using the saved key? API charges may apply. Sending cannot be undone.");
        format!("{target}\n{model}{voice}\n{content}\n\n{cost}")
    }
}

#[derive(Default)]
struct Active {
    live: Option<(String, watch::Sender<bool>)>,
    recent: VecDeque<String>,
}
impl Active {
    fn begin(&mut self, id: &str) -> Outcome<watch::Receiver<bool>> {
        if id.len() != 36
            || !id.bytes().enumerate().all(|(i, c)| {
                if matches!(i, 8 | 13 | 18 | 23) {
                    c == b'-'
                } else {
                    c.is_ascii_hexdigit()
                }
            })
            || self.recent.iter().any(|s| s == id)
        {
            return Err(INVALID);
        }
        if self.live.as_ref().is_some_and(|(_, tx)| !tx.is_closed()) {
            return Err(BUSY);
        }
        let (tx, rx) = watch::channel(false);
        self.live = Some((id.to_owned(), tx));
        self.recent.push_back(id.to_owned());
        if self.recent.len() > 128 {
            self.recent.pop_front();
        }
        Ok(rx)
    }
    fn cancel(&self, id: &str) -> bool {
        self.live
            .as_ref()
            .is_some_and(|(current, tx)| current == id && tx.send(true).is_ok())
    }
}

static FLIGHTS: Mutex<Active> = Mutex::const_new(Active {
    live: None,
    recent: VecDeque::new(),
});

async fn confirm(window: &WebviewWindow, request: &Request) -> Outcome<()> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .message(request.details())
        .parent(window)
        .title(tr("APIの利用と費用を確認", "Review API use and charges"))
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            tr("この1回を送る", "Send once"),
            tr("やめる", "Cancel"),
        ))
        .show(move |ok| {
            let _ = tx.send(ok);
        });
    if matches!(rx.await, Ok(true)) {
        Ok(())
    } else {
        Err(CANCEL)
    }
}

#[tauri::command]
pub(crate) async fn api_once(
    window: WebviewWindow,
    id: String,
    request: Request,
) -> Outcome<Value> {
    if !AVAILABLE || window.label() != "main" {
        return Err(INVALID);
    }
    request.validate()?;
    let mut stop = FLIGHTS.lock().await.begin(&id)?;
    let send = async {
        let gate = || {
            window
                .state::<crate::owned_link::OwnerState>()
                .agent_policy(true)
                .map_err(|_| INVALID)
        };
        gate()?;
        tokio::time::timeout(Duration::from_secs(90), confirm(&window, &request))
            .await
            .map_err(|_| CANCEL)??;
        let key = user_keys::resolve(request.route.slot()).await?;
        gate()?;
        wire::exchange(&request, &key).await
    };
    tokio::select! {
        biased;
        _=stop.changed()=>Err(UNCERTAIN),
        result=send=>result,
    }
}

#[tauri::command]
pub(crate) async fn api_stop(window: WebviewWindow, id: String) -> bool {
    window.label() == "main" && FLIGHTS.lock().await.cancel(&id)
}
