// 端末接続の通信の約束事（暗号の内側の平文）。src-tauri/src/remote_relay/protocol.rs と同じ形・同じ判定にする。
// 両方の試験が lib/remote/protocol-vectors.json の同じ例を読む。
//
// - 1枠＝1つの JSON。種類は `t`。大きさの上限は 16KB（UTF-8 のバイト数）。暗号化する前に encodeFrame が断る。
// - 番号は種類ごとに別の型（命令・端末・PC・会話・仕事・接続）。取り違えると型が合わない。
// - すべて純粋関数（画面・保存・通信に触れない）。

export const PROTOCOL_VERSION = 1;
export const MIN_PROTOCOL_VERSION = 1;
export const MAX_FRAME_BYTES = 16 * 1024;

export const CAP_EVENTS = "events.v1";
/** 続きの依頼。v2＝まとめはまとめを作った時点の番号で送り、そのあとの続きを足す。戻れないときは history_lost（v1 の端末はこれを読めない） */
export const CAP_RESUME = "resume.v2";
export const CAP_SNAPSHOT = "snapshot.v1";
export const CAP_COMMAND = "command.v1";
export const CAP_QUERY = "query.v1";
export const CAPABILITIES: readonly string[] = [CAP_EVENTS, CAP_RESUME, CAP_SNAPSHOT, CAP_COMMAND, CAP_QUERY];
const VIEW_CAPS = [CAP_EVENTS, CAP_RESUME, CAP_SNAPSHOT];
const CONTROL_CAPS = [CAP_COMMAND, CAP_QUERY];
const MAX_CAPS = 32;
const MAX_CAP_LEN = 32;
const MAX_U32 = 0xffff_ffff;
/** 入れ子の深さの上限（外側の枠を 1 と数える）。Rust 側の serde_json が読める深さ（128 段目で断る）にそろえる */
export const MAX_DEPTH = 127;

// ───────────── 番号 ─────────────

declare const brand: unique symbol;
type Branded<T extends string> = string & { readonly [brand]: T };
/** 命令の番号（端末が付ける UUID。小文字にそろえる） */
export type CommandId = Branded<"CommandId">;
/** 端末の番号＝端末の Noise 静的公開鍵（32バイト）の SHA-256 を base64url（パディングなし） */
export type DeviceId = Branded<"DeviceId">;
export type PcId = Branded<"PcId">;
export type ConvId = Branded<"ConvId">;
export type JobId = Branded<"JobId">;
export type ConnId = Branded<"ConnId">;

const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const B64U = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** base64url（パディングなし）を読む。使われないビットが 0 でないもの（同じ値の別の書き方）は断る。 */
export function decodeBase64Url(s: string): Uint8Array | null {
  if (s.length % 4 === 1) return null;
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const ch of s) {
    const v = B64U.indexOf(ch);
    if (v < 0) return null;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
    acc &= (1 << bits) - 1;
  }
  if (acc !== 0) return null;
  return Uint8Array.from(out);
}

export function encodeBase64Url(b: Uint8Array): string {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const x of b) {
    acc = (acc << 8) | x;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += B64U[(acc >> bits) & 63];
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += B64U[(acc << (6 - bits)) & 63];
  return out;
}

export function parseCommandId(s: unknown): CommandId | null {
  return typeof s === "string" && UUID.test(s) ? (s.toLowerCase() as CommandId) : null;
}
export function parseDeviceId(s: unknown): DeviceId | null {
  if (typeof s !== "string" || s.length !== 43) return null;
  const raw = decodeBase64Url(s);
  return raw && raw.length === 32 ? (s as DeviceId) : null;
}
const token = <T extends string>(s: unknown): Branded<T> | null =>
  typeof s === "string" && TOKEN.test(s) ? (s as Branded<T>) : null;
export const parsePcId = (s: unknown): PcId | null => token<"PcId">(s);
export const parseConvId = (s: unknown): ConvId | null => token<"ConvId">(s);
export const parseJobId = (s: unknown): JobId | null => token<"JobId">(s);
export const parseConnId = (s: unknown): ConnId | null => token<"ConnId">(s);

// ───────────── 枠 ─────────────

export type Hello = { v: number; min: number; caps: string[] };
export type CommandKind = "send" | "stop" | "approve" | "deny";
export type CommandState = "done" | "failed" | "unknown" | "offline" | "revoked" | "rejected" | "none";
export type ErrorCode =
  | "bad_frame"
  | "unsupported"
  | "too_big"
  | "hello_required"
  | "read_only"
  | "not_bound"
  | "choose_devices"
  | "history_lost";

const KINDS: readonly CommandKind[] = ["send", "stop", "approve", "deny"];
const STATES: readonly CommandState[] = ["done", "failed", "unknown", "offline", "revoked", "rejected", "none"];
const CODES: readonly ErrorCode[] = [
  "bad_frame",
  "unsupported",
  "too_big",
  "hello_required",
  "read_only",
  "not_bound",
  "choose_devices",
  "history_lost",
];

export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };
type JsonObject = { [k: string]: JsonValue };

