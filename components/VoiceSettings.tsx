"use client";

import { SettingTile, SettingRow } from "@/components/SettingsLayout";
import { useEffect, useRef, useState } from "react";
import { askUser } from "@/lib/ask-user";
import { useShortcuts } from "@/lib/use-shortcuts";
import { shortcutFor } from "@/lib/shortcuts";
import { VoiceDestinations } from "./VoiceDestinations";
import { playCaptureCue } from "@/lib/office/capture-feedback";
import { VoiceMicrophones } from "./VoiceMicrophones";
import { Plus, X } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { isTauri } from "@/lib/tauri";
import { showToast } from "@/lib/toast";
import {
  MAX_SPELLINGS, normalizeSpeechTerm, spellings, validLanguage, validModel, VOICE_MODELS, voiceError,
  type VoiceModel, type VoiceInventory,
} from "@/lib/voice/local";
import { downloadVoiceModel, voiceInventory } from "@/lib/voice/native";
import { egressOverview } from "@/lib/ai-guard";

/** モデルの取り寄せ先。AI の守りを「決めた行き先だけ通す」にしていると、一覧に無ければ止まる */
const MODEL_HOST = "openaipublic.azureedge.net";

/** 取り寄せの失敗が AI の守りによるものなら、直し方の分かる文に替える */
async function downloadIssue(error: unknown): Promise<string> {
  const issue = voiceError(error);
  if (issue !== "voice.error.download") return issue;
  try {
    const { mode, allow } = await egressOverview();
    const passes = allow.some((name) => MODEL_HOST === name.toLowerCase() || MODEL_HOST.endsWith("." + name.toLowerCase()));
    return mode === "allowlist" && !passes ? "voice.error.downloadGuard" : issue;
  } catch {
    return issue;
  }
}

type Props = { settings: AppSettings; update: (patch: Partial<AppSettings>) => boolean };
// このPCで同じ日本語の合成音声を各モデルで6件ずつ試した参考値。利用者の記録ではない。
const example = {
  tiny: { hits: 3, time: 4.4 }, base: { hits: 4, time: 6.3 }, small: { hits: 6, time: 13.1 },
} as const;
const control = "min-w-0 max-w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1.5 text-[13px]";
const hint = "text-xs leading-relaxed text-[var(--color-secondary-text)]";
const action = "text-[12px] font-semibold underline underline-offset-2 disabled:opacity-55";
const row = "flex flex-wrap items-center justify-between gap-x-4 gap-y-2";

function Dictionary({ settings, update }: Props) {
  const { t } = useTranslation();
  const list = spellings(settings.voiceDictionary);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState("");
  const add = () => {
    const heard = normalizeSpeechTerm(from);
    const written = normalizeSpeechTerm(to);
    if (!heard || !written) return setError("voice.invalidWord");
    if (list.length >= MAX_SPELLINGS) return setError("voice.termLimit");
    if (list.some((item) => item.from.toLowerCase() === heard.toLowerCase())) return setError("voice.conflict");
    if (update({ voiceDictionary: [...list, { from: heard, to: written }] })) {
      setFrom("");
      setTo("");
      setError("");
    }
  };
  return <details className="space-y-2">
    <summary className="cursor-pointer font-medium" data-testid="setting-voiceDictionary"><SettingTile item="voiceDictionary" />
      {t("settingsItem.voiceDictionary")} ({list.length})
    </summary>
    <p className={hint}>{t("voice.personal")}</p>
    <div className="flex flex-wrap items-center gap-2">
      <input className={control + " w-36 flex-auto"} value={from} maxLength={128}
        aria-label={t("voice.from")} placeholder={t("voice.from")} onChange={(e) => { setError(""); setFrom(e.target.value); }} />
      <input className={control + " w-36 flex-auto"} value={to} maxLength={128}
        aria-label={t("voice.to")} placeholder={t("voice.to")} onChange={(e) => { setError(""); setTo(e.target.value); }} />
      <button type="button" className={action + " inline-flex items-center gap-1 py-2"} onClick={add}>
        <Plus size={14} aria-hidden />{t("voice.add")}
      </button>
    </div>
    {error && <p role="alert">{t(error)}</p>}
    <ul className="max-h-48 overflow-y-auto">
      {list.map((word, i) => <li className="flex items-center gap-2" key={word.from}>
        <span className="min-w-0 flex-1 break-words">{word.from} → {word.to}</span>
        <button type="button" className="rounded-md p-2" aria-label={t("voice.forget", { word: word.from })}
          onClick={() => {
            const next = list.filter((_, at) => i !== at);
            if (update({ voiceDictionary: next.length ? next : undefined })) setError("");
          }}><X size={14} aria-hidden /></button>
      </li>)}
    </ul>
  </details>;
}

