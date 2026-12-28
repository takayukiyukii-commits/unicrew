"use client";

import { SettingGroup, SettingTile } from "@/components/SettingsLayout";
import { microphoneId, type MicChoice } from "@/lib/voice/microphones";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";

type Phase = "idle" | "waiting" | "listening" | "heard" | "quiet" | "unavailable" | "failed";
const duration = 10;

// 設定を開いただけでは起動しない。音量だけ測り、録音・文字起こし・送信は行わない。
export function MicrophoneTest({ choices }: { choices?: MicChoice[] } = {}) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>("idle");
  const [level, setLevel] = useState(0);
  const [seconds, setSeconds] = useState(duration);
  const current = useRef<AbortController | null>(null);
  const section = useRef<HTMLDivElement>(null);
  const active = phase === "waiting" || phase === "listening";

  useEffect(() => {
    const stop = () => current.current?.abort();
    const hide = () => { if (document.hidden) stop(); };
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", hide);
    const observer = typeof IntersectionObserver === "undefined" ? null :
      new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) stop(); });
    if (section.current) observer?.observe(section.current);
    return () => {
      observer?.disconnect();
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", hide);
      stop();
    };
  }, []);

  async function start() {
    if (current.current) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
      setPhase("unavailable");
      return;
    }
    const session = new AbortController();
    current.current = session;
    let stream: MediaStream | undefined;
    let audio: AudioContext | undefined;
    let interval: number | undefined;
    let deadline: number | undefined;
    let heard = false;
    const end = (result: Phase) => {
      if (current.current !== session) return;
      session.abort();
      setPhase(result);
    };
    session.signal.addEventListener("abort", () => {
      current.current = null;
      window.clearInterval(interval);
      window.clearTimeout(deadline);
      stream?.getTracks().forEach((track) => track.stop());
      if (audio) void audio.close().catch((error) => console.warn("マイクの音量測定を終了できませんでした", error));
      setPhase("idle");
    }, { once: true });
    setPhase("waiting");
    setLevel(0);
    setSeconds(duration);
    try {
      const id = await microphoneId(choices);
      if (session.signal.aborted) return;
      const input = await navigator.mediaDevices.getUserMedia({ audio: id ? { deviceId: { exact: id } } : true, video: false });
      // ブラウザーの確認画面を閉じる前に、利用者が設定画面から離れた場合。
      if (session.signal.aborted) {
        input.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = input;
      const track = input.getAudioTracks()[0];
      if (!track || track.readyState === "ended") return end("failed");
      track.addEventListener("ended", () => end("failed"), { once: true, signal: session.signal });
      audio = new AudioContext();
      const analyser = audio.createAnalyser();
      analyser.fftSize = 2048;
      audio.createMediaStreamSource(input).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const started = performance.now();
      deadline = window.setTimeout(() => end(audio?.state !== "running" ? "failed" : heard ? "heard" : "quiet"), duration * 1000);
      if (audio.state === "suspended") await audio.resume();
      if (session.signal.aborted) return;
      setPhase("listening");
      interval = window.setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        const rms = Math.sqrt(energy / samples.length);
        if (rms > .01) heard = true;
        setLevel(Math.min(100, Math.round(rms * 500)));
        setSeconds(Math.max(0, duration - Math.floor((performance.now() - started) / 1000)));
      }, 100);
    } catch {
      end("failed");
    }
  }

  return (
    <SettingGroup ref={section} item="microphone" heading={<h4 id="mic-test-heading">{t("settingsItem.microphone")}</h4>}
      className="space-y-2 text-[13px]" aria-labelledby="mic-test-heading">
      <p className="text-xs text-[var(--color-muted)]">{t("mic.local")}</p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" data-testid="setting-microphone"
          className="rounded-lg bg-slate-100 px-3 py-2 font-medium text-slate-900 hover:bg-slate-200"
          onClick={() => active ? current.current?.abort() : void start()}><SettingTile item="microphone" />
          {t(active ? "mic.stop" : "mic.start")}
        </button>
        {phase === "listening" && <>
          <meter min={0} max={100} value={level} aria-label={t("mic.level")} className="h-4 w-36" />
          <span className="tabular-nums">{t("mic.seconds", { seconds })}</span>
        </>}
      </div>
      <p role="status" className="text-xs empty:hidden">
        {phase !== "idle" && t(`mic.${phase}`)}
      </p>
    </SettingGroup>
  );
}
