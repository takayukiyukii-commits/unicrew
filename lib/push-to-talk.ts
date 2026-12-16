/**
 * 押して話す（右Alt）の決まり（2026-12-05・右側の Ctrl から右Alt に変更・ペインを選んでボタンを押すと録音、離すと送る）。
 * 画面・音声・ファイルを持たない（試験＝lib/push-to-talk.test.ts）。UNIHUB・RUNner（Web）と同じ決まり（unichat/src/lib/push-to-talk-core.ts）。
 *
 * - 右Alt を押している間だけ録音。離したら文字にして、最後に触ったペインへ送る
 * - 0.5秒未満は押し間違いとして捨てる／押している途中で他のキー＝いつもの Alt のショートカット（右Alt+Tab など）として通し、録音は捨てる／Esc で取り消し
 * - Shift も押していたら、送らずに入れるだけ／窓から焦点が外れたら取り消し
 */

export const PTT_CODE = "AltRight";
export const PTT_MIN_MS = 500;
/** 押しっぱなしの上限（費用が膨らまないように）。超えたら止めて、送らずに入れるだけ */
export const PTT_MAX_MS = 5 * 60 * 1000;

export type PttPhase = "idle" | "holding";
export type PttState = { phase: PttPhase; startedAt: number; noSend: boolean };
export const pttInitial: PttState = { phase: "idle", startedAt: 0, noSend: false };

export type PttKey = { code: string; key: string; repeat: boolean; isComposing: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };
export type PttStep =
  | { do: "none" }
  | { do: "start" }
  | { do: "cancel"; why: "other_key" | "esc" | "too_short" | "blur" }
  | { do: "finish"; send: boolean };