function Models({ settings, update }: Props) {
  const { t } = useTranslation();
  const [inventory, setInventory] = useState<VoiceInventory>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [downloading, setDownloading] = useState<VoiceModel>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    let ignore = false;
    if (isTauri()) {
      void voiceInventory().then((value) => {
        if (!ignore) setInventory(value);
      }).catch((e) => { if (!ignore) setError(voiceError(e)); });
    } else setError("voice.appOnly");
    return () => { ignore = true; };
  }, [refresh]);
  useEffect(() => () => active.current?.abort(), []);

  const download = async (model: VoiceModel, size: number) => {
    if (active.current || !await askUser(t("voice.downloadConfirm", { model: "Whisper " + model, size }))) return;
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setError("");
    setDownloading(model);
    try {
      await downloadVoiceModel(model, controller.signal);
      if (!controller.signal.aborted) showToast(t("voice.downloadDone", { model: "Whisper " + model }));
    } catch (e) {
      const issue = await downloadIssue(e);
      if (!controller.signal.aborted) setError(issue);
    } finally {
      active.current = null;
      setDownloading(undefined);
      setRefresh((n) => n + 1);
    }
  };
  const selected = settings.voiceModel ?? "base";
  return <div className="space-y-2">
    <SettingRow item="voiceModel">
      {t("settingsItem.voiceModel")}
      <select className={control} value={selected} data-testid="setting-voiceModel"
        onChange={(e) => {
          const model = e.target.value;
          if (validModel(model)) update({ voiceModel: model === "base" ? undefined : model });
        }}>
        {!validModel(selected) && <option value={selected} disabled>{t("voice.error.invalid")}</option>}
        {VOICE_MODELS.map((model) => <option key={model} value={model}>Whisper {model}</option>)}
      </select>
    </SettingRow>
    <p className={hint}>{t("voice.tools")}{" "}
      <a href="https://github.com/openai/whisper#setup" target="_blank" rel="noreferrer" className={action}>{t("voice.guide")}</a></p>
    {inventory && (!inventory.whisper || !inventory.ffmpeg) && <p role="status">{t("voice.error.tools")}</p>}
    {!inventory && !error && <p className={hint}>{t("voice.checking")}</p>}
    <ul className="space-y-1">
      {inventory?.models.map(({ model, bytes, present, canDownload }) => {
        const size = Math.ceil(bytes / 1_000_000);
        return <li key={model} className={row + " rounded-md bg-[var(--color-surface)] px-2 py-2"} data-voice-model={model}>
          <div className="min-w-0">
            <span className="font-semibold">Whisper {model}</span> · {size} MB
            <div className={hint}>{t("voice.speed." + model)} · {t("voice.ja." + model)}</div>
            <div className={hint}>{t("voice.testModel", example[model])}</div>
          </div>
          {downloading === model ? <button type="button" className={action} onClick={() => active.current?.abort()}>
            {t("voice.downloading")} {t("common.cancel")}
          </button> : present ? <span className={hint}>{t("voice.present")}</span>
            : canDownload ? <button type="button" className={action} disabled={!!downloading}
              aria-label={t("voice.download") + " Whisper " + model}
              onClick={() => void download(model, size)}>{t("voice.download")}</button>
            : <span className={hint}>{t("voice.error.damaged")}</span>}
        </li>;
      })}
    </ul>
    <p className={hint}>{t("voice.compare")}</p>
    {error && <p role="alert">{t(error, { host: MODEL_HOST })}</p>}
    <button className={action} type="button" disabled={!!downloading}
      onClick={() => { setError(""); setRefresh((n) => n + 1); }}>{t("voice.inspect")}</button>
  </div>;
}

