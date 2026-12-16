// T3 Code 64fe9a63 apps/web/src/speech/browserPcmCapture.ts、packages/shared/src/speech.ts
// をもとに、外部へ送らず、停止後に最大60秒のPCMを端末内だけで渡す。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
export const SPEECH_SECONDS = 60;
const rate = 16_000;
const maximum = SPEECH_SECONDS * rate;
const sample16 = (value: number) => {
  const sample = Math.max(-1, Math.min(1, value));
  return Math.round(sample < 0 ? sample * 32768 : sample * 32767);
};
const base64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 16_384) binary += String.fromCharCode(...bytes.subarray(i, i + 16_384));
  return btoa(binary);
};
const release = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

/** 話している途中の音。長さも無音も見ず、そのまま s16le にする */
export function encodeChunks(chunks: Float32Array[]) {
  const buffer = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0) * 2);
  const pcm = new DataView(buffer.buffer);
  let i = 0;
  for (const chunk of chunks) for (const value of chunk) pcm.setInt16(2 * i++, sample16(value), true);
  return base64(buffer);
}

export function encodeSpeech(chunks: Float32Array[], trim: boolean) {
  const count = Math.min(maximum, chunks.reduce((size, chunk) => size + chunk.length, 0));
  const buffer = new Uint8Array(count * 2);
  const pcm = new DataView(buffer.buffer);
  let i = 0;
  let first = count;
  let last = 0;
  for (const chunk of chunks) {
    for (const value of chunk) {
      if (i >= count) break;
      if (Math.abs(value) >= 0.003) {
        first = Math.min(first, i);
        last = i;
      }
      pcm.setInt16(i * 2, sample16(value), true);
      i++;
    }
  }
  if (count < rate / 4 || first === count) throw Error("silent");
  // 語頭と語尾の0.3秒は残す。発話途中の間や、小さな声は削らない。
  const start = trim ? Math.max(0, first - 4800) * 2 : 0;
  const end = trim ? Math.min(count, last + 4801) * 2 : buffer.length;
  return base64(buffer.subarray(start, end));
}

export type Capture = { finish: () => void };
export type CaptureProgress = { seconds: number; level: number };

export async function recordSpeech(
  signal: AbortSignal,
  trim: boolean,
  ready: (capture: Capture) => void,
  onProgress: (value: CaptureProgress) => void,
  deviceId?: string,
  /** 録音しながら、今届いた音（約0.1秒分）を渡す。全部つなぐと、止めた後に変換する音と同じになる */
  onChunk?: (chunk: Float32Array) => void,
): Promise<string> {
  signal.throwIfAborted();
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") throw Error("capture");
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let node: AudioWorkletNode | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let guard: ReturnType<typeof setTimeout> | undefined;
  let rejectCapture: ((error: Error) => void) | undefined;
  const chunks: Float32Array[] = [];
  const cleanup = () => {
    if (timer !== undefined) clearTimeout(timer);
    if (guard !== undefined) clearTimeout(guard);
    if (stream) release(stream);
    stream = undefined;
    source?.disconnect();
    node?.disconnect();
    node?.port.close();
    if (context && context.state !== "closed") void context.close().catch(() => console.warn("voice.context.close"));
    context = undefined;
  };
  const abort = () => {
    cleanup();
    rejectCapture?.(Error("canceled"));
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true, video: false });
    // 利用者が権限確認中に閉じた場合は、許可が遅れて返っても録音しない。
    signal.throwIfAborted();
    context = new AudioContext();
    const script = process.env.NEXT_PUBLIC_UNICREW_VOICE_PROCESSOR;
    if (!script) throw Error("capture");
    const moduleUrl = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
    try {
      await context.audioWorklet.addModule(moduleUrl);
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }
    signal.throwIfAborted();
    await context.resume();
    signal.throwIfAborted();
    source = context.createMediaStreamSource(stream);
    const worklet = new AudioWorkletNode(context, "unicrew-voice", { channelCount: 1 });
    node = worklet;
    const mic = stream;
    const input = source;
    return await new Promise<string>((resolve, reject) => {
      let finishing = false;
      let length = 0;
      const lost = () => reject(Error("capture"));
      rejectCapture = reject;
      const finish = () => {
        if (finishing || signal.aborted) return;
        finishing = true;
        clearTimeout(timer);
        worklet.port.postMessage("stop");
        release(mic);
        guard = setTimeout(lost, 3000);
      };
      mic.getAudioTracks().forEach((track) => track.addEventListener("ended", lost, { once: true }));
      worklet.onprocessorerror = lost;
      worklet.port.onmessage = ({ data }: MessageEvent<Float32Array | number | "stopped">) => {
        if (signal.aborted) return;
        if (data === "stopped") {
          try {
            resolve(encodeSpeech(chunks, trim));
          } catch (error) {
            reject(error);
          }
        } else if (typeof data === "number") {
          onProgress({ seconds: Math.floor(length / rate), level: data });
        } else if (length < maximum) {
          chunks.push(data);
          length += data.length;
          try {
            onChunk?.(data);
          } catch {
            console.warn("voice.live"); // 途中の文字が出せなくても、録音は続ける
          }
          if (length >= maximum) finish();
        }
      };
      input.connect(worklet);
      worklet.connect(context!.destination);
      worklet.port.postMessage("start");
      timer = setTimeout(finish, SPEECH_SECONDS * 1000);
      ready({ finish });
    });
  } catch (error) {
    if (signal.aborted) throw Error("canceled");
    if (error instanceof DOMException && error.name === "NotAllowedError") throw Error("denied");
    if (error instanceof Error && error.message === "silent") throw error;
    throw Error("capture");
  } finally {
    signal.removeEventListener("abort", abort);
    cleanup();
    chunks.length = 0;
  }
}
