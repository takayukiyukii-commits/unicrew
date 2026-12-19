"use client";

/**
 * 押して話す（右Alt）— 画面全体に1つだけ置く（2026-12-05・ペインを選んでボタンを押すと録音、離すと送る）。
 * 右Altを離すと文字にする。外部を使う回は、録音と送信先、届いた文を順に確認する。
 * 決まり＝lib/push-to-talk.ts／文字にする＝lib/voice-transcribe.ts
 *
 * 監査 ptt-r1 で直したこと：
 * - 押し直しでマイクを開き直したとき、前のマイクを必ず閉じる（録音ごとの番号で、古い取得は捨てる）
 * - 送り先と相手の印は「押したとき」に決める（話している間に別のペインを触っても、RUNner の仕事の回が変わっても、違う所へ送らない）
 * - 無音（話していない）は文字にしない＝費用をかけない
 * - 端末内で文字にして送れなかった言葉はクリップボードに残す
 * 利用者のふりの回（F2〜F7）・監査 ptt-r2 で直したこと：
 * - 画面の知らせは「実際にどうなったか」（送った／入れただけ／AI が許可の確認を待っていたので入れなかった）で出す
 * - マイクの準備ができるまでは「準備しています」、録音が始まってから「聞いています」
 * - Shift を押したら表示も「入れます（送りません）」に変える。送り先はペインの番号つきで出す
 * - 文字起こしの手段が無いと覚えていても、押したときに見直す（鍵を入れた直後でも使える）
 * - 録音の準備の途中で失敗しても、音量計とタイマーを必ず片付ける
 *
 * 短く押して離したとき（Windows）は、録音せずに、送り先へカーソルを置いて OS の音声入力を開く（話すそばから文字が入る）。
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { isTauri, writeClipboardText } from "@/lib/tauri";
import { clip, currentPttTarget, deliverPtt, focusPtt, notePttFocus, pttBlur, pttCovered, pttDown, pttInitial, pttOverdue, pttUp, rmsOf, SILENCE_RMS, snapPtt, type PttState, type PttTargetKind } from "@/lib/push-to-talk";
import { findVoiceEngine, keepsVoiceLocal, transcribeVoice, VoiceError, type VoiceEngine } from "@/lib/voice-transcribe";
import { useRecordingReview } from "./ApiReview";
import { startSystemDictation, tapEnabled } from "@/lib/voice/system";
import { hintSeen, markHintSeen } from "@/lib/notices";
import { loadSettings } from "@/lib/storage";
import { microphoneId } from "@/lib/voice/microphones";
import { disarmVoiceSend } from "@/lib/voice-send";

type View =
  | { kind: "idle" }
  /** ready＝録音が始まった（それまでは「マイクを準備しています」）／insert＝Shift も押した＝離すと入れるだけ／label＝送り先の名前 */
  | { kind: "listening"; ready: boolean; insert: boolean; label: string }
  | { kind: "transcribing" }
  /** 押している間の案内（確かめている・送り先が無い・文字にする準備が無い）。離すと消える */
  | { kind: "hold"; tone: "info" | "warn"; text: string }
  | { kind: "note"; tone: "ok" | "info" | "warn" | "error"; text: string };

/** 短押しだったときに使う、押した瞬間の様子 */
type Tap = { target: { id: string; kind: PttTargetKind; label: string; mark: unknown } | null; active: Element | null };

/** 札を出してマイクを開くまでの待ち。短押しと Alt のショートカット（右Alt+Tab など）では、どちらも起こさない */
const HOLD_DELAY_MS = 250;

type Rec = {
  gen: number;
  recorder: MediaRecorder;
  chunks: Blob[];
  stream: MediaStream;
  startedAt: number;
  /** 音量を見る（無音を送らない）。作れなければ null＝無音の判定はしない */
  meter: { ctx: AudioContext; timer: ReturnType<typeof setInterval>; peak: number } | null;
};

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") return !["button", "checkbox", "radio", "submit", "reset", "file", "range", "color", "image"].includes((el as HTMLInputElement).type);
  return (el as HTMLElement).isContentEditable === true;
}

