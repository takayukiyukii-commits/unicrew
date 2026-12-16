// 話している間の文字（端末内の Whisper だけ）。約1秒ごとに音を渡し、途中の文字を受け取る。
// 途中の文字は画面の目安。下書きへ入るのは、止めた後に全体を変換し直した文字だけ。
import { encodeChunks } from "./capture";
import type { SpeechLanguage, VoiceModel } from "./local";
import { openLive, type LivePart } from "./native";

const RATE = 16_000;
/** 途中の変換1回がこれを超えたら、その録音では途中の文字を出すのをやめる */
const SLOW_MS = 6_000;

export type LiveText = { fixed: string; tentative: string };
export type LiveState = "loading" | "on" | "slow" | "off";
export type Live = ReturnType<typeof startLive>;

/** 前回と同じだった前半を濃く出す。絵文字などの途中では切らない */
export function splitLive(prev: string, next: string): LiveText {
  const parts = (text: string) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)];
  const before = parts(prev);
  const at = parts(next).find((part, i) => part.segment !== before[i]?.segment)?.index ?? next.length;
  return { fixed: next.slice(0, at), tentative: next.slice(at) };
}

export function startLive({ model, language, signal, onText, onState }: {
  model: VoiceModel;
  language: SpeechLanguage;
  signal: AbortSignal;
  onText: (text: LiveText) => void;
  onState: (state: LiveState) => void;
}) {
  const session = openLive(model, language, signal);
  let waiting: Float32Array[] = [];
  let size = 0;
  let busy = false;
  let stopped = false;
  let shown = "";
  let next = 0;
  const stop = (state?: LiveState) => {
    if (!stopped && state && !signal.aborted) onState(state);
    stopped = true;
    waiting = [];
  };
  session.result.catch(() => stop("off"));

  const send = async () => {
    const pcm = encodeChunks(waiting);
    waiting = [];
    size = 0;
    busy = true;
    const start = performance.now();
    let part: LivePart;
    try {
      part = await session.push(pcm);
    } catch {
      return stop("off");
    }
    busy = false;
    if (stopped || signal.aborted) return;
    if (part.state === "loading") return;
    const took = performance.now() - start;
    if (part.text) onText(splitLive(shown, part.text));
    shown = part.text;
    if (took > SLOW_MS) return stop("slow");
    onState("on");
    // 変換にかかった分は休む（話している間ずっと PC を使い切らない）
    next = performance.now() + Math.max(1_000, took);
  };

  onState("loading");
  return {
    push(chunk: Float32Array) {
      if (stopped) return;
      waiting.push(chunk);
      size += chunk.length;
      if (!busy && size >= RATE && performance.now() >= next) void send();
    },
    /** 全体を変換し直した文字。裏方が使えなければ、止まったことを確かめてから null（呼び出し側が今までの変換へ戻す） */
    async finish(encoded: string): Promise<string | null> {
      stop();
      await session.finish(encoded).catch(() => session.cancel()).catch(() => false);
      try {
        return await session.result;
      } catch (e) {
        if (signal.aborted) throw Error("canceled");
        if (String(e) === "silent") throw e;
        return null;
      }
    },
  };
}
