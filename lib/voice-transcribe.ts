/** 右Altで録音した声は、選んだ手段だけで文字にする。外へ出す回は実際の録音を確かめる。 */
import { fsRename, isTauri, pathExists, readTextFile, writeTextFile } from "@/lib/tauri";
import { invokeReviewed, voiceService, apiIssue, type AudioRoute } from "./reviewed-api";
import { voiceWave } from "./voice/review";
import { RUN_DIR_CANDIDATES } from "@/lib/office/run-link";
import { loadSettings } from "@/lib/storage";
import { getLocale } from "@/lib/i18n";
import type { AppSettings } from "@/lib/types";
import { checkedModel, formatSpeech, speechLanguage, voiceError } from "@/lib/voice/local";
import { encodeSpeech, SPEECH_SECONDS } from "@/lib/voice/capture";
import { transcribeLocal, voiceInventory } from "@/lib/voice/native";
import { extOfMime, newVoiceId, parseVoiceResult, rmsOf, RUNNER_RESULT_WAIT_MS, runnerAlive, voiceDir, voiceFileName } from "@/lib/push-to-talk";

/** none の local＝この端末で文字にする設定なのに、準備ができていない（外へは切り替えない） */
export type VoiceEngine = { kind: "runner"; dir: string } | { kind: "cloud"; route: AudioRoute } | { kind: "local" } | { kind: "none"; local?: boolean };

/** 声を外へ送らない設定か。読めない値が入っていても、外へ送らないほうに倒す */
export function keepsVoiceLocal(settings: Pick<AppSettings, "voiceInput">): boolean {
  return settings.voiceInput !== undefined;
}

/** この端末の設定が最優先。接続済みのランナーや鍵があっても自動で選ばない。 */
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
  const { input } = voiceService(settings);
  if (!input) return { kind: "none" };
  if (input !== "runner") return { kind: "cloud", route: input };
  for (const base of RUN_DIR_CANDIDATES) {
    const dir = voiceDir(base);
    try {
      if (!(await pathExists(`${dir}/.alive`))) continue;
      if (runnerAlive(await readTextFile(`${dir}/.alive`))) return { kind: "runner", dir };
    } catch {
      /* 読めない候補は飛ばす */
    }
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

export class VoiceError extends Error {
  /** no_local・local＝この端末の中での文字起こし。local の message は画面に出す文の鍵 */
  constructor(public code: "no_engine" | "no_local" | "local" | "runner_off" | "failed" | "cancelled" | "cloud", message: string = code) {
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
export async function transcribeVoice(
  found: VoiceEngine,
  blob: Blob,
  seconds: number,
  review?: (item: { kind: "send"; blob: Blob; route: AudioRoute | "runner" }) => Promise<boolean>,
): Promise<string> {
  // 録音中に端末内へ変えた場合も、外部から別の宛先へ変えた場合も、元の宛先には送らない。
  const local = keepsVoiceLocal(loadSettings());
  const engine = local && found.kind !== "local" ? await findVoiceEngine() : found;
  if (engine.kind === "none") throw new VoiceError(engine.local ? "no_local" : "no_engine");
  if (engine.kind === "local") {
    if (!local) throw new VoiceError("cancelled");
    return transcribeHere(blob);
  }
  const route = engine.kind === "runner" ? "runner" : engine.route;
  const current = () => voiceService(loadSettings()).input === route;
  if (local || !current() || !review) throw new VoiceError("cancelled");
  let reviewed: Blob;
  try {
    reviewed = route === "runner" ? blob : voiceWave(await toSpeech(blob));
  } catch {
    throw new VoiceError("cloud", "paid.audioError");
  }
  if (!current() || !await review({ kind: "send", blob: reviewed, route }) || !current()) {
    throw new VoiceError("cancelled");
  }
  const body = await blobToBase64(reviewed);
  if (!current()) throw new VoiceError("cancelled");
  if (engine.kind === "cloud") {
    try {
      return (await invokeReviewed(crypto.randomUUID(), engine.route, body, undefined, current)).text!.trim();
    } catch (e) {
      throw new VoiceError("cloud", apiIssue(e));
    }
  }
  const active = await findVoiceEngine();
  if (active.kind !== "runner" || active.dir !== engine.dir || !current()) throw new VoiceError("cancelled");
  const id = newVoiceId();
  const name = voiceFileName(id, seconds, extOfMime(blob.type || "audio/webm"));
  const part = `${engine.dir}/${name}.part`;
  try {
    // 書き切ってから名前を付け替える（書きかけをランナーに読ませない）
    await writeTextFile(part, body);
    if (!current()) throw new VoiceError("cancelled");
    await fsRename(part, name);
  } catch (e) {
    try {
      if (await pathExists(part)) await writeTextFile(part, "");
    } catch {
      throw new VoiceError("cloud", "paid.cleanupFailed");
    }
    if (e instanceof VoiceError) throw e;
    throw new VoiceError("cloud", "paid.runnerFailed");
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
    try {
      await writeTextFile(resultPath, "");
    } catch {
      throw new VoiceError("cloud", "paid.cleanupFailed");
    }
    if (r.ok) return r.text.trim();
    throw new VoiceError("cloud", "paid.runnerFailed");
  }
  // あきらめた＝まだランナーが拾っていない声は中身を空にする（あとで拾われて費用がかかる・声が残る、を防ぐ）
  try {
    if (await pathExists(`${engine.dir}/${name}`)) await writeTextFile(`${engine.dir}/${name}`, "");
  } catch {
    // 受け取り済みか、未処理の録音が残ったのか判別できない。再送を勧めない。
    throw new VoiceError("cloud", "paid.cleanupFailed");
  }
  throw new VoiceError("runner_off");
}
