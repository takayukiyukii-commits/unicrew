/**
 * 押して話す（右Ctrl）の決まり（2026-12-05 結城さん「ペインを指定した状態でボタン押せば自動的に音声録音→離したら送信」）。
 * 画面・音声・ファイルを持たない（試験＝lib/push-to-talk.test.ts）。UNIHUB・RUNner（Web）と同じ決まり（unichat/src/lib/push-to-talk-core.ts）。
 *
 * - 右Ctrl を押している間だけ録音。離したら文字にして、最後に触ったペインへ送る
 * - 0.5秒未満は押し間違いとして捨てる／押している途中で他のキー＝いつものショートカットとして通し、録音は捨てる／Esc で取り消し
 * - Shift も押していたら、送らずに入れるだけ／窓から焦点が外れたら取り消し
 */

export const PTT_CODE = "ControlRight";
export const PTT_MIN_MS = 500;
/** 押しっぱなしの上限（費用が膨らまないように）。超えたら止めて、送らずに入れるだけ */
export const PTT_MAX_MS = 5 * 60 * 1000;

export type PttPhase = "idle" | "holding";
export type PttState = { phase: PttPhase; startedAt: number; noSend: boolean };
export const pttInitial: PttState = { phase: "idle", startedAt: 0, noSend: false };

export type PttKey = { code: string; key: string; repeat: boolean; isComposing: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean };
export type PttStep =
  | { do: "none" }
  | { do: "start" }
  | { do: "cancel"; why: "other_key" | "esc" | "too_short" | "blur" }
  | { do: "finish"; send: boolean };

export function pttDown(s: PttState, k: PttKey, now: number, eligible: boolean): [PttState, PttStep] {
  if (k.code === PTT_CODE) {
    if (s.phase !== "idle" || k.repeat || k.isComposing || k.altKey || k.metaKey || !eligible) return [s, { do: "none" }];
    return [{ phase: "holding", startedAt: now, noSend: k.shiftKey }, { do: "start" }];
  }
  if (s.phase !== "holding") return [s, { do: "none" }];
  if (k.key === "Shift") return [{ ...s, noSend: true }, { do: "none" }];
  return [pttInitial, { do: "cancel", why: k.key === "Escape" ? "esc" : "other_key" }];
}

export function pttUp(s: PttState, k: Pick<PttKey, "code" | "shiftKey">, now: number): [PttState, PttStep] {
  if (k.code !== PTT_CODE || s.phase !== "holding") return [s, { do: "none" }];
  if (now - s.startedAt < PTT_MIN_MS) return [pttInitial, { do: "cancel", why: "too_short" }];
  return [pttInitial, { do: "finish", send: !(s.noSend || k.shiftKey) }];
}

export function pttBlur(s: PttState): [PttState, PttStep] {
  if (s.phase !== "holding") return [s, { do: "none" }];
  return [pttInitial, { do: "cancel", why: "blur" }];
}

export function pttOverdue(s: PttState, now: number): boolean {
  return s.phase === "holding" && now - s.startedAt >= PTT_MAX_MS;
}

// ---------- 送り先（最後に触ったペイン） ----------

export type PttTargetKind = "terminal" | "office" | "run";
/** 送る。送れた（入れられた）ら true。いまは受けられないなら false */
export type PttDeliver = (text: string, send: boolean) => Promise<boolean> | boolean;
type Target = { kind: PttTargetKind; deliver: PttDeliver };

const targets = new Map<string, Target>();
let lastId: string | null = null;

/** 送り先を登録する（ペイン・欄が出たとき）。戻り値で外す */
export function registerPttTarget(id: string, kind: PttTargetKind, deliver: PttDeliver): () => void {
  const t: Target = { kind, deliver };
  targets.set(id, t);
  return () => {
    if (targets.get(id) === t) targets.delete(id);
  };
}

/** 焦点が当たった要素から、送り先を覚える（data-ptt-id の付いた外枠の中なら、その送り先） */
export function notePttFocus(el: Element | null): void {
  const host = el && typeof (el as Element).closest === "function" ? (el as Element).closest("[data-ptt-id]") : null;
  const id = host?.getAttribute("data-ptt-id");
  if (id) lastId = id;
}

/** いまの送り先（覚えた送り先が消えていれば無し） */
export function currentPttTarget(): { id: string; kind: PttTargetKind } | null {
  if (!lastId) return null;
  const t = targets.get(lastId);
  return t ? { id: lastId, kind: t.kind } : null;
}

export async function deliverPtt(id: string, text: string, send: boolean): Promise<boolean> {
  const t = targets.get(id);
  if (!t) return false;
  try {
    return !!(await t.deliver(text, send));
  } catch {
    return false;
  }
}

/** 試験用：登録と覚えた送り先を空にする */
export function resetPttTargetsForTest(): void {
  targets.clear();
  lastId = null;
}

// ---------- ランナーの声の受け箱（<作業の置き場>/.run-control/_voice/）----------

/** ランナーが動いている印（_voice/.alive の中身＝書いた時刻）がこれより古ければ、ランナーはいないとみなす */
export const RUNNER_ALIVE_MS = 20_000;
/** 結果を待つ上限（ランナーがサーバーを待つ上限 60 秒＋送る時間） */
export const RUNNER_RESULT_WAIT_MS = 75_000;

export function voiceDir(runBase: string): string {
  return `${runBase.replace(/[\\/]+$/, "")}/.run-control/_voice`;
}

/** 置く名前：<番号>_<秒>.webm.b64（秒は1〜330に収める）。番号は英数字とハイフンだけ */
export function voiceFileName(id: string, seconds: number, ext = "webm"): string {
  const s = Math.max(1, Math.min(330, Math.ceil(seconds)));
  const safeExt = /^(webm|ogg|wav|m4a)$/.test(ext) ? ext : "webm";
  return `${id}_${s}.${safeExt}.b64`;
}

export function newVoiceId(now = Date.now(), rand = Math.random): string {
  return `v${now.toString(36)}-${Math.floor(rand() * 36 ** 6).toString(36).padStart(6, "0")}`;
}

/** 動いている印が新しいか */
export function runnerAlive(aliveText: string | null, now = Date.now()): boolean {
  if (!aliveText) return false;
  const t = Number(aliveText.trim());
  return Number.isFinite(t) && now - t < RUNNER_ALIVE_MS && t - now < RUNNER_ALIVE_MS;
}

/** 結果のファイルを読む。読めない・形が違えば null（まだ書きかけかもしれない＝待ち続ける） */
export function parseVoiceResult(raw: string | null): { ok: true; text: string } | { ok: false; error: string } | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw);
    if (!o || typeof o !== "object") return null;
    if (o.ok === true && typeof o.text === "string") return { ok: true, text: o.text };
    if (o.ok === false) return { ok: false, error: typeof o.error === "string" ? o.error : "failed" };
    return null;
  } catch {
    return null;
  }
}

/** 録音の形式から拡張子 */
export function extOfMime(mime: string): string {
  if (/ogg/.test(mime)) return "ogg";
  if (/wav/.test(mime)) return "wav";
  if (/mp4|m4a|aac/.test(mime)) return "m4a";
  return "webm";
}

/** 画面に出す長さに切る */
export function clip(text: string, n = 60): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}
