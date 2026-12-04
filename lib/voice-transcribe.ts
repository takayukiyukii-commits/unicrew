/**
 * 押して話す（右Ctrl）の声を文字にする（2026-12-05）。
 *
 * 1. RUNner につないだ PC（ランナー 0.8.7 以降が動いている）＝ランナーの声の受け箱（<置き場>/.run-control/_voice/）に置き、
 *    ランナーが会社の鍵で文字にして返す（UNICREW は鍵を持たない・費用は RUNner の AI の月の上限に数える）
 * 2. つないでいない PC で、設定に自分の OpenAI の鍵がある＝それで文字にする（前からある transcribe_audio）
 * 3. どちらも無い＝"no_engine"（画面で、準備のしかたを案内する）
 */
import { fsRename, getOpenAiApiKey, isTauri, pathExists, readTextFile, transcribeAudio, writeTextFile } from "@/lib/tauri";
import { RUN_DIR_CANDIDATES } from "@/lib/office/run-link";
import { extOfMime, newVoiceId, parseVoiceResult, refusedBeforeCharge, RUNNER_RESULT_WAIT_MS, runnerAlive, voiceDir, voiceFileName } from "@/lib/push-to-talk";

export type VoiceEngine = { kind: "runner"; dir: string } | { kind: "own" } | { kind: "none" };

/** いま使える文字起こしの手段（ランナーを先に見る） */
export async function findVoiceEngine(): Promise<VoiceEngine> {
  if (!isTauri()) return { kind: "none" };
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
  constructor(public code: "no_engine" | "runner_off" | "failed", message: string = code) {
    super(message);
  }
}

/** 文字にする。失敗は VoiceError（code で画面の案内を選ぶ） */
export async function transcribeVoice(engine: VoiceEngine, blob: Blob, seconds: number): Promise<string> {
  if (engine.kind === "none") throw new VoiceError("no_engine");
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