export type Frame =
  | { t: "hello"; v: number; min: number; caps: string[] }
  | { t: "event"; conv: ConvId; seq: number; data: JsonValue }
  | { t: "resume"; conv: ConvId; lastSeq: number | null }
  | { t: "snapshot"; conv: ConvId; seq: number; snapshot: JsonValue }
  | { t: "command"; commandId: CommandId; conv: ConvId; job?: JobId; kind: CommandKind; payload?: JsonObject }
  | { t: "result"; commandId: CommandId; state: CommandState; duplicate?: true; result?: JsonValue }
  | { t: "query"; commandId: CommandId }
  | { t: "error"; code: ErrorCode; commandId?: CommandId; conv?: ConvId };

export type ParseResult = { ok: true; frame: Frame } | { ok: false; code: ErrorCode };
export type EncodeResult = { ok: true; text: string; bytes: number } | { ok: false; code: ErrorCode };

/** 文字列の UTF-8 のバイト数（暗号化の前の大きさ）。 */
export function utf8Length(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** 対になっていないサロゲート（Rust の文字列にできないもの。serde_json は読まない） */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * Rust 側でも同じに読める値か：文字列（項目名も）に対になっていないサロゲートが無く、入れ子が MAX_DEPTH 段まで。
 * JSON.parse は両方とも通すが、serde_json は断る。ここで同じに断る（再帰は使わない＝深い入れ子で止まらない）。
 */
function portable(root: unknown): boolean {
  const stack: [unknown, number][] = [[root, 0]];
  while (stack.length > 0) {
    const [v, depth] = stack.pop()!;
    if (typeof v === "string") {
      if (LONE_SURROGATE.test(v)) return false;
    } else if (typeof v === "object" && v !== null) {
      if (depth + 1 > MAX_DEPTH) return false;
      if (Array.isArray(v)) {
        for (const x of v) stack.push([x, depth + 1]);
      } else {
        for (const [k, x] of Object.entries(v)) {
          if (LONE_SURROGATE.test(k)) return false;
          stack.push([x, depth + 1]);
        }
      }
    }
  }
  return true;
}

/**
 * 読む前の文字列で確かめる（JSON.parse は同じ項目名の前の値を捨てるので、読んだあとの値では見落とす）。
 * 文字列の中の対になっていないサロゲート（\uXXXX の書き方と、そのままの文字の両方）と、文字列の外の入れ子の深さを見る。
 * JSON.parse が読めた文字列にだけ使う（形の崩れは JSON.parse が先に断る）。
 */
function rawPortable(text: string): boolean {
  let depth = 0;
  let inString = false;
  let high = false; // 直前の符号単位が上位サロゲート
  const unit = (c: number): boolean => {
    if (high) {
      high = false;
      return c >= 0xdc00 && c <= 0xdfff;
    }
    if (c >= 0xd800 && c <= 0xdbff) {
      high = true;
      return true;
    }
    return !(c >= 0xdc00 && c <= 0xdfff);
  };
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (!inString) {
      if (c === 0x22) {
        inString = true;
        high = false;
      } else if (c === 0x5b || c === 0x7b) {
        if (++depth > MAX_DEPTH) return false;
      } else if (c === 0x5d || c === 0x7d) {
        depth--;
      }
      continue;
    }
    if (c === 0x22) {
      if (high) return false;
      inString = false;
    } else if (c === 0x5c) {
      i++;
      if (text.charCodeAt(i) === 0x75) {
        if (!unit(parseInt(text.slice(i + 1, i + 5), 16))) return false;
        i += 4;
      } else if (!unit(text.charCodeAt(i))) {
        return false;
      }
    } else if (!unit(c)) {
      return false;
    }
  }
  return true;
}

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
/** null と無いものは同じに扱う（Rust 側と同じ） */
const field = (o: JsonObject, k: string): JsonValue | undefined => (o[k] === null ? undefined : o[k]);
const isSeq = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isU32 = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_U32;
/** -0 を 0 にそろえる（Rust 側は u64 で 0 として読む） */
const int = (v: number): number => v + 0;

class Bad extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
  }
}
function need<T>(v: T | null | undefined): T {
  if (v === null || v === undefined) throw new Bad("bad_frame");
  return v;
}