/** part＝"capture" のときは画面の取り込み（T3 の SnapShots に当たる節）だけを出す。ほかは音声の節 */
export function VoiceSettings({ settings, update, project, part = "voice" }: Props & { project?: string | null; part?: "voice" | "capture" }) {
  const { bindings } = useShortcuts(project ?? null);
  const captureKey = shortcutFor(bindings, "capture", "office");
  const key = shortcutFor(bindings, "dictation", "office");
  const { t } = useTranslation();
  const local = settings.voiceInput === "local";
  const details = useRef<HTMLDetailsElement>(null);
  const flag = (key: "voiceFillers" | "voiceSilence" | "voiceLive" | "voicePolish" | "readAloud" | "windowCapture" | "windowCaptureSound" | "windowCaptureFlash" | "windowCaptureMotion", help?: string) => {
    const usual = key === "voiceSilence" || key === "voiceLive";
    const enabled = usual ? settings[key] !== false : settings[key] === true;
    return <div>
      <SettingRow item={key}>
        <input type="checkbox" role="switch" data-testid={`setting-${key}`} checked={enabled}
          onChange={(e) => update({ [key]: e.target.checked === usual ? undefined : e.target.checked })} />
        <span>{t("settingsItem." + key)}</span>
      </SettingRow>
      {help && <p className={hint + " mt-1"}>{t(help)}</p>}
    </div>;
  };
  if (part === "capture") return <section className="space-y-3 break-words text-[13px]" data-capture-settings="">
    {flag("windowCapture", "capture.hint")}
    <div>
      {settings.windowCapture === true && <p className={hint}>
        {captureKey ? t("capture.key", { key: captureKey }) : t("capture.unassigned")}
      </p>}
      {flag("windowCaptureSound")}
      <div className="flex flex-wrap items-center gap-2">
        <SettingRow item="windowCaptureTone">
          {t("settingsItem.windowCaptureTone")}
          <select data-testid="setting-windowCaptureTone" className="rounded-lg border bg-[var(--color-surface)] px-2 py-1"
            value={settings.windowCaptureTone??"tone"}
            onChange={e=>update({windowCaptureTone:e.target.value==="shutter"?"shutter":e.target.value==="pop"?"pop":undefined})}>
            <option value="tone">{t("capture.tone")}</option>
            <option value="pop">{t("capture.pop")}</option>
            <option value="shutter">{t("capture.shutter")}</option>
          </select>
        </SettingRow>
        <button type="button" className="rounded-lg border px-2 py-1" data-try-capture-sound=""
          onClick={()=>playCaptureCue(settings.windowCaptureTone)}>{t("capture.try")}</button>
      </div>
      {flag("windowCaptureFlash")}
      {flag("windowCaptureMotion","capture.motionHint")}
    </div>
  </section>;
  return <>
    <section className="space-y-3 break-words text-[13px]" data-voice-settings="">
      <SettingRow item="voiceInput">
        <span className="font-semibold">{t("settingsItem.voiceInput")}</span>
        <select data-testid="setting-voiceInput" className={control} value={settings.voiceInput ?? "os"}
          onChange={(e) => {
            const value = e.target.value === "local" ? "local" : undefined;
            if (update({ voiceInput: value, ...(value&&settings.voiceServices?.input?
              {voiceServices:settings.voiceServices.reader?{reader:settings.voiceServices.reader,voice:settings.voiceServices.voice}:undefined}:{}) }) && value && details.current) details.current.open = true;
          }}>
          <option value="os">{t("voice.os")}</option>
          <option value="local">{t("voice.local")}</option>
        </select>
      </SettingRow>
      <p className={hint}>{t(local ? "voice.private" : "voice.osNote")}</p>
      <details ref={details} className="space-y-4">
        <summary className="cursor-pointer font-medium"><SettingTile item="voiceModel" />{t("voice.choose")}</summary>
        {!local && <p className={hint}>{t("voice.options")}</p>}
        <Models settings={settings} update={update} />
        <SettingRow item="voiceLanguage">{t("settingsItem.voiceLanguage")}
          <select className={control} data-testid="setting-voiceLanguage" value={settings.voiceLanguage ?? "app"}
            onChange={(e) => update({ voiceLanguage: validLanguage(e.target.value) ? e.target.value : undefined })}>
            <option value="app">{t("voice.language.app")}</option>
            <option value="ja">日本語</option>
            <option value="en">English</option>
            <option value="auto">{t("voice.language.auto")}</option>
            <option value="translate">{t("voice.language.translate")}</option>
          </select>
        </SettingRow>
        <div>
          <SettingRow item="voiceShortcutMode">{t("settingsItem.voiceShortcutMode")}
            <select data-testid="setting-voiceShortcutMode" className={control} value={settings.voiceShortcutMode ?? "auto"}
              onChange={(e) => {
                const mode = e.target.value;
                update({ voiceShortcutMode: mode === "hold" || mode === "toggle" ? mode : undefined });
              }}>
              <option value="auto">{t("voice.shortcut.auto")}</option>
              <option value="hold">{t("voice.shortcut.hold")}</option>
              <option value="toggle">{t("voice.shortcut.toggle")}</option>
            </select>
          </SettingRow>
          <p className={hint + " mt-1"}>{key ? t("voice.shortcut.help", { key }) : t("voice.shortcut.unassigned")}</p>
        </div>
        {local && flag("voiceLive", "voice.liveHelp")}
        {flag("voiceSilence")}
        {flag("voiceFillers", "voice.example")}
        <div>
          <SettingRow item="voiceCue">{t("settingsItem.voiceCue")}
            <input className={control} data-testid="setting-voiceCue" maxLength={64}
              value={typeof settings.voiceCue === "string" ? settings.voiceCue : ""}
              onChange={(e) => {
                if (e.target.value.trim() && !normalizeSpeechTerm(e.target.value)) showToast(t("voice.invalidWord"), "error");
                else update({ voiceCue: e.target.value || undefined });
              }} />
          </SettingRow>
          <p className={hint + " mt-1"}>{t("voice.cueHelp")}</p>
        </div>
        {flag("voicePolish", "voice.polishNote")}
      </details>
      <VoiceMicrophones settings={settings} update={update} />
      <Dictionary settings={settings} update={update} />
      {flag("readAloud", "voice.readNote")}
    </section>
    <VoiceDestinations settings={settings} update={update} />
  </>;
}
