/**
 * 押して話す（右Alt）の声を文字にする（2026-12-05）。
 *
 * 0. 設定の「音声入力」で「この端末で文字にする」を選んでいる＝必ずこの端末の中で文字にする。
 *    準備ができていなくても、ほかの手段へは切り替えない（声を外へ送らない約束のため）
 * 1. RUNner につないだ PC（ランナー 0.8.7 以降が動いている）＝ランナーの声の受け箱（<置き場>/.run-control/_voice/）に置き、
 *    ランナーが会社の鍵で文字にして返す（UNICREW は鍵を持たない・費用は RUNner の AI の月の上限に数える）
 * 2. つないでいない PC で、設定に自分の OpenAI の鍵がある＝それで文字にする（前からある transcribe_audio）
 * 3. どちらも無い＝"no_engine"（画面で、準備のしかたを案内する）
 */
import { fsRename, getOpenAiApiKey, isTauri, pathExists, readTextFile, transcribeAudio, writeTextFile } from "@/lib/tauri";
import { RUN_DIR_CANDIDATES } from "@/lib/office/run-link";
import { loadSettings } from "@/lib/storage";
import { getLocale } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { checkedModel, formatSpeech, speechLanguage, voiceError } from "@/lib/voice/local";
import { encodeSpeech, SPEECH_SECONDS } from "@/lib/voice/capture";
import { transcribeLocal, voiceInventory } from "@/lib/voice/native";
import { extOfMime, newVoiceId, parseVoiceResult, refusedBeforeCharge, rmsOf, RUNNER_RESULT_WAIT_MS, runnerAlive, voiceDir, voiceFileName } from "@/lib/push-to-talk";

/** none の local＝この端末で文字にする設定なのに、準備ができていない（外へは切り替えない） */
export type VoiceEngine = { kind: "runner"; dir: string } | { kind: "own" } | { kind: "local" } | { kind: "none"; local?: boolean };

/** 声を外へ送らない設定か。読めない値が入っていても、外へ送らないほうに倒す */
export function keepsVoiceLocal(settings: Pick<AppSettings, "voiceInput">): boolean {
  return settings.voiceInput !== undefined;
}

/** いま使える文字起こしの手段（端末内を選んでいればそれだけ。そうでなければランナーを先に見る） */
export async function findVoiceEngine(): Promise<VoiceEngine> {
  if (!isTauri()) return { kind: "none" };
  const settings = loadSettings();
  if (keepsVoiceLocal(settings)) {
    try {
      checkedModel(settings, await voiceInventory());
      return { kind: "local" };
    } catch {
      return { kind: "none", local: true };
    }
  }
  for (const base of RUN_DIR_CANDIDATES) {
    const dir = voiceDir(base);
    try {
      if (!(await pathExists(`${dir}/.alive`))) continue;
      if (runnerAlive(await readTextFile(`${dir}/.alive`))) return { kind: "runner", dir };
    } catch {
      /* 読めない候補は飛ばす */
    }
  }
  try {
    if (await getOpenAiApiKey()) return { kind: "own" };
  } catch {
    /* 鍵を読めない＝無いとみなす */
  }
  return { kind: "none" };
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < buf.length; i += step) bin += String.fromCharCode(...buf.subarray(i, i + step));
  return btoa(bin);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function hasOwnKey(): Promise<boolean> {
  try {
    return !!(await getOpenAiApiKey());
  } catch {
    return false;
  }
}

export class VoiceError extends Error {
  /** no_local・local＝この端末の中での文字起こし。local の message は画面に出す文の鍵 */
  constructor(public code: "no_engine" | "no_local" | "local" | "runner_off" | "failed", message: string = code) {
    super(message);
  }
}

const SPEECH_RATE = 16_000;

/** 端末の中の変換が1回に受ける形（16kHz・1チャンネル）に直す */
async function toSpeech(blob: Blob): Promise<Float32Array> {
  const audio = await new OfflineAudioContext(1, 1, SPEECH_RATE).decodeAudioData(await blob.arrayBuffer());
  const mono = audio.getChannelData(0).slice();
  for (let c = 1; c < audio.numberOfChannels; c++) {
    const other = audio.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += other[i];
  }
  if (audio.numberOfChannels > 1) for (let i = 0; i < mono.length; i++) mono[i] /= audio.numberOfChannels;
  return mono;
}

/**
 * 端末の中の変換は1回60秒まで。長い録音は、終わりの15秒でいちばん静かな所で区切る（言葉の途中で切らないため）
 */