function parseObject(o: JsonObject): Frame {
  const t = o.t;
  if (typeof t !== "string") throw new Bad("bad_frame");
  switch (t) {
    case "hello": {
      const v = field(o, "v");
      const min = field(o, "min");
      const caps = field(o, "caps");
      if (!isU32(v) || !isU32(min) || min > v || !Array.isArray(caps) || caps.length > MAX_CAPS) throw new Bad("bad_frame");
      for (const c of caps) if (typeof c !== "string" || c.length === 0 || utf8Length(c) > MAX_CAP_LEN) throw new Bad("bad_frame");
      return { t, v: int(v), min: int(min), caps: caps as string[] };
    }
    case "event": {
      const seq = field(o, "seq");
      if (!isSeq(seq)) throw new Bad("bad_frame");
      return { t, conv: need(parseConvId(field(o, "conv"))), seq: int(seq), data: o.data ?? null };
    }
    case "resume": {
      const last = field(o, "lastSeq");
      if (last !== undefined && !isSeq(last)) throw new Bad("bad_frame");
      return { t, conv: need(parseConvId(field(o, "conv"))), lastSeq: last === undefined ? null : int(last) };
    }
    case "snapshot": {
      const seq = field(o, "seq");
      if (!isSeq(seq)) throw new Bad("bad_frame");
      return { t, conv: need(parseConvId(field(o, "conv"))), seq: int(seq), snapshot: o.snapshot ?? null };
    }
    case "command": {
      const kind = field(o, "kind");
      if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) throw new Bad("bad_frame");
      const payload = field(o, "payload");
      if (payload !== undefined && !isObject(payload)) throw new Bad("bad_frame");
      const rawJob = field(o, "job");
      const job = rawJob === undefined ? undefined : need(parseJobId(rawJob));
      if (kind !== "send" && job === undefined) throw new Bad("bad_frame");
      if (kind === "send" && typeof payload?.text !== "string") throw new Bad("bad_frame");
      const f: Extract<Frame, { t: "command" }> = {
        t,
        commandId: need(parseCommandId(field(o, "commandId"))),
        conv: need(parseConvId(field(o, "conv"))),
        kind: kind as CommandKind,
      };
      if (job !== undefined) f.job = job;
      if (payload !== undefined) f.payload = payload;
      return f;
    }
    case "result": {
      const state = field(o, "state");
      if (typeof state !== "string" || !(STATES as readonly string[]).includes(state)) throw new Bad("bad_frame");
      const dup = field(o, "duplicate");
      if (dup !== undefined && typeof dup !== "boolean") throw new Bad("bad_frame");
      const f: Extract<Frame, { t: "result" }> = { t, commandId: need(parseCommandId(field(o, "commandId"))), state: state as CommandState };
      if (dup === true) f.duplicate = true;
      const result = field(o, "result");
      if (result !== undefined) f.result = result;
      return f;
    }
    case "query":
      return { t, commandId: need(parseCommandId(field(o, "commandId"))) };
    case "error": {
      const code = field(o, "code");
      if (typeof code !== "string" || !(CODES as readonly string[]).includes(code)) throw new Bad("bad_frame");
      const rawId = field(o, "commandId");
      const rawConv = field(o, "conv");
      const f: Extract<Frame, { t: "error" }> = { t, code: code as ErrorCode };
      if (rawId !== undefined) f.commandId = need(parseCommandId(rawId));
      if (rawConv !== undefined) f.conv = need(parseConvId(rawConv));
      // 戻れない会話のエラーは、どの会話かが無いと端末が読み直せない
      if (f.code === "history_lost" && f.conv === undefined) throw new Bad("bad_frame");
      return f;
    }
    default:
      throw new Bad("unsupported");
  }
}

/** 1枠を読む。大きさ→JSON→種類→項目の順に確かめる。 */
export function parseFrame(text: string): ParseResult {
  if (utf8Length(text) > MAX_FRAME_BYTES) return { ok: false, code: "too_big" };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, code: "bad_frame" };
  }
  if (!isObject(v) || !rawPortable(text)) return { ok: false, code: "bad_frame" };
  try {
    return { ok: true, frame: parseObject(v) };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, code: e.code };
    throw e;
  }
}

/** 1枠を書く。16KB を超えるものは、暗号化に回す前にここで断る。Rust 側が読めない値（対になっていないサロゲート・深すぎる入れ子）も断る。 */
export function encodeFrame(frame: Frame): EncodeResult {
  if (!portable(frame)) return { ok: false, code: "bad_frame" };
  if (frame.t === "error" && frame.code === "history_lost" && frame.conv === undefined) return { ok: false, code: "bad_frame" };
  const text = JSON.stringify(frame);
  const bytes = utf8Length(text);
  if (bytes > MAX_FRAME_BYTES) return { ok: false, code: "too_big" };
  return { ok: true, text, bytes };
}

// ───────────── 版と能力の取り決め ─────────────

export type Mode = "control" | "view" | "none";
export type Negotiated = { version: number; mode: Mode };

export function ourHello(): Hello {
  return { v: PROTOCOL_VERSION, min: MIN_PROTOCOL_VERSION, caps: [...CAPABILITIES] };
}

/** 両方の握手から、使う版とできることを決める。引数の順を入れ替えても同じ答え。 */
export function negotiate(local: Hello, remote: Hello): Negotiated {
  const version = Math.min(local.v, remote.v);
  if (version < Math.max(local.min, remote.min)) return { version: 0, mode: "none" };
  const both = (cap: string) => local.caps.includes(cap) && remote.caps.includes(cap);
  if (!VIEW_CAPS.every(both)) return { version: 0, mode: "none" };
  return { version, mode: CONTROL_CAPS.every(both) ? "control" : "view" };
}

/** 命令を送ってよいか（握手の結果が「操作できる」のときだけ）。 */
export function canCommand(n: Negotiated | null | undefined): boolean {
  return n?.mode === "control";
}
