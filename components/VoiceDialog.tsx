"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Square } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { loadSettings } from "@/lib/storage";
import type { AppSettings } from "@/lib/types";
import { bindVoiceKey, type captureVoiceHold } from "@/lib/voice/shortcut";
import { disarmVoiceSend } from "@/lib/voice-send";
import {
  checkedModel, formatSpeech, insertSpeech, speechLanguage, terminalSpeech, TRANSCRIPT_LIMIT,
  validTranscript, voiceError, type Insertion,
} from "@/lib/voice/local";
import { microphoneId } from "@/lib/voice/microphones";
import { recordSpeech, type Capture } from "@/lib/voice/capture";
import { startLive, type Live, type LiveState, type LiveText } from "@/lib/voice/live";
import { voiceInventory, transcribeLocal } from "@/lib/voice/native";

export type SpeechTarget = {
  element: HTMLTextAreaElement;
  before: Insertion;
  hold?: ReturnType<typeof captureVoiceHold>;
  settings: AppSettings;
  paste?: (text: string) => boolean;
};

type Props = {
  target: SpeechTarget;
  setDraft?: (value: string) => void;
  name?: string;
  disabled?: boolean;
  close: () => void;
};

type Phase = "preparing" | "recording" | "processing" | "review" | "error";
const liveNote = { loading: "voice.liveLoading", slow: "voice.liveSlow", off: "voice.liveOff" } as const;
const button = "rounded-lg px-3 py-2 text-[13px] font-medium hover:bg-[var(--color-selection)] disabled:opacity-50";
const primary = button + " bg-[var(--color-text)] text-[var(--color-surface)] hover:!bg-[var(--color-text)]";