/** ランナーが結果に書いた理由の記号（network・too_old・http_404 など）を、読める文にする。文で来た理由（サーバーの日本語）はそのまま */
function reasonText(raw: string, t: (k: string, v?: Record<string, string | number>) => string): string {
  const r = raw.trim();
  if (r === "network" || /^http_5\d\d$/.test(r) || /^http_404$/.test(r)) return t("ptt.reason.server");
  if (r === "too_old") return t("ptt.reason.tooOld");
  if (r === "too_big") return t("ptt.reason.tooBig");
  if (r === "empty" || r === "unreadable") return t("ptt.reason.empty");
  if (/^[a-z0-9_]+$/i.test(r)) return t("ptt.reason.other", { code: r });
  return clip(r, 80);
}

function closeRec(r: Rec) {
  if (r.meter) {
    clearInterval(r.meter.timer);
    void r.meter.ctx.close().catch(() => {});
  }
  r.stream.getTracks().forEach((tr) => tr.stop());
}

/** 設定で選んだマイクで録音を始める。外れていて使えなければ、端末の標準マイクにする */
async function openMic(): Promise<MediaStream> {
  let id = "";
  try { id = await microphoneId(loadSettings().voiceMicrophones); } catch { id = ""; }
  if (id) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: id } } });
    } catch (e) {
      // 許可されていないときは、標準のマイクでも同じなので聞き直さない
      if (e instanceof DOMException && e.name === "NotAllowedError") throw e;
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio: true });
}

