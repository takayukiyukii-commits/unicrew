/**
 * 端末の側：PC から届いた「まとめ」と「出来事」から、会話の表示を組み立て直す（純粋関数。画面・通信・保存に触れない）。
 *
 * - 形は、PC が差分を作る側（lib/office/view-delta.ts の viewReply）と対。既存の端末接続の受け側
 *   （UNIHUB の src/app/connect/unicrew/view-delta.ts の merge）と同じ決まりで戻す。
 * - 食い違ったとき（前の表示の印が合わない・形が違う）は、一部だけの表示を出さない。呼んだ側が最初から読み直す。
 * - 番号（seq）は会話ごとに 1 から。同じ番号・前の番号は捨て、間が欠けたら続きを頼む。
 */
import type { JsonValue } from "../protocol";

export type Line = { name: string; text: string };
type Fields = { [k: string]: JsonValue };
/** 会話の表示（PC の RemoteView.snapshot を 1 枠に収めたもの＋印 mark） */
export type DeviceView = Fields & { ok: true; stamp: string; mark: string; lines: Line[] };

const MARK = /^[a-f0-9]{32}$/;
const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
/** 差分で「前と同じ」と言えない項目 */
const OWN = ["ok", "stamp", "lines", "mark"];
const MAX_SAME = 16;

const isFields = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;

function linesOf(v: JsonValue | undefined): Line[] | null {
  if (!Array.isArray(v)) return null;
  const out: Line[] = [];
  for (const l of v) {
    if (!isFields(l) || typeof l.name !== "string" || typeof l.text !== "string") return null;
    out.push({ name: l.name, text: l.text });
  }
  return out;
}

export type Applied = { ok: true; view: DeviceView } | { ok: false };

/** 全体として読む（印・表示の印・行がそろっているものだけ） */
function whole(data: Fields): Applied {
  const lines = linesOf(data.lines);
  if (data.ok !== true || typeof data.stamp !== "string" || !TOKEN.test(data.stamp) || typeof data.mark !== "string" || !MARK.test(data.mark) || !lines)
    return { ok: false };
  return { ok: true, view: { ...data, ok: true, stamp: data.stamp, mark: data.mark, lines } };
}

/**
 * 届いた 1 件（全体か、前の表示からの差分）を当てはめる。
 * `before`＝いま持っている表示（無ければ null）。当てはめられなければ `{ ok: false }`（表示は変えない）。
 */
export function applyView(before: DeviceView | null, data: JsonValue): Applied {
  if (!isFields(data)) return { ok: false };
  if (data.unchanged !== true && data.since === undefined) return whole(data);
  if (!before || typeof data.mark !== "string" || !MARK.test(data.mark)) return { ok: false };
  if (data.unchanged === true) return data.mark === before.mark ? { ok: true, view: before } : { ok: false };
  const { since, skip, keep, same, ...next } = data;
  const added = linesOf(next.lines);
  if (since !== before.mark || !added || !count(skip, before.lines.length) || !count(keep, before.lines.length - skip)) return { ok: false };
  if (!Array.isArray(same) || same.length > MAX_SAME) return { ok: false };
  const kept: Fields = {};
  for (const key of same) {
    if (typeof key !== "string" || OWN.includes(key) || !Object.hasOwn(before, key)) return { ok: false };
    Object.defineProperty(kept, key, { value: before[key], enumerable: true, writable: true, configurable: true });
  }
  return whole({ ...kept, ...next, lines: [...before.lines.slice(skip, skip + keep), ...added] });
}

/** 1 つの会話の、端末の側の状態 */
export type ConvState = {
  /** 最後に当てはめた番号（0＝まだ何も） */
  head: number;
  view: DeviceView | null;
};
export const emptyConv = (): ConvState => ({ head: 0, view: null });

/**
 * 次にすること。`none`＝何もしない、`resume`＝いまの番号から続きを頼む（間が欠けた）、
 * `restart`＝最初から読み直す（食い違った。状態は空に戻してある）
 */
export type Need = "none" | "resume" | "restart";
export type ConvStep = { state: ConvState; need: Need; changed: boolean };

/** まとめを受けた：まとめで置き換える（`null`・番号 0 は「空の状態から」） */
export function onSnapshot(state: ConvState, seq: number, snapshot: JsonValue): ConvStep {
  if (!count(seq, Number.MAX_SAFE_INTEGER)) return { state, need: "none", changed: false };
  if (snapshot === null) return seq === 0 ? { state: emptyConv(), need: "none", changed: state.view !== null } : { state: emptyConv(), need: "restart", changed: true };
  const a = applyView(null, snapshot);
  if (!a.ok) return { state: emptyConv(), need: "restart", changed: state.view !== null };
  return { state: { head: seq, view: a.view }, need: "none", changed: true };
}

/** 出来事を受けた：次の番号だけを当てはめる */
export function onEvent(state: ConvState, seq: number, data: JsonValue): ConvStep {
  if (!count(seq, Number.MAX_SAFE_INTEGER) || seq <= state.head) return { state, need: "none", changed: false };
  if (seq !== state.head + 1) return { state, need: "resume", changed: false };
  const a = applyView(state.view, data);
  if (!a.ok) return { state: emptyConv(), need: "restart", changed: state.view !== null };
  return { state: { head: seq, view: a.view }, need: "none", changed: a.view !== state.view };
}