export function VoiceDialog({ target, setDraft, name, disabled, close }: Props) {
  const { t, locale } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const capture = useRef<Capture | null>(null);
  const controller = useRef<AbortController | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>("preparing");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState({ seconds: 0, level: 0 });
  const [live, setLive] = useState<LiveText | null>(null);
  const [liveState, setLiveState] = useState<LiveState>();
  const [original, setOriginal] = useState("");
  const [text, setText] = useState("");
  const { settings, element, before, paste } = target;
  const owner = element.ownerDocument;
  const language = useRef(locale);
  const halt = () => {
    controller.current?.abort();
    close();
  };
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    const current = new AbortController();
    const hold = attempt === 0 ? target.hold : undefined;
    const { signal } = current;
    controller.current = current;
    setPhase("preparing");
    setError("");
    setProgress({ seconds: 0, level: 0 });
    setLive(null);
    setLiveState(undefined);
    const cancel = () => {
      current.abort();
      setPhase((old) => old === "review" ? old : "error");
      setError("voice.error.canceled");
    };
    let microphonePending = true;
    const finish = () => {
      if (signal.aborted || !microphonePending) return;
      if (capture.current) capture.current.finish();
      else cancel();
    };
    const releaseKey = bindVoiceKey(dialog.current!, finish);
    hold?.listen();
    if (hold?.signal.aborted) finish();
    else hold?.signal.addEventListener("abort", finish, { once: true });
    const hide = () => { if (owner.hidden && !signal.aborted && microphonePending) cancel(); };
    owner.defaultView?.addEventListener("pagehide", cancel);
    owner.addEventListener("visibilitychange", hide);
    void (async () => {
      const lang = speechLanguage(settings, language.current);
      const check = await voiceInventory();
      signal.throwIfAborted();
      const model = checkedModel(settings, check);
      if (owner.hidden) throw Error("canceled");
      const selectedMic = await microphoneId(settings.voiceMicrophones);
      signal.throwIfAborted();
      let typing: Live | undefined;
      const pcm = await recordSpeech(signal, settings.voiceSilence !== false, (value) => {
        capture.current = value;
        if (settings.voiceLive !== false) typing = startLive({ model, language: lang, signal, onText: setLive, onState: setLiveState });
        setPhase("recording");
      }, setProgress, selectedMic, (chunk) => typing?.push(chunk));
      signal.throwIfAborted();
      microphonePending = false;
      capture.current = null;
      setPhase("processing");
      const result = await typing?.finish(pcm) ?? await transcribeLocal(model, lang, pcm, signal);
      signal.throwIfAborted();
      const prepared = formatSpeech(result, settings);
      setOriginal(result);
      setText(prepared);
      setPhase("review");
    })().catch((e) => {
      if (signal.aborted) return;
      microphonePending = false;
      capture.current = null;
      setError(voiceError(e));
      setPhase("error");
      current.abort(); // 録音に失敗したとき、文字にする裏方も止める
    });
    return () => {
      hold?.signal.removeEventListener("abort", finish);
      hold?.clear();
      releaseKey();
      current.abort();
      capture.current = null;
      owner.defaultView?.removeEventListener("pagehide", cancel);
      owner.removeEventListener("visibilitychange", hide);
    };
  }, [settings, attempt, target.hold, owner]);

  const submit = (polish: boolean) => {
    try {
      const latest = loadSettings();
      if (disabled || latest.voiceInput !== "local" || !element.isConnected ||
          element.disabled || element.readOnly || !element.getClientRects().length) throw Error("changed");
      disarmVoiceSend();
      if (paste) {
        if (polish || !paste(terminalSpeech(text))) throw Error("changed");
        close();
        element.focus();
        return;
      }
      if (!setDraft || (polish && (before.value || latest.voicePolish !== true))) throw Error("changed");
      const addition = polish ? t("voice.polishPrompt") + "\n\n" + text : text;
      const input = insertSpeech(before, element.value, addition);
      if (element.maxLength >= 0 && input.value.length > element.maxLength) throw Error("invalid");
      setDraft(input.value);
      close();
      requestAnimationFrame(() => {
        if (element.isConnected && element.value === input.value) {
          element.focus();
          element.setSelectionRange(input.cursor, input.cursor);
        }
      });
    } catch (e) {
      setError(voiceError(e));
    }
  };
  const ready = validTranscript(text) && !disabled;
  const polish = !paste && settings.voicePolish === true;
  return createPortal(<dialog ref={dialog} aria-labelledby={title} data-voice-dialog={phase}
    onCancel={(event) => { event.preventDefault(); halt(); }}
    onKeyDown={(event) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.stopPropagation();
      event.preventDefault();
      halt();
    }}
    className="fixed inset-0 m-auto max-h-[92dvh] w-[min(28rem,94vw)] max-w-none overflow-y-auto rounded-2xl bg-[var(--color-surface)] p-4 text-[var(--color-text)] shadow-xl backdrop:bg-black/25">
    <div className="space-y-3 break-words text-sm">
      <h2 id={title} className="font-semibold">{t("settingsItem.voiceInput")}{name ? " · " + name : ""}</h2>
      {phase === "preparing" && <p role="status">{t("voice.wait")}</p>}
      {phase === "recording" && <>
        <p>{t("voice.seconds", { seconds: progress.seconds })}</p>
        <meter aria-label={t("voice.mic")} className="w-full" min="0" max="1" value={progress.level} />
        <p className="text-xs">{t("voice.private")}</p>
        {liveState && liveState !== "on" && <p className="text-xs">{t(liveNote[liveState])}</p>}
      </>}
      {live && (phase === "recording" || phase === "processing") &&
        // 下から並べるので、長くなっても最後の行が見える。1秒ごとに変わるので読み上げはさせない
        <div data-testid="voice-live" className="flex max-h-[25dvh] flex-col-reverse overflow-y-auto rounded-lg border p-2">
          <p className="whitespace-pre-wrap">{live.fixed}<span className="text-[var(--color-muted)]">{live.tentative}</span></p>
        </div>}
      {phase === "processing" && <p role="status">{t("voice.transcribing")}</p>}
      {phase === "review" && <>
        <label className="block space-y-2"><span>{t("voice.preview")}</span>
          <textarea className="block max-h-[35dvh] w-full resize-y rounded-lg border bg-transparent p-2" rows={5}
            value={text} maxLength={TRANSCRIPT_LIMIT} onChange={(e) => { setText(e.currentTarget.value); setError(""); }} />
        </label>
        {text !== original && <button className="text-xs underline" type="button"
          onClick={() => { setText(original); setError(""); }}>{t("voice.original")}</button>}
        {text.trim() && !validTranscript(text) && <p role="alert">{t("voice.error.invalid")}</p>}
        {paste && <p className="text-xs">{t("voice.pasteWarning")}</p>}
        {polish && <p className="text-xs">{t(before.value ? "voice.polishEmpty" : "voice.polishNote")}</p>}
      </>}
      {error && <p role="alert">{t(error)}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="button" className={button} onClick={halt}>{t("common.cancel")}</button>
        {phase === "recording" && <button type="button" className={primary + " inline-flex items-center gap-1"}
          onClick={() => capture.current?.finish()}><Square size={12} fill="currentColor" aria-hidden />{t("voice.stopAndTranscribe")}</button>}
        {(phase === "error" || phase === "review") && <button type="button" className={button}
          onClick={() => setAttempt((n) => n + 1)}>{t("voice.retry")}</button>}
        {phase === "review" && <>
          {polish && !before.value && <button type="button" disabled={!ready} className={button}
            onClick={() => submit(true)}>{t("voice.polish")}</button>}
          <button type="button" className={primary} disabled={!ready}
            onClick={() => submit(false)}>{t(paste ? "voice.paste" : "voice.insert")}</button>
        </>}
      </div>
    </div>
  </dialog>, owner.body);
}