export function PushToTalk() {
  const { t } = useTranslation();
  const { review, dialog } = useRecordingReview();
  const tRef = useRef(t);
  tRef.current = t;
  const [view, setView] = useState<View>({ kind: "idle" });
  const st = useRef<PttState>(pttInitial);
  const engine = useRef<VoiceEngine>({ kind: "none" });
  const rec = useRef<Rec | null>(null);
  /** 録音ごとの番号。押すたび・取り消すたびに進める＝古いマイクの取得が後から届いても使わない */
  const gen = useRef(0);
  /** 押したときに決めた送り先と相手の印 */
  const pressed = useRef<{ id: string; label: string; mark: unknown; insertOnly: boolean; engine: VoiceEngine } | null>(null);
  /** 押したのに録音しなかった理由（離したときの案内に使う。離すまでに送り先を選んでも「鍵を入れて」とは言わない・監査 ptt-r2） */
  const whyNot = useRef<"noTarget" | "noEngine" | null>(null);
  const tap = useRef<Tap>({ target: null, active: null });
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 届ける順番の列。押した順に1件ずつ届ける（文字にするのを待つ間に次を話しても、2件が混ざって1つの指示にならない・監査 ptt-r4） */
  const deliverChain = useRef<Promise<void>>(Promise.resolve());

  /** 次の録音を押している間に届いた、前の回の知らせ（押している表示を上書きしない。離した後に出す・監査 ptt-r7） */
  //   注意・失敗だけを回ごとにためる（成功で上書きしない）。次に知らせを出すとき、まとめて1つにして出す（監査 ptt-r8）
  const late = useRef<{ tone: "warn" | "error"; text: string; ms: number }[]>([]);
  const note = (tone: "ok" | "info" | "warn" | "error", text: string, ms = 3500) => {
    if (st.current.phase === "holding") {
      if ((tone === "warn" || tone === "error") && late.current.length < 5) late.current.push({ tone, text, ms });
      return;
    }
    const prior = late.current;
    late.current = [];
    if (prior.length) {
      const all = [...prior, { tone, text, ms }];
      tone = all.some((x) => x.tone === "error") ? "error" : "warn";
      text = all.map((x) => x.text).join(" ／ ");
      ms = Math.max(...all.map((x) => x.ms)) + 2000 * prior.length;
    }
    if (noteTimer.current) clearTimeout(noteTimer.current);
    setView({ kind: "note", tone, text });
    // 消すのは、この知らせがまだ出ているときだけ（次の聞き取りの表示を消さない・利用者のふりの回 F11）
    noteTimer.current = setTimeout(() => setView((v) => (v.kind === "note" ? { kind: "idle" } : v)), ms);
  };
  /** 押していないときに、たまっていた前の回の知らせを出す（送った・入れただけは出さない＝注意と失敗だけ） */
  const flushLate = () => {
    if (st.current.phase === "holding") return;
    const l = late.current.pop();
    if (l) note(l.tone, l.text, l.ms); // 残りは note がまとめて出す
  };
  /** 知らせ以外の表示に切り替える（前の知らせを消す時計も止める） */
  const show = (v: View) => {
    if (noteTimer.current) { clearTimeout(noteTimer.current); noteTimer.current = null; }
    setView(v);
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
    const stopRec = (): Promise<{ blob: Blob; seconds: number; silent: boolean } | null> => {
      const r = rec.current;
      rec.current = null;
      if (!r) return Promise.resolve(null);
      return new Promise((resolve) => {
        const seconds = (Date.now() - r.startedAt) / 1000;
        const silent = !!r.meter && r.meter.peak < SILENCE_RMS;
        const done = () => {
          closeRec(r);
          resolve({ blob: new Blob(r.chunks, { type: r.recorder.mimeType || "audio/webm" }), seconds, silent });
        };
        r.recorder.onstop = done;
        try { if (r.recorder.state !== "inactive") r.recorder.stop(); else done(); } catch { closeRec(r); resolve(null); }
      });
    };
    const discard = () => {
      gen.current++;
      pressed.current = null;
      const r = rec.current;
      rec.current = null;
      if (!r) return;
      r.recorder.onstop = null;
      try { if (r.recorder.state !== "inactive") r.recorder.stop(); } catch { /* 止まっている */ }
      closeRec(r);
    };
    const startRec = async (myGen: number) => {
      let stream: MediaStream | null = null;
      let meter: Rec["meter"] = null;
      try {
        stream = await openMic();
        // 取りに行っている間に離された・取り消された・押し直された＝この取得は使わない（マイクを必ず閉じる）
        if (myGen !== gen.current || st.current.phase !== "holding" || rec.current) { stream.getTracks().forEach((tr) => tr.stop()); return; }
        const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m));
        const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
        const chunks: Blob[] = [];
        recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
        let ctx: AudioContext | null = null;
        try {
          ctx = new AudioContext();
          const an = ctx.createAnalyser();
          an.fftSize = 2048;
          ctx.createMediaStreamSource(stream).connect(an);
          const buf = new Float32Array(an.fftSize);
          const m = { ctx, timer: setInterval(() => { an.getFloatTimeDomainData(buf); m.peak = Math.max(m.peak, rmsOf(buf)); }, 100), peak: 0 };
          meter = m;
        } catch {
          // 音量計は作れなかった＝無音の判定はしない。作りかけの部品は閉じる
          if (ctx && !meter) void ctx.close().catch(() => {});
          meter = null;
        }
        recorder.start(250);
        rec.current = { gen: myGen, recorder, chunks, stream, startedAt: Date.now(), meter };
        meter = null;
        // 録音が始まった＝ここから「聞いています」
        setView((v) => (v.kind === "listening" ? { ...v, ready: true } : v));
      } catch {
        // 録音に登録できなかった音量計・タイマーも片付ける（監査 ptt-r2）
        if (meter) { clearInterval(meter.timer); void meter.ctx.close().catch(() => {}); meter = null; }
        stream?.getTracks().forEach((tr) => tr.stop());
        if (myGen !== gen.current) return;
        st.current = pttInitial;
        pressed.current = null;
        note("error", tRef.current("ptt.micDenied"), 6000);
      }
    };

    const finish = async (send: boolean) => {
      const target = pressed.current;
      pressed.current = null;
      gen.current++;
      // 列に並ぶ（前の分が届き終わるまで、この分は届けない）。どの道で終わっても必ず列を進める
      const prev = deliverChain.current;
      let release = () => {};
      deliverChain.current = new Promise<void>((r) => { release = r; });
      try {
        await finishInner(send, target, prev);
      } finally {
        // 列を進めるのは、前の分が終わってから（この回が無音・失敗で早く終わっても、後ろが前を追い越さない・監査 ptt-r7）
        void prev.then(release, release);
        flushLate();
      }
    };
    const finishInner = async (send: boolean, target: typeof pressed.current, prev: Promise<void>) => {
      const got = await stopRec();
      if (!target) { note("warn", tRef.current("ptt.noTarget"), 6000); return; }
      // 無音・ほぼ空＝文字にしない（費用をかけない）
      if (!got || got.blob.size < 1500 || got.silent) { note("warn", tRef.current("ptt.empty")); return; }
      // 次の録音を押している間は、その表示を上書きしない
      if (st.current.phase !== "holding") setView({ kind: "transcribing" });
      let text = "";
      let reviewed = false;
      try {
        if (target.engine.kind !== "local") await prev;
        text = await transcribeVoice(target.engine, got.blob, got.seconds, (request) => {
          reviewed = true;
          return review(request);
        });
      } catch (e) {
        const code = e instanceof VoiceError ? e.code : "failed";
        if (code === "no_engine") note("warn", tRef.current("ptt.noEngine"), 9000);
        else if (code === "no_local") note("warn", tRef.current("ptt.noLocal"), 9000);
        else if (code === "cancelled") note("info", tRef.current("paid.cancelled"));
        else if (code === "local" || code === "cloud") note("error", tRef.current((e as VoiceError).message), 6000);
        else if (code === "runner_off") { note("error", tRef.current("ptt.runnerOff"), 6000); engine.current = await findVoiceEngine().catch(() => ({ kind: "none" }) as VoiceEngine); }
        else note("error", tRef.current("ptt.failed", { reason: reasonText(e instanceof Error ? e.message : String(e), tRef.current) }), 6000);
        return;
      }
      if (!text) { note("warn", tRef.current("ptt.empty")); return; }
      await prev;
      const wantSend = send && !target.insertOnly;
      if (reviewed && !await review({ kind: "result", text, label: target.label, send: wantSend })) {
        note("info", tRef.current("paid.cancelled"));
        return;
      }
      const r = await deliverPtt(target.id, text, wantSend, target.mark);
      if (r === false || r === "waiting" || r === "changed") {
        if (reviewed) { note("warn", tRef.current("paid.targetChanged"), 8000); return; }
        // 送れなかった言葉は捨てない＝クリップボードに残す
        let copied = false;
        try { copied = await writeClipboardText(text); } catch { copied = false; }
        if (r === "changed") { note("warn", tRef.current(copied ? "ptt.changedCopied" : "ptt.changed"), 8000); return; }
        if (r === "waiting") { note("warn", tRef.current(copied ? "ptt.waitingCopied" : "ptt.waiting", { target: target.label }), 8000); return; }
        note("warn", copied ? tRef.current("ptt.notReadyCopied", { target: target.label }) : tRef.current("ptt.notReady", { target: target.label }), 7000);
        return;
      }
      // 知らせは実際にどうなったかで選ぶ（ふつうのシェル・仕事が動いていない等は「入れただけ」）
      const sent = r === true && send;
      // 送るつもりだったのに入れただけになった（その間に AI が動き出した等）＝注意として出す（見落とすと送られないまま残る・監査 ptt-r8）
      note(sent ? "ok" : wantSend ? "warn" : "info", tRef.current(sent ? "ptt.sent" : "ptt.inserted", { text: clip(text) }), sent ? 2500 : wantSend ? 6000 : 4000);
    };

    /** 声を外へ出さない設定の人への案内。触れるたびに出るとじゃまなので、最初の1回だけ */
    const tapLocalOnce = () => {
      const hint = "ptt-tap-local";
      if (hintSeen(hint, window.localStorage)) return;
      markHintSeen(hint, window.localStorage);
      note("info", tRef.current("ptt.tapLocal"), 6000);
    };

    /** 短く押して離した＝送り先にカーソルを置いて、OS の音声入力を開く。1つでも合わなければ開かない */
    const openDictation = async (from: Tap) => {
      const settings = loadSettings();
      if (!tapEnabled(settings)) return;
      if (keepsVoiceLocal(settings)) { tapLocalOnce(); return; }
      const before = document.activeElement;
      if (pttCovered(before)) return;
      const to = from.target;
      if (!to) { note("warn", tRef.current("ptt.tapNoTarget"), 6000); return; }
      if (snapPtt(to.id) !== to.mark) { note("warn", tRef.current("ptt.tapChanged"), 6000); return; }
      const otherBox = () => note("warn", tRef.current("ptt.tapOtherBox"), 6000);
      if (isEditable(before) && before !== from.active) { otherBox(); return; }
      const placed = focusPtt(to.id);
      if (placed === "waiting") { note("warn", tRef.current("ptt.waiting", { target: to.label }), 6000); return; }
      if (!placed) { note("warn", tRef.current("ptt.tapNoFocus"), 6000); return; }
      // 同じ画面の別の欄（検索など）で打っていた＝そこへ話すつもりかもしれない。カーソルを戻して、開かない
      if (isEditable(before) && document.activeElement !== before) {
        (before as HTMLElement).focus();
        otherBox();
        return;
      }
      try {
        if (await startSystemDictation() === "started") {
          // 「送信」と言って送れるのはターミナルだけ（会話と RUNner の欄は、入力欄に入るだけ）
          note("info", tRef.current(to.kind === "terminal" ? "voice.started" : "voice.startedDraft"), 6000);
        } else tapLocalOnce();
      } catch (e) {
        note("error", e instanceof Error ? e.message : String(e), 7000);
      }
    };

    const onDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const target = currentPttTarget();
      const insideTarget = !!active && !!active.closest?.("[data-ptt-id]");
      const modal = pttCovered(active);
      // 送り先の外の入力欄（設定・検索など）に打っている途中なら、反応しない
      const eligible = !modal && (insideTarget || !isEditable(active));
      const prevNoSend = st.current.noSend;
      const [next, step] = pttDown(st.current, e, Date.now(), eligible);
      st.current = next;
      // 押している途中で Shift も押した＝離すと入れるだけ。表示も変える（利用者のふりの回 F5）
      if (step.do === "none" && next.phase === "holding" && next.noSend && !prevNoSend) setView((v) => (v.kind === "listening" ? { ...v, insert: true } : v));
      // 右Alt を押して離すだけで窓のメニューに焦点が移らないよう、聞き始めた押し方は既定の動きを止める（右側の Ctrl から変更・2026-12-05）
      if (step.do === "start") e.preventDefault();
      if (step.do === "start") {
        gen.current++;
        whyNot.current = null;
        // Windows の音声入力の「送信」の合図と重ねない
        disarmVoiceSend();
        const myGen = gen.current;
        const pressedAt = Date.now();
        const held = (then: () => void) => setTimeout(() => {
          if (myGen === gen.current && st.current.phase === "holding") then();
        }, Math.max(0, HOLD_DELAY_MS - (Date.now() - pressedAt)));
        // 送り先が無いときは、マイクを開かない。押している間から、選び方を出す（利用者のふりの回 F10）
        if (!target) {
          tap.current = { target: null, active };
          pressed.current = null;
          whyNot.current = "noTarget";
          held(() => show({ kind: "hold", tone: "warn", text: tRef.current("ptt.holdNoTarget") }));
          return;
        }
        const label = target.label ?? tRef.current(`ptt.target.${target.kind}`);
        // 相手の印（RUNner の仕事の回）は押した瞬間に取る（手段の見直しを待つ間に回が替わっても、押したときの回にしか送らない・監査 ptt-r6）
        const mark = snapPtt(target.id);
        tap.current = { target: { id: target.id, kind: target.kind, label, mark }, active };
        const begin = () => {
          // 「入れます（送りません）」と出した回は、あとで送り先が送れる状態になっても送らない（監査 ptt-r7）
          pressed.current = { id: target.id, label, mark, insertOnly: target.insertOnly, engine: engine.current };
          // 入れるだけになるのは、Shift を押した（いまの状態で見る＝確かめている間に押しても合う・F5）か、送り先が入れるだけのとき（ふつうのシェル等・F4）
          held(() => {
            show({ kind: "listening", ready: false, insert: st.current.noSend || target.insertOnly, label });
            if (!rec.current) void startRec(myGen);
          });
        };
        if (engine.current.kind !== "none") { begin(); return; }
        // 手段が無いと覚えていても、いま見直す（鍵を入れた直後・ランナーを起動した直後でも使える・F3）
        pressed.current = null;
        whyNot.current = "noEngine";
        held(() => { if (whyNot.current === "noEngine") show({ kind: "hold", tone: "info", text: tRef.current("ptt.checking") }); });
        void findVoiceEngine().catch(() => ({ kind: "none" }) as VoiceEngine).then((found) => {
          engine.current = found;
          if (myGen !== gen.current || st.current.phase !== "holding") return;
          if (found.kind === "none") {
            held(() => show({ kind: "hold", tone: "warn", text: tRef.current(found.local ? "ptt.holdNoLocal" : "ptt.holdNoEngine") }));
            return;
          }
          whyNot.current = null;
          begin();
        });
      } else if (step.do === "cancel") {
        if (step.why === "esc") { e.preventDefault(); e.stopPropagation(); }
        discard();
        setView({ kind: "idle" });
        flushLate();
      }
    };
    const onUp = (e: KeyboardEvent) => {
      const [next, step] = pttUp(st.current, e, Date.now());
      st.current = next;
      if (step.do !== "none") e.preventDefault();
      if (step.do === "cancel") {
        discard();
        setView({ kind: "idle" });
        // 前の回の知らせは、短押しの知らせとまとめて出す（note が1つにする）
        void openDictation(tap.current).finally(flushLate);
        return;
      }
      if (step.do !== "finish") return;
      if (!pressed.current) {
        const why = whyNot.current;
        discard();
        whyNot.current = null;
        if (why === "noEngine") note("warn", tRef.current(engine.current.kind === "none" && engine.current.local ? "ptt.noLocal" : "ptt.noEngine"), 9000);
        else note("warn", tRef.current("ptt.noTarget"), 6000);
        return;
      }
      void finish(step.send);
    };
    const onBlur = () => {
      const [next, step] = pttBlur(st.current);
      st.current = next;
      if (step.do === "cancel") { discard(); setView({ kind: "idle" }); flushLate(); }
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
    // flushLate は ref と setView だけを使う（最初の描画のものを使い続けてよい）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (dialog) return dialog;
  if (view.kind === "idle") return null;
  const tone =
    view.kind === "hold" ? (view.tone === "info" ? "border-slate-200 bg-slate-50 text-slate-700" : "border-amber-200 bg-amber-50 text-amber-800")
    : view.kind === "listening" ? (!view.ready ? "border-slate-200 bg-slate-50 text-slate-700" : view.insert ? "border-amber-200 bg-amber-50 text-amber-800" : "border-red-200 bg-red-50 text-red-700")
    : view.kind === "transcribing" ? "border-blue-200 bg-blue-50 text-blue-700"
    : view.tone === "ok" ? "border-emerald-200 bg-emerald-50 text-emerald-800"
    : view.tone === "info" ? "border-blue-200 bg-blue-50 text-blue-800"
    : view.tone === "warn" ? "border-amber-200 bg-amber-50 text-amber-800"
    : "border-red-200 bg-red-50 text-red-700";
  const text =
    view.kind === "listening" ? (!view.ready ? t("ptt.preparing") : t(view.insert ? "ptt.listeningInsert" : "ptt.listening", { target: view.label }))
    : view.kind === "transcribing" ? t("ptt.transcribing")
    : view.text;
  return (
    <div role="status" aria-live="polite" data-testid="ptt-badge"
      className={`pointer-events-none fixed bottom-6 left-1/2 z-[9999] max-w-[720px] -translate-x-1/2 rounded-lg border px-4 py-2 text-[13px] shadow-md ${tone}`}>
      {text}
    </div>
  );
}
