"use client";

/**
 * 押して話す（右Ctrl）— 画面全体に1つだけ置く（2026-12-05 結城さん「ペインを指定した状態でボタン押せば自動的に音声録音→離したら送信」）。
 * 右Ctrl を押している間だけマイクで録音し、離したら文字にして、最後に触ったペイン（lib/push-to-talk.ts の送り先）へ送る。
 * 決まり＝lib/push-to-talk.ts／文字にする＝lib/voice-transcribe.ts
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { isTauri } from "@/lib/tauri";
import { clip, currentPttTarget, deliverPtt, notePttFocus, pttBlur, pttDown, pttInitial, pttOverdue, pttUp, type PttState, type PttTargetKind } from "@/lib/push-to-talk";
import { findVoiceEngine, transcribeVoice, VoiceError, type VoiceEngine } from "@/lib/voice-transcribe";

type View =
  | { kind: "idle" }
  | { kind: "listening"; target: PttTargetKind }
  | { kind: "transcribing" }
  | { kind: "note"; tone: "ok" | "info" | "warn" | "error"; text: string };

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") return !["button", "checkbox", "radio", "submit", "reset", "file", "range", "color", "image"].includes((el as HTMLInputElement).type);
  return (el as HTMLElement).isContentEditable === true;
}

export function PushToTalk() {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const [view, setView] = useState<View>({ kind: "idle" });
  const st = useRef<PttState>(pttInitial);
  const engine = useRef<VoiceEngine>({ kind: "none" });
  const rec = useRef<{ recorder: MediaRecorder; chunks: Blob[]; stream: MediaStream; startedAt: number } | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const note = (tone: "ok" | "info" | "warn" | "error", text: string, ms = 3500) => {
    if (noteTimer.current) clearTimeout(noteTimer.current);
    setView({ kind: "note", tone, text });
    noteTimer.current = setTimeout(() => setView({ kind: "idle" }), ms);
  };

  // 文字起こしの手段を10秒ごとに見直す（ランナーが起動した・止まった・鍵を入れた）
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    const look = async () => {
      const e = await findVoiceEngine().catch(() => ({ kind: "none" }) as VoiceEngine);
      if (alive) engine.current = e;
    };
    void look();
    const timer = setInterval(() => void look(), 10_000);
    return () => { alive = false; clearInterval(timer); };
  }, []);

  // 送り先を覚える（焦点が当たったペイン）
  useEffect(() => {
    const onFocus = (e: FocusEvent) => notePttFocus(e.target as Element | null);
    const onPointer = (e: PointerEvent) => notePttFocus(e.target as Element | null);
    document.addEventListener("focusin", onFocus, true);
    document.addEventListener("pointerdown", onPointer, true);
    return () => {
      document.removeEventListener("focusin", onFocus, true);
      document.removeEventListener("pointerdown", onPointer, true);
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    const stopRec = (): Promise<{ blob: Blob; seconds: number } | null> => {
      const r = rec.current;
      rec.current = null;
      if (!r) return Promise.resolve(null);
      return new Promise((resolve) => {
        const seconds = (Date.now() - r.startedAt) / 1000;
        r.recorder.onstop = () => {
          r.stream.getTracks().forEach((tr) => tr.stop());
          resolve({ blob: new Blob(r.chunks, { type: r.recorder.mimeType || "audio/webm" }), seconds });
        };
        try { if (r.recorder.state !== "inactive") r.recorder.stop(); else r.recorder.onstop?.(new Event("stop")); } catch { resolve(null); }
      });
    };
    const discard = () => {
      const r = rec.current;
      rec.current = null;
      if (!r) return;
      r.recorder.onstop = () => r.stream.getTracks().forEach((tr) => tr.stop());
      try { if (r.recorder.state !== "inactive") r.recorder.stop(); else r.stream.getTracks().forEach((tr) => tr.stop()); } catch { /* 止まっている */ }
    };
    const startRec = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        // 取りに行っている間に離された・取り消された
        if (st.current.phase !== "holding") { stream.getTracks().forEach((tr) => tr.stop()); return; }
        const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m));
        const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
        const chunks: Blob[] = [];
        recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
        recorder.start(250);
        rec.current = { recorder, chunks, stream, startedAt: Date.now() };
      } catch {
        st.current = pttInitial;
        note("error", tRef.current("ptt.micDenied"), 6000);
      }
    };

    const finish = async (send: boolean) => {
      const target = currentPttTarget();
      const got = await stopRec();
      if (!target) { note("warn", tRef.current("ptt.noTarget"), 6000); return; }
      if (!got || got.blob.size < 1500) { note("warn", tRef.current("ptt.empty")); return; }
      setView({ kind: "transcribing" });
      let text = "";
      try {
        text = await transcribeVoice(engine.current, got.blob, got.seconds);
      } catch (e) {
        const code = e instanceof VoiceError ? e.code : "failed";
        if (code === "no_engine") note("warn", tRef.current("ptt.noEngine"), 9000);
        else if (code === "runner_off") { note("error", tRef.current("ptt.runnerOff"), 6000); engine.current = await findVoiceEngine().catch(() => ({ kind: "none" }) as VoiceEngine); }
        else note("error", tRef.current("ptt.failed", { reason: clip(e instanceof Error ? e.message : String(e), 80) }), 6000);
        return;
      }
      if (!text) { note("warn", tRef.current("ptt.empty")); return; }
      const ok = await deliverPtt(target.id, text, send);
      if (!ok) { note("warn", tRef.current("ptt.notReady", { target: tRef.current(`ptt.target.${target.kind}`) }), 5000); return; }
      note(send ? "ok" : "info", tRef.current(send ? "ptt.sent" : "ptt.inserted", { text: clip(text) }), 2500);
    };

    const onDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const target = currentPttTarget();
      const insideTarget = !!active && !!active.closest?.("[data-ptt-id]");
      const modal = !!document.querySelector('[role="dialog"][aria-modal="true"], dialog[open]');
      // 送り先の外の入力欄（設定・検索など）に打っている途中なら、反応しない
      const eligible = !modal && (insideTarget || !isEditable(active));
      const [next, step] = pttDown(st.current, e, Date.now(), eligible);
      st.current = next;
      if (step.do === "start") {
        // 送り先が無い・文字にする手段が無いときは、マイクを開かない（離したときに、準備のしかたを出す）
        if (!target || engine.current.kind === "none") return;
        setView({ kind: "listening", target: target.kind });
        // Ctrl のショートカット（右Ctrl+C など）でマイクを一瞬開かないよう、少しだけ待ってから録音を始める
        setTimeout(() => { if (st.current.phase === "holding" && !rec.current) void startRec(); }, 150);
      } else if (step.do === "cancel") {
        if (step.why === "esc") { e.preventDefault(); e.stopPropagation(); }
        discard();
        setView({ kind: "idle" });
      }
    };
    const onUp = (e: KeyboardEvent) => {
      const [next, step] = pttUp(st.current, e, Date.now());
      st.current = next;
      if (step.do === "cancel") { discard(); setView({ kind: "idle" }); return; }
      if (step.do !== "finish") return;
      if (!currentPttTarget()) { discard(); note("warn", tRef.current("ptt.noTarget"), 6000); return; }
      if (engine.current.kind === "none") { discard(); note("warn", tRef.current("ptt.noEngine"), 9000); return; }
      void finish(step.send);
    };
    const onBlur = () => {
      const [next, step] = pttBlur(st.current);
      st.current = next;
      if (step.do === "cancel") { discard(); setView({ kind: "idle" }); }
    };
    const overdue = setInterval(() => {
      if (pttOverdue(st.current, Date.now())) { st.current = pttInitial; void finish(false); }
    }, 1000);
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", onUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keyup", onUp, true);
      window.removeEventListener("blur", onBlur);
      clearInterval(overdue);
      discard();
    };
  }, []);

  if (view.kind === "idle") return null;
  const tone =
    view.kind === "listening" ? "border-red-200 bg-red-50 text-red-700"
    : view.kind === "transcribing" ? "border-blue-200 bg-blue-50 text-blue-700"
    : view.tone === "ok" ? "border-emerald-200 bg-emerald-50 text-emerald-800"
    : view.tone === "info" ? "border-blue-200 bg-blue-50 text-blue-800"
    : view.tone === "warn" ? "border-amber-200 bg-amber-50 text-amber-800"
    : "border-red-200 bg-red-50 text-red-700";
  const text =
    view.kind === "listening" ? t("ptt.listening", { target: t(`ptt.target.${view.target}`) })
    : view.kind === "transcribing" ? t("ptt.transcribing")
    : view.text;
  return (
    <div role="status" aria-live="polite" data-testid="ptt-badge"
      className={`pointer-events-none fixed bottom-6 left-1/2 z-[9999] max-w-[720px] -translate-x-1/2 rounded-lg border px-4 py-2 text-[13px] shadow-md ${tone}`}>
      {text}
    </div>
  );
}