export function splitSpeech(samples: Float32Array, rate = SPEECH_RATE, maxSeconds = SPEECH_SECONDS): Float32Array[] {
  const max = maxSeconds * rate;
  const frame = Math.max(1, Math.floor(rate / 5));
  const parts: Float32Array[] = [];
  let start = 0;
  while (samples.length - start > max) {
    let cut = start + max;
    let quiet = Infinity;
    for (let at = start + Math.floor(max * 0.75); at + frame <= start + max; at += frame) {
      const level = rmsOf(samples.subarray(at, at + frame));
      if (level < quiet) {
        quiet = level;
        cut = at + Math.floor(frame / 2);
      }
    }
    parts.push(samples.subarray(start, cut));
    start = cut;
  }
  parts.push(samples.subarray(start));
  return parts;
}

async function transcribeHere(blob: Blob): Promise<string> {
  const settings = loadSettings();
  try {
    const model = checkedModel(settings, await voiceInventory());
    const language = speechLanguage(settings, getLocale());
    const signal = new AbortController().signal;
    let said = "";
    for (const part of splitSpeech(await toSpeech(blob))) {
      let pcm: string;
      try {
        pcm = encodeSpeech([part], settings.voiceSilence !== false);
      } catch {
        continue; // 声の入っていない区切り
      }
      const text = (await transcribeLocal(model, language, pcm, signal)).trim();
      // 日本語は詰めて、英語などは空白でつなぐ
      if (text) said += said && /[\p{Script=Latin}\p{N}.,!?]$/u.test(said) ? " " + text : text;
    }
    return said ? formatSpeech(said, settings).trim() : "";
  } catch (e) {
    throw new VoiceError("local", voiceError(e));
  }
}

/** 文字にする。失敗は VoiceError（code で画面の案内を選ぶ） */
export async function transcribeVoice(found: VoiceEngine, blob: Blob, seconds: number): Promise<string> {
  // 手段を覚えたあとに音声入力の設定を変えた＝覚えている手段は使わず、見直す（端末内を選んだのに外へ送らないため）
  const engine = (found.kind === "local") !== keepsVoiceLocal(loadSettings()) ? await findVoiceEngine() : found;
  if (engine.kind === "none") throw new VoiceError(engine.local ? "no_local" : "no_engine");
  if (engine.kind === "local") return transcribeHere(blob);
  if (engine.kind === "own") {
    try {
      return (await transcribeAudio(blob)).trim();
    } catch (e) {
      throw new VoiceError("failed", e instanceof Error ? e.message : String(e));
    }
  }
  const id = newVoiceId();
  const name = voiceFileName(id, seconds, extOfMime(blob.type || "audio/webm"));
  const part = `${engine.dir}/${name}.part`;
  try {
    // 書き切ってから名前を付け替える（書きかけをランナーに読ませない）
    await writeTextFile(part, await blobToBase64(blob));
    await fsRename(part, name);
  } catch (e) {
    throw new VoiceError("failed", e instanceof Error ? e.message : String(e));
  }
  const resultPath = `${engine.dir}/${id}.result.json`;
  const until = Date.now() + RUNNER_RESULT_WAIT_MS;
  while (Date.now() < until) {
    await sleep(150);
    let raw: string | null = null;
    try {
      if (await pathExists(resultPath)) raw = await readTextFile(resultPath);
    } catch {
      raw = null;
    }
    const r = parseVoiceResult(raw);
    if (!r) continue;
    // 読んだら結果の中身を空にする（ランナーが止まっても、話した文が受け箱に残らない・監査 ptt-r5。ごみ箱に送らないよう消すのではなく空で上書き）
    await writeTextFile(resultPath, "").catch(() => {});
    if (r.ok) return r.text.trim();
    // RUNner が課金の前に断った（Pro 未満・月の上限）ときだけ、自分の OpenAI の鍵があればそれで文字にする（二重に払わない・監査 ptt-r2）
    if (refusedBeforeCharge(r.status) && (await hasOwnKey())) {
      try {
        return (await transcribeAudio(blob)).trim();
      } catch {
        /* 自分の鍵でもだめ＝RUNner の理由を出す */
      }
    }
    throw new VoiceError("failed", r.error);
  }
  // あきらめた＝まだランナーが拾っていない声は中身を空にする（あとで拾われて費用がかかる・声が残る、を防ぐ）
  try {
    if (await pathExists(`${engine.dir}/${name}`)) await writeTextFile(`${engine.dir}/${name}`, "");
  } catch {
    /* 拾われた後 */
  }
  throw new VoiceError("runner_off");
}