export function pttDown(s: PttState, k: PttKey, now: number, eligible: boolean): [PttState, PttStep] {
  if (k.code === PTT_CODE) {
    if (s.phase !== "idle" || k.repeat || k.isComposing || k.ctrlKey || k.metaKey || !eligible) return [s, { do: "none" }];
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
/**
 * 送った結果：true＝送った（Enter まで）／"inserted"＝入れただけ（送っていない）／"waiting"＝AI が許可の確認を待っているので入れなかった／
 * "changed"＝押してから送るまでに相手が変わった（会社を切り替えた・仕事の回が変わった）ので入れなかった／false＝いまは受けられない
 * 画面の知らせは「実際にどうなったか」で選ぶ（送るつもりだったか、ではない・利用者のふりの回 F4）
 */
export type PttResult = boolean | "inserted" | "waiting" | "changed";
/** 送る。mark＝押したときに snap が返した値（押してから送るまでに相手が変わっていないかを見る） */
export type PttDeliver = (text: string, send: boolean, mark?: unknown) => Promise<PttResult> | PttResult;
/** 入力する所にカーソルを置いた結果。"waiting"＝AI が許可の確認を待っているので置かなかった（話した「はい」が答えになるのを防ぐ） */
export type PttFocus = boolean | "waiting";
type Target = { kind: PttTargetKind; deliver: PttDeliver; snap?: () => unknown; label?: () => string | null; insertOnly?: () => boolean; focus?: () => PttFocus };

const targets = new Map<string, Target>();
let lastId: string | null = null;

/**
 * 送り先を登録する（ペイン・欄が出たとき）。戻り値で外す。
 * snap＝押したときの相手の印（RUNner の仕事なら、いま動いている回の番号）／label＝画面に出す送り先の名前（例「2番のターミナル」。無ければ種類の名前）
 * insertOnly＝いま送ると入れるだけになる（ふつうのシェル等）。聞いている間の表示を「入れます」にする（利用者のふりの回 F4）
 * focus＝入力する所にカーソルを置く（右Alt の短押しで、OS の音声入力に直接書かせるため）
 */
export function registerPttTarget(id: string, kind: PttTargetKind, deliver: PttDeliver, snap?: () => unknown, label?: () => string | null, insertOnly?: () => boolean, focus?: () => PttFocus): () => void {
  const t: Target = { kind, deliver, snap, label, insertOnly, focus };
  targets.set(id, t);
  return () => {
    if (targets.get(id) === t) targets.delete(id);
  };
}

/** この画面で一度は見えた送り先。別の窓へ移したあとは、この画面に要素が無くなる */
const seen = new Set<string>();

/** 焦点が当たった要素から、送り先を覚える（data-ptt-id の付いた外枠の中なら、その送り先） */
export function notePttFocus(el: Element | null): void {
  const host = el && typeof (el as Element).closest === "function" ? (el as Element).closest("[data-ptt-id]") : null;
  const id = host?.getAttribute("data-ptt-id");
  if (!id) return;
  lastId = id;
  seen.add(id);
}

/** 開いている窓・確認の画面の裏にある送り先へは話せない。送り先そのものがその窓の中にあるときは話せる */
export function pttCovered(active: Element | null): boolean {
  const host = active?.closest?.("[data-ptt-id]") ?? null;
  return [...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]')]
    .some((el) => !el.closest(".hidden, [hidden], [inert]") && !(host && el.contains(host)));
}

/**
 * 送り先が画面に出ているか。隠れた画面（チャットを開いている間のターミナル・オフィスなど）へは送らない
 * （2026-12-05 監査4回目：チャットで話した指示が、見えないターミナルへ Enter つきで届いていた）。
 * 最大化したペインの裏・開いている窓の裏（inert）へも送らない。
 * 画面の要素が一度も見つからないとき（試験など）は出ているとみなす。前は見えていたのに無くなった（別の窓へ移した）ときは、隠れたとみなす。
 */
function isShown(id: string): boolean {
  if (typeof document === "undefined") return true;
  let el: Element | null = null;
  try {
    el = document.querySelector(`[data-ptt-id="${typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id}"]`);
  } catch {
    return true;
  }
  if (!el) return !seen.has(id);
  seen.add(id);
  return !el.closest(".hidden, [hidden], [inert]");
}

/** いまの送り先。覚えた送り先が無い・消えたときは、送り先が1つしか無ければそこ（一度もクリックしなくても使えるように） */
export function currentPttTarget(): { id: string; kind: PttTargetKind; label: string | null; insertOnly: boolean } | null {
  const pick = (id: string, t: Target) => {
    let label: string | null = null;
    let insertOnly = false;
    try { label = t.label?.() ?? null; } catch { label = null; }
    try { insertOnly = !!t.insertOnly?.(); } catch { insertOnly = false; }
    return { id, kind: t.kind, label, insertOnly };
  };
  const t = lastId ? targets.get(lastId) : undefined;
  if (lastId && t) return isShown(lastId) ? pick(lastId, t) : null;
  if (targets.size === 1) {
    const [id, only] = [...targets.entries()][0];
    return isShown(id) ? pick(id, only) : null;
  }
  return null;
}

/** 押したときの相手の印（送るときに同じ相手かを確かめる） */
export function snapPtt(id: string): unknown {
  try {
    return targets.get(id)?.snap?.();
  } catch {
    return undefined;
  }
}

export async function deliverPtt(id: string, text: string, send: boolean, mark?: unknown): Promise<PttResult> {
  const t = targets.get(id);
  if (!t) return false;
  try {
    const r = await t.deliver(text, send, mark);
    return r === "inserted" || r === "waiting" || r === "changed" ? r : !!r;
  } catch {
    return false;
  }
}

/** 送り先の入力する所にカーソルを置く。画面に出ていない・置けないときは false */
export function focusPtt(id: string): PttFocus {
  const t = targets.get(id);
  if (!t?.focus || !isShown(id)) return false;
  try {
    return t.focus();
  } catch {
    return false;
  }
}

/** 試験用：登録と覚えた送り先を空にする */
export function resetPttTargetsForTest(): void {
  targets.clear();
  seen.clear();
  lastId = null;
}

// ---------- ランナーの声の受け箱（<作業の置き場>/.run-control/_voice/）----------

/** ランナーが動いている印（_voice/.alive の中身＝書いた時刻）がこれより古ければ、ランナーはいないとみなす */
export const RUNNER_ALIVE_MS = 20_000;
/** 結果を待つ上限。ランナーは置いてから110秒を過ぎた声は送らず、サーバーを最長60秒待つ＝180秒あれば必ず結果が来る（ランナー 0.8.7 の期限と組） */
export const RUNNER_RESULT_WAIT_MS = 180_000;

/** 無音とみなす音量（0〜1 の二乗平均の平方根）。単体の道具（ptt_core.SILENCE_RMS）と同じ値 */
export const SILENCE_RMS = 0.004;

/** 音の大きさ（二乗平均の平方根）。サンプルが無ければ 0 */
export function rmsOf(samples: ArrayLike<number>): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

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
export function parseVoiceResult(raw: string | null): { ok: true; text: string } | { ok: false; error: string; status: number } | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw);
    if (!o || typeof o !== "object") return null;
    if (o.ok === true && typeof o.text === "string") return { ok: true, text: o.text };
    if (o.ok === false) return { ok: false, error: typeof o.error === "string" ? o.error : "failed", status: typeof o.status === "number" ? o.status : 0 };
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

/** RUNner が課金の前に断った（403＝Pro 未満など・429＝月の上限）か。このときだけ利用者自身の鍵に切り替えてよい（通信が切れた等は、文字にしたか分からない＝切り替えない） */
export function refusedBeforeCharge(status: number): boolean {
  return status === 403 || status === 429;
}

/** ターミナルに入れる文を1行にする（改行・制御文字は空白に）。改行が入ると、その場でコマンドや AI への送信が確定してしまう（監査 ptt-r2） */
export function oneLine(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ").trim();
}

/** 画面に出す長さに切る */
export function clip(text: string, n = 60): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}
